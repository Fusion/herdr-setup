# Self-check for CLAUDE_KEEP in main.js: run it against a temp HOME.
# get -> .panechat.bak holds the original model; set -> .bak unchanged, settings.json restored.
# Run: python3 keep_check.py
import json, os, pathlib, re, subprocess, sys, tempfile

src = (pathlib.Path(__file__).parent / "main.js").read_text()
code = re.search(r"const CLAUDE_KEEP = `(.*?)`;", src, re.S).group(1).replace("\\\\n", "\\n")
home = tempfile.mkdtemp()
p = pathlib.Path(home, ".claude/settings.json"); p.parent.mkdir()
bak = pathlib.Path(str(p) + ".panechat.bak")
keep = lambda *a: subprocess.run([sys.executable, "-c", code, *a], env={**os.environ, "HOME": home},
                                 capture_output=True, text=True, check=True).stdout.strip()

p.write_text(json.dumps({"model": "orig", "x": 1}, indent=2) + "\n")
assert keep("get") == '"orig"'
assert json.loads(bak.read_text())["model"] == "orig", "get must back up the original"
p.write_text(json.dumps({"model": "switched", "x": 1}, indent=2) + "\n")  # Claude writes the new model
assert keep("get") == '"switched"'
assert json.loads(bak.read_text())["model"] == "orig", "a later get must not overwrite .bak"
assert keep("set", '"orig"') == '"orig"'
assert json.loads(bak.read_text())["model"] == "orig", "set must leave .bak unchanged"
assert json.loads(p.read_text()) == {"model": "orig", "x": 1}
print("ok", home)
