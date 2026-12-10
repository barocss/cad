import { useLayoutEffect, useState, type RefObject } from 'react';

export const VIRTUALIZATION_THRESHOLD = 80;
export const OUTLINER_ROW_HEIGHT_PX = 26;
export const HISTORY_CHIP_STRIDE_PX = 32; // 28px width + 4px gap
const DEFAULT_VIEWPORT_WIDTH_PX = 1024;
const VERTICAL_OVERSCAN_PX = 208;
const HORIZONTAL_OVERSCAN_PX = 256;

export interface VirtualWindowRange {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly topSpacerPx: number;
  readonly bottomSpacerPx: number;
  readonly totalPx: number;
}

/** Prefix sums of row heights: offsets[i] is the top of row i, offsets[n] the total height. O(n), done once per height change. */
export function buildPrefixSums(heights: ArrayLike<number>): Float64Array {
  const offsets = new Float64Array(heights.length + 1);
  for (let i = 0; i < heights.length; i++) offsets[i + 1] = offsets[i] + heights[i];
  return offsets;
}

/** First row index i in [0, n) whose bottom edge offsets[i + 1] is > y (strict) or >= y; n when none. O(log n). */
function firstRowEndingAfter(offsets: Float64Array, y: number, inclusive: boolean): number {
  let lo = 0, hi = offsets.length - 1; // rows 0..n-1, answer in [0, n]
  while (lo < hi) {
    const mid = (lo + hi) >>> 1, bottom = offsets[mid + 1];
    if (inclusive ? bottom >= y : bottom > y) hi = mid; else lo = mid + 1;
  }
  return lo;
}

/** The row under vertical offset y (clamped to [0, n - 1]); -1 for an empty list. O(log n). */
export function rowIndexAtOffset(offsets: Float64Array, y: number): number {
  const count = offsets.length - 1;
  if (count <= 0) return -1;
  return Math.min(count - 1, firstRowEndingAfter(offsets, y, false));
}

/**
 * Variable-height virtualization range from prefix sums: two binary searches, O(log n) per scroll update.
 * Same results as computeVirtualWindowLinear for the same heights.
 */
const EMPTY_VIRTUAL_WINDOW: VirtualWindowRange = {
  startIndex: 0,
  endIndex: 0,
  topSpacerPx: 0,
  bottomSpacerPx: 0,
  totalPx: 0,
};

const EMPTY_HORIZONTAL_WINDOW = {
  startIndex: 0,
  endIndex: 0,
  leftSpacerPx: 0,
  rightSpacerPx: 0,
} as const;

export function computeVirtualWindowFromPrefix(
  offsets: Float64Array,
  scrollOffsetPx: number,
  viewportSpanPx: number,
  overscanPx = VERTICAL_OVERSCAN_PX,
): VirtualWindowRange {
  const count = offsets.length - 1;
  if (count <= 0) return EMPTY_VIRTUAL_WINDOW;
  const viewSpan = Math.max(OUTLINER_ROW_HEIGHT_PX, viewportSpanPx);
  const startTarget = Math.max(0, scrollOffsetPx - overscanPx);
  const endTarget = Math.max(viewSpan, scrollOffsetPx + viewSpan + overscanPx);
  const totalPx = offsets[count];
  const startIndex = rowIndexAtOffset(offsets, startTarget);
  const topSpacerPx = offsets[startIndex];
  const found = firstRowEndingAfter(offsets, endTarget, true);
  let endIndex = found === count ? count : found + 1;
  let endPx = found === count ? totalPx : offsets[endIndex];
  if (endIndex < startIndex) {
    endIndex = startIndex;
    endPx = topSpacerPx;
  }
  return { startIndex, endIndex, topSpacerPx, bottomSpacerPx: Math.max(0, totalPx - endPx), totalPx };
}

/**
 * Pure variable-height virtualization range calculator (prefix sums + binary search).
 * Shared by live scroll containers and headless SSR unit tests.
 */
export function computeVirtualWindow(
  heights: readonly number[],
  scrollOffsetPx: number,
  viewportSpanPx: number,
  overscanPx = VERTICAL_OVERSCAN_PX,
): VirtualWindowRange {
  return computeVirtualWindowFromPrefix(buildPrefixSums(heights), scrollOffsetPx, viewportSpanPx, overscanPx);
}

/**
 * The scroll offset that brings row `index` fully into a viewport of `viewportPx` currently at `scrollTopPx`
 * ("nearest" alignment: unchanged when already visible, else aligned to the closer edge). Offsets are relative to the
 * list's top; `listTopPx` is the list's offset inside the scroller.
 */
export function scrollTopToRevealRow(offsets: Float64Array, index: number, scrollTopPx: number, viewportPx: number, listTopPx = 0): number {
  const count = offsets.length - 1;
  if (index < 0 || index >= count) return scrollTopPx;
  const top = listTopPx + offsets[index], bottom = listTopPx + offsets[index + 1];
  if (top >= scrollTopPx && bottom <= scrollTopPx + viewportPx) return scrollTopPx;
  if (top < scrollTopPx || bottom - top > viewportPx) return Math.max(0, top);
  return Math.max(0, bottom - viewportPx);
}

/**
 * Browsers cap element heights (Chrome ~33.5M px, Firefox ~17.9M px). The tree's total height must stay well below the
 * smallest cap: 50,000 rows × 26 px = 1.3M px. Exported for the guard test.
 */
export const MAX_SAFE_SCROLL_HEIGHT_PX = 10_000_000;

/** Fixed-stride horizontal range calculator for expanded FeatureHistoryBar chips. */
export function computeHorizontalChipWindow(
  totalCount: number,
  stridePx: number,
  scrollLeftPx: number,
  viewportWidthPx: number,
  overscanPx = HORIZONTAL_OVERSCAN_PX,
): { startIndex: number; endIndex: number; leftSpacerPx: number; rightSpacerPx: number } {
  if (totalCount <= 0) return EMPTY_HORIZONTAL_WINDOW;
  const span = Math.max(stridePx, viewportWidthPx);
  const startIndex = Math.max(0, Math.floor((scrollLeftPx - overscanPx) / stridePx));
  const endIndex = Math.min(totalCount, Math.ceil((scrollLeftPx + span + overscanPx) / stridePx));
  return {
    startIndex,
    endIndex,
    leftSpacerPx: startIndex * stridePx,
    rightSpacerPx: Math.max(0, (totalCount - endIndex) * stridePx),
  };
}

/** Track horizontal scroll offset on the history bar when showing > VIRTUALIZATION_THRESHOLD expanded chips. */
export function useHorizontalVirtualWindow(
  barRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  totalCount: number,
  stridePx = HISTORY_CHIP_STRIDE_PX,
) {
  const [scroll, setScroll] = useState({ left: 0, width: DEFAULT_VIEWPORT_WIDTH_PX });

  useLayoutEffect(() => {
    if (!enabled) return;
    const el = barRef.current;
    if (!el) return;
    const update = () => {
      const left = el.scrollLeft;
      const width = el.clientWidth > 0 ? el.clientWidth : DEFAULT_VIEWPORT_WIDTH_PX;
      setScroll(prev => (
        Math.abs(prev.left - left) < stridePx && Math.abs(prev.width - width) < 8
          ? prev
          : { left, width }
      ));
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    observer?.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      observer?.disconnect();
    };
  }, [barRef, enabled, totalCount, stridePx]);

  return enabled
    ? computeHorizontalChipWindow(totalCount, stridePx, scroll.left, scroll.width)
    : { startIndex: 0, endIndex: totalCount, leftSpacerPx: 0, rightSpacerPx: 0 };
}
