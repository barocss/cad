import type { ModelNode, Side } from '@barocss/cad-model/doc';
import type { BarocadFaceDirection } from '../types.js';
import { normalize3, rodriguesRotate3 } from './parseHelpers.js';
import type { BodyRecord, SliceBody, SliceEvaluatorContext } from './types.js';

export interface StructuralFootprintAabb {
  readonly min: [number, number, number];
  readonly max: [number, number, number];
  readonly cornerRadius?: number;
}

type OuterAffineStep =
  | { readonly kind: 'translate'; readonly offset: readonly [number, number, number] }
  | {
      readonly kind: 'rotate';
      readonly axisVec: readonly [number, number, number];
      readonly angle: number;
      readonly pivot: readonly [number, number, number];
    }
  | {
      readonly kind: 'mirror';
      readonly origin: readonly [number, number, number];
      readonly normal: readonly [number, number, number];
    };

const FACE_OUTWARD_NORMALS: Readonly<Record<BarocadFaceDirection, readonly [number, number, number]>> = {
  top: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [1, 0, 0],
  back: [-1, 0, 0],
  left: [0, 1, 0],
  right: [0, -1, 0],
};

function finiteNum(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function findPreviousTextHostCoord(
  nodes: readonly ModelNode[],
  nodeIdx: number,
  faceRaw: BarocadFaceDirection,
): number | null {
  let cur = nodeIdx;
  const seen = new Set<number>();
  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    seen.add(cur);
    const node = nodes[cur];
    if (node.kind === 'union' && (node.made?.command === 'emboss' || node.made?.command === 'engrave')) {
      const coord = node.made.values.hostCoord;
      if (node.made.values.face === faceRaw && typeof coord === 'number' && Number.isFinite(coord)) {
        return coord;
      }
      cur = node.left.node;
      continue;
    }
    if (node.kind === 'difference' && (node.made?.command === 'emboss' || node.made?.command === 'engrave')) {
      const coord = node.made.values.hostCoord;
      if (node.made.values.face === faceRaw && typeof coord === 'number' && Number.isFinite(coord)) {
        return coord;
      }
      cur = node.parent.node;
      continue;
    }
    break;
  }
  return null;
}

export function applyHostFaceCoordToBounds(
  bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
  faceRaw: BarocadFaceDirection,
  hostCoord: number,
): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [bounds.min[0], bounds.min[1], bounds.min[2]];
  const max: [number, number, number] = [bounds.max[0], bounds.max[1], bounds.max[2]];
  if (faceRaw === 'top') max[2] = hostCoord;
  else if (faceRaw === 'bottom') min[2] = hostCoord;
  else if (faceRaw === 'front') max[0] = hostCoord;
  else if (faceRaw === 'back') min[0] = hostCoord;
  else if (faceRaw === 'left') max[1] = hostCoord;
  else if (faceRaw === 'right') min[1] = hostCoord;
  return { min, max };
}

function applyAffineStepsToPoint(
  pt: readonly [number, number, number],
  stepsOuterToInner: readonly OuterAffineStep[],
): [number, number, number] {
  let x = pt[0];
  let y = pt[1];
  let z = pt[2];
  for (let i = stepsOuterToInner.length - 1; i >= 0; i--) {
    const st = stepsOuterToInner[i];
    if (st.kind === 'translate') {
      x += st.offset[0];
      y += st.offset[1];
      z += st.offset[2];
    } else if (st.kind === 'rotate') {
      const rel: [number, number, number] = [x - st.pivot[0], y - st.pivot[1], z - st.pivot[2]];
      const rot = rodriguesRotate3(rel, st.axisVec, st.angle);
      x = rot[0] + st.pivot[0];
      y = rot[1] + st.pivot[1];
      z = rot[2] + st.pivot[2];
    } else {
      const d =
        (x - st.origin[0]) * st.normal[0] +
        (y - st.origin[1]) * st.normal[1] +
        (z - st.origin[2]) * st.normal[2];
      x -= 2 * d * st.normal[0];
      y -= 2 * d * st.normal[1];
      z -= 2 * d * st.normal[2];
    }
  }
  return [x, y, z];
}

function applyAffineStepsToDir(
  dir: readonly [number, number, number],
  stepsOuterToInner: readonly OuterAffineStep[],
): [number, number, number] {
  let x = dir[0];
  let y = dir[1];
  let z = dir[2];
  for (let i = stepsOuterToInner.length - 1; i >= 0; i--) {
    const st = stepsOuterToInner[i];
    if (st.kind === 'rotate') {
      const rot = rodriguesRotate3([x, y, z], st.axisVec, st.angle);
      x = rot[0];
      y = rot[1];
      z = rot[2];
    } else if (st.kind === 'mirror') {
      const d = x * st.normal[0] + y * st.normal[1] + z * st.normal[2];
      x -= 2 * d * st.normal[0];
      y -= 2 * d * st.normal[1];
      z -= 2 * d * st.normal[2];
    }
  }
  return normalize3([x, y, z]);
}

function aabbAndPositionsFromSliceBody(
  body: SliceBody,
  stepsOuterToInner?: readonly OuterAffineStep[],
): { box: StructuralFootprintAabb; positions?: ArrayLike<number> } | null {
  const pos = body.mesh?.positions;
  if (pos && pos.length >= 3) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const hasSteps = Boolean(stepsOuterToInner && stepsOuterToInner.length > 0);
    const outPos = hasSteps ? new Float32Array(pos.length) : pos;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      let x = pos[i], y = pos[i + 1], z = pos[i + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      if (hasSteps) {
        [x, y, z] = applyAffineStepsToPoint([x, y, z], stepsOuterToInner!);
        (outPos as Float32Array)[i] = x;
        (outPos as Float32Array)[i + 1] = y;
        (outPos as Float32Array)[i + 2] = z;
      }
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    if (Number.isFinite(minX)) {
      return { box: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }, positions: outPos };
    }
  }
  const b = body.mesh?.bounds;
  if (b && b.min.length >= 3 && b.max.length >= 3) {
    if (!stepsOuterToInner || stepsOuterToInner.length === 0) {
      return {
        box: {
          min: [b.min[0], b.min[1], b.min[2]],
          max: [b.max[0], b.max[1], b.max[2]],
        },
      };
    }
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const cx of [b.min[0], b.max[0]]) {
      for (const cy of [b.min[1], b.max[1]]) {
        for (const cz of [b.min[2], b.max[2]]) {
          const [tx, ty, tz] = applyAffineStepsToPoint([cx, cy, cz], stepsOuterToInner);
          if (tx < minX) minX = tx;
          if (ty < minY) minY = ty;
          if (tz < minZ) minZ = tz;
          if (tx > maxX) maxX = tx;
          if (ty > maxY) maxY = ty;
          if (tz > maxZ) maxZ = tz;
        }
      }
    }
    return { box: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } };
  }
  return null;
}

function isSolidEmbossNode(node: ModelNode | undefined): boolean {
  if (!node) return false;
  if (node.kind === 'union' && node.made?.command === 'emboss') return true;
  if (node.kind === 'surface-emboss' && node.mode === 'emboss') return true;
  return false;
}

function unwrapOuterAffineChain(
  nodes: readonly ModelNode[],
  startIdx: number,
  startSide: Side,
): { readonly innerIdx: number; readonly innerSide: Side; readonly steps: OuterAffineStep[] } {
  let cur = startIdx;
  let side: Side = startSide;
  const steps: OuterAffineStep[] = [];
  const seen = new Set<number>();
  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    seen.add(cur);
    const node = nodes[cur];
    if (!node || node.suppressed) break;
    if (node.kind === 'translate') {
      steps.push({
        kind: 'translate',
        offset: [finiteNum(node.offset[0]), finiteNum(node.offset[1]), finiteNum(node.offset[2])],
      });
      cur = node.parent.node;
      side = node.parent.side;
      continue;
    }
    if (node.kind === 'rotate') {
      const axisVec: [number, number, number] = node.axisVector
        ? normalize3(node.axisVector)
        : node.axis === 'x'
          ? [1, 0, 0]
          : node.axis === 'y'
            ? [0, 1, 0]
            : [0, 0, 1];
      const pivot: [number, number, number] = node.pivot
        ? [finiteNum(node.pivot[0]), finiteNum(node.pivot[1]), finiteNum(node.pivot[2])]
        : [0, 0, 0];
      steps.push({ kind: 'rotate', axisVec, angle: finiteNum(node.angle), pivot });
      cur = node.parent.node;
      side = node.parent.side;
      continue;
    }
    if (node.kind === 'mirror' && !node.keep) {
      const mp = node.plane;
      let origin: [number, number, number] | null = null;
      let normal: [number, number, number] | null = null;
      if (mp === 'xy') {
        origin = [0, 0, 0];
        normal = [0, 0, 1];
      } else if (mp === 'xz') {
        origin = [0, 0, 0];
        normal = [0, 1, 0];
      } else if (mp === 'yz') {
        origin = [0, 0, 0];
        normal = [1, 0, 0];
      } else if (mp && typeof mp === 'object') {
        origin = [finiteNum(mp.origin[0]), finiteNum(mp.origin[1]), finiteNum(mp.origin[2])];
        normal = normalize3(mp.normal);
      }
      if (!origin || !normal) break;
      steps.push({ kind: 'mirror', origin, normal });
      cur = node.parent.node;
      side = node.parent.side;
      continue;
    }
    break;
  }
  return { innerIdx: cur, innerSide: side, steps };
}

/**
 * Evaluates a structural body's world-space AABB and XY mesh positions while excluding raised
 * `emboss` (`mode=solid`) / `surface_emboss` (`mode=emboss`) text/relief bumps from seating planes (#6474).
 */
export function evaluateStructuralBodyAabbAndPositions(
  rec: BodyRecord,
  sliceCtx: SliceEvaluatorContext,
): { box: StructuralFootprintAabb; positions?: ArrayLike<number> } | null {
  const startSide: Side = rec.side ?? 'solid';
  const nodes = sliceCtx.nodes;
  if (!Array.isArray(nodes) || nodes.length === 0) {
    const sliced = sliceCtx.evaluateTargetSlice(rec.nodeIdx, startSide);
    return sliced.ok ? aabbAndPositionsFromSliceBody(sliced.body) : null;
  }
  const { innerIdx, innerSide, steps } = unwrapOuterAffineChain(nodes, rec.nodeIdx, startSide);

  // Fast exact path: outer affine chain directly wraps one or more solid emboss operations.
  if (isSolidEmbossNode(nodes[innerIdx])) {
    let baseIdx = innerIdx;
    let baseSide: Side = innerSide;
    const seen = new Set<number>();
    while (baseIdx >= 0 && baseIdx < nodes.length && !seen.has(baseIdx)) {
      seen.add(baseIdx);
      const n = nodes[baseIdx];
      if (n?.kind === 'union' && n.made?.command === 'emboss') {
        baseIdx = n.left.node;
        baseSide = n.left.side;
        continue;
      }
      if (n?.kind === 'surface-emboss' && n.mode === 'emboss') {
        baseIdx = n.parent.node;
        baseSide = n.parent.side;
        continue;
      }
      break;
    }
    const baseSlice = sliceCtx.evaluateTargetSlice(baseIdx, baseSide);
    if (baseSlice.ok) {
      const built = aabbAndPositionsFromSliceBody(baseSlice.body, steps);
      if (built) return built;
    }
  }

  // Standard evaluation (plus modifier-spine check in case hole/fillet/boss followed emboss).
  const sliced = sliceCtx.evaluateTargetSlice(rec.nodeIdx, startSide);
  if (!sliced.ok) return null;
  const raw = aabbAndPositionsFromSliceBody(sliced.body);
  if (!raw) return null;

  const embossFaces: { face: BarocadFaceDirection; hostCoord: number }[] = [];
  const surfaceEmbossParentRefs: { node: number; side: Side }[] = [];
  const extraUnionRightRefs: { node: number; side: Side }[] = [];
  let cur = innerIdx;
  const seenMod = new Set<number>();
  while (cur >= 0 && cur < nodes.length && !seenMod.has(cur)) {
    seenMod.add(cur);
    const n = nodes[cur];
    if (!n || n.suppressed) break;
    if (n.kind === 'union') {
      if (n.made?.command === 'emboss') {
        const f = n.made.values.face;
        const hc = n.made.values.hostCoord;
        if (
          typeof f === 'string' &&
          f in FACE_OUTWARD_NORMALS &&
          typeof hc === 'number' &&
          Number.isFinite(hc)
        ) {
          embossFaces.push({ face: f as BarocadFaceDirection, hostCoord: hc });
        }
      } else {
        extraUnionRightRefs.push({ node: n.right.node, side: n.right.side });
      }
      cur = n.left.node;
      continue;
    }
    if (n.kind === 'surface-emboss') {
      if (n.mode === 'emboss') {
        surfaceEmbossParentRefs.push({ node: n.parent.node, side: n.parent.side });
      }
      cur = n.parent.node;
      continue;
    }
    if (
      n.kind === 'hole' ||
      n.kind === 'difference' ||
      n.kind === 'fillet' ||
      n.kind === 'chamfer' ||
      n.kind === 'shell' ||
      n.kind === 'draft'
    ) {
      cur = n.parent.node;
      continue;
    }
    break;
  }

  if (embossFaces.length === 0 && surfaceEmbossParentRefs.length === 0) return raw;

  let extraMin: [number, number, number] | null = null;
  let extraMax: [number, number, number] | null = null;
  for (const rRef of extraUnionRightRefs) {
    const rSlice = sliceCtx.evaluateTargetSlice(rRef.node, rRef.side);
    if (!rSlice.ok) continue;
    const rBuilt = aabbAndPositionsFromSliceBody(rSlice.body, steps);
    if (!rBuilt) continue;
    if (!extraMin || !extraMax) {
      extraMin = [...rBuilt.box.min];
      extraMax = [...rBuilt.box.max];
    } else {
      for (let a = 0; a < 3; a++) {
        if (rBuilt.box.min[a] < extraMin[a]) extraMin[a] = rBuilt.box.min[a];
        if (rBuilt.box.max[a] > extraMax[a]) extraMax[a] = rBuilt.box.max[a];
      }
    }
  }

  const clampedMin: [number, number, number] = [...raw.box.min];
  const clampedMax: [number, number, number] = [...raw.box.max];
  for (const pRef of surfaceEmbossParentRefs) {
    const pSlice = sliceCtx.evaluateTargetSlice(pRef.node, pRef.side);
    if (!pSlice.ok) continue;
    const pBuilt = aabbAndPositionsFromSliceBody(pSlice.body, steps);
    if (!pBuilt) continue;
    for (let axis = 0; axis < 3; axis++) {
      const floor = extraMin ? Math.min(pBuilt.box.min[axis], extraMin[axis]) : pBuilt.box.min[axis];
      const cap = extraMax ? Math.max(pBuilt.box.max[axis], extraMax[axis]) : pBuilt.box.max[axis];
      if (clampedMin[axis] < floor) clampedMin[axis] = floor;
      if (clampedMax[axis] > cap) clampedMax[axis] = cap;
    }
  }
  for (const { face, hostCoord } of embossFaces) {
    const localNormal = FACE_OUTWARD_NORMALS[face];
    const localPt: [number, number, number] =
      face === 'front' || face === 'back'
        ? [hostCoord, 0, 0]
        : face === 'left' || face === 'right'
          ? [0, hostCoord, 0]
          : [0, 0, hostCoord];
    const worldPt = applyAffineStepsToPoint(localPt, steps);
    const worldNormal = applyAffineStepsToDir(localNormal, steps);
    for (let axis = 0; axis < 3; axis++) {
      if (worldNormal[axis] >= 1 - 1e-6) {
        const cap = extraMax ? Math.max(worldPt[axis], extraMax[axis]) : worldPt[axis];
        if (clampedMax[axis] > cap) clampedMax[axis] = cap;
      } else if (worldNormal[axis] <= -1 + 1e-6) {
        const floor = extraMin ? Math.min(worldPt[axis], extraMin[axis]) : worldPt[axis];
        if (clampedMin[axis] < floor) clampedMin[axis] = floor;
      }
    }
  }
  return { box: { min: clampedMin, max: clampedMax }, positions: raw.positions };
}

/**
 * Computes the union structural world-space AABB and exact XY rounded-rectangle corner radius
 * for all emitted bodies matching `prefix` (`key === prefix`, `key.startsWith("${prefix}.")`,
 * or `rec.importAlias` matching `prefix`, #6474, #6489, #6523).
 */
export function measureEmittedTargetStructuralFootprint(
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  sliceCtx: SliceEvaluatorContext,
  prefix: string,
): StructuralFootprintAabb | null {
  const childPrefix = `${prefix}.`;
  const structural: BodyRecord[] = [];
  const decals: BodyRecord[] = [];
  for (const [key, rec] of emittedBodies) {
    const matchesKey = key === prefix || key.startsWith(childPrefix);
    const matchesImportAlias =
      rec.importAlias !== undefined &&
      (rec.importAlias === prefix || rec.importAlias.startsWith(childPrefix));
    if (!matchesKey && !matchesImportAlias) continue;
    if (rec.decalOf || rec.decalTargetNodeIdx !== undefined) {
      decals.push(rec);
    } else {
      structural.push(rec);
    }
  }
  const pool = structural.length > 0 ? structural : decals;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const posArrays: ArrayLike<number>[] = [];
  for (const rec of pool) {
    const res = evaluateStructuralBodyAabbAndPositions(rec, sliceCtx);
    if (!res) continue;
    const { box, positions } = res;
    if (box.min[0] < minX) minX = box.min[0];
    if (box.min[1] < minY) minY = box.min[1];
    if (box.min[2] < minZ) minZ = box.min[2];
    if (box.max[0] > maxX) maxX = box.max[0];
    if (box.max[1] > maxY) maxY = box.max[1];
    if (box.max[2] > maxZ) maxZ = box.max[2];
    if (positions && positions.length >= 3) posArrays.push(positions);
  }
  if (!Number.isFinite(minX)) return null;

  const cx = 0.5 * (minX + maxX);
  const cy = 0.5 * (minY + maxY);
  const hx = 0.5 * (maxX - minX);
  const hy = 0.5 * (maxY - minY);
  const hMin = Math.min(hx, hy);
  let cornerR = hMin;
  if (hMin > 1e-6 && posArrays.length > 0) {
    for (const pos of posArrays) {
      for (let i = 0; i + 2 < pos.length; i += 3) {
        const px = pos[i];
        const py = pos[i + 1];
        if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
        const dx = Math.max(0, hx - Math.abs(px - cx));
        const dy = Math.max(0, hy - Math.abs(py - cy));
        const cand = dx + dy + Math.sqrt(2 * dx * dy);
        if (cand < cornerR) cornerR = cand;
        if (cornerR <= 1e-6) break;
      }
      if (cornerR <= 1e-6) break;
    }
  }
  if (cornerR < 1e-4) cornerR = 0;
  else if (Math.abs(cornerR - hMin) < 1e-3) cornerR = hMin;

  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    cornerRadius: Math.max(0, Math.min(hMin, cornerR)),
  };
}
