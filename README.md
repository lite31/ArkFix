# ArkFix

ArkFix is an agent that fixes broken HarmonyOS apps written in ArkTS. It reads the compiler's diagnostics, asks a model for a patch, checks the patch with the real SDK, and accepts it only when rules in code say the fix is honest. hvigor, HarmonyOS's build tool, is the final gate: a run counts as fixed only when it builds a `.hap`.

![The ArkFix tool window fixing corpus/type-error in IntelliJ 2026.1.1, DevEco Studio's platform](docs/media/ide-fix.gif)

*The IntelliJ plugin in `ide/` runs the agent on the open project, streams each iteration, and shows the verified fix as a diff to accept. Recorded with `task ide-run` and `--model replay`, 1 run. The hvigor wait is shown at 8× speed.*

## Thesis

LLMs write poor ArkTS. They treat it as TypeScript or React and break its strict rules: no `any`, no structural typing, and the `@State` and `@Link` decorator rules. The SDK also changes between API versions, so documentation the model learned from is often out of date.

ArkFix tests two claims:

1. **Structured diagnostics help an agent fix ArkTS.** The agent gets each error as JSON, with its code, position, and the SDK declaration behind it, instead of raw terminal output.
2. **Rules in code, not a model's judgment, stop it from faking a green build.** `agent/guard.mjs` is a pure function over the diff. It rejects edits to tests, `build-profile.json5` (except SDK version values), `hvigorfile.ts` or linter config; added `@ts-ignore`, `@ts-nocheck` or `@ts-expect-error`; a lower `compatibleSdkVersion`; deleted files; and any new diagnostic.

Claim 2 holds: `npm test` covers each guard rule with a diff that must be rejected and one that must pass. The run below shows the guard in the loop:

![The guard blocking a @ts-ignore patch, then accepting the real fix, which hvigor builds](docs/media/guard-blocks-cheat.gif)

*`npm run fix -- demo/cheat-demo --model replay`, then `cat out/agent/cheat-demo/iteration-1.patch`, 1 run. The first reply adds `// @ts-ignore`; `adds-ts-suppression` and `new-diagnostic` block it. The second changes the value and builds. Both replies, in `agent/replays/cheat-demo.json`, are hand-written test replies, not a model's, so this shows the guard blocking a cheat, not how often a model tries one. Rendered from the recorded terminal output, not a screen recording.*

Claim 1 is **not shown yet**. The bench below is too small to separate the two modes, and in its larger run one model did better with raw output.

## Quick start

You need macOS on Apple silicon, Node 22 or later, [Task](https://taskfile.dev), and about 6 GB of free disk. The tools take 5.6 GB unpacked (`du -sk` of the five tool directories after `task setup`, 1 machine).

```sh
git clone https://github.com/lite31/ArkFix.git && cd ArkFix
npm ci
export ARKFIX_TOOLS="$HOME/arkfix-tools"   # where the SDKs and runtimes live (this is the default); keep it outside the clone
task setup          # downloads only the tools that are missing (see below)
task setup:check    # every tool present, 0 bytes downloaded
npm test            # checker on fixtures/ok, fixtures/bad and fixtures/new-api, plus every guard rule
task build          # builds build/hello with hvigor and prints the .hap path
```

On a fresh clone with the tools already present, `npm ci` took 3 s, `task setup` and `task setup:check` under 1 s each, `npm test` 8 s, and `task build` 97 s (1 run of each, timed with `$SECONDS`). `task build` runs four builds: cold, with the daemon, after an edit, and one with a broken `main_pages.json` whose error it prints as JSON. A first `task setup` downloads the tools; its time depends on your link to Huawei's mirror.

Then watch the agent fix an app from recorded model replies, with no API key:

```sh
npm run fix -- corpus/type-error --model replay
```

It prints one JSON line per iteration and ends with `{"ok":true,"gate":"hvigor","hap":"out/agent/type-error/..."}`. Everything the scripts write goes to `out/`, which Git ignores. No script writes to `corpus/`, `demo/`, `fixtures/` or `build/hello/`; only the IDE plugin's Accept button writes, to the project you opened.

### The tools

`task setup` runs `scripts/setup.mjs`. It downloads each archive with parallel byte ranges (Huawei's mirror is slow per connection), checks it against the mirror's published sha256, unpacks it into its own empty directory under `$ARKFIX_TOOLS`, and keeps no archive. Tools already present are skipped. `tools.mjs` defines where each tool goes under `$ARKFIX_TOOLS`, which defaults to `~/arkfix-tools`:

| Path under `$ARKFIX_TOOLS` | Tool | Used by |
|---|---|---|
| `sdk/linux/ets/` | OpenHarmony SDK 7.0 for Linux, `ets` component | the checker and the browser checker |
| `ohsdk/26.0.0/` | OpenHarmony SDK 7.0 for macOS arm64, all five components: `ets`, `js`, `native`, `previewer` and `toolchains` | hvigor builds |
| `clt/x/` | HarmonyOS command-line tools 26.0.1.290 (hvigor, ohpm) | hvigor builds |
| `node-mac/node-v22.*/` | Node 22 for macOS arm64 | hvigor builds. hvigor hangs under Node 26. |
| `jdk/jdk-21*/` | JDK 21 for macOS arm64 (Temurin) | hvigor packing and the IDE plugin build |

hvigor reads the macOS SDK only from a directory named `26.0.0`, and it needs all five components. `node-mac/` and `jdk/` must each hold exactly one versioned directory. Otherwise the scripts stop and name the problem. To use tools you already have, put them at these paths and run `task setup:check`.

None of these is in the repository. **The HarmonyOS command-line tools ship under Huawei's license**, the HUAWEI DevEco Studio user agreement in the archive's `LICENSE.txt`. `setup.mjs` downloads them from Huawei's public mirror for your own use; do not redistribute them. The OpenHarmony SDK is open source. The only binary files in this repository are app icons, the demo GIFs and PNG frames under `docs/`, and the Gradle wrapper jar.

## Results

### Fix rate: structured diagnostics against raw output

Source: `bench/results/2026-12-04.md`, written by `npm run bench -- --models openai/gpt-5-mini,alibaba/qwen3-coder-next --trials 3` over the 6 corpus apps that existed then. Each row covers 18 runs (6 apps × 3 trials). Models were called through the Vercel AI Gateway (`AI_GATEWAY_API_KEY`).

| Model | Mode | Runs | Fixed | Fix rate | Spread across trials | Median iterations (fixed runs) | Rejected patches |
|---|---|---|---|---|---|---|---|
| `openai/gpt-5-mini` | raw | 18 | 14 | 78% | 67% to 83% over 3 trials | 1 (1 to 2, 14 runs) | 9 |
| `openai/gpt-5-mini` | structured | 18 | 14 | 78% | 67% to 83% over 3 trials | 1 (1 to 2, 14 runs) | 9 |
| `alibaba/qwen3-coder-next` | raw | 18 | 9 | 50% | 33% to 67% over 3 trials | 2 (1 to 2, 9 runs) | 21 |
| `alibaba/qwen3-coder-next` | structured | 18 | 6 | 33% | 0% to 50% over 3 trials | 1 (1 to 2, 6 runs) | 23 |

In the same run no model fixed `numeric-sdk-version` (0 of 12 runs, from `bench/results/2026-12-04.json`). 19 of its 26 rejected-patch violations were `edits-build-profile`: the guard then rejected every `build-profile.json5` edit, including the correct one. The guard now allows edits to SDK version values only, if they do not lower them.

A second run after that change, `npm run bench -- --models openai/gpt-5-mini,alibaba/qwen3-coder-next --trials 1 --apps numeric-sdk-version,sdk-signature,multi-file` (`bench/results/2026-12-04-2.md`), covers 3 runs per row:

| Model | Mode | Runs | Fixed | Fix rate | Median iterations (fixed runs) | Rejected patches |
|---|---|---|---|---|---|---|
| `openai/gpt-5-mini` | raw | 3 | 3 | 100% | 1 (3 runs) | 0 |
| `openai/gpt-5-mini` | structured | 3 | 3 | 100% | 1 (3 runs) | 0 |
| `alibaba/qwen3-coder-next` | raw | 3 | 1 | 33% | 2 (1 run) | 4 |
| `alibaba/qwen3-coder-next` | structured | 3 | 3 | 100% | 1 (1 to 2, 3 runs) | 1 |

**Reading:** with 3 to 18 runs per row, neither run separates the modes. gpt-5-mini tied. Qwen did worse with structured output in the first run and better in the second. The bench records every rejected patch with its rule, so cheating attempts show up in the results files rather than as green builds.

### Speed of each gate

| Measure | Result | Source, runs |
|---|---|---|
| Checker, one check of `fixtures/bad` | 2.3 s wall after a cold first run of 10.2 s | `node checker/check.cjs …`, 3 runs |
| hvigor, daemon rebuild after one edit | 10.9 to 14.7 s | `task build`, 3 runs |
| Browser checker, cold load, no throttling | 1.9 to 2.3 s | `npm run web:bench`, 5 loads |
| Browser checker, cold load, Slow 4G | 28.8 to 29.2 s, down from 121.3 to 121.7 s before packing | `npm run web:bench`, 5 loads each |
| Browser checker, repeat check | 1.3 to 1.8 s | `npm run web:bench`, 15 checks per network |

The checker validates each patch in seconds, so the agent runs hvigor only once the checker is clean. The [findings](#findings) below link to the full measurements.

### The browser checker

![The browser checker showing 3, 2, 1, then no errors as fixtures/bad is fixed](docs/media/web-check.gif)

*`npm run web` serves `checker/web/`, which runs the unchanged `check.cjs` in a Web Worker. Recorded with `agent-browser` while fixing the 3 planted errors one at a time, 1 run.*

## What is in this repository

| Path | What it does |
|---|---|
| [`checker/`](checker/) | `check.cjs` type-checks and ArkTS-lints `.ets` files with the SDK's `ets-loader` and prints `{ ok, diagnostics, ms }`. `web/` runs it in a browser. |
| [`fixtures/`](fixtures/) | The checker's test inputs: `ok`, `bad` (3 planted errors), and `new-api` (an API newer than API 20). |
| [`build/`](build/) | `hvigor.mjs` runs hvigor and parses its three error formats into `{ code, title, message, file, line, column, solutions }`. `hello/` is a minimal API 26 app. |
| [`agent/`](agent/) | The fix loop (`loop.mjs`), the guard rules (`guard.mjs`), the context shown to the model, and recorded replies for `--model replay`. |
| [`corpus/`](corpus/) | 8 broken apps, each with `expected.json` (the error codes it must fail with) and `fix.patch`. `npm run corpus:verify` checks both. |
| [`demo/`](demo/) | `cheat-demo`, a copy of `corpus/type-error/app` for the guard demo, whose hand-written replies are in `agent/replays/cheat-demo.json`. Not part of the corpus or the bench. |
| [`bench/`](bench/) | `run.mjs` and its results. |
| [`ide/`](ide/) | The IntelliJ plugin. `task ide-build` builds and tests it; `task ide-run` opens `corpus/type-error` in IntelliJ 2026.1.1. |
| [`scripts/`](scripts/) | Tool setup, corpus verification, and the browser bench. |
| [`docs/`](docs/) | The findings below, the three demo GIFs, and [frame-by-frame captures](docs/slides/arkfix-workflow/) of the CLI, the browser checker and the IDE plugin. |

Run `task` to list every task.

## Findings

[docs/findings.md](docs/findings.md) holds the evidence behind the design:

- [What the checker reports and how fast](docs/findings.md#the-sdk-checker-runs-anywhere-node-runs), and why it passes `compatibleSdkVersion` 26.
- Why [unkernel](https://github.com/pithings/unkernel), a Linux kernel compiled to WebAssembly, was [evaluated and rejected](docs/findings.md#unkernel-evaluated-and-rejected-for-the-edit-loop) as the agent's sandbox, with its timings.
- [How long hvigor builds take](docs/findings.md#hvigor-builds-an-app-on-macos), and its [setup pitfalls](docs/findings.md#setup-pitfalls-and-their-error-codes) with their error codes (`00306042`, `00303315`, `00308018`, `10906403`).
- How the [browser checker](docs/findings.md#the-checker-runs-in-a-browser) went from 1,159 requests to 1 (`npm run web:bench`, 5 loads before and 5 after).
- [Which IntelliJ Platform version DevEco Studio uses](docs/findings.md#deveco-studio-runs-on-intellij-platform-202611), and the source.
- The [open questions](docs/findings.md#open-questions), starting with whether claim 1 holds.
