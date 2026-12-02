import { useMemo, type Dispatch, type SetStateAction, type RefObject, type MouseEvent, type MouseEventHandler, type PointerEventHandler, type SyntheticEvent } from 'react';
import { featureLabel, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { Selection } from '@barocss/cad-model/app/commands';
import { iconFor } from './featureIcon';
import { Icon } from './atoms';
import { HISTORY_CHIP_STRIDE_PX, useHorizontalVirtualWindow, VIRTUALIZATION_THRESHOLD } from './useVirtualWindow';
export type HistoryMenuTarget = { at: { x: number; y: number }; index: number; focus?: HTMLElement | null; opener: HTMLButtonElement };
/** A busy bar's clicks stop at the bar: it stays hit-testable, so they reach neither its steps nor the viewport under it (not `inert`, which lets them through). */
function swallow(e: SyntheticEvent) { e.preventDefault(); e.stopPropagation(); }
interface FeatureHistoryBarProps {
  /** A command runs or a sketch is open: the bar is shown dimmed and takes no input (roadmap 21). */
  busy?: boolean;
  doc: StudioDoc;
  selection: Selection;
  editNode: number | null;
  highlightedNodeIndices?: readonly number[];
  marker: number | null;
  source: { innerSteps: ReadonlySet<number>; freeSketches: readonly number[] };
  layout: { historyBar: RefObject<HTMLDivElement | null>; historyRows: boolean; setHistoryRows: Dispatch<SetStateAction<boolean>>; historyLabels: boolean; setHistoryLabels: Dispatch<SetStateAction<boolean>>; historyHidden: number };
  actions: { pickProfile(index: number, additive: boolean): void; openHistorySketch(index: number, opener: HTMLButtonElement): void; setMarker(marker: number | null): void; setHistoryMenu(target: HistoryMenuTarget): void; openHistoryFeature: MouseEventHandler<HTMLButtonElement>; rememberFocus: PointerEventHandler<HTMLButtonElement>; takeFocus(event: MouseEvent<HTMLButtonElement>): HTMLElement | null };
}
export function FeatureHistoryBar({ busy = false, doc, selection, editNode, highlightedNodeIndices, marker, source, layout, actions }: FeatureHistoryBarProps) {
  const { innerSteps, freeSketches } = source;
  const { historyBar, historyRows, setHistoryRows, historyLabels, setHistoryLabels, historyHidden } = layout;
  const { pickProfile, openHistorySketch, setMarker, setHistoryMenu, openHistoryFeature, rememberFocus, takeFocus } = actions;
  const totalNodes = doc.nodes.length, markerAt = marker ?? totalNodes;
  const freeSketchSet = useMemo(() => new Set(freeSketches), [freeSketches]);
  const selectedSketchSet = useMemo(() => new Set(selection.sketches ?? []), [selection.sketches]);
  const readerNodeSet = useMemo(() => new Set(highlightedNodeIndices ?? []), [highlightedNodeIndices]);
  const visibleNodeIndices = useMemo(() => {
    const indices: number[] = [];
    for (let i = 0; i < doc.nodes.length; i++) {
      if (innerSteps.has(i)) continue;
      const n = doc.nodes[i];
      if ((n.kind === 'sketch' || n.kind === 'driven-sketch') && !freeSketchSet.has(i)) continue;
      indices.push(i);
    }
    return indices;
  }, [doc.nodes, innerSteps, freeSketchSet]);

  const virtualExpanded = visibleNodeIndices.length > VIRTUALIZATION_THRESHOLD && historyRows && !historyLabels;
  const virtualCollapsed = visibleNodeIndices.length > VIRTUALIZATION_THRESHOLD && !historyRows;
  const collapsedRenderLimit = VIRTUALIZATION_THRESHOLD;
  const hWindow = useHorizontalVirtualWindow(historyBar, virtualExpanded, visibleNodeIndices.length, HISTORY_CHIP_STRIDE_PX);

  const renderChip = (i: number) => {
    const n = doc.nodes[i];
    const isReader = readerNodeSet.has(i);
    if (n.kind === 'rounded-rectangle-inset') {
      return (
        <button key={i} data-node-index={i} data-param-reader={isReader ? 'true' : undefined} type="button" aria-label={featureLabel(n, i, doc.nodes)} className={'hs sketch' + (i >= markerAt ? ' rolled' : '') + (isReader ? ' param-reader-highlight' : '')}
          title={featureLabel(n, i, doc.nodes)} onDoubleClick={() => setMarker(i + 1 >= totalNodes ? null : i + 1)}>
          <Icon name="cad-sketch" small />{historyLabels && <span className="hs-label">{featureLabel(n, i, doc.nodes)}</span>}
        </button>
      );
    }
    if (n.kind === 'sketch' || n.kind === 'driven-sketch') {
      return (
        // A finished sketch no feature uses yet: click picks it as a profile (Shift adds) and opens its editor.
        <button key={i} data-node-index={i} data-param-reader={isReader ? 'true' : undefined} aria-label={featureLabel(n, i, doc.nodes)} className={'hs sketch' + (i >= markerAt ? ' rolled' : '') + (selectedSketchSet.has(i) ? ' picked' : '') + (editNode === i ? ' edit' : '') + (isReader ? ' param-reader-highlight' : '')} title={`${featureLabel(n, i, doc.nodes)} · click to pick it as a profile (Shift: add) · double-click to roll back here`}
          onPointerDown={rememberFocus} onClick={e => { pickProfile(i, e.shiftKey); openHistorySketch(i, e.currentTarget); }} onDoubleClick={() => setMarker(i + 1 >= totalNodes ? null : i + 1)}
          onContextMenu={e => { e.preventDefault(); setHistoryMenu({ at: { x: e.clientX, y: e.clientY }, index: i, focus: takeFocus(e), opener: e.currentTarget }); }}>
          <Icon name="cad-sketch" small />{historyLabels && <span className="hs-label">{featureLabel(n, i, doc.nodes)}</span>}</button>
      );
    }
    return (
      <button key={i} data-node-index={i} data-param-reader={isReader ? 'true' : undefined} aria-label={featureLabel(n, i, doc.nodes)} className={'hs' + (i >= markerAt ? ' rolled' : '') + (editNode === i ? ' edit' : '') + (isReader ? ' param-reader-highlight' : '') + (n.suppressed ? ' suppressed' : '') + (n.rematched || n.held ? ' rematched' : '')} title={`${featureLabel(n, i, doc.nodes)}${n.held ? ` (held: ${n.held})` : n.suppressed ? ' (suppressed)' : ''}${n.rematched ? ` · matched again: ${Object.entries(n.rematched).map(([now, was]) => `${was} → ${now}`).join(', ')}` : ''} · click to edit · double-click to roll back here`}
        onPointerDown={rememberFocus} onClick={openHistoryFeature} onDoubleClick={() => setMarker(i + 1 >= totalNodes ? null : i + 1)}
        onContextMenu={e => { e.preventDefault(); setHistoryMenu({ at: { x: e.clientX, y: e.clientY }, index: i, focus: takeFocus(e), opener: e.currentTarget }); }}>
        <Icon name={iconFor(n)} small />{historyLabels && <span className="hs-label">{featureLabel(n, i, doc.nodes)}</span>}</button>
    );
  };

  let chipElements;
  if (virtualExpanded) {
    chipElements = (
      <>
        {hWindow.leftSpacerPx > 0 && <span aria-hidden="true" style={{ flex: 'none', width: hWindow.leftSpacerPx }} />}
        {visibleNodeIndices.slice(hWindow.startIndex, hWindow.endIndex).map(renderChip)}
        {hWindow.rightSpacerPx > 0 && <span aria-hidden="true" style={{ flex: 'none', width: hWindow.rightSpacerPx }} />}
      </>
    );
  } else if (virtualCollapsed) {
    chipElements = visibleNodeIndices.slice(0, collapsedRenderLimit).map(renderChip);
  } else {
    chipElements = visibleNodeIndices.map(renderChip);
  }

  const displayedHidden = virtualCollapsed
    ? Math.max(historyHidden, Math.max(0, visibleNodeIndices.length - collapsedRenderLimit))
    : historyHidden;

  return <div className={'history' + (historyRows ? ' expanded' : '') + (historyLabels ? ' show-labels' : '') + (busy ? ' busy' : '')} role="group" aria-label="History" ref={historyBar}
        data-virtual-chips-total={virtualCollapsed ? visibleNodeIndices.length : undefined}
        aria-disabled={busy || undefined} title={busy ? 'Finish or cancel the command or sketch to use the History' : undefined}
        onClickCapture={busy ? swallow : undefined} onDoubleClickCapture={busy ? swallow : undefined} onContextMenuCapture={busy ? swallow : undefined}>
        <button className="history-labels" aria-label="Show history step names" aria-pressed={historyLabels} title={historyLabels ? 'Hide step names' : 'Show step names'} onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') e.stopPropagation(); }} onClick={() => setHistoryLabels(shown => !shown)}><Icon name="short_text" small /></button>
        {chipElements}
        {(displayedHidden > 0 || historyRows) && <button className="hs-more" aria-label={historyRows ? 'Fewer history steps' : `${displayedHidden} more history steps`} aria-expanded={historyRows}
          title={historyRows ? 'Show fewer steps' : 'Show every step'} onClick={() => setHistoryRows(o => !o)}>{historyRows ? 'Less' : '+' + displayedHidden}</button>}
        <button className="marker" aria-label="Roll forward to the end" title="Rollback marker · click to roll forward" onClick={() => setMarker(null)} />
        {marker !== null && <span className="muted">rolled back · {totalNodes - markerAt} hidden</span>}
      </div>;
}
