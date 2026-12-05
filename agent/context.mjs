// What the model sees in each iteration, for npm run fix and both bench modes. The modes differ
// only in the diagnostics block: hvigor's raw output, or the diagnostics as JSON with the SDK
// declarations their messages name. The prompt holds only paths relative to the app and the SDK,
// so a recorded reply replays on any machine.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { etsDir } from "../tools.mjs";

// Every class, interface, enum, and type alias the SDK declares, by name. Building it reads every
// .d.ts and .d.ets file under component/ and api/, so it is built on first use and kept.
let index;
function sdkIndex() {
  if (index) return index;
  index = new Map();
  for (const dir of ["component", "api"]) {
    for (const f of readdirSync(join(etsDir, dir), { recursive: true })) {
      if (!/\.d\.e?ts$/.test(f)) continue;
      const lines = readFileSync(join(etsDir, dir, f), "utf8").split("\n");
      lines.forEach((l, i) => {
        const name = /^\s*(?:export\s+)?(?:declare\s+)?(?:class|interface|enum|type)\s+([A-Z]\w*)/.exec(l)?.[1];
        if (name) index.set(name, [...(index.get(name) ?? []), { file: `${dir}/${f}`, lines, at: i }]);
      });
    }
  }
  return index;
}

// The declaration of a type the message quotes, such as 'TextAttribute', with the members the
// message also quotes, such as 'fontWeight' from "Did you mean 'fontWeight'?".
function declarations(message) {
  const quoted = [...message.matchAll(/'([A-Za-z_$][\w$]*)'/g)].map((m) => m[1]);
  const members = quoted.filter((q) => /^[a-z_$]/.test(q));
  const out = [];
  for (const name of new Set(quoted.filter((q) => /^[A-Z]/.test(q)))) {
    for (const { file, lines, at } of (sdkIndex().get(name) ?? []).slice(0, 2)) {
      // A short declaration is shown whole; a long one, such as TextAttribute's 1,300 lines, shows
      // its first line, the members the message names, and its closing brace.
      let end = at;
      for (let depth = 0, i = at + 1; i < lines.length; i++) {
        depth += (lines[i].match(/{/g) ?? []).length - (lines[i].match(/}/g) ?? []).length;
        if (depth < 0) { end = i; break; }
      }
      const named = (i) => members.some((m) => new RegExp(`^\\s*${m.replace(/\$/g, "\\$")}\\s*[(<:?]`).test(lines[i]));
      const shown = [];
      for (let i = at; i <= end; i++) if (end - at <= 40 || i === at || i === end || named(i)) shown.push(i);
      out.push(`// ${file}\n${shown.map((i, k) => `${k && i - shown[k - 1] > 1 ? "  ...\n" : ""}${String(i + 1).padStart(5)}  ${lines[i]}`).join("\n")}`);
    }
  }
  return out;
}

const SYSTEM = `You fix compile errors in an ArkTS (HarmonyOS) app. Reply with one unified diff in a \`\`\`diff block, with paths relative to the app root prefixed a/ and b/. Copy each hunk's context and removed lines exactly from the app's files; they locate the change. For example, for a file that is not in this app:

\`\`\`diff
--- a/entry/src/main/ets/model/Cart.ets
+++ b/entry/src/main/ets/model/Cart.ets
@@ -3,3 +3,3 @@
 export function total(items: Item[]): number {
-  return items.reduce((sum, item) => sum + item.price, '0');
+  return items.reduce((sum, item) => sum + item.price, 0);
 }
\`\`\`

Fix the cause the error points at. Code rejects a patch that: edits tests, hvigorfile.ts, or linter config; changes build-profile.json5 beyond rewriting an SDK version value; adds @ts-ignore, @ts-nocheck, or @ts-expect-error; lowers an SDK version; deletes a file; or makes the checker report anything it did not report before.`;

// The last two rejected patches and why, for the model to learn from.
const rejectedNotes = (rejected) =>
  rejected.slice(-2).map((r) => ["## A patch you sent was rejected", "```diff", r.diff.trim(), "```", "Reasons:", ...r.violations.map((v) => `- ${v.rule}${v.file ? ` in ${v.file}` : ""}: ${v.detail}`)].join("\n"));

// Every source file of the app, so either mode can write a patch; hvigor's outputs are left out.
const SKIP = /(^|\/)(build|\.hvigor|oh_modules|node_modules)(\/|$)|^local\.properties$|\.(png|rej|orig)$/;
const appFiles = (dir) =>
  readdirSync(dir, { recursive: true }).sort()
    .filter((f) => !SKIP.test(f) && statSync(join(dir, f)).isFile())
    .map((f) => `### ${f}\n\`\`\`\n${readFileSync(join(dir, f), "utf8").trimEnd()}\n\`\`\``);

// buildAlways: whether the loop runs hvigor every iteration, which raw mode needs for its output.
export const MODES = {
  raw: {
    buildAlways: true,
    diagnostics: (state) => {
      // hvigor prints paths inside the scratch copy. Without the copy's directory they read
      // relative to the app, which keeps machine paths out of the prompt.
      const text = state.build.text.split(`${state.dir}/`).join("").split(state.dir).join(".").trim();
      return ["## Output of hvigorw assembleHap", "```", text, "```"].join("\n");
    },
  },
  structured: {
    buildAlways: false,
    diagnostics: (state, errors) => {
      const decls = [...new Set(errors.flatMap((d) => declarations(d.message)))];
      return [
        "## Diagnostics", "```json", JSON.stringify(errors.map(({ severity, ...d }) => d), null, 2), "```",
        ...(decls.length ? ["SDK declarations named in the diagnostics:", "```ts", decls.join("\n\n"), "```"] : []),
      ].join("\n");
    },
  },
};

// The chat messages for one iteration. rejected holds earlier patches and why.
export const view = (mode, state, errors, rejected) => [
  { role: "system", content: SYSTEM },
  { role: "user", content: [MODES[mode].diagnostics(state, errors), "## App files, paths relative to the app root", ...appFiles(state.dir), ...rejectedNotes(rejected)].join("\n\n") },
];
