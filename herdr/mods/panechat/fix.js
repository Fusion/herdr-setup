// "Fix sidebar for Chat view". In Chat view a pane's terminal is parked (no pane), so Herdr's agents()
// drops it and every mod that lists agents loses it. Parked terminals carry core label panechat.chat, and
// the fixes here (fix-<mod>.patch, one file each, header `# what:` / `# upstream:`) teach known mods to
// read it. Pure: every Herdr or OS call comes in through `io`, so fix_check.mjs runs this same code
// under node. io = { home, fixes, read(path) -> text|null, write(path, text, expected),
// patch(file, patchFile) -> {code, stdout} (the patched text on stdout, nothing written), run(cmd, args), sleep(ms) }.

export const SHIPPED = ["tabs", "spaces", "workspace-status", "changes"]; // Herdr's: replaced on update, so fixed as a clone
export const KNOWN = [...SHIPPED, "agent-cards", "filetree", "spaces-sidebar", "prs", "better-sidebar"]; // other people's: patched in place
export const MARK = "panechat.chat"; // a fixed file reads this label; that is how a fix is detected, never by name

// Every mod a layout tree names (blocks, pane headers, floats), once each.
export function modsIn(node, out = new Set()) {
  if (Array.isArray(node)) node.forEach((n) => modsIn(n, out));
  else if (node && typeof node === "object")
    for (const [k, v] of Object.entries(node)) k === "mod" && typeof v === "string" ? out.add(v) : modsIn(v, out);
  return out;
}

// A patch's one-line summary and the one file it changes.
export const parseFix = (text) => ({ what: /^# what: (.*)$/m.exec(text)?.[1] ?? "", file: /^\+\+\+ b\/(\S+)/m.exec(text)?.[1] ?? null });

// Which known mod this is: its own name, a "<known>-..." copy (longest match), or what mod.json says it was
// cloned from. The name goes first: spaces-sidebar is itself cloned_from spaces, so a spaces-sidebar-x copy
// would otherwise get the spaces fix.
export function knownOf(name, modJson) {
  if (KNOWN.includes(name)) return name;
  const pre = KNOWN.filter((k) => name.startsWith(k + "-")).sort((a, b) => b.length - a.length)[0];
  if (pre) return pre;
  let from = null;
  try { from = JSON.parse(modJson ?? "{}").cloned_from?.name; } catch {}
  return KNOWN.includes(from) ? from : null;
}

// The layout's known mods that don't read the label yet: [{mod, key, what, file, patch, shipped}]. Reads only.
export async function scan(io, tree) {
  const todo = [];
  for (const mod of modsIn(tree)) {
    const dir = `${io.home}/mods/${mod}`, key = knownOf(mod, await io.read(`${dir}/mod.json`));
    if (!key) continue;
    const patch = `${io.fixes}/fix-${key}.patch`, { what, file } = parseFix((await io.read(patch)) ?? "");
    const text = file && (await io.read(`${dir}/${file}`));
    if (text == null || text.includes(MARK)) continue; // not that mod after all, or already fixed
    todo.push({ mod, key, what, file, patch, shipped: SHIPPED.includes(mod) });
  }
  return todo;
}

// The file's text with the fix in, or throw. Nothing is written; a hunk that doesn't fit (a newer
// version) fails the whole mod: no fuzz, never forced.
async function patched(io, path, patch) {
  const r = await io.patch(path, patch);
  if (r.code !== 0 || !r.stdout.includes(MARK)) throw new Error("the fix doesn't fit this version, so it was left as is");
  return r.stdout;
}

// Writes `text` as a backup, replacing an older backup (a backup is of the file as it was just now).
const backup = async (io, path, text) => io.write(`${path}.bak-panechat`, text, await io.read(`${path}.bak-panechat`));

async function fixOne(io, it, swap, layoutShipped) {
  if (it.shipped) {
    if (layoutShipped) throw new Error("this layout is Herdr's own: Duplicate layout first, then run the fix there");
    const as = `${it.mod}-panechat`, dst = `${io.home}/mods/${as}/${it.file}`;
    let have = await io.read(dst);
    if (have == null) {
      await patched(io, `${io.home}/mods/${it.mod}/${it.file}`, it.patch); // fits? check before making a clone
      io.run("mod.clone", { name: it.mod, as });
      for (let i = 0; i < 20 && (have = await io.read(dst)) == null; i++) await io.sleep(150);
      if (have == null) throw new Error(`mod.clone didn't make ${as}`);
    }
    if (!have.includes(MARK)) await io.write(dst, await patched(io, dst, it.patch), have);
    swap[it.mod] = as;
    return `uses ${as} now, a fixed copy (Herdr's ${it.mod} is untouched)`;
  }
  const path = `${io.home}/mods/${it.mod}/${it.file}`, text = await io.read(path);
  const next = await patched(io, path, it.patch);
  await backup(io, path, text);
  await io.write(path, next, text); // rejects if the file changed since it was read
  return `patched; the old file is ${it.file}.bak-panechat`;
}

// Fixes `todo` (from scan) and points the shown layout's blocks at the shipped mods' fixed clones.
// layoutPath: the shown layout's file, the only layout ever written. -> [{mod, ok, why}]
export async function fixAll(io, todo, layoutPath, layoutShipped) {
  const out = [], swap = {};
  for (const it of todo) {
    try { out.push({ mod: it.mod, ok: true, why: await fixOne(io, it, swap, layoutShipped) }); }
    catch (e) { out.push({ mod: it.mod, ok: false, why: String(e?.message ?? e) }); }
  }
  if (!Object.keys(swap).length) return out;
  try {
    const text = await io.read(layoutPath), tree = JSON.parse(text);
    (function walk(n) {
      if (Array.isArray(n)) n.forEach(walk);
      else if (n && typeof n === "object") for (const k of Object.keys(n)) k === "mod" && swap[n[k]] ? (n[k] = swap[n[k]]) : walk(n[k]);
    })(tree);
    await backup(io, layoutPath, text);
    await io.write(layoutPath, JSON.stringify(tree, null, 2) + "\n", text);
  } catch (e) {
    for (const r of out) if (swap[r.mod]) Object.assign(r, { ok: false, why: `fixed copy made, but the layout wasn't switched to it: ${e?.message ?? e}` });
  }
  return out;
}
