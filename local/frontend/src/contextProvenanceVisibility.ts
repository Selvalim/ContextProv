export interface ContextHorizontalSpan {
  x: number;
  width: number;
}

/** Complement the union of card cutouts, retaining the existing 0.75 px gap. */
export function contextDetailVisibleSpans(
  left: number,
  right: number,
  cards: readonly ContextHorizontalSpan[],
): ContextHorizontalSpan[] {
  const cutouts = cards.map(({ x, width }) => ({
    left: Math.max(left, x - 0.75),
    right: Math.min(right, x + width + 0.75),
  })).filter((span) => span.right > span.left).sort((a, b) => a.left - b.left);
  const visible: ContextHorizontalSpan[] = [];
  let cursor = left;
  for (const cutout of cutouts) {
    if (cutout.left > cursor) visible.push({ x: cursor, width: cutout.left - cursor });
    cursor = Math.max(cursor, cutout.right);
  }
  if (cursor < right) visible.push({ x: cursor, width: right - cursor });
  return visible;
}

/** Keep boundary-crossing geometry, including its stroke, for SVG clipping. */
export function contextDetailIntersectsVisibleSpan(
  spans: readonly ContextHorizontalSpan[],
  left: number,
  right: number,
  strokePadding: number,
) {
  return spans.some((span) => right + strokePadding >= span.x &&
    left - strokePadding <= span.x + span.width);
}
