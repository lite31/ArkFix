# Findings

What ArkFix's spikes found, with the command behind each number and how many runs it covers. The
[README](../README.md) gives the thesis, the quick start, and the bench results.
Everything was measured on 2026-12-04 on an arm64 Mac with 16 GB of memory unless a section says
otherwise. Timings from one machine on one day; treat them as orders of magnitude, not benchmarks.

## The SDK checker runs anywhere Node runs

The OpenHarmony SDK's `ets-loader` is plain JavaScript. Its `etsStandaloneChecker` runs the ArkTS
type checker and linter without hvigor. [`checker/check.cjs`](../checker/check.cjs) wraps it and
prints `{ ok, diagnostics: [{ severity, file, line, column, message, code }], ms }`, where `code` is
the ArkTS linter rule or the TypeScript code when there is one. On `fixtures/bad` it reports
the 3 planted errors: `4:10 TS2322`, `5:17 arkts-no-any-unknown` and `11:10 TS2551`.

| Measure | Result | Source, runs |
|---|---|---|
| Wall time per check, separate process | 10.2 s on the first run, 2.3 s on the next two | `node checker/check.cjs <ets-loader> fixtures/bad/entry out/t fixtures/bad/entry/src/main/ets/pages/Index.ets`, 3 runs |
| Checker's own `ms` field | 1,316 to 3,316 ms | same 3 runs |

The slow first run is inferred, not proven, to be cold file-system reads. Unpacking the SDK, or
heavy disk use, makes the next check slow.

`check.cjs` first passed `compatibleSdkVersion: 20` (copied from an earlier prototype,
with no recorded reason) and no `globalModulePaths`. The SDK is API 26 and declares about 8,000 APIs
tagged `@since 21` to `@since 26`. A check of any of them, such as `Text.textContentAlign`
(`@since 21`), crashed in the SDK's since-version validator: `TypeError: Cannot read properties of
undefined (reading 'some') at WhiteListValidator.hasApiFileName`, which reads
`projectConfig.globalModulePaths`. hvigor builds the same app. With that list set and the version
left at 20, the checker warns `TS28007 … supported since SDK version 21`, which hvigor does not,
and which the guard would count as a new diagnostic. `check.cjs` now passes 26 and the SDK's
declaration directories. `fixtures/new-api` covers it in `npm test`. Before the change, the
fixtures and all 8 corpus apps gave the same diagnostics at 20 as at 26 with the list set, and no
bench run had hit the crash (84 runs, 0 errored). This paragraph was measured on 2026-12-05.

## unkernel: evaluated and rejected for the edit loop

[unkernel](https://github.com/pithings/unkernel) runs a Linux kernel compiled to WebAssembly. The
question was whether it can sandbox the agent's edit loop. It runs the checker correctly, but too
slowly. These numbers come from an earlier prototype that is not part of this repository. It boots
Debian with Node 22 for aarch64 and mounts the SDK and project read-only; only `/out` is writable.
Each row covers 2 runs.

| Step in the guest | Time |
|---|---|
| Boot | 55 to 80 ms |
| Cold, boot plus first check | 119 to 122 s |
| First warm check in the same VM | 100 to 116 s |
| Second and third warm checks in the same VM | 40 to 42 s |
| Snapshot, about 390 MiB | 0.6 to 0.7 s |
| Check after restore from the snapshot | 27 to 31 s |

The guest returns the same diagnostics as the host. The restored check is faster because the
snapshot holds V8's optimized code. The likely limit is that `etsStandaloneChecker` rebuilds its
language service on every call, and in unkernel that work runs on an emulated aarch64 CPU. That limit
is inferred, not profiled.

hvigor cannot run in unkernel today. The only public Linux SDK is x86-64 (for example its `es2abc`
binary), and unkernel runs aarch64. The native tools would need box64 on top of the guest's own
emulation. That path is untried.

**Decision:** keep unkernel out of the fix loop. A guest check takes 27 s or more against about 2 s
on the host. unkernel still fits two other jobs: isolating untrusted agent code, and workshops that
need a real shell with `ohpm`.

## hvigor builds an app on macOS

The HarmonyOS command-line tools 26.0.1.290 are on Huawei's public mirror without a login. With the
OpenHarmony 7.0 Mac SDK, `hvigorw assembleHap` builds `build/hello` into
`entry-default-unsigned.hap` (unsigned, because the project has no signing keys).

These times come from `task build`, which runs `npm run build:hvigor`, 3 runs in a row with warm
hvigor caches. Each row gives the lowest and highest of the 3.

| Build | Wall time |
|---|---|
| Cold, `--no-daemon` | 13.9 to 29.9 s. The 29.9 s was the first of the 3 runs. |
| Daemon, first build | 17.3 to 20.1 s |
| Daemon, rebuild after one edit to `Index.ets` | 10.9 to 14.7 s |
| Broken `main_pages.json`, until the error | 13.7 to 15.8 s |

`task build` in a fresh clone of this repository (1 run, warm hvigor caches) gave cold 33.8 s, daemon
18.9 s, daemon after an edit 11.3 s, and 17.1 s until the broken build's `10906403` error.

The very first build on this machine took 2 min 43 s, of which CompileArkTS took 2 min 27 s (1 run).
In hvigor's debug log for 1 rebuild, 9.7 s of 13.8 s was a single gap inside the ArkTS compile
worker. This is why the fix loop checks each patch with the checker and runs hvigor only as the
final gate.

### Setup pitfalls and their error codes

Each of these failed a build before the first success. `scripts/setup.mjs` and `tools.mjs` encode
the fixes, so a fresh setup avoids them.

| Symptom | Cause | Fix |
|---|---|---|
| hvigor hangs at its first step, no error | hvigor 6.26 under Node 26 | Run hvigor with Node 22 (`node-mac/`) |
| Packing the `.hap` fails | The command-line tools ship without a JDK | JDK 21 (`jdk/`) |
| "The SDK license agreement is not accepted" | One of the five SDK components is missing | Unpack `ets`, `js`, `toolchains`, `native` and `previewer` |
| `00308018` | A missing SDK component, an SDK outside `<sdk>/26.0.0/`, or a stale daemon whose directory was deleted (`ENOENT ... uv_cwd`) | Put the SDK at `ohsdk/26.0.0`; stop the daemon |
| `00306042` | A numeric SDK version, such as `compileSdkVersion: 26`, with API 26 | Use the string `"26.0.0"` |
| `00303315` | A string SDK version with `modelVersion` below 6.0.0 | Set `modelVersion` to `6.0.0` in `hvigor/hvigor-config.json5` and the root `oh-package.json5` |
| `10906403` | `main_pages.json` names a page that does not exist | Add the page or fix the name |

Two more traps:

- hvigor keeps one daemon per project, and `--stop-daemon` stops only the current project's.
  `--stop-daemon-all` runs only inside a project directory.
- The hvigor wrapper installs pnpm into `$HVIGOR_USER_HOME/wrapper/tools/` on first use.

hvigor prints errors in three formats. `build/hvigor.mjs` parses all three into
`{ code, title, message, file, line, column, solutions }`. The JSON report in `.hvigor/report/`
holds the same console text, so it adds no structure.

`00306042`, `00303315` and `10906403` are version-drift errors, the kind an LLM makes from older
documentation. The corpus plants each of them: `numeric-sdk-version`, `model-version-5` and
`missing-page`.

## The checker runs in a browser

`checker/web/worker.js` runs `check.cjs` and the SDK's `ets-loader` unchanged in a Web Worker,
with a small `require()`, a file system backed by HTTP, and browser stand-ins for the Node
built-ins. `serve.mjs` traces which files a check reads and packs them, with `check.cjs`, into one
gzipped `/pack.bin`. Files missing from the pack are still fetched one at a time.

Source: `npm run web:bench` (`scripts/web-bench.mjs`), 5 page loads per row, each followed by 3 repeat
checks after an edit. Headless Chrome and the server ran on the same Mac. Slow 4G is the DevTools
preset: 562.5 ms latency, 180,000 B/s down.

| Network | Before packing: cold load | After packing: cold load | Repeat check | Bytes on the wire | Worker fetches |
|---|---|---|---|---|---|
| No throttling | 2.9 to 5.6 s | 1.9 to 2.3 s | 1.3 to 1.7 s | 5.09 → 4.32 MiB | 1,159 → 1 |
| Slow 4G | 121.3 to 121.7 s | 28.8 to 29.2 s | 1.3 to 1.8 s | 5.09 → 4.32 MiB | 1,159 → 1 |

All 10 loads after packing showed the same 3 diagnostics. Three traps came up while measuring:

- **Throttling set on the page does not reach a worker** in Chrome 158. The bench also throttles each
  worker through CDP, and aborts if a download finishes faster than the throttle allows.
- **A browser keeps 250 resource-timing entries by default**, so the first byte counts missed most
  fetches. The page and the worker raise that limit.
- **Node's module loader reads `package.json` files internally**, so the first trace missed 49 of
  them. `serve.mjs` adds the `package.json` files along each preloaded file's path.

## DevEco Studio runs on IntelliJ Platform 2026.1.1

DevEco Studio 26.0.0, from Beta2 (26.0.0.621) through Release (26.0.0.821), is built on
IntelliJ Platform 2026.1.1. That is branch 261, build 261.23567.138. `ide/` targets this version.

Source: Huawei's DevEco Studio 26.0.0 changelog, "Changes Introduced in DevEco Studio 26.0.0
Beta2", <https://developer.huawei.com/consumer/en/doc/harmonyos-releases/ide-changelogs-2600>
(page updated 2026-09-14):

> After DevEco Studio upgrades its underlying platform to IntelliJ 2026.1.1, the new UI is
> enabled by default, bringing changes to the UI and interaction methods. The JDK bundled with the
> platform is upgraded from version 21 to 25. Plugins need to be adapted to the new platform.

The release builds come from the "New and Enhanced Features" page for the same version,
<https://developer.huawei.com/consumer/en/doc/harmonyos-releases/deveco-studio-new-features-2600>.

Earlier versions used older platforms. The DevEco Studio 6.0.0 Beta1 changelog,
<https://developer.huawei.com/consumer/en/doc/harmonyos-releases/change-description-600-beta1>,
says 6.0.0 moved to IntelliJ 2024.3.3.

Both pages are single-page apps. To read them without a browser, post the document ID to the
portal API:

```sh
curl -s -X POST https://svc-drcn.developer.huawei.com/community/servlet/consumer/cn/documentPortal/getDocumentById \
  -H 'content-type: application/json' \
  -d '{"objectId":"ide-changelogs-2600","catalogName":"harmonyos-releases","language":"en"}'
```

### What the version implies for a plugin

JetBrains' tables give these values for 2026.1:

- Plugins compile for Java 21, even though the IDE runs on a bundled JDK 25
  (<https://plugins.jetbrains.com/docs/intellij/build-number-ranges.html>). JDK 21 under
  `$ARKFIX_TOOLS` is therefore the right compiler.
- The bundled Kotlin stdlib is 2.3.20
  (<https://plugins.jetbrains.com/docs/intellij/using-kotlin.html>).

`task ide-run` starts the same platform: its log reports `IntelliJ IDEA 2026.1.1 Build
#IC-261.23567.138` on `JDK: 25.0.2` (JetBrains Runtime). The [README's demo](../README.md) was
recorded there.

Two platform traps came up in the first live run:

- IntelliJ 2026.1 runs plain Swing listeners without the write-intent lock that editor documents
  and file-system refreshes need, and outside a write-safe context. Without the lock the Fix button
  threw "Access is allowed from write thread only" and did nothing. Taking the lock alone
  (`WriteIntentReadAction`) made Fix and Accept work but logged "Write-unsafe context!" as SEVERE,
  which shows an IDE error balloon. The buttons now post their work with `invokeLater` and the
  default modality state, which gives both. The unit tests did not catch either; only `runIde` did.
- The IDE zip from JetBrains' Maven repository drops `fsnotifier`'s executable bit. `runIde`
  restores it.

## Open questions

- **Do structured diagnostics beat raw output?** Not shown yet. The
  [README's bench results](../README.md#fix-rate-structured-diagnostics-against-raw-output) give the
  runs so far. The next bench needs more trials, more apps, and the current guard throughout.
- **May the HarmonyOS command-line tools be hosted publicly?** They ship under Huawei's license (see
  [the tools](../README.md#the-tools)). Until DevEco HQ answers, `scripts/setup.mjs` downloads them
  from Huawei's mirror and the repository holds none.
- **Does DevEco Studio 26.0.0 accept `since-build` 261?** It depends on the build number DevEco
  reports to plugins. Installing `ide/build/distributions/arkfix-ide-0.1.0.zip` into DevEco would
  settle it.
- **Would one long-lived language service make checks incremental?** It may cut the 1 to 3 s check and
  the ArkTS compile gap inside each hvigor build. Not tried.
- **How much would brotli save?** The pack is 4.32 MiB gzipped. `brotliCompressSync` at quality 11
  makes it 2.99 MiB (1 run of Node's `zlib` on the host); the load time with brotli is not measured.
- **Which tests run without a device?** Hypium is on ohpm, but instrumented tests need an emulator
  or a device, so the guard cannot yet check that the test count does not drop.
