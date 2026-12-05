// Runs hvigor on copies of an app and parses the errors it prints. Takes hvigor, the macOS SDK,
// Node 22, and JDK 21 from $ARKFIX_TOOLS (see tools.mjs). Used by build.mjs,
// scripts/corpus-verify.mjs, and agent/loop.mjs.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hvigorw, javaHome, need, nodeHome, ohosSdkDir, ohosSdkHome } from "../tools.mjs";

need(hvigorw, "hvigor (command-line tools)");
need(ohosSdkDir, "OpenHarmony SDK for macOS");
const env = {
  ...process.env,
  // hvigor 6.26 hangs under Node 26 (measured); it needs the Node it was built for.
  PATH: `${nodeHome()}/bin:${process.env.PATH}`,
  JAVA_HOME: javaHome(),
  OHOS_BASE_SDK_HOME: ohosSdkHome,
};

export const assemble = ["assembleHap", "--mode", "module", "-p", "product=default", "-p", "buildMode=debug"];

// A fresh copy of the app in src at dir, pointed at the SDK. edit(dir) changes the copy.
export function copyApp(src, dir, edit) {
  rmSync(dir, { recursive: true, force: true });
  cpSync(src, dir, { recursive: true });
  writeFileSync(join(dir, "local.properties"), `sdk.dir=${ohosSdkHome}\n`);
  edit?.(dir);
  return dir;
}

// Runs hvigorw in dir. home is HVIGOR_USER_HOME, which keeps the pnpm bootstrap and daemon
// state between runs; log receives the output.
export function hvigor(dir, args, { home, log }) {
  mkdirSync(home, { recursive: true });
  const t0 = performance.now();
  return new Promise((done) => {
    const p = spawn(hvigorw, args, { cwd: dir, env: { ...env, HVIGOR_USER_HOME: home }, stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    p.stdout.on("data", (b) => (text += b));
    p.stderr.on("data", (b) => (text += b));
    p.on("close", (code) => {
      writeFileSync(log, text);
      done({ code, ms: Math.round(performance.now() - t0), text: text.replace(/\x1b\[[0-9;]*m/g, "").replace(/\r\n/g, "\n") });
    });
  });
}

const hapOf = (dir) => {
  const d = join(dir, "entry/build/default/outputs/default");
  const f = existsSync(d) && readdirSync(d).find((n) => n.endsWith(".hap"));
  return f ? join(d, f) : null;
};

// hvigor prints errors in three shapes:
//   ERROR: 00303315 Configuration Error / Error Message: ... At file: <path> / * Try the following: > ...
//   ERROR: Error Code: 00308018 Unknown Error / Cause: ... / Solution: ...
//   ERROR: Error Code: 00308018 Unknown Error / <message without a label> / * Try the following: ...
export function parseErrors(text) {
  const errors = [];
  for (const block of text.split(/^> hvigor\s+ERROR: /m).slice(1)) {
    const head = /^(?:Error Code: )?(\d{8}) ([^\n]+)\n/.exec(block);
    if (!head) continue;
    const body = block.slice(head[0].length).split(/\n\* Try:|\n> hvigor /)[0];
    const message = /^(?:Error Message: |Cause: )?([\s\S]*?)(?=\n\s*\n|\n\* Try the following|\nSolution:|$)/.exec(body)[1];
    const at = /At (?:file|File): (\S+?)(?::(\d+):(\d+))?\s*$/m.exec(body);
    const solutions = [...body.matchAll(/^\s*> (.+)$/gm)].map((m) => m[1].trim());
    errors.push({
      code: head[1],
      title: head[2].trim(),
      message: message.replace(/\s*At (?:file|File): \S+\s*$/, "").trim(),
      ...(at && { file: at[1], ...(at[2] && { line: +at[2], column: +at[3] }) }),
      solutions,
    });
  }
  return errors;
}

// Judges hvigor's run r in dir. The build is ok only when hvigor exits 0 and prints BUILD
// SUCCESSFUL; then hap is the built .hap, otherwise errors holds parseErrors' list.
export function result(dir, r) {
  const ok = r.code === 0 && /BUILD SUCCESSFUL/.test(r.text);
  return { ok, wallMs: r.ms, hap: ok ? hapOf(dir) : null, ...(!ok && { errors: parseErrors(r.text) }) };
}

// The gate build: assembleHap without a daemon, its result plus hvigor's output as text.
export async function build(dir, { home, log }) {
  const r = await hvigor(dir, [...assemble, "--no-daemon"], { home, log });
  return { ...result(dir, r), text: r.text };
}
