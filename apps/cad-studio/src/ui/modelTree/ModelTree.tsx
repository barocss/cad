import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { RevealTreeHandle } from '../../app/useBodyBrowserReveal';
import { revealBodyRow } from '../../app/bodyBrowserReveal';
import { buildPrefixSums, computeVirtualWindowFromPrefix, scrollTopToRevealRow, VIRTUALIZATION_THRESHOLD } from '../useVirtualWindow';
import { modelTreeIndex, parentRowIndex, type ModelTreeRow } from './modelTreeModel';

/**
 * The Model tree's single virtualizer: one flat row list (modelTreeModel.ts), one window, one scroller.
 *
 * - Window math: prefix sums of row heights + binary search (O(log n) per scroll), rAF-throttled scroll handling and a
 *   ResizeObserver for the viewport height. A re-render happens only when the rendered index range changes.
 * - Heights: each kind starts from its estimate; mounted rows are measured after layout and the measured height of a
 *   kind becomes the estimate for all its unmounted rows (so the panel's 4px row gap, fonts, etc. are learned once).
 * - Rows outside the window that must stay mounted (an open rename input) are "pinned" and rendered in order.
 * - The scroller is the nearest overflow-y:auto/scroll ancestor (`.left-nav-scroll` in the Studio, `.outliner` when
 *   floating), not merely the closest panel class.
 * - Keyboard: role="tree" with treeitem rows (aria-level/-expanded/-setsize/-posinset), Up/Down/Home/End/Left/Right
 *   across the whole list, scrolling and focusing rows that were not mounted.
 * - A handle lets "Show selection in Tree" bring an unmounted row into the window by key before focusing it.
 */

interface ModelTreeProps {
  rows: readonly ModelTreeRow[];
  renderRow(row: ModelTreeRow, index: number): ReactNode;
  label: string;
  /** Keys that stay mounted outside the window (an open inline editor). */
  pinnedKeys?: readonly string[];
  /** Whether a row can expand when the model did not decide (bodies decide from their step count at render). */
  expandableOf?(row: ModelTreeRow): boolean | undefined;
  /** Expand (true) or collapse (false) a row from the keyboard; false when it cannot. */
  onExpand?(row: ModelTreeRow, expand: boolean): boolean;
  handleRef?(handle: RevealTreeHandle | null): void;
  /** Rows above which the window applies (all rows render at or below it). */
  threshold?: number;
  /** Viewport height assumed before the scroller is measured (SSR, first render). */
  initialViewportPx?: number;
}

const DEFAULT_VIEWPORT_PX = 640;

/** Nearest scrolling ancestor; the known panel containers as a fallback (e.g. before CSS applies). */
export function findTreeScroller(element: HTMLElement): HTMLElement | null {
  const view = element.ownerDocument.defaultView;
  for (let node = element.parentElement; node && node !== element.ownerDocument.body; node = node.parentElement) {
    if (view && /(auto|scroll)/.test(view.getComputedStyle(node).overflowY)) return node;
  }
  return element.closest<HTMLElement>('.left-nav-scroll, .outliner, .dock-body');
}

function focusTarget(item: HTMLElement): HTMLElement {
  if (item.dataset.treeKind === 'head') return item;
  return item.querySelector<HTMLElement>('button.ol:not(:disabled), input.ol-name-edit')
    ?? item.querySelector<HTMLElement>('button:not(:disabled), input')
    ?? item;
}

export function ModelTree({ rows, renderRow, label, pinnedKeys, expandableOf, onExpand, handleRef, threshold = VIRTUALIZATION_THRESHOLD, initialViewportPx = DEFAULT_VIEWPORT_PX }: ModelTreeProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const virtualized = rows.length > threshold;
  const keys = useMemo(() => modelTreeIndex(rows), [rows]);

  // Measured heights: per row key, and per kind (the estimate for unmounted rows of that kind).
  const measured = useRef(new Map<string, number>());
  const kindHeights = useRef(new Map<string, number>());
  const [measureVersion, setMeasureVersion] = useState(0);
  const offsets = useMemo(() => {
    const heights = new Float64Array(rows.length);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      heights[i] = measured.current.get(row.key) ?? kindHeights.current.get(row.data.kind + ':' + row.level) ?? row.height;
    }
    return buildPrefixSums(heights);
    // measureVersion invalidates after measurement changed the maps.
  }, [rows, measureVersion]);

  const [viewport, setViewport] = useState({ scrollTop: 0, height: initialViewportPx });
  const range = virtualized
    ? computeVirtualWindowFromPrefix(offsets, viewport.scrollTop, viewport.height)
    : { startIndex: 0, endIndex: rows.length, topSpacerPx: 0, bottomSpacerPx: 0, totalPx: offsets[rows.length] };

  const latest = useRef({ rows, keys, offsets, range, virtualized });
  useLayoutEffect(() => { latest.current = { rows, keys, offsets, range, virtualized }; });

  /** The list's top inside the scroller's content box, and the scroller's viewport. */
  const measureViewport = useCallback(() => {
    const container = containerRef.current, scroller = scrollerRef.current;
    if (!container || !scroller) return null;
    const listTop = container.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop + scroller.scrollTop;
    const height = scroller.clientHeight > 0 ? scroller.clientHeight : initialViewportPx;
    return { listTop, scrollTop: Math.max(0, scroller.scrollTop - listTop), height };
  }, [initialViewportPx]);

  /** Re-render only when the window's index range changes (or when forced). */
  const syncViewport = useCallback((force = false) => {
    const next = measureViewport();
    if (!next) return;
    const { offsets: o, range: r, virtualized: v } = latest.current;
    if (!v) return;
    const nextRange = computeVirtualWindowFromPrefix(o, next.scrollTop, next.height);
    if (!force && nextRange.startIndex === r.startIndex && nextRange.endIndex === r.endIndex) return;
    setViewport(prev => (prev.scrollTop === next.scrollTop && prev.height === next.height ? prev : { scrollTop: next.scrollTop, height: next.height }));
  }, [measureViewport]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !virtualized) return;
    const scroller = findTreeScroller(container);
    scrollerRef.current = scroller;
    if (!scroller) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; syncViewport(); });
    };
    syncViewport(true);
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => syncViewport()) : null;
    observer?.observe(scroller);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', onScroll);
      observer?.disconnect();
    };
  }, [virtualized, syncViewport]);

  // Rows changed (expand/collapse, new document): the window may need to move.
  useLayoutEffect(() => { if (virtualized) syncViewport(); }, [rows, offsets, virtualized, syncViewport]);

  // Measure mounted rows after layout; learn per-kind heights for unmounted ones.
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !virtualized) return;
    let changed = false;
    for (const child of container.children) {
      const item = child as HTMLElement, key = item.dataset.treeKey;
      if (!key) continue;
      const h = item.offsetHeight;
      if (!(h > 0)) continue; // panel hidden or not laid out
      const kind = item.dataset.treeKind + ':' + item.getAttribute('aria-level');
      if (!kindHeights.current.has(kind)) {
        kindHeights.current.set(kind, h);
        changed = true;
      }
      // Only store exceptions. Scrolling a fixed-height section never rebuilds its prefix sums.
      const typical = kindHeights.current.get(kind)!;
      if (h === typical) {
        if (measured.current.delete(key)) changed = true;
      } else if (measured.current.get(key) !== h) {
        measured.current.set(key, h);
        changed = true;
      }
    }
    if (changed) setMeasureVersion(v => v + 1);
  });

  /** Scroll so row `index` is inside the viewport and the window covers it. */
  const scrollToIndex = useCallback((index: number) => {
    const { offsets: o, virtualized: v } = latest.current;
    const scroller = scrollerRef.current, view = measureViewport();
    if (scroller && view) {
      const target = scrollTopToRevealRow(o, index, scroller.scrollTop, view.height, view.listTop);
      if (target !== scroller.scrollTop) scroller.scrollTop = target;
    }
    if (!v) return;
    const after = measureViewport();
    // No scroller (detached / not overflowing): move the virtual window itself onto the row.
    const scrollTop = after ? after.scrollTop : Math.max(0, o[index] - DEFAULT_VIEWPORT_PX / 2);
    const height = after ? after.height : viewport.height;
    setViewport(prev => (prev.scrollTop === scrollTop && prev.height === height ? prev : { scrollTop, height }));
  }, [measureViewport, viewport.height]);

  const pendingFocus = useRef<string | null>(null);
  const focusIndex = useCallback((index: number) => {
    const container = containerRef.current, row = latest.current.rows[index];
    if (!container || !row) return;
    const item = container.querySelector<HTMLElement>(`[data-tree-index="${index}"]`);
    if (item) {
      const target = focusTarget(item);
      revealBodyRow(target);
      return;
    }
    pendingFocus.current = row.key;
    scrollToIndex(index);
  }, [scrollToIndex]);

  useLayoutEffect(() => {
    const key = pendingFocus.current, container = containerRef.current;
    if (!key || !container) return;
    const index = keys.get(key);
    const item = index === undefined ? null : container.querySelector<HTMLElement>(`[data-tree-index="${index}"]`);
    if (!item) return;
    pendingFocus.current = null;
    revealBodyRow(focusTarget(item));
  });

  useLayoutEffect(() => {
    if (!handleRef) return;
    handleRef({
      scrollToKey(key) {
        const index = latest.current.keys.get(key);
        if (index === undefined) return false;
        scrollToIndex(index);
        return true;
      },
    });
    return () => handleRef(null);
  }, [handleRef, scrollToIndex]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
    const item = target.closest<HTMLElement>('[data-tree-index]');
    if (!item || !containerRef.current?.contains(item)) return;
    const index = Number(item.dataset.treeIndex), row = rows[index];
    if (!row) return;
    const expandable = row.expandable ?? expandableOf?.(row) ?? false;
    let next = -1;
    switch (event.key) {
      case 'ArrowDown': next = Math.min(rows.length - 1, index + 1); break;
      case 'ArrowUp': next = Math.max(0, index - 1); break;
      case 'Home': next = 0; break;
      case 'End': next = rows.length - 1; break;
      case 'ArrowRight':
        if (expandable && !row.expanded) { if (onExpand?.(row, true)) next = index; }
        else if (row.expanded && rows[index + 1]?.parentKey === row.key) next = index + 1;
        else next = index;
        break;
      case 'ArrowLeft':
        if (expandable && row.expanded && row.data.kind !== 'head' && onExpand?.(row, false)) next = index;
        else next = parentRowIndex(rows, index, keys);
        if (next < 0) next = index;
        break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (next !== index || document.activeElement !== focusTarget(item)) focusIndex(next);
  };

  // Rendered indices: the window plus pinned rows outside it, in order.
  const indices: number[] = [];
  for (let i = range.startIndex; i < range.endIndex; i++) indices.push(i);
  if (virtualized && pinnedKeys?.length) {
    for (const key of pinnedKeys) {
      const i = keys.get(key);
      if (i !== undefined && (i < range.startIndex || i >= range.endIndex)) indices.push(i);
    }
    indices.sort((a, b) => a - b);
  }

  const children: ReactNode[] = [];
  let bottom = 0;
  for (const i of indices) {
    const row = rows[i];
    if (virtualized && offsets[i] > bottom) children.push(<div key={`gap:${i}`} aria-hidden="true" data-tree-spacer="" style={{ height: offsets[i] - bottom, flex: 'none' }} />);
    const expandable = row.expandable ?? expandableOf?.(row);
    const expanded = row.data.kind === 'head' ? true : expandable ? !!row.expanded : undefined;
    children.push(<div key={row.key} role="treeitem" className="model-tree-item" aria-level={row.level} aria-expanded={expanded}
      aria-setsize={row.setSize} aria-posinset={row.posInSet} data-tree-key={row.key} data-tree-kind={row.data.kind} data-tree-index={i}
      tabIndex={-1}>
      {renderRow(row, i)}
    </div>);
    bottom = offsets[i + 1];
  }
  if (virtualized && offsets[rows.length] > bottom) children.push(<div key="gap:end" aria-hidden="true" data-tree-spacer="" style={{ height: offsets[rows.length] - bottom, flex: 'none' }} />);

  return <div ref={containerRef} role="tree" aria-label={label} className="model-tree" data-virtual-list="model-tree" data-virtual-total={rows.length}
    data-virtualized={virtualized ? 'true' : undefined} onKeyDown={onKeyDown}>
    {children}
  </div>;
}
