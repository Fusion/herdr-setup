// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "panechat-header" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.
// panechat: a copy of the shipped `pane` header plus a Native | Chat pill on Claude Code, Codex and Hermes panes.
// Chat puts the panechat mod in the terminal's slot and parks the terminal (it keeps running);
// Native brings the terminal back to the same slot. Commands as probed in
// ~/Tmp/the-muse/data/panechat/probe.md §1. Shared state (persisted):
//   panechat.map  {modPane: terminalAddress}   which terminal a chat pane stands for
//   panechat.view {terminalAddress: "chat" | "native"}   the person's last choice

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, layout, exec, hc, shared, setShared, terminals, notify, nextCommand, checking } from "herdr";

// herdr-app do, for commands whose reply we need (run() returns nothing).
async function doCmd(command, args) {
  const r = await exec("herdr-app", ["do", command, JSON.stringify(args)]);
  let out = {};
  try { out = JSON.parse(r.stdout || "{}"); } catch {}
  if (r.code !== 0 || out.error) throw new Error(out.error || r.stderr.trim() || `${command} failed`);
  return out;
}
const pause = () => exec("sleep", ["0.15"]);
const obj = (k) => ({ ...(shared(k) ?? {}) });
function remember(key, k, v) { const m = obj(key); if (v === undefined) delete m[k]; else m[k] = v; setShared(key, m); }
// A parked terminal carries core label panechat.chat=<its chat pane> (as Shepherdr's herdr.chat), so
// every mod (and every machine, after a restart) can still list it. Labels use machine-local ids.
const local = (pane) => pane.slice(pane.lastIndexOf("/") + 1);
const label = (address, pane) => hc(["label", address, `panechat.chat=${pane ? local(pane) : ""}`]);
// Chat panes made before the label existed: label their terminals once (any copy may run it).
function labelOld() {
  const live = new Set(panes().filter((p) => p.mod === "panechat").map((p) => p.pane));
  const has = new Map(terminals().map((k) => [k.address, k.labels?.["panechat.chat"]]));
  for (const [pane, address] of Object.entries(obj("panechat.map")))
    if (live.has(pane) && has.has(address) && has.get(address) !== local(pane)) label(address, pane);
}

// Native -> Chat: split a chat pane off the terminal's pane, then park the terminal.
async function toChat(pane, address) {
  const { pane: mod } = await doCmd("pane.split", { direction: "down", pane, mod: "panechat", props: { for: address } });
  remember("panechat.map", mod, address);
  remember("panechat.view", address, "chat");
  await label(address, mod);
  await doCmd("terminal.park", { terminal: address });
}

// Chat -> Native: keep the terminal beside the chat pane, swap it into the chat's slot, close the chat.
async function toNative(mod, address) {
  await doCmd("pane.focus", { pane: mod });
  await doCmd("terminal.keep", { terminal: address, place: "right" });
  let back = null;
  for (let i = 0; i < 40 && !back; i++) { await pause(); back = panes().find((p) => p.terminal === address); } // keep is async
  if (!back) throw new Error(`${address} did not come back within 6 s`);
  await doCmd("pane.swap", { pane: back.pane, target: mod });
  // Before the close: it ends this header (it heads the chat pane), and the rest of this function with it.
  remember("panechat.map", mod, undefined);
  remember("panechat.view", address, "native");
  await label(address, null);
  await doCmd("pane.close", { pane: mod });
}

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

export default class Pane extends View {
  init(_props, cx) {
    this.hovered = false;
    this.busy = false;
    if (checking()) return;
    labelOld();
    // "panechat-header.toggle" (keys.json or herdr-app do) flips the focused pane; every copy hears it.
    cx.spawn(async (cx) => {
      for (;;) {
        if ((await nextCommand()) !== "toggle") continue;
        const p = this.me();
        const address = p?.terminal ?? obj("panechat.map")[p?.pane] ?? null;
        if (!p?.focused || !address || this.busy) continue;
        await this.flip(p.mod === "panechat" ? () => toNative(p.pane, address) : () => toChat(p.pane, address));
        cx.notify();
      }
    });
  }

  async flip(go) {
    this.busy = true;
    try { await go(); } catch (e) { notify({ title: "panechat", body: String(e.message ?? e), level: "error" }); }
    this.busy = false;
  }

  // The Native | Chat pill (agent panes only, see render).
  toggle(t, p, address, chat) {
    const seg = (label, on, go) => div().id(`pc-${label}-${p.pane}`).px(7).h(18).flex().items_center().rounded(4)
      .text_size(11).font_medium()
      .when(on, (el) => el.bg(t.selected).text_color(t.foreground))
      .when(!on, (el) => el.text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (on || this.busy) return;
        cx.spawn(async (cx) => { await this.flip(go); cx.notify(); });
      })
      .child(label);
    return h_flex().flex_none().p(1).gap(1).rounded(5).border(1).border_color(t.border)
      .child(seg("Native", !chat, () => toNative(p.pane, address)))
      .child(seg("Chat", chat, () => toChat(p.pane, address)));
  }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/panechat-header/${icon}.svg`).size(14));
  }

  render(cx) {
    const t = theme();
    let p = this.me();
    if (!p) return div();
    // A chat pane stands in for a parked terminal: show that terminal's facts.
    const address = p.terminal ?? obj("panechat.map")[p.pane] ?? null;
    const chat = p.mod === "panechat" && Boolean(address);
    if (chat) {
      const term = terminals().find((x) => x.address === address);
      p = { ...p, name: p.name ?? term?.name ?? null, program: term?.program ?? p.program, cwd: term?.cwd ?? null, status: term?.status ?? null, title: address };
    }
    // Chat reads Claude Code, Codex and Hermes (here or on a remote machine); other panes get no pill.
    const agent = chat || ["claude-code", "codex", "hermes"].includes(p.app) || ["claude", "codex", "hermes"].includes(p.program?.key);
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = p.pane;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().truncate().text_color(t.dim).child(folder(p.cwd)))
      // Hover buttons sit before the status chips, so spinner, Stop and the pill stay put on hover.
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      // Card 4e: Stop on a chat pane while working. panechat.stop-<addr> runs that chat's stop() (target check + cancel key).
      .when(chat && st === "working", el => el.child(div().id(`pc-stop-${pane}`).flex_none().px(6).h(18).flex().items_center().rounded(5)
        .border(1).border_color(t.blocked).text_size(10.5).font_semibold().text_color(t.blocked).cursor_pointer()
        .hover((s) => s.bg(t.blocked + "26")).tooltip(`Stop the agent's turn in ${address}`)
        .on_click((_e, cx) => { cx.stop_propagation(); run(`panechat.stop-${address}`); }).child("Stop")))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      // The pill is the last child, right after the status chips.
      .when(agent && Boolean(address), (el) => el.child(this.toggle(t, p, address, chat)));
  }
}
