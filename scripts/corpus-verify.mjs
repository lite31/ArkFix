// Proves every app in corpus/ has the answer its expected.json claims, and that fix.patch fixes it.
//
//   node scripts/corpus-verify.mjs [name...]
//
// corpus/<name>/ holds app/ (an app with planted errors, most of them build/hello with one),
// expected.json ({ planted, tool, codes }), and fix.patch (the correct fix, relative to app/).
// For each app:
//   1. Unpatched, the tool in expected.json reports exactly the expected error codes: check.cjs
//      for code errors (linter rule or TS code), hvigor assembleHap for config errors.
//   2. With fix.patch applied, hvigor assembleHap builds a .hap.
// Works on copies under out/corpus/; corpus/ is never written. Prints one line per app and
// exits 1 if any app fails. Build logs go to out/corpus/<name>/*.log.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import * as hv from "../build/hvigor.mjs";
import { checkApp } from "../checker/run.mjs";

const lab = fileURLToPath(new URL("..", import.meta.url));
const corpus = join(lab, "corpus");
const out = join(lab, "out/corpus");
const home = join(out, "hvigor-home");

const build = (dir, log) => hv.build(dir, { home, log });

// The codes the tool reports for the unpatched app, sorted; "?" for an error without a code.
async function codesOf(tool, dir, name) {
  if (tool === "checker") {
    const r = checkApp(dir, join(out, name, "check"));
    return r.diagnostics.filter((d) => d.severity === "error").map((d) => d.code ?? "?").sort();
  }
  const r = await build(dir, join(out, name, "broken.log"));
  return r.ok ? [] : r.errors.map((e) => e.code).sort();
}

async function verify(name) {
  const dir = join(corpus, name);
  const expected = JSON.parse(readFileSync(join(dir, "expected.json"), "utf8"));
  const want = [...expected.codes].sort();
  rmSync(join(out, name), { recursive: true, force: true }); // no state from an earlier run
  const broken = hv.copyApp(join(dir, "app"), join(out, name, "broken"));
  const got = await codesOf(expected.tool, broken, name);
  const problems = [];
  if (got.join() !== want.join()) problems.push(`${expected.tool} reported [${got}], expected [${want}]`);

  const fixed = hv.copyApp(join(dir, "app"), join(out, name, "fixed"));
  try {
    execFileSync("patch", ["-p1", "-s", "-F0", "-d", fixed, "-i", join(dir, "fix.patch")], { stdio: "pipe" });
    const r = await build(fixed, join(out, name, "fixed.log"));
    if (!r.ok) problems.push(`patched build failed with [${r.errors.map((e) => e.code)}]`);
    else return { problems, fixedMs: r.wallMs, want, expected };
  } catch (e) {
    problems.push(`fix.patch does not apply: ${String(e.stdout || e.message).trim()}`);
  }
  return { problems, want, expected };
}

const names = process.argv.slice(2).length ? process.argv.slice(2) : readdirSync(corpus).filter((n) => !n.startsWith(".")).sort();
let failed = 0;
for (const name of names) {
  const { problems, fixedMs, want, expected } = await verify(name);
  if (problems.length) failed++;
  console.log(problems.length
    ? `FAIL ${name}: ${problems.join("; ")} (logs in ${relative(lab, join(out, name))})`
    : `ok   ${name}: ${expected.tool} reports ${want.join(", ")}; fix.patch builds in ${(fixedMs / 1000).toFixed(0)} s`);
}
process.exit(failed ? 1 : 0);
