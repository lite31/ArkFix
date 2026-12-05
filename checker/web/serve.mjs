// Serves the browser ArkTS playground: the page, the worker bundle, and the SDK as static files.
//
//   node checker/web/serve.mjs [port]
//
// Serves the OpenHarmony SDK's ets component from $ARKFIX_TOOLS (see tools.mjs).
//
// At start it bundles worker.js, lists the SDK for the worker's file system, and runs check.cjs
// once under trace-fs.cjs on the host to learn which files a check reads. It packs check.cjs and
// those files, with the SDK listing, into /pack.bin, which the worker fetches in one request; the
// worker fetches any other file on its own when the checker reads it. Responses are gzipped when
// the browser asks and never cached, so each page load is cold.
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { etsDir as sdk, etsLoader, need } from "../../tools.mjs";

const web = fileURLToPath(new URL(".", import.meta.url));
const checker = resolve(web, "..");
need(etsLoader, "OpenHarmony SDK ets-loader");
const port = Number(process.argv[2] ?? 8787);

const worker = (await build({ entryPoints: [join(web, "worker.js")], bundle: true, format: "iife", write: false, logLevel: "warning" })).outputFiles[0].contents;

const files = {};
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.isFile()) files[relative(sdk, p).split(sep).join("/")] = statSync(p).size;
  }
})(sdk);

const traceOut = join(mkdtempSync(join(tmpdir(), "arkts-trace-")), "trace.jsonl");
const fixture = join(checker, "../fixtures/bad/entry");
const run = spawnSync(process.execPath, ["-r", join(web, "trace-fs.cjs"), join(checker, "check.cjs"), etsLoader, fixture, join(traceOut, "..", "out"), join(fixture, "src/main/ets/pages/Index.ets")], { env: { ...process.env, TRACE_OUT: traceOut }, encoding: "utf8" });
if (run.status !== 0) throw new Error(`tracing check.cjs failed:\n${run.stderr}`);
const preload = [...new Set(readFileSync(traceOut, "utf8").split("\n").map((l) => JSON.parse(l))
  .filter((r) => r.op === "readFileSync" || r.op === "openSync")
  .map((r) => relative(sdk, r.path).split(sep).join("/"))
  .filter((rel) => rel in files))];
// Node's module loader reads package.json files internally, so the trace misses them.
for (const rel of [...preload]) {
  for (let d = rel.slice(0, rel.lastIndexOf("/")); d; d = d.slice(0, Math.max(0, d.lastIndexOf("/")))) {
    const pkg = `${d}/package.json`;
    if (pkg in files && !preload.includes(pkg)) preload.push(pkg);
  }
}
// pack.bin: one JSON line, { files: the SDK listing, entries: [[guest path, byte length]] }, then
// each entry's bytes in order. init() in worker.js reads this format: change both together.
const entries = [["/tool/check.cjs", join(checker, "check.cjs")], ...preload.map((rel) => [`/sdk/ets/${rel}`, join(sdk, rel)])];
const bodies = entries.map(([, file]) => readFileSync(file));
const pack = Buffer.concat([Buffer.from(`${JSON.stringify({ files, entries: entries.map(([p], i) => [p, bodies[i].length]) })}\n`), ...bodies]);
console.error(`[serve] ${Object.keys(files).length} SDK files listed, ${preload.length} packed into ${(pack.length / 2 ** 20).toFixed(1)} MiB`);

const types = { ".bin": "application/octet-stream", ".html": "text/html", ".js": "text/javascript", ".cjs": "text/javascript", ".json": "application/json", ".ts": "text/plain", ".ets": "text/plain" };
const gz = new Map([["pack.bin", gzipSync(pack)]]); // compressed up front, so no load waits for it
function send(req, res, body, file) {
  const headers = { "content-type": `${types[extname(file)] ?? "text/plain"}; charset=utf-8`, "cache-control": "no-store" };
  if (/\bgzip\b/.test(req.headers["accept-encoding"] ?? "")) {
    if (!gz.has(file)) gz.set(file, gzipSync(body));
    body = gz.get(file);
    headers["content-encoding"] = "gzip";
  }
  res.writeHead(200, headers).end(body);
}
function fileFor(url) {
  if (url === "/") return join(web, "index.html");
  if (url === "/fixture/Index.ets") return join(fixture, "src/main/ets/pages/Index.ets");
  if (url.startsWith("/sdk/ets/")) {
    const p = resolve(sdk, decodeURIComponent(url.slice("/sdk/ets/".length)));
    return p.startsWith(sdk + sep) ? p : null;
  }
  return null;
}
createServer((req, res) => {
  const url = new URL(req.url, "http://x").pathname;
  if (url === "/worker.js") return send(req, res, worker, "worker.js");
  if (url === "/pack.bin") return send(req, res, pack, "pack.bin");
  const file = fileFor(url);
  if (!file || !existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
  send(req, res, readFileSync(file), file);
}).listen(port, "127.0.0.1", () => console.error(`[serve] http://127.0.0.1:${port}/`));
