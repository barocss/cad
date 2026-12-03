import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { BASE } from '@barocss/cad-model/assembly/mates';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import { timedPathOf } from '@barocss/cad-model/robot/motion';
import type { useAssembly } from '../../assembly/useAssembly';
import { collectRobotPartMeshes, type EngineClient } from '../../engine/client';
import type { Lanes } from '../../engine/lanes';
import { useRobotExports } from '../../robot/useRobotExports';
import { refuseMotionSweep, timedMotion } from '../../state/motion';
import { useJoints } from '../../state/useJoints';
import { createValueStore, useStoreValue } from '../../state/valueStore';
import type { StudioNotice } from '../studioNotice';
import type { PlacedBodyMap, usePlacedBodyEvaluation } from '../usePlacedBodyEvaluation';

export interface UseStudioRobotMotionParams {
  doc: StudioDoc;
  docGeneration: number;
  bodies: BodyResult[];
  instanceBodies: PlacedBodyMap;
  instanceSources: ReturnType<typeof usePlacedBodyEvaluation>['instanceSources'];
  fresh: boolean;
  busy: boolean;
  massReady: boolean;
  assembly: ReturnType<typeof useAssembly>;
  fileName: string;
  posesInApp: boolean;
  engine: EngineClient;
  lanes: Lanes;
  onNotice: (notice: StudioNotice | null) => void;
}

/**
 * Owns robot exports, joint kinematics, explode store, underlays, and worker-offloaded
 * continuous collision sweeps (`engine.robotSweep`) for frozen robot motions (#915).
 */
export function useStudioRobotMotion({
  doc,
  docGeneration,
  bodies,
  instanceBodies,
  instanceSources,
  fresh,
  busy,
  massReady,
  assembly,
  fileName,
  posesInApp,
  engine,
  lanes,
  onNotice,
}: UseStudioRobotMotionParams) {
  const robotExports = useRobotExports({
    model: { doc, bodies, instanceBodies, instanceSources, fresh, busy, massReady },
    assembly,
    fileName,
    onNotice,
  });
  const { jointTree, robotReady, reportMotionError } = robotExports;

  const loopMotionContext = useMemo(
    () => (jointTree?.loops.length ? { doc, tree: jointTree } : undefined),
    [doc, jointTree],
  );
  const joints = useJoints(jointTree, posesInApp, doc.robot?.motions, loopMotionContext, reportMotionError);
  const { poseStore, workspace, jointFk, motion, motionContact, setMotionContact, contactShown, motionChoice } = joints;

  const chosenMotion = useMemo<{ duration?: number; problem?: string }>(() => {
    const m = motionChoice === null || !jointTree ? undefined : doc.robot?.motions?.find(x => x.name === motionChoice);
    try {
      return m && jointTree ? { duration: timedMotion(timedPathOf(jointTree, m.path), loopMotionContext).duration } : {};
    } catch (error) {
      return { problem: error instanceof Error ? error.message : String(error) };
    }
  }, [motionChoice, jointTree, doc.robot?.motions, loopMotionContext]);

  // RS2 / #915: offload robot continuous collision sweep (`sweepLinks` + `sweepTimed`) to the engine worker.
  useEffect(() => {
    if (!motion || !jointTree || !robotReady) {
      lanes.cancel('robot:sweep');
      setMotionContact(null);
      return;
    }
    try {
      refuseMotionSweep(jointTree);
    } catch (error) {
      setMotionContact(null);
      onNotice({ title: 'Motion contact check refused', hint: error instanceof Error ? error.message : String(error), detail: '' });
      return;
    }

    const partMeshes = collectRobotPartMeshes(jointTree, p => (p === BASE ? bodies : instanceBodies.get(p)?.bodies));
    let cancelled = false;
    void lanes.run('robot:sweep', { revision: 0, source: 'robot:sweep' }, () =>
      engine.robotSweep({ tree: jointTree, partMeshes, path: motion.path }),
    ).then(reply => {
      if (cancelled || reply.stale) return;
      if ('error' in reply.result) {
        if (reply.result.error === 'stopped') return;
        setMotionContact(null);
        onNotice({ title: 'Motion contact check refused', hint: reply.result.error, detail: '' });
        return;
      }
      const r = reply.result.sweep;
      setMotionContact(r.toi !== undefined && r.links ? { toi: r.toi, links: r.links } : null);
      if (r.exhausted) {
        onNotice({
          title: 'Motion contact check not certified',
          hint: `The sweep ran out of its sample budget at t ${r.exhausted.t.toFixed(3)} s: the motion is neither clear nor in contact.`,
          detail: '',
        });
      }
    });

    return () => {
      cancelled = true;
      lanes.cancel('robot:sweep');
    };
  }, [motion, jointTree, robotReady, bodies, instanceBodies, engine, lanes, setMotionContact, onNotice]);

  const underlaysShown = useMemo(() => (doc.underlays ?? []).filter(u => !u.hidden).map(u => {
    const p = u.plane ?? { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
    const n = p.normal, x = p.xAxis;
    const y: Vec3 = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
    const at = (q: readonly number[]): Vec3 => [
      p.origin[0] + q[0] * x[0] + q[1] * y[0],
      p.origin[1] + q[0] * x[1] + q[1] * y[1],
      p.origin[2] + q[0] * x[2] + q[1] * y[2],
    ];
    const dirOf = (deg: number, quarter: number): Vec3 => {
      const t = (deg + quarter) * Math.PI / 180;
      return [Math.cos(t) * x[0] + Math.sin(t) * y[0], Math.cos(t) * x[1] + Math.sin(t) * y[1], Math.cos(t) * x[2] + Math.sin(t) * y[2]];
    };
    return {
      id: u.id,
      lines: u.polylines.map(l => l.map(at)),
      texts: u.texts.map(t => ({ at: at(t.at), dir: dirOf(t.angle, 0), up: dirOf(t.angle, 90), text: t.text, height: t.height })),
    };
  }), [doc.underlays]);

  const workspaceCloud = useMemo(() => {
    if (!workspace) return null;
    const best = Math.max(0, ...workspace.voxels.map(v => v.w));
    return workspace.voxels.map(v => ({ at: v.c as Vec3, t: best > 0 ? v.w / best : 0 }));
  }, [workspace]);

  const explodeStore = useMemo(() => createValueStore(0), [docGeneration]);
  const explode = useStoreValue(explodeStore, posesInApp);
  const setExplode = explodeStore.set;
  const exploded = useSyncExternalStore(explodeStore.subscribe, () => explodeStore.get() !== 0);

  useEffect(() => {
    if (import.meta.env.DEV) {
      (window as unknown as { __studioSetExplode: (k: number) => void }).__studioSetExplode = setExplode;
    }
  }, [setExplode]);

  return {
    robotExports,
    jointTree,
    robotReady,
    loopMotionContext,
    joints,
    poseStore,
    workspace,
    jointFk,
    motion,
    motionContact,
    contactShown,
    chosenMotion,
    underlaysShown,
    workspaceCloud,
    explodeStore,
    explode,
    exploded,
  };
}
