#!/bin/sh
# Drives the browser checker at http://127.0.0.1:8799/ through agent-browser and saves one PNG per
# state, plus the page's own state at that moment (status, diagnostics, check count) in states.jsonl.
W=$1; S=$(cat $W/session); O=$W/png/browser-checker; ST=$W/web/states.jsonl; : > $ST
ab() { agent-browser --session $S "$@"; }
state() { # $1 = frame file
  printf '%s' "(() => ({ frame: '$1', at: new Date().toISOString(), status: document.getElementById('status').textContent, diagnostics: [...document.querySelectorAll('#diags li')].map((l) => l.textContent), checks: window.arkfix?.checks.length ?? 0, editorLine4: document.getElementById('src').value.split('\\\\n')[3] }))()" | ab --json eval --stdin | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(JSON.stringify(r.data.result))' >> $ST
}
shot() { ab screenshot $O/$1 > /dev/null; state $1; }
waitChecks() { ab wait --timeout 120000 --fn "(window.arkfix?.checks.length ?? 0) >= $1" > /dev/null; }
ab set viewport 1440 900 2 > /dev/null
ab open about:blank > /dev/null
ab open http://127.0.0.1:8799/ > /dev/null
shot 01-page-loading.png
waitChecks 1; shot 02-three-errors.png
ab fill '#src' "$(cat $W/web/src/1.ets)" > /dev/null
sleep 0.6; shot 03-edit-checking.png
waitChecks 2; shot 04-two-errors.png
ab fill '#src' "$(cat $W/web/src/2.ets)" > /dev/null
waitChecks 3; shot 05-one-error.png
ab fill '#src' "$(cat $W/web/src/3.ets)" > /dev/null
waitChecks 4; shot 06-no-errors.png
