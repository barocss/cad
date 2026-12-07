import { useCallback, useMemo, useState, type Dispatch, type SetStateAction, type MouseEvent, type PointerEventHandler } from 'react';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { featureLabel } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { selectedBodies, refOf, type Selection } from '@barocss/cad-model/app/commands';
import { bodyName, bodySteps, lastFeature, lookOf, withLook } from '@barocss/cad-model/app/bodies';
import { emptySel } from '../app/studioConstants';
import { useOptionalSelectionSelector } from '../state/store';
import { iconFor } from './featureIcon';
import { Icon } from './atoms';
import { ModelTree } from './modelTree/ModelTree';
import { flattenModelTree, type ModelTreeRow } from './modelTree/modelTreeModel';
export interface BodyBrowserRowsProps {
  model: { doc: StudioDoc; evaluated: StudioDoc; namesDoc: StudioDoc; bodies: BodyResult[]; fresh: boolean; busy: boolean };
  selection: Selection;
  registerBodyRow?(key: string, row: HTMLButtonElement | null): void | (() => void);
  rows: { expanded: string[]; setExpanded: Dispatch<SetStateAction<string[]>>; renaming: string | null; setRenaming: Dispatch<SetStateAction<string | null>>; editNode: number | null; setRowHover: Dispatch<SetStateAction<number | null>>; highlightedNodes?: readonly number[] };
  changes: { commit(next: StudioDoc): boolean; commitVisibility(next: StudioDoc): boolean; setSelection: Dispatch<SetStateAction<Selection>>; setDirectSel: Dispatch<SetStateAction<string[]>>; setInstanceSel: Dispatch<SetStateAction<string[]>>;
    editFeature(index: number, body: number, event: MouseEvent<HTMLButtonElement>): void;
    openBodyMenu?(event: MouseEvent<HTMLButtonElement>, bodyIndex: number, title: string): void;
    rememberFocus: PointerEventHandler<HTMLButtonElement>; editRepair(index: number): Promise<void> };
}
/**
 * The body rows' renderers, one call per flattened tree row (modelTree/modelTreeModel.ts): a body row and a feature-step
 * row are separate rows so a body with many steps virtualizes like any other list. Row state survives Browser
 * visibility changes in App.
 */
export function useBodyRowRenderers({ model, selection, rows, changes, registerBodyRow }: BodyBrowserRowsProps) {
  const { doc, evaluated, namesDoc, bodies, fresh, busy } = model;
  const { expanded: expandedProp, setExpanded, renaming, setRenaming, editNode, setRowHover, highlightedNodes } = rows;
  const expanded = useOptionalSelectionSelector(s => s.expanded, expandedProp);
  const { commit, commitVisibility, setSelection, setDirectSel, setInstanceSel, editFeature, openBodyMenu, rememberFocus, editRepair } = changes;
  const meshBadges = (bodyIndex: number, body: BodyResult, steps: readonly number[]) => {
    const index = [refOf(body).node, ...steps].find(step => evaluated.nodes[step]?.kind === 'mesh');
    if (index === undefined) return null;
    const node = evaluated.nodes[index];
    if (node?.kind !== 'mesh' || (!node.repair && !node.crossings)) return null;
    const repair = node.repair?.report, crossings = node.crossings;
    const fills = body.mesh.faces.flatMap((face, index) => /\.fill\d+\.region\d+/.test(face.name) ? [{ body: bodyIndex, face: index }] : []);
    return <span className="ol-badges">
      {repair && <button className="ol-badge" aria-label="Mesh repair" title={`Repaired: ${repair.holesFilled} hole${repair.holesFilled === 1 ? '' : 's'} filled (${Math.round(repair.filledArea)} mm² guessed), ${repair.flipped} turned, ${repair.degenerateRemoved + repair.duplicatesRemoved} degenerate, ${repair.finsRemoved} fins, ${repair.floatersRemoved} tiny pieces dropped. Click: show the filled faces and change the repair.`}
        onClick={() => { if (fills.length) setSelection({ faces: fills, edges: [], bodies: [] }); void editRepair(index); }}>repaired{repair.holesFilled ? ` · ${Math.round(repair.filledArea)} mm² filled` : ''}</button>}
      {repair && !repair.closed && <span className="ol-badge warn" title="Not closed after repair: an open sheet — no volume, no Booleans">open sheet</span>}
      {crossings && <button className="ol-badge warn" aria-label="Mesh crossings" title={`It crosses itself in ${crossings.count} place${crossings.count > 1 ? 's' : ''}: Booleans refuse it (repair does not fix that). Click: mark where.`}
        onClick={() => setSelection({ faces: [], edges: [], bodies: [], vertices: crossings.at.map(at => ({ body: bodyIndex, at })) })}>crosses itself · {crossings.count}</button>}
    </span>;
  };
  const expandedSet = useMemo(() => new Set(expanded), [expanded]);
  const selectedSet = useMemo(() => new Set(selectedBodies(selection)), [selection]);
  const highlightedNodeSet = useMemo(() => new Set(highlightedNodes ?? []), [highlightedNodes]);
  const stepsOf = useCallback((i: number) => bodySteps(evaluated.nodes, refOf(bodies[i]).node), [evaluated.nodes, bodies]);
  const setOpen = useCallback((key: string, open: boolean) => setExpanded(x => open ? (x.includes(key) ? x : [...x, key]) : x.filter(k => k !== key)), [setExpanded]);
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const setGroupOpen = useCallback((group: string, open: boolean) => {
    setCollapsedGroups(prev => {
      const has = prev.has(group);
      if (open && !has) return prev;
      if (!open && has) return prev;
      const next = new Set(prev);
      if (open) next.delete(group); else next.add(group);
      return next;
    });
  }, []);
  const groupOf = useCallback((i: number) => {
    const b = bodies[i];
    return b ? lookOf(doc, b).group : undefined;
  }, [bodies, doc]);

  const renderBodyRow = (b: BodyResult, i: number) => {
    if (!fresh) {
      const staleName = bodyName(namesDoc, b);
      return <div key={b.key} className="ol-row stale" aria-busy="true" title={busy ? `${staleName} — Evaluating the part: this is the body before the change` : `${staleName} — The part did not evaluate: this is the last good body`}>
        <span className="ol-eye" /><span className="ol-swatch" /><span className="ol"><span className="ol-label">{staleName}</span></span></div>;
    }
    const sel = selectedSet.has(i), look = lookOf(doc, b);
    const pick = (e: React.MouseEvent) => { setDirectSel([]); setInstanceSel([]); setSelection(prev => {
      const list = selectedBodies(prev); return e.shiftKey ? { faces: [], edges: [], bodies: list.includes(i) ? list.filter(x => x !== i) : [...list, i] } : { faces: [], edges: [], bodies: [i] };
    }); };
    const steps = bodySteps(evaluated.nodes, refOf(b).node), open = expandedSet.has(b.key);
    const hasHighlightedStep = steps.some(k => highlightedNodeSet.has(k));
    const name = bodyName(doc, b), last = lastFeature(doc, b);
    const fullLabel = last ? `${name} · ${last}` : name;
    const opacityPct = look.opacity !== undefined && look.opacity < 1 ? Math.round(look.opacity * 100) : null;
    return <div className={'ol-row' + (sel ? ' sel' : '') + (hasHighlightedStep ? ' has-param-reader' : '') + (look.hidden ? ' hidden-obj' : '') + (look.ghost ? ' ghost-obj' : '')} onMouseEnter={() => setRowHover(i)} onMouseLeave={() => setRowHover(h => h === i ? null : h)}>
      <button className="ol-caret" aria-label={open ? 'Hide its features' : 'Show its features'} disabled={steps.length < 2} onClick={() => setOpen(b.key, !open)}><Icon name={open ? 'expand_more' : 'chevron_right'} small /></button>
      <button className="ol-eye" aria-label={look.hidden ? 'Show body' : 'Hide body'} data-tip={look.hidden ? 'Show' : 'Hide'}
        onClick={() => { if (!commitVisibility(withLook(doc, b, { hidden: !look.hidden }))) return; if (!look.hidden) setSelection(emptySel); }}><Icon name={look.hidden ? 'visibility_off' : 'visibility'} small /></button>
      <button className={'ol-eye' + (look.ghost ? ' on' : '')} aria-label={look.ghost ? `Disable ghost on ${name}` : `Ghost pass-through ${name}`} aria-pressed={!!look.ghost} data-tip={look.ghost ? 'Disable ghost' : 'Ghost pass-through'}
        onClick={() => commitVisibility(withLook(doc, b, { ghost: !look.ghost }))}><Icon name="ghost" small /></button>
      <span className="ol-swatch" style={look.color ? { background: look.color } : undefined} />
      {renaming === b.key
        ? <input className="ol-name-edit" autoFocus defaultValue={name} aria-label="Body name"
          onKeyDown={e => { if (e.key === 'Enter') { commit(withLook(doc, b, { name: e.currentTarget.value.trim() })); setRenaming(null); } else if (e.key === 'Escape') setRenaming(null); e.stopPropagation(); }}
          onBlur={e => { if (e.currentTarget.value.trim() !== name) commit(withLook(doc, b, { name: e.currentTarget.value.trim() })); setRenaming(null); }} />
        : <button data-browser-body-key={b.key} ref={row => registerBodyRow?.(b.key, row)} className={'ol' + (sel ? ' sel' : '')} onClick={pick} onDoubleClick={() => setRenaming(b.key)} onContextMenu={openBodyMenu ? e => {
            e.preventDefault();
            e.stopPropagation();
            setDirectSel([]);
            setInstanceSel([]);
            setSelection({ faces: [], edges: [], bodies: [i] });
            openBodyMenu(e, i, name.toUpperCase());
          } : undefined} title={`${fullLabel} — Double-click to rename`}>
          <span className="ol-label">{name}{last ? <span className="muted"> · {last}</span> : null}</span></button>}
      {opacityPct !== null && <span className="ol-opacity" title="Body opacity">{opacityPct}%</span>}
      {meshBadges(i, b, steps)}
    </div>
  };

  const renderStep = (i: number, k: number) => {
    const stepLabel = featureLabel(evaluated.nodes[k], k, evaluated.nodes);
    const isReader = highlightedNodeSet.has(k);
    return <button data-node-index={k} data-param-reader={isReader ? 'true' : undefined} className={'ol ol-step' + (editNode === k ? ' sel' : '') + (isReader ? ' param-reader-highlight' : '')} onPointerDown={rememberFocus} onClick={event => editFeature(k, i, event)} title={stepLabel}>
      <Icon name={iconFor(evaluated.nodes[k])} small /><span className="ol-label">{stepLabel}</span></button>;
  };

  const renderGroupRow = (group: string, bodyIndices: readonly number[], isExpanded: boolean) => {
    const allHidden = bodyIndices.length > 0 && bodyIndices.every(i => bodies[i] && lookOf(doc, bodies[i]).hidden);
    const anySelected = bodyIndices.some(i => selectedSet.has(i));
    const toggleGroupHidden = () => {
      const nextHidden = !allHidden;
      const nextDoc = bodyIndices.reduce((d, i) => (bodies[i] ? withLook(d, bodies[i], { hidden: nextHidden }) : d), doc);
      if (!commitVisibility(nextDoc)) return;
      if (nextHidden && anySelected) setSelection(emptySel);
    };
    const pickGroup = (e: React.MouseEvent) => {
      const visible = bodyIndices.filter(i => bodies[i] && !lookOf(doc, bodies[i]).hidden);
      if (!visible.length) return;
      setDirectSel([]); setInstanceSel([]);
      setSelection(prev => e.shiftKey
        ? { faces: [], edges: [], bodies: [...new Set([...selectedBodies(prev), ...visible])] }
        : { faces: [], edges: [], bodies: visible });
    };
    return <div className={'ol-row ol-group' + (anySelected ? ' sel' : '') + (allHidden ? ' hidden-obj' : '')} data-body-group={group}>
      <button className="ol-caret" aria-label={isExpanded ? `Collapse group ${group}` : `Expand group ${group}`} aria-expanded={isExpanded} onClick={() => setGroupOpen(group, !isExpanded)}>
        <Icon name={isExpanded ? 'expand_more' : 'chevron_right'} small />
      </button>
      <button className="ol-eye" aria-label={allHidden ? `Show group ${group}` : `Hide group ${group}`} data-tip={allHidden ? 'Show group' : 'Hide group'} onClick={toggleGroupHidden}>
        <Icon name={allHidden ? 'visibility_off' : 'visibility'} small />
      </button>
      <button className={'ol ol-group-btn' + (anySelected ? ' sel' : '')} onClick={pickGroup} onDoubleClick={() => setGroupOpen(group, !isExpanded)} title={`${group} (${bodyIndices.length}) — Click to select group, double-click to toggle`}>
        <Icon name="folder_open" small />
        <span className="ol-label">{group}</span>
        <span className="ol-group-count">{bodyIndices.length}</span>
      </button>
    </div>;
  };

  return {
    renderGroup: renderGroupRow,
    renderBody: (i: number) => renderBodyRow(bodies[i], i),
    renderStep,
    stepsOf,
    groupOf,
    collapsedGroups,
    setGroupOpen,
    /** The caret's rule: a body with fewer than two steps does not open. */
    expandable: (i: number) => fresh && stepsOf(i).length >= 2,
    setOpen,
    expandedSet,
    renaming,
  };
}

export type BodyRowRenderers = ReturnType<typeof useBodyRowRenderers>;

/** Render a flattened body / body-group / body-step / bodies-head row. */
export function renderBodyTreeRow(r: BodyRowRenderers, row: ModelTreeRow) {
  const { data } = row;
  if (data.kind === 'head') return <div className="ol-head">Bodies</div>;
  if (data.kind === 'body-group') return r.renderGroup(data.group, data.bodyIndices, !!row.expanded);
  if (data.kind === 'body') return r.renderBody(data.bodyIndex);
  if (data.kind === 'body-step') return r.renderStep(data.bodyIndex, data.node);
  return null;
}

const NONE: readonly never[] = [];
const NO_PATHS: ReadonlySet<string> = new Set();

/** The body rows alone (as their own virtualized tree); the Studio panel renders them inside the unified ModelBrowser tree. */
export function BodyBrowserRows(props: BodyBrowserRowsProps) {
  const r = useBodyRowRenderers(props);
  const { bodies, fresh } = props.model;
  const rows = useMemo(() => flattenModelTree({
    bodies, fresh, expandedBodies: r.expandedSet, bodySteps: r.stepsOf,
    bodyGroupOf: r.groupOf, collapsedBodyGroups: r.collapsedGroups,
    planes: NONE, sketches: NONE, skeletons: NONE, instances: NONE, openPaths: NO_PATHS, singleSelectedInstance: null, cuts: NONE, direct: NONE,
  }), [bodies, fresh, r.expandedSet, r.stepsOf, r.groupOf, r.collapsedGroups]);
  const pinned = useMemo(() => (props.rows.renaming ? [`body:${props.rows.renaming}`] : []), [props.rows.renaming]);
  return <ModelTree label="Bodies" rows={rows} pinnedKeys={pinned} renderRow={row => renderBodyTreeRow(r, row)}
    expandableOf={row => (row.data.kind === 'body' ? r.expandable(row.data.bodyIndex) : row.data.kind === 'body-group' ? true : undefined)}
    onExpand={(row, expand) => {
      if (row.data.kind === 'body-group') { r.setGroupOpen(row.data.group, expand); return true; }
      if (row.data.kind !== 'body' || !r.expandable(row.data.bodyIndex)) return false;
      r.setOpen(row.data.bodyKey, expand);
      return true;
    }} />;
}
