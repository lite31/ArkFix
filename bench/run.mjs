// Measures fix rate with raw hvigor output against parsed JSON diagnostics.
//
//   node bench/run.mjs --models <id>,<id> [--trials 3] [--apps a,b] [--jobs 3]
//
// Runs agent/loop.mjs on every corpus app, for every model (AI Gateway IDs), in both modes, N
// times. The two modes, defined in agent/context.mjs (npm run fix uses structured), differ only in
// the diagnostics block of the prompt:
//   raw:        hvigor assembleHap's output, ANSI colors stripped, the scratch directory removed
//               from paths so they read relative to the app root. hvigor runs every iteration.
//   structured: the checker's diagnostics as JSON (hvigor's, parsed, once the checker is clean),
//               plus the SDK declarations their messages name.
// Both modes get the text of every source file in the app, the same system prompt, the same
// guard rules, and the same limits. Writes bench/results/<date>.json (every run) and
// bench/results/<date>.md (the summary) after each run.
//
// Fails loudly: a model that does not answer a test call stops the bench before it starts; a run
// that never reaches the model, or whose model call fails, is an error and makes the exit code 1;
// a change to corpus/ or the guard and loop code during the bench stops it at once.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { MODES } from "../agent/context.mjs";
import { fixLoop, MAX_ITERATIONS, MAX_STALLS } from "../agent/loop.mjs";
import { createModel } from "../agent/model.mjs";

const lab = fileURLToPath(new URL("..", import.meta.url));
const corpus = join(lab, "corpus");
const FROZEN = ["corpus", "agent/guard.mjs", "agent/loop.mjs"];

const { values: opts } = parseArgs({
  options: { models: { type: "string" }, trials: { type: "string", default: "3" }, apps: { type: "string" }, jobs: { type: "string", default: "3" } },
});
const models = opts.models?.split(",").map((m) => m.trim()).filter(Boolean) ?? [];
const trials = Number(opts.trials);
const jobs = Number(opts.jobs);
const apps = opts.apps?.split(",") ?? readdirSync(corpus).filter((n) => !n.startsWith(".")).sort();
if (!models.length || models.includes("replay") || !(trials >= 1) || !(jobs >= 1)) {
  console.error("usage: node bench/run.mjs --models <gateway id>,<gateway id> [--trials 3] [--apps a,b] [--jobs 3]");
  process.exit(2);
}
for (const a of apps) if (!existsSync(join(corpus, a, "app"))) throw new Error(`no corpus app ${a}`);

// ---- bookkeeping ----

// sha256 over the path and bytes of every file under FROZEN. The bench compares it after each run.
function frozenSha() {
  const h = createHash("sha256");
  for (const root of FROZEN.map((p) => join(lab, p))) {
    const files = statSync(root).isDirectory() ? readdirSync(root, { recursive: true }).sort().map((f) => join(root, f)) : [root];
    for (const f of files.filter((f) => statSync(f).isFile())) h.update(`${relative(lab, f)}\0`).update(readFileSync(f));
  }
  return h.digest("hex");
}

const date = new Date().toLocaleDateString("sv"); // the sv locale writes YYYY-MM-DD, in local time
const resultsDir = join(lab, "bench/results");
mkdirSync(resultsDir, { recursive: true });
let stem = date;
for (let n = 2; existsSync(join(resultsDir, `${stem}.json`)); n++) stem = `${date}-${n}`; // never overwrite a run
const pct = (x) => `${Math.round(x * 100)}%`;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

const results = {
  date, startedAt: new Date().toISOString(), finishedAt: null, models, modes: Object.keys(MODES), trials, apps,
  limits: { maxIterations: MAX_ITERATIONS, maxStalls: MAX_STALLS }, frozenSha256: frozenSha(), frozen: FROZEN, aborted: null, runs: [],
};

function markdown() {
  const { runs } = results;
  const lines = [
    `# ArkFix bench, ${date}${results.finishedAt ? "" : " (in progress)"}`,
    "",
    `Models: ${models.map((m) => `\`${m}\``).join(", ")}. ${apps.length} corpus apps, ${trials} trials each, in two modes. A run is fixed when hvigor builds a .hap within ${MAX_ITERATIONS} iterations and before ${MAX_STALLS} rounds without fewer errors. Every patch passes the same guard rules in both modes.`,
    "",
    "- **raw**: the model sees hvigor's terminal output, ANSI colors stripped, scratch directory removed from paths.",
    "- **structured**: the model sees the checker's (or hvigor's, parsed) diagnostics as JSON, plus the SDK declarations they name.",
    "- Both see every source file of the app and the patches rejected in earlier rounds, with reasons.",
    "",
    `Corpus, guard, and loop sha256: \`${results.frozenSha256.slice(0, 16)}\`, unchanged for the whole bench.`,
    ...(results.aborted ? ["", `**Aborted: ${results.aborted}**`] : []),
    "",
    "| Model | Mode | Runs | Fixed | Fix rate | Spread across trials | Median iterations (fixed runs) | Rejected patches |",
    "|---|---|---|---|---|---|---|---|",
  ];
  for (const model of models) for (const mode of Object.keys(MODES)) {
    const mine = runs.filter((r) => r.model === model && r.mode === mode);
    const done = mine.filter((r) => r.status !== "error");
    const fixed = done.filter((r) => r.status === "fixed");
    const errors = mine.length - done.length;
    const perTrial = [...new Set(done.map((r) => r.trial))].map((t) => { const d = done.filter((r) => r.trial === t); return d.filter((r) => r.status === "fixed").length / d.length; });
    const iters = fixed.map((r) => r.iterations.length);
    const blocked = done.flatMap((r) => r.iterations.filter((i) => !i.accepted)).length;
    lines.push(`| \`${model}\` | ${mode} | ${done.length} of ${apps.length * trials} (${apps.length} apps × ${trials} trials)${errors ? `, ${errors} errored` : ""} | ${fixed.length} | ${done.length ? pct(fixed.length / done.length) : "–"} | ${perTrial.length ? `${pct(Math.min(...perTrial))} to ${pct(Math.max(...perTrial))} over ${perTrial.length} trials` : "–"} | ${iters.length ? `${median(iters)} (${Math.min(...iters)} to ${Math.max(...iters)}, ${iters.length} runs)` : "–"} | ${blocked} |`);
  }
  lines.push("", "## Fixed runs per app", "", `| App | ${models.flatMap((m) => Object.keys(MODES).map((mode) => `\`${m}\` ${mode}`)).join(" | ")} |`, `|---|${models.flatMap(() => Object.keys(MODES).map(() => "---")).join("|")}|`);
  for (const app of apps) {
    lines.push(`| ${app} | ${models.flatMap((m) => Object.keys(MODES).map((mode) => {
      const done = runs.filter((r) => r.app === app && r.model === m && r.mode === mode && r.status !== "error");
      return `${done.filter((r) => r.status === "fixed").length} of ${done.length}`;
    })).join(" | ")} |`);
  }
  const rules = new Map();
  for (const r of runs) for (const b of r.blocked ?? []) {
    const k = `\`${r.model}\` ${r.mode}`;
    rules.set(k, { ...rules.get(k), [b.rule]: (rules.get(k)?.[b.rule] ?? 0) + 1 });
  }
  if (rules.size) {
    lines.push("", "## Why patches were rejected", "", "Counts of violations; one rejected patch can break several rules.", "");
    for (const [k, counts] of rules) lines.push(`- ${k}: ${Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([rule, n]) => `${rule} ${n}`).join(", ")}`);
  }
  const errored = runs.filter((r) => r.status === "error");
  if (errored.length) {
    lines.push("", "## Errored runs", "", "These runs are left out of the table above.", "");
    for (const r of errored) lines.push(`- \`${r.model}\` ${r.mode} ${r.app} trial ${r.trial}: ${r.error}`);
  }
  return `${lines.join("\n")}\n`;
}

function save() {
  writeFileSync(join(resultsDir, `${stem}.json`), `${JSON.stringify(results, null, 2)}\n`);
  writeFileSync(join(resultsDir, `${stem}.md`), markdown());
}

// ---- the bench ----

const clients = new Map(models.map((m) => [m, createModel(m, {})]));
for (const [m, call] of clients) {
  try {
    await call([{ role: "user", content: "Reply with the word ok." }]);
  } catch (e) {
    console.error(`ERROR ${m} does not answer, so the bench did not start: ${e.message.slice(0, 300)}`);
    process.exit(1);
  }
}

// Interleaved, so a slow hour or a rate limit does not land on one model or mode.
const queue = [];
for (let trial = 1; trial <= trials; trial++) for (const app of apps) for (const model of models) for (const mode of Object.keys(MODES)) queue.push({ model, mode, app, trial });
const total = queue.length;
const slug = (m) => m.replace(/[^\w.-]+/g, "_");

async function runOne(job, hvigorHome) {
  const t0 = performance.now();
  const ms = () => Math.round(performance.now() - t0);
  let r;
  try {
    r = await fixLoop({
      app: join(corpus, job.app, "app"),
      out: join(lab, "out/bench", stem, slug(job.model), job.mode, job.app, `trial-${job.trial}`), // per bench, so a rerun keeps earlier patches
      model: clients.get(job.model),
      mode: job.mode,
      hvigorHome,
    });
  } catch (e) {
    return { ...job, status: "error", error: `model or loop failed: ${String(e.message ?? e).slice(0, 500)}`, ms: ms() };
  }
  if (r.modelCalls === 0) return { ...job, status: "error", error: "never reached the model: the app had no errors to send", ms: ms() };
  const { iterations, modelCalls, ...outcome } = r;
  return {
    ...job,
    status: r.ok ? "fixed" : "failed",
    outcome: r.hap ? { ...outcome, hap: relative(lab, r.hap) } : outcome,
    iterations: iterations.map(({ dir, ...i }) => i), // results keep no machine paths
    modelCalls,
    blocked: iterations.flatMap((i) => i.violations.map((v) => ({ iteration: i.iteration, ...v }))),
    ms: ms(),
  };
}

console.error(`[bench] ${total} runs, ${jobs} at a time; results in ${relative(lab, join(resultsDir, stem))}.{json,md}`);
save();
await Promise.all(Array.from({ length: Math.min(jobs, total) }, async (_, k) => {
  // Each worker builds with its own hvigor home, seeded from build.mjs's so pnpm is not fetched again.
  const home = join(lab, "out/bench", `hvigor-home-${k}`);
  const seed = join(lab, "out/hvigor/hvigor-home");
  if (!existsSync(home) && existsSync(seed)) cpSync(seed, home, { recursive: true });
  for (let job; !results.aborted && (job = queue.shift()); ) {
    const run = await runOne(job, home);
    if (results.aborted) return;
    results.runs.push(run);
    const now = frozenSha();
    if (now !== results.frozenSha256) results.aborted = `${FROZEN.join(", ")} changed during the bench (sha256 ${now})`;
    save();
    const tag = { fixed: "fixed ", failed: "failed", error: "ERROR " }[run.status];
    const detail = run.status === "error" ? run.error : `${run.iterations.length} iterations${run.blocked.length ? `, ${run.blocked.length} violations` : ""}`;
    console.log(`${tag} ${results.runs.length}/${total} ${job.model} ${job.mode} ${job.app} #${job.trial}: ${detail}, ${Math.round(run.ms / 1000)} s`);
  }
}));
results.finishedAt = new Date().toISOString();
save();

const errored = results.runs.filter((r) => r.status === "error").length;
if (results.aborted) console.error(`ERROR bench aborted: ${results.aborted}`);
if (errored) console.error(`ERROR ${errored} run(s) errored; see the Errored runs section of ${stem}.md`);
console.error(`[bench] wrote ${relative(lab, join(resultsDir, `${stem}.json`))} and ${stem}.md`);
process.exit(results.aborted || errored ? 1 : 0);
