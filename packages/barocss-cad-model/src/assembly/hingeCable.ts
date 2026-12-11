import {
  qualifyHingeCableRoute,
  type CableObstacleBox,
  type HingeCableRouteReport,
  type RoundedCableGuideSpec,
} from '@barocss/cad';
import type { StudioDoc } from '../doc/types';
import { evaluateDoc } from '../engine/evaluate';

export interface DocHingeCableOptions {
  readonly guideRadiusOverrideMM?: number;
  readonly expectedGeometryRevision?: string;
  readonly actualGeometryRevision?: string;
  readonly samplingAborted?: boolean;
  readonly sampleCount?: number;
}

/**
 * Checks whether a StudioDoc carries a hinge cable qualification setup (parameters + hinged enclosure instances).
 */
export function hasDocHingeCableRoute(doc: StudioDoc): boolean {
  const p = doc.parameters;
  return (
    typeof p.hingeCableCutLengthMM === 'number'
    && typeof p.hingeCableMinDeg === 'number'
    && typeof p.hingeCableMaxDeg === 'number'
    && Array.isArray(doc.instances)
    && doc.instances.length >= 2
  );
}

/**
 * Evaluates a hinged enclosure's cable route directly from the StudioDoc's real evaluated instances
 * (resolving anchor occurrence ownership and 3D obstacle bounding boxes fail-closed).
 */
export function evaluateDocHingeCableRoute(
  doc: StudioDoc,
  options?: DocHingeCableOptions,
): HingeCableRouteReport | null {
  if (!hasDocHingeCableRoute(doc)) return null;
  const p = doc.parameters;
  const instances = doc.instances ?? [];
  const fixedInst = instances.find(i => i.id === 'housing');
  const movingInst = instances.find(i => i.id === 'lid');

  const obstacles: CableObstacleBox[] = [];
  for (const inst of instances) {
    if (inst.id === 'housing' || inst.id === 'lid' || inst.id.startsWith('guide') || inst.id.startsWith('cable')) continue;
    const res = evaluateDoc(inst.doc, 1);
    if (!res.ok || !res.bodies.length) continue;
    const b = res.bodies[0].mesh.bounds;
    const pos = inst.position ?? [0, 0, 0];
    obstacles.push({
      partId: inst.name ?? inst.id,
      occurrenceId: inst.id,
      minMM: [b.min[0] + pos[0], b.min[1] + pos[1], b.min[2] + pos[2]],
      maxMM: [b.max[0] + pos[0], b.max[1] + pos[1], b.max[2] + pos[2]],
    });
  }

  const guideRadius = options?.guideRadiusOverrideMM ?? p.hingeCableGuideRadiusMM;
  const minBend = p.hingeCableMinBendRadiusMM ?? 10;
  const guide: RoundedCableGuideSpec | undefined = typeof guideRadius === 'number'
    ? { guideId: 'quarter-turn-guide', radiusMM: guideRadius, minBendRadiusMM: minBend, sweepAngleDeg: 90 }
    : undefined;

  return qualifyHingeCableRoute({
    routeId: 'hinge-display-cable',
    hingeOriginMM: [0, 0, 0],
    hingeAxis: [0, 0, 1],
    fixedAnchor: fixedInst
      ? {
          occurrenceId: fixedInst.id,
          anchorId: 'anchor_fixed',
          pointMM: [p.hingeFixedAnchorX ?? 30, p.hingeFixedAnchorY ?? 0, p.hingeFixedAnchorZ ?? 0],
        }
      : null,
    movingAnchorAtZero: movingInst
      ? {
          occurrenceId: movingInst.id,
          anchorId: 'anchor_moving',
          pointMM: [p.hingeMovingAnchorX ?? 10, p.hingeMovingAnchorY ?? 0, p.hingeMovingAnchorZ ?? 0],
        }
      : null,
    cutLengthMM: p.hingeCableCutLengthMM,
    cableRadiusMM: p.hingeCableRadiusMM ?? 1.0,
    minClearanceMM: p.hingeCableMinClearanceMM ?? 0.5,
    minDeg: p.hingeCableMinDeg,
    maxDeg: p.hingeCableMaxDeg,
    sampleCount: options?.sampleCount ?? (p.hingeCableSampleCount ?? 19),
    guide,
    obstacles,
    expectedGeometryRevision: options?.expectedGeometryRevision,
    actualGeometryRevision: options?.actualGeometryRevision,
    samplingAborted: options?.samplingAborted,
  });
}

/**
 * Updates the hinged lid instance rotation around the Z hinge axis to inspect any sampled pose live in CAD Studio.
 */
export function setDocHingePoseAngle(doc: StudioDoc, angleDeg: number): StudioDoc {
  const instances = doc.instances ?? [];
  const nextInstances = instances.map(inst => {
    if (inst.id !== 'lid') return inst;
    return {
      ...inst,
      rotation: [0, 0, angleDeg] as [number, number, number],
    };
  });
  return {
    ...doc,
    parameters: {
      ...doc.parameters,
      hingeActivePoseDeg: angleDeg,
    },
    instances: nextInstances,
  };
}
