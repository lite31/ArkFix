// Where ArkFix finds the downloaded SDKs and runtimes. Everything comes from one directory,
// $ARKFIX_TOOLS, which defaults to ~/arkfix-tools.
// This file is the only place that knows the layout below it; scripts/setup.mjs installs into
// these paths and the build, checker, and agent read them from here.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const toolsDir = process.env.ARKFIX_TOOLS
  ? resolve(process.env.ARKFIX_TOOLS)
  : join(homedir(), "arkfix-tools");

// OpenHarmony SDK for Linux, ets component: the checker and the browser checker.
export const etsDir = join(toolsDir, "sdk/linux/ets");
export const etsLoader = join(etsDir, "build-tools/ets-loader");
// HarmonyOS command-line tools 26.0.1.290: hvigor.
export const cltDir = join(toolsDir, "clt/x");
export const hvigorw = join(cltDir, "hvigor/bin/hvigorw");
// OpenHarmony SDK for macOS arm64. hvigor reads it from <ohosSdkHome>/26.0.0, rejects any other
// directory name, and needs all five components.
export const ohosSdkHome = join(toolsDir, "ohsdk");
export const ohosSdkDir = join(ohosSdkHome, "26.0.0");
export const OHOS_SDK_COMPONENTS = ["ets", "js", "native", "previewer", "toolchains"];
// Node 22 for macOS arm64 (hvigor 6.26 hangs under Node 26) and JDK 21, each unpacked into one
// directory whose name starts with the prefix.
export const nodeMacDir = join(toolsDir, "node-mac");
export const NODE_PREFIX = "node-v22.";
export const jdkDir = join(toolsDir, "jdk");
export const JDK_PREFIX = "jdk-21";

function fail(problem) {
  console.error(`${problem}. Set ARKFIX_TOOLS to the directory that holds the tools.`);
  process.exit(2);
}

// Returns `path`, or exits naming the missing tool.
export function need(path, what) {
  return existsSync(path) ? path : fail(`${what} not found at ${path}`);
}

// The one entry of `dir` whose name starts with `prefix`, such as the unpacked node-v22.* directory.
function only(dir, prefix, what) {
  const hits = existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith(prefix)) : [];
  return hits.length === 1 ? join(dir, hits[0]) : fail(`${what}: expected one ${prefix}* in ${dir}, found ${hits.length}`);
}

export const nodeHome = () => only(nodeMacDir, NODE_PREFIX, "Node 22 for macOS");
export const javaHome = () => join(only(jdkDir, JDK_PREFIX, "JDK 21"), "Contents/Home");
