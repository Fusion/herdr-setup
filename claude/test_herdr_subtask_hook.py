#!/usr/bin/env python3
"""Check herdr-subtask-hook.py clears stale muse.sub.* / muse.agent.* labels on session change.

Runs the hook next to this file with fake stdin JSON and a fake `hc` on PATH that logs its argv.
Never touches a real terminal: HC_TERMINAL_ID is a fake id and the real hc is kept off PATH.
Run: python3 claude/test_herdr_subtask_hook.py
"""
import json, os, subprocess, sys, tempfile

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "herdr-subtask-hook.py")
LABELS = {"muse.sub.toolu_1": "Explore repo", "muse.agent.a1": "toolu_1", "muse.sub.toolu_2": "x", "panechat.chat": "keep"}
STUB = f"""#!/bin/sh
printf '%s\\n' "$*" >> "$HC_LOG"
[ "$1" = get ] && echo '{json.dumps({"labels": LABELS})}'
exit 0
"""


def run(event, path):
    log = os.path.join(tmp, "hc.log")
    open(log, "w").close()
    env = {"PATH": path, "HC_TERMINAL_ID": "tFAKE", "HC_LOG": log}
    p = subprocess.run([sys.executable, HOOK], input=json.dumps(event), env=env, capture_output=True, text=True, timeout=30)
    return p, open(log).read().splitlines()


tmp = tempfile.mkdtemp()
stub = os.path.join(tmp, "hc")
open(stub, "w").write(STUB)
os.chmod(stub, 0o755)
with_hc, no_hc = f"{tmp}:/usr/bin:/bin", "/usr/bin:/bin"
assert subprocess.run(["sh", "-c", "command -v hc"], env={"PATH": no_hc}, capture_output=True).returncode != 0, "real hc on /usr/bin:/bin"

cases = [({"hook_event_name": "SessionEnd", "reason": "prompt_input_exit"}, True)] + [
    ({"hook_event_name": "SessionStart", "source": s}, s != "compact") for s in ("startup", "resume", "clear", "compact")]
for ev, clears in cases:
    p, calls = run(ev, with_hc)
    name = ev["hook_event_name"] + "/" + ev.get("source", ev.get("reason", ""))
    assert p.returncode == 0 and p.stdout == "" and p.stderr == "", (name, p)
    labels = [c for c in calls if c.startswith("label ")]
    if clears:
        assert calls[0] == "get tFAKE --json", (name, calls)
        assert labels == ["label tFAKE muse.sub.toolu_1= muse.agent.a1= muse.sub.toolu_2="], (name, calls)
    else:
        assert calls == [], (name, calls)
    print(f"ok  {name:28} hc calls: {calls}")

p, calls = run({"hook_event_name": "SessionEnd"}, no_hc)
assert p.returncode == 0 and p.stdout == "" and p.stderr == "" and calls == [], p
print("ok  SessionEnd without hc        exit 0, silent, no calls")
print("PASS")
