// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "cockpit-pane": { "header": { "content": { "mod": "cockpit-pane" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, layout, settings, openOverlay } from "herdr";
import { isNewPane } from "./enter.js";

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
  init() {
    this.hovered = false; this.copied = null;
    // A pane that was just added fades its header in. Tab switches and restarts don't.
    this.fresh = isNewPane(panes().map((p) => p.pane), props()?.pane);
    this.shown = !this.fresh;
  }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  button(t, id, icon, command, args, tip) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .cursor_pointer()
      .tooltip(tip)
      .accessibility_label(tip)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .active((s) => s.bg(t.selected))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/cockpit-pane/${icon}.svg`).size(14));
  }

  // The terminal's herdr address, to name it in a prompt. Click copies.
  address(t, address) {
    const copied = this.copied === address;
    return h_flex().id(`ph-addr-${address}`).flex_none().h(16).px(4).gap(3).items_center().rounded(4)
      .bg(copied ? t.done + "26" : t.raised).text_color(copied ? t.done : t.dim)
      .font_family(settings().font_family ?? "JetBrains Mono").text_size(10.5)
      .cursor_pointer().tooltip(copied ? "Copied" : `Copy ${address}`).accessibility_label(`Copy address ${address}`)
      .hover((s) => s.text_color(t.foreground))
      .active((s) => s.bg(t.selected))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        cx.write_to_clipboard(address);
        this.copied = address;
        cx.notify();
        cx.timer.after(1200, (cx) => {
          if (this.copied === address) this.copied = null;
          cx.notify();
        });
      })
      .child(address);
  }

  render(cx) {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    if (!this.shown && !this.queued) {
      this.queued = true;
      cx.timer.after(16, (c) => { this.shown = true; c.notify(); });
    }
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = p.pane;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    return h_flex()
      .id(`pane-head-${pane}`)
      .opacity(this.shown ? 1 : 0)
      .when(this.fresh, el => el.transition("opacity", { duration: 180, easing: "ease-out" }))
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
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "cockpit-menu", kind: "popup", at: "pointer", width: 220, height: 260,
          props: { tab: "pane", target: { pane, terminal: p.terminal } } });
      })
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().id(`ph-name-${pane}`).flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).tooltip(name).child(name))
      .when(Boolean(p.terminal), (el) => el.child(this.address(t, p.terminal)))
      .child(div().id(`ph-cwd-${pane}`).flex_1().min_w(0).truncate().text_color(t.dim).tooltip(p.cwd ?? "").child(folder(p.cwd)))
      .when(Boolean(p.branch), (el) => el.child(div().id(`ph-branch-${pane}`).flex_none().max_w(150).truncate().text_size(11).text_color(t.dim).tooltip(p.branch).child(p.branch)))
      .when(st === "working", el => el.child(div().size(12).flex_none().flex().items_center().justify_center().child(div().size(7).rounded(4).bg(t.working))))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(p.zoomed, el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.accent + "26").text_size(10.5).font_medium().text_color(t.accent).child("Zoomed")))
      .when(st === "done", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.done + "26").text_size(10.5).font_semibold().text_color(t.done).child("Done")))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }, "Split right"))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }, "Split down"))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }, p.zoomed ? "Unzoom" : "Zoom this pane"))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane }, "Close pane")));
  }
}
