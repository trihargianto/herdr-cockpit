// Workspace spaces: stable emoji avatars, worktrees under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Agent state lives in the agents list, not here. Click to
// switch, right-click for its menu, drag to reorder.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, spaces, machines, panes, terminals, run, openOverlay, exec, hc, theme, shared, setShared, watchFolder, window, layout, settings, nextCommand } from "herdr";
import { Nav, footer } from "./nav.js";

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

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
// A second line (repo, branch) only where it says something unusual.
const rowHeight = ({ tree, detail }) => (detail ? 44 : tree ? 28 : 30);
// A leading emoji in a name is the avatar; the text keeps the rest.
const EMOJI = /^\p{Extended_Pictographic}(?:\ufe0f|\u200d\p{Extended_Pictographic}|[\u{1f3fb}-\u{1f3ff}])*\s*/u;
const SPACE_EMOJIS = [
  "🦊", "🍋", "🪁", "🐙", "🍄", "🚀", "🌵", "🐢", "🧭", "🐝",
  "🍉", "🦉", "🎈", "🧩", "🐳", "🏔️", "🦋", "🍇", "⚓", "🌻",
  "🦩", "🥝", "🪐", "🎨", "🦀", "🌙", "🐸", "☂️", "🪴", "🍓",
];
const EMOJI_KEY = "cockpit.space-emojis";
const TERM_ROW = 26, TAB_ROW = 24;
// Pointer feedback for a frequent disclosure. Opacity keeps the rows in place.
const DISCLOSURE_FADE = { duration: 120, easing: "ease-out" };
const tabName = (tab) => (tab.named ? tab.name : `Tab ${tab.index}`);
function treeLine(color, midpoint, continues) {
  const stroke = () => div().absolute().top(0).left(0).border_color(color);
  return div().absolute().top(0).left(0).bottom(0).w(7)
    .when(continues, (el) => el.child(stroke().bottom(0).border_l(1.5)))
    .child(stroke().h(midpoint).w(7).border_l(1.5).border_b(1.5).rounded_bl(5));
}

const split = (name) => {
  const m = name.match(EMOJI);
  const rest = m ? name.slice(m[0].length).trim() : name;
  return { emoji: m ? m[0].trim() : null, text: rest || name };
};

function spaceEmojis(spaces, saved, settled) {
  const ids = new Set(spaces.map((space) => space.id));
  const icons = Object.fromEntries(Object.entries(saved).filter(([id]) => !settled || ids.has(id)));
  const used = new Set(Object.values(icons));
  for (const space of spaces) {
    const custom = split(space.name).emoji;
    if (custom) used.add(custom);
  }
  for (const space of spaces) {
    if (Object.hasOwn(icons, space.id) || split(space.name).emoji) continue;
    const available = SPACE_EMOJIS.filter((emoji) => !used.has(emoji));
    const pool = available.length ? available : SPACE_EMOJIS;
    const emoji = pool[Math.floor(Math.random() * pool.length)];
    icons[space.id] = emoji;
    used.add(emoji);
  }
  return icons;
}
const RAIL_CELL = 40;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

export default class Spaces extends View {
  init(_props, cx) {
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Set(); // local repos' git folders
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.measure = 0;
    this.fit = null;
    this.pressed = null;
    this.over = null;
    this.states = new Map();
    this.machines = [];
    this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
    for (const state of Object.values(this.reconnecting)) state.busy = false;
    this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]"));
    this.open = new Set(JSON.parse(localStorage.getItem("spaces.open") ?? "[]")); // spaces showing their terminals
    // Keyboard (vim keys, nav.js): j/k over the spaces drawn, in screen order. The terminal is to the right.
    this.nav = new Nav(cx, { leave: "right" });
    this.nav.watch(cx);
    this.drawn = [];
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus") {
          // Start on the space you're in.
          const at = this.drawn.findIndex((w) => w.active);
          if (at >= 0) this.nav.sel = at;
          this.nav.focus();
          cx.notify();
        }
      }
    });
    // Focus handles report no blur: a cheap check redraws once when the keyboard leaves (or arrives),
    // so the highlight and the key footer don't linger.
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(1000, (cx) => this.checkNew(cx));
  }

  checkNew(cx) {
    const now = Date.now();
    // In the background a new branch can wait: every 5 seconds instead of every second.
    if (window()?.active === false && now - (this.lastCheck ?? 0) < 5000) return;
    this.lastCheck = now;
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    // The first read always runs; after that only while the window is in front, and a redraw only on change.
    if (this.machinesRead && window()?.active === false) return;
    this.machinesRead = true;
    cx.spawn(async cx => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) {
          const list = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary);
          if (JSON.stringify(list) === JSON.stringify(this.machines)) return;
          this.machines = list;
        }
      } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        await Promise.all(keys.map((key) => this.check(key, cx)));
      }
      const used = new Set(Object.values(this.git).filter(Boolean).map((g) => JSON.parse(g.repo)).filter(([on]) => !on).map(([, repo]) => repo));
      for (const repo of this.watching) if (!used.has(repo)) this.watching.delete(repo);
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await Promise.all([
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      ]);
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) this.unsure.add(key);
        this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await Promise.all([
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      ]);
      const name = repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.add(repo);
    cx.spawn(async (cx) => {
      try {
        while (this.watching.has(repo)) {
          await watchFolder(repo);
          const mine = JSON.stringify([null, repo]);
          if (this.watching.has(repo)) this.refreshGit(Object.keys(this.git).filter((k) => this.git[k]?.repo === mine), cx);
        }
      } catch { this.watching.delete(repo); }
    });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // Shows or hides a space's terminals under it.
  toggleOpen(id, cx, pointer = false) {
    this.instantDisclosure = pointer ? null : id;
    if (this.open.has(id)) this.open.delete(id); else this.open.add(id);
    try { localStorage.setItem("spaces.open", JSON.stringify([...this.open])); } catch {}
    cx.notify();
  }

  onKey(e, cx) {
    const w = () => this.drawn[this.nav.sel];
    const used = this.nav.key(e, this.drawn.length, {
      enter: () => w() && run("space.select", { id: w().id }),
      l: () => w() && run("space.select", { id: w().id }),
      o: () => w() && run("space.select", { id: w().id }),
      za: () => w() && this.toggleOpen(w().id, cx),
      r: () => w() && run("space.rename", { id: w().id }),
      n: () => run("space.new"),
      // No `confirmed`: Herdr asks before closing a space.
      dd: () => w() && run("space.close", { id: w().id }),
    }, run);
    if (!used) return;
    cx.stop_propagation();
    cx.notify();
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const rows = this.ordered();
    const projects = new Map();
    for (const { w, g } of rows) {
      if (g && !g.linked && !projects.has(g.repo)) projects.set(g.repo, w);
    }
    const draw = (r) => {
      this.drawn.push(r.w);
      const project = projects.get(r.g?.repo) ?? r.w;
      const emoji = split(r.w.name).emoji ?? split(project.name).emoji ?? this.emojis[project.id];
      if (collapsed) return this.compact({ ...r, emoji }, t);
      return this.row({ ...r, emoji }, t);
    };
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) return loading(null) && !rows.length ? [loadingRow(null)] : rows.map(draw);
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      this.measure += 30 + (mine.length || this.folded.has(m) ? 0 : 28);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const icon = svg(`mods/cockpit-workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .when(!connected, el => el.child(div().size(6).rounded(3).flex_none().bg(t.dim)))
          .child(svg(`mods/cockpit-workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/cockpit-workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/cockpit-workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) return [head];
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      return [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];
    });
  }

  // Only what's unusual: the repo, when the space's name doesn't already say it. The branch is
  // left out on purpose: it is noise in a list of places.
  detail(g, tree, name) {
    const norm = (a) => a.toLowerCase().replace(/^worktree[-/]/, "");
    return tree || norm(g.name) === norm(name) ? "" : g.name;
  }

  // The most urgent agent state of a space: a spinner, a ! or a dot, and how many agents share it.
  attention(t, status, count) {
    if (status === "working") return div().size(12).flex_none().flex().items_center().justify_center().child(div().size(7).rounded(4).bg(t.working));
    if (status === "blocked") return div().size(16).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold()
      .text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (status === "done") return div().size(7).mx(2).flex_none().rounded(4).bg(t.done);
    return null;
  }

  hoverClose(kind, id, inside, cx) {
    const row = `${kind}-${id}`;
    if (inside && this.hoveredClose !== row) this.hoveredClose = row;
    else if (!inside && this.hoveredClose === row) this.hoveredClose = null;
    else return;
    cx.notify();
  }

  stopRowRelease(cx) {
    cx.stop_propagation();
    if (this.pressed === null) return;
    this.pressed = this.over = null;
    cx.notify();
  }

  closeButton(kind, id, name, t) {
    const label = `Close ${kind} ${name}`;
    const hovered = this.hoveredClose === `${kind}-${id}`;
    const close = (cx) => {
      cx.stop_propagation();
      run(`${kind}.close`, { id });
    };
    return div().id(`close-${kind}-${id}`).role("button").tab_stop(true)
      .size(20).flex_none().flex().items_center().justify_center().rounded(4)
      .text_color(hovered ? t.dim : "#00000000").cursor_pointer().tooltip(label).accessibility_label(label)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .focus((s) => s.bg(t.selected).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_up("left", (_e, cx) => this.stopRowRelease(cx))
      .on_click((_e, cx) => close(cx))
      .on_key_down((e, cx) => {
        if (e.key === "enter" || e.key === "space") close(cx);
      })
      .child(svg("mods/cockpit-pane/close.svg").size(11));
  }

  disclosure(r, t, open, animate) {
    const { w } = r;
    const glyph = (direction, visible) => div().id(`disclosure-${w.id}-${direction}`)
      .absolute().inset_0().flex().items_center().justify_center().opacity(visible ? 1 : 0)
      .when(animate, (el) => el.transition("opacity", DISCLOSURE_FADE))
      .child(svg(`mods/cockpit-workspace-chrome/chevron-${direction}.svg`).size(11));
    const label = `${open ? "Hide" : "Show"} tabs and terminals`;
    return div().id(`space-toggle-${w.id}`).relative().size(16).flex_none().rounded(4)
      .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .active((s) => s.bg(t.selected).text_color(t.foreground))
      .tooltip(label).accessibility_label(`${label} of ${w.name}`)
      // Pressing the disclosure must not start a drag or select the space underneath.
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.toggleOpen(w.id, cx, true); })
      .on_mouse_up("left", (_e, cx) => this.stopRowRelease(cx))
      .child(glyph("right", !open))
      .child(glyph("down", open));
  }

  // A space and, when expanded, the terminals inside it.
  row(r, t) {
    const { w } = r;
    const kids = this.terminalsOf(w);
    const hasChildren = w.tabs.length > 0 || kids.length > 0;
    const open = this.open.has(w.id) && hasChildren;
    const animate = this.instantDisclosure !== w.id;
    const box = this.rowBox(r, t, { hasChildren, open, animate });
    const block = v_flex().id(`space-block-${w.id}`).flex_none().child(box);
    const details = v_flex().id(`space-details-${w.id}`).ml(r.tree ? 40 : 18).min_w(0)
      .opacity(open ? 1 : 0)
      .when(animate, (el) => el.transition("opacity", DISCLOSURE_FADE));
    // Keep the wrapper mounted so the next pointer reveal fades in from zero.
    if (!open) return block.child(details);
    // Space, then its tabs, then their terminals, each level inside a guide line (as in the Panes panel).
    const groups = new Map(w.tabs.map((tab) => [tab.id, { key: tab.id, tab, items: [] }]));
    for (const k of kids) {
      const key = k.tab.id ?? k.tab.name;
      if (!groups.has(key)) groups.set(key, { key, tab: k.tab, items: [] });
      groups.get(key).items.push(k);
    }
    this.measure += kids.length * TERM_ROW + groups.size * TAB_ROW;
    return block.child(details.children([...groups.values()].map((g, index) => v_flex()
        .id(`space-tab-${w.id}-${g.key}`).relative().pl(6).flex_none().min_w(0)
        .child(treeLine(t.input, TAB_ROW / 2, index < groups.size - 1))
        .child(h_flex().id(`space-tab-title-${w.id}-${g.key}`).h(TAB_ROW).pl(7).pr(8).gap(5)
          .items_center().text_size(11.5).text_color(t.dim).tooltip(tabName(g.tab))
          .when(Boolean(g.tab.id), (el) => el.on_hover((inside, cx) => this.hoverClose("tab", g.tab.id, inside, cx)))
          .child(div().flex_1().min_w(0).truncate().child(tabName(g.tab)))
          .when(Boolean(g.tab.id), (el) => el.child(this.closeButton("tab", g.tab.id, tabName(g.tab), t))))
        .when(g.items.length > 0, (el) => el.child(v_flex().ml(8).min_w(0).children(g.items.map((k, index) => div().relative().pl(6)
          .child(treeLine(t.input, TERM_ROW / 2, index < g.items.length - 1))
          .child(this.terminalRow(w, k, t)))))))));
  }

  // Every live terminal of a space, in tab order: the ones with a pane, and the ones without
  // (sub-agents, background shells), found by the space and tab labels herdr puts on each.
  terminalsOf(w) {
    const tabs = new Map((w.tabs ?? []).map((c) => [c.id, c]));
    const local = (id) => String(id ?? "").split("/").pop();
    const prefix = w.machine ? `${w.machine}/` : null;
    const paneOf = new Map();
    for (const p of panes()) if (p.terminal && tabs.has(p.tab)) paneOf.set(p.terminal, p);
    const out = new Map();
    for (const [terminal, p] of paneOf) out.set(terminal, { p, tab: tabs.get(p.tab) });
    for (const x of terminals()) {
      if (x.state !== "live" || out.has(x.address) || Boolean(prefix) !== x.address.includes("/") || (prefix && !x.address.startsWith(prefix))) continue;
      const mine = x.labels?.["herdr.space"] ? local(x.labels["herdr.space"]) === local(w.id) : String(x.where ?? "").startsWith(`${w.name} / `);
      if (!mine) continue;
      const tabId = x.labels?.["herdr.tab"];
      const tab = [...tabs.values()].find((c) => local(c.id) === local(tabId)) ?? { name: String(x.where ?? "").split(" / ").slice(1).join(" / "), named: true, index: 0 };
      out.set(x.address, { p: { terminal: x.address, title: x.title ?? x.name ?? "", program: x.program, status: x.status ?? null, cwd: x.cwd ?? null, focused: false }, tab });
    }
    const list = [...out.values()].sort((a, b) => (a.tab.index ?? 0) - (b.tab.index ?? 0));
    const many = new Set(list.map((k) => k.tab.name)).size > 1; // a tab label only says something when they differ
    return list.map((k) => ({ ...k, many }));
  }

  // Its place and, for an agent, its task. Whether it needs you, and for how long, is the Agents list's job.
  terminalRow(w, { p }, t) {
    const agent = Boolean(p.program?.agent);
    // An agent's row is its program name, then what it is working on (its title), as the Panes panel does.
    const title = (p.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, "").trim();
    const task = agent && title && title.toLowerCase() !== (p.program.name ?? "").toLowerCase() ? title : "";
    const name = (agent ? p.program.name : "") || title || p.program?.name || "Terminal";
    const here = p.focused && w.active;
    const focus = () => { run("space.select", { id: w.id }); run("pane.focus", { terminal: p.terminal }); };
    return h_flex().id(`term-${p.terminal}`).relative().w_full().min_w(0).h(TERM_ROW).flex_none().px(7).gap(7).items_center().rounded(5).cursor_pointer()
      .text_size(12).text_color(here ? t.foreground : t.muted)
      .when(here, (el) => el.bg(t.hover).child(div().absolute().left(0).top(6).bottom(6).w(2).rounded(1).bg(t.accent)))
      .when(!here, (el) => el.hover((s) => s.bg(t.hover)).active((s) => s.bg(t.selected)))
      .tooltip([name, p.cwd, `Address: ${p.terminal}`].filter(Boolean).join("\n"))
      .accessibility_label(`${name}, address ${p.terminal}. Focus terminal`)
      .on_click(() => focus())
      // The same menu as right-clicking the terminal itself (Herdr's, or the layout's terminal_menu mod).
      .on_mouse_down("right", () => openOverlay({ mod: "menu", kind: "popup", width: 220, height: 260, props: { tab: "pane", target: { pane: p.pane ?? null, terminal: p.terminal } } }))
      .child(div().flex_none().max_w(96).truncate().px(5).py(1).rounded(4).bg(t.raised).text_color(t.muted)
        .font_family(settings().font_family ?? "JetBrains Mono").text_size(11.5).font_medium().child(p.terminal))
      .child(p.program?.icon
        ? (p.program.tint ? svg(p.program.icon).size(13).flex_none().text_color(t.muted) : image(p.program.icon).size(13).flex_none())
        : div().size(13).flex_none())
      .child(div().when(!task, (el) => el.flex_1()).flex_none().min_w(0).max_w(120).truncate().child(name))
      .when(Boolean(task), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).tooltip(task).child(task)));
  }

  rowBox(r, t, { hasChildren, open, animate }) {
    const { w, i, g, tree, emoji } = r;
    const tail = g ? this.detail(g, tree, w.name) : "";
    this.measure += rowHeight({ tree, detail: Boolean(tail) });
    const { text } = split(w.name);
    const state = this.states.get(w.id);
    const mark = state ? this.attention(t, state.status, state.count) : null;
    const on = w.active;
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(rowHeight({ tree, detail: Boolean(tail) }))
      .flex_none()
      .justify_center()
      .rounded(8)
      .cursor_pointer()
      .tooltip([w.name, tail, w.machine].filter(Boolean).join(" \u00b7 "))
      .accessibility_label(`${w.name}${tail ? `, ${tail}` : ""}${state ? `, ${state.count} ${state.status === "blocked" ? "need you" : state.status}` : ""}. Switch to space ${i + 1}`)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)).active((s) => s.bg(t.selected)))
      .on_hover((inside, cx) => this.hoverClose("space", w.id, inside, cx))
      // The keyboard's row: an accent ring, so it reads apart from the space you're in.
      .when(this.kbd && this.drawn[this.nav.sel]?.id === w.id, (el) => el.border_1().border_color(t.accent))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), el => el.pl(22))
          .when(!hasChildren, el => el.child(div().size(16).flex_none()))
          .when(hasChildren, el => el.child(this.disclosure(r, t, open, animate)))
          .child(h_flex().relative().size(18).flex_none().items_center().justify_center()
            .text_size(12).child(emoji ?? "🌱")
            .when(Boolean(tree), el => el.child(svg("mods/cockpit-workspace-chrome/branch.svg")
              .absolute().right(-5).bottom(-1).size(8).text_color(t.muted))))
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(div().truncate().text_color(t.foreground).child(text))
            .when(Boolean(tail), el => el.child(div().text_size(11.5).text_color(t.dim).truncate().child(tail))))
          .child(h_flex().flex_none().gap(5).items_center().text_size(11.5)
            .when(g?.behind > 0, (el) => el.child(div().text_color(t.ansi1).child(`\u2193${g.behind}`)))
            .when(state?.count > 1 && Boolean(mark), (el) => el.child(div().text_color(t.dim).child(String(state.count))))
            .when(Boolean(mark), (el) => el.child(mark))
            // Always shown: ctrl-1 to ctrl-9 select the space at that position.
            .when(i < 9, (el) => el.child(div().w(20).flex_none().text_size(11).text_right().text_color(on ? t.muted : t.dim).child(`\u2303${i + 1}`)))
            // Only while the row is hovered, so the key sits flush right the rest of the time.
            .when(this.hoveredClose === `space-${w.id}`, (el) => el.child(this.closeButton("space", w.id, w.name, t)))),
      );
  }

  // A space on the rail: its emoji beside its ^1-^9 key in a rounded tile (as in the full list), a dot for agent state, and
  // the current space marked with a ring. The name, branch and key stay in the tooltip.
  compact({ w, i, emoji }, t) {
    const dot = tone(t, w.status);
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(64)
      .h(34).gap(4)
      .rounded(10)
      .justify_center()
      .items_center()
      .border_1()
      .border_color(w.active ? t.accent : t.chrome)
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)).active((s) => s.bg(t.selected)))
      .when(this.kbd && this.drawn[this.nav.sel]?.id === w.id, (el) => el.border_color(t.foreground))
      .cursor_pointer()
      .tooltip([w.name, w.branch, { blocked: "needs you", done: "done", working: "working" }[w.status], i < 9 ? `\u2303${i + 1}` : null].filter(Boolean).join(" \u00b7 "))
      .accessibility_label(`${w.name}${w.active ? ", current space" : ""}${w.status === "blocked" ? ", needs you" : ""}`)
      .on_click(() => run("space.select", { id: w.id }))
      .on_mouse_down("right", () => this.menu(w))
      .child(div().text_size(17).child(emoji ?? "\ud83c\udf31"))
      .when(i < 9, (el) => el.child(div().text_size(10).text_color(w.active ? t.muted : t.dim).child(`\u2303${i + 1}`)))
      .when(Boolean(glyph(w.status)), (el) => el.child(div().absolute().top(2).right(5).text_size(10).text_color(dot).child(glyph(w.status)))));
  }


  // While the column grows or shrinks the content keeps one width and is clipped by it, so it is
  // never squeezed (cockpit-tabs sets cockpit.freeze.sidebar).
  render(cx) {
    const frozen = shared("cockpit.freeze.sidebar");
    const el = this.renderBody(cx);
    return div().id("clip-cockpit-spaces").size_full().relative().overflow_hidden()
      .child(frozen ? el.absolute().top(0).left(0).h_full().w(frozen.width) : el);
  }

  renderBody() {
    const t = theme();
    const collapsed = narrow();
    const sp = spaces();
    // Per space: its most urgent agent state and how many agents are in it.
    const RANK = { blocked: 4, done: 3, working: 2 };
    this.states = new Map();
    for (const a of agents()) {
      const r = RANK[a.status] ?? 0;
      if (!r) continue;
      const cur = this.states.get(a.space);
      if (!cur || r > cur.rank) this.states.set(a.space, { status: a.status, rank: r, count: 1 });
      else if (r === cur.rank) cur.count++;
    }
    // Keep emoji assignments for spaces on machines that are loading or offline.
    const settled = machines().every(m => m.layout === "ready");
    const savedEmojis = shared(EMOJI_KEY) ?? {};
    this.emojis = spaceEmojis(sp, savedEmojis, settled);
    if (Object.keys(this.emojis).length !== Object.keys(savedEmojis).length
      || Object.keys(this.emojis).some((id) => !Object.hasOwn(savedEmojis, id))) setShared(EMOJI_KEY, this.emojis);
    this.measure = 0;
    this.kbd = this.nav.focused();
    // Rows are drawn in screen order; the keyboard's index is checked against the previous draw's list,
    // then the new list replaces it.
    const kbdId = this.drawn[this.nav.sel]?.id;
    this.drawn = [];
    const rows = this.grouped(t, collapsed);
    if (kbdId) { const at = this.drawn.findIndex((w) => w.id === kbdId); if (at >= 0) this.nav.sel = at; }
    this.nav.clamp(this.drawn.length);
    // Fit the panel to its rows (the Agents list takes the rest), once per change, until the person
    // drags the edge themselves: then their height wins, is remembered, and has no upper limit.
    const now = find(layout(), "spaces")?.size?.px;
    if (this.mine === undefined) {
      try { this.mine = Number(localStorage.getItem("spaces.height")) || null; } catch { this.mine = null; }
    }
    if (this.fit != null && now != null) {
      if (Math.abs(now - this.fit) <= 1) this.settled = true;
      else if (this.settled) {
        this.fit = this.mine = Math.round(now); // a drag: this is now the height to keep
        try { localStorage.setItem("spaces.height", String(this.mine)); } catch {}
      }
    }
    const want = this.mine ?? Math.round(Math.min(380, Math.max(110, 31 + 14 + this.measure)));
    if (!collapsed && Math.abs(want - (this.fit ?? 0)) > 1) {
      this.fit = want;
      this.settled = false;
      run("layout.resize", { id: "spaces", px: want });
    }
    return v_flex().id("spaces-root").size_full().min_h(0).bg(t.chrome).text_size(13)
      .track_focus(this.nav.handle).on_mouse_down("left", () => this.nav.focus()).on_key_down((e, cx) => this.onKey(e, cx))
      .child(h_flex().h(31).pl(16).pr(10).items_center().justify_between().text_size(11.5).text_color(this.kbd ? t.accent : t.dim)
        .when(collapsed, el => el.pl(0).pr(0).justify_center())
        .when(!collapsed, el => el.child("Spaces"))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new")).child(svg("mods/cockpit-workspace-chrome/plus.svg").size(14))))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always")
        .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
        .children(rows))
      .when(this.kbd && !collapsed, (el) => el.child(footer({ h_flex, div }, t,
        [["↵ l", "go"], ["za", "terminals"], ["r", "rename"], ["n", "new"], ["dd", "close"], ["^j", "agents"]], this.nav.help)));
  }
}
