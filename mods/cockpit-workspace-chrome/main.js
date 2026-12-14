import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, props, window, updates, layout, spaces, shared } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
// While the sidebar grows or shrinks to show or hide, its content keeps the mode it had (cockpit-tabs sets the freeze).
const narrow = () => {
  const frozen = shared("cockpit.freeze.sidebar");
  return frozen ? frozen.mode === "rail" : (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
};

export default class WorkspaceChrome extends View {
  button(id, label, action, tip) {
    const t = theme();
    return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted).cursor_pointer()
      .tooltip(tip).accessibility_label(tip)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).active(s => s.bg(t.selected))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(label);
  }
  // While the column grows or shrinks the content keeps one width and is clipped by it, so it is
  // never squeezed (cockpit-tabs sets cockpit.freeze.sidebar).
  render(cx) {
    const frozen = shared("cockpit.freeze.sidebar");
    const el = this.renderBody(cx);
    return div().id("clip-cockpit-workspace-chrome").size_full().relative().overflow_hidden()
      .child(frozen ? el.absolute().top(0).left(0).h_full().w(frozen.width) : el);
  }

  renderBody() {
    const t = theme();
    const collapsed = narrow();
    if (props()?.footer) {
      const row = (id, icon, label, dim, action) => h_flex().id(id).h(28).px(8).gap(9).items_center().rounded(8)
        .when(collapsed, el => el.relative().w(32).px(0).justify_center().tooltip(label))
        .accessibility_label(label)
        .text_color(dim ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).active(s => s.bg(t.selected)).cursor_pointer()
        .on_click(action).child(svg(`mods/cockpit-workspace-chrome/${icon}.svg`).size(14))
        .when(!collapsed, el => el.child(label));
      const ready = div().size(6).rounded_full().bg(t.accent);
      return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).pt(4).pb(8).text_size(13)
        .when(collapsed, el => el.px(0).items_center())
        .child(row("settings", "settings", updates().app.ready ? "Settings · update ready" : "Settings", false, () => run("app.settings"))
          .when(Boolean(updates().app.ready), el => el.child(collapsed ? ready.absolute().top(5).right(6) : ready)))
        .child(row("machine", "plus", "Add machine", true, () => run("mod.open", { name: "machine-add" })));
    }
    // On macOS the fold button sits right after the traffic lights in both states, so it never moves
    // between the full sidebar and the rail (the rail is wide enough to hold both).
    const mac = window()?.platform === "macos" && !window()?.fullscreen;
    const toggle = () => this.button("sidebar-toggle", svg("mods/cockpit-workspace-chrome/sidebar.svg").size(15), () => run("cockpit-tabs.sidebar"), collapsed ? "Unfold the sidebar (Cmd+B)" : "Fold to a rail (Cmd+B)");
    return h_flex().size_full().bg(t.chrome).pl(mac ? 76 : collapsed ? 6 : 14).pr(mac && collapsed ? 0 : 10).gap(4).items_center().text_size(13.5)
      .when(mac, el => el.child(toggle()))
      .when(!collapsed, el => el.child(h_flex().flex_1().min_w(0).gap(8).items_center().when(mac, e => e.pl(4)).child(image("frame/welcome/herdr.png").size(20).rounded(5)).child(div().id("brand-space").flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground)
        .tooltip(spaces().find((s) => s.active)?.name ?? "Herdr").child(spaces().find((s) => s.active)?.name ?? "Herdr"))))
      .when(!collapsed, el => el.child(this.button("search", svg("mods/cockpit-workspace-chrome/search.svg").size(15), () => run("mod.open", { name: "cockpit-picker" }), "Quick switcher (Cmd+P)")))
      .when(!mac, el => el.child(toggle()));
  }
}
