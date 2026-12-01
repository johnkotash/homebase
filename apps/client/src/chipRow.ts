/**
 * Pure helpers for ChipRow (components/ChipRow.tsx): when the row overflows, which edges have more to show,
 * and where a ‹ › press or a wheel turn moves it. Tested in test/chipRow.test.ts.
 */
export interface Edges { overflow: boolean; left: boolean; right: boolean }

/** 2 px of slack, so rounding never leaves an arrow on after the row reaches its end. */
export function edges(x: number, viewWidth: number, contentWidth: number): Edges {
  const max = Math.max(0, contentWidth - viewWidth);
  const overflow = max > 2;
  return { overflow, left: overflow && x > 2, right: overflow && x < max - 2 };
}

/** A ‹ › press moves most of a view's width, so the chip at the edge stays in sight. */
export function pageTarget(x: number, viewWidth: number, contentWidth: number, dir: 1 | -1): number {
  const max = Math.max(0, contentWidth - viewWidth);
  return Math.min(max, Math.max(0, x + dir * Math.max(80, viewWidth * 0.7)));
}

/** A vertical wheel turns into sideways movement; a trackpad's own sideways movement is used as is. */
export function wheelDelta(deltaX: number, deltaY: number): number {
  return Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY;
}

/** A press that moved further than this is a drag, and does not also tap the chip under it. */
export const DRAG_SLOP = 5;
