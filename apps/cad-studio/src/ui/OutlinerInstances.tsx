import { memo, useCallback, useMemo, type ReactNode } from 'react';
import { featureLabel, type ModelNode, type PartInstance } from '@barocss/cad-model/engine/doc';
import { isFlexibleInstance } from '@barocss/cad-model/assembly';
import { Icon } from './atoms';
import { hasNestedParts, type NestedRow } from '../assembly/nestedSelection';
import { ModelTree } from './modelTree/ModelTree';
import { flattenModelTree, type ModelTreeRow } from './modelTree/modelTreeModel';

// The outliner's placed parts (R1c): each row memoised, so a selection change renders the rows whose look it changes —
// the App's render on a pick went through all of them (63 ms over 120 rows, G8). A part, each of its open nested
// occurrences and each of its bearings are separate rows of the flattened Model tree (modelTree/modelTreeModel.ts).

interface HostRowProps {
  inst: PartInstance;
  selected: boolean;
  /** Roadmap 10 ②c: the sub-assembly's parts open (by full path). */
  isOpen: boolean;
  onToggle(path: string): void;
  registerRow?(path: string, row: HTMLButtonElement | null): void | (() => void);
  onPick(id: string, additive?: boolean): void;
  onEditInPlace?(id: string): void;
  onToggleHidden?(inst: PartInstance): void;
  onToggleGhost?(inst: PartInstance): void;
  isolationAction?(inst: PartInstance): ReactNode;
}

/** A top-level placed part's row. */
export const InstanceHostRow = memo(function InstanceHostRow({ inst, selected, isOpen, onToggle, onPick, onEditInPlace, onToggleHidden, onToggleGhost, registerRow, isolationAction }: HostRowProps) {
  const flexBadge = inst.doc.instances?.length && isFlexibleInstance(inst);
  const button = <button data-browser-instance-path={inst.id} ref={row => registerRow?.(inst.id, row)} className={'ol instance' + (selected ? ' sel' : '') + (inst.hidden ? ' hidden-obj' : '') + (inst.ghost ? ' ghost-obj' : '')} title="Click to select; Ctrl/Cmd-click to toggle a part; double-click to edit in place" onClick={e => onPick(inst.id, e.ctrlKey || e.metaKey)} onDoubleClick={e => { if (!onEditInPlace) return; e.stopPropagation(); onEditInPlace(inst.id); }}>
    <Icon name={inst.hidden ? 'visibility_off' : inst.ghost ? 'ghost' : 'widgets'} small /><span className="ol-label">{inst.name}</span></button>;
  const expandable = hasNestedParts(inst);
  const opacityPct = inst.opacity !== undefined && inst.opacity < 1 ? Math.round(inst.opacity * 100) : null;
  const hasRowControls = expandable || flexBadge || !!isolationAction || !!onToggleHidden || !!onToggleGhost || opacityPct !== null;
  return hasRowControls ? <div className={'ol-row' + (selected ? ' sel' : '') + (inst.hidden ? ' hidden-obj' : '') + (inst.ghost ? ' ghost-obj' : '')}>
    {expandable && <button className="ol-caret" aria-expanded={isOpen} aria-label={`${isOpen ? 'Hide' : 'Show'} the parts of ${inst.name}`} onClick={() => onToggle(inst.id)}><Icon name={isOpen ? 'expand_more' : 'chevron_right'} small /></button>}
    {onToggleHidden && !inst.pattern && <button className="ol-eye" aria-label={inst.hidden ? `Show ${inst.name}` : `Hide ${inst.name}`} data-tip={inst.hidden ? 'Show' : 'Hide'} onClick={() => onToggleHidden(inst)}><Icon name={inst.hidden ? 'visibility_off' : 'visibility'} small /></button>}
    {onToggleGhost && !inst.pattern && <button className={'ol-eye' + (inst.ghost ? ' on' : '')} aria-label={inst.ghost ? `Disable ghost on ${inst.name}` : `Ghost pass-through ${inst.name}`} aria-pressed={!!inst.ghost} data-tip={inst.ghost ? 'Disable ghost' : 'Ghost pass-through'} onClick={() => onToggleGhost(inst)}><Icon name="ghost" small /></button>}
    {button}{flexBadge && <span className="ol-opacity" title="Flexible subassembly occurrence">Flex</span>}{opacityPct !== null && <span className="ol-opacity" title="Instance opacity">{opacityPct}%</span>}{isolationAction?.(inst)}</div> : button;
});

/** An open sub-assembly's nested occurrence row. */
export const InstanceNestedRow = memo(function InstanceNestedRow({ host, row, selected, onToggle, onPick, onEditInPlace, registerRow }: {
  host: string; row: NestedRow; selected: boolean; onToggle(path: string): void; onPick(id: string, additive?: boolean): void; onEditInPlace?(id: string): void;
  registerRow?(path: string, row: HTMLButtonElement | null): void | (() => void);
}) {
  return <div className={'ol-row nested' + (selected ? ' sel' : '')} data-path={row.path} style={{ marginLeft: 12 * row.depth }}>
    <button className="ol-caret" disabled={!row.expandable} aria-expanded={row.expandable ? row.open : undefined} aria-label={`${row.open ? 'Hide' : 'Show'} the parts of ${row.name}`} onClick={() => onToggle(row.path)}>
      <Icon name={row.open ? 'expand_more' : 'chevron_right'} small /></button>
    <button data-browser-instance-path={row.path} ref={element => registerRow?.(row.path, element)} className={'ol instance nested' + (selected ? ' sel' : '')} aria-label={row.label} data-path={row.path} title={row.path} onClick={() => onPick(row.path)} onDoubleClick={e => { if (!onEditInPlace) return; e.stopPropagation(); onEditInPlace(host); }}>
      <Icon name="widgets" small />{row.name}</button></div>;
});

/** The only selected part's bearing, to edit. */
export const InstanceBearingRow = memo(function InstanceBearingRow({ inst, index, selected, locked, onEdit, iconFor }: {
  inst: PartInstance; index: number; selected: boolean; locked: boolean; onEdit(id: string, index: number): void; iconFor(node: ModelNode): string;
}) {
  const node = inst.doc.nodes[index];
  return <button className={'ol ol-step' + (selected ? ' sel' : '')}
    aria-label={`Edit ${inst.name}: ${featureLabel(node, index, inst.doc.nodes)}`} disabled={locked} onClick={() => onEdit(inst.id, index)}>
    <Icon name={iconFor(node)} small />{featureLabel(node, index, inst.doc.nodes)}</button>;
});

export interface InstanceRowsProps {
  instances: readonly PartInstance[];
  open: ReadonlySet<string>;
  onToggle(path: string): void;
  registerRow?(path: string, row: HTMLButtonElement | null): void | (() => void);
  selection: readonly string[];
  edit: { owner: string; index: number } | null;
  locked: boolean;
  onPick(id: string, additive?: boolean): void;
  onEdit(id: string, index: number): void;
  onEditInPlace?(id: string): void;
  onToggleHidden?(inst: PartInstance): void;
  onToggleGhost?(inst: PartInstance): void;
  isolationAction?(inst: PartInstance): ReactNode;
  iconFor(node: ModelNode): string;
}

/** Selection read-outs shared by the instance rows. */
export function useInstanceRowState(selection: readonly string[]) {
  const selectedSet = useMemo(() => new Set(selection), [selection]);
  // (The nested part selected, as its host's row takes it: a path is only ever under its first id.)
  const nested = selection.length === 1 && selection[0].includes('/') ? selection[0] : null;
  const singleSelectedId = selection.length === 1 ? selection[0] : null;
  return { selectedSet, nested, singleSelectedId };
}

/** Render a flattened instance / nested / bearing row. */
export function renderInstanceTreeRow(props: InstanceRowsProps, state: ReturnType<typeof useInstanceRowState>, row: ModelTreeRow): ReactNode {
  const { data } = row;
  if (data.kind === 'instance') {
    const inst = props.instances[data.instIndex];
    return <InstanceHostRow inst={inst} selected={state.selectedSet.has(inst.id)} isOpen={!!row.expanded} onToggle={props.onToggle} registerRow={props.registerRow}
      onPick={props.onPick} onEditInPlace={props.onEditInPlace} onToggleHidden={props.onToggleHidden} onToggleGhost={props.onToggleGhost} isolationAction={props.isolationAction} />;
  }
  if (data.kind === 'instance-nested') {
    const host = props.instances[data.instIndex];
    return <InstanceNestedRow host={host.id} row={data.nested} selected={state.nested === data.path} onToggle={props.onToggle} onPick={props.onPick}
      onEditInPlace={props.onEditInPlace} registerRow={props.registerRow} />;
  }
  if (data.kind === 'instance-bearing') {
    const inst = props.instances[data.instIndex];
    return <InstanceBearingRow inst={inst} index={data.node} selected={props.edit?.owner === inst.id && props.edit.index === data.node} locked={props.locked}
      onEdit={props.onEdit} iconFor={props.iconFor} />;
  }
  return null;
}

const NONE: readonly never[] = [];
const NO_BODIES = new Set<string>();

/** The placed parts alone (their own virtualized tree); the Studio panel renders them inside the unified ModelBrowser tree. */
export const OutlinerInstances = memo(function OutlinerInstances(props: InstanceRowsProps) {
  const { instances, open, selection, onToggle } = props;
  const state = useInstanceRowState(selection);
  const rows = useMemo(() => flattenModelTree({
    bodies: NONE, fresh: true, expandedBodies: NO_BODIES, bodySteps: () => NONE, planes: NONE, sketches: NONE, skeletons: NONE,
    instances, openPaths: open, singleSelectedInstance: state.singleSelectedId, cuts: NONE, direct: NONE, omitHeads: true,
  }), [instances, open, state.singleSelectedId]);
  const onExpand = useCallback((row: ModelTreeRow, expand: boolean) => {
    if ((row.data.kind !== 'instance' && row.data.kind !== 'instance-nested') || !row.expandable || !!row.expanded === expand) return false;
    onToggle(row.data.path);
    return true;
  }, [onToggle]);
  return <ModelTree label="Instances" rows={rows} renderRow={row => renderInstanceTreeRow(props, state, row)} onExpand={onExpand} />;
});
