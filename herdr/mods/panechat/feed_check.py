# Self-check for feed.py's "no log yet" path: run it against a temp HOME.
# No log -> claude/codex/hermes each return waiting with an empty chunk (no exception); then the Claude
# transcript appears and the next read returns its lines. Run: python3 feed_check.py
import importlib.util, json, os, pathlib, sys, tempfile

home = tempfile.mkdtemp()
os.environ["HOME"] = home  # feed.py reads HOME at import
spec = importlib.util.spec_from_file_location("feed", pathlib.Path(__file__).parent / "feed.py")
feed = importlib.util.module_from_spec(spec); spec.loader.exec_module(feed)
real_ps = feed.ps
feed.ps = lambda pid, f: "ttys999" if f == "tty" else real_ps(pid, f)  # hermes needs a tty; a headless run has none
me = os.getpid()  # codex reads this process's cwd and start time

for h in ("claude", "codex", "hermes"):
    r = feed.main(h, me, 0)
    assert r.get("waiting") and r["chunk"] == "" and r["rows"] == [] and "error" not in r, (h, r)

link = pathlib.Path(home, ".claude/sessions/%s.json" % me); link.parent.mkdir(parents=True)
link.write_text(json.dumps({"sessionId": "s1", "cwd": "/w"}))
assert "waiting" in feed.main("claude", me, 0), "registered but no transcript yet: still waiting"
log = pathlib.Path(home, ".claude/projects/-w/s1.jsonl"); log.parent.mkdir(parents=True)
log.write_text('{"type":"user"}\n')
r = feed.main("claude", me, 0)
assert "waiting" not in r and r["chunk"] == '{"type":"user"}\n' and r["cursor"] == log.stat().st_size, r
print("ok")
