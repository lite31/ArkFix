# IDE plugin sequence

Six frames of the ArkFix tool window fixing `corpus/type-error`. It runs in IntelliJ IDEA Community 2026.1.1, the platform DevEco Studio uses, started with `task ide-run`.

**Direct captures**, with one edit noted below. `screencapture -l` captured the IDE window, set to 1420 × 813 points, so every frame is 2840 × 1626 px. [`cap.sh`](../records/tools/cap.sh) saved a frame only once two captures 2.5 s apart were identical, because the window's image lags the UI by a few seconds. Frame 03 instead comes from a burst of one capture per second after Fix project was clicked. The plugin ran `agent/fix.mjs --model replay` on the open project, with the recorded model reply. [`timeline.txt`](../records/ide-plugin/timeline.txt) gives each step's time, the files the run wrote, and the IDE log check.

| Frame filename | Suggested hold | What it shows | Caption (if needed) |
| --- | --- | --- | --- |
| `01-project-open.png` | 3 s | `corpus/type-error` open, `Index.ets` in the editor with line 4 `@State message: string = 42;`. | A broken app: a number assigned to a string. |
| `02-tool-window-idle.png` | 2 s | The ArkFix tool window: Model `replay`, Fix project, an empty list, Accept and Reject fix disabled, "Runs agent/fix.mjs on this project". | |
| `03-agent-running.png` | 2 s | After Fix project: the button reads Stop, the status reads "Running the agent with replay…". | The plugin runs the agent CLI and streams its JSON lines. |
| `04-verified-diff.png` | 6 s | The rows "Iteration 1 1 → 0 errors verified fix Index.ets accept or reject below" and "Built entry-default-unsigned.hap". The diff tab "ArkFix iteration 1" shows `42` → `'42'`, headed "Verified fix, 1 → 0 errors". | The fix is shown only after the checker and hvigor pass it. |
| `05-fix-applied.png` | 4 s | After Accept fix: the row ends in "applied", the diff reads "Contents are identical", and Accept and Reject are disabled again. | |
| `06-editor-after-accept.png` | 4 s | The `Index.ets` tab with line 4 `@State message: string = '42';`. | The accepted fix, in the editor. |

## Notes

- **Layout change between frames 03 and 04:** the Project tool window was hidden so the diff shows full lines.
- **Iteration timing:** the agent prints an iteration's JSON line after that iteration's build, so the iteration row and the "Built" row appear together. The run took about 15 s, from the click at 07:03:18 to the `.hap` at 07:03:33.
- **Accept edits the document, not the disk:** right after Accept, `Index.ets` on disk still read `42`. A ⌘S saved it, and `check.cjs` then returned `ok: true` ([`after-accept-check.txt`](../records/ide-plugin/after-accept-check.txt)).
- **Removed balloon:** the sandbox IDE showed a "Git is not installed" balloon that names an `xcrun` path from the machine's environment. It was cleared before frames 01, 05 and 06, and was not caused by ArkFix.
- **Truncated status line:** the status line in frames 04 to 06 is cut off at the panel edge. The full `.hap` path is `out/agent/type-error/iteration-1/entry/build/default/outputs/default/entry-default-unsigned.hap`.
- **Edited after capture:** in frames 01 to 03, IntelliJ showed the project's location on disk next to `type-error` in the Project tree. That text was filled with the tree's background color (`#191a1c`, a 470 × 42 px box). No other pixel was changed.
