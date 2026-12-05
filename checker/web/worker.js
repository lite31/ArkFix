// Web Worker that runs check.cjs, and through it the OpenHarmony SDK's ets-loader checker,
// unchanged. It gives that CommonJS code a require(), a file system backed by the static
// server, and browser stand-ins for the Node built-ins it touches.
//
// Guest paths: /tool/check.cjs (unpacked from /pack.bin), /sdk/ets/... (unpacked from /pack.bin, or
// fetched from the same path when the archive lacks them), /work/... (the edited project, in
// memory), /out/... (writable, in memory).
//
// In:  { source }  the text of Index.ets
// Out: { result, ms, downloadMs, bytes }  or  { error }
import { Buffer } from "buffer";
import { EventEmitter } from "events";
import pathBrowserify from "path-browserify";

const path = { ...pathBrowserify, posix: pathBrowserify, toNamespacedPath: (p) => p, matchesGlob: () => false };
path.win32 = path;

// ---- downloads: the worker's fetches and the byte counts the page reports ----
const bytes = { body: 0, files: 0, syncMisses: [] };
const text = new Map(); // guest path -> file contents
const urlOf = (p) => (p.startsWith("/sdk/") ? p : null);

function fetchTextSync(url) {
  const x = new XMLHttpRequest();
  x.open("GET", url, false); // allowed in workers
  x.send();
  if (x.status !== 200) return null;
  bytes.body += new TextEncoder().encode(x.responseText).length;
  bytes.files++;
  return x.responseText;
}
// Bytes on the wire, after compression, from the browser's own resource timing. Its buffer holds
// 250 entries by default, far fewer than a check fetches.
performance.setResourceTimingBufferSize(100_000);
const transferred = () =>
  performance.getEntriesByType("resource").reduce((n, e) => n + (e.transferSize || 0), 0);

// ---- file system ----
const files = new Map(); // guest path -> size, for everything that exists
const dirs = new Map(); // guest dir -> Set of entry names
function addEntry(p, size) {
  files.set(p, size);
  for (let d = path.dirname(p), name = path.basename(p); ; name = path.basename(d), d = path.dirname(d)) {
    if (!dirs.has(d)) dirs.set(d, new Set());
    dirs.get(d).add(name);
    if (d === "/") break;
  }
}
const isDir = (p) => dirs.has(p);
const norm = (p) => path.resolve(String(p instanceof URL ? p.pathname : p));

function enoent(op, p) {
  const e = new Error(`ENOENT: no such file or directory, ${op} '${p}'`);
  e.code = "ENOENT";
  e.errno = -2;
  e.syscall = op;
  e.path = p;
  return e;
}
function read(p) {
  if (text.has(p)) return text.get(p);
  if (!files.has(p)) throw enoent("open", p);
  const url = urlOf(p);
  const t = url && fetchTextSync(url);
  if (t == null) throw enoent("open", p);
  bytes.syncMisses.push(p);
  text.set(p, t);
  return t;
}
function write(p, data) {
  const t = typeof data === "string" ? data : Buffer.from(data).toString("utf8");
  text.set(p, t);
  addEntry(p, t.length);
}
const epoch = new Date(0);
function stat(p) {
  const dir = isDir(p);
  if (!dir && !files.has(p)) throw enoent("stat", p);
  const size = dir ? 0 : text.has(p) ? text.get(p).length : files.get(p);
  return {
    size, mode: dir ? 0o40755 : 0o100644, mtime: epoch, mtimeMs: 0, ctime: epoch, ctimeMs: 0, atime: epoch, birthtime: epoch,
    dev: 1, ino: 0, nlink: 1, uid: 0, gid: 0, blksize: 4096, blocks: 0,
    isFile: () => !dir, isDirectory: () => dir, isSymbolicLink: () => false,
    isFIFO: () => false, isSocket: () => false, isBlockDevice: () => false, isCharacterDevice: () => false,
  };
}
const fds = new Map();
let nextFd = 10;
const sync = {
  existsSync: (p) => { try { p = norm(p); return isDir(p) || files.has(p); } catch { return false; } },
  statSync: (p, o) => { try { return stat(norm(p)); } catch (e) { if (o?.throwIfNoEntry === false) return undefined; throw e; } },
  readFileSync: (p, o) => {
    if (typeof p === "number") p = fds.get(p).path;
    const t = read(norm(p));
    const enc = typeof o === "string" ? o : o?.encoding;
    return enc ? t : Buffer.from(t);
  },
  readdirSync: (p, o) => {
    p = norm(p);
    if (!isDir(p)) throw enoent("scandir", p);
    const names = [...dirs.get(p)].sort();
    return o?.withFileTypes
      ? names.map((name) => { const s = stat(path.join(p, name)); return { name, path: p, parentPath: p, isFile: s.isFile, isDirectory: s.isDirectory, isSymbolicLink: s.isSymbolicLink }; })
      : names;
  },
  realpathSync: (p) => { p = norm(p); stat(p); return p; },
  accessSync: (p) => { stat(norm(p)); },
  writeFileSync: (p, d) => write(norm(p), d),
  appendFileSync: (p, d) => { p = norm(p); write(p, (text.get(p) ?? "") + d); },
  mkdirSync: (p) => { p = norm(p); if (!isDir(p)) dirs.set(p, new Set()); addEntry(path.join(p, ".keep"), 0); },
  unlinkSync: (p) => { p = norm(p); text.delete(p); files.delete(p); dirs.get(path.dirname(p))?.delete(path.basename(p)); },
  rmSync: (p) => sync.unlinkSync(p),
  renameSync: (a, b) => { write(norm(b), read(norm(a))); sync.unlinkSync(a); },
  copyFileSync: (a, b) => write(norm(b), read(norm(a))),
  openSync: (p, flags = "r") => {
    p = norm(p);
    if (/[wa]/.test(String(flags))) { if (!text.has(p)) write(p, ""); } else read(p);
    fds.set(nextFd, { path: p, pos: 0 });
    return nextFd++;
  },
  closeSync: (fd) => { fds.delete(fd); },
  fstatSync: (fd) => stat(fds.get(fd).path),
  readSync: (fd, buf, off = 0, len = buf.length - off, pos = null) => {
    const f = fds.get(fd);
    const src = Buffer.from(read(f.path));
    const at = pos ?? f.pos;
    const n = src.copy(buf, off, at, Math.min(at + len, src.length));
    if (pos == null) f.pos += n;
    return n;
  },
  writeSync: (fd, data) => {
    const f = fds.get(fd);
    const s = typeof data === "string" ? data : Buffer.from(data).toString("utf8");
    write(f.path, (text.get(f.path) ?? "") + s);
    return s.length;
  },
  utimesSync: () => {}, chmodSync: () => {}, fsyncSync: () => {}, ftruncateSync: () => {},
  watch: () => ({ close() {} }), watchFile: () => {}, unwatchFile: () => {},
};
sync.lstatSync = sync.statSync;
sync.realpathSync.native = sync.realpathSync;
// Async versions run the sync ones (the checker only touches them in passing).
const fsModule = { ...sync, constants: { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1, O_RDONLY: 0 }, Stats: function Stats() {}, promises: {} };
for (const [name, fn] of Object.entries(sync)) {
  if (!name.endsWith("Sync")) continue;
  const base = name.slice(0, -4);
  fsModule[base] = (...args) => {
    const cb = typeof args.at(-1) === "function" ? args.pop() : () => {};
    try { const r = fn(...args); queueMicrotask(() => cb(null, r)); } catch (e) { queueMicrotask(() => cb(e)); }
  };
  fsModule.promises[base] = async (...args) => fn(...args);
}
fsModule.exists = (p, cb) => queueMicrotask(() => cb(sync.existsSync(p)));

// ---- other built-ins ----
// crypto.createHash only feeds the checker's file-cache keys, so any stable hash will do.
function createHash() {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  const hash = {
    update(d) {
      const s = typeof d === "string" ? d : Buffer.from(d).toString("latin1");
      for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 ^ c, 2246822519); }
      return hash;
    },
    digest: (enc) => { const hex = (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0"); return enc ? hex : Buffer.from(hex, "hex"); },
  };
  return hash;
}
const env = {};
const process = Object.assign(new EventEmitter(), {
  env, argv: ["/usr/bin/node"], execArgv: [], platform: "linux", arch: "arm64", version: "v22.23.5",
  versions: { node: "22.23.5", v8: "12.4" }, pid: 1, ppid: 0, exitCode: 0, release: { name: "node" },
  cwd: () => "/work", chdir: () => {}, umask: () => 0o22, uptime: () => performance.now() / 1000,
  nextTick: (fn, ...a) => queueMicrotask(() => fn(...a)),
  hrtime: Object.assign((prev) => { const t = performance.now() * 1e6; const s = Math.floor(t / 1e9), ns = Math.floor(t % 1e9); return prev ? [s - prev[0], ns - prev[1]] : [s, ns]; }, { bigint: () => BigInt(Math.floor(performance.now() * 1e6)) }),
  memoryUsage: Object.assign(() => ({ rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 }), { rss: () => 0 }),
  cpuUsage: () => ({ user: 0, system: 0 }),
  emitWarning: () => {}, exit: (c) => { throw new Error(`process.exit(${c})`); },
  stdout: { write: (s) => console.log(String(s)), isTTY: false, columns: 80 },
  stderr: { write: (s) => console.warn(String(s)), isTTY: false },
  binding: () => ({}),
});
const util = {
  inspect: (v) => { try { return typeof v === "string" ? v : JSON.stringify(v); } catch { return String(v); } },
  format: (...a) => a.map((x) => (typeof x === "string" ? x : util.inspect(x))).join(" "),
  deprecate: (fn) => fn, debuglog: () => () => {}, inherits: (c, p) => { Object.setPrototypeOf(c.prototype, p.prototype); Object.setPrototypeOf(c, p); },
  promisify: (fn) => (...a) => new Promise((ok, no) => fn(...a, (e, r) => (e ? no(e) : ok(r)))),
  isDeepStrictEqual: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  types: { isPromise: (v) => v instanceof Promise, isRegExp: (v) => v instanceof RegExp, isDate: (v) => v instanceof Date },
  TextEncoder, TextDecoder,
};
class Stream extends EventEmitter { pipe(d) { return d; } }
class Writable extends Stream { write() { return true; } end() {} }
class Readable extends Stream {}
const os = {
  EOL: "\n", platform: () => "linux", type: () => "Linux", arch: () => "arm64", release: () => "6.0.0", machine: () => "aarch64",
  cpus: () => [{ model: "browser", speed: 0, times: {} }], availableParallelism: () => 1, totalmem: () => 4 * 2 ** 30, freemem: () => 2 * 2 ** 30,
  tmpdir: () => "/tmp", homedir: () => "/home/user", hostname: () => "browser", endianness: () => "LE", loadavg: () => [0, 0, 0],
  uptime: () => 0, userInfo: () => ({ username: "user", homedir: "/home/user", uid: 1000, gid: 1000, shell: null }),
  networkInterfaces: () => ({}), constants: { signals: {}, errno: {} }, version: () => "browser", devNull: "/dev/null",
};
const builtins = {
  fs: fsModule, "fs/promises": fsModule.promises, path, "path/posix": path, os, util, events: Object.assign(EventEmitter, { EventEmitter }),
  buffer: { Buffer }, crypto: { createHash, randomBytes: (n) => Buffer.from(crypto.getRandomValues(new Uint8Array(n))), randomUUID: () => crypto.randomUUID() },
  process, stream: Object.assign(Stream, { Stream, Writable, Readable }), assert: Object.assign((v, m) => { if (!v) throw new Error(m ?? "assertion failed"); }, { ok: (v, m) => { if (!v) throw new Error(m); }, strictEqual: () => {}, deepStrictEqual: () => {} }),
  constants: {}, cluster: { isMaster: true, isPrimary: true, on() {}, removeListener() {} }, worker_threads: { isMainThread: true, parentPort: null, threadId: 0 },
  child_process: {}, net: {}, tty: { isatty: () => false }, url: { URL, URLSearchParams, fileURLToPath: (u) => new URL(u).pathname, pathToFileURL: (p) => new URL(`file://${p}`) },
  zlib: {}, vm: {}, readline: { createInterface: () => new EventEmitter() }, perf_hooks: { performance }, module: { builtinModules: [] }, v8: { getHeapStatistics: () => ({ heap_size_limit: 4 * 2 ** 30, used_heap_size: 0, total_heap_size: 0 }) },
  timers: { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate: (f, ...a) => setTimeout(f, 0, ...a) }, string_decoder: { StringDecoder: class { constructor() { this.d = new TextDecoder(); } write(b) { return this.d.decode(b, { stream: true }); } end() { return ""; } } },
  async_hooks: { AsyncLocalStorage: class { getStore() {} run(_s, f, ...a) { return f(...a); } } }, http: {}, https: {}, dns: {}, inspector: {},
};
builtins.module.builtinModules = Object.keys(builtins);
Object.assign(globalThis, { process, Buffer, global: globalThis, setImmediate: builtins.timers.setImmediate, clearImmediate: clearTimeout });

// ---- CommonJS loader ----
const cache = new Map();
const EXTS = ["", ".js", ".json", ".cjs"];
function asFile(p) {
  for (const e of EXTS) if (files.has(p + e)) return p + e;
  if (isDir(p)) {
    const pkg = path.join(p, "package.json");
    if (files.has(pkg)) {
      const main = JSON.parse(read(pkg)).main;
      if (main) { const m = asFile(path.join(p, main)); if (m) return m; }
    }
    for (const e of [".js", ".json"]) if (files.has(path.join(p, "index" + e))) return path.join(p, "index" + e);
  }
  return null;
}
function resolve(req, fromDir) {
  const name = req.replace(/^node:/, "");
  if (builtins[name] || builtins[name.split("/")[0]] && !req.startsWith(".")) return "builtin:" + (builtins[name] ? name : name.split("/")[0]);
  if (req.startsWith("/") || req.startsWith("./") || req.startsWith("../") || req === "." || req === "..") {
    const f = asFile(path.resolve(fromDir, req));
    if (f) return f;
  } else {
    for (let d = fromDir; ; d = path.dirname(d)) {
      const f = asFile(path.join(d, "node_modules", req));
      if (f) return f;
      if (d === "/") break;
    }
  }
  const e = new Error(`Cannot find module '${req}' from '${fromDir}'`);
  e.code = "MODULE_NOT_FOUND";
  throw e;
}
function makeRequire(fromDir) {
  const req = (id) => load(resolve(id, fromDir));
  req.resolve = (id) => { const r = resolve(id, fromDir); return r.startsWith("builtin:") ? r.slice(8) : r; };
  req.resolve.paths = () => [];
  req.cache = new Proxy({}, { get: (_t, k) => cache.get(k), deleteProperty: (_t, k) => cache.delete(k), has: (_t, k) => cache.has(k) });
  req.main = undefined;
  return req;
}
function load(file) {
  if (file.startsWith("builtin:")) return builtins[file.slice(8)];
  if (cache.has(file)) return cache.get(file).exports;
  const module = { id: file, filename: file, exports: {}, loaded: false, children: [], paths: [] };
  cache.set(file, module);
  const src = read(file);
  if (file.endsWith(".json")) {
    module.exports = JSON.parse(src);
  } else {
    const body = src.startsWith("#!") ? "//" + src : src;
    const fn = new Function("exports", "require", "module", "__filename", "__dirname", "process", "Buffer", "global", `${body}\n//# sourceURL=vfs://${file}`);
    module.require = makeRequire(path.dirname(file));
    fn.call(module.exports, module.exports, module.require, module, file, path.dirname(file), process, Buffer, globalThis);
  }
  module.loaded = true;
  return module.exports;
}

// ---- the check: run check.cjs as `node check.cjs <loader> <module> <out> <file>` ----
const LOADER = "/sdk/ets/build-tools/ets-loader";
const PAGE = "/work/entry/src/main/ets/pages/Index.ets";
function runCheck(source) {
  write(PAGE, source);
  cache.delete("/tool/check.cjs");
  process.argv = ["/usr/bin/node", "/tool/check.cjs", LOADER, "/work/entry", "/out/check", PAGE];
  const lines = [];
  const log = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try { load("/tool/check.cjs"); } finally { console.log = log; }
  return JSON.parse(lines.at(-1));
}

let ready;
// Fetches /pack.bin, which serve.mjs writes as one JSON line, { files, entries: [[guest path,
// byte length]] }, then each entry's bytes, and unpacks it into the file system: every SDK path
// exists, and the files a check reads already hold their text. serve.mjs writes this format:
// change both together.
async function init() {
  const t0 = performance.now();
  const r = await fetch("/pack.bin");
  if (!r.ok) throw new Error(`/pack.bin: HTTP ${r.status}`);
  const pack = new Uint8Array(await r.arrayBuffer());
  bytes.body += pack.length;
  bytes.files++;
  const decoder = new TextDecoder();
  const newline = pack.indexOf(10);
  const { files: listing, entries } = JSON.parse(decoder.decode(pack.subarray(0, newline)));
  for (const [rel, size] of Object.entries(listing)) addEntry(`/sdk/ets/${rel}`, size);
  addEntry("/tool/check.cjs", 0);
  addEntry(PAGE, 0);
  let at = newline + 1;
  for (const [p, n] of entries) {
    text.set(p, decoder.decode(pack.subarray(at, at + n)));
    at += n;
  }
  return performance.now() - t0;
}

self.onmessage = async ({ data }) => {
  try {
    const t0 = performance.now();
    const downloadMs = await (ready ??= init());
    const result = runCheck(data.source);
    self.postMessage({
      result,
      ms: Math.round(performance.now() - t0),
      downloadMs: Math.round(downloadMs),
      bytes: { decoded: bytes.body, transferred: transferred(), files: bytes.files, syncMisses: bytes.syncMisses },
    });
  } catch (e) {
    self.postMessage({ error: String(e?.stack ?? e) });
  }
};
