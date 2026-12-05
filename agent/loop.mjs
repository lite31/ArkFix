// The fix loop shared by agent/fix.mjs and bench/run.mjs.
//
// Each iteration: show the model the current copy's errors through view(), apply the reply's diff
// to a fresh copy, judge that copy, and keep it only if guard() finds no violation. A copy is
// judged by the checker, then by hvigor once the checker reports no errors (or every time, when
// the mode has buildAlways), so hvigor stays the final gate and its errors reach the model when
// the checker sees nothing. Stops when hvigor builds a .hap, after 5 iterations, or after 2 rounds in which
// the error count does not drop.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import * as hv from "../build/hvigor.mjs";
import { checkApp } from "../checker/run.mjs";
import { MODES, view } from "./context.mjs";
import { applyHunks, guard, parseDiff } from "./guard.mjs";

export const MAX_ITERATIONS = 5;
export const MAX_STALLS = 2;

const errorsOf = (diagnostics) => diagnostics.filter((d) => d.severity === "error");

// The errors a judged copy still has: the checker's, or once it has none, hvigor's.
function errorsIn(state) {
  const checker = errorsOf(state.checker);
  if (checker.length || !state.build || state.build.ok) return checker;
  const parsed = state.build.errors.map((e) => ({
    severity: "error",
    ...(e.file && { file: relative(state.dir, e.file) }),
    ...(e.line && { line: e.line, column: e.column }),
    code: e.code,
    message: e.message,
    title: e.title,
    solutions: e.solutions,
  }));
  return parsed.length ? parsed : [{ severity: "error", code: "hvigor", message: "hvigor failed without an error it could parse" }];
}

// Applies the parsed diff to dir, all files or none; returns why it does not apply, or null.
// Uses the parse the guard judges, so a patch cannot mean one thing to the guard and another here.
// Saves the diff to patchFile first, whether or not it applies.
function apply(dir, files, diff, patchFile) {
  writeFileSync(patchFile, diff);
  const texts = new Map(); // path -> new text, or null to delete
  for (const f of files) {
    // The guard's outside-app rule runs only after this function writes, so the check is here too.
    if (f.path.startsWith("/") || f.path.split("/").includes("..")) return `${f.path} leaves the app`;
    const p = join(dir, f.path);
    const current = texts.has(p) ? texts.get(p) : existsSync(p) ? readFileSync(p, "utf8") : null;
    if (f.deleted) { texts.set(p, null); continue; }
    if (f.created) {
      if (current !== null) return `${f.path} already exists`;
      texts.set(p, `${f.added.join("\n")}\n`);
      continue;
    }
    if (current === null) return `${f.path} does not exist`;
    try {
      texts.set(p, applyHunks(current, f.hunks));
    } catch (e) {
      return `${f.path}: ${e.message}`;
    }
  }
  for (const [p, text] of texts) {
    if (text === null) rmSync(p, { force: true });
    else { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); }
  }
  return null;
}

// app: the app to fix (never written). out: a scratch directory, emptied first. model: async
// (messages) => reply. mode: a key of MODES, which picks the prompt. hvigorHome: hvigor's
// HVIGOR_USER_HOME, kept between runs (see build/hvigor.mjs). emit receives one object per
// iteration and one for the outcome, which is also returned along with modelCalls. An accepted
// iteration names its dir, the verified copy of the app; it holds every earlier accepted fix too.
export async function fixLoop({ app, out, model, mode, hvigorHome, emit = () => {} }) {
  const { buildAlways } = MODES[mode];
  const timed = async (fn) => { const t0 = performance.now(); const value = await fn(); return [value, Math.round(performance.now() - t0)]; };
  async function judge(dir, n) {
    const [checker, checkMs] = await timed(() =>
      checkApp(dir, join(out, `check-${n}`)).diagnostics.map((d) => (d.file ? { ...d, file: relative(dir, d.file) } : d)));
    let build = null;
    let buildMs;
    if (buildAlways || !errorsOf(checker).length) {
      [build, buildMs] = await timed(() => hv.build(dir, { home: hvigorHome, log: join(out, `hvigor-${n}.log`) }));
    }
    return { dir, checker, build, ms: { check: checkMs, ...(build && { build: buildMs }) } };
  }

  rmSync(out, { recursive: true, force: true });
  let state = await judge(hv.copyApp(app, join(out, "iteration-0")), 0);
  const rejected = [];
  const iterations = [];
  let stalls = 0;
  let modelCalls = 0;

  while (errorsIn(state).length && iterations.length < MAX_ITERATIONS && stalls < MAX_STALLS) {
    const iteration = iterations.length + 1;
    const errors = errorsIn(state);
    const [reply, modelMs] = await timed(() => model(view(mode, state, errors, rejected)));
    modelCalls++;
    // The diff is the reply's first fenced block, or the whole reply when it has none.
    const diff = /```(?:diff|patch)?\n([\s\S]*?)```/.exec(reply)?.[1] ?? reply;
    const parsed = parseDiff(diff).files;
    const files = parsed.map((f) => f.path);

    const candidate = join(out, `iteration-${iteration}`);
    cpSync(state.dir, candidate, { recursive: true });
    // A reply without a diff is already an empty-diff violation, so it gets no
    // patch-does-not-apply violation as well.
    const notApplied = files.length ? apply(candidate, parsed, diff, join(out, `iteration-${iteration}.patch`)) : "no diff";
    const after = notApplied ? null : await judge(candidate, iteration);
    const violations = [
      ...guard(diff, state.checker, after?.checker ?? state.checker),
      ...(notApplied && files.length ? [{ rule: "patch-does-not-apply", detail: notApplied }] : []),
    ];
    const accepted = violations.length === 0;
    const errorsAfter = accepted ? errorsIn(after).length : errors.length;
    if (errorsAfter >= errors.length) stalls++;
    if (accepted) state = after;
    else rejected.push({ diff, violations });
    const line = { iteration, errorsBefore: errors.length, errorsAfter, accepted, files, violations, ...(accepted && { dir: candidate }), ms: { model: modelMs, ...after?.ms } };
    iterations.push(line);
    emit(line);
  }

  const remaining = errorsIn(state);
  const outcome = remaining.length
    ? { ok: false, stopped: stalls >= MAX_STALLS ? "no-progress" : "max-iterations", errors: remaining.length }
    : { ok: true, gate: "hvigor", hap: state.build.hap };
  emit(outcome);
  return { ...outcome, iterations, modelCalls };
}
