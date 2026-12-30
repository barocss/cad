import { cross3 as cross3Arr } from '../sharedHelpers.js';
import { type ArcSweepSpec as ScaleTicksArcSpec, reduceBalancedUnion as reduceBalancedUnionLocal } from './builderSharedHelpers.js';
import { type DocPlane, type ModelNode } from '@barocss/cad-model/doc';
import { type Brep } from '@barocss/cad-model/engine';
import type { BarocadFaceDirection } from '../types.js';
import {
  axisAngleToMat3,
  eulerXYZToMat3,
  evalLengthExpr,
  evalScalarExpr,
  mulMat3,
  mulMat3Vec3,
  parseQuotedString,
} from './parseHelpers.js';
import {
  applyPlanarScaleTicksOffset,
  assertOffCenterPlanarBoreClearance,
  collectInteriorBores,
  findConcentricInnerBore,
  parsePlanarScaleTicksOffset,
  tryExactNurbsCircle,
  tryFitArcCircleAndSamples,
  type PlanarInnerBoreSpec,
} from './planarBoreHelper.js';
import {
  buildPlanarCustomLabelIndices,
  computeCustomLabelAnglesDeg,
  computePlanarLabelRadius,
  formatScaleNumericLabel,
  normalizePlanarSideToken,
  parsePlanarLabelOverrides,
  resolvePlanarUprightXAxis,
  type ScaleTicksLabelsSpec,
} from './textArcDecalHelper.js';
import { type BodyRecord, type GeometryScopeSpec, type Mat3, type SliceEvaluatorContext } from './types.js';

export type { PlanarInnerBoreSpec } from './planarBoreHelper.js';

export interface PlanarHostSpec {
  readonly center: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly uAxis: readonly [number, number, number];
  readonly vAxis: readonly [number, number, number];
  readonly maxRadius: number;
  readonly minRadius: number;
  readonly boreCenterOffset?: readonly [number, number];
  readonly innerBores?: readonly PlanarInnerBoreSpec[];
  readonly halfU: number;
  readonly halfV: number;
  readonly isCircular: boolean;
  readonly bodyThickness: number;
}

const SIDE_VECTORS: Readonly<Record<BarocadFaceDirection, readonly [number, number, number]>> = {
  top: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [1, 0, 0],
  back: [-1, 0, 0],
  left: [0, 1, 0],
  right: [0, -1, 0],
};

function dot3Arr(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize3Arr(v: readonly [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function mulMat3TransposeVec3(
  m: Mat3,
  v: readonly [number, number, number],
): [number, number, number] {
  return [
    m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
    m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
    m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
  ];
}

/**
 * Composes all ancestor `rotate` nodes affecting a target body into its world-space
 * 3x3 orientation matrix `R_host` so `scale_ticks` inherits host `rot=` rotations (#5921).
 */
export function extractHostRotationMatrix(
  nodes: readonly ModelNode[],
  startIdx: number,
): Mat3 | null {
  let cur = startIdx;
  let acc: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  let hasRot = false;
  const seen = new Set<number>();

  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    seen.add(cur);
    const node = nodes[cur];
    if (!node) break;
    if (node.kind === 'rotate') {
      const ang = typeof node.angle === 'number' && Number.isFinite(node.angle) ? node.angle : 0;
      if (Math.abs(ang) > 1e-9) {
        let rMat: Mat3;
        if (
          node.axisVector &&
          typeof node.axisVector[0] === 'number' &&
          typeof node.axisVector[1] === 'number' &&
          typeof node.axisVector[2] === 'number' &&
          Math.hypot(node.axisVector[0], node.axisVector[1], node.axisVector[2]) > 1e-9
        ) {
          rMat = axisAngleToMat3(normalize3Arr([node.axisVector[0], node.axisVector[1], node.axisVector[2]]), ang);
        } else {
          const rotDeg: [number, number, number] =
            node.axis === 'x' ? [ang, 0, 0] : node.axis === 'y' ? [0, ang, 0] : [0, 0, ang];
          rMat = eulerXYZToMat3(rotDeg);
        }
        // Outer-to-inner traversal: R_world = R_outer * ... * R_inner.
        acc = mulMat3(acc, rMat);
        hasRot = true;
      }
      cur = node.parent.node;
      continue;
    }
    if (
      node.kind === 'translate' ||
      node.kind === 'fillet' ||
      node.kind === 'chamfer' ||
      node.kind === 'hole' ||
      node.kind === 'shell' ||
      node.kind === 'draft' ||
      node.kind === 'offset-face' ||
      node.kind === 'difference'
    ) {
      cur = node.parent.node;
      continue;
    }
    if (node.kind === 'union' || node.kind === 'intersect') {
      cur = node.left.node;
      continue;
    }
    break;
  }
  return hasRot ? acc : null;
}

function basisForPlanarNormal(n: readonly [number, number, number]): {
  uAxis: [number, number, number];
  vAxis: [number, number, number];
} {
  if (Math.abs(n[2]) > 0.9) {
    const uAxis: [number, number, number] = [1, 0, 0];
    const vAxis = normalize3Arr(cross3Arr(n, uAxis));
    return { uAxis, vAxis };
  }
  const vAxis: [number, number, number] = [0, 0, 1];
  const uAxis = normalize3Arr(cross3Arr(vAxis, n));
  return { uAxis, vAxis };
}

function basisForPlanarHost(
  n: readonly [number, number, number],
  hostRot: Mat3 | null,
): { uAxis: [number, number, number]; vAxis: [number, number, number] } {
  if (!hostRot) return basisForPlanarNormal(n);
  const nLocal = normalize3Arr(mulMat3TransposeVec3(hostRot, n));
  const { uAxis: uLocal } = basisForPlanarNormal(nLocal);
  const uRot = mulMat3Vec3(hostRot, uLocal);
  const alongN = dot3Arr(uRot, n);
  const uProj: [number, number, number] = [
    uRot[0] - alongN * n[0],
    uRot[1] - alongN * n[1],
    uRot[2] - alongN * n[2],
  ];
  if (Math.hypot(uProj[0], uProj[1], uProj[2]) <= 1e-6) {
    return basisForPlanarNormal(n);
  }
  const uAxis = normalize3Arr(uProj);
  const vAxis = normalize3Arr(cross3Arr(n, uAxis));
  return { uAxis, vAxis };
}

function collectCoplanarFacesExtentInfo(
  brep: Brep,
  faces: readonly Brep['faces'][number][],
  normal: readonly [number, number, number],
  uAxis: readonly [number, number, number],
  vAxis: readonly [number, number, number],
): {
  avgProj: number;
  centerU: number;
  centerV: number;
  maxRadius: number;
  minRadius: number;
  boreCenterOffset: readonly [number, number];
  innerBores: readonly PlanarInnerBoreSpec[];
  halfU: number;
  halfV: number;
  isCircular: boolean;
} | null {
  const loopById = new Map(brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(brep.edges.map((e) => [e.id, e]));
  const vertById = new Map(brep.vertices.map((v) => [v.id, v]));

  const circles: { center: [number, number, number]; radius: number; isFullCircle: boolean }[] = [];
  const pts: [number, number, number][] = [];
  const visitedEdges = new Set<string>();

  for (const face of faces) {
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      for (const cid of loop.coedges) {
        const ce = coedgeById.get(cid);
        const e = ce ? edgeById.get(ce.edge) : undefined;
        if (!e || visitedEdges.has(e.id)) continue;
        visitedEdges.add(e.id);
        if (e.curve) {
          const isFullCircle = tryExactNurbsCircle(e.curve) !== null;
          const { circle, samples } = tryFitArcCircleAndSamples(e.curve);
          if (circle) circles.push({ ...circle, isFullCircle });
          if (samples.length > 0) {
            for (const sp of samples) pts.push(sp);
          } else if (e.curve.controlPoints) {
            for (const cp of e.curve.controlPoints) pts.push([cp[0], cp[1], cp[2]]);
          }
        }
        for (const vid of e.vertices) {
          const vp = vertById.get(vid)?.point;
          if (vp) pts.push([vp[0], vp[1], vp[2]]);
        }
      }
    }
  }

  const fullCircles = circles.filter((c) => c.isFullCircle).sort((a, b) => b.radius - a.radius);
  if (fullCircles.length > 0 && pts.length <= 16) {
    const c = fullCircles[0].center;
    const cu = dot3Arr(c, uAxis);
    const cv = dot3Arr(c, vAxis);
    const maxR = fullCircles[0].radius;
    const bore = findConcentricInnerBore(circles, uAxis, vAxis, cu, cv, maxR);
    const innerBores = collectInteriorBores(circles, uAxis, vAxis, cu, cv, maxR, { isCircular: true });
    return {
      avgProj: dot3Arr(c, normal), centerU: cu, centerV: cv,
      maxRadius: maxR, minRadius: bore.radius, boreCenterOffset: [bore.du, bore.dv], innerBores,
      halfU: maxR, halfV: maxR, isCircular: true,
    };
  }

  if (pts.length === 0) return null;
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let avgProj = 0;
  for (const p of pts) {
    const u = dot3Arr(p, uAxis);
    const v = dot3Arr(p, vAxis);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    avgProj += dot3Arr(p, normal);
  }
  avgProj /= pts.length;
  const halfU = 0.5 * (maxU - minU);
  const halfV = 0.5 * (maxV - minV);
  const centerU = 0.5 * (minU + maxU);
  const centerV = 0.5 * (minV + maxV);
  const polyMaxR = Math.min(halfU, halfV);

  // Pick the outermost circle/arc whose center matches the merged coplanar group's center
  // (recovers exact bezel/ring radius across 2x180° / 3x120° / 4x90° revolved split faces, #6032).
  let bestCenteredCircle: { center: [number, number, number]; radius: number } | null = null;
  for (const c of circles) {
    const cu = dot3Arr(c.center, uAxis);
    const cv = dot3Arr(c.center, vAxis);
    const withinBox = cu >= minU - 1e-2 && cu <= maxU + 1e-2 && cv >= minV - 1e-2 && cv <= maxV + 1e-2;
    const centerDist = Math.hypot(cu - centerU, cv - centerV);
    const nearCenter = centerDist <= Math.max(0.5, c.radius * 0.15);
    const fitsExtent = c.radius <= Math.max(halfU, halfV) + 0.5;
    if (withinBox && nearCenter && fitsExtent) {
      if (!bestCenteredCircle || c.radius > bestCenteredCircle.radius) {
        bestCenteredCircle = c;
      }
    }
  }
  if (bestCenteredCircle && bestCenteredCircle.radius >= polyMaxR - 1e-2) {
    const cu = dot3Arr(bestCenteredCircle.center, uAxis), cv = dot3Arr(bestCenteredCircle.center, vAxis);
    const maxR = bestCenteredCircle.radius;
    const bore = findConcentricInnerBore(circles, uAxis, vAxis, cu, cv, maxR);
    const innerBores = collectInteriorBores(circles, uAxis, vAxis, cu, cv, maxR, { isCircular: true });
    return {
      avgProj: dot3Arr(bestCenteredCircle.center, normal), centerU: cu, centerV: cv,
      maxRadius: maxR, minRadius: bore.radius, boreCenterOffset: [bore.du, bore.dv], innerBores,
      halfU: maxR, halfV: maxR, isCircular: true,
    };
  }
  if (fullCircles.length > 0 && fullCircles[0].radius > polyMaxR + 1e-3) {
    const cu = dot3Arr(fullCircles[0].center, uAxis), cv = dot3Arr(fullCircles[0].center, vAxis);
    const maxR = fullCircles[0].radius;
    const bore = findConcentricInnerBore(circles, uAxis, vAxis, cu, cv, maxR);
    const innerBores = collectInteriorBores(circles, uAxis, vAxis, cu, cv, maxR, { isCircular: true });
    return {
      avgProj: dot3Arr(fullCircles[0].center, normal), centerU: cu, centerV: cv,
      maxRadius: maxR, minRadius: bore.radius, boreCenterOffset: [bore.du, bore.dv], innerBores,
      halfU: maxR, halfV: maxR, isCircular: true,
    };
  }
  const bore = findConcentricInnerBore(circles, uAxis, vAxis, centerU, centerV, polyMaxR);
  const innerBores = collectInteriorBores(circles, uAxis, vAxis, centerU, centerV, polyMaxR, {
    isCircular: false, minU, maxU, minV, maxV,
  });
  return {
    avgProj, centerU, centerV, maxRadius: polyMaxR,
    minRadius: bore.radius, boreCenterOffset: [bore.du, bore.dv], innerBores,
    halfU, halfV, isCircular: false,
  };
}

function facePlaneOffset(brep: Brep, face: Brep['faces'][number], normal: readonly [number, number, number]): number | null {
  const loopById = new Map(brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(brep.edges.map((e) => [e.id, e]));
  const vertById = new Map(brep.vertices.map((v) => [v.id, v]));
  let sum = 0;
  let count = 0;
  for (const lid of face.loops) {
    const loop = loopById.get(lid);
    if (!loop) continue;
    for (const cid of loop.coedges) {
      const ce = coedgeById.get(cid);
      const e = ce ? edgeById.get(ce.edge) : undefined;
      if (!e) continue;
      for (const vid of e.vertices) {
        const vp = vertById.get(vid)?.point;
        if (vp) {
          sum += dot3Arr(vp, normal);
          count++;
        }
      }
    }
  }
  return count > 0 ? sum / count : null;
}

export function extractTargetPlanarHost(
  brep: Brep,
  targetId: string,
  side: BarocadFaceDirection,
  hostRot: Mat3 | null = null,
): PlanarHostSpec {
  const worldSideVec = SIDE_VECTORS[side];
  const candidateSideVecs: (readonly [number, number, number])[] = [worldSideVec];
  if (hostRot) {
    const rotated = normalize3Arr(mulMat3Vec3(hostRot, worldSideVec));
    if (dot3Arr(rotated, worldSideVec) < 0.999) {
      candidateSideVecs.push(rotated);
    }
  }

  let matchedSideVec: readonly [number, number, number] = worldSideVec;
  let bestScore = -Infinity;
  let bestMaxRadius = -Infinity;
  let bestNormal: [number, number, number] = [worldSideVec[0], worldSideVec[1], worldSideVec[2]];
  let bestUAxis: [number, number, number] = [1, 0, 0];
  let bestVAxis: [number, number, number] = [0, 1, 0];
  let bestInfo: {
    avgProj: number;
    centerU: number;
    centerV: number;
    maxRadius: number;
    minRadius: number;
    boreCenterOffset: readonly [number, number];
    innerBores: readonly PlanarInnerBoreSpec[];
    halfU: number;
    halfV: number;
    isCircular: boolean;
  } | null = null;

  for (const sideVec of candidateSideVecs) {
    // Group coplanar faces sharing normal (align >= 0.98, mutual dot >= 0.9999) and plane offset (<= 1e-4 mm) (#6032).
    const groups: { normal: [number, number, number]; align: number; offset: number; faces: Brep['faces'][number][] }[] = [];
    for (const face of brep.faces) {
      const a = face.analytic;
      if (!a || a.kind !== 'plane') continue;
      const n = normalize3Arr([a.normal[0], a.normal[1], a.normal[2]]);
      const align = dot3Arr(n, sideVec);
      if (align < 0.98) continue;
      const offset = facePlaneOffset(brep, face, n);
      if (offset === null) continue;
      const existing = groups.find(
        (g) => dot3Arr(g.normal, n) >= 0.9999 && Math.abs(g.offset - offset) <= 1e-4,
      );
      if (existing) {
        existing.faces.push(face);
      } else {
        groups.push({ normal: n, align, offset, faces: [face] });
      }
    }
    for (const grp of groups) {
      const { uAxis, vAxis } = basisForPlanarHost(grp.normal, hostRot);
      const info = collectCoplanarFacesExtentInfo(brep, grp.faces, grp.normal, uAxis, vAxis);
      if (!info) continue;
      const projAlongSide = info.avgProj * grp.align;
      if (
        projAlongSide > bestScore + 1e-4 ||
        (Math.abs(projAlongSide - bestScore) <= 1e-4 && info.maxRadius > bestMaxRadius + 1e-4)
      ) {
        matchedSideVec = sideVec;
        bestScore = projAlongSide;
        bestMaxRadius = info.maxRadius;
        bestNormal = grp.normal;
        bestUAxis = uAxis;
        bestVAxis = vAxis;
        bestInfo = info;
      }
    }
    if (bestInfo) break;
  }

  // Compute total body extent along matchedSideVec for engrave depth safety guard.
  let minAlong = Infinity;
  let maxAlong = -Infinity;
  for (const v of brep.vertices) {
    const p = v.point;
    const d = p[0] * matchedSideVec[0] + p[1] * matchedSideVec[1] + p[2] * matchedSideVec[2];
    if (d < minAlong) minAlong = d;
    if (d > maxAlong) maxAlong = d;
  }

  if (!bestInfo) {
    throw new Error(`scale_ticks face=planar found no planar "${side}" face on "${targetId}"`);
  }

  const maxRadius = bestInfo.maxRadius;
  if (!Number.isFinite(maxRadius) || maxRadius <= 0.2) {
    throw new Error(`scale_ticks face=planar "${side}" face on "${targetId}" is too small (${maxRadius.toFixed(3)} mm)`);
  }
  const center: [number, number, number] = [
    bestNormal[0] * bestInfo.avgProj + bestUAxis[0] * bestInfo.centerU + bestVAxis[0] * bestInfo.centerV,
    bestNormal[1] * bestInfo.avgProj + bestUAxis[1] * bestInfo.centerU + bestVAxis[1] * bestInfo.centerV,
    bestNormal[2] * bestInfo.avgProj + bestUAxis[2] * bestInfo.centerU + bestVAxis[2] * bestInfo.centerV,
  ];
  const bodyThickness = Number.isFinite(maxAlong - minAlong) && maxAlong > minAlong ? maxAlong - minAlong : 1e6;
  return {
    center, normal: bestNormal, uAxis: bestUAxis, vAxis: bestVAxis,
    maxRadius, minRadius: bestInfo.minRadius, boreCenterOffset: bestInfo.boreCenterOffset,
    innerBores: bestInfo.innerBores,
    halfU: bestInfo.halfU, halfV: bestInfo.halfV,
    isCircular: bestInfo.isCircular, bodyThickness,
  };
}

function factorCopiesWithinLimit(total: number, limit: number): number[] | null {
  if (total <= 1) return [];
  if (total <= limit) return [total];
  const factors: number[] = [];
  let rem = total;
  while (rem > limit) {
    let best = -1;
    for (let d = Math.min(limit, Math.floor(Math.sqrt(rem))); d >= 2; d--) {
      if (rem % d === 0) {
        best = d;
        break;
      }
    }
    if (best < 0) return null;
    factors.push(best);
    rem = Math.floor(rem / best);
  }
  if (rem > 1) factors.push(rem);
  return factors;
}

export type { ScaleTicksArcSpec };

export function buildPlanarTickToolIdx(
  ctx: SliceEvaluatorContext,
  host: PlanarHostSpec,
  outerR: number,
  count: number,
  majorEvery: number,
  h: number,
  width: number,
  depth: number,
  mode: 'decal' | 'engrave',
  arc: ScaleTicksArcSpec = { startDeg: 0, spanDeg: 360, clockwise: false },
): number {
  const { center: c, normal: n, uAxis: u, vAxis: v } = host;
  const d0 = mode === 'decal' ? 0.02 : -depth;
  const extH = mode === 'decal' ? depth : depth + Math.max(0.05, depth * 0.5);
  const isFullCircle = Math.abs(arc.spanDeg - 360) <= 1e-6;
  const dir = arc.clockwise ? -1 : 1;
  const denom = isFullCircle ? count : count - 1;

  const pushTickAt = (i: number): number => {
    const theta = ((arc.startDeg + (dir * arc.spanDeg * i) / denom) * Math.PI) / 180;
    const cs = Math.cos(theta);
    const sn = Math.sin(theta);
    const rx = cs * u[0] + sn * v[0], ry = cs * u[1] + sn * v[1], rz = cs * u[2] + sn * v[2];
    const isMajor = majorEvery === 0 || i % majorEvery === 0 || (!isFullCircle && i === count - 1);
    const tickH = isMajor ? h : 0.55 * h;
    const rMid = outerR - 0.5 * tickH;
    const plane: DocPlane = {
      origin: [c[0] + rx * rMid + n[0] * d0, c[1] + ry * rMid + n[1] * d0, c[2] + rz * rMid + n[2] * d0],
      normal: [n[0], n[1], n[2]],
      xAxis: [rx, ry, rz],
    };
    const skIdx = ctx.pushNode({ kind: 'sketch', profile: 'rectangle', min: [-tickH / 2, -width / 2], max: [tickH / 2, width / 2], plane });
    return ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: extH });
  };

  const patternAxisFields = { axis: 'z' as const, axisVector: [n[0], n[1], n[2]] as [number, number, number], pivot: [c[0], c[1], c[2]] as [number, number, number] };

  const applyPattern = (clusterIdx: number, groups: number): number | null => {
    const factors = factorCopiesWithinLimit(groups, 512);
    if (!factors) return null;
    let cur = clusterIdx;
    let stepAngle = 360 / groups;
    for (const f of factors) {
      cur = ctx.pushNode({ kind: 'circular-pattern', parent: { node: cur, side: 'solid' }, ...patternAxisFields, angle: stepAngle, count: f, result: 'one' });
      stepAngle *= f;
    }
    return cur;
  };

  if (isFullCircle) {
    if (majorEvery === 0 || majorEvery === 1) {
      const patterned = applyPattern(pushTickAt(0), count);
      if (patterned !== null) return patterned;
    } else if (count % majorEvery === 0) {
      const groups = count / majorEvery;
      const cluster = reduceBalancedUnionLocal(ctx, Array.from({ length: majorEvery }, (_, i) => pushTickAt(i)));
      const patterned = applyPattern(cluster, groups);
      if (patterned !== null) return patterned;
    }
  }

  return reduceBalancedUnionLocal(ctx, Array.from({ length: count }, (_, i) => pushTickAt(i)));
}

export function buildPlanarLabelIndices(
  ctx: SliceEvaluatorContext,
  host: PlanarHostSpec,
  outerR: number,
  h: number,
  count: number,
  depth: number,
  labelEvery: number,
  labelSize: number,
  labelMin: number,
  labelMax: number,
  glyphContours: Readonly<Record<string, {
    readonly outer: readonly (readonly [number, number])[];
    readonly holes: readonly (readonly (readonly [number, number])[])[];
    readonly narrow?: boolean;
  }>>,
  arc: ScaleTicksArcSpec = { startDeg: 0, spanDeg: 360, clockwise: false },
  labelOrientation: 'radial' | 'upright' = 'upright',
  labelDecimals?: number,
  labelUp?: readonly [number, number, number],
  explicitLabelR?: number,
): number[] {
  const { center: c, normal: n, uAxis: u, vAxis: v } = host;
  const isFullCircle = Math.abs(arc.spanDeg - 360) <= 1e-6;
  const dir = arc.clockwise ? -1 : 1;
  const denom = isFullCircle ? count : count - 1;
  const uprightU = resolvePlanarUprightXAxis(host, labelUp);
  const digitW = labelSize * 0.56, charGap = labelSize * 0.22;
  const strokeW = Math.min(Math.max(0.06, labelSize * 0.14), digitW * 0.38, labelSize * 0.24);
  const halfH = 0.5 * labelSize, halfW = 0.5 * digitW, halfS = 0.5 * strokeW;
  const xs = [-halfW, -halfW + strokeW, halfW - strokeW, halfW] as const;
  const ys = [-halfH, -halfH + strokeW, -halfS, halfS, halfH - strokeW, halfH] as const;
  const toLoop = (pts: readonly (readonly [number, number])[], xLeft: number, isNarrow: boolean) =>
    pts.map(([gx, gy]) => ({ kind: 'line' as const, start: [xLeft + (isNarrow ? gx * strokeW : xs[gx] + halfW), ys[gy]] as [number, number] }));

  const labelIndices: number[] = [];
  for (let i = 0; i < count; i += labelEvery) labelIndices.push(i);
  if (!isFullCircle && labelIndices.length > 0) {
    const last = labelIndices[labelIndices.length - 1];
    if (last < count - 1 && count - 1 - last >= Math.max(1, Math.ceil(labelEvery * 0.5))) {
      labelIndices.push(count - 1);
    }
  }
  const out: number[] = [];
  for (const i of labelIndices) {
    const text = formatScaleNumericLabel(labelMin + ((labelMax - labelMin) * i) / denom, labelDecimals);
    const chars = [...text].filter((ch) => glyphContours[ch]);
    if (chars.length === 0) continue;
    const widths = chars.map((ch) => (glyphContours[ch].narrow ? strokeW : digitW));
    const totalW = widths.reduce((a, b) => a + b, 0) + Math.max(0, chars.length - 1) * charGap;
    const theta = ((arc.startDeg + (dir * arc.spanDeg * i) / denom) * Math.PI) / 180;
    const cs = Math.cos(theta), sn = Math.sin(theta);
    const rx = cs * u[0] + sn * v[0], ry = cs * u[1] + sn * v[1], rz = cs * u[2] + sn * v[2];
    const xAxis: [number, number, number] = labelOrientation === 'radial'
      ? [sn * u[0] - cs * v[0], sn * u[1] - cs * v[1], sn * u[2] - cs * v[2]]
      : [uprightU[0], uprightU[1], uprightU[2]];
    const rLabel = computePlanarLabelRadius(outerR, h, labelSize, totalW, labelSize, [rx, ry, rz], xAxis, n, explicitLabelR);
    const plane: DocPlane = {
      origin: [c[0] + rx * rLabel + n[0] * 0.02, c[1] + ry * rLabel + n[1] * 0.02, c[2] + rz * rLabel + n[2] * 0.02],
      normal: [n[0], n[1], n[2]],
      xAxis,
    };
    let cursorX = -0.5 * totalW;
    for (let ci = 0; ci < chars.length; ci++) {
      const contour = glyphContours[chars[ci]];
      const xLeft = cursorX;
      cursorX += widths[ci] + charGap;
      const segments = toLoop(contour.outer, xLeft, Boolean(contour.narrow));
      const holes = contour.holes.map((hole) => toLoop(hole, xLeft, Boolean(contour.narrow)));
      const skIdx = ctx.pushNode({ kind: 'sketch', profile: 'loop', segments, ...(holes.length > 0 ? { holes } : {}), plane });
      out.push(ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: depth }));
    }
  }
  return out;
}

export function emitPlanarScaleTicks(params: {
  readonly targetId: string;
  readonly targetRec: BodyRecord;
  readonly brep: Brep;
  readonly kv: Readonly<Record<string, string>>;
  readonly env: Readonly<Record<string, number>>;
  readonly scope: GeometryScopeSpec;
  readonly ctx: SliceEvaluatorContext;
  readonly localBodies: Map<string, BodyRecord>;
  readonly count: number;
  readonly majorEvery: number;
  readonly mode: 'decal' | 'engrave';
  readonly labelsSpec: ScaleTicksLabelsSpec;
  readonly labelDecimals?: number;
  readonly arc: ScaleTicksArcSpec;
  readonly labelOrientation: 'radial' | 'upright';
  readonly explicitLabelOrientation: boolean;
  readonly maxScaleLabels: number;
  readonly allocateUniqueTickId: (localBodies: ReadonlyMap<string, BodyRecord>, targetId: string) => string;
  readonly glyphContours: Readonly<Record<string, {
    readonly outer: readonly (readonly [number, number])[];
    readonly holes: readonly (readonly (readonly [number, number])[])[];
    readonly narrow?: boolean;
  }>>;
}): void {
  const {
    targetId, targetRec, brep, kv, env, scope, ctx, localBodies,
    count, majorEvery, mode, labelsSpec, labelDecimals, arc, labelOrientation, explicitLabelOrientation,
    maxScaleLabels, allocateUniqueTickId, glyphContours,
  } = params;
  const unquote = (raw: string): string => (parseQuotedString(raw) ?? raw).trim();
  const sideRaw = normalizePlanarSideToken(kv.side);
  const offset2D = parsePlanarScaleTicksOffset(kv.at, env, sideRaw);
  const hostRot = extractHostRotationMatrix(ctx.nodes, targetRec.nodeIdx);
  const rawHost = extractTargetPlanarHost(brep, targetId, sideRaw, hostRot);
  const {
    host: pHost,
    boreOffset,
    boreRadius,
    boreCenter,
    nonCoaxialBores,
    minAllowedR,
    hasNonZeroAt,
  } = applyPlanarScaleTicksOffset(rawHost, offset2D, sideRaw, targetId, arc);
  const minR = pHost.minRadius;
  const floorR = Math.max(minR, minAllowedR);
  const radialBand = pHost.maxRadius - floorR;
  if (minR > 0 && pHost.maxRadius - minR < 0.25) {
    throw new Error(
      `scale_ticks face=planar annular ring width (${(pHost.maxRadius - minR).toFixed(3)} mm, inner ${minR.toFixed(3)} to outer ${pHost.maxRadius.toFixed(3)} mm) is too narrow for ticks (need >= 0.25 mm)`,
    );
  }
  const margin = floorR > 0 ? Math.min(0.15, radialBand * 0.12) : 0;
  const minSafeInner = floorR > 0 ? floorR + margin : 0.1;
  const maxSafeOuter = floorR > 0 ? pHost.maxRadius - margin : pHost.maxRadius;
  const rRaw = kv.r ?? kv.radius;
  const defaultOuterR = Number((pHost.maxRadius * 0.92).toFixed(4));
  const defaultH0 = Math.min(defaultOuterR * 0.25, Math.max(1.0, defaultOuterR * 0.12));
  const needsAnnularAutoClamp =
    floorR > 0 && rRaw === undefined && (defaultOuterR - defaultH0 < minSafeInner || defaultOuterR <= minSafeInner + 0.05);
  const outerR = rRaw !== undefined
    ? evalLengthExpr(rRaw, env, 'scale_ticks r')
    : needsAnnularAutoClamp
      ? Number(maxSafeOuter.toFixed(4))
      : defaultOuterR;
  if (!Number.isFinite(outerR) || outerR <= 0.2 || outerR > pHost.maxRadius + 1e-4) {
    throw new Error(`scale_ticks r must be in (0.2, ${pHost.maxRadius.toFixed(3)}] mm (got ${rRaw ?? outerR})`);
  }
  if (minR > 0 && outerR <= minR + 0.05) {
    throw new Error(
      `scale_ticks r (${outerR.toFixed(3)} mm) lies inside annular bore (minRadius = ${minR.toFixed(3)} mm; use r in (${(minR + 0.05).toFixed(3)}, ${pHost.maxRadius.toFixed(3)}])`,
    );
  }
  if (minAllowedR > 0 && outerR <= minAllowedR + 0.05) {
    throw new Error(
      `scale_ticks r (${outerR.toFixed(3)} mm) lies outside planar face bounds for partial arc (use r in (${(minAllowedR + 0.05).toFixed(3)}, ${pHost.maxRadius.toFixed(3)}] mm)`,
    );
  }
  const rawAutoH = Math.min(outerR * 0.25, Math.max(1.0, outerR * 0.12));
  const availSpan = outerR - minSafeInner;
  const autoH = floorR > 0 && outerR - rawAutoH < minSafeInner
    ? Math.min(rawAutoH, Math.max(0.02, Number(((availSpan > 0.05 ? availSpan : outerR - floorR) * 0.85).toFixed(4))))
    : rawAutoH;
  const h = kv.h !== undefined ? evalLengthExpr(kv.h, env, 'scale_ticks h') : autoH;
  if (!Number.isFinite(h) || h <= 0 || h >= outerR - 0.1) {
    throw new Error(`scale_ticks h must be in (0, ${(outerR - 0.1).toFixed(3)}) mm (got ${kv.h})`);
  }
  if (minR > 0 && outerR - h < minR - 1e-4) {
    throw new Error(
      `scale_ticks inner radius (r - h = ${(outerR - h).toFixed(3)} mm) extends into annular bore (minRadius = ${minR.toFixed(3)} mm; reduce h <= ${(outerR - minR).toFixed(3)} mm)`,
    );
  }
  if (minAllowedR > 0 && outerR - h < minAllowedR - 1e-4) {
    throw new Error(
      `scale_ticks inner radius (r - h = ${(outerR - h).toFixed(3)} mm) extends outside planar face bounds (requires r - h >= ${minAllowedR.toFixed(3)} mm; reduce h <= ${(outerR - minAllowedR).toFixed(3)} mm)`,
    );
  }
  assertOffCenterPlanarBoreClearance(outerR, h, boreRadius, boreOffset, offset2D, arc, boreCenter, nonCoaxialBores);
  const arcLen = ((arc.spanDeg / 360) * 2 * Math.PI) * (outerR - h);
  const width = kv.width !== undefined
    ? evalLengthExpr(kv.width, env, 'scale_ticks width')
    : Math.min(0.45, (0.28 * arcLen) / count);
  if (!Number.isFinite(width) || width <= 0 || width * count >= 0.85 * arcLen) {
    throw new Error(`scale_ticks width (${width.toFixed(3)} mm) × count (${count}) overlaps planar inner arc (${arcLen.toFixed(2)} mm)`);
  }
  const depth = kv.depth !== undefined ? evalLengthExpr(kv.depth, env, 'scale_ticks depth') : (mode === 'decal' ? 0.12 : 0.25);
  if (!Number.isFinite(depth) || depth <= 0) throw new Error(`scale_ticks depth must be > 0 mm (got ${kv.depth})`);
  if (mode === 'engrave' && depth >= pHost.bodyThickness - 1e-4) {
    throw new Error(`scale_ticks engrave depth (${depth} mm) exceeds body thickness (${pHost.bodyThickness.toFixed(3)} mm)`);
  }
  let labelEvery: number | undefined;
  let labelSize: number | undefined;
  let labelMin = 0;
  let labelMax = 360;
  const hasCustomLabelRange = kv.label_min !== undefined || kv.label_max !== undefined;
  const hasLabels = labelsSpec.mode !== 'none';
  if (hasLabels) {
    labelEvery = kv.label_every !== undefined
      ? evalScalarExpr(kv.label_every, env, 'scale_ticks label_every')
      : (majorEvery > 0 ? majorEvery : Math.max(1, Math.round(count / 12)));
    if (!Number.isFinite(labelEvery) || !Number.isInteger(labelEvery) || labelEvery < 1 || labelEvery > count) {
      throw new Error(`scale_ticks label_every must be an integer in [1, ${count}] (got ${kv.label_every})`);
    }
    if (labelsSpec.mode === 'deg' && Math.ceil(count / labelEvery) > maxScaleLabels) {
      throw new Error(`scale_ticks labels=deg produces too many labels (max ${maxScaleLabels})`);
    }
    labelSize = kv.label_size !== undefined
      ? evalLengthExpr(kv.label_size, env, 'scale_ticks label_size')
      : Math.min(2.6, Math.max(1.2, (outerR - h) * 0.18));
    if (!Number.isFinite(labelSize) || labelSize <= 0 || labelSize > outerR * 0.5) {
      throw new Error(`scale_ticks label_size must be in (0, ${(outerR * 0.5).toFixed(2)}] mm`);
    }
    if (labelsSpec.mode === 'deg' && hasCustomLabelRange) {
      if (kv.label_min !== undefined) labelMin = evalScalarExpr(kv.label_min, env, 'scale_ticks label_min');
      if (kv.label_max !== undefined) labelMax = evalScalarExpr(kv.label_max, env, 'scale_ticks label_max');
      if (!Number.isFinite(labelMin) || !Number.isFinite(labelMax) || Math.abs(labelMax - labelMin) <= 1e-9) {
        throw new Error('scale_ticks label_min and label_max must be finite and distinct');
      }
    }
  }
  const { labelUp, labelR } = parsePlanarLabelOverrides(kv, env, hasLabels, labelOrientation, pHost.normal, outerR);
  const ticksBaseIdx = buildPlanarTickToolIdx(ctx, pHost, outerR, count, majorEvery, h, width, depth, mode, arc);
  const labelIndices = labelsSpec.mode === 'deg'
    ? buildPlanarLabelIndices(ctx, pHost, outerR, h, count, depth, labelEvery!, labelSize!, labelMin, labelMax, glyphContours, arc, labelOrientation, labelDecimals, labelUp, labelR)
    : labelsSpec.mode === 'custom'
      ? buildPlanarCustomLabelIndices(
          ctx, pHost, outerR, h,
          computeCustomLabelAnglesDeg(labelsSpec.customLabels!, count, majorEvery, kv.label_every !== undefined ? labelEvery : undefined, arc),
          depth, labelSize!, labelOrientation, resolvePlanarUprightXAxis(pHost, labelUp), mode, labelR,
        )
      : [];
  const ticksIdx = labelIndices.length > 0 ? reduceBalancedUnionLocal(ctx, [ticksBaseIdx, ...labelIndices]) : ticksBaseIdx;
  const arcMeta = {
    ...(Math.abs(arc.startDeg) > 1e-6 ? { start: arc.startDeg } : {}),
    ...(Math.abs(arc.spanDeg - 360) > 1e-6 ? { span: arc.spanDeg } : {}),
    ...(arc.clockwise ? { clockwise: true as const } : {}),
  };
  if (mode === 'decal') {
    const look = ctx.resolveAppearance(kv, scope);
    const tickId = allocateUniqueTickId(localBodies, targetId);
    const fullTargetId = scope.prefix ? `${scope.prefix}.${targetId}` : targetId;
    const rawMatName = kv.material !== undefined ? unquote(kv.material) : undefined;
    localBodies.set(tickId, {
      nodeIdx: ticksIdx,
      rootIdx: ticksIdx,
      color: look.color,
      material: look.material,
      decalOf: fullTargetId,
      decalTargetNodeIdx: targetRec.nodeIdx,
      decalScaleTicks: {
        face: 'planar',
        ...(sideRaw !== 'top' ? { side: sideRaw } : {}),
        ...(hasNonZeroAt && offset2D ? { at: [offset2D[0], offset2D[1]] as const } : {}),
        ...(rRaw !== undefined ? { r: outerR } : {}),
        count,
        majorEvery,
        ...(kv.h !== undefined ? { h } : {}),
        ...(kv.width !== undefined ? { width } : {}),
        ...(kv.depth !== undefined ? { depth } : {}),
        ...arcMeta,
        ...(kv.color !== undefined && look.color ? { color: look.color } : {}),
        ...(rawMatName ? { materialName: rawMatName } : {}),
        ...(hasLabels
          ? {
              ...(labelsSpec.mode === 'deg' ? { labels: 'deg' as const } : { customLabels: labelsSpec.customLabels }),
              ...(kv.label_every !== undefined ? { labelEvery } : {}),
              ...(kv.label_size !== undefined ? { labelSize } : {}),
              ...(labelDecimals !== undefined ? { labelDecimals } : {}),
              ...(explicitLabelOrientation || labelOrientation !== 'upright' ? { labelOrientation } : {}),
              ...(labelUp ? { labelUp } : {}),
              ...(labelR !== undefined ? { labelR } : {}),
            }
          : {}),
        ...(labelsSpec.mode === 'deg' && hasCustomLabelRange ? { labelMin, labelMax } : {}),
      },
    });
    return;
  }
  if (kv.color !== undefined || kv.material !== undefined) {
    ctx.warnings.push(`scale_ticks mode=engrave on "${targetId}" ignores color/material (host appearance preserved)`);
  }
  const diffIdx = ctx.pushNode({
    kind: 'difference',
    parent: { node: targetRec.nodeIdx, side: 'solid' },
    tool: { node: ticksIdx, side: 'solid' },
    made: {
      command: 'scale_ticks',
      values: {
        face: 'planar',
        ...(sideRaw !== 'top' ? { side: sideRaw } : {}),
        ...(hasNonZeroAt && offset2D ? { atJson: JSON.stringify([offset2D[0], offset2D[1]]) } : {}),
        ...(rRaw !== undefined ? { r: outerR } : {}),
        count,
        majorEvery,
        ...(kv.h !== undefined ? { h } : {}),
        ...(kv.width !== undefined ? { width } : {}),
        ...(kv.depth !== undefined ? { depth } : {}),
        ...(Math.abs(arc.startDeg) > 1e-6 ? { start: arc.startDeg } : {}),
        ...(Math.abs(arc.spanDeg - 360) > 1e-6 ? { span: arc.spanDeg } : {}),
        ...(arc.clockwise ? { clockwise: 1 } : {}),
        ...(labelsSpec.mode === 'custom'
          ? {
              labelsJson: JSON.stringify(labelsSpec.customLabels),
              ...(kv.label_every !== undefined ? { labelEvery } : {}),
              ...(kv.label_size !== undefined ? { labelSize } : {}),
              ...(labelDecimals !== undefined ? { labelDecimals } : {}),
              ...(explicitLabelOrientation || labelOrientation !== 'upright' ? { labelOrientation } : {}),
              ...(labelUp ? { labelUpJson: JSON.stringify(labelUp) } : {}),
              ...(labelR !== undefined ? { labelR } : {}),
            }
          : {}),
        mode: 'engrave',
      },
    },
  });
  localBodies.set(targetId, { ...targetRec, nodeIdx: diffIdx, loftMeta: undefined });
}
