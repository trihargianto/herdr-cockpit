// A pane id seen for the first time is a new pane: its header fades in. Switching tabs doesn't.
const known = new Set();
export function isNewPane(paneIds, id) {
  if (known.size === 0) paneIds.forEach((p) => known.add(p));
  if (known.has(id)) return false;
  known.add(id);
  return true;
}
