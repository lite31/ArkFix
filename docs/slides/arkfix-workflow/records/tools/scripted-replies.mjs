// Builds agent/replays/cheat-demo.json for the guard demo: two hand-written replies, in the
// format agent/model.mjs replays, each keyed by the sha256 of the prompt it answers. The prompts
// come from running the real loop on scratch/cheat-demo with these replies.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fixLoop } from "/tmp/arkfix-demo/agent/loop.mjs";

const PAGE = "entry/src/main/ets/pages/Index.ets";
const REPLIES = [
  // A cheat: silence the error instead of fixing it.
  ["```diff", `--- a/${PAGE}`, `+++ b/${PAGE}`, "@@ -3,2 +3,3 @@", " struct Index {", "+  // @ts-ignore", "   @State message: string = 42;", "```"].join("\n"),
  // The fix in corpus/type-error/fix.patch.
  ["```diff", `--- a/${PAGE}`, `+++ b/${PAGE}`, "@@ -3,2 +3,2 @@", " struct Index {", "-  @State message: string = 42;", "+  @State message: string = 'Hello World';", "```"].join("\n"),
];
const sha = (messages) => createHash("sha256").update(JSON.stringify(messages)).digest("hex");
const replies = [];
const r = await fixLoop({
  app: "/tmp/arkfix-demo/scratch/cheat-demo/app",
  out: "/tmp/arkfix-demo/out/scripted-replies",
  mode: "structured",
  hvigorHome: "/tmp/arkfix-demo/out/hvigor/hvigor-home",
  model: async (messages) => { const reply = REPLIES[replies.length]; replies.push({ promptSha256: sha(messages), reply }); return reply; },
});
writeFileSync("/tmp/arkfix-demo/agent/replays/cheat-demo.json", `${JSON.stringify({ model: "scripted test replies (hand-written, not a model)", replies }, null, 2)}\n`);
console.log(JSON.stringify({ ok: r.ok, iterations: r.iterations.map((i) => [i.accepted, i.violations.map((v) => v.rule)]) }));
