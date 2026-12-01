import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

export const VIRTUALIZATION_THRESHOLD = 80;
export const OUTLINER_ROW_HEIGHT_PX = 26;
export const HISTORY_CHIP_STRIDE_PX = 32; // 28px width + 4px gap
const DEFAULT_VIEWPORT_HEIGHT_PX = 640;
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

/**
 * Pure prefix-sum variable-height virtualization range calculator.
 * Shared by live scroll containers and headless SSR unit tests.
 */
export function computeVirtualWindow(
  heights: readonly number[],
  scrollOffsetPx: number,
  viewportSpanPx: number,
  overscanPx = VERTICAL_OVERSCAN_PX,
): VirtualWindowRange {
  const count = heights.length;
  if (count === 0) {
    return { startIndex: 0, endIndex: 0, topSpacerPx: 0, bottomSpacerPx: 0, totalPx: 0 };
  }
  const viewSpan = Math.max(OUTLINER_ROW_HEIGHT_PX, viewportSpanPx);
  const startTarget = Math.max(0, scrollOffsetPx - overscanPx);
  const endTarget = Math.max(viewSpan, scrollOffsetPx + viewSpan + overscanPx);

  let y = 0;
  let startIndex = count;
  let topSpacerPx = 0;
  let endIndex = count;
  let endPx = 0;

  for (let i = 0; i < count; i++) {
    const h = heights[i];
    const nextY = y + h;
    if (startIndex === count && nextY > startTarget) {
      startIndex = i;
      topSpacerPx = y;
    }
    if (nextY >= endTarget && endIndex === count) {
      endIndex = i + 1;
      endPx = nextY;
    }
    y = nextY;
  }

  const totalPx = y;
  if (startIndex === count) {
    startIndex = Math.max(0, count - 1);
    topSpacerPx = Math.max(0, totalPx - heights[startIndex]);
  }
  if (endIndex === count) {
    endPx = totalPx;
  }
  if (endIndex < startIndex) {
    endIndex = startIndex;
    endPx = topSpacerPx;
  }
  return {
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx: Math.max(0, totalPx - endPx),
    totalPx,
  };
}

/** Fixed-stride horizontal range calculator for expanded FeatureHistoryBar chips. */
export function computeHorizontalChipWindow(
  totalCount: number,
  stridePx: number,
  scrollLeftPx: number,
  viewportWidthPx: number,
  overscanPx = HORIZONTAL_OVERSCAN_PX,
): { startIndex: number; endIndex: number; leftSpacerPx: number; rightSpacerPx: number } {
  if (totalCount <= 0) return { startIndex: 0, endIndex: 0, leftSpacerPx: 0, rightSpacerPx: 0 };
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

/** Track scroll position within the nearest scrollable browser panel container (.outliner / .left-tree-panel / .dock-body). */
export function useContainerVirtualWindow(enabled: boolean, heights: readonly number[]): {
  anchorRef: RefObject<HTMLDivElement | null>;
  range: VirtualWindowRange;
} {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ scrollTop: 0, height: DEFAULT_VIEWPORT_HEIGHT_PX });

  useLayoutEffect(() => {
    if (!enabled) return;
    const anchor = anchorRef.current;
    if (!anchor) return;
    const scroller = anchor.closest<HTMLElement>('.outliner, .left-tree-panel, .dock-body') ?? anchor.parentElement;
    if (!scroller) return;

    const update = () => {
      const anchorRect = anchor.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      const relativeAnchorTop = anchorRect.top - scrollerRect.top + scroller.scrollTop;
      const localScrollTop = Math.max(0, scroller.scrollTop - relativeAnchorTop);
      const height = scroller.clientHeight > 0 ? scroller.clientHeight : DEFAULT_VIEWPORT_HEIGHT_PX;
      setViewport(prev => (
        Math.abs(prev.scrollTop - localScrollTop) < OUTLINER_ROW_HEIGHT_PX
        && Math.abs(prev.height - height) < 8
          ? prev
          : { scrollTop: localScrollTop, height }
      ));
    };

    update();
    scroller.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    observer?.observe(scroller);
    return () => {
      scroller.removeEventListener('scroll', update);
      observer?.disconnect();
    };
  }, [enabled, heights.length]);

  const range = enabled
    ? computeVirtualWindow(heights, viewport.scrollTop, viewport.height)
    : { startIndex: 0, endIndex: heights.length, topSpacerPx: 0, bottomSpacerPx: 0, totalPx: 0 };

  return { anchorRef, range };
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
