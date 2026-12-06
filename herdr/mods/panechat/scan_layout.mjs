// node scan_layout.mjs <layout name>: what "Fix sidebar for Chat view" would list for that layout. Reads only.
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scan, modsIn } from "./fix.js";

const app = process.env.HERDR_APP_HOME ?? join(homedir(), ".config/herdr-app"), name = process.argv[2];
const read = async (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
const tree = JSON.parse(readFileSync(join(app, "layouts", `${name}.json`), "utf8"));
const io = { home: app, fixes: dirname(fileURLToPath(import.meta.url)), read, write: () => { throw new Error("read only"); } };
console.log(`${name} uses: ${[...modsIn(tree)].join(", ")}`);
const todo = await scan(io, tree);
console.log(todo.length ? todo.map((t) => `to fix: ${t.mod} — ${t.what}`).join("\n") : "nothing to fix");
