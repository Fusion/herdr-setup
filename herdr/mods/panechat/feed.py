"""panechat feed: find the log of the agent running as <pid> and return what's new after <cursor>.

Run as `python3 -c "$(cat feed.py)" <harness> <pid> <cursor>` on the agent's own machine (the mod
passes this file's text with exec's `on`, so nothing is installed there). Stdlib only, Python 3.8+
(sink2-lv has 3.8). Prints one JSON object:
  claude/codex: {"path", "cursor": byte offset, "chunk": complete jsonl lines}
  hermes:       {"path", "cursor": last message id, "rows": [message rows]}
  no log yet:   {"path": "", "cursor": 0, "chunk": "", "rows": [], "waiting": why}; a later read finds it
cursor 0 = first read: the last FIRST bytes (jsonl) or LAST messages (hermes).
Links (see ~/Tmp/the-muse/data/panechat/probe.md §5):
  claude  pid -> ~/.claude/sessions/<pid>.json {sessionId, cwd} -> ~/.claude/projects/<cwd>/<sid>.jsonl
  codex   newest ~/.codex/sessions/**/rollout-*.jsonl whose session_meta cwd is the process cwd and
          that was written since the process started (codex keeps no handle open on it)
  hermes  pid -> its tty -> ~/.hermes/terminal-sessions/tty-dev-<tty> {session_id} -> state.db (read-only)
"""
import glob, json, os, re, sqlite3, subprocess, sys, time

HOME = os.path.expanduser("~")
FIRST = 2000000  # ponytail: open with the last ~2 MB; older history stays in the terminal
LAST = 400


class Waiting(Exception):
    """The agent has no log yet (a new session writes one on its first message): nothing to show yet."""


def ps(pid, field):
    return subprocess.run(["ps", "-o", field + "=", "-p", str(pid)], stdout=subprocess.PIPE, universal_newlines=True).stdout.strip()


def started(pid):
    """Process start (epoch s) from ps etime ([[dd-]hh:]mm:ss), same on macOS and Linux."""
    e = ps(pid, "etime")
    days, _, rest = e.rpartition("-")
    secs = 0
    for part in rest.split(":"):
        secs = secs * 60 + int(part)
    return time.time() - secs - int(days or 0) * 86400


def cwd_of(pid):
    if os.path.exists("/proc/%s/cwd" % pid):
        return os.readlink("/proc/%s/cwd" % pid)
    out = subprocess.run(["lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, universal_newlines=True).stdout
    return next((l[1:] for l in out.splitlines() if l.startswith("n")), None)


def claude(pid):
    link = "%s/.claude/sessions/%s.json" % (HOME, pid)
    if not os.path.exists(link):
        raise Waiting("Claude has not registered its session yet")
    s = json.load(open(link))
    path = "%s/.claude/projects/%s/%s.jsonl" % (HOME, re.sub(r"[^A-Za-z0-9]", "-", s["cwd"]), s["sessionId"])
    if not os.path.exists(path):
        raise Waiting("Claude writes its transcript on the first message")
    return path


def codex(pid):
    cwd, since = cwd_of(pid), started(pid) - 2
    files = [f for f in glob.glob(HOME + "/.codex/sessions/*/*/*/rollout-*.jsonl") if os.path.getmtime(f) >= since]
    for f in sorted(files, key=os.path.getmtime, reverse=True):
        with open(f, encoding="utf-8", errors="replace") as fh:
            meta = json.loads(fh.readline() or "{}").get("payload") or {}
        if meta.get("cwd") == cwd:
            return f
    raise Waiting("Codex writes its session on the first message")


def tail(path, cursor):
    size = os.path.getsize(path)
    start = cursor or max(0, size - FIRST)
    with open(path, "rb") as fh:
        fh.seek(start)
        data = fh.read(size - start)
    if not cursor and start:
        data = data[data.find(b"\n") + 1:]  # drop the cut first line
        start = size - len(data)
    end = data.rfind(b"\n") + 1  # whole lines only: a line being written waits for the next read
    # cut: the first read skipped the log's head, so a cost summed from it would be short (main.js hides it)
    return {"path": path, "cursor": start + end, "chunk": data[:end].decode("utf-8", "replace"), "cut": bool(start) and not cursor}


def hermes(pid, cursor):
    tty = ps(pid, "tty").replace("/dev/", "")
    link = "%s/.hermes/terminal-sessions/tty-dev-%s" % (HOME, tty)
    if not tty or tty == "??":
        raise SystemExit(json.dumps({"error": "Hermes pid %s has no tty" % pid}))
    if not os.path.exists(link):
        raise Waiting("Hermes has not started its session yet")
    sid = json.load(open(link))["session_id"]
    q = ("SELECT id, role, content, tool_calls, tool_call_id, tool_name, timestamp, reasoning FROM messages"
         " WHERE session_id = ? AND active = 1 AND id > ? ORDER BY id")
    for db in [HOME + "/.hermes/state.db"] + sorted(glob.glob(HOME + "/.hermes/profiles/*/state.db")):
        con = sqlite3.connect("file:%s?mode=ro" % db, uri=True)  # read-only: never writes to ~/.hermes
        try:
            if not con.execute("SELECT 1 FROM sessions WHERE id = ?", (sid,)).fetchone():
                continue
            cols = ["id", "role", "content", "tool_calls", "tool_call_id", "tool_name", "timestamp", "reasoning"]
            rows = [dict(zip(cols, r)) for r in con.execute(q, (sid, cursor))]
            # look B: Hermes' own token counts and cost estimate for the session (cost/context chips)
            u = con.execute("SELECT model, estimated_cost_usd, cost_status, model_config, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, title FROM sessions WHERE id = ?", (sid,)).fetchone()
        finally:
            con.close()
        if not cursor:
            rows = rows[-LAST:]
        usage = dict(zip(["model", "estimated_cost_usd", "cost_status", "model_config", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "title"], u))
        return {"path": "%s#%s" % (db, sid), "cursor": rows[-1]["id"] if rows else cursor, "rows": rows, "usage": usage}
    raise Waiting("Hermes saves its session on the first message")


def main(harness, pid, cursor):
    cursor = int(cursor)
    try:
        if harness == "hermes":
            return hermes(pid, cursor)
        path = claude(pid) if harness == "claude" else codex(pid)
        return tail(path, cursor)
    except Waiting as w:  # "nothing yet", not an error: main.js keeps polling and picks the log up
        return {"path": "", "cursor": 0, "chunk": "", "rows": [], "waiting": str(w)}
    except (OSError, ValueError, KeyError) as e:
        return {"error": "%s: %s" % (type(e).__name__, e)}


if __name__ == "__main__":
    print(json.dumps(main(*sys.argv[1:4])))
