import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, terminals, panes, theme, run, window, keys } from "herdr";

// panechat: agents parked behind a chat pane carry core label panechat.chat=<chat pane id> (set by
// panechat-header); they have no pane, so agents()/panes()/tab status miss them. {k: terminal, p: chat pane}.
function parked() {
  const ps = new Map(panes().map((p) => [p.pane, p]));
  return terminals().flatMap((k) => {
    const id = k.state === "live" && k.labels?.["panechat.chat"];
    const p = id && ps.get(k.address.slice(0, k.address.lastIndexOf("/") + 1) + id);
    return p ? [{ k, p }] : [];
  });
}
// ponytail: "done" counts until herdr.seen reaches its turn (what Herdr's own seen tracking writes).
const word = (k) => k.status === "error" ? "blocked" : k.status === "done" && k.labels?.["herdr.seen"] === String(k.turn) ? "idle" : k.status;


export default class WorkspaceStatus extends View {
  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    return key ? `${key}  commands` : "commands";
  }

  render() {
    const t = theme();
    const space = spaces().find(s => s.active);
    const list = [...agents(), ...parked().map(({ k }) => ({ status: word(k) }))];
    const needs = list.filter(a => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), el => el.child(label("branch", space.branch)))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`))))
      .child(div().flex_1())
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}
