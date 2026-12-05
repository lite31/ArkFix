// Fixes an ArkTS app with a model, accepting only patches the checker and the guard rules accept.
//
//   node agent/fix.mjs <app dir> --model <replay | gateway model ID> [--record]
//
// <app dir> is an app, or a corpus entry holding app/. Works on copies under out/agent/<name>/;
// the app is never written. The loop is agent/loop.mjs; the model sees the bench's structured view
// (agent/context.mjs): the diagnostics as JSON, the SDK declarations they name, and the app's
// files. Prints one JSON line per iteration and one for the outcome; exits 0 only when hvigor
// built a .hap.
//
// --model replay answers from agent/replays/<name>.json; --record writes that file from a live model.
import { existsSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { fixLoop } from "./loop.mjs";
import { createModel } from "./model.mjs";

const { values: opts, positionals } = parseArgs({ allowPositionals: true, options: { model: { type: "string" }, record: { type: "boolean" } } });
if (positionals.length !== 1 || !opts.model) {
  console.error("usage: node agent/fix.mjs <app dir> --model <replay | gateway model ID> [--record]");
  process.exit(2);
}
const lab = fileURLToPath(new URL("..", import.meta.url));
const target = resolve(positionals[0]);
const name = basename(target);
const result = await fixLoop({
  app: existsSync(join(target, "app")) ? join(target, "app") : target,
  out: join(lab, "out/agent", name),
  model: createModel(opts.model, { replayFile: join(lab, "agent/replays", `${name}.json`), record: opts.record }),
  mode: "structured",
  hvigorHome: join(lab, "out/hvigor/hvigor-home"),
  // Paths print relative to the lab, so the plugin and a reader find them from there.
  emit: (line) => console.log(JSON.stringify({ ...line, ...(line.hap && { hap: relative(lab, line.hap) }), ...(line.dir && { dir: relative(lab, line.dir) }) })),
});
process.exit(result.ok ? 0 : 1);
