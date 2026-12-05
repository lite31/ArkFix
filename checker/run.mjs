// Runs check.cjs on every .ets file of an app and returns its JSON result.
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { etsLoader, need } from "../tools.mjs";

const checkCjs = fileURLToPath(new URL("check.cjs", import.meta.url));

// appDir holds entry/; outDir keeps the checker's incremental state between runs on the same app.
export function checkApp(appDir, outDir) {
  const ets = join(appDir, "entry/src/main/ets");
  const files = readdirSync(ets, { recursive: true }).filter((f) => f.endsWith(".ets")).map((f) => join(ets, f));
  const args = [checkCjs, need(etsLoader, "OpenHarmony SDK ets-loader"), join(appDir, "entry"), outDir, ...files];
  return JSON.parse(execFileSync(process.execPath, args, { encoding: "utf8", maxBuffer: 64 * 2 ** 20 }));
}
