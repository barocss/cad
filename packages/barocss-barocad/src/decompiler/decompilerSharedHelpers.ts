import type { Dim, ModelNode, StudioDoc } from '@barocss/cad-model/doc';
import type { Mat3 } from '../sharedHelpers.js';
import { composePlacementSuffix, fmtNum, numDim, transformSuffix } from './transformFolding.js';

export interface SharedDecompileContext {
  readonly doc: StudioDoc;
  readonly nodes: readonly ModelNode[];
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly foldTransformChain: (idx: number) => { terminalIdx: number; rot: [number, number, number]; at: [number, number, number] };
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly resolveBranchAlias: (parentIdx: number, nodeIdx: number, parentId: string) => { outId: string; asArg: string };
  readonly emitTrailingTransformIfNeeded: (parentId: string, idx: number, lines: string[]) => void;
  readonly nextSketchId: () => string;
}

export function optDimArg(key: string, val: Dim | undefined, params: Readonly<Record<string, number>>): string {
  return val !== undefined ? `${key}=${fmtNum(numDim(val, params, 0))}` : '';
}

export function placementSuffix(
  center: readonly [Dim, Dim] | undefined,
  from: Dim | undefined,
  rotation: number | undefined,
  rot: [number, number, number],
  at: [number, number, number],
  params: Readonly<Record<string, number>>,
): string {
  const localAt: [number, number, number] = [
    center ? numDim(center[0], params, 0) : 0,
    center ? numDim(center[1], params, 0) : 0,
    from !== undefined ? numDim(from, params, 0) : 0,
  ];
  const localRot: [number, number, number] = [0, 0, rotation ?? 0];
  return composePlacementSuffix(rot, at, localRot, localAt);
}

function eulerToMat3(rotDeg: readonly [number, number, number]): Mat3 {
  const rx = (rotDeg[0] * Math.PI) / 180;
  const ry = (rotDeg[1] * Math.PI) / 180;
  const rz = (rotDeg[2] * Math.PI) / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // BaroCAD applies Rx -> Ry -> Rz, so M = Rz * Ry * Rx.
  return [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
}

function mulMat3T(a: Mat3, b: Mat3): Mat3 {
  // Computes a * b^T (for orthogonal rotation matrices, b^T = b^-1).
  return [
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    a[0] * b[3] + a[1] * b[4] + a[2] * b[5],
    a[0] * b[6] + a[1] * b[7] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[1] + a[5] * b[2],
    a[3] * b[3] + a[4] * b[4] + a[5] * b[5],
    a[3] * b[6] + a[4] * b[7] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[1] + a[8] * b[2],
    a[6] * b[3] + a[7] * b[4] + a[8] * b[5],
    a[6] * b[6] + a[7] * b[7] + a[8] * b[8],
  ];
}

function mat3ToEuler(m: Mat3): [number, number, number] {
  const sinY = Math.max(-1, Math.min(1, -m[6]));
  const ry = Math.asin(sinY);
  let rx: number;
  let rz: number;
  if (Math.abs(Math.cos(ry)) > 1e-6) {
    rx = Math.atan2(m[7], m[8]);
    rz = Math.atan2(m[3], m[0]);
  } else {
    rz = 0;
    rx = sinY > 0 ? Math.atan2(m[1], m[4]) : Math.atan2(-m[1], m[4]);
  }
  const toDeg = 180 / Math.PI;
  const clean = (v: number): number => (Math.abs(v) < 1e-7 ? 0 : v);
  return [clean(rx * toDeg), clean(ry * toDeg), clean(rz * toDeg)];
}

/** Computes `T_rel = T_child * inv(T_ref)` so `T_rel * T_ref = T_child` in exact SE(3). */
export function relativeTransformSuffix(
  childRot: readonly [number, number, number],
  childAt: readonly [number, number, number],
  refRot: readonly [number, number, number],
  refAt: readonly [number, number, number],
): string {
  const rRel = mulMat3T(eulerToMat3(childRot), eulerToMat3(refRot));
  const tRel: [number, number, number] = [
    childAt[0] - (rRel[0] * refAt[0] + rRel[1] * refAt[1] + rRel[2] * refAt[2]),
    childAt[1] - (rRel[3] * refAt[0] + rRel[4] * refAt[1] + rRel[5] * refAt[2]),
    childAt[2] - (rRel[6] * refAt[0] + rRel[7] * refAt[1] + rRel[8] * refAt[2]),
  ];
  return transformSuffix(mat3ToEuler(rRel), tRel);
}
