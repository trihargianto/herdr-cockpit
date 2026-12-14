// Agent status lines are near the bottom of the screen. Older readings can
// still be visible above them, so prefer the newest line that reports context.
export function parseContext(text) {
  const lines = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").split("\n")
    .filter((line) => line.trim()).slice(-12).reverse();
  for (const line of lines) {
    const used = line.match(/\bctx\s+(\d{1,3}(?:\.\d+)?)%/i)
      ?? line.match(/\bcontext\s+(\d{1,3}(?:\.\d+)?)%\s+used\b/i)
      ?? line.match(/\bcontext\s+[█▓▒░]{3,}\s*(\d{1,3})%/i)
      ?? line.match(/(\d{1,3}(?:\.\d+)?)%\/\d+(?:\.\d+)?[km]\b/i);
    if (used) return Math.min(100, Math.round(Number(used[1])));
    const left = line.match(/(?:\bcontext left until auto-compact:\s*(\d{1,3})%|(\d{1,3})% context left\b)/i);
    if (left) return Math.max(0, 100 - Number(left[1] ?? left[2]));
  }
  return null;
}
