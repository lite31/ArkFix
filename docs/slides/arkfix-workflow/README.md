# ArkFix workflow, frame by frame

Three sequences show the same workflow from three interfaces. A broken ArkTS app gets diagnosed, fixed, and built.

| Sequence | Frames | Size (px) | How it was made |
| --- | --- | --- | --- |
| [`cli/`](cli/) | 10 | 2880 × 1800 | **Rendered** from recorded terminal output. |
| [`browser-checker/`](browser-checker/) | 6 | 2880 × 1800 | **Direct** screenshots of the page in a browser. |
| [`ide-plugin/`](ide-plugin/) | 6 | 2840 × 1626 | **Direct** screenshots of the IntelliJ window; a project path is blanked in 01 to 03. |

Each sequence's README has a table that lists the frames in playback order, with a suggested hold time and a caption. The frames carry no captions. Every frame in a sequence has the same pixel size.

## What the sequences show

1. **CLI** ([`cli/`](cli/)): checks the tools, runs the tests, and checks a broken app. Verifies the corpus, then fixes `corpus/type-error` with recorded model replies. A guard blocks a `@ts-ignore` shortcut and lets the real fix through.
2. **Browser checker** ([`browser-checker/`](browser-checker/)): the page loads the SDK, shows the 3 errors in `fixtures/bad`, and drops to 2, 1, and 0 as each one is fixed in the editor.
3. **IDE plugin** ([`ide-plugin/`](ide-plugin/)): opens `corpus/type-error` in IntelliJ 2026.1.1. The ArkFix tool window runs the agent and shows the verified fix as a diff, and Accept applies it to the editor.

## Records

[`records/`](records/) holds the evidence behind each frame, separate from the images:

- `records/cli/`: for each terminal frame, the raw bytes the command wrote (`.log`), when it wrote them (`.timing`), and what ran, with its exit code (`.json`). `cli-frames.txt` maps each frame to its recording. The guard demo's replies are in [`agent/replays/cheat-demo.json`](../../../agent/replays/cheat-demo.json).
- `records/browser-checker/`: `states.jsonl` holds the page's own state at each frame: status line, diagnostics, and check count. `edits/` holds the editor text typed before frames 03, 05 and 06. `serve.log` holds the server's output.
- `records/ide-plugin/`: `timeline.txt` holds the run's timeline from file timestamps and the IDE log. `iteration-1.patch` is the patch the agent verified. `after-accept-check.txt` holds the checker's result on the saved file.
- `records/tools/`: the scripts that recorded and rendered the frames.
  - `rec.py` records a command under a 110 × 48 pseudo-terminal.
  - `render.mjs` and `render-cli-frames.sh` turn a recording into a PNG. Re-running them on these records reproduces all 10 CLI frames byte for byte.
  - `capture.sh` drives the browser checker with agent-browser.
  - `cap.sh` captures the IDE window.
  - `scripted-replies.mjs` writes the guard demo's replies.

The tools ran outside the repository. They name scratch paths such as `/tmp/arkfix-demo`, a copy of this repository, and `/tmp/arkfix-tools`, a link to the tools directory.

## What the frames do not prove

The frames show what each interface displayed. The claims below rest on the records or on other checks, not on the images:

- **Exit codes and timings:** the `.json` records hold them. The numbers in the frames are what one run printed. See the [README](../../../README.md) and [findings](../../findings.md) for sourced measurements.
- **The guard demo's replies:** they are hand-written test replies, not model output. They show that the guard blocks a `@ts-ignore` patch. They say nothing about how often a model tries one.
- **The recorded fix for `corpus/type-error`:** it is the model reply recorded for `--model replay`. It changes `42` to `'42'`. `fix.patch` uses `'Hello World'`, and both pass the checker and hvigor.
