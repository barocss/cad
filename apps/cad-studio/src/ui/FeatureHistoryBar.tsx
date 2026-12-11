import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type MouseEvent,
  type MouseEventHandler,
  type PointerEventHandler,
  type RefObject,
  type SetStateAction,
  type SyntheticEvent,
} from 'react';
import { featureLabel, type StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  createHistoryDisplayGroup,
  expandGroupForNode,
  projectHistoryDisplayItems,
  renameHistoryDisplayGroup,
  stepHistoryKeyboardFocus,
  toggleHistoryDisplayGroupCollapsed,
  ungroupHistoryDisplayGroup,
  type HistoryDisplayGroup,
  type HistoryDisplayGroupItem,
  type Selection,
} from '@barocss/cad-model/app';
import { iconFor } from './featureIcon';
import { Icon } from './atoms';
import { buildHistoryChipSummary } from './historyChipSummary';
import { rollbackMarkerFromPointerX, type HistoryChipSpan } from './historyRollbackDrag';
import { HISTORY_CHIP_STRIDE_PX, useHorizontalVirtualWindow, VIRTUALIZATION_THRESHOLD } from './useVirtualWindow';

import { NativeSelect } from '@/components/ui/native-select';

import { Button } from '@/components/ui/button';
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
  keepLater?: boolean;
  source: { innerSteps: ReadonlySet<number>; freeSketches: readonly number[] };
  layout: { historyBar: RefObject<HTMLDivElement | null>; historyRows: boolean; setHistoryRows: Dispatch<SetStateAction<boolean>>; historyLabels: boolean; setHistoryLabels: Dispatch<SetStateAction<boolean>>; historyHidden: number };
  actions: { pickProfile(index: number, additive: boolean): void; openHistorySketch(index: number, opener: HTMLButtonElement): void; setMarker(marker: number | null): void; setKeepLater?(keep: boolean): void; setHistoryMenu(target: HistoryMenuTarget): void; openHistoryFeature: MouseEventHandler<HTMLButtonElement>; rememberFocus: PointerEventHandler<HTMLButtonElement>; takeFocus(event: MouseEvent<HTMLButtonElement>): HTMLElement | null; onHoverNode?(index: number | null): void };
}

export function FeatureHistoryBar({ busy = false, doc, selection, editNode, highlightedNodeIndices, marker, keepLater = false, source, layout, actions }: FeatureHistoryBarProps) {
  const { innerSteps, freeSketches } = source;
  const { historyBar, historyRows, setHistoryRows, historyLabels, setHistoryLabels, historyHidden } = layout;
  const { pickProfile, openHistorySketch, setMarker, setKeepLater, setHistoryMenu, openHistoryFeature, rememberFocus, takeFocus, onHoverNode } = actions;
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

  // Session-only named display groups (#764): pure display metadata keyed by stable featureId,
  // never mutating doc.nodes, geometry, references, or document Undo/Redo history.
  const [groups, setGroups] = useState<readonly HistoryDisplayGroup[]>([]);
  const [groupPanelOpen, setGroupPanelOpen] = useState(false);
  const [groupNameInput, setGroupNameInput] = useState('');
  const [rangeStart, setRangeStart] = useState<number>(visibleNodeIndices[0] ?? 0);
  const [rangeEnd, setRangeEnd] = useState<number>(visibleNodeIndices[Math.min(2, Math.max(0, visibleNodeIndices.length - 1))] ?? 0);
  const [filterQuery, setFilterQuery] = useState('');
  const [groupNotice, setGroupNotice] = useState<string | null>(null);
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [pendingJumpNode, setPendingJumpNode] = useState<number | null>(null);
  const [draggingMarker, setDraggingMarker] = useState(false);
  const markerDragRef = useRef<{ startX: number; moved: boolean } | null>(null);
  const barRootRef = useRef<HTMLDivElement | null>(null);

  // Keep range dropdown defaults valid when visible steps change.
  useEffect(() => {
    if (visibleNodeIndices.length === 0) return;
    if (!visibleNodeIndices.includes(rangeStart)) setRangeStart(visibleNodeIndices[0]);
    if (!visibleNodeIndices.includes(rangeEnd)) setRangeEnd(visibleNodeIndices[visibleNodeIndices.length - 1]);
  }, [visibleNodeIndices, rangeStart, rangeEnd]);

  // When a jump target expands a collapsed group, focus and open the target chip on next frame.
  useEffect(() => {
    if (pendingJumpNode === null) return;
    const target = pendingJumpNode;
    setPendingJumpNode(null);
    const bar = historyBar.current;
    if (!bar) return;
    const btn = bar.querySelector<HTMLButtonElement>(`button[data-node-index="${target}"]`);
    if (btn) {
      btn.scrollIntoView({ block: 'nearest', inline: 'center' });
      btn.focus();
      btn.click();
    }
  }, [pendingJumpNode, groups, historyBar]);

  const projected = useMemo(
    () => projectHistoryDisplayItems(doc, visibleNodeIndices, groups, { marker, query: filterQuery }),
    [doc, visibleNodeIndices, groups, marker, filterQuery],
  );

  const hasGroupsOrFilter = projected.activeGroupCount > 0 || filterQuery.trim().length > 0;
  const virtualExpanded = !hasGroupsOrFilter && visibleNodeIndices.length > VIRTUALIZATION_THRESHOLD && historyRows && !historyLabels;
  const virtualCollapsed = !hasGroupsOrFilter && visibleNodeIndices.length > VIRTUALIZATION_THRESHOLD && !historyRows;
  const collapsedRenderLimit = VIRTUALIZATION_THRESHOLD;
  const hWindow = useHorizontalVirtualWindow(historyBar, virtualExpanded, visibleNodeIndices.length, HISTORY_CHIP_STRIDE_PX);

  const handleCreateGroup = () => {
    const res = createHistoryDisplayGroup(doc, visibleNodeIndices, groups, {
      name: groupNameInput,
      startIndex: rangeStart,
      endIndex: rangeEnd,
    });
    if (!res.ok) {
      setGroupNotice(res.reason);
      return;
    }
    setGroups(res.groups);
    setGroupNameInput('');
    setGroupNotice(`Created display group "${res.group.name}" (${res.group.featureIds.length} steps).`);
  };

  const commitRename = (groupId: string) => {
    const res = renameHistoryDisplayGroup(groups, groupId, renameDraft);
    if (!res.ok) {
      setGroupNotice(res.reason);
      return;
    }
    setGroups(res.groups);
    setRenamingGroupId(null);
    setRenameDraft('');
    setGroupNotice(`Renamed group to "${res.group.name}".`);
  };

  const jumpToFeature = (nodeIndex: number) => {
    setGroups(prev => expandGroupForNode(doc, prev, nodeIndex));
    setFilterQuery('');
    setPendingJumpNode(nodeIndex);
  };

  const handleHistoryKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
    const currentKey = target?.closest<HTMLElement>('[data-history-focus-key]')?.dataset.historyFocusKey ?? null;
    const nextKey = stepHistoryKeyboardFocus(projected.items, currentKey, e.key === 'ArrowRight' ? 1 : -1);
    if (!nextKey || !historyBar.current) return;
    const nextEl = historyBar.current.querySelector<HTMLElement>(`[data-history-focus-key="${CSS.escape(nextKey)}"]`);
    if (nextEl) {
      e.preventDefault();
      nextEl.focus();
      nextEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };

  const renderChip = (i: number) => {
    const n = doc.nodes[i];
    const isReader = readerNodeSet.has(i);
    const summary = buildHistoryChipSummary(doc, i, markerAt);
    const hoverProps = onHoverNode
      ? { onMouseEnter: () => onHoverNode(i), onMouseLeave: () => onHoverNode(null) }
      : {};
    if (n.kind === 'rounded-rectangle-inset') {
      return (
        <button key={i} data-node-index={i} data-history-focus-key={`step:${i}`} data-param-reader={isReader ? 'true' : undefined} type="button" aria-label={summary.label} className={'hs sketch' + (i >= markerAt ? ' rolled' : '') + (isReader ? ' param-reader-highlight' : '')}
          title={summary.tooltip} data-tip={summary.label} data-tip-desc={summary.desc} {...hoverProps} onDoubleClick={() => setMarker(i + 1 >= totalNodes ? null : i + 1)}>
          <Icon name="cad-sketch" small />{historyLabels && <span className="hs-label">{summary.label}</span>}
        </button>
      );
    }
    if (n.kind === 'sketch' || n.kind === 'driven-sketch') {
      return (
        // A finished sketch no feature uses yet: click picks it as a profile (Shift adds) and opens its editor.
        <button key={i} data-node-index={i} data-history-focus-key={`step:${i}`} data-param-reader={isReader ? 'true' : undefined} aria-label={summary.label} className={'hs sketch' + (i >= markerAt ? ' rolled' : '') + (selectedSketchSet.has(i) ? ' picked' : '') + (editNode === i ? ' edit' : '') + (isReader ? ' param-reader-highlight' : '')} title={summary.tooltip} data-tip={summary.label} data-tip-desc={summary.desc} {...hoverProps}
          onPointerDown={rememberFocus} onClick={e => { pickProfile(i, e.shiftKey); openHistorySketch(i, e.currentTarget); }} onDoubleClick={() => setMarker(i + 1 >= totalNodes ? null : i + 1)}
          onContextMenu={e => { e.preventDefault(); setHistoryMenu({ at: { x: e.clientX, y: e.clientY }, index: i, focus: takeFocus(e), opener: e.currentTarget }); }}>
          <Icon name="cad-sketch" small />{historyLabels && <span className="hs-label">{summary.label}</span>}</button>
      );
    }
    return (
      <button key={i} data-node-index={i} data-history-focus-key={`step:${i}`} data-param-reader={isReader ? 'true' : undefined} aria-label={summary.label} className={'hs' + (i >= markerAt ? ' rolled' : '') + (editNode === i ? ' edit' : '') + (isReader ? ' param-reader-highlight' : '') + (n.suppressed ? ' suppressed' : '') + (n.rematched || n.held ? ' rematched' : '')} title={summary.tooltip} data-tip={summary.label} data-tip-desc={summary.desc} {...hoverProps}
        onPointerDown={rememberFocus} onClick={openHistoryFeature} onDoubleClick={() => setMarker(i + 1 >= totalNodes ? null : i + 1)}
        onContextMenu={e => { e.preventDefault(); setHistoryMenu({ at: { x: e.clientX, y: e.clientY }, index: i, focus: takeFocus(e), opener: e.currentTarget }); }}>
        <Icon name={iconFor(n)} small />{n.suppressed && <span className="hs-suppressed-mark" aria-hidden="true">⊘</span>}{historyLabels && <span className="hs-label">{summary.label}</span>}</button>
    );
  };

  const renderGroupItem = (item: HistoryDisplayGroupItem) => {
    const { group, memberIndices, issueIndices } = item;
    const isRenaming = renamingGroupId === group.id;
    return (
      <div
        key={`grp_${group.id}`}
        className={'hs-group' + (group.collapsed ? ' collapsed' : ' expanded') + (issueIndices.length > 0 ? ' has-issue' : '')}
        data-history-group-id={group.id}
        data-history-group-collapsed={group.collapsed ? 'true' : 'false'}
      >
        {isRenaming ? (
          <input
            type="text"
            className="hs-group-rename-input"
            aria-label={`Rename group ${group.name}`}
            value={renameDraft}
            autoFocus
            onChange={e => setRenameDraft(e.target.value)}
            onBlur={() => commitRename(group.id)}
            onKeyDown={e => {
              if (e.key === 'Enter') { e.preventDefault(); commitRename(group.id); }
              if (e.key === 'Escape') { e.preventDefault(); setRenamingGroupId(null); }
            }}
          />
        ) : (
          <button
            type="button"
            className="hs-group-head"
            data-history-focus-key={`group:${group.id}`}
            aria-expanded={!group.collapsed}
            aria-label={`Display group ${group.name} (${memberIndices.length} steps)`}
            title={`${group.name} (${memberIndices.length} steps) · click to ${group.collapsed ? 'expand' : 'collapse'} · double-click to rename`}
            onClick={() => setGroups(prev => toggleHistoryDisplayGroupCollapsed(prev, group.id))}
            onDoubleClick={e => {
              e.stopPropagation();
              setRenamingGroupId(group.id);
              setRenameDraft(group.name);
            }}
          >
            <span className="hs-group-caret" aria-hidden="true">{group.collapsed ? '▸' : '▾'}</span>
            <span className="hs-group-name">{group.name}</span>
            <span className="hs-group-count">{memberIndices.length}</span>
            {issueIndices.length > 0 && (
              <span className="hs-group-issue-dot" title={`${issueIndices.length} held or suppressed step(s) inside`} />
            )}
          </button>
        )}
        {!group.collapsed && (
          <div className="hs-group-members">
            {memberIndices.map(renderChip)}
          </div>
        )}
      </div>
    );
  };

  const readChipSpans = (): HistoryChipSpan[] => {
    const bar = historyBar.current;
    if (!bar) return [];
    const spans: HistoryChipSpan[] = [];
    bar.querySelectorAll<HTMLButtonElement>('button[data-node-index]').forEach(btn => {
      const nodeIndex = Number(btn.dataset.nodeIndex);
      if (!Number.isInteger(nodeIndex)) return;
      const rect = btn.getBoundingClientRect();
      spans.push({ nodeIndex, left: rect.left, right: rect.right });
    });
    return spans;
  };

  const handleMarkerPointerDown: PointerEventHandler<HTMLButtonElement> = e => {
    if (busy || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    markerDragRef.current = { startX: e.clientX, moved: false };
    setDraggingMarker(true);
  };

  const handleMarkerPointerMove: PointerEventHandler<HTMLButtonElement> = e => {
    const drag = markerDragRef.current;
    if (!drag || busy) return;
    if (!drag.moved && Math.abs(e.clientX - drag.startX) < 4) return;
    drag.moved = true;
    const next = rollbackMarkerFromPointerX(readChipSpans(), e.clientX, totalNodes);
    if (next !== marker) setMarker(next);
  };

  const handleMarkerPointerEnd: PointerEventHandler<HTMLButtonElement> = e => {
    const drag = markerDragRef.current;
    if (!drag) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const wasMoved = drag.moved;
    markerDragRef.current = null;
    setDraggingMarker(false);
    if (!wasMoved) setMarker(null);
  };

  const markerButton = (
    <button
      key="history-rollback-marker"
      type="button"
      className={'marker' + (marker !== null ? ' active' : '') + (draggingMarker ? ' dragging' : '')}
      aria-label="Roll forward to the end"
      title="Rollback marker · drag left/right to roll back or click to roll forward to the end"
      onPointerDown={handleMarkerPointerDown}
      onPointerMove={handleMarkerPointerMove}
      onPointerUp={handleMarkerPointerEnd}
      onPointerCancel={handleMarkerPointerEnd}
      onClick={e => {
        if (e.detail === 0) setMarker(null);
      }}
    />
  );

  let chipElements;
  let inlineMarkerRendered = false;
  if (hasGroupsOrFilter) {
    chipElements = projected.items.map(item => (item.kind === 'group' ? renderGroupItem(item) : renderChip(item.index)));
  } else if (virtualExpanded) {
    chipElements = (
      <>
        {hWindow.leftSpacerPx > 0 && <span aria-hidden="true" style={{ flex: 'none', width: hWindow.leftSpacerPx }} />}
        {visibleNodeIndices.slice(hWindow.startIndex, hWindow.endIndex).map(renderChip)}
        {hWindow.rightSpacerPx > 0 && <span aria-hidden="true" style={{ flex: 'none', width: hWindow.rightSpacerPx }} />}
      </>
    );
  } else if (virtualCollapsed) {
    chipElements = visibleNodeIndices.slice(0, collapsedRenderLimit).map(renderChip);
  } else if (marker !== null) {
    const splitPos = visibleNodeIndices.findIndex(idx => idx >= markerAt);
    if (splitPos >= 0) {
      inlineMarkerRendered = true;
      chipElements = [
        ...visibleNodeIndices.slice(0, splitPos).map(renderChip),
        markerButton,
        ...visibleNodeIndices.slice(splitPos).map(renderChip),
      ];
    } else {
      chipElements = visibleNodeIndices.map(renderChip);
    }
  } else {
    chipElements = visibleNodeIndices.map(renderChip);
  }

  const displayedHidden = hasGroupsOrFilter
    ? 0
    : virtualCollapsed
      ? Math.max(historyHidden, Math.max(0, visibleNodeIndices.length - collapsedRenderLimit))
      : historyHidden;

  return (
    <div ref={barRootRef} className="history-shell">
      {groupPanelOpen && !busy && (
        <div className="card history-group-popover" role="dialog" aria-label="History display groups">
          <div className="history-group-popover-head">
            <span>HISTORY GROUPS (DISPLAY ONLY)</span>
            <Button type="button" variant="outline" size="xs" aria-label="Close history groups" onClick={() => setGroupPanelOpen(false)}>Close</Button>
          </div>
          <div className="history-group-row">
            <input
              type="text"
              className="history-group-input"
              aria-label="Filter history or groups"
              placeholder="Filter group or step name…"
              value={filterQuery}
              onChange={e => setFilterQuery(e.target.value)}
            />
            {filterQuery && (
              <Button type="button" variant="outline" size="xs" onClick={() => setFilterQuery('')}>Clear</Button>
            )}
          </div>
          {visibleNodeIndices.length > 0 && (
            <div className="history-group-create">
              <input
                type="text"
                className="history-group-input"
                aria-label="New display group name"
                placeholder="Group name (e.g. 베이스 / 체결 / 마감)"
                value={groupNameInput}
                onChange={e => setGroupNameInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleCreateGroup(); } }}
              />
              <NativeSelect
                aria-label="Group start step"
                className="history-group-select"
                value={rangeStart}
                onChange={e => setRangeStart(Number(e.target.value))}
              >
                {visibleNodeIndices.map((idx, pos) => (
                  <option key={idx} value={idx}>{`${pos + 1}. ${featureLabel(doc.nodes[idx], idx, doc.nodes)}`}</option>
                ))}
              </NativeSelect>
              <span className="muted">→</span>
              <NativeSelect
                aria-label="Group end step"
                className="history-group-select"
                value={rangeEnd}
                onChange={e => setRangeEnd(Number(e.target.value))}
              >
                {visibleNodeIndices.map((idx, pos) => (
                  <option key={idx} value={idx}>{`${pos + 1}. ${featureLabel(doc.nodes[idx], idx, doc.nodes)}`}</option>
                ))}
              </NativeSelect>
              <Button type="button" variant="outline" size="xs" onClick={handleCreateGroup}>Add Group</Button>
            </div>
          )}
          {groups.length > 0 && (
            <div className="history-group-list">
              {groups.map(g => (
                <div key={g.id} className="history-group-list-row">
                  <span className="history-group-list-name">{g.name} ({g.featureIds.length})</span>
                  <div className="history-group-list-actions">
                    <Button
                      type="button"
                      variant="outline" size="xs"
                      onClick={() => setGroups(prev => toggleHistoryDisplayGroupCollapsed(prev, g.id))}
                    >
                      {g.collapsed ? 'Expand' : 'Collapse'}
                    </Button>
                    <Button
                      type="button"
                      variant="outline" size="xs"
                      onClick={() => { setRenamingGroupId(g.id); setRenameDraft(g.name); }}
                    >
                      Rename
                    </Button>
                    <Button
                      type="button"
                      variant="outline" size="xs"
                      onClick={() => {
                        setGroups(prev => ungroupHistoryDisplayGroup(prev, g.id));
                        setGroupNotice(`Ungrouped "${g.name}" (features unchanged).`);
                      }}
                    >
                      Ungroup
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {projected.issueTargets.length > 0 && (
            <div className="history-group-issues">
              <div className="muted">Jump to held / suppressed step:</div>
              <div className="history-group-issue-pills">
                {projected.issueTargets.map(target => (
                  <Button
                    key={target.featureId}
                    type="button"
                    variant="outline" size="xs"
                    onClick={() => jumpToFeature(target.index)}
                  >
                    {`${target.label} (${target.reason}${target.groupName ? ` · ${target.groupName}` : ''})`}
                  </Button>
                ))}
              </div>
            </div>
          )}
          {groupNotice && <div className="history-group-notice">{groupNotice}</div>}
        </div>
      )}
      <div
        className={'history' + (historyRows ? ' expanded' : '') + (historyLabels ? ' show-labels' : '') + (busy ? ' busy' : '')}
        role="group"
        aria-label="History"
        ref={historyBar}
        data-virtual-chips-total={virtualCollapsed ? visibleNodeIndices.length : undefined}
        aria-disabled={busy || undefined}
        title={busy ? 'Finish or cancel the command or sketch to use the History' : undefined}
        onKeyDown={handleHistoryKeyDown}
        onClickCapture={busy ? swallow : undefined}
        onDoubleClickCapture={busy ? swallow : undefined}
        onContextMenuCapture={busy ? swallow : undefined}
      >
        <button className="history-labels" aria-label="Show history step names" aria-pressed={historyLabels} title={historyLabels ? 'Hide step names' : 'Show step names'} onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') e.stopPropagation(); }} onClick={() => setHistoryLabels(shown => !shown)}><Icon name="short_text" small /></button>
        <button
          type="button"
          className={'history-groups-btn' + (groupPanelOpen ? ' active' : '')}
          aria-label="History display groups"
          aria-expanded={groupPanelOpen}
          title="Organize history into named display groups (session-only, does not alter geometry or Undo)"
          onClick={() => setGroupPanelOpen(o => !o)}
        >
          <span>Groups{projected.activeGroupCount > 0 ? ` (${projected.activeGroupCount})` : ''}</span>
        </button>
        {projected.issueTargets.length > 0 && (
          <button
            type="button"
            className="history-jump-issue-btn"
            aria-label={`Jump to ${projected.issueTargets[0].label} (${projected.issueTargets[0].reason})`}
            title={`Jump to ${projected.issueTargets[0].label} (${projected.issueTargets[0].reason})`}
            onClick={() => jumpToFeature(projected.issueTargets[0].index)}
          >
            {`⚠ ${projected.issueTargets.length}`}
          </button>
        )}
        {chipElements}
        {(displayedHidden > 0 || historyRows) && <button className="hs-more" aria-label={historyRows ? 'Fewer history steps' : `${displayedHidden} more history steps`} aria-expanded={historyRows}
          title={historyRows ? 'Show fewer steps' : 'Show every step'} onClick={() => setHistoryRows(o => !o)}>{historyRows ? 'Less' : '+' + displayedHidden}</button>}
        {!inlineMarkerRendered && markerButton}
        {marker !== null && (
          <div className="history-rollback-banner" role="status" aria-label="History rollback status">
            <span>Rolled back to step {markerAt} / {totalNodes}</span>
            {setKeepLater && (
              <label className="history-keep-later-toggle" title="Keep and replay later features when adding a feature while rolled back">
                <input
                  type="checkbox"
                  checked={keepLater}
                  onChange={e => setKeepLater(e.target.checked)}
                />
                <span>Keep later</span>
              </label>
            )}
            <button
              type="button"
              className="history-restore-end-btn"
              onClick={() => setMarker(null)}
            >
              Restore End
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
