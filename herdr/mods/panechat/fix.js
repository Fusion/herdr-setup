// "Fix sidebar for Chat view". In Chat view a pane's terminal is parked (no pane), so Herdr's agents()
// drops it and every mod that lists agents loses it. Parked terminals carry core label panechat.chat, and
// the fixes here (fix-<mod>.patch, one file each, header `# what:` / `# upstream:`) teach known mods to
// read it. Pure: every Herdr or OS call comes in through `io`, so fix_check.mjs runs this same code
// under node. io = { home, fixes, read(path) -> text|null, write(path, text, expected),
// patch(file, patchText) -> {code, stdout} (the patched text on stdout, nothing written; one file's section), run(cmd, args), sleep(ms) }.

export const SHIPPED = ["tabs", "spaces", "workspace-status", "changes"]; // Herdr's: replaced on update, so fixed as a clone
export const KNOWN = [...SHIPPED, "agent-cards", "filetree", "spaces-sidebar", "prs", "better-sidebar", "agents-pro"]; // other people's: patched in place
export const MARK = "panechat.chat"; // a fixed file reads this label; that is how a fix is detected, never by name

// Every mod a layout tree names (blocks, pane headers, floats), once each.
export function modsIn(node, out = new Set()) {
  if (Array.isArray(node)) node.forEach((n) => modsIn(n, out));
  else if (node && typeof node === "object")
    for (const [k, v] of Object.entries(node)) k === "mod" && typeof v === "string" ? out.add(v) : modsIn(v, out);
  return out;
}

// A patch's one-line summary and the files it changes (`file` = the first, which scan checks for the marker).
// `parts` maps each file to its own section of the patch, since `patch -o -` prints one file at a time.
export function parseFix(text) {
  const parts = new Map();
  for (const sec of text.split(/^(?=--- a\/)/m)) {
    const f = /^\+\+\+ b\/(\S+)/m.exec(sec)?.[1];
    if (f && sec.startsWith("--- a/")) parts.set(f, sec);
  }
  const files = [...parts.keys()];
  return { what: /^# what: (.*)$/m.exec(text)?.[1] ?? "", file: files[0] ?? null, files, parts };
}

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
    const patch = `${io.fixes}/fix-${key}.patch`, { what, file, files } = parseFix((await io.read(patch)) ?? "");
    const text = file && (await io.read(`${dir}/${file}`));
    if (text == null || text.includes(MARK)) continue; // not that mod after all, or already fixed
    todo.push({ mod, key, what, file, files, patch, shipped: SHIPPED.includes(mod) });
  }
  return todo;
}

// The file's text with the fix in, or throw. Nothing is written; a hunk that doesn't fit (a newer
// version) fails the whole mod: no fuzz, never forced. `part`: that file's section of the patch, as text.
async function patched(io, path, part) {
  const r = await io.patch(path, part);
  if (r.code !== 0 || !r.stdout.includes(MARK)) throw new Error("the fix doesn't fit this version, so it was left as is");
  return r.stdout;
}

// Writes `text` as a backup, replacing an older backup (a backup is of the file as it was just now).
const backup = async (io, path, text) => io.write(`${path}.bak-panechat`, text, await io.read(`${path}.bak-panechat`));

async function fixOne(io, it, swap, layoutShipped) {
  const { parts } = parseFix((await io.read(it.patch)) ?? "");
  if (!parts.size) throw new Error(`no fix found in ${it.patch}`);
  if (it.shipped) {
    if (layoutShipped) throw new Error("this layout is Herdr's own: Duplicate layout first, then run the fix there");
    const as = `${it.mod}-panechat`, dst = `${io.home}/mods/${as}/${it.file}`;
    let have = await io.read(dst);
    if (have == null) {
      await patched(io, `${io.home}/mods/${it.mod}/${it.file}`, parts.get(it.file)); // fits? check before making a clone
      io.run("mod.clone", { name: it.mod, as });
      for (let i = 0; i < 20 && (have = await io.read(dst)) == null; i++) await io.sleep(150);
      if (have == null) throw new Error(`mod.clone didn't make ${as}`);
    }
    if (!have.includes(MARK)) await io.write(dst, await patched(io, dst, parts.get(it.file)), have);
    swap[it.mod] = as;
    return `uses ${as} now, a fixed copy (Herdr's ${it.mod} is untouched)`;
  }
  // Every file is patched in memory first, so a hunk that doesn't fit leaves all of them as they were.
  const done = [];
  for (const [file, part] of parts) {
    const path = `${io.home}/mods/${it.mod}/${file}`, text = await io.read(path);
    if (text == null) throw new Error(`${file} is missing, so the fix doesn't fit this version`);
    done.push({ path, text, next: await patched(io, path, part) });
  }
  for (const { path, text, next } of done) {
    await backup(io, path, text);
    await io.write(path, next, text); // rejects if the file changed since it was read
  }
  return `patched; the old ${parts.size > 1 ? "files are" : "file is"} ${[...parts.keys()].map((f) => `${f}.bak-panechat`).join(", ")}`;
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
