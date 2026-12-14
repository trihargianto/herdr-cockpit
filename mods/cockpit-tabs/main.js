import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, agents, run, openOverlay, theme, window, layout, settings, keys, focused, terminals, exec, hc, readTextFile, appHome, home, nextCommand, shared, setShared, notify, checking } from "herdr";
import { Feed } from "./feed.js";
import { LEFT_DEFAULT, LEFT_RAIL_BELOW, responsiveSidebars } from "./responsive.js";
import * as fs from "fs/promises";
import { KEY as ANNOTATIONS, notesOf, newId, clip, dialogHeight, message, queue, unqueue, remove, queuedByTarget, ready, lastReply, reviewMessage } from "./annolib.js";

const SLIVER = 4;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The side panels. The upper stack ("panel-body") holds every one; the lower stack ("panel-lower")
// holds copies of these, so two can show at once. Only panes that read their data: two copies of
// Tasks would each save their own list over the other's.
const LOWER = new Set(["home", "inbox", "mrs", "ports", "usage"]);
// The mod behind each panel, for handing it the keyboard ("cockpit-inbox.focus").
const MODS = { annotate: "cockpit-annotate", home: "cockpit-home", projects: "cockpit-projects", talk: "cockpit-talk", automations: "cockpit-automations", review: "cockpit-review", usage: "cockpit-usage", ports: "cockpit-ports", tasks: "cockpit-tasks", inbox: "cockpit-inbox", mrs: "cockpit-mrs" };
// Panels turned off in Settings (shared "cockpit.prefs"): out of the bar, the menus and the keys.
const offPanels = () => { const o = shared("cockpit.prefs")?.off; return Array.isArray(o) ? o : []; };
const NAMES = { annotate: "Annotations", home: "Home", projects: "Projects", talk: "Agent talk", automations: "Automations", review: "Review", usage: "Monitoring", ports: "Ports", tasks: "Tasks", inbox: "Inbox", mrs: "Merge requests" };
const RESPONSIVE_STATE = "sidebar.responsive";

export default class Tabs extends View {
  // A new tab running Neovim, in the repository root of the focused pane (else its folder). The tab bar's
  // Neovim button and the leader's Ctrl+Space n both come here, so they always agree.
  openNeovim(cx) {
    const f = focused();
    // The folder the pane reports as you move around. The terminal list's folder is only where
    // the terminal started, so it is the last resort.
    const pane = panes().find(p => p.terminal === f?.terminal);
    const started = terminals().find(x => x.address === f?.terminal)?.cwd;
    const here = pane?.cwd ?? f?.cwd ?? started;
    const remote = (f?.terminal ?? "").includes("/");
    cx.spawn(async (cx) => {
      // The root of the repository the pane is in (a worktree's own root counts). If it isn't
      // inside one, the pane's own folder: a space's recorded folder is only where it was created.
      let folder = here;
      if (here && !remote) {
        let top = null;
        try {
          const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: here, timeout: 10000 });
          if (r.code === 0) top = r.stdout.trim();
        } catch {}
        folder = top || here;
      }
      run("terminal.open", { argv: ["nvim"], place: "tab", name: "Neovim", ...(folder && !remote ? { folder } : {}) });
    });
  }

  init(_props, cx) {
    this.barWidth = null; // the tab bar's width, to drop the labels when it gets tight
    try { this.sidebarState = JSON.parse(localStorage.getItem(RESPONSIVE_STATE)) ?? {}; }
    catch { this.sidebarState = {}; }
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    if (!checking() && shared("cockpit.panel-order") == null) {
      // Bring over the order saved when these controls lived in the tab bar.
      let order;
      try { order = JSON.parse(localStorage.getItem("panel-order") ?? "null"); } catch {}
      if (Array.isArray(order) && order.length) setShared("cockpit.panel-order", order);
    }
    // One-time move from the old name (Herdr Studio): your project list, quiet mode and dismissed
    // errors live in shared state under "studio.*". The old keys stay as they were.
    if (!checking()) {
      for (const key of ["projects", "quiet", "errors.dismissed"]) {
        if (shared(`cockpit.${key}`) == null && shared(`studio.${key}`) != null) setShared(`cockpit.${key}`, shared(`studio.${key}`));
      }
    }
    this.feed = new Feed();
    this.feed.start(cx);
    // Commands from keys, the leader, toasts and other mods ("cockpit-tabs.neovim", "cockpit-tabs.show-home").
    // The tab bar is always on screen, so a command sent here always arrives.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        this.command(c, cx);
      }
    });
    // Annotations queued for an agent go out from here, the one mod always on screen, once it's idle.
    this.annoSending = new Set();
    if (!checking()) cx.timer.every(1000, (cx) => this.drainAnnotations(cx));
    // Plannotator reviews you opened: their results come back as files, looked for while any is open.
    if (!checking()) cx.timer.every(3000, (cx) => this.checkReviews(cx));
  }

  command(c, cx) {
    if (c === "neovim") this.openNeovim(cx);
    else if (c === "refresh") this.feed.refresh(cx);
    // The MRs pane has no fetch of its own: it asks the feed when it opens on old data, and every 2 min while shown.
    else if (c === "refresh-mrs") this.feed.mrs(cx, true);
    else if (c === "panel") this.showPanel("mrs");
    else if (c.startsWith("show-")) this.showPanel(c.slice(5));
    else if (c.startsWith("toggle-")) this.showPanel(c.slice(7), true, cx);
    // From the keyboard: open and take the keyboard, or close when it's already open.
    else if (c.startsWith("key-")) this.keyPanel(c.slice(4), cx);
    else if (c === "sidebar") this.toggleRail(cx);
    else if (c === "right-toggle") {
      this.manualSidebar("rightHidden");
      this.toggleBlock("panel", cx);
    }
    else if (c === "settings") run("mod.open", { name: "cockpit-settings" });
    else if (c === "prefs-changed") this.settle();
    // `q` in a panel: close it (or just the lower half) and give the keyboard back to the pane.
    else if (c === "close-panel" || c === "close-lower") {
      if (c === "close-panel") this.manualSidebar("rightHidden");
      if (c === "close-panel") this.toggleBlock("panel", cx, "hide"); else run("layout.hide", { id: "panel-lower" });
      const pane = focused()?.pane;
      if (pane) run("pane.focus", { pane });
    }
    else if (c === "sidebar-hide") {
      this.manualSidebar("left");
      this.toggleBlock("sidebar", cx);
    }
    else if (c === "center") this.toggleCenter();
    else if (c.startsWith("lower-")) this.toggleLower(c.slice(6), cx);
    else if (c === "lower") this.toggleLower(null);
    else if (c === "quiet") {
      const quiet = !shared("cockpit.quiet");
      setShared("cockpit.quiet", quiet);
      notify({ title: quiet ? "Quiet mode on" : "Alerts on", body: quiet ? "MR and pipeline alerts are paused. The Dock badge still counts." : "MR and pipeline alerts are back.", level: "info", timeout: 3000 });
    } else if (c === "go-blocked") this.goAgent("blocked");
    else if (c === "go-done") this.goAgent("done");
    else if (c === "open-mr") this.openMr(cx);
    // Commands reach shown copies only: give the Tasks pane a moment to be on screen first.
    else if (c === "annotate") this.annotate(cx);
    else if (c === "annotate-send") this.annotateSend();
    else if (c === "review-last") this.reviewLast(cx);
    else if (c === "review-folder") this.reviewFolder(cx);
    else if (c === "new-task") { this.showPanel("tasks"); cx.timer.after(120, () => run("cockpit-tasks.quick")); }
  }

  // Annotate: copy the focused terminal's selection, then open the note dialog with it. The selection is
  // read here, before any overlay takes the keyboard. The clipboard is left as it was (with
  // copy-on-select it already held the selection).
  // Programs that take the mouse (Claude Code, Neovim) select text themselves: Herdr has no selection
  // then, and a click there clears Herdr's. Their selection lands on the clipboard, so with no
  // selection the note quotes the clipboard (the dialog says so).
  annotate(cx) {
    const f = focused();
    const address = f?.shown ?? f?.terminal;
    if (!address) { notify({ title: "Click a terminal first", body: "Annotate works on text selected in a terminal.", level: "info", timeout: 3000 }); return; }
    const selection = f.selection ?? terminals().find((x) => x.address === address)?.selection;
    if (!selection) {
      const quote = clip(cx.read_from_clipboard());
      if (!quote) { notify({ title: "Nothing selected", body: "Select text (hold Shift in Claude Code or Neovim) or copy it, then press Ctrl+Space A.", level: "info", timeout: 4000 }); return; }
      openOverlay({ mod: "cockpit-annotate", kind: "dialog", width: 540, height: dialogHeight(quote), props: { mode: "new", from: "clipboard", quote, source: this.annotationSource(address) } });
      return;
    }
    const before = cx.read_from_clipboard();
    run("terminal.copy");
    cx.timer.after(30, (cx) => {
      const text = cx.read_from_clipboard();
      if (before !== undefined && text !== before) cx.write_to_clipboard(before);
      const quote = clip(text);
      if (!quote) { notify({ title: "Couldn't read the selection", level: "warning", timeout: 3000 }); return; }
      openOverlay({ mod: "cockpit-annotate", kind: "dialog", width: 540, height: dialogHeight(quote), props: { mode: "new", quote, source: this.annotationSource(address) } });
    });
  }

  // Where a note came from, kept with it: the panel groups by it and the message names it.
  annotationSource(address) {
    const agent = agents().find((a) => a.address === address);
    const pane = panes().find((p) => p.terminal === address);
    const tabId = agent?.tab ?? pane?.tab ?? null;
    const space = spaces().find((s) => s.tabs.some((tab) => tab.id === tabId)) ?? spaces().find((s) => s.id === focused()?.space);
    const tab = space?.tabs.find((x) => x.id === tabId);
    const program = agent?.program ?? pane?.program;
    const title = (agent?.title ?? pane?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, "").trim();
    const telling = title && title !== program?.name && title.toLowerCase() !== program?.key && !/^[~/]/.test(title);
    const label = agent ? (telling ? `${program?.name ?? "Agent"} · ${title}` : program?.name ?? "Agent") : (telling ? title : program?.name || "Terminal");
    return { terminal: address, space: space?.id ?? null, space_name: space?.name ?? null, tab: tabId, tab_name: tab?.name ?? null,
      label, agent: Boolean(agent), icon: program?.icon ?? null, tint: Boolean(program?.tint) };
  }

  // Right-click › Send annotations here: queue this space's waiting notes for the focused agent.
  annotateSend() {
    const f = focused();
    const to = f?.shown ?? f?.terminal;
    const agent = agents().find((a) => a.address === to);
    if (!agent) { notify({ title: "Not an agent", body: "Annotations go to an agent's terminal.", level: "info", timeout: 3000 }); return; }
    const notes = notesOf(shared(ANNOTATIONS));
    const ids = notes.filter((n) => !n.queued && n.source?.space === agent.space).map((n) => n.id);
    if (!ids.length) { notify({ title: "No annotations to send", body: "This space has none waiting.", level: "info", timeout: 3000 }); return; }
    setShared(ANNOTATIONS, { notes: queue(notes, ids, to) });
  }

  // Sends each agent its queued notes once it's idle (or done), one `hc send` per agent at a time.
  // A note leaves the list only when the send worked; otherwise it goes back with the reason.
  drainAnnotations(cx) {
    const notes = notesOf(shared(ANNOTATIONS));
    if (!notes.some((n) => n.queued)) return;
    for (const q of queuedByTarget(notes)) {
      if (this.annoSending.has(q.to)) continue;
      const agent = agents().find((a) => a.address === q.to);
      if (!agent) { setShared(ANNOTATIONS, { notes: unqueue(notesOf(shared(ANNOTATIONS)), { to: q.to, error: "the agent closed" }) }); continue; }
      if (!ready(agent.status)) continue;
      this.annoSending.add(q.to);
      const ids = q.notes.map((n) => n.id);
      const text = message(q.notes, q.to);
      cx.spawn(async () => {
        let r;
        try { r = await exec("hc", ["send", q.to, text], { cwd: home(), timeout: 60000 }); }
        catch (e) { r = { code: 1, stdout: "", stderr: String(e?.message ?? e) }; }
        const now = notesOf(shared(ANNOTATIONS));
        if (r.code === 0) {
          setShared(ANNOTATIONS, { notes: remove(now, ids) });
          this.archiveAnnotations(now.filter((n) => ids.includes(n.id)), q.to);
          notify({ title: `Sent ${ids.length} ${ids.length === 1 ? "annotation" : "annotations"}`, body: `To ${agent.program?.name ?? "the agent"} (${q.to})`, level: "success", timeout: 2500 });
        } else {
          const why = (r.stderr || r.stdout || "hc send failed").trim().split("\n")[0];
          setShared(ANNOTATIONS, { notes: unqueue(now, { ids, error: why }) });
          notify({ title: "Annotations not sent", body: why, level: "error", timeout: 5000 });
        }
        this.annoSending.delete(q.to);
      });
    }
  }

  // ---- Plannotator reviews. Plannotator opens the review in the browser and, when you submit, writes
  // {decision, feedback} to a result file; the feedback then joins the annotation queue for the agent, so
  // it waits if the agent is busy. Open reviews are kept in shared "cockpit.reviews", so they survive a reload.

  // Review the focused agent's last reply. Claude Code: from its transcript (terminal → its process →
  // ~/.claude/sessions/<pid>.json → the session's log). Other agents: the end of their screen.
  reviewLast(cx) {
    const f = focused();
    const to = f?.shown ?? f?.terminal;
    const agent = agents().find((a) => a.address === to);
    if (!agent) { notify({ title: "Focus an agent first", body: "Review last reply works on an agent's terminal.", level: "info", timeout: 3000 }); return; }
    if (to.includes("/")) { notify({ title: "Not on this computer", body: "Reviews work for agents on this computer for now.", level: "info", timeout: 3500 }); return; }
    cx.spawn(async () => {
      let text = "", from = "transcript";
      try {
        const info = JSON.parse((await hc(["get", to, "--json"])).stdout);
        const pid = info?.foreground?.pid;
        const session = pid ? JSON.parse((await readTextFile(`${home()}/.claude/sessions/${pid}.json`)) ?? "null") : null;
        if (session?.sessionId && /^[\w-]+$/.test(session.sessionId)) {
          const r = await exec("sh", ["-c", 'f=$(ls -t "$HOME"/.claude/projects/*/"$1".jsonl 2>/dev/null | head -1); [ -n "$f" ] && tail -n 800 "$f"', "sh", session.sessionId], { cwd: home(), timeout: 10000 });
          text = lastReply(r.stdout.split("\n"));
        }
      } catch {}
      if (!text) {
        from = "screen";
        try {
          const r = await hc(["read", to, "--lines", "300"]);
          text = r.code === 0 ? clip(r.stdout.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "")) : "";
        } catch {}
      }
      if (!text) { notify({ title: "No reply to review", body: "This agent hasn't written a reply yet.", level: "info", timeout: 3000 }); return; }
      const name = agent.program?.name ?? "Agent";
      const file = await this.reviewFile(`# Last reply from ${name} (${to})\n\n${text}\n`);
      if (!file) return;
      this.startReview({ path: file, temp: true, cwd: home(), title: `${name} (${to}) · last reply`, what: "your last reply", to,
        note: from === "screen" ? "Read from the screen: this agent has no transcript Cockpit can read." : null });
    });
  }

  // Review the documents in the focused pane's repository (or folder). The feedback goes to the focused
  // agent; from a terminal that isn't one, it lands in Annotations for you to send.
  reviewFolder(cx) {
    const f = focused();
    const address = f?.shown ?? f?.terminal;
    if (!address) { notify({ title: "Click a terminal first", level: "info", timeout: 3000 }); return; }
    if (address.includes("/")) { notify({ title: "Not on this computer", body: "Reviews work for folders on this computer for now.", level: "info", timeout: 3500 }); return; }
    const pane = panes().find((p) => p.terminal === address);
    const here = pane?.cwd ?? f?.cwd;
    if (!here) { notify({ title: "No folder for this terminal", level: "info", timeout: 3000 }); return; }
    const agent = agents().find((a) => a.address === address);
    cx.spawn(async () => {
      let folder = here;
      try {
        const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: here, timeout: 10000 });
        if (r.code === 0 && r.stdout.trim()) folder = r.stdout.trim();
      } catch {}
      const name = folder.split("/").pop() || folder;
      this.startReview({ path: folder, temp: false, cwd: folder, title: name, what: `the documents in ${name}`, to: agent ? address : null, from: address });
    });
  }

  async reviewFile(text) {
    const dir = `${appHome()}/cockpit-annotate/reviews`;
    try {
      await fs.mkdir(dir, { recursive: true });
      const file = `${dir}/${newId()}.md`;
      await fs.writeFile(file, text);
      return file;
    } catch (e) {
      notify({ title: "Couldn't start the review", body: String(e?.message ?? e), level: "error", timeout: 5000 });
      return null;
    }
  }

  // Starts `plannotator annotate --gate` in the background (it serves the page until you submit) and
  // remembers where its result will land.
  async startReview({ path, temp, cwd, title, what, to, from = null, note = null }) {
    const dir = `${appHome()}/cockpit-annotate/reviews`;
    const id = newId();
    const result = `${dir}/${id}.json`, log = `${dir}/${id}.log`;
    try {
      await fs.mkdir(dir, { recursive: true });
      const r = await exec("sh", ["-c", 'nohup plannotator annotate "$1" --title "$2" --gate --json --result-file "$3" >/dev/null 2>"$4" </dev/null & echo $!',
        "sh", path, title, result, log], { cwd, timeout: 15000 });
      const pid = Number(r.stdout.trim());
      if (r.code !== 0 || !pid) throw new Error((r.stderr || "plannotator didn't start").trim().split("\n")[0]);
      const reviews = Array.isArray(shared("cockpit.reviews")) ? shared("cockpit.reviews") : [];
      setShared("cockpit.reviews", [...reviews, { id, pid, to, from: from ?? to, title, what, result, log, file: temp ? path : null, at: Date.now() }]);
      notify({ title: "Review opened in your browser", body: note ?? (to ? `Your feedback goes to ${to} when you submit.` : "Your feedback lands in Annotations when you submit."), level: "info", timeout: 3500 });
    } catch (e) {
      notify({ title: "Couldn't start Plannotator", body: String(e?.message ?? e), level: "error", timeout: 5000 });
    }
  }

  // Looks for finished reviews: a result file means you submitted; a Plannotator that's gone without one
  // failed or was closed (its last error line is shown).
  checkReviews(cx) {
    const reviews = Array.isArray(shared("cockpit.reviews")) ? shared("cockpit.reviews") : [];
    if (!reviews.length || this.checkingReviews) return;
    this.checkingReviews = true;
    cx.spawn(async () => {
      for (const rv of reviews) {
        let text = null;
        try { text = await readTextFile(rv.result); } catch {}
        let done = false;
        if (text) {
          done = true;
          let parsed = null;
          try { parsed = JSON.parse(text); } catch {}
          this.reviewDone(rv, parsed);
        } else {
          let alive = true;
          try { alive = (await exec("kill", ["-0", String(rv.pid)], { cwd: home(), timeout: 5000 })).code === 0; } catch {}
          if (!alive) {
            done = true;
            // The result can land just as the process ends: look once more.
            try { text = await readTextFile(rv.result); } catch {}
            if (text) { try { this.reviewDone(rv, JSON.parse(text)); } catch { this.reviewDone(rv, null); } }
            else {
              let why = "";
              try { why = ((await readTextFile(rv.log)) ?? "").trim().split("\n").filter(Boolean).pop() ?? ""; } catch {}
              notify({ title: "Review closed", body: why || `${rv.title}: nothing was sent.`, level: why ? "warning" : "info", timeout: 4000 });
            }
          }
        }
        if (done) {
          const now = Array.isArray(shared("cockpit.reviews")) ? shared("cockpit.reviews") : [];
          setShared("cockpit.reviews", now.filter((x) => x.id !== rv.id));
          for (const p of [rv.result, rv.log, rv.file]) if (p) fs.unlink(p).catch(() => {});
        }
      }
      this.checkingReviews = false;
    });
  }

  // A submitted review: its feedback joins the annotation queue for the agent, or waits in Annotations.
  reviewDone(rv, result) {
    const text = reviewMessage(result, rv.what);
    if (!text) { notify({ title: "Review closed", body: `${rv.title}: nothing to send.`, level: "info", timeout: 3000 }); return; }
    const live = rv.to && agents().some((a) => a.address === rv.to);
    const base = this.annotationSource(rv.from ?? rv.to ?? focused()?.terminal);
    const note = { id: newId(), at: Date.now(), kind: "review", quote: "", comment: text,
      source: { ...base, label: `Plannotator · ${rv.title}` } };
    let notes = [...notesOf(shared(ANNOTATIONS)), note];
    if (live) notes = queue(notes, [note.id], rv.to);
    setShared(ANNOTATIONS, { notes });
    const approved = result?.decision === "approved";
    notify({ title: approved ? "Approved" : "Review feedback ready",
      body: live ? `Going to ${rv.to}${agents().find((a) => a.address === rv.to && ready(a.status)) ? "" : " when it's idle"}.` : "It's in Annotations: pick an agent and send it.",
      level: "success", timeout: 3000 });
  }

  // Sent notes are kept, one JSON line each, in cockpit-annotate/sent.jsonl.
  async archiveAnnotations(notes, to) {
    if (!notes.length) return;
    const dir = `${appHome()}/cockpit-annotate`;
    const lines = notes.map((n) => JSON.stringify({ ...n, queued: undefined, sent: { to, how: "send", at: Date.now() } })).join("\n") + "\n";
    try {
      await fs.mkdir(dir, { recursive: true });
      const file = `${dir}/sent.jsonl`;
      const before = (await fs.exists(file)) ? await fs.readFile(file, "utf8") : "";
      await fs.writeFile(file, before + lines);
    } catch {}
  }

  saveSidebarState(next) {
    const encoded = JSON.stringify(next);
    if (encoded !== JSON.stringify(this.sidebarState)) localStorage.setItem(RESPONSIVE_STATE, encoded);
    this.sidebarState = next;
  }

  manualSidebar(side) {
    if (!this.sidebarState[side]) return;
    if (side === "left" && this.sidebarState.left.before.width >= LEFT_RAIL_BELOW) {
      setShared("sidebar.width", this.sidebarState.left.before.width);
    }
    const next = { ...this.sidebarState };
    delete next[side];
    this.saveSidebarState(next);
  }

  fitSidebars() {
    if (checking() || shared("layout") !== "cockpit") return;
    // Measure the whole window. Folding the sidebar changes the tab bar's width,
    // and must not be mistaken for another window resize.
    const width = Math.round(globalThis.window.viewport_size().width / (settings().zoom || 1));
    if (width <= 0 || width === this.sidebarWindowWidth) return;
    const root = layout(), sidebar = find(root, "sidebar"), panel = find(root, "panel");
    if (!sidebar || !panel) return;
    this.sidebarWindowWidth = width;
    const { state, actions } = responsiveSidebars(width, sidebar, panel, this.railWidth(), this.sidebarState);
    this.saveSidebarState(state);
    for (const [command, args] of actions) run(command, args);
  }

  railWidth() {
    // macOS: the traffic lights and a gap (76) plus the fold button, so the button keeps its place.
    return window()?.platform === "macos" ? 104 : 60;
  }

  // The sidebar between its rail and the width it had. A hidden sidebar comes back first.
  // Herdr animates nothing in a layout, so a column is walked to its width one step per frame (ease-out,
  // ~200ms, the last step exact). `done` runs after the last step. A column mid-move ignores new presses.
  walk(id, from, to, cx, done) {
    this.moving ??= new Set();
    if (from === to) { run("layout.resize", { id, px: to }); done?.(); return; }
    this.moving.add(id);
    const start = Date.now(), total = 200;
    const step = () => {
      const p = Math.min(1, (Date.now() - start) / total);
      const eased = 1 - Math.pow(1 - p, 3);
      run("layout.resize", { id, px: p >= 1 ? to : Math.round(from + (to - from) * eased) });
      if (p < 1) { cx.timer.after(16, step); return; }
      this.moving.delete(id);
      done?.();
    };
    step();
  }

  // While a column moves, its content keeps one width (the widest it gets) and the column clips it.
  hold(id, widest) {
    setShared(`cockpit.freeze.${id}`, { mode: widest < LEFT_RAIL_BELOW ? "rail" : "full", width: widest });
  }
  release(id, cx) { cx.timer.after(60, () => setShared(`cockpit.freeze.${id}`, null)); }

  foldTo(from, to, cx) {
    this.hold("sidebar", Math.max(from, to));
    this.walk("sidebar", from, to, cx, () => this.release("sidebar", cx));
  }

  // Shows or hides the sidebar or side panel by growing or shrinking its column, so the terminal moves
  // with it. A hidden block comes back from a sliver to the width it had; a shown one shrinks to the
  // sliver, is hidden, and gets its width back (unseen) for next time.
  toggleBlock(id, cx, want) {
    if (this.moving?.has(id)) return;
    const node = find(layout(), id);
    if (!node) return;
    const show = want ? want === "show" : Boolean(node.hidden);
    if (show !== Boolean(node.hidden)) return;
    const full = node.size?.px ?? (id === "sidebar" ? LEFT_DEFAULT : 320);
    this.hold(id, full);
    if (show) {
      run("layout.resize", { id, px: SLIVER });
      run("layout.show", { id });
      this.walk(id, SLIVER, full, cx, () => this.release(id, cx));
    } else {
      this.walk(id, full, SLIVER, cx, () => {
        run("layout.hide", { id });
        run("layout.resize", { id, px: full });
        this.release(id, cx);
      });
    }
  }

  toggleRail(cx) {
    if (this.moving?.has("sidebar")) return;
    const sidebar = find(layout(), "sidebar");
    this.manualSidebar("left");
    if (sidebar?.hidden) { this.toggleBlock("sidebar", cx, "show"); return; }
    const width = sidebar?.size?.px ?? LEFT_DEFAULT;
    const narrow = width < LEFT_RAIL_BELOW;
    if (!narrow) setShared("sidebar.width", width);
    setShared("sidebar.collapsed", !narrow);
    this.foldTo(width, narrow ? (shared("sidebar.width") ?? LEFT_DEFAULT) : this.railWidth(), cx);
  }

  // Opens a panel in the upper half (a toggle when it's already the one shown and `toggle` is set).
  showPanel(id, toggle = false, cx = null) {
    if (offPanels().includes(id)) { notify({ title: `${NAMES[id] ?? id} is off`, body: "Turn it on in Settings (Ctrl+Space ,).", level: "info", timeout: 3000 }); return; }
    this.manualSidebar("rightHidden");
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    if (toggle && panel && !panel.hidden && body?.active === id) { if (cx) this.toggleBlock("panel", cx, "hide"); else run("layout.hide", { id: "panel" }); return; }
    run("layout.select", { stack: "panel-body", child: id });
    if (cx && panel?.hidden) this.toggleBlock("panel", cx, "show"); else run("layout.show", { id: "panel" });
  }

  // Opens a panel (or keeps it open) and gives it the keyboard. Commands reach shown copies only, so
  // the focus waits a moment for it to show. `q` inside a panel closes it.
  keyPanel(id, cx) {
    this.showPanel(id);
    // A panel that starts slowly can miss the first one: send it again (taking focus twice is harmless).
    if (MODS[id]) for (const ms of [120, 400]) cx.timer.after(ms, () => run(`${MODS[id]}.focus`));
  }

  // After Settings changed: a panel that was just turned off gives way to the first one still on, in both halves.
  settle() {
    const off = offPanels(), root = layout();
    const body = find(root, "panel-body"), lower = find(root, "panel-lower");
    const first = Object.keys(NAMES).find((id) => !off.includes(id));
    if (body && off.includes(body.active) && first) run("layout.select", { stack: "panel-body", child: first });
    const low = String(lower?.active ?? "").replace("lower-", "");
    if (lower && off.includes(low)) run("layout.hide", { id: "panel-lower" });
  }

  // The lower half: shows `id` there (hides it if it's already shown); no id toggles the half.
  toggleLower(id, cx) {
    const root = layout(), panel = find(root, "panel"), lower = find(root, "panel-lower");
    const open = panel && !panel.hidden && lower && !lower.hidden;
    if (!id) {
      if (open) run("layout.hide", { id: "panel-lower" });
      else { this.manualSidebar("rightHidden"); run("layout.show", { id: "panel-lower" }); run("layout.show", { id: "panel" }); }
      return;
    }
    if (!LOWER.has(id) || offPanels().includes(id)) return;
    if (open && lower.active === `lower-${id}`) { run("layout.hide", { id: "panel-lower" }); return; }
    this.manualSidebar("rightHidden");
    run("layout.select", { stack: "panel-lower", child: `lower-${id}` });
    run("layout.show", { id: "panel-lower" });
    run("layout.show", { id: "panel" });
    if (cx && MODS[id]) for (const ms of [120, 400]) cx.timer.after(ms, () => run(`${MODS[id]}.focus-lower`));
  }

  // Centered layout, as in VS Code: a hidden gutter on each side of the panes. It's a mode you turn on
  // (kept in shared state), and it only shows while the tab shows one pane (alone or zoomed): splits keep
  // the full width. No toast when it visibly changes; one when it can't apply yet, so the key isn't silent.
  toggleCenter() {
    const on = !shared("cockpit.centered");
    setShared("cockpit.centered", on);
    if (on && !this.centerFits()) notify({ title: "Centered layout on", body: "It shows when the tab has one pane, or one is zoomed.", level: "info", timeout: 2500 });
  }

  centerFits() {
    const tab = spaces().find((s) => s.active)?.tabs?.find((t) => t.active)?.id;
    const shown = panes().filter((p) => p.tab === tab);
    return shown.length === 1 || shown.some((p) => p.zoomed);
  }

  // Runs from render (live data changes re-render), so a split, a close, a zoom or a tab switch moves the
  // gutters at once. show/hide are idempotent, and they only run when the layout disagrees.
  syncCenter() {
    if (checking()) return;
    const want = Boolean(shared("cockpit.centered")) && this.centerFits();
    const root = layout();
    for (const id of ["gutter-l", "gutter-r"]) {
      const node = find(root, id);
      if (node && Boolean(node.hidden) === want) run(want ? "layout.show" : "layout.hide", { id });
    }
    if (want) this.mirrorGutters(root);
  }

  // Dragging either edge moves the other one too, as in VS Code: the gutter that changed since the last
  // look sets the other's size. Gutters dragged to px leave the panes to take the rest (a weight), so the
  // three always fill the row and stay centered when the window or the side panel changes.
  mirrorGutters(root) {
    const l = find(root, "gutter-l"), r = find(root, "gutter-r"), main = find(root, "main");
    if (!l || !r || l.hidden || r.hidden) return;
    const key = (n) => JSON.stringify(n.size ?? null);
    const src = key(l) === this.gutterSize && key(r) !== this.gutterSize ? r : l;
    const dst = src === l ? r : l;
    this.gutterSize = key(src);
    if (key(dst) !== key(src) && src.size) run("layout.resize", { id: dst.id, ...src.size });
    if (src.size?.px != null && main?.size?.px != null) run("layout.resize", { id: "main", weight: 5 });
  }

  // The agent that has needed you longest, or the one that finished most recently.
  goAgent(status) {
    const tabs = new Map(spaces().flatMap((s) => s.tabs).map((tab) => [tab.id, tab]));
    const when = (a) => tabs.get(a.tab)?.changed_at ?? 0;
    const list = agents().filter((a) => a.status === status).sort((x, y) => (status === "blocked" ? when(x) - when(y) : when(y) - when(x)));
    if (list[0]) run("agent.focus", { terminal: list[0].address });
    else notify({ title: status === "blocked" ? "No agent needs you" : "No finished agent", level: "info", timeout: 2500 });
  }

  // The merge request for the branch of the pane you're in: from the feed, else `glab mr view --web`.
  openMr(cx) {
    const f = focused();
    const pane = panes().find((p) => p.terminal === f?.terminal);
    const branch = pane?.branch;
    const cwd = pane?.cwd ?? f?.cwd;
    const mrs = shared("cockpit.mrs");
    const hit = branch && [...(mrs?.mine ?? []), ...(mrs?.reviews ?? [])].find((m) => m.branch === branch);
    cx.spawn(async () => {
      try {
        if (hit) { await exec("open", [hit.url], { cwd: home(), timeout: 5000 }); return; }
        if (!cwd || (f?.terminal ?? "").includes("/")) throw new Error("no folder");
        const r = await exec("glab", ["mr", "view", "--web"], { cwd, timeout: 20000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n")[0]);
      } catch (e) {
        notify({ title: "No merge request found", body: branch ? `Nothing open for ${branch}` : "This pane isn't on a branch", level: "info", timeout: 3500 });
      }
    });
  }

  // "\u23181" for tab 1, from the key actually bound to tab.select:1.
  shortcut(n) {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "\u2318" : "Ctrl+", ctrl: mac ? "\u2303" : "Ctrl+", shift: mac ? "\u21e7" : "Shift+", alt: mac ? "\u2325" : "Alt+", option: mac ? "\u2325" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === `tab.select:${n}`);
    return b ? b.keys.split("-").map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("") : null;
  }

  render() {
    const t = theme();
    this.syncCenter();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action, tip) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).cursor_pointer()
      .when(Boolean(tip), el => el.tooltip(tip).accessibility_label(tip))
      .hover(s => s.bg(t.hover).text_color(t.foreground)).active(s => s.bg(t.selected))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const program = panes().find(p => p.tab === c.id && p.program?.agent)?.program ?? panes().find(p => p.tab === c.id)?.program;
      const name = /^tb\d+$/.test(c.name) ? program?.name ?? "Terminal" : c.name;
      // tab.select:N counts only the tabs that aren't settled.
      const place = c.settled ? null : shown.slice(0, i + 1).filter(x => !x.settled).length;
      const key = place && place <= 9 ? this.shortcut(place) : null;
      const state = { working: "working", blocked: "needs you", done: "done" }[c.status];
      return h_flex().id(`tab-${c.id}`)
        .tooltip([name, c.zoomed ? "zoomed" : null, state, key].filter(Boolean).join(" · "))
        .accessibility_label([name, c.active ? "selected" : null, c.zoomed ? "zoomed" : null, state].filter(Boolean).join(", ")).h(30).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .cursor_pointer()
        .hover(s => s.bg(c.active ? t.raised : t.hover))
        .active(s => s.bg(t.selected))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(c.active ? 300 : 170).truncate().child(name))
        .when(c.zoomed, el => el.child(div().flex_none().h(16).px(4).flex().items_center().rounded(4).bg(t.accent + "26").text_size(10).font_medium().text_color(t.accent).child("Zoomed")))
        .when(Boolean(key), el => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(key)))
        .when(c.status === "working", el => el.child(div().size(12).flex_none().flex().items_center().justify_center().child(div().size(7).rounded(4).bg(t.working))))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).rounded(4).text_color(t.dim).cursor_pointer().tooltip("Close tab").accessibility_label(`Close ${name}`)
          .hover(s => s.text_color(t.foreground).bg(t.hover)).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/cockpit-pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    this.feed.updateBadge();
    const words = this.barWidth === null || this.barWidth >= 1100;
    return h_flex().id("tab-bar").size_full().min_w(0).px(10).pl(lightsPadding)
      .on_size_change((size, cx) => {
        this.fitSidebars();
        if (this.barWidth !== size.width) {
          this.barWidth = size.width;
          cx.notify();
        }
      }).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .when(Boolean(sidebar?.hidden), el => el.child(button("show-sidebar",
        svg("mods/cockpit-workspace-chrome/panel-left.svg").size(14), () => run("cockpit-tabs.sidebar"), "Show sidebar (Cmd+B)")))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        // The wheel over the tabs steps through them: one step per 40px of scrolling, so a trackpad
        // flick moves one or two tabs, not ten.
        .on_scroll_wheel(e => {
          this.wheel = (this.wheel ?? 0) + e.delta.y;
          if (Math.abs(this.wheel) < 40) return;
          run(this.wheel > 0 ? "tab.prev" : "tab.next");
          this.wheel = 0;
        })
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }), "New tab or agent"))
      // A new tab running Neovim, in the folder of the terminal you are in.
      .child(h_flex().id("nvim-new").h(26).px(words ? 8 : 7).gap(5).flex_none().items_center().rounded(6).text_size(12)
        .text_color(t.muted).cursor_pointer().tooltip("New tab with Neovim").accessibility_label("Open Neovim in a new tab")
        .hover(s => s.bg(t.hover).text_color(t.foreground)).active(s => s.bg(t.selected)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.openNeovim(cx))
        .child(svg("mods/cockpit-workspace-chrome/terminal.svg").size(14))
        .when(words, el => el.child("Neovim")))
      .child(button("settings", svg("mods/cockpit-workspace-chrome/settings.svg").size(14), () => run("cockpit-tabs.settings"), "Settings · panels and refresh (Ctrl+Space ,)"))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/cockpit-tabs/win-min.svg").size(16) : "−", () => run("window.minimize"), "Minimize"))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/cockpit-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize"), w.maximized ? "Restore" : "Maximize"))
        .child(button("close-window", w.platform === "windows" ? svg("mods/cockpit-tabs/win-close.svg").size(16) : svg("mods/cockpit-pane/close.svg").size(13), () => run("window.close"), "Close window")));
  }
}
