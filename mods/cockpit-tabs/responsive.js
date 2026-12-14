const HYSTERESIS = 48;
const MIN_TERMINAL = 560;
const RIGHT_RAIL_AND_SPACING = 94;
const LEFT_HIDDEN_AT = 560;
const LEFT_FULL_AT = 840;
export const LEFT_RAIL_BELOW = 160;
export const LEFT_DEFAULT = 232;

// Hold a compact mode until there is room to reopen it without flickering at the boundary.
function compact(width, threshold, wasCompact) {
  return width < threshold + (wasCompact ? HYSTERESIS : 0);
}

export function responsiveSidebars(width, sidebar, panel, railWidth, previous) {
  const actions = [];
  const state = { ...previous };

  const current = { width: sidebar.size?.px ?? LEFT_DEFAULT, hidden: Boolean(sidebar.hidden) };
  if (state.left && (current.width !== state.left.applied.width || current.hidden !== state.left.applied.hidden)) {
    delete state.left; // A manual resize or toggle took ownership.
  }
  const preferred = state.left?.before ?? current;
  const foldAt = Math.max(LEFT_FULL_AT, preferred.width + MIN_TERMINAL + RIGHT_RAIL_AND_SPACING - 48);
  const mode = compact(width, LEFT_HIDDEN_AT, state.leftMode === "hidden") ? "hidden"
    : compact(width, foldAt, state.leftMode === "rail" || state.leftMode === "hidden") ? "rail"
    : "full";

  if (mode !== state.leftMode && !preferred.hidden) {
    const next = { ...preferred };
    if (mode === "hidden") {
      next.hidden = true;
      next.width = current.width;
    } else if (mode === "rail" && preferred.width >= LEFT_RAIL_BELOW) {
      next.width = railWidth;
    }
    if (next.width !== current.width) actions.push(["layout.resize", { id: "sidebar", px: next.width }]);
    if (next.hidden !== current.hidden) actions.push([next.hidden ? "layout.hide" : "layout.show", { id: "sidebar" }]);
    if (next.width !== preferred.width || next.hidden !== preferred.hidden) state.left = { before: preferred, applied: next };
    else delete state.left;
  }
  state.leftMode = mode;

  if (state.rightHidden && !panel.hidden) delete state.rightHidden;
  const rightAt = (preferred.hidden ? 0 : preferred.width) + (panel.size?.px ?? 320) + MIN_TERMINAL + RIGHT_RAIL_AND_SPACING;
  const rightNarrow = compact(width, rightAt, state.rightNarrow);
  if (rightNarrow !== state.rightNarrow) {
    if (rightNarrow && !panel.hidden) {
      actions.push(["layout.hide", { id: "panel" }]);
      state.rightHidden = true;
    } else if (!rightNarrow && state.rightHidden) {
      actions.push(["layout.show", { id: "panel" }]);
      delete state.rightHidden;
    }
    state.rightNarrow = rightNarrow;
  }
  return { state, actions };
}
