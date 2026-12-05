// Renders one recorded terminal session (a rec.py log plus its .json record) as an HTML page
// that looks like the terminal did: same 110 columns, same colors, the command on a prompt line.
//
//   node render.mjs <log> <record.json> <out.html> [first line] [line count]
//
// The log's bytes are replayed through a small terminal model: \r, \n, \b, auto-wrap at 110
// columns, SGR colors, and erase-in-line. Other control sequences are dropped. Nothing is
// added to or removed from the output text except the window of lines asked for.
import { readFileSync, writeFileSync } from "node:fs";

const [logFile, recordFile, outFile, firstArg, countArg] = process.argv.slice(2);
const COLS = 110;
const record = JSON.parse(readFileSync(recordFile, "utf8"));
// UNTIL=<seconds> renders only the bytes the command had written by then, from <log>'s .timing
// file: the terminal as it looked while the command still ran.
const until = process.env.UNTIL === undefined ? Infinity : Number(process.env.UNTIL);
let bytes = readFileSync(logFile);
if (until !== Infinity) {
	let n = 0;
	for (const l of readFileSync(logFile.replace(/\.log$/, ".timing"), "utf8").trim().split("\n")) {
		const [t, len] = l.split(" ").map(Number);
		if (t > until) break;
		n += len;
	}
	bytes = bytes.subarray(0, n);
}
const raw = bytes.toString("utf8");
const running = until !== Infinity;

const PALETTE = ["#2e3436", "#ef5350", "#8ae234", "#fce94f", "#729fcf", "#ad7fa8", "#34e2e2", "#d3d7cf"];
const BRIGHT = ["#888a85", "#ff6e6e", "#b5f56b", "#fff38a", "#9fc3ff", "#d6a6d1", "#7ff7f7", "#ffffff"];
const lines = [[]];
let row = 0, col = 0;
let style = {};
const put = (ch) => {
	if (col >= COLS) { row++; col = 0; lines[row] ??= []; }
	lines[row][col++] = { ch, style };
};
for (let i = 0; i < raw.length; i++) {
	const c = raw[i];
	if (c === "\x1b" && raw[i + 1] === "[") {
		const m = /^\x1b\[([?\d;]*)([A-Za-z])/.exec(raw.slice(i));
		if (!m) continue;
		i += m[0].length - 1;
		const params = m[1].split(";").filter((p) => p !== "").map(Number);
		if (m[2] === "m") {
			if (!params.length) params.push(0);
			for (let k = 0; k < params.length; k++) {
				const p = params[k];
				if (p === 0) style = {};
				else if (p === 1) style = { ...style, bold: true };
				else if (p === 2) style = { ...style, dim: true };
				else if (p === 22) style = { ...style, bold: false, dim: false };
				else if (p >= 30 && p <= 37) style = { ...style, fg: (style.bold ? BRIGHT : PALETTE)[p - 30] };
				else if (p >= 90 && p <= 97) style = { ...style, fg: BRIGHT[p - 90] };
				else if (p === 39) style = { ...style, fg: undefined };
				else if (p === 38 && params[k + 1] === 5) { const n = params[k + 2]; style = { ...style, fg: n < 8 ? PALETTE[n] : n < 16 ? BRIGHT[n - 8] : undefined }; k += 2; }
			}
		} else if (m[2] === "K") lines[row].length = col;
		else if (m[2] === "G") col = Math.max(0, (params[0] ?? 1) - 1);
		continue;
	}
	if (c === "\x1b") { i++; continue; }
	if (c === "\r") { col = 0; continue; }
	if (c === "\n") { row++; col = 0; lines[row] ??= []; continue; }
	if (c === "\b") { col = Math.max(0, col - 1); continue; }
	if (c === "\t") { do put(" "); while (col % 8); continue; }
	if (c < " ") continue; // other C0 controls, such as the ^D script(1) writes for stdin's end
	put(c);
}
while (lines.length && lines.at(-1).every((x) => !x || x.ch === " ")) lines.pop();
// script(1) leaves the cursor-movement residue of its ^D on an otherwise empty first row.
if (lines.length && lines[0].every((x) => !x || x.ch === " ")) lines.shift();

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const html = (cells) => {
	let out = "", cur = null, buf = "";
	const flush = () => {
		if (!buf) return;
		const css = cur ? [cur.fg && `color:${cur.fg}`, cur.bold && "font-weight:700", cur.dim && "opacity:.65"].filter(Boolean).join(";") : "";
		out += css ? `<span style="${css}">${esc(buf)}</span>` : esc(buf);
		buf = "";
	};
	for (const cell of cells) {
		const s = cell?.style ?? {};
		if (s !== cur) { flush(); cur = s; }
		buf += cell?.ch ?? " ";
	}
	flush();
	return out;
};

const first = Number(firstArg ?? 0);
const count = countArg ? Number(countArg) : lines.length - first;
const shown = lines.slice(first, first + count);
// The prompt and the command, wrapped at COLS like the terminal would.
const PROMPT = "/tmp/arkfix-demo $ ";
const typed = (PROMPT + record.command).match(new RegExp(`.{1,${COLS}}`, "g")).join("\n");
const prompt = first === 0
	? `<span style="color:#8ae234">/tmp/arkfix-demo</span> <span style="color:#729fcf">$</span> ${esc(typed.slice(PROMPT.length))}\n`
	: "";
const end = first + count < lines.length ? ""
	: running ? `<span class="cursor"> </span>`
	: `<span style="color:#8ae234">/tmp/arkfix-demo</span> <span style="color:#729fcf">$</span> <span class="cursor"> </span>`;
writeFileSync(outFile, `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;background:#1e1f22;}
pre{margin:0;padding:22px 26px;font:17px/1.32 Menlo,"SF Mono",monospace;color:#d3d7cf;white-space:pre;}
.cursor{background:#d3d7cf;}
</style><pre>${prompt}${shown.map(html).join("\n")}${shown.length && end ? "\n" : ""}${end}</pre>`);
console.log(`${logFile}: ${lines.length} lines, rendered ${first} to ${first + shown.length - 1}`);
