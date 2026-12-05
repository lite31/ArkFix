# CLI sequence

Ten frames of the repository's commands, run in `/tmp/arkfix-demo`, a copy of this repository, with `ARKFIX_TOOLS=/tmp/arkfix-tools`.

**Rendered, not screenshots.** [`rec.py`](../records/tools/rec.py) recorded each command's terminal output under a 110 × 48 pseudo-terminal. [`render.mjs`](../records/tools/render.mjs) drew it with the same columns and colors. The rendering adds only the prompt line with the command and a cursor. Frames 04 and 08 show the output up to 60 s and 20 s into the run, cut using the `.timing` file. Every frame is 2880 × 1800 px. The recordings are in [`records/cli/`](../records/cli/), and [`cli-frames.txt`](../records/cli/cli-frames.txt) maps frames to recordings.

| Frame filename | Suggested hold | What it shows | Caption (if needed) |
| --- | --- | --- | --- |
| `01-setup-check.png` | 3 s | `task setup:check`: all 5 tools present, 0.0 MiB downloaded, exit 0. | Setup finds every tool already installed. |
| `02-npm-test.png` | 5 s | `npm test`: 19 tests, 19 pass, including one "rejects the cheat, passes the near miss" test per guard rule. | Each guard rule has a test with a patch it must block. |
| `03-check-broken-app.png` | 4 s | `check.cjs` on `corpus/type-error`: `ok: false`, one diagnostic, TS2322 at 4:10, "Type 'number' is not assignable to type 'string'." | The checker returns structured diagnostics in about 1.6 s. |
| `04-corpus-verify-running.png` | 2 s | `npm run corpus:verify` 60 s in: 3 of 8 apps verified. | |
| `05-corpus-verify-done.png` | 5 s | All 8 corpus apps `ok`: each fails with its expected code from the checker or hvigor, and builds once `fix.patch` is applied. | Every broken app fails the way it should, and its fix builds. |
| `06-fix-type-error.png` | 5 s | `npm run fix -- corpus/type-error --model replay`: iteration 1 goes from 1 to 0 errors and is accepted, then `{"ok":true,"gate":"hvigor","hap":…}`. | One verified patch, then one hvigor build. |
| `07-diff-verified-fix.png` | 4 s | `diff -u` between the app and the agent's iteration-1 copy: line 4 becomes `'42'`. Exit 1 is diff's "files differ". | The fix the recorded reply made. |
| `08-guard-rejects-cheat.png` | 4 s | `npm run fix -- demo/cheat-demo --model replay` 20 s in: iteration 1 is `accepted: false`, blocked by `adds-ts-suppression` and `new-diagnostic`. | A `@ts-ignore` patch is blocked. Its replies are hand-written. |
| `09-guard-then-accepts-fix.png` | 5 s | The same run at the end: iteration 2 is accepted with 0 errors, then hvigor builds the `.hap`. | After the block, the real fix goes through. |
| `10-rejected-patch.png` | 3 s | `cat` of the blocked patch: it adds `// @ts-ignore` above line 4. | The patch the guard refused. |

## Notes

- **Frames 08 to 10:** they use [`demo/cheat-demo`](../../../../demo/cheat-demo/), a copy of `corpus/type-error/app`, with hand-written replies in [`agent/replays/cheat-demo.json`](../../../../agent/replays/cheat-demo.json). [`scripted-replies.mjs`](../records/tools/scripted-replies.mjs) wrote that file, from an earlier copy at `scratch/cheat-demo`; the prompts hold only app-relative paths, so the same replies answer `demo/cheat-demo`. [`docs/media/guard-blocks-cheat.gif`](../../../media/guard-blocks-cheat.gif) shows the same three states, rendered from the same recordings at 1180 × 384 CSS px.
- **Paths in the output:** `/private/tmp/arkfix-demo` in frame 03 is the copy's real path. macOS resolves `/tmp` to `/private/tmp`.
