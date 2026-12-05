"""Records one command run under a pseudo-terminal of 110 x 48, without touching stdin.

    python3 -I rec.py <out dir> <name> <command>

Writes <name>.log (the exact bytes the command wrote to the terminal), <name>.timing (one line
per read: seconds since start, then the number of bytes), and <name>.json (what ran, where, when,
and its exit code). The command runs with sh -c in /tmp/arkfix-demo, with ARKFIX_TOOLS set to
/tmp/arkfix-tools and AI_GATEWAY_API_KEY removed from its environment.
"""
import fcntl, json, os, pty, struct, sys, termios, time
from datetime import datetime, timezone

out, name, cmd = sys.argv[1:4]
env = {k: v for k, v in os.environ.items() if k != "AI_GATEWAY_API_KEY"}
env.update(ARKFIX_TOOLS="/tmp/arkfix-tools", COLUMNS="110", LINES="48", TERM="xterm-256color")
started = datetime.now(timezone.utc)
t0 = time.monotonic()
pid, fd = pty.fork()
if pid == 0:
    os.chdir("/tmp/arkfix-demo")
    os.execve("/bin/sh", ["sh", "-c", cmd], env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 48, 110, 0, 0))
with open(f"{out}/{name}.log", "wb") as log, open(f"{out}/{name}.timing", "w") as timing:
    while True:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        log.write(data)
        timing.write(f"{time.monotonic() - t0:.3f} {len(data)}\n")
_, status = os.waitpid(pid, 0)
code = os.waitstatus_to_exitcode(status)
record = {
    "name": name,
    "command": cmd,
    "cwd": "/tmp/arkfix-demo (a copy of this repository)",
    "env": {"ARKFIX_TOOLS": "/tmp/arkfix-tools (a symlink to the tools directory)"},
    "terminal": "pseudo-terminal, 110 columns x 48 rows, TERM=xterm-256color",
    "startedAt": started.strftime("%Y-%m-%dT%H:%M:%SZ"),
    "seconds": round(time.monotonic() - t0, 1),
    "exitCode": code,
}
with open(f"{out}/{name}.json", "w") as f:
    json.dump(record, f, indent=2)
    f.write("\n")
print(f"{name} exit={code} {record['seconds']}s")
