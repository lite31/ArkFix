# Browser checker sequence

Six frames of the browser checker (`npm run web`) running `check.cjs` in a web worker on `fixtures/bad`, with the three errors fixed one at a time.

**Direct captures.** [`capture.sh`](../records/tools/capture.sh) drove the page at `http://127.0.0.1:8799/` with agent-browser, at a 1440 × 900 viewport at 2x, so every frame is 2880 × 1800 px. At each frame it also read the page's status line, diagnostics and check count into [`states.jsonl`](../records/browser-checker/states.jsonl). The server packed 1157 SDK files into 26.8 MiB ([`serve.log`](../records/browser-checker/serve.log)). The editor starts with `fixtures/bad/entry/src/main/ets/pages/Index.ets`, copied in [`edits/0-bad.ets`](../records/browser-checker/edits/0-bad.ets). Frames 03, 05 and 06 follow typing [`1.ets`](../records/browser-checker/edits/1.ets), [`2.ets`](../records/browser-checker/edits/2.ets) and [`3.ets`](../records/browser-checker/edits/3.ets). Each edit fixes one line.

| Frame filename | Suggested hold | What it shows | Caption (if needed) |
| --- | --- | --- | --- |
| `01-page-loading.png` | 2 s | Status "Downloading SDK and checking…", no diagnostics yet. | The page downloads the packed SDK once. |
| `02-three-errors.png` | 5 s | Status "3 errors": 5:17 `arkts-no-any-unknown`, 4:10 TS2322 "Type 'number' is not assignable to type 'string'.", 11:10 "Property 'fontWieght' does not exist on type 'TextAttribute'". | The same 3 errors the CLI checker reports for `fixtures/bad`. |
| `03-edit-checking.png` | 2 s | Line 4 changed to `'Hello World'`; status "Checking…" while the previous 3 diagnostics stay listed. | |
| `04-two-errors.png` | 3 s | Status "2 errors": 5:17 and 11:10 remain. | |
| `05-one-error.png` | 3 s | `extra: any` changed to `extra: string`; status "1 errors": 11:10 remains. | |
| `06-no-errors.png` | 4 s | `fontWieght` changed to `fontWeight`; status "No errors". | All three errors fixed in the editor, checked in the browser. |

## Notes

- **"1 errors"** is the page's own wording.
- **Check times:** the frames do not show how long each check took. `states.jsonl` holds each frame's timestamp, about 1 to 2.5 s apart. `npm run web:bench` measures load and check times; see [findings](../../../findings.md#the-checker-runs-in-a-browser).
- **Server location:** it ran from the repository itself, not from `/tmp/arkfix-demo`. A first attempt from the copy, with `ARKFIX_TOOLS` pointing at a symlink, packed 0 files ([`serve-symlinked-tools.log`](../records/browser-checker/serve-symlinked-tools.log)). That run produced no frames. The cause is not yet confirmed.
