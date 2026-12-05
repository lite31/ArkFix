// Type-checks and ArkTS-lints .ets files with the OpenHarmony SDK's ets-loader.
//   node check.cjs <ets-loader dir> <module dir> <out dir> <file.ets>...   one check, prints JSON
// web/worker.js runs this same file in the browser.
// Result: { ok, diagnostics: [{ severity, file?, line?, column?, message, code? }], ms }.
// code is the ArkTS linter rule, such as "arkts-no-any-unknown", or the TypeScript code, such as "TS2322".
const path = require("path");
const fs = require("fs");

function load(etsLoader) {
  const { etsStandaloneChecker } = require(path.join(etsLoader, "compile_plugin.js"));
  const { partialUpdateConfig } = require(path.join(etsLoader, "main.js"));
  const etsChecker = require(path.join(etsLoader, "lib/ets_checker.js"));
  return { etsStandaloneChecker, partialUpdateConfig, etsChecker, etsLoader };
}

const re = /^ArkTS:(ERROR|WARN):? (?:File: (.+):(\d+):(\d+)\n )?([\s\S]*)/;

function check(loaded, moduleDir, outDir, files) {
  const t0 = performance.now();
  const lines = [];
  // The log text has no TypeScript codes. The checker's language service has them, but the
  // checker clears it before returning, so the logger keeps it while the checker still runs.
  let service;
  const log = (m) => { service ??= loaded.etsChecker.languageService; lines.push(m); };
  const logger = {
    error: log, warn: log,
    info: () => {}, debug: () => {}, getLevel: () => "error",
  };
  // etsStandaloneChecker resets projectConfig after each run, but not these.
  loaded.partialUpdateConfig.executeArkTSLinter = true;
  loaded.partialUpdateConfig.standardArkTSLinter = true;
  fs.mkdirSync(outDir, { recursive: true });
  loaded.etsStandaloneChecker(files.map((f) => path.resolve(f)), logger, {
    projectPath: path.join(moduleDir, "src/main/ets"),
    projectRootPath: path.resolve(moduleDir, ".."),
    modulePath: moduleDir,
    // A Stage-model module has module.json5; without it the checker assumes the FA model and
    // rejects Stage-only APIs such as UIAbility.
    aceModuleJsonPath: path.join(moduleDir, "src/main/module.json5"),
    etsLoaderPath: loaded.etsLoader,
    buildPath: outDir,
    // The checker keeps its incremental state in <cachePath>/../.tsbuildinfo, so cachePath sits one
    // level down to keep that file inside outDir rather than shared with outDir's siblings.
    cachePath: path.join(outDir, "cache"),
    // The apps' build-profile.json5 sets 26.0.0, and the SDK is API 26. A lower value makes the
    // checker warn (TS28007) on every API newer than it, which hvigor does not.
    compatibleSdkVersion: 26,
    // The SDK's declaration directories, as hvigor sets them. Without them, the check of an API
    // newer than compatibleSdkVersion crashes in WhiteListValidator, which reads this list.
    globalModulePaths: ["api", "component", "kits", "arkts"].map((d) => path.join(loaded.etsLoader, "../..", d)),
    packageManagerType: "ohpm",
    compileMode: "esmodule",
  });
  const diagnostics = lines.map((raw) => {
    const text = raw.replace(/\x1b\[\d+m/g, "").trim();
    const m = re.exec(text);
    if (!m) return { severity: "error", message: text };
    const [, sev, file, line, column, message] = m;
    return file
      ? { severity: sev.toLowerCase(), file, line: +line, column: +column, message: message.trim() }
      : { severity: sev.toLowerCase(), message: message.trim() };
  });
  const tsCodes = new Map(); // "file:line:column" -> "TS2322"
  const program = service?.getProgram();
  for (const file of new Set(diagnostics.map((d) => d.file).filter(Boolean))) {
    const sf = program?.getSourceFile(file);
    for (const d of sf ? [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)] : []) {
      const { line, character } = sf.getLineAndCharacterOfPosition(d.start);
      tsCodes.set(`${file}:${line + 1}:${character + 1}`, `TS${d.code}`);
    }
  }
  for (const d of diagnostics) {
    const code = /\((arkts-[\w-]+)\)$/.exec(d.message)?.[1] ?? tsCodes.get(`${d.file}:${d.line}:${d.column}`);
    if (code) d.code = code;
  }
  return {
    ok: !diagnostics.some((d) => d.severity === "error"),
    diagnostics,
    ms: Math.round(performance.now() - t0),
  };
}

const [etsLoader, moduleDir, outDir, ...files] = process.argv.slice(2);
console.log(JSON.stringify(check(load(etsLoader), moduleDir, outDir, files)));
