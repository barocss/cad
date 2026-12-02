import { Fragment, useMemo, type Dispatch, type SetStateAction, type MouseEvent, type PointerEventHandler } from 'react';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { featureLabel } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { selectedBodies, refOf, type Selection } from '@barocss/cad-model/app/commands';
import { bodyName, bodySteps, lastFeature, lookOf, withLook } from '@barocss/cad-model/app/bodies';
import { emptySel } from '../app/studioConstants';
import { iconFor } from './featureIcon';
import { Icon } from './atoms';
import { OUTLINER_ROW_HEIGHT_PX, useContainerVirtualWindow, VIRTUALIZATION_THRESHOLD } from './useVirtualWindow';
interface BodyBrowserRowsProps {
  model: { doc: StudioDoc; evaluated: StudioDoc; namesDoc: StudioDoc; bodies: BodyResult[]; fresh: boolean; busy: boolean };
  selection: Selection;
  registerBodyRow?(key: string, row: HTMLButtonElement | null): void | (() => void);
  rows: { expanded: string[]; setExpanded: Dispatch<SetStateAction<string[]>>; renaming: string | null; setRenaming: Dispatch<SetStateAction<string | null>>; editNode: number | null; setRowHover: Dispatch<SetStateAction<number | null>>; highlightedNodes?: readonly number[] };
  changes: { commit(next: StudioDoc): boolean; commitVisibility(next: StudioDoc): boolean; setSelection: Dispatch<SetStateAction<Selection>>; setDirectSel: Dispatch<SetStateAction<string[]>>; setInstanceSel: Dispatch<SetStateAction<string[]>>;
    editFeature(index: number, body: number, event: MouseEvent<HTMLButtonElement>): void;
    openBodyMenu?(event: MouseEvent<HTMLButtonElement>, bodyIndex: number, title: string): void;
    rememberFocus: PointerEventHandler<HTMLButtonElement>; editRepair(index: number): Promise<void> };
}
/** Body rows and their feature lists; row state survives Browser visibility changes in App. */
export function BodyBrowserRows({ model, selection, rows, changes, registerBodyRow }: BodyBrowserRowsProps) {
  const { doc, evaluated, namesDoc, bodies, fresh, busy } = model;
  const { expanded, setExpanded, renaming, setRenaming, editNode, setRowHover, highlightedNodes } = rows;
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
  const virtualized = bodies.length > VIRTUALIZATION_THRESHOLD;
  const rowHeights = useMemo(() => {
    if (!virtualized) return [];
    const heights = new Array<number>(bodies.length);
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (!fresh || !expandedSet.has(b.key)) {
        heights[i] = OUTLINER_ROW_HEIGHT_PX;
      } else {
        heights[i] = OUTLINER_ROW_HEIGHT_PX * (1 + bodySteps(evaluated.nodes, refOf(b).node).length);
      }
    }
    return heights;
  }, [virtualized, bodies, fresh, expandedSet, evaluated.nodes]);
  const { anchorRef, range } = useContainerVirtualWindow(virtualized, rowHeights);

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
    return <Fragment key={b.key}><div className={'ol-row' + (sel ? ' sel' : '') + (hasHighlightedStep ? ' has-param-reader' : '') + (look.hidden ? ' hidden-obj' : '') + (look.ghost ? ' ghost-obj' : '')} onMouseEnter={() => setRowHover(i)} onMouseLeave={() => setRowHover(h => h === i ? null : h)}>
      <button className="ol-caret" aria-label={open ? 'Hide its features' : 'Show its features'} disabled={steps.length < 2} onClick={() => setExpanded(x => open ? x.filter(k => k !== b.key) : [...x, b.key])}><Icon name={open ? 'expand_more' : 'chevron_right'} small /></button>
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
    {open && steps.map(k => {
      const stepLabel = featureLabel(evaluated.nodes[k], k, evaluated.nodes);
      const isReader = highlightedNodeSet.has(k);
      return <button key={k} data-node-index={k} data-param-reader={isReader ? 'true' : undefined} className={'ol ol-step' + (editNode === k ? ' sel' : '') + (isReader ? ' param-reader-highlight' : '')} onPointerDown={rememberFocus} onClick={event => editFeature(k, i, event)} title={stepLabel}>
        <Icon name={iconFor(evaluated.nodes[k])} small /><span className="ol-label">{stepLabel}</span></button>;
    })}
    </Fragment>;
  };

  if (!virtualized) {
    return <>
      {bodies.length > 0 && <div className="ol-head">Bodies</div>}
      {bodies.map((b, i) => renderBodyRow(b, i))}
    </>;
  }

  const visibleRows: ReturnType<typeof renderBodyRow>[] = [];
  for (let i = range.startIndex; i < range.endIndex; i++) visibleRows.push(renderBodyRow(bodies[i], i));
  if (fresh && renaming !== null) {
    const renameIdx = bodies.findIndex(b => b.key === renaming);
    if (renameIdx >= 0 && (renameIdx < range.startIndex || renameIdx >= range.endIndex)) {
      visibleRows.push(renderBodyRow(bodies[renameIdx], renameIdx));
    }
  }

  return <>
    <div className="ol-head">Bodies</div>
    <div ref={anchorRef} data-virtual-list="bodies" data-virtual-total={bodies.length} style={{ height: 0, overflow: 'hidden' }} aria-hidden="true" />
    {range.topSpacerPx > 0 && <div style={{ height: range.topSpacerPx, flex: 'none' }} aria-hidden="true" />}
    {visibleRows}
    {range.bottomSpacerPx > 0 && <div style={{ height: range.bottomSpacerPx, flex: 'none' }} aria-hidden="true" />}
  </>;
}
