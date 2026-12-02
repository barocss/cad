import type { FaceSel } from '@barocss/cad-model/app/commands';
import { BASE, type FaceTable, type MateRef } from '@barocss/cad-model/assembly/mates';
import type { PartInstance, StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { flatFaceOf, hostOf, splitPart } from '@barocss/cad-model/engine/occurrences';
import { placementOf } from '@barocss/cad-model/engine/placement';
import { viewportInstanceSelection, type PlacedEntry } from '../assembly/nestedSelection';
import type { StepConnection } from './assemblySteps';

type Vec3 = [number, number, number];
export interface PlacedInstanceEntry extends PlacedEntry {
  inst: PartInstance;
  bodies: readonly BodyResult[];
}

export interface StepConnectionVisuals {
  partnerInstances: readonly string[];
  partnerBase: boolean;
  baseFaces: FaceSel[];
  instanceFaces: { id: string; body: number; face: number }[];
  segments: number[];
  points: number[];
}

const applyMat3 = (m: readonly number[], t: readonly number[], p: readonly number[]): Vec3 => [
  m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + t[0],
  m[3] * p[0] + m[4] * p[1] + m[5] * p[2] + t[1],
  m[6] * p[0] + m[7] * p[1] + m[8] * p[2] + t[2],
];

const applyPose4 = (M: ArrayLike<number> | undefined, p: Vec3): Vec3 => {
  if (!M) return p;
  return [
    M[0] * p[0] + M[4] * p[1] + M[8] * p[2] + M[12],
    M[1] * p[0] + M[5] * p[1] + M[9] * p[2] + M[13],
    M[2] * p[0] + M[6] * p[1] + M[10] * p[2] + M[14],
  ];
};

function bodiesCenter(bodies: readonly BodyResult[]): Vec3 | null {
  if (!bodies.length) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const b of bodies) {
    const bb = b.mesh.bounds;
    if (bb.min[0] < minX) minX = bb.min[0]; if (bb.min[1] < minY) minY = bb.min[1]; if (bb.min[2] < minZ) minZ = bb.min[2];
    if (bb.max[0] > maxX) maxX = bb.max[0]; if (bb.max[1] > maxY) maxY = bb.max[1]; if (bb.max[2] > maxZ) maxZ = bb.max[2];
  }
  return Number.isFinite(minX) ? [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5] : null;
}

function locateRefFace(
  ref: MateRef,
  doc: Pick<StudioDoc, 'instances'>,
  bodies: readonly BodyResult[],
  instanceBodies: ReadonlyMap<string, PlacedInstanceEntry>,
): { body: number; face: number } | null {
  if (!ref.face) return null;
  const host = hostOf(ref.part);
  const sub = ref.part === BASE ? undefined : instanceBodies.get(host)?.inst.doc ?? doc.instances?.find(i => i.id === host)?.doc;
  const flatName = ref.part === BASE || ref.part === host || !sub ? ref.face : flatFaceOf(sub, splitPart(ref.part).path, ref.face);
  if (flatName === null) return null;
  const targetBodies = ref.part === BASE ? bodies : instanceBodies.get(host)?.bodies ?? [];
  for (let body = 0; body < targetBodies.length; body++) {
    const face = targetBodies[body].mesh.faces.findIndex(f => f.name.split('+').includes(flatName));
    if (face >= 0) return { body, face };
  }
  return null;
}

function worldAnchorOfRef(
  ref: MateRef,
  doc: Pick<StudioDoc, 'instances'>,
  bodies: readonly BodyResult[],
  instanceBodies: ReadonlyMap<string, PlacedInstanceEntry>,
  tableFor: (part: string) => FaceTable | undefined,
  poseMap?: ReadonlyMap<string, Float64Array>,
): Vec3 | null {
  const faceInfo = ref.face ? tableFor(ref.part)?.[ref.face] : undefined;
  if (ref.part === BASE) {
    if (faceInfo) {
      const pt = faceInfo.kind === 'plane' && faceInfo.centre ? faceInfo.centre : faceInfo.point;
      return [pt[0], pt[1], pt[2]];
    }
    return bodiesCenter(bodies);
  }
  const host = hostOf(ref.part);
  const entry = instanceBodies.get(host);
  const inst = entry?.inst ?? doc.instances?.find(i => i.id === host);
  if (!inst) return null;
  const pose = poseMap?.get(host);
  if (faceInfo) {
    const localPt = faceInfo.kind === 'plane' && faceInfo.centre ? faceInfo.centre : faceInfo.point;
    const { m, t } = placementOf(inst);
    return applyPose4(pose, applyMat3(m, t, localPt));
  }
  const center = entry ? bodiesCenter(entry.bodies) : null;
  return center ? applyPose4(pose, center) : null;
}

/** Derive read-only 3D connection highlights (partner outlines, mating faces, and 3D link segments/dots) for the current step. */
export function stepConnectionVisuals(
  connections: readonly StepConnection[],
  doc: Pick<StudioDoc, 'instances'>,
  bodies: readonly BodyResult[],
  instanceBodies: ReadonlyMap<string, PlacedInstanceEntry>,
  tableFor: (part: string) => FaceTable | undefined,
  poseMap?: ReadonlyMap<string, Float64Array>,
): StepConnectionVisuals {
  const partnerRefs = new Set<string>();
  let partnerBase = false;
  const baseFaces: FaceSel[] = [];
  const baseFaceKeys = new Set<string>();
  const instanceFaces: { id: string; body: number; face: number }[] = [];
  const instFaceKeys = new Set<string>();
  const segments: number[] = [];
  const points: number[] = [];

  const pushFace = (ref: MateRef) => {
    const hit = locateRefFace(ref, doc, bodies, instanceBodies);
    if (!hit) return;
    if (ref.part === BASE) {
      const key = `${hit.body}:${hit.face}`;
      if (!baseFaceKeys.has(key)) { baseFaceKeys.add(key); baseFaces.push(hit); }
    } else {
      const host = hostOf(ref.part);
      const key = `${host}:${hit.body}:${hit.face}`;
      if (!instFaceKeys.has(key)) { instFaceKeys.add(key); instanceFaces.push({ id: host, ...hit }); }
    }
  };

  for (const conn of connections) {
    if (conn.partnerState === 'waiting' || conn.partnerState === 'missing' || conn.mateStatus === 'missing-part') continue;
    if (conn.partnerState === 'base') partnerBase = true;
    else if (conn.partnerState === 'installed' && conn.to.part !== BASE) partnerRefs.add(conn.to.part);

    if (conn.mateStatus !== 'missing-face') {
      pushFace(conn.from);
      pushFace(conn.to);
    }
    const aPt = worldAnchorOfRef(conn.from, doc, bodies, instanceBodies, tableFor, poseMap);
    const bPt = worldAnchorOfRef(conn.to, doc, bodies, instanceBodies, tableFor, poseMap);
    if (aPt && bPt) {
      points.push(...aPt, ...bPt);
      if (Math.hypot(aPt[0] - bPt[0], aPt[1] - bPt[1], aPt[2] - bPt[2]) > 1e-4) {
        segments.push(...aPt, ...bPt);
      }
    }
  }

  const partnerInstances = partnerRefs.size
    ? viewportInstanceSelection([...partnerRefs], host => instanceBodies.get(host))
    : [];
  return { partnerInstances, partnerBase, baseFaces, instanceFaces, segments, points };
}
