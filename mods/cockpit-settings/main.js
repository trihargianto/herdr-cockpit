// Settings: which panels exist, and how often the polling ones look. Opens from the gear in the tab bar
// or Ctrl+Space ,. Everything is saved at once in shared "cockpit.prefs" = { off: [panel ids], every: { key: seconds } }
// and read live by the tab bar, leader, picker, feed and panes. A panel that is off leaves the tab bar,
// the Panels menu, the leader and the picker, and stops polling. Nothing animates: a toggle is instant.
// Keys: j k move, Space or Enter toggles, h l change a choice, Esc closes.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { run, theme, shared, setShared, closeOverlay, props } from "herdr";

const PANELS = [
  ["home", "Home", "What needs you now: errors, stuck agents, MRs"],
  ["inbox", "Inbox", "Agents waiting on you, with quick reply"],
  ["mrs", "Merge requests", "Your MRs and the ones to review"],
  ["tasks", "Tasks", "Your to-do list and standup report"],
  ["projects", "Projects", "Jump to or start a project"],
  ["talk", "Agent talk", "Which agents message which"],
  ["automations", "Automations", "Scheduled cron jobs"],
  ["review", "Review", "Review changes in Hunk"],
  ["annotate", "Annotations", "Notes on terminal text for agents"],
  ["usage", "Monitoring", "Limits, CPU and memory"],
  ["ports", "Ports", "Servers listening on this Mac"],
];
// key, label, hint, choices [[label, seconds]], default seconds. 0 means off.
const CHOICES = [
  ["mrs", "Merge request check", "How often GitLab is asked", [["2m", 120], ["5m", 300], ["10m", 600], ["30m", 1800]], 300],
  ["ports", "Ports check", "While the Ports panel is open", [["5s", 5], ["10s", 10], ["30s", 30], ["1m", 60]], 10],
  ["usage", "Process monitor", "While the Monitoring panel is open", [["3s", 3], ["10s", 10], ["30s", 30]], 3],
  ["memory", "Memory in the status bar", "CPU and RAM of the whole Mac", [["Off", 0], ["15s", 15], ["30s", 30], ["1m", 60]], 15],
];
const ROWS = [
  { head: "Panels" }, ...PANELS.map(([id, label, hint]) => ({ kind: "panel", id, label, hint })),
  { head: "Refresh" }, ...CHOICES.map(([key, label, hint, options, def]) => ({ kind: "choice", key, label, hint, options, def })),
];
const ACTIVE = ROWS.map((r, i) => (r.kind ? i : -1)).filter((i) => i >= 0);

export default class Settings extends View {
  init(_props, cx) {
    this.at = 0; // index into ACTIVE
    this.catcher = InputState.new({});
    this.catcher.on("change", (_e, cx) => {
      const typed = this.catcher.value();
      if (!typed) return;
      this.catcher.set_value("");
      for (const ch of typed) {
        if (ch === "j") this.move(1);
        else if (ch === "k") this.move(-1);
        else if (ch === "h") this.step(-1);
        else if (ch === "l") this.step(1);
        else if (ch === " ") this.activate();
      }
      cx.notify();
    });
    this.catcher.focus();
  }

  prefs() {
    const p = shared("cockpit.prefs") ?? {};
    return { off: Array.isArray(p.off) ? p.off : [], every: p.every && typeof p.every === "object" ? p.every : {} };
  }

  save(next) {
    setShared("cockpit.prefs", next);
    // The tab bar moves off a panel that was just turned off.
    run("cockpit-tabs.prefs-changed");
  }

  move(d) { this.at = (this.at + d + ACTIVE.length) % ACTIVE.length; }
  row() { return ROWS[ACTIVE[this.at]]; }

  activate() {
    const r = this.row();
    if (r.kind === "panel") this.toggle(r.id);
    else this.step(1);
  }

  toggle(id) {
    const p = this.prefs();
    const off = p.off.includes(id) ? p.off.filter((x) => x !== id) : [...p.off, id];
    // The last panel can't go: the side area would have nothing to show.
    if (off.length >= PANELS.length) return;
    this.save({ ...p, off });
  }

  choose(r, value) {
    const p = this.prefs();
    this.save({ ...p, every: { ...p.every, [r.key]: value } });
  }

  step(d) {
    const r = this.row();
    if (r.kind !== "choice") return;
    const cur = this.prefs().every[r.key] ?? r.def;
    const i = Math.max(0, r.options.findIndex((o) => o[1] === cur));
    this.choose(r, r.options[(i + d + r.options.length) % r.options.length][1]);
  }

  close() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
    else run("overlay.close");
  }

  switch(t, on) {
    return div().w(30).h(18).flex_none().rounded(9).flex().items_center().px(2)
      .bg(on ? t.accent : t.raised).when(on, (el) => el.justify_end())
      .child(div().size(14).rounded(7).bg(on ? t.background : t.muted));
  }

  render() {
    const t = theme();
    const p = this.prefs();
    const here = ACTIVE[this.at];
    const rows = ROWS.map((r, i) => {
      if (r.head) return div().px(8).pt(i ? 14 : 4).pb(4).text_size(10.5).font_semibold().text_color(t.dim).child(r.head.toUpperCase());
      const sel = i === here;
      const base = h_flex().id(`set-${r.id ?? r.key}`).h(36).px(8).gap(10).items_center().rounded(6).flex_none()
        .when(sel, (el) => el.bg(t.selected)).hover((s) => s.bg(sel ? t.selected : t.hover));
      const text = v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(12.5).child(r.label))
        .child(div().truncate().text_size(10.5).text_color(t.dim).child(r.hint));
      if (r.kind === "panel") {
        const on = !p.off.includes(r.id);
        return base.cursor_pointer().on_click(() => { this.at = ACTIVE.indexOf(i); this.toggle(r.id); this.catcher.focus(); })
          .accessibility_label(`${r.label}, ${on ? "on" : "off"}`)
          .child(text.when(!on, (el) => el.opacity(0.55))).child(this.switch(t, on));
      }
      const cur = p.every[r.key] ?? r.def;
      return base.child(text).child(h_flex().gap(2).flex_none().children(r.options.map(([label, value]) => {
        const on = value === cur;
        return div().id(`set-${r.key}-${value}`).h(22).min_w(34).px(7).flex().items_center().justify_center().rounded(5).text_size(11.5)
          .cursor_pointer().when(on, (el) => el.bg(t.accent + "33").text_color(t.foreground).font_medium())
          .when(!on, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover)))
          .on_click(() => { this.at = ACTIVE.indexOf(i); this.choose(r, value); this.catcher.focus(); }).child(label);
      })));
    });
    return v_flex().id("settings").size_full().p(14).gap(10).bg(t.popover).text_size(12.5).text_color(t.foreground)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        if (k === "down") this.move(1);
        else if (k === "up") this.move(-1);
        else if (k === "left") this.step(-1);
        else if (k === "right") this.step(1);
        else if (k === "enter") this.activate();
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child("Settings"))
        .child(div().text_size(11).text_color(t.dim).child("Saved as you go")))
      .child(v_flex().id("settings-list").flex_1().min_h(0).overflow_y_scroll().children(rows))
      .child(div().w(1).h(1).overflow_hidden().child(Input.new(this.catcher).w(1).h(1)))
      .child(h_flex().pt(8).gap(12).border_t(1).border_color(t.border).text_size(10.5).text_color(t.dim)
        .child("j k move").child("Space toggle").child("h l change").child("Esc close"));
  }
}
