// Loads the browser checker in Chrome through agent-browser, with and without Slow 4G throttling,
// and writes cold-load times, repeat-check times, and bytes transferred to a JSON file.
//
//   node scripts/web-bench.mjs [--loads 5] [--repeats 3] [--out out/web-bench.json]
//
// Starts checker/web/serve.mjs on a free port. Throttling uses Chrome DevTools' own Slow 4G preset,
// set over CDP on the page and on its worker, which makes the SDK fetches. A throttled load that
// finishes faster than its bytes fit through the link stops the bench. Each load is cold: the
// server sends no-store and the browser cache is off. A load counts once the page shows its first
// diagnostics; then each repeat edits the editor and waits for the next check. Exits 1 if any
// load shows other diagnostics than fixtures/bad's three.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const lab = fileURLToPath(new URL("..", import.meta.url));
const { values: opts } = parseArgs({
  options: { loads: { type: "string", default: "5" }, repeats: { type: "string", default: "3" }, out: { type: "string", default: "out/web-bench.json" } },
});
const loads = Number(opts.loads);
const repeats = Number(opts.repeats);
const outFile = resolve(lab, opts.out);
const EXPECTED = ["11:10 TS2551", "4:10 TS2322", "5:17 arkts-no-any-unknown"];

// Chrome DevTools' "Slow 4G" preset (front_end/core/sdk/NetworkManager.ts, Slow4GConditions).
const CONDITIONS = {
  none: null,
  "slow-4g": { offline: false, latency: 150 * 3.75, downloadThroughput: (1.6 * 1000 * 1000) / 8 * 0.9, uploadThroughput: (750 * 1000) / 8 * 0.9 },
};

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const SESSION = "arkfix-web-bench";
const ab = (...args) => execFileSync("agent-browser", ["--session", SESSION, ...args], { encoding: "utf8", timeout: 120_000 }).trim();
const evalJson = (js) => {
  const r = JSON.parse(execFileSync("agent-browser", ["--session", SESSION, "--json", "eval", js], { encoding: "utf8", timeout: 120_000 }));
  if (!r.success) throw new Error(`eval ${js.slice(0, 80)}: ${r.error}`);
  return r.data.result;
};

// ---- the server ----
const port = await new Promise((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });
const server = spawn(process.execPath, [join(lab, "checker/web/serve.mjs"), String(port)], { stdio: ["ignore", "ignore", "pipe"] });
let serverLog = "";
await new Promise((ok, no) => {
  server.stderr.on("data", (b) => { serverLog += b; if (serverLog.includes("[serve] http")) ok(); });
  server.on("exit", (code) => no(new Error(`serve.mjs exited ${code}:\n${serverLog}`)));
});
const url = `http://127.0.0.1:${port}/`;
console.error(`[web-bench] ${serverLog.trim().split("\n").join("; ")}`);

// ---- CDP, for throttling only ----
ab("open", "about:blank");
const ws = new WebSocket(ab("get", "cdp-url"));
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error("cannot reach Chrome's CDP endpoint")); });
let nextId = 1;
const pending = new Map();
const handlers = []; // CDP events, such as a new worker
ws.onmessage = ({ data }) => {
  const msg = JSON.parse(data);
  if (msg.id) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? p.no(new Error(`${p.method}: ${msg.error.message}`)) : p.ok(msg.result);
  } else for (const h of handlers) h(msg).catch((e) => console.error(`[web-bench] ${e.message}`));
};
const cdp = (method, params = {}, sessionId) => new Promise((ok, no) => {
  const id = nextId++;
  pending.set(id, { ok, no, method });
  ws.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
});

const { targetInfos } = await cdp("Target.getTargets");
const tab = targetInfos.find((t) => t.type === "page" && t.url === "about:blank");
if (!tab) throw new Error("no about:blank tab to attach to");
const { sessionId: pageSession } = await cdp("Target.attachToTarget", { targetId: tab.targetId, flatten: true });
// Conditions set on the page do not reach its dedicated worker, and the worker's session answers
// "Not supported" to emulateNetworkConditions (Chrome 158, measured). It takes a rule matching
// every URL instead, set while the worker waits for the debugger, before its first fetch.
let conditions = null;
const throttle = (c) => cdp("Network.emulateNetworkConditions", c ?? { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, pageSession);
handlers.push(async (msg) => {
  if (msg.method !== "Target.attachedToTarget") return;
  const { sessionId, targetInfo } = msg.params;
  if (targetInfo.type === "worker" && conditions) {
    await cdp("Network.enable", {}, sessionId);
    await cdp("Network.emulateNetworkConditionsByRule", { offline: false, matchedNetworkConditions: [{ urlPattern: "", ...conditions }] }, sessionId);
  }
  await cdp("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
});
await cdp("Network.enable", {}, pageSession);
await cdp("Network.setCacheDisabled", { cacheDisabled: true }, pageSession);
await cdp("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, pageSession);

// ---- the loads ----
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const summary = (xs) => ({ median: median(xs), min: Math.min(...xs), max: Math.max(...xs) });
async function waitFor(js, what, timeoutMs) {
  const t0 = Date.now();
  for (;;) {
    const v = evalJson(js);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(500);
  }
}

const runs = [];
let wrong = 0;
for (const [name, c] of Object.entries(CONDITIONS)) {
  conditions = c;
  await throttle(c);
  for (let load = 1; load <= loads; load++) {
    ab("open", url);
    const first = await waitFor("window.arkfix?.checks.length >= 1 && window.arkfix", "the first check", 20 * 60_000);
    const page = evalJson(`({ wire: performance.getEntriesByType("resource").reduce((n, e) => n + (e.transferSize || 0), 0) + (performance.getEntriesByType("navigation")[0]?.transferSize ?? 0), requests: performance.getEntriesByType("resource").length + 1 })`);
    const repeatMs = [];
    for (let r = 1; r <= repeats; r++) {
      // A comment at the end keeps the three diagnostics where they are.
      evalJson(`(() => { const t = document.getElementById("src"); t.value += "\\n// edit ${r}"; t.dispatchEvent(new Event("input")); return true; })()`);
      const a = await waitFor(`window.arkfix.checks.length >= ${1 + r} && window.arkfix`, `repeat check ${r}`, 5 * 60_000);
      repeatMs.push(a.checks[r].ms);
    }
    const check = first.checks[0];
    const diagnostics = [...check.diagnostics].sort();
    if (diagnostics.join() !== EXPECTED.join()) wrong++;
    // A throttled load cannot beat its own bytes through the link; if it does, throttling missed.
    const floorMs = c ? Math.round((check.bytes.transferred / c.downloadThroughput) * 1000) : 0;
    if (check.downloadMs < floorMs) throw new Error(`${name} load ${load} downloaded ${check.bytes.transferred} bytes in ${check.downloadMs} ms, faster than the ${floorMs} ms the link allows: throttling did not apply`);
    const run = {
      throttling: name, load,
      coldMs: first.firstResultAt, workerColdMs: check.ms, downloadMs: check.downloadMs, repeatMs,
      bytes: { wire: check.bytes.transferred + page.wire, decoded: check.bytes.decoded, workerFetches: check.bytes.files, syncMisses: check.bytes.syncMisses, pageRequests: page.requests },
      diagnostics,
    };
    runs.push(run);
    console.log(`${name.padEnd(8)} load ${load}: cold ${(run.coldMs / 1000).toFixed(1)} s, repeats ${repeatMs.join("/")} ms, ${(run.bytes.wire / 2 ** 20).toFixed(2)} MiB in ${run.bytes.workerFetches} worker fetches, ${diagnostics.length} diagnostics`);
  }
}

const result = {
  url, date: new Date().toISOString(), loads, repeats,
  conditions: CONDITIONS,
  expectedDiagnostics: EXPECTED,
  summary: Object.fromEntries(Object.keys(CONDITIONS).map((name) => {
    const rs = runs.filter((r) => r.throttling === name);
    return [name, { loads: rs.length, coldMs: summary(rs.map((r) => r.coldMs)), repeatMs: summary(rs.flatMap((r) => r.repeatMs)), wireBytes: summary(rs.map((r) => r.bytes.wire)), workerFetches: summary(rs.map((r) => r.bytes.workerFetches)) }];
  })),
  runs,
};
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);
console.error(`[web-bench] wrote ${outFile}`);

ws.close();
ab("close");
server.kill();
if (wrong) {
  console.error(`ERROR ${wrong} load(s) showed other diagnostics than ${EXPECTED.join(", ")}`);
  process.exit(1);
}
