"""panechat cmds: the "/" commands, skills and models of one agent, read from files only (no key is typed).

Run as `python3 -c "$(cat cmds.py)" <harness> <cwd>` on the agent's own machine (exec `on`, nothing installed).
Prints {"commands": [{name, description, source, hint, screen}], "models": [{value, label, provider?}]}.
  claude  built-ins (Flockbook table) + .claude/commands/*.md and .claude/skills/*/SKILL.md in the folder and
          in ~ + enabled plugins' commands/skills as <plugin>:<name>. Models: Claude Code's aliases.
  codex   built-ins (Flockbook table). Models: ~/.codex/models_cache.json (visibility "list").
  hermes  Hermes' own COMMAND_REGISTRY (asked from its venv) + skills under ~/.hermes/skills and
          skills.external_dirs, slugged the way Hermes does. Models: config default, fallbacks, and the
          models recent sessions used (state.db, read-only).
The built-in tables (name, description, hint, opens-a-screen) come from Flockbook (MIT, Copyright (c) 2026
Minchen Lee), flockbook-modfeed src/commands.rs; see THIRD_PARTY_NOTICES.md.
"""
import glob, json, os, re, sqlite3, subprocess, sys

HOME = os.path.expanduser("~")
MAX, DESC = 500, 120

CLAUDE = [
    ('add-dir', 'Add a working directory', '<path>', True),
    ('batch', 'Plan a large change; background agents each open a PR', '<instruction>', False),
    ('branch', 'Create a branch of the current conversation at this point', '[name]', True),
    ('btw', 'Ask a side question without interrupting Claude', '[question]', True),
    ('cd', 'Move this session to a new working directory', '<path>', True),
    ('clear', 'Start a new session with empty context; previous session stays on disk (resumable with /resume)', '[name]', False),
    ('code-review', 'Review the current diff or a PR for bugs and cleanups (also /review)', '', False),
    ('compact', 'Free up context by summarizing the conversation so far', '[instructions]', False),
    ('config', 'Open settings (also /settings)', '[key=value]', True),
    ('context', 'Show what fills the context', '[all]', False),
    ('debug', 'Turn on debug logging and investigate problems', '[issue description]', False),
    ('diff', 'View uncommitted changes and per-turn diffs', '', True),
    ('doctor', 'Health-check your setup and fix issues (also /checkup)', '[prompt-audit [<path>]]', False),
    ('effort', "Set the model's effort level", 'low|medium|high|xhigh|max', True),
    ('export', 'Export this session to a file or clipboard', '[file]', True),
    ('fewer-permission-prompts', 'Pre-approve safe read-only commands based on your usage', '', False),
    ('goal', 'Set a goal Claude checks before stopping', '[<condition> | clear]', True),
    ('help', 'Show help and available commands', '', True),
    ('hooks', 'View hook configurations for tool events', '', True),
    ('init', 'Initialize a new CLAUDE.md file with codebase documentation', '', False),
    ('mcp', 'Manage MCP servers', '[reconnect|enable|disable [<server>|all]]', True),
    ('memory', 'Edit CLAUDE.md files and memory settings', '', True),
    ('model', 'Set the AI model for Claude Code', '<model>', True),
    ('permissions', 'Manage allow and deny tool permission rules (also /allowed-tools)', '', True),
    ('plan', 'Turn on plan mode or view the plan', '[open|<description>]', True),
    ('plugin', 'Manage Claude Code plugins (also /plugins, /marketplace)', '', True),
    ('recap', 'Generate a one-line session recap now', '', False),
    ('release-notes', 'View release notes', '', True),
    ('reload-plugins', 'Activate pending plugin changes in the current session', '[--force]', False),
    ('reload-skills', 'Pick up skills added or changed on disk during this session', '', False),
    ('rename', 'Rename the current conversation', '[name]', True),
    ('resume', 'Resume a previous session (also /continue)', '[session]', True),
    ('rewind', 'Restore earlier code, conversation, or both (also /checkpoint, /undo)', '', True),
    ('security-review', 'Complete a security review of the pending changes on the current branch', '', False),
    ('simplify', 'Clean up the changed code without changing behavior', '[<target>]', False),
    ('skills', 'List available skills', '', True),
    ('status', 'Show version, account, model, MCP servers, and setup warnings', '', True),
    ('tasks', 'View and manage everything running in the background (also /bashes)', '', True),
    ('update-config', 'Change settings: hooks, permissions, environment variables', '', False),
    ('usage', 'Show session cost, plan usage, and activity stats (also /cost, /stats)', '', True),
    ('verify', 'Try your change and report if it works', '', False)
]
CODEX = [
    ('agents', 'Open the agent command center', '', True),
    ('cd', 'Change the current working directory', '<path>', False),
    ('clear', 'Clear the terminal and start a new chat', '', False),
    ('compact', 'Summarize conversation to prevent hitting the context limit', '', False),
    ('config', 'Configure Codex preferences', '', True),
    ('copy', 'Copy the last response or part of it', '', True),
    ('diff', 'Show git diff (including untracked files)', '', False),
    ('export', 'Export the conversation as markdown', '[file]', True),
    ('fork', 'Fork the current chat', '', False),
    ('goal', 'Set or view the goal for a long-running task', '[goal]', True),
    ('hooks', 'View and manage lifecycle hooks', '', False),
    ('init', 'Create an AGENTS.md file with instructions for Codex', '', False),
    ('mcp', 'List MCP tools', '[verbose]', False),
    ('memories', 'Configure memory use and generation', '', True),
    ('model', 'Choose what model and reasoning effort to use', '', True),
    ('new', 'Start a new chat during a conversation', '', False),
    ('permissions', 'Choose what Codex is allowed to do', '', True),
    ('plan', 'Switch to Plan mode', '', False),
    ('presets', 'Run or save reusable prompts and slash commands', '', True),
    ('ps', 'List background terminals', '', False),
    ('pwd', 'Show the current working directory', '', False),
    ('recap', 'Summarize the current conversation now', '', False),
    ('rename', 'Rename the current thread', '<name>', True),
    ('resume', 'Resume a saved chat', '', True),
    ('review', 'Review my current changes and find issues', '[instructions]', True),
    ('side', 'Start a side conversation (also /btw)', '[question]', True),
    ('skills', 'Use skills to improve how Codex performs specific tasks', '', True),
    ('status', 'Show current session configuration and token usage', '', False),
    ('stop', 'Stop all background terminals (also /clean)', '', False),
    ('subagents', "Switch between this session's subagents", '', True),
    ('usage', 'View account usage or use a usage limit reset', '', True),
    ('warnings', 'View retained warnings and diagnostic details', '', True)
]
# Claude Code's /model aliases. ponytail: fixed list; read settings.json availableModels if Chris sets one.
# Note: Claude Code saves /model as the default for new sessions (~/.claude/settings.json), seen on t10y.
CLAUDE_MODELS = [("default", "The recommended model"), ("fable", "Fable (latest Opus)"), ("sonnet", "The latest Sonnet"), ("haiku", "The latest Haiku")]


def cut(s):
    s = " ".join(str(s or "").split())
    return s if len(s) <= DESC else s[:DESC - 1].rstrip() + "\u2026"


def front(path):
    """(front matter dict, first body line) of a markdown file."""
    try:
        if os.path.getsize(path) > 256 * 1024:
            return {}, ""
        text = open(path, encoding="utf-8", errors="replace").read()
    except OSError:
        return {}, ""
    meta, body = {}, text
    if text.startswith("---"):
        head, _, body = text[3:].partition("\n---")
        for line in head.splitlines():
            k, sep, v = line.partition(":")
            if sep and v.strip() and not line.startswith((" ", "\t")):
                meta[k.strip()] = v.strip().strip("'\"")
    first = next((l.strip().lstrip("#").strip() for l in body.splitlines() if l.strip() and l.strip() != "---"), "")
    return meta, first


def md_commands(d):
    out = []
    for p in sorted(glob.glob(d + "/**/*.md", recursive=True)):
        meta, first = front(p)
        out.append((os.path.splitext(os.path.basename(p))[0], meta.get("description") or first, meta.get("argument-hint", "")))
    return out


def skills(d, depth=0):
    out = []
    for sub in sorted(glob.glob(d + "/*/")):
        f = sub + "SKILL.md"
        if not os.path.isfile(f):
            if depth:
                out += skills(sub.rstrip("/"), depth - 1)
            continue
        meta, first = front(f)
        if meta.get("user-invocable") == "false":
            continue
        out.append((meta.get("name") or os.path.basename(sub.rstrip("/")), meta.get("description") or first))
    return out


class Lister:
    def __init__(self):
        self.out, self.seen = [], set()

    def add(self, name, desc, source, hint="", screen=False):
        if len(self.out) < MAX and re.match(r"^[A-Za-z0-9_.:-]{1,100}$", name or "") and name not in self.seen:
            self.seen.add(name)
            self.out.append({"name": name, "description": cut(desc), "source": source, "hint": cut(hint), "screen": screen})


def claude(cwd, l):
    for n, d, h, s in CLAUDE:
        l.add(n, d, "builtin", h, s)
    c = HOME + "/.claude"
    for d, src in ((cwd + "/.claude/commands", "project"), (c + "/commands", "user")):
        for n, desc, h in md_commands(d):
            l.add(n, desc, src, h)
    for d in (cwd + "/.claude/skills", c + "/skills"):
        for n, desc in skills(d):
            l.add(n, desc, "skill")
    try:
        installed = json.load(open(c + "/plugins/installed_plugins.json")).get("plugins", {})
        off = set()
        for s in (c + "/settings.json", cwd + "/.claude/settings.json", cwd + "/.claude/settings.local.json"):
            try:
                for k, v in (json.load(open(s)).get("enabledPlugins") or {}).items():
                    (off.add if v is False else off.discard)(k)
            except (OSError, ValueError):
                pass
        for key in sorted(installed):
            here = [e for e in installed[key] if e.get("scope", "user") == "user" or e.get("projectPath") == cwd]
            if key in off or not here or not here[0].get("installPath"):
                continue
            p, name = here[0]["installPath"], key.split("@")[0]
            for n, desc, h in md_commands(p + "/commands"):
                l.add(name + ":" + n, desc, "plugin", h)
            for n, desc in skills(p + "/skills"):
                l.add(name + ":" + n, desc, "plugin")
    except (OSError, ValueError, AttributeError):
        pass
    return [{"value": v, "label": d} for v, d in CLAUDE_MODELS]


def codex(cwd, l):
    for n, d, h, s in CODEX:
        l.add(n, d, "builtin", h, s)
    try:
        m = json.load(open(os.environ.get("CODEX_HOME", HOME + "/.codex") + "/models_cache.json")).get("models", [])
    except (OSError, ValueError):
        m = []
    return [{"value": x["slug"], "label": x.get("display_name", "")} for x in m if x.get("visibility") == "list" and x.get("slug")]


HERMES_REG = """
import json
from hermes_cli.commands import COMMAND_REGISTRY as R
print(json.dumps([[c.name, c.description, c.args_hint] for c in R if not c.gateway_only]))
"""


def slug(name):  # Hermes' slugify_skill_name (agent/skill_commands.py)
    s = re.sub(r"[^a-z0-9-]", "", name.lower().replace(" ", "-").replace("_", "-"))
    return re.sub(r"-{2,}", "-", s).strip("-")


def hermes(cwd, l):
    h = os.environ.get("HERMES_HOME", HOME + "/.hermes")
    agent = HOME + "/.hermes/hermes-agent"
    r = subprocess.run([agent + "/venv/bin/python", "-c", HERMES_REG], cwd=agent,
                       stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, universal_newlines=True, timeout=20)
    for n, d, hint in json.loads(r.stdout or "[]"):
        l.add(n, d, "builtin", hint, n == "model")  # bare /model opens Hermes' provider picker (seen on t10z)
    cfg = open(h + "/config.yaml", encoding="utf-8", errors="replace").read() if os.path.exists(h + "/config.yaml") else ""
    ext = re.search(r"^skills:\n(?:[ \t].*\n)*?[ \t]+external_dirs:\n((?:[ \t]+- .*\n)+)", cfg, re.M)
    dirs = [h + "/skills"] + ([os.path.expanduser(x.split("- ", 1)[1].strip()) for x in ext.group(1).splitlines()] if ext else [])
    # ponytail: ~/.hermes/skills + external_dirs only; Hermes' disabled list and name collisions are not applied.
    for d in dirs:
        for n, desc in skills(d, 2):
            l.add(slug(n), desc, "skill")
    models, seen = [], set()

    def add(v, p, label):
        if v and v not in seen:
            seen.add(v)
            models.append({"value": v, "label": label, "provider": p})
    m = re.search(r"^model:\n((?:[ \t]+.*\n)+)", cfg, re.M)
    if m:
        kv = dict(re.findall(r"^[ \t]+(\w+):[ \t]*(.+)$", m.group(1), re.M))
        add(kv.get("default"), kv.get("provider"), "config default")
    for p, v in re.findall(r"^[ \t]+- provider:[ \t]*(\S+)\n[ \t]+model:[ \t]*(\S+)", cfg, re.M):
        add(v, p, "fallback")
    try:
        con = sqlite3.connect("file:%s/state.db?mode=ro" % h, uri=True)  # read-only: never writes to ~/.hermes
        q = "SELECT model, model_config FROM sessions WHERE model IS NOT NULL GROUP BY model ORDER BY MAX(started_at) DESC LIMIT 12"
        for v, mc in con.execute(q):
            try:
                p = json.loads(mc or "{}").get("provider")
            except ValueError:
                p = None
            add(v, p, "used recently")
        con.close()
    except sqlite3.Error:
        pass
    return models


def main(harness, cwd):
    l = Lister()
    try:
        models = {"claude": claude, "codex": codex, "hermes": hermes}[harness](cwd, l)
    except (KeyError, OSError, ValueError, subprocess.SubprocessError) as e:
        return {"error": "%s: %s" % (type(e).__name__, e)}
    return {"commands": sorted(l.out, key=lambda c: c["name"]), "models": models}


if __name__ == "__main__":
    print(json.dumps(main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else os.getcwd())))
