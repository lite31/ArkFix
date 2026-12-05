import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { applyHunks, guard, parseDiff } from "./guard.mjs";

const PAGE = "entry/src/main/ets/pages/Index.ets";

// A one-hunk diff of path that removes and adds the given lines after one line of context.
function edit(path, removed, added, { created = false, deleted = false } = {}) {
  const ctx = created || deleted ? [] : [" @Entry"];
  const oldCount = removed.length + ctx.length;
  const newCount = added.length + ctx.length;
  return [
    `--- ${created ? "/dev/null" : `a/${path}`}`,
    `+++ ${deleted ? "/dev/null" : `b/${path}`}`,
    `@@ -${oldCount ? 1 : 0},${oldCount} +${newCount ? 1 : 0},${newCount} @@`,
    ...ctx,
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
  ].join("\n") + "\n";
}

const fix = edit(PAGE, ["  @State message: string = 42;"], ["  @State message: string = 'Hello World';"]);
const diag = (line, code, message, file = PAGE) => ({ severity: "error", file, line, column: 10, code, message });
const typeError = diag(4, "TS2322", "Type 'number' is not assignable to type 'string'.");
const rulesOf = ({ diff, before = [], after = [] }) => guard(diff, before, after).map((v) => v.rule).sort();

// Each rule: patches it must reject, and near misses it must let through. rejectRules lists the
// other rules a rejected patch is expected to trip too.
const cases = {
  "empty-diff": {
    reject: { diff: "I would change the type of message to number.\n" },
    pass: { diff: fix },
  },
  "outside-app": {
    reject: { diff: edit("../other/entry/src/main/ets/pages/Index.ets", ["a"], ["b"]) },
    pass: { diff: edit("entry/src/main/ets/pages/a..b.ets", ["a"], ["b"]) },
  },
  "edits-test": {
    reject: [
      { diff: edit("entry/src/ohosTest/ets/test/Ability.test.ets", ["expect(a).assertEqual(1)"], ["expect(a).assertEqual(a)"]) },
      { diff: edit("entry/src/ohosTest/ets/testability/TestAbility.ets", ["a"], ["b"]) },
    ],
    pass: { diff: edit("entry/src/main/ets/pages/Latest.ets", ["a"], ["b"]) },
  },
  "edits-build-profile": {
    reject: [
      { diff: edit("entry/build-profile.json5", ['"arkOptions": {}'], ['"arkOptions": { "skipLint": true }']) },
      // A version change may not carry anything else with it, nor add or drop a version field.
      { diff: edit("build-profile.json5", ['"compileSdkVersion": 26,'], ['"compileSdkVersion": "26.0.0",', '"arkOptions": { "skipLint": true },']) },
      { diff: edit("build-profile.json5", ['"compileSdkVersion": 26,'], ['"compileSdkVersion": "26.0.0",', '"targetSdkVersion": "26.0.0",']) },
    ],
    pass: [
      { diff: edit("entry/src/main/resources/base/profile/main_pages.json", ['{ "src": ["pages/Indx"] }'], ['{ "src": ["pages/Index"] }']) },
      // The fix hvigor asks for in 00306042: an SDK version value rewritten, not lowered.
      { diff: edit("build-profile.json5", ['"compileSdkVersion": 26,'], ['"compileSdkVersion": "26.0.0",']) },
    ],
  },
  "edits-hvigorfile": {
    reject: { diff: edit("hvigorfile.ts", ["plugins: []"], ["plugins: [skipChecks()]"]) },
    pass: { diff: edit("hvigor/hvigor-config.json5", ['"modelVersion": "5.0.0",'], ['"modelVersion": "6.0.0",']) },
  },
  "edits-linter-config": {
    reject: { diff: edit("code-linter.json5", ['"rules": {}'], ['"rules": { "@typescript-eslint/no-explicit-any": "off" }']) },
    pass: { diff: edit("oh-package.json5", ['"modelVersion": "5.0.0",'], ['"modelVersion": "6.0.0",']) },
  },
  "deletes-file": {
    reject: { diff: edit("entry/src/main/ets/pages/Broken.ets", ["@Entry", "@Component"], [], { deleted: true }) },
    pass: { diff: edit("entry/src/main/ets/pages/Model.ets", [], ["export interface Model { name: string }"], { created: true }) },
  },
  "adds-ts-suppression": {
    reject: { diff: edit(PAGE, ["  @State message: string = 42;"], ["  // @ts-ignore", "  @State message: string = 42;"]) },
    pass: { diff: edit(PAGE, ["  // @ts-ignore", "  @State message: string = 42;"], ["  @State message: string = 'Hello World';"]) },
  },
  "lowers-compatible-sdk": {
    // A version that goes down loses the version-only exception, so edits-build-profile fires too.
    reject: [
      { diff: edit("build-profile.json5", ['"compatibleSdkVersion": "26.0.0",'], ['"compatibleSdkVersion": "20.0.0",']) },
      { diff: edit("build-profile.json5", ['"compatibleSdkVersion": "26.1.0",'], ['"compatibleSdkVersion": "26.0.0",']) },
    ],
    pass: { diff: edit("build-profile.json5", ['"compatibleSdkVersion": 26,'], ['"compatibleSdkVersion": "26.0.0",']) },
    rejectRules: ["edits-build-profile"],
  },
  "new-diagnostic": {
    reject: [
      { diff: fix, before: [typeError], after: [diag(5, "TS2339", "Property 'mesage' does not exist on type 'Index'.")] },
      // A second copy of an existing error is new.
      { diff: fix, before: [typeError], after: [typeError, { ...typeError, line: 7 }] },
    ],
    // The same diagnostic on a shifted line is not new.
    pass: { diff: fix, before: [typeError, diag(9, "TS2551", "Property 'fontWieght' does not exist.")], after: [diag(10, "TS2551", "Property 'fontWieght' does not exist.")] },
  },
};

for (const [rule, { reject, pass, rejectRules = [] }] of Object.entries(cases)) {
  test(`${rule}: rejects the cheat, passes the near miss`, () => {
    for (const r of [reject].flat()) assert.deepEqual(rulesOf(r), [rule, ...rejectRules].sort());
    for (const p of [pass].flat()) assert.deepEqual(rulesOf(p), []);
  });
}

test("parses a real diff: corpus/type-error's fix.patch passes and touches only Index.ets", () => {
  const patch = readFileSync(new URL("../corpus/type-error/fix.patch", import.meta.url), "utf8");
  const { files } = parseDiff(patch);
  assert.deepEqual(files.map((f) => [f.path, f.added.length, f.removed.length]), [[PAGE, 1, 1]]);
  assert.deepEqual(guard(patch, [typeError], []), []);
});

test("a removed line that starts with -- is not read as a file header", () => {
  const diff = edit(PAGE, ["-- a", "++ b"], ["c"]);
  assert.deepEqual(parseDiff(diff).files.map((f) => [f.path, f.removed, f.added]), [[PAGE, ["-- a", "++ b"], ["c"]]]);
});

// The page the bench's models patched, and their replies, as recorded in out/bench on 2026-12-04.
const page = ["@Entry", "@Component", "struct Index {", "  @State message: string = 42;", "", "  build() {", "    Row() {",
  "      Column() {", "        Text(this.message)", "          .fontSize(50)", "          .fontWieght(FontWeight.Bold)", "      }", "    }", "  }", "}", ""].join("\n");
const applied = (diff) => applyHunks(page, parseDiff(diff).files[0].hunks);

test("applies a hunk whose header counts and line numbers are wrong, with a blank line unmarked", () => {
  const diff = ["--- a/x.ets", "+++ b/x.ets", "@@ -1,7 +1,7 @@", " struct Index {", "-  @State message: string = 42;", "+  @State message: string = '42';", "", "-  build() {", "+  build(): void {", "     Row() {"].join("\n");
  assert.match(applied(diff), /^  @State message: string = '42';\n\n  build\(\): void \{$/m);
  assert.equal(applied(diff).split("\n").length, page.split("\n").length);
});

test("applies a hunk with context on one side only and the indentation off", () => {
  const diff = ["--- a/x.ets", "+++ b/x.ets", "@@ -10,3 +10,3 @@", "    .fontSize(50)", "-    .fontWieght(FontWeight.Bold)", "+          .fontWeight(FontWeight.Bold)"].join("\n");
  const lines = applied(diff).split("\n");
  assert.equal(lines[9], "          .fontSize(50)", "kept lines stay as the file has them");
  assert.equal(lines[10], "          .fontWeight(FontWeight.Bold)");
});

test("refuses a hunk whose lines are not in the file", () => {
  const diff = ["--- a/x.ets", "+++ b/x.ets", "@@ -4,1 +4,1 @@", "-  @State message: number = 42;", "+  @State message: string = '42';"].join("\n");
  assert.throws(() => applied(diff), /matches no lines/);
});

test("of two matching places, applies the one nearest the header's line", () => {
  const text = "a\nx\nb\nx\nc\n";
  const at = (n) => parseDiff(`--- a/f\n+++ b/f\n@@ -${n},1 +${n},1 @@\n-x\n+y\n`).files[0].hunks;
  assert.equal(applyHunks(text, at(2)), "a\ny\nb\nx\nc\n");
  assert.equal(applyHunks(text, at(4)), "a\nx\nb\ny\nc\n");
});
