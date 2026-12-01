import { useMemo, type RefObject } from 'react';
import { lookOf } from '@barocss/cad-model/app/bodies';
import type { InspectionView, StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { RenderCamera } from '@barocss/cad-model/engine/render';
import type { ProjectStore } from '../storage/store';
import { useNamedInspection } from '../state/useNamedInspection';

interface InspectionInputs {
  model: {
    doc: StudioDoc;
    evaluated: StudioDoc;
    bodies: readonly BodyResult[];
    selected: readonly number[];
  };
  session: { generation: number; worker: number; project: ProjectStore | null };
  availability: { pending: boolean; blocked: boolean };
  live: { doc: RefObject<StudioDoc>; worker: RefObject<number>; open: RefObject<object>; opening(): boolean };
  getCamera(): RenderCamera | null;
  commitViews(next: readonly InspectionView[]): boolean;
  onClaimCamera?(): void;
}

const EMPTY_VIEWS: readonly InspectionView[] = [];

/** Tie persisted named inspection views to the current Model, document, and open intent. */
export function useStudioInspectionViews({ model, session, availability, live, getCamera, commitViews, onClaimCamera }: InspectionInputs) {
  const { doc, bodies, selected } = model;
  const { generation, worker, project } = session;
  const owner = useMemo(() => ({}), [generation, worker, project]);
  const visible = useMemo(() => bodies.map(body => ({ key: body.key, mesh: body.mesh, hidden: !!lookOf(doc, body).hidden })), [bodies, doc]);
  const savedViews = doc.inspectionViews ?? EMPTY_VIEWS;
  const persist = useMemo(() => ({
    views: savedViews,
    commit: (next: readonly { id: string; name: string; camera: RenderCamera; visibleKeys: readonly string[] }[]) =>
      commitViews(next.map(view => ({ id: view.id, name: view.name, camera: view.camera, visibleKeys: [...view.visibleKeys] }))),
  }), [savedViews, commitViews]);
  const reason = availability.pending ? 'Wait for the current Model result.'
    : availability.blocked || doc.instances?.length || !bodies.length
      || bodies.some(body => body.topology?.kind !== 'solid' || body.ref?.side !== 'solid'
        || !doc.nodes[body.ref.node]?.id || doc.nodes[body.ref.node]?.held || doc.nodes[body.ref.node]?.suppressed)
      ? 'Inspection views require ordinary base solids in idle Model view.' : undefined;
  const openIntent = live.open.current;
  const inspection = useNamedInspection({
    owner,
    bodies: visible,
    reason,
    getCamera,
    isCurrent: () => live.doc.current === doc && live.worker.current === worker && live.open.current === openIntent && !live.opening(),
    persist,
    onClaimCamera,
  });
  return { ...inspection, selectedKeys: selected.flatMap(index => bodies[index] ? [bodies[index].key] : []) };
}
