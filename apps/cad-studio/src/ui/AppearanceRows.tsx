import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { InstanceLookRow } from '../state/useInstanceLooks';
import { buildPrefixSums, computeVirtualWindowFromPrefix, VIRTUALIZATION_THRESHOLD } from './useVirtualWindow';

interface Props {
  rows: readonly InstanceLookRow[];
  renderRow(row: InstanceLookRow): ReactNode;
  details?: boolean;
}

export function AppearanceRows(props: Props) {
  if (props.rows.length <= VIRTUALIZATION_THRESHOLD) return props.rows.map(props.renderRow);
  return <WindowedRows {...props} />;
}

function WindowedRows({ rows, renderRow, details }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 420 });
  const [sizes, setSizes] = useState(() => ({ width: 0, heights: new Map<string, number>() }));
  const [focusKey, setFocusKey] = useState<string>();
  const offsets = useMemo(() => buildPrefixSums(rows.map(row =>
    sizes.heights.get(row.key) ?? (details ? 124 : 88))), [rows, sizes, details]);
  const { startIndex, endIndex } = computeVirtualWindowFromPrefix(offsets, viewport.top, viewport.height);

  // Measure the controls at their actual width. A resize can change wrapping even in a previously visited row.
  useLayoutEffect(() => {
    const el = list.current!;
    const measure = () => {
      const width = el.clientWidth;
      const heights = Array.from(el.querySelectorAll<HTMLElement>(':scope > [data-body-key]'),
        item => [item.dataset.bodyKey!, item.getBoundingClientRect().height] as const);
      setSizes(prev => {
        const sameWidth = prev.width === width;
        if (sameWidth && heights.every(([key, height]) => prev.heights.get(key) === height)) return prev;
        const next = new Map(sameWidth ? prev.heights : []);
        for (const [key, height] of heights) next.set(key, height);
        return { width, heights: next };
      });
      const height = el.clientHeight, top = el.scrollTop;
      setViewport(prev => prev.height === height && prev.top === top ? prev : { height, top });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of el.children) if (child.hasAttribute('data-body-key')) observer.observe(child);
    return () => observer.disconnect();
  }, [rows, startIndex, endIndex, focusKey]);

  // Keep the active input and both Tab destinations mounted when a pointer scrolls the window away.
  // Native Tab enters at the first body. Shift+Tab from the following control enters at the last.
  const indices = new Set<number>([0, rows.length - 1]);
  for (let i = startIndex; i < endIndex; i++) indices.add(i);
  const focused = focusKey === undefined ? -1 : rows.findIndex(row => row.key === focusKey);
  if (focused >= 0) {
    for (let i = Math.max(0, focused - 1); i <= Math.min(rows.length - 1, focused + 1); i++) indices.add(i);
  }
  const children: ReactNode[] = [];
  let bottom = 0;
  for (const i of [...indices].sort((a, b) => a - b)) {
    const row = rows[i];
    if (offsets[i] > bottom) children.push(<div key={'gap:' + i} aria-hidden style={{ height: offsets[i] - bottom }} />);
    children.push(<div key={'body:' + row.key} data-body-key={row.key} className={details ? 'pb-0.5' : 'pb-1'}>{renderRow(row)}</div>);
    bottom = offsets[i + 1];
  }
  return <div ref={list} className="min-w-0 max-h-[42vh] overflow-y-auto"
    onScroll={event => { const el = event.currentTarget; setViewport({ top: el.scrollTop, height: el.clientHeight }); }}
    onFocus={event => setFocusKey(event.target.closest<HTMLElement>('[data-body-key]')?.dataset.bodyKey)}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusKey(undefined); }}>
    {children}
    <div aria-hidden style={{ height: offsets[rows.length] - bottom }} />
  </div>;
}
