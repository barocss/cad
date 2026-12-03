import type { Dispatch, MouseEvent, SetStateAction } from 'react';
import type { Selection } from '@barocss/cad-model/app/commands';
import { sweepPath } from '@barocss/cad-model/app/profileCommands';
import { featureLabel } from '@barocss/cad-model/doc';
import type { DirectGeometry } from '@barocss/cad-model/engine/direct';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { constructionPlaneIndices } from '@barocss/cad-model/engine';
import { emptySel } from '../app/studioConstants';
import { Icon } from './atoms';

export interface ConstructionPlaneBrowserRowsProps {
  doc: StudioDoc;
  editNode: number | null;
  locked: boolean;
  onEdit(index: number, event: MouseEvent<HTMLButtonElement>): void;
}

/** One construction plane row of the Model tree. */
export function ConstructionPlaneRow({ doc, index, editNode, locked, onEdit }: Omit<ConstructionPlaneBrowserRowsProps, 'doc'> & { doc: StudioDoc; index: number }) {
  const label = featureLabel(doc.nodes[index], index, doc.nodes);
  const active = editNode === index ? ' sel' : '';
  return <div className={'ol-row' + active}>
    <span className="ol-eye"><Icon name="cad-sketch" small /></span>
    <button className={'ol' + active} disabled={locked} title={label} onClick={event => onEdit(index, event)}>{label}</button>
  </div>;
}

export function ConstructionPlaneBrowserRows({ doc, editNode, locked, onEdit }: ConstructionPlaneBrowserRowsProps) {
  const indices = constructionPlaneIndices(doc.nodes);
  if (!indices.length) return null;
  return <>
    <div className="ol-head">Construction planes</div>
    {indices.map(index => <ConstructionPlaneRow key={'cp' + index} doc={doc} index={index} editNode={editNode} locked={locked} onEdit={onEdit} />)}
  </>;
}

export interface SkeletonBrowserRow {
  index: number;
  key: string;
  name: string;
  title?: string;
  hidden?: boolean;
}

export interface SkeletonBrowserRowsProps {
  items: readonly SkeletonBrowserRow[];
  selected?: readonly number[];
  onPick(index: number, additive: boolean): void;
  onToggleHidden(key: string): void;
  onEdit?(index: number): void;
}

/** One skeleton row of the Model tree. */
export function SkeletonRow({ item, selected, onPick, onToggleHidden, onEdit }: Omit<SkeletonBrowserRowsProps, 'items'> & { item: SkeletonBrowserRow }) {
  const active = selected?.includes(item.index) ? ' sel' : '';
  const hiddenClass = item.hidden ? ' hidden-obj' : '';
  return <div className={'ol-row' + active + hiddenClass}>
    <button
      type="button"
      className="ol-eye"
      aria-label={item.hidden ? `Show ${item.name}` : `Hide ${item.name}`}
      aria-pressed={!!item.hidden}
      data-tip={item.hidden ? 'Show' : 'Hide'}
      onClick={() => onToggleHidden(item.key)}
    >
      <Icon name={item.hidden ? 'visibility_off' : 'visibility'} small />
    </button>
    <button
      type="button"
      className={'ol' + active + hiddenClass}
      title={item.title ?? item.name}
      onClick={event => onPick(item.index, event.shiftKey)}
      onDoubleClick={onEdit ? () => onEdit(item.index) : undefined}
    >
      <Icon name="cad-sketch3d" small />
      <span className="ol-label">{item.name}</span>
    </button>
  </div>;
}

export function SkeletonBrowserRows({ items, ...rest }: SkeletonBrowserRowsProps) {
  if (!items.length) return null;
  return <>
    <div className="ol-head">Skeletons</div>
    {items.map(item => <SkeletonRow key={'sk' + item.key} item={item} {...rest} />)}
  </>;
}

export interface SketchBrowserRowsProps {
  indices: readonly number[];
  selected?: readonly number[];
  highlightedIndices?: readonly number[];
  onPick(index: number, additive: boolean): void;
}

/** One free sketch row of the Model tree. */
export function SketchRow({ index, selected, readers, onPick }: { index: number; selected?: readonly number[]; readers: ReadonlySet<number>; onPick(index: number, additive: boolean): void }) {
  const active = selected?.includes(index) ? ' sel' : '';
  const isReader = readers.has(index);
  const cls = active + (isReader ? ' param-reader-highlight' : '');
  return <div className={'ol-row' + cls}>
    <span className="ol-eye"><Icon name="cad-sketch" small /></span>
    <button data-node-index={index} data-param-reader={isReader ? 'true' : undefined} className={'ol' + cls} onClick={event => onPick(index, event.shiftKey)}>Sketch {index + 1}</button>
  </div>;
}

export function SketchBrowserRows({ indices, selected, highlightedIndices, onPick }: SketchBrowserRowsProps) {
  if (!indices.length) return null;
  const readerSet = new Set(highlightedIndices ?? []);
  return <>
    <div className="ol-head">Sketches</div>
    {indices.map(index => <SketchRow key={'s' + index} index={index} selected={selected} readers={readerSet} onPick={onPick} />)}
  </>;
}

export interface DirectBrowserRowsProps {
  doc: StudioDoc;
  selected: readonly string[];
  actions: {
    retarget(input: { path: string }): boolean;
    commit(next: DirectGeometry, selected: string[]): boolean;
    selectGeometry: Dispatch<SetStateAction<string[]>>;
    selectModel: Dispatch<SetStateAction<Selection>>;
  };
}

/** One direct curve / surface row of the Model tree. */
export function DirectRow({ doc, object, selected, actions }: DirectBrowserRowsProps & { object: DirectGeometry['objects'][number] }) {
  const direct = doc.direct!;
  return <button className={'ol direct' + (selected.includes(object.id) ? ' sel' : '') + (object.hidden ? ' hidden-obj' : '')}
    title={object.hidden ? 'Hidden: click to show' : object.name}
    onClick={event => {
      const { id } = object;
      if (actions.retarget({ path: id })) return;
      if (object.hidden) {
        actions.commit({ ...direct, objects: direct.objects.map(item => item.id === id ? { ...item, hidden: false } : item) }, [id]);
        return;
      }
      const additive = event.shiftKey;
      const keepProfile = !additive && typeof sweepPath(doc, [id]) !== 'string';
      actions.selectModel(previous => keepProfile && previous.sketches?.length === 1 && !previous.profileRegions?.indices.length
        ? { ...emptySel, sketches: previous.sketches } : emptySel);
      actions.selectGeometry(previous => additive ? (previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id]) : [id]);
    }}><Icon name={object.hidden ? 'visibility_off' : 'gesture'} small />{object.name}</button>;
}

export function DirectBrowserRows(props: DirectBrowserRowsProps) {
  const { direct } = props.doc;
  if (!direct?.objects.length) return null;
  return <>
    <div className="ol-head">Curves and surfaces</div>
    {direct.objects.map(object => <DirectRow key={object.id} {...props} object={object} />)}
  </>;
}
