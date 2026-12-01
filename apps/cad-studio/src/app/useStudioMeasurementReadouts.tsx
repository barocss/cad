import { useMemo, useRef, useState } from 'react';
import type { DrivenDimensionSpec, StudioDoc } from '@barocss/cad-model/engine/doc';
import { setDrivenDimension } from '@barocss/cad-model/engine/parameters';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { ProjectStore } from '../storage/store';
import { measurementLineFor, type useLiveMeasurement } from '../state/useLiveMeasurement';
import { usePinnedFaceReadout, usePinnedFaceSession } from '../state/usePinnedFaceMeasurement';
import { usePinnedMass } from '../state/usePinnedMass';
import { MeasurementInspector, PinnedMeasurement } from '../ui/MeasurementInspector';
import { MeshCircleInspector } from '../ui/MeshCircleInspector';
import { PinnedMassControls } from '../ui/PinnedMassControls';
import type { MeasurePickFilter } from '../ui/measurePickHint';
import type { MeasureTarget } from './measureTargets';
import { useMeshCircleMeasurement, type MeshCircleHit, type MeshCircleMode } from './useMeshCircleMeasurement';

export function useStudioMeasurementSession(generation: number, worker: number, project: ProjectStore | null) {
  // A null target list means the measurement tool is closed.
  const [measure, setMeasure] = useState<MeasureTarget[] | null>(null);
  const meshCirclePick = useRef<((hit: MeshCircleHit) => boolean) | null>(null);
  const [measurementFocus, setMeasurementFocus] = useState(false);
  const measureNativeReady = useRef(false);
  const pinnedFaces = usePinnedFaceSession(generation, worker, project);
  return {
    generation, worker, project, measure, setMeasure, meshCirclePick, measurementFocus, setMeasurementFocus,
    measureNativeReady, pinnedFaces, clearPinnedFaces: pinnedFaces.clear,
  };
}

interface MeasurementReadouts {
  session: ReturnType<typeof useStudioMeasurementSession>;
  model: { doc: StudioDoc; bodies: readonly BodyResult[]; isCurrent(): boolean };
  live: ReturnType<typeof useLiveMeasurement>;
  view: { showActive: boolean; showPin: boolean; nativeReady: boolean; meshCircleReady: boolean; pickFilter: MeasurePickFilter };
  mass: { show: boolean; idle: boolean; current: boolean; canPin: boolean; selected: readonly number[]; material: string };
  onSaveDrivenDimension?(name: string, spec: DrivenDimensionSpec): void;
}

/** Keep session-owned measurement tools and overlays bound to the displayed model. */
export function useStudioMeasurementReadouts({ session, model, live, view, mass, onSaveDrivenDimension }: MeasurementReadouts) {
  const { generation, worker, project, measure, setMeasure, pinnedFaces, meshCirclePick, measureNativeReady } = session;
  const { doc, bodies, isCurrent } = model;
  const massSession = useMemo(() => ({}), [generation, worker, project]);
  const massPin = usePinnedMass({ session: massSession, doc, bodies, current: mass.current,
    canPin: mass.canPin, selected: mass.selected, material: mass.material });

  const meshSession = useMemo(() => ({}), [worker, generation, project]);
  const meshCircle = useMeshCircleMeasurement(doc, bodies, meshSession, measure !== null, view.meshCircleReady);
  meshCirclePick.current = meshCircle.pick;
  measureNativeReady.current = view.nativeReady;
  const pinnedReadout = usePinnedFaceReadout({ session: pinnedFaces, doc, bodies, ready: view.nativeReady,
    picks: live.picks, targetCount: measure?.length,
    isCurrent: () => measureNativeReady.current && isCurrent(), stopMeasuring: () => setMeasure(null) });

  const close = () => setMeasure(null);
  const changeCircle = (circle: MeshCircleMode, targets: MeasureTarget[] | null) => {
    meshCircle.choose(circle);
    setMeasure(targets);
  };
  const hasActiveMeasurement = Boolean(view.showActive && measure);
  const showPinnedMass = Boolean(mass.show && (massPin.pinned || mass.idle));
  const showPinnedFace = Boolean(view.showPin && pinnedFaces.pair && !measure);
  const buildDrivenSpec = (): DrivenDimensionSpec | null => {
    const picks = live.picks;
    if (!picks?.length) return null;
    if (picks.length === 2 && picks.every(p => p.face !== undefined)) {
      const ba = bodies[picks[0].body], bb = bodies[picks[1].body];
      const fa = ba?.mesh.faces[picks[0].face!], fb = bb?.mesh.faces[picks[1].face!];
      const faceA = fa?.nativePlaneName ?? fa?.name;
      const faceB = fb?.nativePlaneName ?? fb?.name;
      if (!ba?.ref || !bb?.ref || !faceA || !faceB) return null;
      return {
        kind: 'face-distance',
        a: { body: ba.ref, face: faceA },
        b: { body: bb.ref, face: faceB },
        mode: live.result?.normalDistance !== undefined ? 'normal' : 'min',
      };
    }
    if (picks.length === 1 && picks[0].edge !== undefined) {
      const b = bodies[picks[0].body];
      const e = b?.mesh.edges[picks[0].edge!];
      const edgeName = e?.names[0];
      if (!b?.ref || !edgeName) return null;
      return { kind: 'edge-length', target: { body: b.ref, edge: edgeName } };
    }
    return null;
  };
  const drivenSpec = onSaveDrivenDimension ? buildDrivenSpec() : null;
  const handleSaveDriven = drivenSpec && onSaveDrivenDimension
    ? (rawName: string): { ok: true } | { error: string } => {
        const name = rawName.trim();
        try {
          setDrivenDimension(doc, name, drivenSpec);
          onSaveDrivenDimension(name, drivenSpec);
          close();
          return { ok: true };
        } catch (err) {
          return { error: err instanceof Error ? err.message.replace(/^\[\w+\] /, '') : String(err) };
        }
      }
    : undefined;
  const panel = hasActiveMeasurement && measure ? (
    meshCircle.mode
      ? <MeshCircleInspector state={meshCircle.state} ready={meshCircle.ready}
          requireStl={meshCircle.mode === 'stl'} onRequireStl={checked => changeCircle(checked ? 'stl' : 'evaluated', [])}
          onReset={meshCircle.reset} onBack={() => changeCircle(null, [])} onClose={() => changeCircle(null, null)} />
      : <MeasurementInspector onMeshCircle={() => changeCircle('evaluated', [])}
          pickFilter={view.pickFilter} targets={measure} items={live.items ?? []} measured={live.result}
          approximateDistance={live.approximateDistance} onClose={close} onPin={pinnedReadout.pin}
          canSaveDriven={!!handleSaveDriven} onSaveDriven={handleSaveDriven} />
  ) : null;
  const pinnedPanel = (showPinnedMass || showPinnedFace) ? <>
    {showPinnedMass && <PinnedMassControls pinned={massPin.pinned} result={massPin.result}
      canPin={massPin.canPin} onPin={massPin.pin} onClear={massPin.clear} />}
    {showPinnedFace && <PinnedMeasurement distance={pinnedReadout.result?.normalDistance ?? null}
      onClear={pinnedFaces.clear} />}
  </> : null;
  return {
    hasActiveMeasurement,
    panel,
    pinnedPanel,
    measurementLine: measurementLineFor(measure ? live.result : pinnedReadout.result, measure !== null && live.approximateDistance),
    centreOfMass: mass.show && massPin.result?.ok ? massPin.result.centroid : null,
  };
}
