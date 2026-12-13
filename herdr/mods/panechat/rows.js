// Claude Code session jsonl -> chat rows. Pure (no herdr imports), so `bun test` loads it.
// Row shape follows flockbook-modfeed's `row` (k: "user" | "assistant" | "tools" | "note",
// id, ts, text, calls); see THIRD_PARTY_NOTICES.md. Calls carry what a compact card needs:
// name, summary, done, error, exit (Bash), diff lines (Edit/Write/MultiEdit), output.
// Look A (Tern style): k "thinking" rows (the model's reasoning, drawn dim italic) and state.version
// (the harness version from its log, for the chat header). Empty or encrypted reasoning makes no row.

import { samePrompt } from "./keys.js";

const TRIM = 600; // ponytail: output is cut for the card; full output stays in the terminal.

export function newState() {
  return { rows: [], calls: new Map(), rest: "" };
}

// One-line description of a tool call, from its input.
export function summary(name, input = {}) {
  const v = input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.query ?? input.description ?? input.prompt ?? input.skill;
  return typeof v === "string" ? v.split("\n")[0].slice(0, 200) : name;
}

// Diff lines ("+x", "-y", " z") for file tools: the result's structuredPatch, else the input.
export function diffOf(name, input = {}, result) {
  const patch = result?.structuredPatch;
  if (Array.isArray(patch) && patch.length) return patch.flatMap((h) => h.lines ?? []);
  const lines = (s) => String(s ?? "").replace(/\n$/, "").split("\n");
  if (name === "Edit") return [...lines(input.old_string).map((l) => "-" + l), ...lines(input.new_string).map((l) => "+" + l)];
  if (name === "MultiEdit") return (input.edits ?? []).flatMap((e) => [...lines(e.old_string).map((l) => "-" + l), ...lines(e.new_string).map((l) => "+" + l)]);
  if (name === "Write") return lines(input.content).map((l) => "+" + l);
  return null;
}

const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => (b.type === "text" ? b.text : "")).join("\n") : "");

// Typed or pasted by the person, not harness noise (<command-name>, <system-reminder>, ...).
const isHuman = (o, text) => !o.isMeta && text.trim() && !/^\s*<[a-z-]+>/.test(text);
// A message sent with `hc send` from another machine arrives wrapped: <hc from="mac/ppid:1">text</hc>.
// A multi-line paste (hc send, panechat) is logged by Claude as \n\n<pasted_content id="aaf5">\ntext\n</pasted_content id="aaf5">\n
// (seen live, card t_8b3ab9b9): only that whole, matched pair is taken off.
// A multi-line hc send nests them, paste outside (seen live): take the paste off first.
export const unwrap = (text) => text.replace(/^\s*<pasted_content( id="[^"]*")?>\n?([\s\S]*?)\n?<\/pasted_content\1>\s*$/, "$2")
  .replace(/^\s*<hc from="[^"]*">([\s\S]*)<\/hc>\s*$/, "$1");

// Shared by every harness: a tool call becomes a card; consecutive calls share one card row.
function pushCall(state, ts, id, name, input = {}, extra = {}) {
  const call = { id, name, ts, summary: summary(name, input), input, done: false, error: false, exit: null, diff: null, output: "", ...extra };
  state.calls.set(id, call);
  const last = state.rows[state.rows.length - 1];
  if (last?.k === "tools") last.calls.push(call);
  else state.rows.push({ k: "tools", id: "tools-" + id, ts, calls: [call] });
  return call;
}

function endCall(call, { error = false, exit = null, output = "", diff = call.diff } = {}) {
  call.done = true;
  call.error = Boolean(error);
  call.exit = exit;
  call.output = output.length > TRIM ? output.slice(0, TRIM) + "…" : output;
  call.diff = diff;
}

const addCall = (state, o, b) => pushCall(state, Date.parse(o.timestamp) || null, b.id, b.name, b.input ?? {});

function finishCall(state, o, b) {
  const call = state.calls.get(b.tool_use_id);
  if (!call) return;
  const out = textOf(b.content);
  const m = /^Exit code (\d+)/.exec(out);
  endCall(call, {
    error: b.is_error, output: out,
    exit: call.name === "Bash" ? (m ? Number(m[1]) : b.is_error ? null : 0) : null,
    diff: diffOf(call.name, call.input, o.toolUseResult),
  });
  if (call.name === "AskUserQuestion") { // the picked answers live only here, never as a typed prompt
    const ans = o.toolUseResult?.answers ?? {}; // {question text: label or typed "Other" text}
    answered(state, `${o.uuid}-ans`, Date.parse(o.timestamp) || null, (call.input.questions ?? [])
      .map((q) => ({ q: q.question, a: ans[q.question] ?? null, why: "skipped" }))); // a dismissed picker answers none
  }
}

// Answers to an agent's question (Claude AskUserQuestion, Hermes clarify): one k "answer" row with a
// {q, a} pair per answered question, and a dim note when some got none. Not k "user", so the optimistic
// settle, Fork and the user-row lookups never take it for a typed prompt.
function answered(state, id, ts, list) {
  const pairs = list.filter((x) => typeof x.a === "string" && x.a.trim());
  if (pairs.length) state.rows.push({ k: "answer", id, ts, pairs });
  const miss = list.find((x) => !pairs.includes(x));
  if (miss) state.rows.push({ k: "note", id: `${id}-none`, ts, text: `No answer (${miss.why})` });
}

// One parsed jsonl object into the state.
// Look B: a rewind (Esc Esc, or panechat's Fork) appends the next prompt with a parentUuid from BEFORE the last
// typed prompt (seen 16 times in real logs). Rows remember their line number (at); such a prompt drops the
// abandoned branch first. ponytail: a tools row started before the fork point keeps calls added after it.
export function apply(state, o) {
  if (!o || o.isSidechain) return;
  if (o.uuid) (state.at ??= new Map()).set(o.uuid, (state.n = (state.n ?? 0) + 1));
  if (o.type !== "user" && o.type !== "assistant") return;
  const n = state.rows.length;
  applyMsg(state, o);
  for (let i = n; i < state.rows.length; i++) state.rows[i].at = state.n;
}

// A context compaction: one small dim divider instead of the injected summary prompt (two in a row merge).
function compacted(state, id, ts) {
  if (state.rows.at(-1)?.k !== "compact") state.rows.push({ k: "compact", id, ts, text: "Context compacted" });
}

function applyMsg(state, o) {
  if (o.version) state.version = o.version;
  const ts = Date.parse(o.timestamp) || null;
  const content = o.message?.content;
  // Claude marks the summary prompt it injects after /compact or auto-compact (seen in 131 of 131 logs here).
  if (o.type === "user" && o.isCompactSummary) return compacted(state, o.uuid, ts);
  if (o.type === "user" && typeof content === "string") {
    const text = unwrap(content);
    if (!isHuman(o, text)) return;
    const p = state.at?.get(o.parentUuid);
    if (p && p < (state.lastUser ?? 0)) state.rows = state.rows.filter((r) => (r.at ?? 0) <= p);
    state.lastUser = state.n;
    state.rows.push({ k: "user", id: o.uuid, ts, text });
    return;
  }
  if (!Array.isArray(content)) return;
  content.forEach((b, i) => {
    if (b.type === "tool_use") addCall(state, o, b);
    else if (b.type === "tool_result") finishCall(state, o, b);
    else if (b.type === "thinking" && b.thinking?.trim()) state.rows.push({ k: "thinking", id: `${o.uuid}-${i}`, ts, text: b.thinking });
    else if (b.type === "text" && o.type === "assistant" && b.text.trim()) state.rows.push({ k: "assistant", id: `${o.uuid}-${i}`, ts, text: b.text });
    else if (b.type === "text" && o.type === "user") {
      if (/^\[Request interrupted/.test(b.text)) state.rows.push({ k: "note", id: `${o.uuid}-${i}`, ts, text: "Interrupted" });
      else if (isHuman(o, b.text)) state.rows.push({ k: "user", id: `${o.uuid}-${i}`, ts, text: b.text });
    }
  });
}

// Fork from here on rows[i] (an assistant reply): the user row that follows its turn. undefined = not the end of a
// turn (another reply follows first: no button); null = the latest reply (nothing to rewind).
export function nextPrompt(rows, i) {
  for (let j = i + 1; j < rows.length; j++) {
    if (rows[j].k === "user") return rows[j];
    if (rows[j].k === "assistant") return undefined;
  }
  return null;
}

// Feed a chunk of the file (any split); a trailing partial line waits for the next chunk.
// `apply` picks the harness: Claude Code (default) or Codex (applyCodex).
export function feed(state, chunk, applyLine = apply) {
  const lines = (state.rest + chunk).split("\n");
  state.rest = lines.pop();
  for (const l of lines) {
    if (!l.trim()) continue;
    try { applyLine(state, JSON.parse(l)); } catch { /* a torn or foreign line: skip */ }
  }
  return state;
}

// The jsonl path Claude Code writes for a session: cwd with every non-alphanumeric as "-"
// (seen: "/.hermes" -> "--hermes", "com~apple~CloudDocs" -> "com-apple-CloudDocs").
export function logPath(home, cwd, sessionId) {
  return `${home}/.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, "-")}/${sessionId}.jsonl`;
}

// Unified diff text -> diff lines, without the ---/+++/@@ headers.
const udiff = (t) => String(t ?? "").split("\n").filter((l) => /^[-+ ]/.test(l) && !/^(---|\+\+\+) /.test(l));

// ---- Codex (~/.codex/sessions/**/rollout-*.jsonl). Two generations seen on this Mac:
// older: response_item function_call {name: exec_command|shell_command, arguments {cmd}} + function_call_output
//   ("Process exited with code N ... Output:\n..."), custom_tool_call apply_patch (+ item_completed FileChange).
// newer (0.17x, "code mode"): custom_tool_call exec (JS wrapper) whose real work is reported as
//   event_msg item_completed CommandExecution {command, exit_code, aggregated_output} / FileChange / McpToolCall.
// The JS wrapper is not shown; its inner items are. Messages: response_item message role user|assistant.
const codexText = (c) => (Array.isArray(c) ? c.map((b) => b.text ?? "").join("\n") : String(c ?? ""));
const codexNoise = (t) => /^\s*(<|# AGENTS\.md|# Files mentioned)/.test(t) && !/## My request:/.test(t);

function patchDiff(input) { // apply_patch input: "*** Update File: x" + hunk lines
  return String(input ?? "").split("\n").filter((l) => /^[-+ ]/.test(l) && !l.startsWith("***"));
}

export function applyCodex(state, o) {
  const p = o?.payload;
  if (!p) return;
  const ts = Date.parse(o.timestamp) || null;
  if (o.type === "session_meta" && p.cli_version) state.version = p.cli_version;
  if (o.type === "compacted") return compacted(state, `c-${o.ordinal ?? ts}`, ts); // Codex's own compaction item
  if (o.type === "response_item") {
    if (p.type === "message" && (p.role === "user" || p.role === "assistant")) {
      let text = codexText(p.content);
      if (p.role === "user") {
        if (codexNoise(text)) { const m = /## My request:\n([\s\S]*)/.exec(text); if (!m) return; text = m[1]; }
        if (text.trim()) state.rows.push({ k: "user", id: p.id ?? `u-${o.ordinal ?? ts}`, ts, text: text.trim() });
      } else if (text.trim()) state.rows.push({ k: "assistant", id: p.id ?? `a-${o.ordinal ?? ts}`, ts, text });
    } else if (p.type === "function_call") {
      let input = {};
      try { input = JSON.parse(p.arguments || "{}"); } catch {}
      const shell = /^(exec_command|shell_command|shell|local_shell)$/.test(p.name);
      const cmd = Array.isArray(input.command) ? input.command[input.command.length - 1] : input.cmd ?? input.command;
      pushCall(state, ts, p.call_id, shell ? "Bash" : p.name, shell ? { command: cmd } : input);
    } else if (p.type === "function_call_output") {
      const call = state.calls.get(p.call_id);
      if (!call) return;
      const out = typeof p.output === "string" ? p.output : codexText(p.output);
      const m = /Process exited with code (\d+)/.exec(out);
      const exit = m ? Number(m[1]) : null;
      endCall(call, { exit, error: exit !== null && exit !== 0, output: out.replace(/^[\s\S]*?Output:\n/, "") });
    } else if (p.type === "custom_tool_call" && p.name === "apply_patch") {
      const file = /\*\*\* (?:Update|Add|Delete) File: (.+)/.exec(p.input ?? "")?.[1];
      pushCall(state, ts, p.call_id, "Edit", { file_path: file }, { diff: patchDiff(p.input) });
    } else if (p.type === "custom_tool_call_output") {
      const call = state.calls.get(p.call_id);
      if (call && !call.done) endCall(call, { output: codexText(p.output) });
    }
    return;
  }
  if (o.type !== "event_msg" || p.type !== "item_completed") return;
  const it = p.item ?? {};
  const said = (it.summary_text ?? []).join("\n").trim(); // usually [] (encrypted): then no row
  if (it.type === "Reasoning" && said) state.rows.push({ k: "thinking", id: it.id ?? `r-${o.ordinal ?? ts}`, ts, text: said });
  else if (it.type === "CommandExecution") {
    const cmd = Array.isArray(it.command) ? it.command[it.command.length - 1] : String(it.command ?? "");
    const call = state.calls.get(it.id) ?? pushCall(state, ts, it.id, "Bash", { command: cmd });
    endCall(call, { exit: it.exit_code ?? null, error: it.status === "failed" || (it.exit_code ?? 0) !== 0, output: it.aggregated_output ?? it.stdout ?? "" });
  } else if (it.type === "FileChange") {
    const files = Object.keys(it.changes ?? {});
    const diff = files.flatMap((f) => udiff(it.changes[f].unified_diff ?? it.changes[f].content));
    const call = state.calls.get(it.id) ?? pushCall(state, ts, it.id, "Edit", { file_path: files.join(", ") });
    endCall(call, { error: it.status === "failed", diff: diff.length ? diff : call.diff, output: it.stdout ?? "" });
  } else if (it.type === "McpToolCall") {
    const call = state.calls.get(it.id) ?? pushCall(state, ts, it.id, `${it.server}.${it.tool}`, it.arguments ?? {});
    endCall(call, { error: it.status === "failed" || Boolean(it.error), output: codexText(it.result?.content) });
  } else if (it.type === "WebSearch") {
    endCall(pushCall(state, ts, it.id, "WebSearch", { query: it.query ?? it.action?.query }));
  }
}

// ---- Hermes (state.db messages rows, read by feed.py read-only):
// {id, role: user|assistant|tool|session_meta, content, tool_calls (JSON [{id, function: {name, arguments}}]),
//  tool_call_id, tool_name, timestamp (epoch s)}. Tool content is usually JSON: terminal
//  {output, exit_code, error}; patch {success, diff}; else plain text.
// Hermes stores no flag feed.py can rely on for every version: its compressor writes fixed prefixes, and
// hermes-agent session_rules/turns.py says "content string is the authoritative marker". The handoff
// (SUMMARY_PREFIX, LEGACY_SUMMARY_PREFIX, merged PRIOR CONTEXT) becomes the divider; the restated in-flight
// request and the no-user-turn continuation are copies the compressor wrote, not something typed: dropped.
const HERMES_HANDOFF = /^\[(CONTEXT COMPACTION — REFERENCE ONLY\]|CONTEXT SUMMARY\]:|PRIOR CONTEXT — for reference only; not a new message\])/;
const HERMES_REPLAY = /^(\[STILL IN PROGRESS — this is the active request, restated after the compaction boundary|Continue from the compressed conversation context above\. This marker exists because)/;

// Text Hermes appends to the stored user message: hermes-agent turn_context.py compose_user_api_content does
// `content + "\n\n" + injection` (memory block, then each pre_llm_call plugin context), and a multimodal turn adds
// it as a later text part. So every injected block starts on its own line after what was typed; the bubble keeps
// what comes before the first one. Exact heads, each from its source (never guessed wording):
//   <memory-context>\n[System note: …   hermes-agent agent/memory_context.py build_memory_context_block
//   [Herm settings changed]             ~/.hermes/plugins/herm turn_context
//   [Herm rendering context v1]         Herm.app (closed by "[/Herm rendering context]")
//   PONYTAIL MODE ACTIVE — level:       ~/.hermes/plugins/ponytail _pre_llm_call
//   [Conduit: / [Conduit] / [Conduit draws boards   ~/.hermes/plugins/conduit_push turn notes
// A head must open a line after other text: a message that starts with one, or a mention mid-line, is kept.
const HERMES_INJECTED = /\n(?:<memory-context>\n\[System note: |\[Herm settings changed\] |\[Herm rendering context v1\]\n|PONYTAIL MODE ACTIVE — level: |\[Conduit: |\[Conduit\] |\[Conduit draws boards)/;
export function stripInjected(text) {
  const m = HERMES_INJECTED.exec(text ?? "");
  return m ? text.slice(0, m.index).trimEnd() : text;
}

export function applyHermes(state, r) {
  const ts = r.timestamp ? Math.round(r.timestamp * 1000) : null;
  if ((r.role === "user" || r.role === "assistant") && HERMES_HANDOFF.test(r.content ?? "")) return compacted(state, `h${r.id}`, ts);
  if (r.role === "user" && HERMES_REPLAY.test(r.content ?? "")) return;
  if (r.role === "user") {
    const text = stripInjected(r.content ?? "");
    if (text.trim()) state.rows.push({ k: "user", id: `h${r.id}`, ts, text });
  } else if (r.role === "assistant") {
    if (r.reasoning?.trim()) state.rows.push({ k: "thinking", id: `h${r.id}-t`, ts, text: r.reasoning });
    if (r.content?.trim()) state.rows.push({ k: "assistant", id: `h${r.id}`, ts, text: r.content });
    let calls = [];
    try { calls = JSON.parse(r.tool_calls || "[]"); } catch {}
    for (const c of calls) {
      let input = {};
      try { input = JSON.parse(c.function?.arguments || "{}"); } catch {}
      const raw = c.function?.name ?? "tool";
      const name = { terminal: "Bash", patch: "Edit", write_file: "Write" }[raw] ?? raw; // same cards as Claude
      pushCall(state, ts, c.id ?? c.call_id, name, input, { diff: diffOf(name, input) });
    }
  } else if (r.role === "tool") {
    const call = state.calls.get(r.tool_call_id);
    if (!call) return;
    let j = null;
    try { j = JSON.parse(r.content); } catch {}
    const exit = j && typeof j.exit_code === "number" ? j.exit_code : null;
    const error = Boolean(j?.error) || j?.success === false || (exit !== null && exit !== 0);
    const out = j ? String(j.output ?? j.error ?? j.content ?? "") : String(r.content ?? "");
    endCall(call, { exit, error, output: out, diff: j?.diff ? udiff(j.diff) : call.diff });
    // clarify: {responses: [{question, status: answered|skipped|unanswered, user_response}], outcome: submitted|timed_out|...}
    if (call.name === "clarify" && Array.isArray(j?.responses)) answered(state, `h${r.id}-ans`, ts, j.responses.map((x) => ({
      q: x.question, a: x.status === "answered" ? x.user_response : null,
      why: x.status === "skipped" || j.outcome === "submitted" ? "skipped" : String(j.outcome || "unanswered").replace(/_/g, " ") })));
  }
}

export function feedHermes(state, rows) {
  for (const r of rows) applyHermes(state, r);
  return state;
}

// ---- Folded tool steps (Tern look). A turn = a user row and what follows it up to the next user row. Rows -> what
// to draw: a finished turn's thinking, tool cards and every reply but its last fold into one k "fold" row ("Worked
// for Ns", at the first folded row's place, folded rows kept in `rows` for opening). The turn still running (the
// last one, while `running`) folds thinking and tools only and shows its newest call under the line. Answers,
// compaction dividers and notes never fold. secs: from the turn's first row ts to its last (or `now` while running).
const FOLDS = new Set(["thinking", "tools", "assistant"]);
// Claude Code's spinner line off a screen read: the last "✻ Tinkering… (1m 12s · ↓ 6.8k tokens · esc to interrupt)"
// → { what: "Tinkering…", facts: "1m 12s · ↓ 6.8k tokens" }, or null. Needs the timer, so an idle screen gives
// null, and Codex's "• Working (12s • esc to interrupt)" (its own glyph) is skipped. Adapted from Over9k's
// over9k-chat readScreen() and working() (MIT).
const SPIN = /^\s*[·✢✳✶✻✽*]\s+(\S.*?)\s*\(([^()]*\b\d+s\b[^()]*)\)\s*$/;
export function spinnerOf(text) {
  const lines = (text ?? "").split("\n").map((l) => l.replace(/^\s*[│┃]\s?|\s?[│┃]\s*$/g, ""));
  const m = lines.reverse().map((l) => SPIN.exec(l)).find(Boolean);
  return m ? { what: m[1], facts: m[2].split(/\s*·\s*/).filter((x) => x && !/esc to interrupt/.test(x)).join(" · ") } : null;
}

export const took = (ms) => { if (ms === null || !Number.isFinite(ms)) return ""; const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };

export function fold(rows, now, running) {
  const out = [];
  let start = 0;
  for (let i = 0; i <= rows.length; i++) {
    if (i < rows.length && !(rows[i].k === "user" && i > start)) continue;
    const turn = rows.slice(start, i), live = running && i === rows.length;
    start = i;
    const lastReply = turn.findLastIndex((r) => r.k === "assistant");
    const folds = (r, j) => FOLDS.has(r.k) && (live ? r.k !== "assistant" : j !== lastReply);
    const ts = turn.map((r) => r.ts).filter((x) => typeof x === "number"), first = turn.findIndex(folds);
    const f = { k: "fold", id: `fold-${turn[0]?.id ?? "start"}`, running: live, rows: turn.filter(folds),
      ms: ts.length ? (live ? now : Math.max(...ts)) - Math.min(...ts) : null }; // no timestamps: no time shown
    if (!f.rows.length && !live) { out.push(...turn); continue; }
    const at = first < 0 ? (turn[0]?.k === "user" ? 1 : 0) : first; // a running turn with nothing yet: under the prompt
    turn.forEach((r, j) => { if (j === at) out.push(f); if (!folds(r, j)) out.push(r); });
    if (at >= turn.length) out.push(f);
    const call = live && f.rows.filter((r) => r.k === "tools").at(-1)?.calls.at(-1);
    if (call) out.push({ k: "tools", id: `now-${call.id}`, ts: now, calls: [call] }); // only the current tool
  }
  return out;
}

// A diff card's header counts: lines added and removed, from diffOf/patchDiff/udiff lines ("+x", "-y", " z").
export const diffCount = (lines) => ({ add: (lines ?? []).filter((l) => l[0] === "+").length, del: (lines ?? []).filter((l) => l[0] === "-").length });

// A done fold's tail: "4 steps · Read notes.txt, Bash ls -la" (step count from the folded calls, then the first two
// calls, a path shown as its file name), cut to `max` chars so the line stays one line. "" when nothing was called.
export function foldSummary(f, max = 80) {
  const calls = (f?.rows ?? []).filter((r) => r.k === "tools").flatMap((r) => r.calls);
  if (!calls.length) return "";
  const said = (c) => [c.name, /^[~/.]\S*\/\S+$/.test(c.summary ?? "") ? c.summary.split("/").pop() : c.summary]
    .filter((x, i) => x && (i === 0 || x !== c.name)).join(" ");
  const text = `${calls.length} step${calls.length === 1 ? "" : "s"} · ${calls.slice(0, 2).map(said).join(", ")}`;
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

// Sent bubbles go where they were sent (by ts), not after everything: a Hermes prompt reaches state.db only when its
// turn ends, so the turn's logged tool rows would otherwise sit before it and fold into the previous turn.
// ponytail: compares this Mac's send time with the log's; a remote host's clock skew can misplace it by that skew.
export function withSent(rows, sent) {
  const out = [...rows];
  for (const p of sent) { const i = out.findIndex((r) => !r.pending && typeof r.ts === "number" && r.ts >= p.ts); i < 0 ? out.push(p) : out.splice(i, 0, p); }
  return out;
}

// ---- Optimistic user rows: the sent text shows at once (dimmed) until the agent's log has it.
// `before` = ids of the user rows already there at send time, so a resend of the same text never settles
// against the older bubble. Each new log row settles one optimistic row (the oldest that matches).
// A "/" command is logged as harness markup (<command-name>), never as a user row: no optimistic row for it.
export const PENDING_MS = 60000;
export const optimistic = (rows, text, now) => /^\s*\//.test(text) || !text.trim() ? null
  : { k: "user", id: `sent-${now}`, ts: now, text, pending: true, before: new Set(rows.filter((r) => r.k === "user").map((r) => r.id)) };

// -> the optimistic rows still waiting: not yet in the log. A row expires PENDING_MS after sending, but not while
// the agent is working (`busy`): a Hermes prompt can reach state.db only when its turn ends.
export function settle(rows, waiting, now, busy = false) {
  const used = new Set();
  return waiting.filter((p) => {
    if (!busy && now - p.ts > PENDING_MS) return false;
    const hit = rows.find((r) => r.k === "user" && !p.before.has(r.id) && !used.has(r.id) && samePrompt(r.text.split("\n")[0], p.text));
    if (hit) used.add(hit.id);
    return !hit;
  });
}

// A user bubble is drawn as markdown, where a lone newline is a space: typed line breaks would vanish.
// Each newline outside a ``` fence becomes a markdown hard break ("  \n"); fenced code is left as typed.
export function hardBreaks(text) {
  let fence = false;
  return String(text ?? "").split("\n").map((l, i, all) => {
    if (/^\s*```/.test(l)) fence = !fence;
    return fence || i === all.length - 1 || /^\s*```/.test(l) ? l : l + "  ";
  }).join("\n");
}
