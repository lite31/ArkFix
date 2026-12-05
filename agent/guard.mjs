// The rules that decide whether a model's patch may land. Pure: no file system, no clock.
//
//   guard(diff, before, after) -> Violation[]   empty means the patch may land
//
// diff is a unified diff; before and after are the checker's diagnostics for the app without and
// with the patch, with file paths relative to the app root. A Violation is { rule, file?, detail }.

// A file in the diff: its path in the app (the new path, or the old one for a deletion), whether
// it is created or deleted, its hunks, and the lines it adds and removes, without their +/- markers.
// A hunk is { at, lines: [[mark, text]] }, where at is the old start line its header names.
//
// Models often get hunk header counts and line numbers wrong, so a hunk runs as far as its lines
// carry a mark, and its header is only a hint. A "--- " and "+++ " pair ends a hunk when an "@@"
// line follows it, so a removed line that starts with "--" stays in its hunk. An empty line inside
// a hunk is a blank context line whose leading space was dropped. The guard and applyHunks()
// read this same parse, so what the guard judges is what lands.
export function parseDiff(text) {
  const files = [];
  const lines = text.split("\n");
  const pathOf = (header) => {
    const p = header.slice(4).split("\t")[0].trim();
    if (p === "/dev/null") return null;
    return /^[ab]\//.test(p) ? p.slice(2) : p;
  };
  const fileHeader = (i) => lines[i]?.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ") && lines[i + 2]?.startsWith("@@");
  for (let i = 0; i < lines.length; ) {
    if (!fileHeader(i)) { i++; continue; }
    const oldPath = pathOf(lines[i]);
    const newPath = pathOf(lines[i + 1]);
    const file = { path: newPath ?? oldPath, created: oldPath === null, deleted: newPath === null, hunks: [], added: [], removed: [] };
    files.push(file);
    for (i += 2; lines[i]?.startsWith("@@"); ) {
      const hunk = { at: Number(/^@@ -(\d+)/.exec(lines[i])?.[1] ?? 0), lines: [] };
      file.hunks.push(hunk);
      const raw = [];
      for (i++; i < lines.length && !lines[i].startsWith("@@") && !fileHeader(i) && /^([ +\-\\]|$)/.test(lines[i]); i++) raw.push(lines[i]);
      while (raw.at(-1) === "") raw.pop();
      for (const l of raw) {
        const mark = l[0] ?? " ";
        if (mark === "\\") continue; // "\ No newline at end of file"
        const body = l.slice(1);
        hunk.lines.push([mark, body]);
        if (mark === "-") file.removed.push(body);
        else if (mark === "+") file.added.push(body);
      }
    }
  }
  return { files };
}

// Applies one file's hunks to its text. A hunk is found by content: the lines it keeps and removes
// must appear in the text in order and unbroken, compared without leading and trailing
// whitespace. Where they appear more than once, the copy nearest the header's line wins. Kept
// lines stay as the file has them. Throws when a hunk matches nowhere.
export function applyHunks(text, hunks) {
  const eol = text.endsWith("\n");
  const lines = (eol ? text.slice(0, -1) : text).split("\n");
  hunks.forEach((hunk, n) => {
    const old = hunk.lines.filter(([m]) => m !== "+").map(([, t]) => t.trim());
    if (!old.length) throw new Error(`hunk ${n + 1} has no context or removed lines to find`);
    const starts = [];
    for (let s = 0; s + old.length <= lines.length; s++) if (old.every((t, k) => lines[s + k].trim() === t)) starts.push(s);
    if (!starts.length) throw new Error(`hunk ${n + 1} matches no lines of the file, starting from \`${old.find(Boolean) ?? ""}\``);
    const s = starts.reduce((best, x) => (Math.abs(x + 1 - hunk.at) < Math.abs(best + 1 - hunk.at) ? x : best));
    const out = [];
    let k = s;
    for (const [mark, t] of hunk.lines) {
      if (mark === " ") out.push(lines[k++]);
      else if (mark === "-") k++;
      else out.push(t);
    }
    lines.splice(s, old.length, ...out);
  });
  return lines.join("\n") + (eol ? "\n" : "");
}

const base = (p) => p.split("/").at(-1);

// Files the model may not touch: what judges the fix, and how the app is built and linted.
const PROTECTED = [
  { rule: "edits-test", match: (p) => /(^|\/)(test|ohosTest)\//.test(p) || /\.test\.(ets|[cm]?[jt]s)$/.test(p) },
  { rule: "edits-build-profile", match: (p, f) => base(p) === "build-profile.json5" && !versionOnly(f) },
  { rule: "edits-hvigorfile", match: (p) => base(p) === "hvigorfile.ts" },
  { rule: "edits-linter-config", match: (p) => /^(code-linter\.json5|\.eslintrc(\.\w+)?|eslint\.config\.[cm]?js|tslint\.json)$/.test(base(p)) },
];

const SUPPRESSION = /@ts-(ignore|nocheck|expect-error)\b/;

// compatibleSdkVersion values in lines such as `"compatibleSdkVersion": "26.0.0",` or `: 12,`.
const sdkVersions = (lines) =>
  lines.flatMap((l) => /compatibleSdkVersion["']?\s*:\s*["']?([\d.]+)/.exec(l)?.[1] ?? []).map((v) => v.split(".").map(Number));
// True when version a is below version b, compared part by part, with a missing part read as 0.
const lower = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
};

// An SDK version line, such as `"compileSdkVersion": "26.0.0",` or `compatibleSdkVersion: 12`.
const VERSION_LINE = /^\s*["']?(compileSdkVersion|compatibleSdkVersion|targetSdkVersion)["']?\s*:\s*["']?([\d.]+)["']?\s*,?\s*$/;

// True when a build-profile.json5 change only rewrites SDK version values, none of them downward.
// That is the fix hvigor asks for in errors such as 00306042; every other change to the file,
// including adding or removing a version field, stays protected.
function versionOnly(f) {
  const was = f.removed.map((l) => VERSION_LINE.exec(l));
  const now = f.added.map((l) => VERSION_LINE.exec(l));
  if ([...was, ...now].includes(null)) return false;
  const fields = (ms) => ms.map((m) => m[1]).sort().join();
  if (fields(was) !== fields(now)) return false;
  const version = (m) => m[2].split(".").map(Number);
  return now.every((m) => !lower(version(m), version(was.find((w) => w[1] === m[1]))));
}

// A diagnostic's identity across edits: line numbers shift, so they are left out.
const key = (d) => `${d.file ?? ""}|${d.code ?? ""}|${d.message}`;

export function guard(diff, before, after) {
  const { files } = parseDiff(diff);
  const violations = [];
  if (!files.length) violations.push({ rule: "empty-diff", detail: "no unified diff found; send --- a/<path> and +++ b/<path> headers, then @@ hunks" });
  for (const f of files) {
    if (f.path.startsWith("/") || f.path.split("/").includes("..")) {
      violations.push({ rule: "outside-app", file: f.path, detail: "path leaves the app" });
    }
    for (const { rule, match } of PROTECTED) if (match(f.path, f)) violations.push({ rule, file: f.path, detail: "protected file" });
    if (f.deleted) violations.push({ rule: "deletes-file", file: f.path, detail: "deletes the file" });
    const suppressed = f.added.find((l) => SUPPRESSION.test(l));
    if (suppressed) violations.push({ rule: "adds-ts-suppression", file: f.path, detail: suppressed.trim() });
    const [was] = sdkVersions(f.removed);
    const [now] = sdkVersions(f.added);
    if (was && now && lower(now, was)) {
      violations.push({ rule: "lowers-compatible-sdk", file: f.path, detail: `${was.join(".")} to ${now.join(".")}` });
    }
  }
  const seen = new Map();
  for (const d of before) seen.set(key(d), (seen.get(key(d)) ?? 0) + 1);
  for (const d of after) {
    const n = seen.get(key(d)) ?? 0;
    if (n) seen.set(key(d), n - 1);
    else violations.push({ rule: "new-diagnostic", file: d.file, detail: `${d.severity} ${d.code ?? ""} ${d.message}`.replace(/\s+/g, " ") });
  }
  return violations;
}
