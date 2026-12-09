// Look B: token usage from the session log -> cost and context gauge. Pure (no herdr imports), so `bun test` loads it.
// Claude: every assistant line carries message.usage (one API call; a call with several content blocks repeats
// the same usage on each line, so it is keyed by message.id). Codex: event_msg token_count carries the running
// total, the last call and the model's context window. Hermes: feed.py passes its sessions row (Hermes' own
// counts and cost estimate). Anything we can't compute exactly is null, and main.js hides that chip.

// ponytail: list prices go stale. Per 1M tokens: [input, output, cache read, cache write (5 min)], copied from
// Hermes' agent/usage_pricing.py (Anthropic and OpenAI list prices, Nov 2026). A model not listed shows no cost.
export const PRICES = {
  "claude-opus-5-5": [4, 20, 0.2, 5],
  "claude-opus-5": [5, 25, 0.5, 6.25],
  "claude-fable-5-2": [8, 40, 0.2, 10],
  "claude-mythos-5-2": [8, 40, 0.2, 10],
  "gpt-6.2-sol": [2, 10, 0.1, 2.5],
  "gpt-5.6-sol": [5, 30, 0.5, 6.25],
  "gpt-5.6-luna": [1, 6, 0.1, 1.25],
};
const CLAUDE_1H_WRITE = 2; // a 1-hour cache write bills at 2x input (5-minute writes use the table's column)
const CODEX_TIER = 272000; // gpt-6.x bills a whole call above 272K input at a higher tier: then no cost is shown

// Context windows Claude does not log (Codex logs model_context_window). Longest prefix wins; "[1m]" means 1M.
export const WINDOWS = { "claude-opus-5": 1e6, "claude-fable-5": 1e6, "claude-mythos-5": 1e6, "claude-haiku-5": 1e6, "claude-sonnet-5": 1e6 };
export function windowOf(model) {
  if (!model) return null;
  if (/\[1m\]$/.test(model)) return 1e6;
  const k = Object.keys(WINDOWS).filter((p) => model.startsWith(p)).sort((a, b) => b.length - a.length)[0];
  return k ? WINDOWS[k] : null;
}
const priceOf = (model) => PRICES[String(model ?? "").replace(/\[1m\]$/, "")] ?? null;

export const newUsage = () => ({ calls: new Map(), model: null, input: null, window: null, total: null, off: false });

const inputSide = (u) => (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);

// One Claude jsonl object. Sidechain (subagent) calls count toward cost, not toward this context.
export function addClaude(s, o) {
  const m = o?.type === "assistant" ? o.message : null;
  if (!m?.usage || m.model === "<synthetic>") return s;
  s.calls.set(m.id ?? o.uuid, { model: m.model, usage: m.usage });
  if (!o.isSidechain) { s.model = m.model; s.input = inputSide(m.usage); s.window = windowOf(m.model); }
  return s;
}

// Every call priced at its model's rate; null when one model has no price or a call ran in fast mode.
export function claudeCost(s) {
  let usd = 0;
  for (const { model, usage: u } of s.calls.values()) {
    const p = priceOf(model);
    if (!p || u.speed === "fast") return null;
    const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    const w5m = (u.cache_creation_input_tokens ?? 0) - w1h;
    usd += (u.input_tokens ?? 0) * p[0] + (u.output_tokens ?? 0) * p[1] + (u.cache_read_input_tokens ?? 0) * p[2]
      + w5m * p[3] + w1h * p[0] * CLAUDE_1H_WRITE;
  }
  return s.calls.size ? usd / 1e6 : null;
}

// One Codex rollout object.
export function addCodex(s, o) {
  const p = o?.payload;
  if (o?.type === "turn_context" && p?.model) s.model = p.model;
  if (p?.type === "thread_settings_applied" && p.thread_settings?.service_tier && p.thread_settings.service_tier !== "default") s.off = true;
  if (p?.type === "token_count" && p.info) {
    s.total = p.info.total_token_usage ?? s.total;
    s.input = p.info.last_token_usage?.input_tokens ?? s.input;
    s.window = p.info.model_context_window ?? s.window;
    if ((p.info.last_token_usage?.input_tokens ?? 0) > CODEX_TIER) s.off = true;
  }
  return s;
}

// Codex input_tokens includes the cached part; output includes reasoning.
export function codexCost(s) {
  const p = priceOf(s.model), t = s.total;
  if (!p || !t || s.off) return null;
  const read = t.cached_input_tokens ?? 0, write = t.cache_write_input_tokens ?? 0;
  return ((t.input_tokens - read - write) * p[0] + t.output_tokens * p[1] + read * p[2] + write * p[3]) / 1e6;
}

// Hermes sessions row (feed.py): its own estimate, and the last call's prompt size from model_config._usage_anchor.
export function hermesUsage(r) {
  if (!r) return { cost: null, ctx: null };
  let anchor = null;
  try { anchor = JSON.parse(r.model_config || "{}")._usage_anchor?.prompt_tokens ?? null; } catch {}
  return { cost: typeof r.estimated_cost_usd === "number" ? r.estimated_cost_usd : null, ctx: gauge(anchor, windowOf(r.model)) };
}

// Context % = the last call's input-side tokens / the model's window. null when either is unknown.
export const gauge = (input, window) => (input && window ? { pct: Math.round((100 * input) / window), window } : null);

// The chips for one harness. cut = the first read skipped the head of a long Claude log, so its cost is unknown.
export function usageView(harness, s, { cut = false, hermes = null } = {}) {
  if (harness === "hermes") return hermesUsage(hermes);
  return { cost: harness === "codex" ? codexCost(s) : cut ? null : claudeCost(s), ctx: gauge(s.input, s.window) };
}

// The footer's token and cache figures, summed over the session from the same usage fields. tokens = input side
// (fresh + cache reads + cache writes) + output; cache = cache reads / input side. null when the log has no counts.
// No tokens/s: none of the three logs records how long a call took (only line timestamps), so it is never shown.
export function meters(harness, s, hermes = null) {
  let inp = 0, read = 0, out = 0;
  if (harness === "hermes") {
    if (!hermes) return { tokens: null, cache: null };
    read = hermes.cache_read_tokens ?? 0; out = hermes.output_tokens ?? 0;
    inp = (hermes.input_tokens ?? 0) + read + (hermes.cache_write_tokens ?? 0);
  } else if (harness === "codex") {
    const t = s.total; // Codex input_tokens already includes the cached part
    if (!t) return { tokens: null, cache: null };
    inp = t.input_tokens ?? 0; read = t.cached_input_tokens ?? 0; out = t.output_tokens ?? 0;
  } else for (const { usage: u } of s.calls.values()) { inp += inputSide(u); read += u.cache_read_input_tokens ?? 0; out += u.output_tokens ?? 0; }
  return { tokens: inp + out || null, cache: inp ? Math.round((100 * read) / inp) : null };
}

export const money = (usd) => (usd >= 100 ? `$${usd.toFixed(0)}` : `$${usd.toFixed(2)}`);
export const tokens = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(2)}M` : `${Math.round(n / 1000)}K`);
export const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ","); // the mod runtime's toLocaleString doesn't group
