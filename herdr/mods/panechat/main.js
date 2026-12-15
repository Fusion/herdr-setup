// panechat: a read-only chat view of the agent (Claude Code, Codex or Hermes) running in terminal
// props().for, on this Mac or on a remote machine ("vast/t12"). Opened in place of that terminal's
// pane by the panechat-header toggle (which parks the terminal; it keeps running).
// Reading: feed.py (stdlib Python) runs on the agent's own machine through exec's `on`, passed as
// `python3 -c <source>`, so nothing is installed there. It finds the log from the agent's pid and
// returns only what is new after a cursor (byte offset for jsonl, message id for Hermes' state.db,
// opened read-only). rows.js turns that into chat rows.
// Reply box: Enter sends to props().for only (never the focused terminal), after hc get/read confirm
// it is still the agent this view reads; shift+Enter is a newline. Hermes is queued while busy.
// Cards: hc get status.kind "permission" draws Allow once / Always / Deny; "question" draws the
// choices read off the screen. A click re-checks the target and a fresh hc read before any key.
// Card 4d: while the agent is blocked the reply box never queues; a typed choice (label or number) answers the
// question card, anything else stays in the box with a note. Hermes pickers (clarify + approval) are read off
// the screen and answered with arrows + enter. `panechat.submit` sends script.json {text} as if typed.
// Scripts: `herdr-app do panechat.approve-once|approve-always|approve-deny` and `panechat.answer-<n>` (n from 1).
// `panechat.insert-<addr>`: the chat showing <addr> puts the text of ~/Tmp/the-muse/data/panechat/insert.txt at its
// reply box's cursor or selection (hc-pick in Chat view). It never sends.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView, ScrollHandle, Textarea, TextareaState } from "gpui-base";
import { exec, hc, props, theme, settings, checking, window, readTextFile, appHome, home, nextCommand, shared, setShared, focused, terminals } from "herdr";
import { newState, feed, applyCodex, feedHermes, optimistic, settle } from "./rows.js";
import { replyArgs, mustQueue, blockedReply, approveArgs, approvalChoices, HERMES_APPROVE, promptOnScreen, questionFrom,
  slashQuery, argQuery, matchCommands, matchModels, screenNote, modelArgs, modelOnScreen, withFiles,
  cancelArgs, lastPrompt, resendPlan, pickerRows, completion, modelFromLog,
  MODE_KEY, modeOnScreen, shortCwd, rewindSelected, samePrompt, rewindChoice } from "./keys.js";
import { newUsage, addClaude, addCodex, usageView, money, tokens, meters, grouped } from "./usage.js";
import { apply, nextPrompt, fold, took, withSent, diffCount, foldSummary, spinnerOf, hardBreaks } from "./rows.js";
import { keyHints } from "./keys.js";
import { FixDialog, banner, bannerInit } from "./fixui.js"; // "Fix sidebar for Chat view": opened with no `for`

// Look B: the chip row under the box. Model (card 5), mode (read off a fresh screen; a click presses the harness's
// own MODE_KEY after the target guard), folder (hc get cwd), context gauge and cost (usage.js, from the log; a chip
// shows only what was computed). Fork from here (Claude only; fork.svg under a turn's last reply, always shown): Esc Esc opens Claude's rewind picker, ↑ until the
// prompt after that reply is selected (each step re-read off the screen), Enter, then Enter on "Restore conversation".
// Scripts: `panechat.mode` (the mode chip), `panechat.fork-<n>` (Fork on the n-th reply from the top, from 1).

// Card 4e. Scroll root cause: after a poll the old code called scroll_to_item(last row), which only REVEALS a
// row and leaves an already visible one where it is. So a streaming answer (the last row growing), a card, or a
// taller reply box pushed new text below the fold. `stick` was also read in the wheel handler before the wheel
// had moved the offset. Now a 1px end marker follows the rows, and every size change of the rows or of the
// viewport scrolls to it while stuck; stuck is re-read after the wheel has moved. Scrolled up: a "↓ new" chip.
// Stop: the header's Stop button or Esc in the empty box sends the harness's cancel key (keys.js CANCEL), only
// while hc says working. ↑ in the empty box loads the last prompt; Enter on it cancels that same turn first if
// it still runs (resendPlan), waits until hc says it isn't working, then sends.
// Scripts: `panechat.stop` / `panechat.stop-<addr>` (the header button), `panechat.up` (as if ↑ was pressed),
// `panechat.fold-<n>` (open/close the n-th "Worked for" line, scoped by script.json {for}).
const EMPTY_CTX = "PanechatEmpty", ACT = { esc: "panechat_esc", up: "panechat_up" };
const pause = (s) => exec("sleep", [String(s)]);

// Card 5: "/" picker (cmds.py lists the harness's commands and skills on its own machine), a model chip
// (current model from the screen footer, else the log; a pick sends that harness's `/model <value>`),
// and attachments (drop files on the view, or paste an image into the box; remote files go over with
// `hc put` first, then the landed path is named). Picker keys follow Flockbook's composer.js (MIT).
// Scripts: `panechat.script` sets the box text and files from ~/Tmp/the-muse/data/panechat/script.json
// ({text}) as if typed; `panechat.submit` with {"text": null} sends the box as it stands; `panechat.submit`, `panechat.pick-<n>`, `panechat.model-<n>`.
const SLASH_CTX = "PanechatSlash", SLASH = { up: "panechat_slash_up", down: "panechat_slash_down", tab: "panechat_slash_tab", esc: "panechat_slash_esc" };
const ROWS = 8, CMDS_MS = 30000, MODEL_MS = 8000;
const SCRIPT = `${home()}/Tmp/the-muse/data/panechat/script.json`;
const INSERT = `${home()}/Tmp/the-muse/data/panechat/insert.txt`;
const PASTES = `${home()}/Tmp/the-muse/data/panechat/pastes`;
const base = (p) => p.split("/").pop();
const CLAUDE = "#D97757"; // Claude's orange (its spinner and working word); the one colour not from the theme
const DIFF_LINES = 12; // a diff card's lines before "… N more lines"
// The reply box's glow: Herdr's shadows take no colour, so three faint rings sit just outside the box's own
// border (absolute, so the box keeps its size). Accent while it has focus, t.working (breathing, 2 s) while the
// agent works. Alphas fade outward: 25% / 13% / 6%.
const halo = (c, pulse) => [[1, "40"], [3, "22"], [5, "10"]].map(([d, a]) => div().absolute()
  .top(-d).left(-d).right(-d).bottom(-d).rounded(14 + d).border(d === 1 ? 1 : 2).border_color(c.slice(0, 7) + a)
  .when(pulse, (el) => el.loop("opacity", { from: 0.4, to: 1, period: 2000 })));
// Card 5c. Image paste: the app API reads only text from the clipboard, so clip.applescript (osascript,
// «class PNGf») saves the clipboard image into PASTES. If that fails, a disabled chip says why.
// Card 5b. Claude's `/model <v>` also saves <v> as the default for new sessions (~/.claude/settings.json).
// Chris wants the switch for this session only: read "model" first, then put that exact value back (one key,
// Claude's own 2-space format; a missing key stays missing) and re-read it. A one-time settings.json.panechat.bak
// is taken on the first "get" (before `/model` is sent) when none exists yet. Runs on the agent's machine (exec `on`), so pg1 works too.
const CLAUDE_KEEP = `import json, os, shutil, sys
p = os.path.expanduser("~/.claude/settings.json")
d = json.load(open(p)) if os.path.exists(p) else {}
if sys.argv[1] == "get" and os.path.exists(p) and not os.path.exists(p + ".panechat.bak"): shutil.copy2(p, p + ".panechat.bak")
if sys.argv[1] == "set" and d.get("model") != json.loads(sys.argv[2]):
    v = json.loads(sys.argv[2])
    if v is None: d.pop("model", None)
    else: d["model"] = v
    open(p + ".panechat.tmp", "w").write(json.dumps(d, indent=2, ensure_ascii=False) + "\\n")
    os.replace(p + ".panechat.tmp", p)
    d = json.load(open(p))
print(json.dumps(d.get("model")))`;

const POLL = 1500;
const REMOTE_POLL = 5000; // ponytail: one exec per poll; sink2-lv costs ~3.4 s per exec (probe §3). Streaming follower if this feels slow.
const HARNESS = { "claude-code": "claude", codex: "codex", hermes: "hermes" }; // hc status.app -> feed.py
// Look A (Tern-style; the look only, drawn with gpui-kit and theme colours): an agent header (Herdr's own
// icon, name, version from the log), the user's text in a right bubble, plain replies, dim italic thinking,
// compact tool cards with ✓ / ✗ / spinner, and a floating rounded input box with a chip row under it.
// Icons are Herdr's shipped table (icons/*.svg); hermes.svg is a currentColor glyph, so it is tinted.
const AGENT = { claude: { name: "Claude Code", icon: "icons/claude.svg" }, codex: { name: "Codex", icon: "icons/codex.svg" },
  hermes: { name: "Hermes", icon: "icons/hermes.svg", tint: true } };
const COL = 760, THINK_LINES = 4; // the centred column's width; longer thinking starts collapsed

export default class PaneChat extends View {
  init(_props, cx) {
    if (!props()?.for) { this.fix = new FixDialog(); this.fix.init(cx); return; } // the palette's dialog, not a chat
    this.state = newState();
    this.usage = newUsage(); // look B: token counts from the log (usage.js)
    this.cursor = 0;
    this.path = null;
    this.error = null;
    this.last = 0;
    this.scroll = ScrollHandle.new();
    this.stick = true; // follow new output while the view sits at the end
    this.queue = []; // Hermes replies held until it is idle
    this.note = null; // what the last send did, shown under the box
    this.sentRows = []; // optimistic user rows (rows.js optimistic/settle): shown dimmed until the log has them
    if (checking()) return;
    try { cx.bind_keys([{ keystroke: "escape", action: ACT.esc, context: `${EMPTY_CTX} > Input` },
      { keystroke: "up", action: ACT.up, context: `${EMPTY_CTX} > Input` }]); } catch {} // live only while the box is empty
    try { cx.bind_keys(["up", "down", "tab", "escape"].map((k) => ({ keystroke: k, action: SLASH[k === "escape" ? "esc" : k], context: `${SLASH_CTX} > Input` }))); } catch {} // live only while the picker shows
    this.files = []; // attached local paths, shown as chips; sent (hc put first when remote) with the next reply
    cx.spawn(async (cx) => { await this.tick(); this.makeReply(); cx.notify(); }); // the rows' first size change scrolls to the end
    this.timers(cx);
    bannerInit(this, cx);
  }

  // The reply box. Made after the first read, because its hint names the agent ("Ask Codex — …") and a
  // TextareaState's placeholder is fixed at creation. Until then render() shows no box (this.reply unset).
  makeReply() {
    this.reply = TextareaState.new({ placeholder: `Ask ${this.agentName()} — / commands · @ files`, rows: 1 });
    this.reply.set_auto_grow(1, 6);
    this.reply.on("focus", (_e, cx) => { this.boxFocus = true; cx.notify(); }); // the box glows while it has the keyboard
    this.reply.on("blur", (_e, cx) => { this.boxFocus = false; cx.notify(); });
    this.reply.on("paste_other", (_e, cx) => cx.spawn(async (cx) => { await this.paste(); cx.notify(); }));
    this.reply.on("change", (_e, cx) => { if (this.onText() || !this.reply.value() !== this.empty) cx.notify(); }); // re-key / redraw the picker
    this.reply.on("submit", (e, cx) => {
      if (e.shift) return; // the textarea already inserted the newline
      const text = this.reply.value().replace(/\r?\n$/, "");
      this.reply.set_value("");
      const edit = this.edit; this.edit = null;
      if (text.trim() || this.files.length) cx.spawn(async (cx) => { await (edit ? this.resend(text, edit) : this.send(text)); cx.notify(); });
    });
  }

  timers(cx) {
    cx.spawn(async (cx) => { // card buttons from scripts, the same path as a click
      for (;;) {
        const c = await nextCommand(), [verb, arg] = [c.split("-")[0], c.slice(c.indexOf("-") + 1)];
        if (verb === "approve" && HERMES_APPROVE[arg]) await this.approve(arg);
        else if (verb === "answer") await this.answer(this.pending?.question?.choices?.[Number(arg) - 1]);
        else if (c === "submit") { // as if typed + Enter (an ↑ edit included)
          const s = JSON.parse(await readTextFile(SCRIPT));
          if (s.for && s.for !== props()?.for) continue; // script.json {for}: only that chat sends (tests never reach another chat)
          const text = s.text ?? this.reply?.value() ?? "", edit = this.edit; // no text: the box as is
          this.edit = null; this.reply?.set_value("");
          await (edit ? this.resend(text, edit) : this.send(text));
        }
        else if (verb === "stop") { if (c === "stop" || arg === props()?.for) await this.stop(); } // every copy hears it
        else if (verb === "insert") { // every copy hears it: only the chat for <addr> inserts (at the cursor/selection)
          if (arg === props()?.for && this.reply) { this.reply.replace(await readTextFile(INSERT)); this.reply.focus(); this.onText(); }
        }
        else if (c === "up") await this.up();
        else if (c === "script") { this.reply?.set_value(JSON.parse(await readTextFile(SCRIPT)).text); this.onText(); } // as if typed
        else if (c === "drop") this.drop(JSON.parse(await readTextFile(SCRIPT)).files); // as if dropped on the view
        else if (c === "paste") await this.paste(); // as if an image was pasted into the box
        else if (verb === "unattach") this.files.splice(Number(arg) - 1, 1); // the chip's ×
        else if (verb === "pick") this.complete(Number(arg) - 1);
        else if (verb === "model") await this.switchModel(this.cmds?.models?.[Number(arg) - 1]);
        else if (c === "mode") await this.cycleMode();
        else if (verb === "fix") {} // the fix dialog's (fixui.js)
        else if (c === "focus" || (verb === "focus" && arg === props()?.for)) { this.reply?.focus(); } // pane.go, a closed popup (native, unscoped: only the focused copy gets it), or hc-pick's scoped focus-<addr>
        else if (verb === "fold") { // Worked line n from the top (from 1), as if clicked; script.json {for} scopes it
          const s = JSON.parse(await readTextFile(SCRIPT)), f = fold(this.state.rows, Date.now(), this.working).filter((r) => r.k === "fold" && !r.running)[Number(arg) - 1];
          if ((!s.for || s.for === props()?.for) && f) { this.opened ??= new Set(); this.opened.has(f.id) ? this.opened.delete(f.id) : this.opened.add(f.id); }
        }
        else if (verb === "fork") await this.fork(this.state.rows.filter((r) => r.k === "assistant")[Number(arg) - 1]);
        else this.note = `unknown panechat command "${c}"`;
        cx.notify();
      }
    });
    cx.timer.every(POLL, (cx) => {
      const n = this.sentRows.length; // drop optimistic rows the log now has, or that timed out
      if (n && (this.sentRows = settle(this.state.rows, this.sentRows, Date.now(), this.working)).length !== n) cx.notify();
      if (this.queue.length && !this.sending) cx.spawn(async (cx) => { await this.flush(); cx.notify(); });
      if (window()?.visible === false) return;
      if (this.working) cx.notify(); // the "Working for Ns" line counts up
      if (this.busy) return;
      const addr = props()?.for ?? "";
      if (addr.includes("/") && Date.now() - this.last < REMOTE_POLL) return;
      cx.spawn(async (cx) => { const n = this.cursor; if (await this.tick()) { if (!this.stick && this.cursor !== n) this.unseen = true; cx.notify(); } });
    });
  }

  // feed.py on the agent's machine. Re-resolves the log each call, so a restarted agent is followed.
  async read() {
    const addr = props()?.for;
    if (!addr) throw new Error("panechat opens from a pane header (props.for missing)");
    const t = JSON.parse((await hc(["get", addr, "--json"])).stdout || "{}");
    const harness = HARNESS[t.status?.app];
    if (!t.foreground?.pid) throw new Error(`no program running in ${addr}`);
    if (!harness) throw new Error(`${t.foreground.name ?? "this program"} is not Claude Code, Codex or Hermes`);
    this.agent = { harness, pid: t.foreground.pid }; // what a reply must still find there
    this.working = t.status?.state === "working"; // Esc stops only then
    if (!this.working) this.spin = null; // the turn ended: never show a stale verb
    this.cwd = shortCwd(t.cwd, addr.includes("/") ? null : home());
    this.title = t.title ?? null; // the terminal title (Claude's session title); Hermes' comes from its sessions row
    await this.prompt(addr, harness, t.status);
    this.src ??= await readTextFile(`${appHome()}/mods/panechat/feed.py`);
    const on = addr.includes("/") ? addr.split("/")[0] : null;
    if (Date.now() - (this.cmdsAt ?? 0) > CMDS_MS) await this.loadCmds(harness, t.cwd, on);
    if (Date.now() - (this.modelAt ?? 0) > MODEL_MS) { // the footer is current; the log lags a switch until the next turn
      this.modelAt = Date.now();
      const text = JSON.parse((await hc(["read", addr, "--json"])).stdout || "{}").text;
      const m = modelOnScreen(harness, text), mode = modeOnScreen(harness, text);
      if (m !== this.screenModel || mode !== this.mode) { this.screenModel = m; this.mode = mode; this.pendingChanged = true; }
      this.spin = harness === "claude" && this.working ? spinnerOf(text) : null; // Claude's own verb and tokens, same read
    }
    const r = await exec("python3", ["-c", this.src, harness, String(t.foreground.pid), String(this.cursor)], { on, timeout: 30000 });
    const d = JSON.parse(r.stdout || "{}");
    if (d.error || r.code !== 0) throw new Error(d.error || r.stderr.trim().split("\n").pop() || "feed.py failed");
    if (harness === "claude") this.logModel = modelFromLog(d.chunk) ?? this.logModel; // pg1 has no status line
    return { harness, d };
  }

  // cmds.py on the agent's machine, like feed.py: its "/" commands, skills and models. Cached CMDS_MS.
  async loadCmds(harness, cwd, on) {
    this.cmdsSrc ??= await readTextFile(`${appHome()}/mods/panechat/cmds.py`);
    this.cmdsAt = Date.now();
    const r = await exec("python3", ["-c", this.cmdsSrc, harness, cwd || "."], { on, timeout: 30000 });
    const c = JSON.parse(r.stdout || "{}");
    if (!c.error && r.code === 0) this.cmds = c; // a failed list keeps the last good one
  }

  // Reads what's new. True when rows changed.
  async tick() {
    this.busy = true;
    this.last = Date.now();
    try {
      let { harness, d } = await this.read();
      if (d.path !== this.path) { // a new session: start over from its end
        const again = this.cursor !== 0;
        this.path = d.path; this.cursor = 0; this.state = newState(); this.usage = newUsage(); this.cut = false;
        if (again) ({ harness, d } = await this.read());
      }
      const had = this.error || this.waiting !== d.waiting;
      this.error = null;
      this.waiting = d.waiting; // feed.py: no log yet; path "" until it appears, then the path change starts over
      if (d.cut) this.cut = true; // the first read skipped the log's head: Claude's summed cost would be short
      const was = JSON.stringify(this.hermesUsage ?? null);
      if (harness === "hermes") this.hermesUsage = d.usage ?? null;
      if (d.cursor === this.cursor) return Boolean(had) || this.pendingChanged || was !== JSON.stringify(this.hermesUsage ?? null);
      if (harness === "hermes") feedHermes(this.state, d.rows);
      else if (harness === "codex") feed(this.state, d.chunk, (s, o) => { applyCodex(s, o); addCodex(this.usage, o); });
      else feed(this.state, d.chunk, (s, o) => { apply(s, o); addClaude(this.usage, o); });
      this.cursor = d.cursor;
      this.sentRows = settle(this.state.rows, this.sentRows, Date.now(), this.working); // same redraw: no doubled bubble
      return true; // new data: a finished call changes an existing row, so always redraw
    } catch (e) {
      const changed = this.error !== String(e.message ?? e);
      this.error = String(e.message ?? e);
      return changed;
    } finally { this.busy = false; }
  }

  // Is props().for still the agent this view reads? hc get: same pid and harness; hc read: a live screen.
  async target() {
    const addr = props()?.for;
    const t = JSON.parse((await hc(["get", addr, "--json"])).stdout || "{}");
    const harness = HARNESS[t.status?.app];
    if (!this.agent || t.foreground?.pid !== this.agent.pid || harness !== this.agent.harness)
      throw new Error(`${addr} is no longer the ${this.agent?.harness ?? "agent"} this view reads; not sent`);
    const r = await hc(["read", addr, "--json"]);
    if (r.code !== 0 || !JSON.parse(r.stdout || "{}").text) throw new Error(`hc read ${addr} failed; not sent`);
    return { addr, harness, state: t.status?.state };
  }

  // A pending approval or question, from hc get status.kind plus the screen. Sets this.pending.
  async prompt(addr, harness, status) {
    const kind = status?.state === "blocked" ? status.kind : null;
    let next = null;
    if (kind === "permission" || kind === "question") {
      const text = JSON.parse((await hc(["read", addr, "--json"])).stdout || "{}").text;
      // hc can say blocked/permission for a moment while the harness auto-approves: show the card only when
      // the prompt is really on screen (the same check approve() makes before any key).
      if (kind === "permission" && !promptOnScreen(harness, text)) { this.pendingChanged = this.pending != null; this.pending = null; return; }
      next = { kind, msg: status.msg ?? "", harness, question: kind === "question" ? questionFrom(harness, addr, text) : null,
        approvals: kind === "permission" ? approvalChoices(harness, addr, text) : null };
    }
    this.pendingChanged = JSON.stringify(next) !== JSON.stringify(this.pending ?? null);
    this.pending = next;
  }

  // Approval click: still our agent, still blocked on a permission, prompt still on a fresh screen.
  async approve(action) {
    try {
      const { addr, harness } = await this.target();
      const t = JSON.parse((await hc(["get", addr, "--json"])).stdout || "{}");
      if (t.status?.kind !== "permission") throw new Error(`${addr} is not asking for permission any more; nothing sent`);
      const text = JSON.parse((await hc(["read", addr, "--json"])).stdout || "{}").text;
      if (!promptOnScreen(harness, text)) throw new Error(`the ${harness} prompt is not on ${addr}'s screen; nothing sent`);
      this.once(addr, t.turn, t.status?.msg);
      const r = await hc(approveArgs(harness, addr, action, text));
      this.note = r.code === 0 ? `${action} → ${addr}` : `not sent: ${(r.stderr || r.stdout).trim()}`;
      if (r.code === 0) this.pending = null;
    } catch (e) { this.note = String(e.message ?? e); }
  }

  // One answer per prompt, across every panechat copy and double click: a second press of "1" would
  // land in the agent's input box (seen live on pg1/t5). Check and set with no await between.
  once(addr, turn, msg) {
    const key = `panechat.answered.${addr}`;
    const id = JSON.stringify([turn, msg]); // ponytail: the same command asked twice in one turn needs the terminal
    if (shared(key) === id) throw new Error(`this ${addr} prompt was already answered; nothing sent`);
    setShared(key, id);
  }

  // Question click: the same choice must still be on a fresh screen.
  async answer(choice) {
    try {
      if (!choice) throw new Error("no such choice");
      const { addr, harness } = await this.target();
      const text = JSON.parse((await hc(["read", addr, "--json"])).stdout || "{}").text;
      const now = questionFrom(harness, addr, text)?.choices.find((c) => c.label === choice.label);
      if (!now) throw new Error(`"${choice.label}" is no longer on ${addr}'s screen; nothing sent`);
      const g = JSON.parse((await hc(["get", addr, "--json"])).stdout || "{}");
      this.once(addr, g.turn, g.status?.msg + now.label);
      const r = await hc(now.args);
      this.note = r.code === 0 ? `answered "${now.label}" → ${addr}` : `not sent: ${(r.stderr || r.stdout).trim()}`;
      if (r.code === 0) this.pending = null;
    } catch (e) { this.note = String(e.message ?? e); }
  }

  async send(text) {
    try {
      const { addr, harness, state } = await this.target();
      if (state === "blocked") { // waiting on the user: never queue, never type into the prompt
        const b = blockedReply(this.pending, text);
        if (b.choice) return await this.answer(b.choice);
        this.reply?.set_value(text); // keep what was typed
        this.note = b.note; return;
      }
      const screen = screenNote(this.cmds?.commands, text); // a bare /model opens a menu in the terminal: never sent
      if (screen) { this.reply?.set_value(text); this.note = screen; return; }
      if (mustQueue(harness, state)) { this.queue.push(text); this.note = `queued (${this.queue.length}): Hermes is ${state}`; return; }
      const files = this.files.length;
      if (files) text = withFiles(harness, text, await this.landed(addr)); // Hermes: path first
      const go = () => hc(replyArgs(addr, text));
      const r = harness === "claude" && /^\/model\s+\S/.test(text.trim()) ? await this.sessionOnly(addr, go) : await go();
      if (r.code === 0) { this.sent = text; if (files) this.files = []; } // what ↑ loads; chips go once sent
      const o = r.code === 0 && optimistic(this.state.rows, text, Date.now()); // the bubble shows now, not when logged
      if (o) { this.sentRows.push(o); this.stick = true; }
      this.note = r.code === 0 ? null : `not sent: ${(r.stderr || r.stdout).trim()}`; // Tern look: the bubble is the receipt
    } catch (e) { this.note = String(e.message ?? e); }
  }

  // Attached files as the agent's machine sees them: local paths as they are, remote ones `hc put` first.
  async landed(addr) {
    if (!addr.includes("/")) return [...this.files];
    const out = [];
    for (const f of this.files) {
      const r = await hc(["put", "--json", addr, f]);
      const p = r.code === 0 && JSON.parse(r.stdout || "{}").path;
      if (!p) throw new Error(`hc put ${base(f)} → ${addr} failed; not sent: ${(r.stderr || r.stdout).trim()}`);
      out.push(p);
    }
    return out;
  }

  drop(paths) {
    const add = (paths ?? []).filter((p) => p && !this.files.includes(p));
    this.files.push(...add);
    if (add.length) this.note = `attached ${add.map(base).join(", ")}`;
  }

  // A paste with no text: save the clipboard image (clip.applescript) and attach it.
  async paste() {
    try {
      await exec("mkdir", ["-p", PASTES]);
      const out = `${PASTES}/paste-${Date.now()}.png`;
      const r = await exec("osascript", [`${appHome()}/mods/panechat/clip.applescript`, out], { timeout: 10000 });
      if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || `osascript exit ${r.code}`);
      if (r.stdout.trim() !== out) { this.note = "the clipboard holds no image"; return; }
      this.pasteOff = null; this.drop([out]);
    } catch (e) { this.pasteOff = `image paste is off: ${e.message ?? e}`; this.note = this.pasteOff; }
  }

  // Stop: the harness's own cancel key, only while hc says working (ctrl+c at an idle Hermes could end it).
  async stop() {
    try {
      const { addr, harness, state } = await this.target();
      if (state !== "working") { this.note = `${addr} is ${state ?? "not working"}; nothing to stop`; return false; }
      for (const a of cancelArgs(harness, addr)) {
        const r = await hc(a);
        if (r.code !== 0) throw new Error(`stop not sent: ${(r.stderr || r.stdout).trim()}`);
        await pause(0.5); // Claude puts the prompt back first; its clear key must land after that
      }
      this.note = `stopped ${addr}`; this.working = false;
      return true;
    } catch (e) { this.note = String(e.message ?? e); return false; }
  }

  // ↑ in the empty box: the last prompt for editing, and whether a turn was running then (hc get).
  async up() {
    const text = lastPrompt(this.sent, this.state.rows);
    if (!text) { this.note = "no earlier prompt to edit"; return; }
    const g = JSON.parse((await hc(["get", props()?.for, "--json"])).stdout || "{}");
    this.edit = { working: g.status?.state === "working", turn: g.turn };
    this.reply?.set_value(text); this.reply?.focus();
    this.note = this.edit.working ? "Editing the running prompt: Enter stops that turn, then sends this." : "Editing the last prompt.";
  }

  // Enter on an ↑ edit: cancel the same turn if it still runs, wait until it isn't working, then send.
  async resend(text, edit) {
    const addr = props()?.for, state = async () => JSON.parse((await hc(["get", addr, "--json"])).stdout || "{}");
    const g = await state();
    if (resendPlan(edit, { state: g.status?.state, turn: g.turn }) === "cancel") {
      if (!(await this.stop())) { this.reply?.set_value(text); return; } // keep the edit; the note says why
      let s = "working";
      for (let i = 0; i < 40 && s === "working"; i++) { await pause(0.3); s = (await state()).status?.state; }
      if (s === "working") { this.reply?.set_value(text); this.note = `${addr} still working after Stop; not sent`; return; }
    }
    await this.send(text);
  }

  // Box text -> picker rows. True when what the picker shows changed (so the view redraws).
  onText() {
    const text = this.reply?.value() ?? "", was = JSON.stringify([this.pick?.kind, this.pick?.rows.length, this.sel]);
    this.pick = text === this.pickOff ? null : pickerRows(this.cmds, text); // Esc hides it until the text changes
    if (text !== this.pickOff) this.pickOff = null;
    this.sel = Math.min(this.sel ?? 0, (this.pick?.rows.length ?? 1) - 1);
    if (!this.pick) this.sel = 0;
    return was !== JSON.stringify([this.pick?.kind, this.pick?.rows.length, this.sel]);
  }

  // Tab / click / panechat.pick-<n>: put row i into the box, cursor at the end. "/model " opens the model list.
  complete(i) {
    const row = this.pick?.rows[i];
    if (!row) { this.note = "nothing to pick there"; return; }
    const v = completion(this.agent?.harness, this.pick.kind, row);
    this.reply.set_value(v); this.reply.set_selected_range({ start: v.length, end: v.length }); this.reply.focus();
    this.sel = 0; this.onText();
    this.note = `picked: ${v.trim()}`;
  }

  // Claude only: run fn (which sends `/model <v>`), then put settings.json "model" back to what it was.
  async sessionOnly(addr, fn) {
    const on = addr.includes("/") ? addr.split("/")[0] : null;
    const keep = async (...a) => { const r = await exec("python3", ["-c", CLAUDE_KEEP, ...a], { on, timeout: 15000 });
      if (r.code !== 0) throw new Error(`settings.json: ${r.stderr.trim().split("\n").pop()}`); return r.stdout.trim(); };
    const before = await keep("get"); // JSON text: "fable", or null when there is no key
    const r = await fn();
    if (r.code !== 0) return r;
    for (let i = 0; i < 20 && (await keep("get")) === before; i++) await pause(0.25); // Claude writes it after the switch
    const now = await keep("set", before);
    if (now !== before) throw new Error(`model switched, but settings.json "model" is ${now}, not ${before}; fix it by hand`);
    this.kept = `default kept: ${before}`;
    return r;
  }

  // A model chosen from the chip: the target guard, then that harness's own `/model <v>` (never bare).
  async switchModel(m) {
    this.models = false;
    try {
      if (!m) throw new Error("no such model");
      const { addr, harness, state } = await this.target();
      if (state === "working" || state === "blocked") throw new Error(`${addr} is ${state}; switch the model when it is idle`);
      const args = modelArgs(harness, addr, m), go = () => hc(args);
      this.kept = null;
      const r = harness === "claude" ? await this.sessionOnly(addr, go) : await go();
      this.note = r.code === 0 ? `model → ${m.value} in ${addr} (this session only${this.kept ? "; " + this.kept : ""})`
        : `not sent: ${(r.stderr || r.stdout).trim()}`;
      this.modelAt = 0; // re-read the footer on the next poll
    } catch (e) { this.note = String(e.message ?? e); }
  }

  // Mode chip click: the target guard, the mode on a fresh screen, then the harness's own key; re-read after.
  async cycleMode() {
    try {
      const { addr, harness, state } = await this.target();
      if (!MODE_KEY[harness]) throw new Error(`${harness} has no mode key`);
      if (state === "blocked") throw new Error(`${addr} is waiting on a prompt; change the mode after answering it`);
      const read = async () => modeOnScreen(harness, JSON.parse((await hc(["read", addr, "--json"])).stdout || "{}").text);
      const before = await read();
      if (!before) throw new Error(`no mode on ${addr}'s screen; nothing sent`);
      const r = await hc(["keys", addr, MODE_KEY[harness]]);
      if (r.code !== 0) throw new Error(`not sent: ${(r.stderr || r.stdout).trim()}`);
      await pause(0.6);
      this.mode = await read(); this.note = `mode: ${before} → ${this.mode ?? "?"} in ${addr}`;
    } catch (e) { this.note = String(e.message ?? e); }
  }

  // Fork from here on a reply (Claude only): rewind to just before the prompt that followed it, with Claude's own
  // Esc Esc picker. Every ↑ is checked against a fresh screen; anything unexpected presses Esc and stops.
  async fork(reply) {
    const rows = this.state.rows, i = rows.indexOf(reply), next = i < 0 ? null : nextPrompt(rows, i);
    let addr;
    try {
      if (!next) throw new Error("no later prompt to rewind to");
      const g = await this.target(), { harness, state } = g;
      addr = g.addr;
      if (harness !== "claude") throw new Error(`${harness} has no rewind; fork in the terminal`);
      if (state === "working" || state === "blocked") throw new Error(`${addr} is ${state}; fork when it is idle`);
      const screen = async () => JSON.parse((await hc(["read", addr, "--json"])).stdout || "{}").text ?? "";
      const box = /^❯ ?(.*)$/m.exec((await screen()).split("\n").reverse().join("\n"))?.[1].trim();
      if (box && !/^Try "/.test(box)) throw new Error(`${addr}'s input has text; clear it before forking`);
      const skip = rows.slice(rows.indexOf(next) + 1).filter((r) => r.k === "user" && samePrompt(r.text.split("\n")[0], next.text)).length;
      this.forking = addr;
      for (const k of ["esc", "esc"]) { await hc(["keys", addr, k]); await pause(0.3); }
      await pause(0.8);
      if (rewindSelected(await screen()) === null) throw new Error("Claude's rewind picker did not open; nothing chosen");
      let seen = 0, sel = null;
      for (let n = 0; n < 200; n++) {
        await hc(["keys", addr, "up"]); await pause(0.25);
        const now = rewindSelected(await screen());
        if (now === sel) throw new Error(`"${next.text.slice(0, 40)}" is not in Claude's rewind list`); // top reached
        sel = now;
        if (samePrompt(sel, next.text) && seen++ === skip) break;
      }
      if (!samePrompt(sel, next.text)) throw new Error("prompt not found in the rewind list");
      await hc(["keys", addr, "enter"]); await pause(0.8);
      const choice = rewindChoice(await screen());
      if (choice !== "Restore conversation") throw new Error(`rewind asks "${choice ?? "?"}", not "Restore conversation"`);
      await hc(["keys", addr, "enter"]); await pause(0.8);
      await hc(["keys", addr, "ctrl+u"]); // Claude put the prompt back in its box: clear it, so a send isn't doubled
      this.forking = null; this.reply?.set_value(next.text); // the prompt moves to our box, to edit and send
      this.note = `forked ${addr} after this reply; the next prompt is back in the box`;
    } catch (e) {
      if (this.forking) await hc(["keys", addr, "esc"]); // close the picker; nothing was chosen
      this.forking = null; this.note = String(e.message ?? e);
    }
  }

  // The picker (commands, or models after "/model ") or the chip's model list: up to ROWS rows around sel.
  list(t, rows, sel, label, click) {
    const from = Math.max(0, sel - ROWS + 1);
    return v_flex().mb(4).py(4).rounded(8).bg(t.raised).border(1).border_color(t.border).children(rows.slice(from, from + ROWS).map((r, j) =>
      h_flex().id(`pc-pick-${from + j}`).gap(8).px(10).py(2).text_size(12).cursor_pointer().hover((s) => s.bg(t.selected))
        .when(from + j === sel, (el) => el.bg(t.selected))
        .child(div().flex_none().font_semibold().text_color(t.foreground).child(label(r)[0]))
        .child(div().flex_1().truncate().text_color(t.dim).child(label(r)[1] ?? ""))
        .on_click((_e, cx) => cx.spawn(async (cx) => { await click(from + j); cx.notify(); }))))
      .when(rows.length > ROWS, (el) => el.child(div().px(10).text_size(10.5).text_color(t.dim).child(`${rows.length} matches`)));
  }

  // Keep the end marker in view while stuck. Runs on every size change of the rows and of the viewport.
  follow(cx) {
    if (!this.stick) return;
    this.scroll.scroll_to_item(1); // child 0 = the rows, child 1 = the end marker
    this.unseen = false; cx.notify();
  }

  // Sends held Hermes replies, oldest first, once it is idle.
  async flush() {
    this.sending = true;
    try {
      const { harness, state } = await this.target();
      if (!mustQueue(harness, state)) await this.send(this.queue.shift());
    } catch (e) { this.note = String(e.message ?? e); } finally { this.sending = false; }
  }

  // One card button; off = the harness has no key for it (shown, disabled, with the reason).
  button(t, id, label, tone, off, tip, click) {
    return div().id(id).flex_none().px(10).py(4).rounded(6).text_size(12).font_semibold().border(1)
      .border_color(off ? t.border : tone).text_color(off ? t.dim : tone).tooltip(tip).child(label)
      .when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(tone + "26"))
        .on_click((_e, cx) => cx.spawn(async (cx) => { await click(); cx.notify(); })));
  }

  // Fork from here under the last reply of a turn. Live only for Claude, and only when a later prompt exists.
  forkButton(t, r) {
    const h = this.agent?.harness, next = nextPrompt(this.state.rows, this.state.rows.indexOf(r));
    const off = h !== "claude" ? `${this.agentName()} has no rewind to fork with; fork in the terminal`
      : !next ? "This is the latest reply: nothing to fork yet" : this.forking ? "A fork is running" : null;
    const n = this.state.rows.filter((x) => x.k === "assistant").indexOf(r) + 1;
    // A 12 px icon in a fixed 16 px row, always shown: hover changes only its colour, so the reply never moves.
    return div().id(`pc-fork-${n}`).flex_none().h(16).flex().items_center().text_color(t.dim).when(Boolean(off), (el) => el.opacity(0.4))
      .tooltip(off ?? `Fork from here: rewind Claude to just before "${next.text.split("\n")[0].slice(0, 60)}" (Esc Esc)`)
      .child(svg("mods/panechat/fork.svg").size(12))
      .when(!off, (el) => el.cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => cx.spawn(async (cx) => { await this.fork(r); cx.notify(); })));
  }

  // A read-only chip; click = make it a button.
  chip(t, id, label, tip, click) {
    return div().id(id).flex_none().px(8).py(2).rounded(10).text_size(11.5).border(1).border_color(t.border).text_color(t.dim).tooltip(tip).child(label)
      .when(Boolean(click), (el) => el.cursor_pointer().hover((s) => s.bg(t.selected))
        .on_click((_e, cx) => cx.spawn(async (cx) => { await click(); cx.notify(); })));
  }

  // Cost and context from the log; each null when it can't be computed (then its chip is hidden).
  usageNow() {
    return usageView(this.agent?.harness, this.usage, { cut: this.cut, hermes: this.hermesUsage });
  }

  card(t) {
    const p = this.pending, h = p.harness, q = p.question;
    const head = p.kind === "permission" ? "Needs your approval" : q?.n && q?.of ? `Question ${q.n} of ${q.of}` : "Question";
    const msg = q?.text || p.msg; // Claude's status.msg stays on the first of several questions; the screen has the current one
    const box = v_flex().gap(6).mx(14).my(6).px(10).py(8).rounded(8).bg(t.raised).border(1).border_color(t.blocked)
      .child(div().text_size(11).font_semibold().text_color(t.blocked).child(head))
      .when(Boolean(msg), (el) => el.child(div().text_size(12).text_color(t.foreground).child(msg)));
    if (p.kind === "permission") {
      const k = p.approvals ?? {}; // read off the screen for Hermes: its rows differ per command
      const b = (a, label, tone) => this.button(t, `pc-${a}`, label, tone, !k[a],
        k[a] ? `Presses ${k[a].slice(2).join(" + ")} in ${props()?.for}` : `${h} doesn't offer "${label}" here; answer in the terminal`,
        () => this.approve(a));
      return box.child(h_flex().gap(6).child(b("once", "Allow once", t.done)).child(b("always", "Always", t.working))
        .child(b("deny", "Deny", t.blocked)));
    }
    const cs = p.question?.choices ?? [];
    return box.child(h_flex().flex_wrap().gap(6).children(cs.length
      ? cs.map((c, i) => this.button(t, `pc-q${i}`, c.label, t.accent ?? t.foreground, false, `Sends: ${c.args.slice(2).join(" ")}`, () => this.answer(c)))
      : [this.button(t, "pc-q-none", "Answer in the terminal", t.dim, true, "No choices could be read off the screen; panechat won't guess keys", null)]));
  }

  agentName() { return AGENT[this.agent?.harness]?.name ?? "the agent"; }

  // Top of the chat: the agent's icon, its name in large type, the version under it when the log has one.
  header(t) {
    const a = AGENT[this.agent?.harness];
    if (!a) return div();
    const icon = a.tint ? svg(a.icon).size(40).text_color(t.accent ?? t.foreground) : image(a.icon).w(40).h(40);
    return h_flex().justify_center().items_center().gap(14).pt(28).pb(18)
      .child(div().flex_none().child(icon))
      .child(v_flex().child(div().text_size(30).font_semibold().text_color(t.accent ?? t.foreground).child(a.name))
        .when(Boolean(this.state.version), (el) => el.child(div().text_size(11).text_color(t.dim).child(this.state.version))));
  }

  // Before the first message (or on an error): a "Setting up" card, the same card as a tool call.
  setup(t) {
    const text = this.error ?? (this.waiting ? `Waiting for the first message (${this.waiting}).` : this.path ? "No messages yet." : "Finding the session…");
    return this.call(t, { name: `Setting up ${this.agentName()}`, summary: "", done: Boolean(this.error || this.waiting || this.path),
      error: Boolean(this.error), output: text, plain: true });
  }

  // Status mark: ✓ done, ✗ failed, Herdr's spinner while it runs.
  mark(t, c) {
    if (!c.done) return svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900);
    return div().text_color(c.error ? t.blocked : t.done).font_semibold().child(c.error ? "✗" : "✓");
  }

  // Herdr's spinner; for Claude, Claude Code's own glyphs out and back in a fixed box, so the line doesn't shift
  // (adapted from Over9k's over9k-chat working(), MIT; see THIRD_PARTY_NOTICES.md).
  spinner(t, size = 11) {
    if (this.agent?.harness !== "claude") return svg("mods/workspace-chrome/spinner.svg").size(size).text_color(t.working).spin(900);
    return div().w(size + 4).h(size + 6).flex_none().flex().items_center().justify_center().text_size(size + 3).text_color(CLAUDE)
      .frames(["·", "✢", "✳", "✶", "✻", "✽", "✽", "✻", "✶", "✳", "✢", "·"], 110);
  }

  // The working word in Claude's orange with a light sweeping across it, three letters at a time: a copy of each
  // letter on top shows while the sweep passes; one clock drives every copy (mono font, so the copies line up).
  // Adapted from Over9k's over9k-chat shimmer() (MIT), the sweep in the theme's foreground.
  shimmer(t, word) {
    const chars = [...word], n = chars.length + 6;
    const cell = (c, j) => div().relative().flex_none()
      .child(div().text_color(CLAUDE).child(c === " " ? "\u00a0" : c))
      .child(div().absolute().top(0).left(0).text_color(t.foreground)
        .frames(Array.from({ length: n }, (_, k) => (Math.abs(j - (k - 3)) <= 1 ? c : "\u00a0")), 70));
    return h_flex().flex_none().font_family(settings().font_family).children(chars.map(cell));
  }

  // An edit as a card (Over9k's file card look): file name, +N −M, then its lines on faint green/red, mono.
  // DIFF_LINES shown; a click on "… N more lines" shows the rest.
  diffCard(t, c) {
    const id = `diff-${c.id}`, all = this.opened?.has(id), n = diffCount(c.diff), mono = settings().font_family;
    const shown = all ? c.diff : c.diff.slice(0, DIFF_LINES);
    return v_flex().id(id).rounded(10).border(1).border_color(t.border).bg(t.raised).overflow_hidden()
      .child(h_flex().gap(8).items_center().px(10).py(6).border_b(1).border_color(t.border).text_size(11.5)
        .child(div().flex_none().child(this.mark(t, c)))
        .child(div().flex_none().font_semibold().text_color(t.foreground).child(base(c.summary || c.name)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).font_family(mono).child(c.summary && c.summary !== base(c.summary) ? c.summary : ""))
        .child(div().flex_none().font_family(mono).text_color(t.done).child(`+${n.add}`))
        .child(div().flex_none().font_family(mono).text_color(t.blocked).child(`−${n.del}`)))
      .child(v_flex().py(4).font_family(mono).text_size(11).line_height("16px").children(shown.map((l) =>
        div().px(10).truncate()
          .when(l[0] === "+", (el) => el.bg(t.done + "1f").text_color(t.foreground))
          .when(l[0] === "-", (el) => el.bg(t.blocked + "1f").text_color(t.muted ?? t.dim))
          .when(l[0] !== "+" && l[0] !== "-", (el) => el.text_color(t.dim))
          .child(l || " "))))
      .when(c.diff.length > DIFF_LINES, (el) => el.child(div().id(`${id}-more`).px(10).pb(6).text_size(11).text_color(t.dim)
        .cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.opened ??= new Set(); all ? this.opened.delete(id) : this.opened.add(id); cx.notify(); })
        .child(all ? "Show fewer lines" : `… ${c.diff.length - DIFF_LINES} more lines`)));
  }

  call(t, c) {
    const mono = settings().font_family; // the terminal font (JetBrains Mono by default): monospace
    const tone = !c.done ? t.working : c.error ? t.blocked : t.done;
    const exit = c.exit !== null && c.exit !== undefined ? `exit ${c.exit}` : null;
    if (c.diff?.length && !c.plain) return this.diffCard(t, c);
    if (c.plain) return v_flex().gap(4).px(12).py(8).rounded(10).bg(t.raised).border(1).border_color(t.border)
      .child(h_flex().gap(8).items_center().text_size(12).child(div().flex_none().child(this.mark(t, c)))
        .child(div().flex_1().font_semibold().text_color(t.accent ?? t.foreground).child(c.name)))
      .child(div().pl(20).text_size(12).text_color(c.error ? t.blocked : t.dim).child(c.output));
    return v_flex().gap(2).px(10).py(6).rounded(10).bg(t.raised).border(1).border_color(t.border)
      .child(h_flex().gap(8).items_center().text_size(11.5)
        .child(div().flex_none().child(this.mark(t, c)))
        .child(div().flex_none().font_semibold().text_color(t.foreground).child(c.name))
        .child(div().flex_1().truncate().text_color(t.dim).font_family(mono).child(c.summary))
        .when(Boolean(exit), (el) => el.child(div().flex_none().px(5).rounded(4).text_size(10.5).bg(tone + "26").text_color(tone).child(exit))))
      .when(c.error && Boolean(c.output), (el) => el.child(div().font_family(mono).text_size(11).text_color(t.blocked).child(c.output.split("\n").slice(0, 4).join("\n"))));
  }

  row(t, r) {
    if (r.k === "user")
      return h_flex().justify_end().child(div().max_w("70%").px(14).py(8).rounded(14).bg(t.selected).text_color(t.foreground)
        .when(Boolean(r.pending), (el) => el.opacity(0.55)) // sent, not in the agent's log yet
        .child(TextView.markdown(`u-${r.id}`, hardBreaks(r.text)).selectable(true))); // markdown like replies; the bubble is max 70%
    if (r.k === "answer") // the user's pick on an agent's question (rows.js answered): dim question, bold answer
      return h_flex().justify_end().child(v_flex().gap(2).max_w("70%").px(14).py(8).rounded(14).bg(t.selected).text_color(t.foreground)
        .children(r.pairs.flatMap((p, i) => [div().when(i > 0, (el) => el.mt(4)).text_size(11.5).text_color(t.dim).child(p.q),
          div().font_semibold().child(p.a)])));
    if (r.k === "compact") // the harness compacted its context: a divider, not the injected summary prompt
      return h_flex().gap(8).items_center().text_size(10.5).text_color(t.dim)
        .child(div().flex_1().h(1).bg(t.border)).child(div().flex_none().child(r.text)).child(div().flex_1().h(1).bg(t.border));
    if (r.k === "assistant")
      return v_flex().id(`pc-reply-${r.id}`).gap(6).items_start().child(div().w_full().text_color(t.foreground).child(TextView.markdown(`a-${r.id}`, r.text).selectable(true)))
        .when(nextPrompt(this.state.rows, this.state.rows.indexOf(r)) !== undefined, (el) => el.child(this.forkButton(t, r))); // last reply of a turn
    if (r.k === "fold") return this.folded(t, r);
    if (r.k === "thinking") return this.thinking(t, r);
    if (r.k === "tools") return v_flex().gap(4).children(r.calls.map((c) => this.call(t, c)));
    return div().text_size(11).text_color(t.dim).child(r.text);
  }

  // Tern look: a turn's thinking and tool cards as one line, "Working for Ns" while it runs, "Worked for Ns ›" after
  // (rows.js fold). A finished one opens and closes on click; open, it lists the folded rows under the line.
  folded(t, f) {
    const open = !f.running && this.opened?.has(f.id), time = took(f.ms), what = f.running ? "" : foldSummary(f);
    const claude = f.running && this.agent?.harness === "claude"; // Claude: its glyph spinner, then the shimmering word
    const line = h_flex().id(`pc-${f.id}`).gap(6).items_center().pb(6).border_b(1).border_color(t.border).text_size(12.5).text_color(t.dim)
      // Verb and tokens come off the 8 s screen read (this.spin); the time is our own counter, so it never jumps.
      .when(claude, (el) => el.child(this.spinner(t)).child(this.shimmer(t, this.spin?.what || "Working"))
        .child(div().flex_shrink(1).min_w(0).truncate()
          .child([time, ...(this.spin?.facts ?? "").split(" · ").filter((x) => /tokens/.test(x))].filter(Boolean).join(" · "))))
      .when(!claude, (el) => el.child(div().flex_none().child(`${f.running ? "Working" : "Worked"}${time ? ` for ${time}` : ""}`)))
      .when(Boolean(what), (el) => el.child(div().flex_shrink(1).min_w(0).truncate().child(`· ${what}`)))
      .when(f.running && !claude, (el) => el.child(this.spinner(t)))
      .when(!f.running, (el) => el.child(div().flex_none().child(open ? "⌄" : "›")).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.opened ??= new Set(); this.opened.has(f.id) ? this.opened.delete(f.id) : this.opened.add(f.id); cx.notify(); }));
    return v_flex().gap(10).child(line).when(open, (el) => el.children(f.rows.map((r) => this.row(t, r))));
  }

  // Thinking: dim italics; longer than THINK_LINES lines (or ~400 chars) starts collapsed, a click opens it.
  thinking(t, r) {
    const long = r.text.split("\n").length > THINK_LINES || r.text.length > 400;
    const open = !long || this.opened?.has(r.id);
    const text = open ? r.text : r.text.split("\n").slice(0, 2).join("\n").slice(0, 240) + "…";
    return v_flex().id(`th-${r.id}`).gap(2).text_size(12).italic().text_color(t.dim)
      .child(div().whitespace_normal().child(text))
      .when(long, (el) => el.cursor_pointer().on_click((_e, cx) => {
        this.opened ??= new Set(); this.opened.has(r.id) ? this.opened.delete(r.id) : this.opened.add(r.id); cx.notify();
      }).child(div().text_size(11).not_italic().text_color(t.accent ?? t.dim).child(open ? "show less" : "show thinking")));
  }

  render(cx) {
    const t = theme();
    if (this.fix) return this.fix.render(t, (...a) => this.button(...a));
    // pane.focus (sidebar / Agents Pro clicks, agent.next) sends no "focus": put the keyboard in the box when this
    // copy's pane BECOMES focused, once per change, so clicks and selections in the feed while focused still work.
    // This copy's pane = the panechat.chat label on its parked terminal (machine-local id, as hc-pick ref.js chatOf).
    const addr = props()?.for ?? "", mine = terminals().find((k) => k.address === addr)?.labels?.["panechat.chat"];
    const on = Boolean(mine) && focused()?.pane === addr.slice(0, addr.lastIndexOf("/") + 1) + mine;
    if (on && !this.paneOn) this.reply?.focus();
    this.paneOn = on && Boolean(this.reply); // no box yet: try again on the next render
    const rows = fold(withSent(this.state.rows, this.sentRows), Date.now(), this.working), fixBanner = banner(this, t, (...a) => this.button(...a));
    return v_flex().id("panechat-root").size_full().bg(t.background).text_size(13)
      .on_drop((e, cx) => { this.drop(e.paths); cx.notify(); })
      .when(Boolean(fixBanner), (el) => el.child(fixBanner))
      .child(v_flex().id("panechat-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).px(24).py(10)
        .on_size_change((_s, cx) => this.follow(cx)) // the viewport shrank: a card, a taller box
        .on_scroll_wheel((_e, cx) => cx.timer.after(80, (cx) => { // read where it is once the wheel has moved it
          const o = this.scroll.offset().y, v = this.scroll.viewport_size().height, c = this.scroll.content_size().height;
          this.stick = o + v >= c - 1; // scrolled up: stop following until back at the end
          if (this.stick) this.unseen = false;
          cx.notify();
        }))
        .child(v_flex().id("panechat-rows").w_full().max_w(COL).mx_auto().gap(12).on_size_change((_s, cx) => this.follow(cx)) // new rows, a row growing
          .child(this.header(t))
          .children(rows.length ? rows.map((r) => this.row(t, r)) : [this.setup(t)]))
        .child(div().id("panechat-end").h(1)))
      .when(Boolean(this.unseen && !this.stick), (el) => el.child(h_flex().justify_center().py(2).child(
        this.button(t, "pc-new", "↓ new", t.accent ?? t.working, false, "Jump to the newest message",
          () => { this.stick = true; this.unseen = false; this.scroll.scroll_to_item(1); }))))
      .when(Boolean(this.error && rows.length), (el) => el.child(div().px(14).py(4).text_size(11).text_color(t.blocked).child(this.error)))
      .when(Boolean(this.pending), (el) => el.child(this.card(t)))
      .when(Boolean(this.reply), (el) => el.child(v_flex().w_full().max_w(COL).mx_auto().px(14).pt(4).pb(12).gap(6) // floating: no rule above
        .when(Boolean(this.pick), (el) => el.child(this.list(t, this.pick.rows, this.sel,
          (r) => this.pick.kind === "cmd" ? [`/${r.name}`, r.hint ? `${r.hint}  ${r.description ?? ""}` : r.description] : [r.value, r.label],
          (i) => this.complete(i))))
        .when(Boolean(this.models && this.cmds?.models?.length), (el) => el.child(this.list(t, this.cmds.models, -1,
          (r) => [r.value, r.label], (i) => this.switchModel(this.cmds.models[i]))))
        .when(Boolean(this.files?.length || this.pasteOff), (el) => el.child(h_flex().flex_wrap().gap(6)
          .children(this.files.map((f, i) => h_flex().id(`pc-file-${i}`).gap(4).px(8).py(2).rounded(6).text_size(11.5)
            .bg(t.raised).border(1).border_color(t.border).text_color(t.foreground).tooltip(f)
            .child(div().max_w(220).truncate().child(base(f)))
            .child(div().id(`pc-unattach-${i}`).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.blocked)).child("×")
              .on_click((_e, cx) => { this.files.splice(i, 1); cx.notify(); }))))
          .when(Boolean(this.pasteOff), (el) => el.child(this.button(t, "pc-paste-off", "image paste off", t.dim, true, this.pasteOff, null)))))
        .when(Boolean(this.note), (el) => el.child(div().px(14).text_size(11) // "not sent" and other notes stay visible
          .text_color(/^not sent|not sent;|nothing sent|failed/i.test(this.note) ? t.blocked : this.queue.length ? t.working : t.dim).child(this.note)))
        .child(v_flex().id("pc-box").w_full().gap(8).px(14).pt(10).pb(8).rounded(14).bg(t.raised).border(1).border_color(t.border).shadow_lg()
          .relative().when(Boolean(this.working || this.boxFocus), (el) => el.children(halo(this.working ? t.working : t.accent, this.working)))
          .when((this.empty = !this.reply.value()), (el) => el.key_context(EMPTY_CTX)) // Esc and ↑ are ours only while empty
          .when(Boolean(this.pick), (el) => el.key_context(SLASH_CTX)) // ↑↓ Tab Esc drive the picker while it shows
          .on_action(SLASH.up, (_e, cx) => { this.sel = (this.sel + this.pick.rows.length - 1) % this.pick.rows.length; cx.notify(); })
          .on_action(SLASH.down, (_e, cx) => { this.sel = (this.sel + 1) % this.pick.rows.length; cx.notify(); })
          .on_action(SLASH.tab, (_e, cx) => { this.complete(this.sel); cx.notify(); })
          .on_action(SLASH.esc, (_e, cx) => { this.pickOff = this.reply.value(); this.pick = null; cx.notify(); })
          .on_action(ACT.esc, (_e, cx) => { if (this.working) cx.spawn(async (cx) => { await this.stop(); cx.notify(); }); else cx.propagate(); })
          .on_action(ACT.up, (_e, cx) => cx.spawn(async (cx) => { await this.up(); cx.notify(); }))
          .child(Textarea.new(this.reply).w_full().border_0().bg(t.raised))
          .child(h_flex().id("pc-chips").gap(8).items_center() // chips inside the box: model, mode, folder; round stop at the right
            .child(this.button(t, "pc-model", `${this.screenModel ?? this.logModel ?? "model ?"} ▾`, t.dim, !this.cmds?.models?.length,
              this.cmds?.models?.length ? "Switch this session's model (sends the harness's own /model <name>)" : "No model list read for this agent yet",
              () => { this.models = !this.models; }))
            .when(Boolean(this.mode), (el) => el.child(this.chip(t, "pc-mode", this.mode,
              MODE_KEY[this.agent?.harness] ? `Mode, read off ${props()?.for}'s screen. Click: ${MODE_KEY[this.agent.harness]} (the agent's own key)` : "Mode (this agent has no key to change it)",
              MODE_KEY[this.agent?.harness] ? () => this.cycleMode() : null)))
            .when(Boolean(this.cwd), (el) => el.child(div().flex_none().max_w(260).truncate().text_size(11.5).text_color(t.dim).child(`⌂ ${this.cwd}`)))
            .child(div().flex_1())
            .when(Boolean(this.working), (el) => el.child(div().id("pc-stop-round").flex_none().size(26).rounded_full().bg(t.foreground)
              .flex().items_center().justify_center().cursor_pointer().hover((s) => s.opacity(0.8)).tooltip(`Stop ${this.agentName()} (same as the header's Stop)`)
              .child(div().size(9).rounded(2).bg(t.raised))
              .on_click((_e, cx) => cx.spawn(async (cx) => { await this.stop(); cx.notify(); }))))))
        .child(this.footer(t))));
  }

  // Tern footer under the box: the agent, the session title, then only metrics the log backs (usage.js meters, the
  // context gauge, the cost), then panechat's key hints. No tokens/s: no harness logs call timing.
  footer(t) {
    const h = this.agent?.harness, u = this.usageNow(), m = meters(h, this.usage, this.hermesUsage);
    const title = h === "hermes" ? this.hermesUsage?.title : this.title, mono = settings().font_family;
    const bits = [m.tokens !== null && `${grouped(m.tokens)} tokens`, u.ctx && `${u.ctx.pct}% context`,
      m.cache !== null && `${m.cache}% cache`, u.cost !== null && money(u.cost)].filter(Boolean);
    return h_flex().id("pc-footer").gap(14).px(14).items_center().text_size(11).font_family(mono).text_color(t.dim)
      .child(div().flex_none().text_color(t.accent ?? t.foreground).child(h ?? "?"))
      .when(Boolean(title), (el) => el.child(div().flex_shrink(1).max_w(240).truncate().child(title)))
      .child(div().flex_1())
      .children(bits.map((b) => div().flex_none().child(b)))
      .children(keyHints(h, this.working).map(([k, what]) => div().flex_none()
        .text_color(what.startsWith("stop") ? t.blocked : t.dim).child(`${k} ${what}`)));
  }
}