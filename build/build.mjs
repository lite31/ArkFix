// Builds the Hello app with hvigor (assembleHap) and reports wall times and errors as JSON.
//
//   node build/build.mjs <out dir>
//
// Takes hvigor, the macOS SDK, Node 22, and JDK 21 from $ARKFIX_TOOLS (see tools.mjs).
//
// Runs on copies under <out dir>; hello/ is never written. Three builds:
//   cold:    fresh copy, --no-daemon
//   daemon:  fresh copy, daemon start + build, then one edit to Index.ets and a rebuild
//   broken:  copy whose main_pages.json names a page that does not exist
// Prints one JSON object on stdout; build logs go to <out dir>/*.log.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as hv from "./hvigor.mjs";

if (!process.argv[2]) {
  console.error("usage: node build/build.mjs <out dir>");
  process.exit(2);
}
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
const hello = join(dirname(fileURLToPath(import.meta.url)), "hello");
const hvigorHome = join(out, "hvigor-home"); // kept between runs: pnpm bootstrap and daemon state
const log = (...a) => console.error("[build]", ...a);
const copyApp = (name, edit) => hv.copyApp(hello, join(out, name), edit);
const hvigor = (dir, args, logName) => hv.hvigor(dir, args, { home: hvigorHome, log: join(out, logName) });
const { assemble, result } = hv;

// hvigor keeps one daemon per project, and --stop-daemon stops only the current one. A daemon
// left from an earlier run breaks once copyApp deletes its directory (00308018 ENOENT uv_cwd).
// It only runs inside a project, so it gets a scratch copy of its own.
const stopDaemons = () => hvigor(copyApp("ctl"), ["--stop-daemon-all"], "stop-daemon.log");
await stopDaemons();

// 1. Cold: no daemon, fresh copy.
const coldDir = copyApp("cold");
log("cold build...");
const cold = result(coldDir, await hvigor(coldDir, [...assemble, "--no-daemon"], "cold.log"));
log(`cold: ${cold.wallMs} ms ok=${cold.ok}`);

// 2. Daemon: first build starts it, then an edit and a rebuild, as an agent's fix loop would.
const daemonDir = copyApp("daemon");
log("daemon build 1...");
const daemonFirst = result(daemonDir, await hvigor(daemonDir, [...assemble, "--daemon"], "daemon-1.log"));
log(`daemon 1: ${daemonFirst.wallMs} ms ok=${daemonFirst.ok}`);
const page = join(daemonDir, "entry/src/main/ets/pages/Index.ets");
writeFileSync(page, readFileSync(page, "utf8").replace("'Hello World'", "'Hello again'"));
log("daemon build 2 (after edit)...");
const daemonEdit = result(daemonDir, await hvigor(daemonDir, [...assemble, "--daemon"], "daemon-2.log"));
log(`daemon 2: ${daemonEdit.wallMs} ms ok=${daemonEdit.ok}`);

// 3. Broken main_pages.json: the page list names pages/Indx, which does not exist.
const brokenDir = copyApp("broken", (dir) =>
  writeFileSync(join(dir, "entry/src/main/resources/base/profile/main_pages.json"), '{ "src": ["pages/Indx"] }\n'));
log("broken build (daemon)...");
const broken = result(brokenDir, await hvigor(brokenDir, [...assemble, "--daemon"], "broken.log"));
log(`broken: ${broken.wallMs} ms ok=${broken.ok}`);

await stopDaemons();

console.log(JSON.stringify({ cold, daemon: { first: daemonFirst, afterEdit: daemonEdit }, broken }, null, 2));
