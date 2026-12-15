// keys.js: pure map from (harness, action) to `hc` args for a pane's own terminal address.
// Harness names are feed.py's: claude, codex, hermes. No I/O here; main.js runs hc(args).
// Verified on scratch agents (card 4, comment #227): Claude 1/2/esc, Codex y/p/esc,
// Hermes question = "/answer <id> <choice>" (seen on screen, not sent).

export const APPROVE = {
  claude: { once: ["1"], always: ["2"], deny: ["esc"] },
  codex: { once: ["y"], always: ["p"], deny: ["esc"] },
};
// Hermes draws its approval as a boxed picker ("❯ 1. Allow once", "↑/↓ to select, Enter to confirm"; live on
// t110, card 4d). Its rows vary per command (an AppleScript run offered only once/deny), so keys come from the
// screen: arrows to the row with this label, then enter (hermesBox). Labels: locales/en.yaml tui.approval_*.
export const HERMES_APPROVE = { once: "Allow once", session: "Allow for this session", always: "Add to permanent allowlist", deny: "Deny" };
export const UNVERIFIED = new Set(); // every harness's approval keys are live-verified now

// Approval answers on offer -> { action: hc args }. Hermes: only the rows on this screen. No guessed keys.
export function approvalChoices(harness, address, screen) {
  if (!address) return {};
  if (harness !== "hermes") return Object.fromEntries(Object.entries(APPROVE[harness] ?? {}).map(([a, k]) => [a, ["keys", address, ...k]]));
  const rows = hermesBox(address, tail(screen, 40), /Enter to confirm/)?.choices ?? [];
  return Object.fromEntries(Object.entries(HERMES_APPROVE).flatMap(([a, label]) => {
    const c = rows.find((r) => r.label === label);
    return c ? [[a, c.args]] : [];
  }));
}
// One approval answer -> hc args. Throws when that answer isn't on offer, so nothing guessed is typed.
export function approveArgs(harness, address, action, screen) {
  const args = approvalChoices(harness, address, screen)[action];
  if (!args) throw new Error(`no ${action} answer for ${harness} on this screen`);
  return args;
}

// Question answer -> hc args. Only Hermes is mapped (its CLI takes a slash command).
export function answerArgs(harness, address, id, choice) {
  if (harness !== "hermes" || !address || !id || !choice) throw new Error(`no question answer for ${harness}`);
  return ["send", address, `/answer ${id} ${choice}`];
}

// Is the approval prompt still on the screen? Checked on a fresh `hc read` right before any key,
// so a prompt that was answered or withdrawn never gets a stray "1" or "y". Bottom of screen only.
const PROMPT = {
  claude: /Do you want to [^\n]*\?[\s\S]*1\. Yes/, // "Do you want to proceed?" / "...make this edit to x?"
  codex: /Yes, proceed \(y\)/,
  hermes: /Dangerous Command[\s\S]*Enter to confirm/,
};
const tail = (text, n) => String(text ?? "").split("\n").slice(-n).join("\n");
export const promptOnScreen = (harness, text) => Boolean(PROMPT[harness]?.test(tail(text, 40)));

// A pending question from the screen: Hermes prints `/answer <id> <a (Recommended)|b|c>`;
// Claude/Codex draw a numbered list ("❯ 1. Red"). Returns { id?, choices: [{label, args}] } or null.
export function questionFrom(harness, address, text) {
  const screen = tail(text, 40);
  if (harness === "hermes") {
    const picker = hermesBox(address, screen, /Enter to lock/);
    if (picker) return picker;
    const m = [...screen.matchAll(/\/answer (\S+) <([^>\n]+)>/g)].pop();
    if (!m) return null;
    const choices = m[2].split("|").map((c) => c.replace(/\s*\(Recommended\)\s*$/, "").trim()).filter(Boolean);
    return { id: m[1], choices: choices.map((label) => ({ label, args: answerArgs("hermes", address, m[1], label) })) };
  }
  if (harness !== "claude" && harness !== "codex") return null;
  const seen = new Map(); // a redrawn list repeats; keep the last copy of each number
  for (const m of screen.matchAll(/^[\s│]*[❯›>]?\s*(\d)\.\s+(.+?)\s*│?$/gm)) seen.set(m[1], m[2]);
  if (!seen.size) return null;
  const choices = [...seen].map(([n, label]) => ({ label, args: ["keys", address, n] }));
  return harness === "claude" ? { ...claudeAsk(screen), choices } : { choices };
}

// Claude's AskUserQuestion screen (fixtures/claude-multi-ask.txt): a tab bar "Ask  Colour   Fruit   Submit",
// a blank line, the current question, then "❯ 1. ...". status.msg keeps the FIRST question for the whole
// set, so the text is read here. text = the lines above the last "1." up to a blank or rule line.
// of = question tabs in the bar. n: the bar marks the current tab only by colour, which `hc read` drops,
// so n stays null until the screen shows it as text (never guessed from the labels).
function claudeAsk(screen) {
  const lines = screen.split("\n");
  const at = lines.findLastIndex((l) => /^[\s│]*[❯›>]?\s*1\.\s/.test(l));
  const text = [];
  for (let i = at - 1; i >= 0 && lines[i].trim() && !/^[\s─]+$/.test(lines[i]); i--) text.unshift(lines[i].trim());
  const bar = lines.map((l) => l.match(/^\s*Ask {2,}(.+?) {2,}Submit\s*$/)).findLast(Boolean);
  const tabs = bar ? bar[1].split(/ {2,}/) : [];
  return { text: text.join(" ") || null, n: null, of: tabs.length > 1 ? tabs.length : null };
}

// Hermes CLI boxed picker: clarify ("│   ❯ 1. red (Recommended) │" … "↑/↓ to select, Enter to lock", t10g card 4c)
// and approvals (… "Enter to confirm", t110 card 4d); fixtures in fixtures/. A choice = arrows from the ❯ row
// to row n, then enter. "Other (type your answer)" needs typing in the picker, so it is left out.
function hermesBox(address, screen, hint) {
  if (!/↑\/↓ to select/.test(screen) || !hint.test(screen)) return null;
  const rows = [...screen.matchAll(/^│\s*(❯)?\s*(\d+)\.\s+(.+?)\s*│$/gm)];
  const at = Number(rows.find((r) => r[1])?.[2] ?? 1);
  const choices = rows.filter((r) => !/^Other \(type/.test(r[3])).map((r) => {
    const n = Number(r[2]), move = n >= at ? "down" : "up";
    return { label: r[3].replace(/\s*\(Recommended\)$/, ""), args: ["keys", address, ...Array(Math.abs(n - at)).fill(move), "enter"] };
  });
  return choices.length ? { picker: true, choices } : null;
}

// Text typed in the reply box while the agent is blocked on a card. Never queued and never typed into the
// prompt (a stray "1" or "y" would answer it). A question: text that names a choice (label or number) is that
// choice. Anything else: refused with a note pointing at the card. -> { choice } | { note }
export function blockedReply(pending, text) {
  const t = String(text ?? "").trim().toLowerCase();
  if (pending?.kind === "question") {
    const cs = pending.question?.choices ?? [];
    const c = cs.find((c) => c.label.toLowerCase() === t) ?? (/^\d+$/.test(t) ? cs[Number(t) - 1] : undefined);
    if (c) return { choice: c };
    return { note: cs.length ? `Not sent: the agent is waiting on the question above. Pick ${cs.map((c) => `"${c.label}"`).join(", ")} there, or type one of them here.`
      : "Not sent: the agent is waiting on a question panechat can't read. Answer it in the terminal." };
  }
  if (pending?.kind === "permission") return { note: "Not sent: the agent is waiting for an approval. Use the buttons above, or answer in the terminal." };
  return { note: "Not sent: the agent is waiting on something in the terminal. Answer it there." };
}

// A typed reply -> hc args. Multi-line text is one paste, so newlines don't submit early.
export function replyArgs(address, text) {
  if (!address || !text?.trim()) throw new Error("reply needs an address and text");
  return ["send", address, text];
}

// Hermes interrupts its turn on typed input (busy_input_mode: interrupt), so the UI holds the
// reply until it is idle. Claude and Codex take input while working.
// hc states: working | blocked | done | idle ("done" is an idle prompt after a turn).
// Not "blocked": a blocked agent waits on the user, so a held reply never left (Chris's "queued" bug);
// main.js sends text typed then through blockedReply instead.
export const mustQueue = (harness, state) => harness === "hermes" && state === "working";

// ---- card 5: "/" picker, model switch, attachments (pure; main.js runs the hc args) ----
// slashQuery/argQuery/matchCommands/screenNote follow Flockbook's composer.js (MIT, Copyright (c) 2026
// Minchen Lee; see THIRD_PARTY_NOTICES.md). The command lists come from cmds.py.

// The name typed after a leading "/" with no space yet, else null.
export const slashQuery = (text) => /^\/(\S*)$/.exec(String(text ?? ""))?.[1] ?? null;
// "/<name> <part>": the command and the value being typed, else null.
export function argQuery(text) {
  const m = /^\/(\S+) (\S*)$/.exec(String(text ?? ""));
  return m ? { name: m[1], query: m[2] } : null;
}
// Commands whose name starts with q, then those that only contain it (skills are long names).
export function matchCommands(list, q) {
  q = String(q ?? "").toLowerCase();
  const n = (c) => String(c.name).toLowerCase();
  return [...(list ?? []).filter((c) => n(c).startsWith(q)), ...(list ?? []).filter((c) => !n(c).startsWith(q) && n(c).includes(q))];
}
// Models as picker rows after "/model ", matched on value or label.
export const matchModels = (models, q) => (models ?? []).filter((m) =>
  `${m.value} ${m.label ?? ""}`.toLowerCase().includes(String(q ?? "").toLowerCase()));

// A bare screen command ("/model", "/config") opens a picker in the terminal the chat can't show: not sent.
export function screenNote(list, text) {
  const name = /^\/(\S+)$/.exec(String(text ?? "").trim())?.[1];
  const c = name && (list ?? []).find((x) => x.name === name && x.screen);
  if (!c) return null;
  return c.hint ? `/${name} opens a menu in the terminal. Add a value: /${name} ${c.hint}` : `/${name} opens a screen in the terminal. Use it there.`;
}

// Model switch: each harness's own command with a value (bare /model opens a picker in all three).
export function modelArgs(harness, address, model) {
  const v = String(model?.value ?? "").trim();
  if (!address || !v || /\s/.test(v) || !["claude", "codex", "hermes"].includes(harness)) throw new Error(`no model command for ${harness}`);
  const p = harness === "hermes" && model.provider ? ` --provider ${model.provider}` : "";
  return ["send", address, `/model ${v}${p}`];
}

// The current model from the bottom of a fresh screen (the footer is current; logs lag until the next turn).
// Claude's footer is a status line, so it may be absent (pg1 has none): null, and main.js falls back to the log.
const MODEL_LINE = {
  codex: /^\s{2}(\S[^·\n]*?)\s+·\s/m,                       // "  GPT-6.2-Astra low fast · main · Context …"
  hermes: /☤ ([^\s·]+) ·/,                                  // " ☤ qwen3.7-plus · ctx …"
  claude: /^\s{2}((?:Fable|Opus|Sonnet|Haiku)[^|\n]*?)\s*\|/m, // "  Fable 5.2 | medium | $0.00"
};
export function modelOnScreen(harness, text) {
  const lines = String(text ?? "").split("\n").slice(-8).join("\n");
  return MODEL_LINE[harness]?.exec(lines)?.[1]?.trim() || null;
}

// A path as the agent's prompt reads it: quoted when it has a space or shell character (Flockbook's quoted()).
export const quoted = (p) => (/^[A-Za-z0-9_\/.,:@%+=~-]+$/.test(p) ? p : "'" + p.replace(/'/g, "'\\''") + "'");
// Text plus attached files. Hermes only attaches a path at the START of the input (cli _detect_file_drop:
// images become real image attachments, other files "[User attached file: …]"), so for Hermes one file goes
// first and any more are named in the text. Claude and Codex read a named path with their own tools.
export function withFiles(harness, text, paths) {
  text = String(text ?? "").trim();
  if (!paths?.length) return text;
  const q = paths.map(quoted);
  if (harness === "hermes") return [q[0], text, q.slice(1).join(" ")].filter(Boolean).join(" ");
  return [text, q.join(" ")].filter(Boolean).join(" ");
}

// ---- card 4e: Stop, and ↑ to edit and resend (pure; main.js runs the hc args) ----
// Each harness's own cancel key, live on t115/t116/t117: Claude esc ("Interrupted", and the prompt goes BACK
// into its input box), Codex esc ("Conversation interrupted", box empty), Hermes ctrl+c ("⚡ Interrupted", box
// empty). Only ever sent while hc says "working": ctrl+c at an idle Hermes prompt could end the session.
export const CANCEL = { claude: ["esc"], codex: ["esc"], hermes: ["ctrl+c"] };
const AFTER_CANCEL = { claude: ["ctrl+u"] }; // clears the prompt Claude put back, so a resend isn't appended to it
export function cancelArgs(harness, address) {
  if (!address || !CANCEL[harness]) throw new Error(`no cancel key for ${harness}`);
  return [["keys", address, ...CANCEL[harness]], ...(AFTER_CANCEL[harness] ? [["keys", address, ...AFTER_CANCEL[harness]]] : [])];
}
// ↑ in an empty box: the last prompt sent from this view, else the last user message in the log.
export const lastPrompt = (sent, rows) => sent || [...(rows ?? [])].reverse().find((r) => r.k === "user")?.text || null;
// Enter on text loaded with ↑. edit = {working, turn} from hc get at ↑ time; now = {state, turn} at Enter.
// hc's turn counts finished turns, so the same number while working = still the turn being edited.
// -> "cancel" (cancel it, wait for idle, then send) | "send" (the normal send path).
export const resendPlan = (edit, now) =>
  edit?.working && now?.state === "working" && now.turn === edit.turn ? "cancel" : "send";

// ---- card 5b: picker rows, completion, Claude's log model (pure; main.js draws and sends) ----
// What the "/" picker shows for the box text: commands after "/", models after "/model ", else null.
export function pickerRows(cmds, text) {
  const q = slashQuery(text);
  if (q !== null) { const rows = matchCommands(cmds?.commands, q); return rows.length ? { kind: "cmd", rows } : null; }
  const a = argQuery(text);
  if (a?.name !== "model") return null;
  const rows = matchModels(cmds?.models, a.query);
  return rows.length ? { kind: "model", rows } : null;
}
// The box text after picking a row: "/name " (the arg picker follows for /model) or the full model command.
export const completion = (harness, kind, row) => kind === "cmd" ? `/${row.name} `
  : `/model ${row.value}${harness === "hermes" && row.provider ? ` --provider ${row.provider}` : ""}`;
// ---- look B: mode chip, folder chip, Claude's rewind (pure; main.js reads the screen and runs the hc args) ----
// Permission mode off a fresh screen, live on t12v/t12w/t12x (2026-12-01). Claude's footer always names it and
// shift+tab cycles manual -> accept edits -> plan -> auto. Codex names only a non-default mode ("Plan mode
// (⇧tab to cycle)"); shift+tab toggles Plan, so its footer line with no label = Default. Hermes shows none: no chip.
export const MODE_KEY = { claude: "shift+tab", codex: "shift+tab" };
export function modeOnScreen(harness, text) {
  const s = String(text ?? "").split("\n").slice(-8).join("\n");
  if (harness === "claude") return /(?:⏵⏵|⏸) (.+?) on\b/.exec(s)?.[1] ?? null; // "⏵⏵ accept edits on (shift+tab…"
  if (harness === "codex") return /(?:^|\s{2}|· )(\w+(?: \w+)?) mode \(⇧tab/m.exec(s)?.[1] ?? (/Context \d+% left/.test(s) ? "Default" : null);
  return null;
}
// The agent's cwd with the home folder as ~ (this Mac's home, or a remote /home/<u>, /Users/<u>, /root).
export const shortCwd = (cwd, home) => !cwd ? null : home && (cwd === home || cwd.startsWith(home + "/")) ? "~" + cwd.slice(home.length)
  : cwd.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|\/root)(?=\/|$)/, "~");
// Claude's Esc Esc rewind picker (live on t12v): a "Rewind" header, one row per prompt, "❯" on the selected
// row; the cursor starts on "(current)". -> the selected row's text, or null when the picker is not on screen.
export function rewindSelected(text) {
  const lines = String(text ?? "").split("\n"), at = lines.map((l) => /^\s*Rewind\s*$/.test(l)).lastIndexOf(true);
  if (at < 0 || !lines.slice(at).some((l) => /Esc to cancel/.test(l))) return null;
  return lines.slice(at + 1).map((l) => /^\s*❯ (.+?)\s*$/.exec(l)?.[1]).find(Boolean) ?? null;
}
// A picker row shows the prompt's first line, maybe cut with "…".
export function samePrompt(row, prompt) {
  const r = String(row ?? "").replace(/…$/, "").trim(), p = String(prompt ?? "").split("\n")[0].trim();
  return Boolean(r) && (r === p || (String(row).endsWith("…") && p.startsWith(r)));
}
// The confirm step names the prompt and numbers its choices; -> the selected choice's label, or null.
export const rewindChoice = (text) => /Restore to the point before/.test(text ?? "") ? /^\s*❯ \d+\. (.+?)\s*$/m.exec(text)?.[1] ?? null : null;

// Claude with no status line (pg1): the model of the last assistant line in the new log chunk, else null.
export function modelFromLog(chunk) {
  let m = null;
  for (const l of String(chunk ?? "").split("\n")) {
    if (!l.includes('"type":"assistant"')) continue;
    const v = /"model":"([^"]+)"/.exec(l)?.[1];
    if (v && v !== "<synthetic>") m = v;
  }
  return m;
}

// Footer key hints for the reply box: panechat's own keys, and the key Stop really sends when it isn't Esc
// (Hermes: ctrl+c). Esc stops only while the agent works and the box is empty, so it shows only then.
export function keyHints(harness, working) {
  const c = CANCEL[harness]?.[0];
  return [["⇧⏎", "newline"], ["↑", "edit last"], ...(working && c ? [["esc", c === "esc" ? "stop" : `stop (${c})`]] : [])];
}
