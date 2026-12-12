// node fix_check.mjs: applies every fix-<mod>.patch to a pristine copy of its upstream, through fix.js's own
// scan + fixAll, in a scratch home (never the app's). Third-party mods come from their pinned commit (the
// patch's `# upstream:` line); Herdr's shipped mods from this install (they match the running version).
// Asserts: each mod is found unfixed, fixes, carries the marker, passes `herdr-app check`, and a second scan
// finds nothing; shipped mods are fixed as <name>-panechat clones with the originals untouched, and the
// layout points at the clones. Exit 1 on any failure.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync, renameSync, mkdirSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { KNOWN, SHIPPED, MARK, scan, fixAll, knownOf } from "./fix.js";

const here = dirname(fileURLToPath(import.meta.url));
const app = process.env.HERDR_APP_HOME ?? join(homedir(), ".config/herdr-app");
const home = mkdtempSync(join(tmpdir(), "panechat-fixcheck-")), cache = join(home, ".git-cache");
const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
const io = {
  home, fixes: here, read: async (p) => read(p), sleep: async () => {},
  write: async (p, text, expected) => {
    if (read(p) !== expected) throw new Error(`stale write ${p}`);
    writeFileSync(p + ".tmp", text); renameSync(p + ".tmp", p);
  },
  patch: async (file, part) => {
    const r = spawnSync("patch", ["-s", "-F0", "-N", "-r", "/dev/null", "-o", "-", file], { input: part, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout };
  },
  run: (cmd, a) => { if (cmd !== "mod.clone") throw new Error(cmd); cpSync(join(home, "mods", a.name), join(home, "mods", a.as), { recursive: true }); },
};

for (const key of KNOWN) {
  const dst = join(home, "mods", key);
  if (SHIPPED.includes(key)) { cpSync(join(app, "mods", key), dst, { recursive: true }); continue; }
  const [url, ref, dir] = /^# upstream: (\S+) (\S+) (\S+)$/m.exec(readFileSync(join(here, `fix-${key}.patch`), "utf8")).slice(1);
  const src = join(cache, url.replace(/\W+/g, "_") + ref);
  if (!existsSync(src)) {
    execFileSync("git", ["init", "-q", src]);
    execFileSync("git", ["-C", src, "fetch", "-q", "--depth", "1", url, ref]);
    execFileSync("git", ["-C", src, "checkout", "-q", "--detach", "FETCH_HEAD"]);
  }
  cpSync(join(src, dir), dst, { recursive: true });
}
const before = Object.fromEntries(SHIPPED.map((k) => [k, read(join(home, "mods", k, "main.js"))]));
mkdirSync(join(home, "layouts"));
const layoutPath = join(home, "layouts", "fixtest.json");
const tree = { id: "root", type: "row", children: KNOWN.map((k) => ({ id: `b-${k}`, type: "block", content: { mod: k } })) };
writeFileSync(layoutPath, JSON.stringify(tree));

let bad = 0;
const ok = (c, msg) => { console.log(`${c ? "ok  " : "FAIL"} ${msg}`); if (!c) bad++; };
const todo = await scan(io, tree);
ok(todo.length === KNOWN.length, `scan finds all ${KNOWN.length} unfixed: ${todo.map((t) => t.mod).join(", ")}`);
ok(todo.every((t) => t.what), "each fix has a one-line summary");
const res = await fixAll(io, todo, layoutPath, false);
for (const r of res) ok(r.ok, `${r.mod}: ${r.why}`);
const after = JSON.parse(read(layoutPath));
for (const key of KNOWN) {
  const mod = SHIPPED.includes(key) ? `${key}-panechat` : key, dir = join(home, "mods", mod);
  const file = todo.find((t) => t.key === key)?.file ?? "main.js";
  ok(read(join(dir, file))?.includes(MARK), `${mod}/${file} carries ${MARK}`);
  const c = spawnSync("herdr-app", ["check", dir], { encoding: "utf8" });
  ok(c.status === 0, `herdr-app check ${mod}${c.status ? ": " + (c.stderr || c.stdout).trim().slice(0, 300) : ""}`);
  if (SHIPPED.includes(key)) {
    ok(read(join(home, "mods", key, "main.js")) === before[key], `Herdr's ${key} untouched`);
    ok(after.children.some((b) => b.content.mod === mod), `layout block now uses ${mod}`);
  } else ok(existsSync(join(dir, file + ".bak-panechat")), `${key}/${file}.bak-panechat kept`);
}
ok((await scan(io, after)).length === 0, "a second scan finds nothing to fix");
// A renamed copy keeps its own fix even when its mod.json says cloned_from a shipped mod (spaces-sidebar does).
ok(knownOf("spaces-sidebar-x", '{"cloned_from":{"name":"spaces"}}') === "spaces-sidebar", "a spaces-sidebar copy gets the spaces-sidebar fix, not spaces");
ok(knownOf("mytabs", '{"cloned_from":{"name":"tabs"}}') === "tabs", "a renamed clone is still known by cloned_from");
// better-sidebar's fix lives in a subfolder file, not main.js.
ok(todo.find((t) => t.key === "better-sidebar")?.file === "views/agents.js", "better-sidebar is fixed in views/agents.js");
// agents-pro's fix spans two files (the list and the count/empty state): both get it, both are backed up.
const ap = join(home, "mods", "agents-pro");
ok(["agents.js", "main.js"].every((f) => read(join(ap, f))?.includes("withChats") && existsSync(join(ap, f + ".bak-panechat"))),
  "agents-pro: agents.js and main.js both patched and backed up");
// A two-file fix that doesn't fit one file writes neither.
const apText = { a: read(join(ap, "agents.js.bak-panechat")), m: "// a newer agents-pro main\n" };
writeFileSync(join(ap, "agents.js"), apText.a); writeFileSync(join(ap, "main.js"), apText.m);
const apSkip = await fixAll(io, [{ mod: "agents-pro", key: "agents-pro", file: "agents.js", patch: join(here, "fix-agents-pro.patch"), shipped: false }], layoutPath, false);
ok(!apSkip[0].ok && read(join(ap, "agents.js")) === apText.a && read(join(ap, "main.js")) === apText.m, `a half-fitting agents-pro is left as is: ${apSkip[0].why}`);
// A version the fix doesn't fit is skipped, not forced.
const odd = join(home, "mods", "filetree", "main.js");
writeFileSync(odd, "// a newer filetree\n");
const skip = await fixAll(io, [{ mod: "filetree", key: "filetree", file: "main.js", patch: join(here, "fix-filetree.patch"), shipped: false }], layoutPath, false);
ok(!skip[0].ok && read(odd) === "// a newer filetree\n", `a newer version is skipped and left as is: ${skip[0].why}`);
ok(!readdirSync(join(home, "mods", "filetree")).some((f) => f.endsWith(".rej") || f.endsWith(".orig")), "no .rej/.orig left behind");
console.log(bad ? `${bad} failed (scratch: ${home})` : `all passed (scratch: ${home})`);
process.exit(bad ? 1 : 0);
