import type { Dispatch, SetStateAction, RefObject } from 'react';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { selectedBodies, type Command, type Ctx, type Selection, type Values } from '@barocss/cad-model/app/commands';
import { rotateCommand } from '@barocss/cad-model/app/rotateCommand';
import { readMeasureTarget, sameMeasureOccurrence, type MeasureTarget, type PlacedMeasureSource } from '../app/measureTargets';
import { lookOf, withLook } from '@barocss/cad-model/app/bodies';
import { isPlanarPrintFaceCandidate } from '@barocss/cad-model/mfg';
import { emptySel } from '../app/studioConstants';
import { edgeRotationValues } from '../app/edgeRotation';
import type { ViewportMenu } from '../viewport/useViewportPicking';
import type { ViewportHandle } from '../viewport/Viewport';
import type { SelectOtherCandidate } from '../viewport/selectOther';
import { ContextMenu } from './ContextMenu';
interface ViewContextMenuProps {
  model: { doc: StudioDoc; bodies: BodyResult[]; ctx: Ctx; placed?: ReadonlyMap<string, PlacedMeasureSource>; placedMeasureContextReady(): boolean; canRotateAtEdge(): boolean };
  menu: ViewportMenu | null;
  setMenu(value: null): void;
  viewport: RefObject<ViewportHandle | null>;
  onAskAi?(menu: ViewportMenu): void;
  onShowHiddenUnderCursor?(): void;
  onOpenSelectOther?(at: { x: number; y: number }, candidates: SelectOtherCandidate[]): void;
  onEditInPlace?(id: string): void;
  onPrintFace?(): void;
  isolation?: { canIsolate: boolean; active: boolean; toggle(): void };
  changes: { commit(next: StudioDoc): boolean; start(command: Command, initial?: Values): void; deleteSelection(): void; setSelection: Dispatch<SetStateAction<Selection>>; setMeasure: Dispatch<SetStateAction<MeasureTarget[] | null>>; setEditNode(value: null): void };
}
export function ViewContextMenu({ model, menu, setMenu, viewport, onAskAi, onShowHiddenUnderCursor, onOpenSelectOther, onEditInPlace, onPrintFace, isolation, changes }: ViewContextMenuProps) {
  const { doc, bodies, ctx, placed } = model;
  const { commit, start, deleteSelection, setSelection, setMeasure, setEditNode } = changes;
  const source = menu?.measureSource;
  const picked = source?.doc === doc ? source.target : null;
  const occurrence = picked?.occurrence;
  const part = occurrence && placed?.get(occurrence.id);
  const measureBodies = occurrence ? part?.bodies : bodies;
  const target = picked && measureBodies && (!occurrence || (part && sameMeasureOccurrence(occurrence, part.inst) && !part.hidden.has(picked.body)))
    && measureBodies[picked.pick.body]?.mesh === picked.mesh && readMeasureTarget(picked, doc, measureBodies) ? picked : null;
  const pickedFace = !occurrence && menu?.selection.faces[0]
    ? bodies[menu.selection.faces[0].body]?.mesh.faces[menu.selection.faces[0].face]
    : undefined;
  const canPrintFace = Boolean(onPrintFace && !menu?.viewOnly && isPlanarPrintFaceCandidate(pickedFace));
  const edgeRotation = menu?.title === 'EDGE' && target && model.canRotateAtEdge() ? edgeRotationValues(ctx, target) : undefined;
  const startMeasure = (target: MeasureTarget) => {
    if (target.occurrence && !model.placedMeasureContextReady()) return;
    setMeasure([target]);
    setSelection(emptySel);
    setEditNode(null);
  };
  return <>      {menu && <ContextMenu at={menu.at} title={menu.title} commands={!menu.viewOnly} ctx={{ ...ctx, selection: menu.selection }} onClose={() => setMenu(null)}
        onRun={c => { setMenu(null); start(c); }}
        actions={[
          ...(menu.instanceId && onEditInPlace ? [{ label: 'Edit in place', icon: 'edit', run: () => {
            const id = menu.instanceId!;
            setMenu(null);
            onEditInPlace(id);
          } }] : []),
          ...(onAskAi ? [{ label: 'Ask AI here…', icon: 'chat', shortcut: '⌘K', run: () => {
            const current = menu;
            setMenu(null);
            onAskAi(current);
          } }] : []),
          ...(onOpenSelectOther && menu.selectOtherCandidates?.length ? [{ label: 'Select Other…', icon: 'layers', shortcut: 'Hold', run: () => {
            const at = menu.at;
            const list = menu.selectOtherCandidates!;
            setMenu(null);
            onOpenSelectOther(at, list);
          } }] : []),
          ...(edgeRotation ? [{ label: 'Rotate about edge', icon: 'cad-rotate', run: () => {
            setMenu(null);
            if (model.canRotateAtEdge()) start(rotateCommand, edgeRotation);
          } }] : []),
          ...(canPrintFace ? [{ label: 'Print Face (Z=0)', icon: 'print', shortcut: 'Ctrl+B', run: () => {
            setMenu(null);
            onPrintFace!();
          } }] : []),
          { label: 'Frame all', icon: 'fit_screen', shortcut: 'F', run: () => viewport.current?.fit() },
          { label: 'Isometric view', icon: 'view_in_ar', run: () => viewport.current?.setView('iso') },
          { label: 'Top view', icon: 'crop_square', run: () => viewport.current?.setView('top') },
          ...(target ? [{ label: 'Measure from here', icon: 'cad-measure', shortcut: '⇧M', run: () => startMeasure(target) }] : []),
          ...(!menu.viewOnly ? (() => {
            // On a body: hide it, show it alone, delete it; with something hidden: show everything again.
            const picked = selectedBodies(menu.selection).filter(i => bodies[i]), anyHidden = bodies.some(b => lookOf(doc, b).hidden), anyGhost = bodies.some(b => lookOf(doc, b).ghost);
            const hideAll = (keep: (i: number) => boolean) => commit(bodies.reduce((d, b, i) => withLook(d, b, { hidden: !keep(i) }), doc));
            const toggleGhostPicked = () => commit(picked.reduce((d, i) => withLook(d, bodies[i], { ghost: !lookOf(doc, bodies[i]).ghost }), doc));
            return [
              ...(picked.length ? [{ label: picked.length > 1 ? 'Hide bodies' : 'Hide body', icon: 'visibility_off', run: () => { hideAll(i => !picked.includes(i) && !lookOf(doc, bodies[i]).hidden); setSelection(emptySel); } },
                { label: picked.every(i => lookOf(doc, bodies[i]).ghost) ? 'Disable ghost' : 'Ghost pass-through', icon: 'ghost', run: toggleGhostPicked },
                ...(isolation && isolation.canIsolate ? [{ label: isolation.active ? 'Restore view' : 'Isolate selection', icon: 'filter_center_focus', run: isolation.toggle }] : []),
                { label: 'Show only this', icon: 'filter_center_focus', run: () => hideAll(i => picked.includes(i)) },
                { label: 'Delete', icon: 'delete', shortcut: 'Del', run: () => deleteSelection() }] : []),
              ...((anyHidden || anyGhost) && onShowHiddenUnderCursor ? [{ label: 'Show hidden under cursor', icon: 'visibility', shortcut: 'Alt+H', run: onShowHiddenUnderCursor }] : []),
              ...(anyHidden ? [{ label: 'Show all bodies', icon: 'visibility', run: () => hideAll(() => true) }] : []),
            ];
          })() : []),
          { label: 'Clear selection', icon: 'deselect', shortcut: 'Esc', run: () => setSelection(emptySel) },
        ]} />}</>;
}
