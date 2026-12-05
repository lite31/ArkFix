// Downloads and unpacks the tools ArkFix needs into $ARKFIX_TOOLS (see tools.mjs).
//
//   node scripts/setup.mjs [--check] [tool...]
//
// Tools already present are skipped. --check only reports what is present and exits 1 if
// anything is missing. Naming tools limits the run to them.
//
// Huawei's mirror sends each connection at about 250 KiB/s, so each archive comes down as
// parallel byte ranges. The ranges are streamed in order through sha256 and into bsdtar, which
// keeps only the members a tool needs: the archive itself never touches the disk. Each tool
// unpacks into <dir>.part/out, an empty directory, and moves to <dir> once the sha256 matches.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  cltDir, etsDir, etsLoader, hvigorw, jdkDir, JDK_PREFIX, NODE_PREFIX, nodeMacDir, OHOS_SDK_COMPONENTS, ohosSdkDir, toolsDir,
} from "../tools.mjs";

const RANGE = 8 * 2 ** 20;
const CONNECTIONS = 16;

const huawei = (path) => async () => {
  const url = `https://repo.huaweicloud.com/${path}`;
  return { url, sha256: (await text(`${url}.sha256`)).trim().split(/\s+/)[0] };
};
const nodeMac = async () => {
  const base = "https://nodejs.org/dist/latest-v22.x/";
  const [sha256, name] = (await text(`${base}SHASUMS256.txt`)).split("\n")
    .find((l) => l.endsWith("-darwin-arm64.tar.gz")).split(/\s+/);
  return { url: base + name, sha256 };
};
const jdk = async () => {
  const [asset] = JSON.parse(await text("https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture=aarch64&image_type=jdk&os=mac&vendor=eclipse"));
  return { url: asset.binary.package.link, sha256: asset.binary.package.checksum };
};
const startsWith = (prefix) => (dir) => readdirSync(dir).some((n) => n.startsWith(prefix));

// dir: where the tool lives (from tools.mjs). present: whether dir holds a working copy.
// zips: tar members that are zips to unpack into dir; without it the tar unpacks into dir.
const TOOLS = {
  ets: {
    what: "OpenHarmony SDK for Linux, ets component (checker, web)",
    dir: dirname(etsDir),
    present: () => existsSync(etsLoader),
    source: huawei("openharmony/os/7.0-Release/ohos-sdk-windows_linux-public.tar.gz"),
    zips: ["ohos-sdk/linux/ets-linux-x64-*.zip"],
  },
  ohsdk: {
    what: "OpenHarmony SDK for macOS arm64, all five components (build)",
    dir: ohosSdkDir,
    present: (dir) => OHOS_SDK_COMPONENTS.every((c) => existsSync(join(dir, c))),
    source: huawei("openharmony/os/7.0-Release/L2-SDK-MAC-M1-PUBLIC.tar.gz"),
    zips: ["sdk/packages/ohos-sdk/darwin/*.zip"],
  },
  clt: {
    what: "HarmonyOS command-line tools 26.0.1.290 (build)",
    dir: cltDir,
    present: () => existsSync(hvigorw),
    source: huawei("harmonyos/compiler/hvigor/26.0.1.290/command-line-tools.tar"),
  },
  "node-mac": {
    what: "Node 22 for macOS arm64 (build; hvigor 6.26 hangs under Node 26)",
    dir: nodeMacDir,
    present: startsWith(NODE_PREFIX),
    source: nodeMac,
  },
  jdk: {
    what: "JDK 21 for macOS arm64 (build)",
    dir: jdkDir,
    present: startsWith(JDK_PREFIX),
    source: jdk,
  },
};

async function text(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.text();
}

async function range(url, from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(url, { headers: { range: `bytes=${from}-${to}` }, signal: AbortSignal.timeout(180_000) });
      if (r.status !== 206) throw new Error(`HTTP ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length !== to - from + 1) throw new Error(`got ${buf.length} bytes`);
      return buf;
    } catch (e) {
      if (attempt === 5) throw new Error(`${url} bytes ${from}-${to}: ${e.message}`);
      await new Promise((ok) => setTimeout(ok, attempt * 2000));
    }
  }
}

// The archive's bytes in order, with up to CONNECTIONS ranges in flight ahead of the reader.
async function* download(url) {
  const probe = await fetch(url, { headers: { range: "bytes=0-0" } });
  await probe.arrayBuffer();
  const size = Number(probe.headers.get("content-range")?.split("/")[1]);
  if (probe.status !== 206 || !size) throw new Error(`${url}: no byte ranges (HTTP ${probe.status})`);
  const count = Math.ceil(size / RANGE);
  const inFlight = new Map();
  let next = 0;
  const start = () => {
    if (next >= count) return;
    const i = next++;
    const p = range(url, i * RANGE, Math.min(size, (i + 1) * RANGE) - 1);
    p.catch(() => {}); // rejections surface when the reader awaits this range
    inFlight.set(i, p);
  };
  for (let k = 0; k < CONNECTIONS; k++) start();
  for (let i = 0; i < count; i++) {
    const buf = await inFlight.get(i);
    inFlight.delete(i);
    start();
    yield { buf, size };
  }
}

function run(cmd, args, opts) {
  const p = spawn(cmd, args, { stdio: ["pipe", "inherit", "inherit"], ...opts });
  const done = new Promise((ok, no) => p.on("close", (code) => (code === 0 ? ok() : no(new Error(`${cmd} ${args.join(" ")} exited ${code}`)))));
  done.catch(() => {}); // surfaces where the caller awaits it
  return { p, done };
}

let downloaded = 0;

async function install(name, tool) {
  const { dir } = tool;
  const part = `${dir}.part`;
  rm(part); // left over from an interrupted run
  const out = join(part, "out");
  const tarDir = tool.zips ? join(part, "tar") : out; // zips unpack from tar/ into out/
  mkdirSync(tarDir, { recursive: true });

  const { url, sha256 } = await tool.source();
  console.log(`${name}: downloading ${url}`);
  const tar = run("bsdtar", ["-xf", "-", "-C", tarDir, ...(tool.zips ?? [])]);
  tar.p.stdin.on("error", () => {}); // bsdtar may stop reading once it has what it needs
  const hash = createHash("sha256");
  const t0 = performance.now();
  let got = 0;
  for await (const { buf, size } of download(url)) {
    hash.update(buf);
    got += buf.length;
    downloaded += buf.length;
    // bsdtar can exit early: with an error (stop downloading) or done reading (keep hashing).
    if (tar.p.exitCode) await tar.done;
    if (!tar.p.stdin.destroyed && !tar.p.stdin.write(buf)) await Promise.race([once(tar.p.stdin, "drain"), tar.done]);
    const s = (performance.now() - t0) / 1000;
    process.stderr.write(`\r  ${mb(got)} of ${mb(size)}, ${mb(got / s)}/s   `);
  }
  process.stderr.write("\n");
  tar.p.stdin.end();
  await tar.done;
  const actual = hash.digest("hex");
  if (actual !== sha256) {
    rm(part);
    throw new Error(`${name}: sha256 ${actual} does not match ${sha256} from the mirror`);
  }

  if (tool.zips) {
    const zips = find(tarDir, ".zip");
    if (!zips.length) throw new Error(`${name}: no member of the archive matched ${tool.zips}`);
    mkdirSync(out);
    for (const zip of zips) {
      console.log(`${name}: unzipping ${zip.slice(tarDir.length + 1)}`);
      // On-access antivirus (Microsoft Defender, measured) can refuse to open a zip bsdtar just
      // wrote while it scans it, so unzip retries; -o lets a retry overwrite partial output.
      for (let attempt = 1; ; attempt++) {
        try {
          await run("unzip", ["-q", "-o", zip, "-d", out], { stdio: "inherit" }).done;
          break;
        } catch (e) {
          if (attempt === 5) throw e;
          console.log(`${name}: retrying unzip in ${attempt * 5} s`);
          await new Promise((ok) => setTimeout(ok, attempt * 5000));
        }
      }
      rm(zip);
    }
  }

  mkdirSync(dirname(dir), { recursive: true });
  renameSync(out, dir);
  rm(part);
  if (!tool.present(dir)) throw new Error(`${name}: unpacked into ${dir}, but it is still incomplete`);
}

function find(dir, ext) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(ext)).map((f) => join(dir, f));
}

// Antivirus can hold files open while it scans them; Node retries EBUSY, ENOTEMPTY, and EPERM.
const rm = (p) => rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
const mb = (n) => `${(n / 2 ** 20).toFixed(1)} MiB`;

const args = process.argv.slice(2);
const check = args.includes("--check");
const names = args.filter((a) => a !== "--check");
for (const n of names) if (!TOOLS[n]) throw new Error(`unknown tool ${n}; tools: ${Object.keys(TOOLS).join(", ")}`);

console.log(`tools: ${toolsDir}`);
let missing = 0;
for (const [name, tool] of Object.entries(TOOLS)) {
  if (names.length && !names.includes(name)) continue;
  const { dir } = tool;
  const at = relative(toolsDir, dir);
  if (existsSync(dir) && tool.present(dir)) {
    console.log(`${name}: present in ${at}`);
  } else if (check) {
    console.log(`${name}: missing from ${at}, ${tool.what}`);
    missing++;
  } else if (existsSync(dir) && readdirSync(dir).length) {
    throw new Error(`${name}: ${dir} is not empty but incomplete; move it aside and rerun`);
  } else {
    rm(dir); // an empty directory
    await install(name, tool);
    console.log(`${name}: installed in ${at}`);
  }
}
console.log(`downloaded ${mb(downloaded)}`);
if (missing) process.exit(1);
