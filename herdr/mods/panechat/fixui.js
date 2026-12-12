// The live side of fix.js: Herdr's calls as its `io`, the dialog ("Fix sidebar for Chat view", from the palette
// or the banner) and the banner a chat view shows while the shown layout has a mod that loses parked agents.
// Scripts: `panechat.fix-ok` / `panechat.fix-cancel` press the dialog's buttons.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, run, appHome, readTextFile, writeTextFile, layout, shared, setShared, props, closeOverlay, openOverlay, nextCommand, checking, window } from "herdr";
import { scan, fixAll } from "./fix.js";

const SEEN = "panechat.fix.seen"; // the banner hides for this layout + todo: "Not now", or what a fix had to skip

export const io = () => ({
  home: appHome(), fixes: `${appHome()}/mods/panechat`, read: (p) => readTextFile(p), write: (p, t, e) => writeTextFile(p, t, e),
  // `part` is patch text (exec has no stdin, so sh pipes it in; both go as arguments, never as shell code).
  patch: (file, part) => exec("sh", ["-c", 'printf "%s" "$1" | patch -s -F0 -N -r /dev/null -o - "$2"', "sh", part, file]), // prints, writes nothing
  run: (c, a) => run(c, a), sleep: (ms) => exec("sleep", [String(ms / 1000)]),
});
const sig = (todo) => `${shared("layout")}:${todo.map((t) => t.mod).join(",")}`;
const openDialog = () => openOverlay({ mod: "panechat", kind: "dialog", width: 520, height: 380 });

// Chat view: a quiet scan on start and then every RESCAN ms, so the banner follows the shown layout and
// the mods' files (a layout switch keeps pane mods alive; a fix lands in other files). Reads only; nothing
// runs during `herdr-app check`. Called from init() only: a timer started later is what check's
// "stranded" warning is about.
// ponytail: Herdr has no layout-change event, so this polls; a few file reads per tick. Use an event if one ships.
const RESCAN = 5000;
export function bannerInit(view, cx) {
  if (checking()) return;
  const rescan = (cx) => cx.spawn(async (cx) => { try { view.fixTodo = await scan(io(), layout()); } catch { view.fixTodo = []; } cx.notify(); });
  rescan(cx);
  cx.timer.every(RESCAN, (cx) => { if (window()?.visible !== false) rescan(cx); });
}
export function banner(view, t, button) {
  const todo = view.fixTodo;
  if (!todo?.length || shared(SEEN) === sig(todo)) return null;
  return h_flex().id("pc-fix-banner").mx(14).mt(6).px(12).py(8).gap(8).items_center().rounded(8).bg(t.raised).border(1).border_color(t.border)
    .child(div().flex_1().text_size(12).text_color(t.foreground)
      .child(`${todo.map((x) => x.mod).join(", ")} ${todo.length === 1 ? "doesn't" : "don't"} list agents in Chat view yet.`))
    .child(button(t, "pc-fix-open", "Fix…", t.accent ?? t.working, false, "Shows what would change; nothing changes until you click Fix", openDialog))
    .child(button(t, "pc-fix-later", "Not now", t.dim, false, "Hide this until the list changes", () => setShared(SEEN, sig(todo))));
}

// The dialog: opened with no `for` prop (mod.open from the palette, or the banner).
export class FixDialog {
  init(cx) {
    this.state = "scan"; // scan -> ask -> busy -> done
    if (checking()) return;
    cx.spawn(async (cx) => { this.todo = await scan(io(), layout()); this.state = this.todo.length ? "ask" : "done"; cx.notify(); });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "fix-ok" && this.state === "ask") await this.fix(cx);
        else if (c === "fix-cancel" || (c === "fix-ok" && this.state === "done")) this.close();
        cx.notify();
      }
    });
  }
  close() { closeOverlay(props()?.overlay); }
  async fix(cx) {
    this.state = "busy"; cx.notify();
    const name = shared("layout"), installed = JSON.parse((await readTextFile(`${appHome()}/installed.json`)) ?? "{}");
    this.results = await fixAll(io(), this.todo, `${appHome()}/layouts/${name}.json`, Boolean(installed[`layout:${name}`]));
    setShared(SEEN, sig(this.todo.filter((x) => !this.results.find((r) => r.mod === x.mod)?.ok))); // a fix undone later shows again
    this.state = "done";
  }
  render(t, button) {
    const line = (id, head, text, tone) => h_flex().id(id).gap(8).items_start().text_size(12)
      .child(div().flex_none().w(150).truncate().font_semibold().text_color(tone).child(head)).child(div().flex_1().text_color(t.muted).child(text));
    const body = this.state === "scan" ? [div().text_color(t.dim).child("Looking at this layout's mods…")]
      : this.state === "busy" ? [div().text_color(t.dim).child("Fixing…")]
      : this.results ? this.results.map((r, i) => line(`pc-fix-r${i}`, `${r.ok ? "✓" : "✗"} ${r.mod}`, r.why, r.ok ? t.done : t.blocked))
      : this.state === "done" ? [div().text_color(t.foreground).child("Nothing to fix: every mod in this layout already lists agents in Chat view.")]
      : this.todo.map((x, i) => line(`pc-fix-${i}`, x.mod,
          `${x.what}. ${x.shipped ? `Makes ${x.mod}-panechat, a fixed copy, and uses it in this layout; Herdr's ${x.mod} is not changed.` : `Patches ${x.file}; the old one is kept as ${x.file}.bak-panechat.`}`, t.foreground));
    return v_flex().id("pc-fix").size_full().p(18).gap(12).bg(t.background).text_size(13)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Fix sidebar for Chat view"))
      .child(div().text_size(12).text_color(t.dim).child("In Chat view an agent's terminal is put away, so these mods stop listing it. Only this layout changes."))
      .child(v_flex().id("pc-fix-list").flex_1().min_h(0).gap(8).overflow_y_scrollbar().children(body))
      .child(h_flex().gap(8).justify_end()
        .when(this.state === "ask", (el) => el.child(button(t, "pc-fix-cancel", "Cancel", t.dim, false, "Change nothing", () => this.close()))
          .child(button(t, "pc-fix-ok", "Fix", t.accent ?? t.working, false, "Make the changes listed above", () => this.fix({ notify() {} }))))
        .when(this.state === "done", (el) => el.child(button(t, "pc-fix-close", "Close", t.dim, false, "", () => this.close()))));
  }
}
