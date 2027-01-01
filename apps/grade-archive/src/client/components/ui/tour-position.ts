type Size = { width: number; height: number };
type Box = Size & { left: number; top: number };
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(x, max));

// Keep Next in one place while the preview scrolls to the relevant control.
export function placeTour(anchor: Box, card: Size, viewport: Size) {
  const { width, height } = viewport;
  const top = Math.min(height - card.height - (height < 340 ? 6 : 14), Math.max(height * .56, anchor.height + 86));
  const left = (width - card.width) / 2;
  const gap = clamp(height * .14, 36, 122);
  // In a short window the page header alone may take up most of the preview.
  const shift = Math.max(0, anchor.top + anchor.height + gap - top);
  const ring = { left: anchor.left - 4, top: anchor.top - shift - 4, width: anchor.width + 8, height: anchor.height + 8 };
  const x = anchor.left + anchor.width / 2, ty = ring.top + ring.height + 9;
  const sy = top - 6, mid = (sy + ty) / 2;
  const bend = clamp(sy - ty, 18, 90);
  const sx = clamp(x + (x < width / 2 ? bend : -bend), left + 32, left + card.width - 32);
  return { ring, shift, card: { left, top },
    curve: `M${sx} ${sy} C${sx} ${mid} ${x} ${mid} ${x} ${ty}`,
    head: `translate(${x} ${ty}) rotate(90)` };
}
