import {
  axisTurn,
  BASE,
  previewMatrix,
  solveAssembly,
  type FaceTable,
  type Mate,
} from '@barocss/cad-model/assembly';
import type { PartInstance, StudioDoc } from '@barocss/cad-model/doc';
import type { Vec3 } from '@barocss/cad-model/engine';
import type { FeatureHandle } from '../viewport/gizmo';

type Mat3 = readonly [number, number, number, number, number, number, number, number, number];
const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function mulMat3(a: Mat3, b: Mat3): Mat3 {
  const out = new Array<number>(9).fill(0);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      for (let k = 0; k < 3; k++) out[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
    }
  }
  return out as unknown as Mat3;
}

function applyMat3(m: Mat3, v: readonly number[]): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function instanceRotation(rotation: readonly number[]): Mat3 {
  const rx = axisTurn(0, rotation[0]) as unknown as Mat3;
  const ry = axisTurn(1, rotation[1]) as unknown as Mat3;
  const rz = axisTurn(2, rotation[2]) as unknown as Mat3;
  return mulMat3(rz, mulMat3(ry, rx));
}

function worldPlacementOf(part: string, instances: readonly PartInstance[]): { R: Mat3; t: Vec3 } {
  if (part === BASE) return { R: IDENTITY, t: [0, 0, 0] };
  const hostId = part.split('/')[0];
  const inst = instances.find(i => i.id === hostId);
  if (!inst) return { R: IDENTITY, t: [0, 0, 0] };
  return { R: instanceRotation(inst.rotation), t: inst.position };
}

function worldPoint(local: readonly number[], placement: { R: Mat3; t: Vec3 }): Vec3 {
  const r = applyMat3(placement.R, local);
  return [r[0] + placement.t[0], r[1] + placement.t[1], r[2] + placement.t[2]];
}

function worldDir(local: readonly number[], placement: { R: Mat3; t: Vec3 }): Vec3 {
  const v = applyMat3(placement.R, local);
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-12) return [0, 0, 1];
  return [v[0] / len || 0, v[1] / len || 0, v[2] / len || 0];
}

/**
 * Solves live 4×4 preview delta transforms for all instances moved while dragging a `Distance` mate handle.
 */
export function distanceMatePreviewTransforms(
  doc: StudioDoc,
  mateId: string,
  distance: number,
  tableFor: (part: string) => FaceTable | undefined,
): ReadonlyMap<string, Float64Array> | null {
  const instances = doc.instances ?? [];
  const mates = doc.mates ?? [];
  if (!instances.length || !mates.some(m => m.id === mateId && m.kind === 'distance')) return null;
  const nextMates: Mate[] = mates.map(m => m.id === mateId ? { ...m, distance } : m);
  const solved = solveAssembly(instances, nextMates, tableFor, instances);
  if (solved.pending) return null;
  const out = new Map<string, Float64Array>();
  for (const after of solved.instances) {
    const before = instances.find(i => i.id === after.id);
    if (!before) continue;
    const changed = before.position.some((v, k) => Math.abs(v - after.position[k]) > 1e-6)
      || before.rotation.some((v, k) => Math.abs(v - after.rotation[k]) > 1e-6);
    if (!changed) continue;
    out.set(after.id, previewMatrix({
      kind: 'pose',
      from: { position: [...before.position] as Vec3, rotation: [...before.rotation] as Vec3 },
      to: { position: [...after.position] as Vec3, rotation: [...after.rotation] as Vec3 },
    }));
  }
  return out.size ? out : null;
}

export interface DistanceMateHandleOptions {
  doc: StudioDoc;
  mateId: string | null;
  tableFor: (part: string) => FaceTable | undefined;
  previewDistance?: number | null;
  onDrag: (mateId: string, value: number, done: boolean) => void;
  onType?: (mateId: string, value: number) => void;
}

/**
 * Builds a 3D viewport drag arrow for the currently selected `Distance` mate, aligned along
 * the fixed face's world normal so dragging adjusts the mate distance directly in 3D.
 */
export function buildDistanceMateHandle({
  doc,
  mateId,
  tableFor,
  previewDistance,
  onDrag,
  onType,
}: DistanceMateHandleOptions): FeatureHandle | null {
  if (!mateId) return null;
  const mate = doc.mates?.find(m => m.id === mateId && m.kind === 'distance');
  if (!mate) return null;
  const faceA = tableFor(mate.a.part)?.[mate.a.face];
  if (!faceA || faceA.kind !== 'plane') return null;

  const instances = doc.instances ?? [];
  const placeA = worldPlacementOf(mate.a.part, instances);
  const dir = worldDir(faceA.normal, placeA);
  const committed = mate.distance ?? 0;
  const value = previewDistance ?? committed;
  const delta = value - committed;

  const faceB = tableFor(mate.b.part)?.[mate.b.face];
  let at: Vec3;
  if (faceB && 'point' in faceB && faceB.point) {
    const placeB = worldPlacementOf(mate.b.part, instances);
    const pB = worldPoint(faceB.point, placeB);
    at = [pB[0] + dir[0] * delta, pB[1] + dir[1] * delta, pB[2] + dir[2] * delta];
  } else {
    const pA = worldPoint(faceA.point, placeA);
    at = [pA[0] + dir[0] * value, pA[1] + dir[1] * value, pA[2] + dir[2] * value];
  }

  return {
    id: `mate-distance:${mate.id}`,
    at,
    dir,
    label: 'Distance',
    unit: 'mm',
    value,
    owner: mate,
    toValue: (start, mm) => Math.round((start + mm) * 10) / 10 || 0,
    format: v => `${Math.round(v * 10) / 10 || 0} mm`,
    onDrag: (v, done) => onDrag(mate.id, v, done),
    ...(onType ? { onType: v => onType(mate.id, v) } : {}),
  };
}
