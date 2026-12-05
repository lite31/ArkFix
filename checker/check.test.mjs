import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkApp } from "./run.mjs";

const lab = fileURLToPath(new URL("..", import.meta.url));
const out = mkdtempSync(join(tmpdir(), "arkfix-test-"));
after(() => rmSync(out, { recursive: true, force: true }));

function check(fixture) {
  const app = join(lab, "fixtures", fixture);
  return { page: join(app, "entry/src/main/ets/pages/Index.ets"), result: checkApp(app, join(out, fixture)) };
}

test("fixtures/bad has exactly the three planted errors", () => {
  const { page, result } = check("bad");
  assert.equal(result.ok, false);
  const errors = result.diagnostics
    .filter((d) => d.severity === "error")
    .sort((a, b) => a.line - b.line || a.column - b.column);
  assert.deepEqual(errors.map((d) => `${d.line}:${d.column}`), ["4:10", "5:17", "11:10"]);
  assert.deepEqual(errors.map((d) => d.code), ["TS2322", "arkts-no-any-unknown", "TS2551"]);
  for (const d of errors) assert.equal(d.file, page);
  assert.match(errors[1].message, /\(arkts-no-any-unknown\)$/);
  assert.equal(errors.filter((d) => d.message.includes("arkts-no-any-unknown")).length, 1);
});

test("fixtures/ok passes", () => {
  const { result } = check("ok");
  assert.equal(result.ok, true);
  assert.equal(typeof result.ms, "number");
});

// textContentAlign is @since 21. hvigor builds it for an API 26 app, so the checker must report
// nothing: no crash, and no TS28007 "supported since" warning the guard would count as new.
test("fixtures/new-api, which calls an API newer than 20, passes with no diagnostics", () => {
  const { result } = check("new-api");
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.ok, true);
});
