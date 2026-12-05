// node -r trace-fs.cjs check.cjs ... : logs every path fs touches to $TRACE_OUT as JSON lines.
const fs = require("fs");
const out = process.env.TRACE_OUT;
const seen = new Map();
for (const name of ["readFileSync", "existsSync", "statSync", "lstatSync", "readdirSync", "realpathSync", "accessSync", "openSync", "writeFileSync", "mkdirSync"]) {
  const orig = fs[name];
  if (!orig) continue;
  const wrapped = function (p, ...rest) {
    const key = `${name} ${String(p)}`;
    if (!seen.has(key)) seen.set(key, 0);
    seen.set(key, seen.get(key) + 1);
    return orig.call(this, p, ...rest);
  };
  if (orig.native) wrapped.native = orig.native;
  fs[name] = wrapped;
}
process.on("exit", () => {
  fs.writeFileSync(out, [...seen].map(([k, n]) => JSON.stringify({ op: k.slice(0, k.indexOf(" ")), path: k.slice(k.indexOf(" ") + 1), n })).join("\n"));
});
