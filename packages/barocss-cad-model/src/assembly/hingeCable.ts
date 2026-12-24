import {
  qualifyHingeCableRoute,
  type CableObstacleBox,
  type HingeCableRouteReport,
  type RoundedCableGuideSpec,
} from '@barocss/cad';
import type { StudioDoc } from '../doc/types';
import { evaluateDoc } from '../engine/evaluate';
import { axisAngle, clean, DEG, eulerOf, matMul, rotationMatrix } from '../engine/placement';

export interface DocHingeCableOptions {
  readonly guideRadiusOverrideMM?: number;
  readonly expectedGeometryRevision?: string;
  readonly actualGeometryRevision?: string;
  readonly samplingAborted?: boolean;
  readonly sampleCount?: number;
}

function resolveHingeFrame(p: Readonly<Record<string, number>>): {
  origin: [number, number, number];
  axis: [number, number, number];
} {
  const origin: [number, number, number] = [
    typeof p.hingeOriginX === 'number' && Number.isFinite(p.hingeOriginX) ? p.hingeOriginX : 0,
    typeof p.hingeOriginY === 'number' && Number.isFinite(p.hingeOriginY) ? p.hingeOriginY : 0,
    typeof p.hingeOriginZ === 'number' && Number.isFinite(p.hingeOriginZ) ? p.hingeOriginZ : 0,
  ];
  const ax = typeof p.hingeAxisX === 'number' && Number.isFinite(p.hingeAxisX) ? p.hingeAxisX : 0;
  const ay = typeof p.hingeAxisY === 'number' && Number.isFinite(p.hingeAxisY) ? p.hingeAxisY : 0;
  const az = typeof p.hingeAxisZ === 'number' && Number.isFinite(p.hingeAxisZ) ? p.hingeAxisZ : 1;
  const n = Math.hypot(ax, ay, az);
  const axis: [number, number, number] = n > 1e-12 ? [ax / n, ay / n, az / n] : [0, 0, 1];
  return { origin, axis };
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
 * (resolving anchor occurrence ownership and 3D rotated/multi-body obstacle bounding boxes fail-closed).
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
  const { origin: hingeOrigin, axis: hingeAxis } = resolveHingeFrame(p);

  const obstacles: CableObstacleBox[] = [];
  for (const inst of instances) {
    if (inst.id === 'housing' || inst.id === 'lid' || inst.id.startsWith('guide') || inst.id.startsWith('cable')) continue;
    const res = evaluateDoc(inst.doc, 1);
    if (!res.ok || !res.bodies.length) continue;
    const pos = inst.position ?? [0, 0, 0];
    const R = rotationMatrix(inst.rotation ?? [0, 0, 0]);
    for (const body of res.bodies) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      const vp = body.mesh.positions;
      if (vp && vp.length >= 3) {
        for (let k = 0; k + 2 < vp.length; k += 3) {
          const lx = vp[k], ly = vp[k + 1], lz = vp[k + 2];
          const wx = R[0] * lx + R[1] * ly + R[2] * lz + pos[0];
          const wy = R[3] * lx + R[4] * ly + R[5] * lz + pos[1];
          const wz = R[6] * lx + R[7] * ly + R[8] * lz + pos[2];
          if (wx < minX) minX = wx;
          if (wy < minY) minY = wy;
          if (wz < minZ) minZ = wz;
          if (wx > maxX) maxX = wx;
          if (wy > maxY) maxY = wy;
          if (wz > maxZ) maxZ = wz;
        }
      } else {
        const b = body.nativeBounds ?? body.mesh.bounds;
        for (let mask = 0; mask < 8; mask++) {
          const lx = mask & 1 ? b.max[0] : b.min[0];
          const ly = mask & 2 ? b.max[1] : b.min[1];
          const lz = mask & 4 ? b.max[2] : b.min[2];
          const wx = R[0] * lx + R[1] * ly + R[2] * lz + pos[0];
          const wy = R[3] * lx + R[4] * ly + R[5] * lz + pos[1];
          const wz = R[6] * lx + R[7] * ly + R[8] * lz + pos[2];
          if (wx < minX) minX = wx;
          if (wy < minY) minY = wy;
          if (wz < minZ) minZ = wz;
          if (wx > maxX) maxX = wx;
          if (wy > maxY) maxY = wy;
          if (wz > maxZ) maxZ = wz;
        }
      }
      if (minX <= maxX) {
        obstacles.push({
          partId: inst.name ?? inst.id,
          occurrenceId: inst.id,
          minMM: [minX, minY, minZ],
          maxMM: [maxX, maxY, maxZ],
        });
      }
    }
  }

  const guideRadius = options?.guideRadiusOverrideMM ?? p.hingeCableGuideRadiusMM;
  const minBend = p.hingeCableMinBendRadiusMM ?? 10;
  const guide: RoundedCableGuideSpec | undefined = typeof guideRadius === 'number'
    ? { guideId: 'quarter-turn-guide', radiusMM: guideRadius, minBendRadiusMM: minBend, sweepAngleDeg: 90 }
    : undefined;

  return qualifyHingeCableRoute({
    routeId: 'hinge-display-cable',
    hingeOriginMM: hingeOrigin,
    hingeAxis,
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
 * Updates the hinged lid instance pose around the configured hinge origin and axis to inspect any sampled pose live in CAD Studio.
 */
export function setDocHingePoseAngle(doc: StudioDoc, angleDeg: number): StudioDoc {
  const instances = doc.instances ?? [];
  const { origin: hingeOrigin, axis: hingeAxis } = resolveHingeFrame(doc.parameters);
  const prevDeg = typeof doc.parameters.hingeActivePoseDeg === 'number' && Number.isFinite(doc.parameters.hingeActivePoseDeg)
    ? doc.parameters.hingeActivePoseDeg
    : 0;
  const dR = axisAngle(hingeAxis, (angleDeg - prevDeg) * DEG);
  const isPureZAxis = hingeAxis[0] === 0 && hingeAxis[1] === 0 && hingeAxis[2] === 1;
  const nextInstances = instances.map(inst => {
    if (inst.id !== 'lid') return inst;
    const pos = inst.position ?? [0, 0, 0];
    const rot = inst.rotation ?? [0, 0, 0];
    const relX = pos[0] - hingeOrigin[0], relY = pos[1] - hingeOrigin[1], relZ = pos[2] - hingeOrigin[2];
    const nextPos: [number, number, number] = [
      clean(hingeOrigin[0] + dR[0] * relX + dR[1] * relY + dR[2] * relZ),
      clean(hingeOrigin[1] + dR[3] * relX + dR[4] * relY + dR[5] * relZ),
      clean(hingeOrigin[2] + dR[6] * relX + dR[7] * relY + dR[8] * relZ),
    ];
    const nextRot: [number, number, number] = isPureZAxis && rot[0] === 0 && rot[1] === 0
      ? [0, 0, angleDeg]
      : [...eulerOf(matMul(dR, rotationMatrix(rot)))] as [number, number, number];
    return {
      ...inst,
      position: nextPos,
      rotation: nextRot,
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
