import assert from "node:assert/strict";
import test from "node:test";
import { responsiveSidebars } from "../mods/cockpit-tabs/responsive.js";

function layout({ left = 232, right = 320, leftHidden = false, rightHidden = false } = {}) {
  const sidebar = { size: { px: left }, hidden: leftHidden };
  const panel = { size: { px: right }, hidden: rightHidden };
  const nodes = { sidebar, panel };
  let state = {};
  return {
    sidebar,
    panel,
    resize(width) {
      const next = responsiveSidebars(width, sidebar, panel, 76, state);
      state = next.state;
      for (const [command, { id, px }] of next.actions) {
        if (command === "layout.resize") nodes[id].size.px = px;
        else nodes[id].hidden = command === "layout.hide";
      }
      return next.actions;
    },
  };
}

test("folds in stages and restores the open panel and the user's left width", () => {
  const view = layout({ left: 275 });
  assert.deepEqual(view.resize(1500), []);
  view.resize(1100);
  assert.equal(view.panel.hidden, true);
  assert.equal(view.sidebar.size.px, 275);
  view.resize(800);
  assert.equal(view.sidebar.size.px, 76);
  view.resize(500);
  assert.equal(view.sidebar.hidden, true);
  view.resize(720);
  assert.equal(view.sidebar.hidden, false);
  assert.equal(view.sidebar.size.px, 76);
  view.resize(1500);
  assert.equal(view.sidebar.size.px, 275);
  assert.equal(view.panel.hidden, false);
});

test("keeps manually hidden panels and restores a manually folded rail", () => {
  const hidden = layout({ leftHidden: true, rightHidden: true });
  assert.deepEqual(hidden.resize(500), []);
  assert.deepEqual(hidden.resize(1500), []);
  const rail = layout({ left: 90, rightHidden: true });
  rail.resize(500);
  rail.resize(1500);
  assert.equal(rail.sidebar.hidden, false);
  assert.equal(rail.sidebar.size.px, 90);
  assert.equal(rail.panel.hidden, true);
});

test("honors manual overrides in the same width band and absorbs small resize jitter", () => {
  const view = layout();
  view.resize(1100);
  assert.deepEqual(view.resize(1220), []); // Fits by a few pixels, inside the reopen margin.
  view.panel.hidden = false;
  assert.deepEqual(view.resize(1210), []);
  assert.deepEqual(view.resize(1300), []);
  view.resize(750);
  view.sidebar.size.px = 265;
  view.resize(755);
  assert.equal(view.sidebar.size.px, 265);
  view.resize(1500);
  assert.equal(view.sidebar.size.px, 265);
});

test("allows room for a right panel that is wider than the default", () => {
  const view = layout({ right: 620 });
  view.resize(1400);
  assert.equal(view.panel.hidden, true);
  view.resize(1590);
  assert.equal(view.panel.hidden, false);
  assert.equal(view.panel.size.px, 620);
});
