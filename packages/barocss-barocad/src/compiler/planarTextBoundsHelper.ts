import { partBreps, type Brep } from '@barocss/cad-model/engine';
import type { BarocadFaceDirection } from '../types.js';
import { buildFacePlane, cross3, dot3 } from './parseHelpers.js';
import type { SliceEvaluatorContext } from './types.js';

function evalRationalNurbsPoint3D(
  curve: NonNullable<Brep['edges'][number]['curve']>,
  t: number,
): [number, number, number] {
  const p = curve.degree;
  const knots = curve.knots;
  const cps = curve.controlPoints;
  const weights = curve.weights;
  const n = cps.length - 1;
  if (n < 0) return [0, 0, 0];
  if (p <= 0 || knots.length < n + p + 2) {
    const pt = cps[0];
    return [pt[0], pt[1], pt[2]];
  }
  const tMin = knots[p];
  const tMax = knots[n + 1];
  const u = Math.max(tMin, Math.min(tMax, t));
  let span = n;
  if (u < tMax) {
    let lo = p;
    let hi = n + 1;
    let mid = (lo + hi) >> 1;
    while (u < knots[mid] || u >= knots[mid + 1]) {
      if (u < knots[mid]) hi = mid;
      else lo = mid;
      mid = (lo + hi) >> 1;
      if (hi - lo <= 1) {
        mid = lo;
        break;
      }
    }
    span = Math.max(p, Math.min(n, mid));
  }
  const N = new Array<number>(p + 1).fill(0);
  const left = new Array<number>(p + 1).fill(0);
  const right = new Array<number>(p + 1).fill(0);
  N[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - knots[span + 1 - j];
    right[j] = knots[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom > 1e-12 ? N[r] / denom : 0;
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }
  let x = 0;
  let y = 0;
  let z = 0;
  let wSum = 0;
  for (let i = 0; i <= p; i++) {
    const idx = span - p + i;
    const cp = cps[idx];
    const wi = weights ? (weights[idx] ?? 1) : 1;
    const nw = N[i] * wi;
    x += nw * cp[0];
    y += nw * cp[1];
    z += nw * cp[2];
    wSum += nw;
  }
  if (Math.abs(wSum) <= 1e-12) {
    const pt = cps[Math.min(n, Math.max(0, span))];
    return [pt[0], pt[1], pt[2]];
  }
  return [x / wSum, y / wSum, z / wSum];
}

export function pointInPolygon2D(
  pu: number,
  pv: number,
  poly: readonly (readonly [number, number])[],
  edgeTol: number,
  includeBoundary: boolean,
): boolean {
  const m = poly.length;
  if (m < 3) return false;
  let inside = false;
  const tolSq = edgeTol * edgeTol;
  for (let i = 0, j = m - 1; i < m; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const dx = xi - xj;
    const dy = yi - yj;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((pu - xj) * dx + (pv - yj) * dy) / lenSq)) : 0;
    const px = xj + t * dx;
    const py = yj + t * dy;
    if ((pu - px) * (pu - px) + (pv - py) * (pv - py) <= tolSq) return includeBoundary;
    const intersects = (yi > pv) !== (yj > pv) && pu < ((xj - xi) * (pv - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export interface PlanarFaceLoops2D {
  readonly outer: readonly [number, number][];
  readonly inners: readonly (readonly [number, number][])[];
}

export interface ExtremalPlanarFaceInfo {
  readonly hasPlanarFace: boolean;
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
  readonly faces: readonly PlanarFaceLoops2D[];
  /** Custom plane when the matched extremal planar face is tilted/rotated (#6493). */
  readonly plane?: {
    readonly origin: [number, number, number];
    readonly normal: [number, number, number];
    readonly xAxis: [number, number, number];
  };
  /** Body thickness along `plane.normal` when `plane` is set (#6493). */
  readonly faceSpan?: number;
}

/**
 * Inspects the evaluated B-Rep for actual planar face(s) at the requested `faceRaw`
 * extremum so rounded/curved/filleted non-box hosts validate text against the true flat
 * face geometry rather than the global body AABB (#5920), and rotated planar faces
 * (`rot=[0,0,35]`, etc.) resolve their true local plane frame instead of being misdiagnosed
 * as curved surfaces (#6493).
 */
export function inspectExtremalPlanarFaceBounds(
  ctx: SliceEvaluatorContext,
  targetNodeIdx: number,
  bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
  faceRaw: BarocadFaceDirection,
): ExtremalPlanarFaceInfo | null {
  if (targetNodeIdx < 0 || targetNodeIdx >= ctx.nodes.length) return null;
  let brep: Brep | undefined;
  try {
    const { subDoc, targetKey } = ctx.buildNodeSliceDoc([targetNodeIdx]);
    const breps = partBreps(subDoc);
    brep = breps.find((b) => b.key === targetKey)?.brep ?? breps[0]?.brep;
  } catch {
    // Intentional fallback: skip planar-face B-Rep check and fall back to global body AABB text bounds validation.
    return null;
  }
  if (!brep || brep.faces.length === 0) return null;

  const facePlane = buildFacePlane(bounds, faceRaw, 0);
  const n = facePlane.normal;
  const uAxis = facePlane.xAxis;
  const vAxis = cross3(n, uAxis);
  const origin = facePlane.origin;

  const loopById = new Map(brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(brep.edges.map((e) => [e.id, e]));
  const vertById = new Map(brep.vertices.map((v) => [v.id, v]));

  const faces: PlanarFaceLoops2D[] = [];
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  const sampleLoop3D = (loop: Brep['loops'][number]): [number, number, number][] => {
    const pts: [number, number, number][] = [];
    for (const cid of loop.coedges) {
      const ce = coedgeById.get(cid);
      if (!ce) continue;
      const edge = edgeById.get(ce.edge);
      if (!edge) continue;
      if (edge.curve && edge.curve.degree >= 2 && edge.curve.controlPoints.length >= 2) {
        const deg = edge.curve.degree;
        const knots = edge.curve.knots;
        const t0 = knots[deg];
        const t1 = knots[edge.curve.controlPoints.length];
        const steps = Math.max(16, edge.curve.controlPoints.length * 4);
        for (let k = 0; k < steps; k++) {
          const frac = ce.sense === 'reversed' ? 1 - k / steps : k / steps;
          pts.push(evalRationalNurbsPoint3D(edge.curve, t0 + frac * (t1 - t0)));
        }
      } else {
        const vid = ce.sense === 'reversed' ? edge.vertices[1] : edge.vertices[0];
        const vp = vertById.get(vid)?.point;
        if (vp) pts.push([vp[0], vp[1], vp[2]]);
      }
    }
    return pts;
  };

  const projectLoopTo2D = (
    pts3D: readonly (readonly [number, number, number])[],
    pOrigin: readonly [number, number, number],
    pU: readonly [number, number, number],
    pV: readonly [number, number, number],
  ): [number, number][] => {
    const poly: [number, number][] = [];
    for (const p3 of pts3D) {
      const dx = p3[0] - pOrigin[0];
      const dy = p3[1] - pOrigin[1];
      const dz = p3[2] - pOrigin[2];
      const uv: [number, number] = [
        dx * pU[0] + dy * pU[1] + dz * pU[2],
        dx * pV[0] + dy * pV[1] + dz * pV[2],
      ];
      if (!Number.isFinite(uv[0]) || !Number.isFinite(uv[1])) continue;
      const prev = poly[poly.length - 1];
      if (!prev || Math.hypot(uv[0] - prev[0], uv[1] - prev[1]) > 1e-5) {
        poly.push(uv);
      }
    }
    return poly;
  };

  for (const face of brep.faces) {
    const a = face.analytic;
    if (!a || a.kind !== 'plane') continue;
    const sign = face.sense === 'reversed' ? -1 : 1;
    const aLen = Math.hypot(a.normal[0], a.normal[1], a.normal[2]) || 1;
    const fn: [number, number, number] = [
      (sign * a.normal[0]) / aLen,
      (sign * a.normal[1]) / aLen,
      (sign * a.normal[2]) / aLen,
    ];
    if (dot3(fn, n) < 0.98) continue;
    const planeDist = Math.abs(
      (a.origin[0] - origin[0]) * n[0] +
      (a.origin[1] - origin[1]) * n[1] +
      (a.origin[2] - origin[2]) * n[2],
    );
    if (planeDist > 0.05) continue;

    let outer: [number, number][] | null = null;
    const inners: [number, number][][] = [];
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      const poly = projectLoopTo2D(sampleLoop3D(loop), origin, uAxis, vAxis);
      if (poly.length < 3) continue;
      if (loop.kind === 'outer') {
        outer = poly;
        for (const uv of poly) {
          if (uv[0] < minU) minU = uv[0];
          if (uv[0] > maxU) maxU = uv[0];
          if (uv[1] < minV) minV = uv[1];
          if (uv[1] > maxV) maxV = uv[1];
        }
      } else {
        inners.push(poly);
      }
    }
    if (outer) faces.push({ outer, inners });
  }

  if (faces.length > 0 && Number.isFinite(minU)) {
    return { hasPlanarFace: true, minU, maxU, minV, maxV, faces };
  }

  // Fallback for rotated/tilted planar faces (e.g., box with rot=[0,0,35], #6493):
  // find the planar face most aligned with `faceRaw` (dot > 0.5) whose outer loop reaches the body extremum along `n`.
  let bodyMaxProj = -Infinity;
  for (const v of brep.vertices) {
    const p = dot3(v.point, n);
    if (p > bodyMaxProj) bodyMaxProj = p;
  }
  let bestTilted: {
    readonly face: Brep['faces'][number];
    readonly fn: [number, number, number];
    readonly origin: [number, number, number];
    readonly align: number;
    readonly meanProj: number;
    readonly outer3D: [number, number, number][];
    readonly inners3D: [number, number, number][][];
  } | null = null;

  for (const face of brep.faces) {
    const a = face.analytic;
    if (!a || a.kind !== 'plane') continue;
    const sign = face.sense === 'reversed' ? -1 : 1;
    const aLen = Math.hypot(a.normal[0], a.normal[1], a.normal[2]) || 1;
    const fn: [number, number, number] = [
      (sign * a.normal[0]) / aLen,
      (sign * a.normal[1]) / aLen,
      (sign * a.normal[2]) / aLen,
    ];
    const align = dot3(fn, n);
    if (align <= 0.5) continue;

    let outer3D: [number, number, number][] | null = null;
    const inners3D: [number, number, number][][] = [];
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      const pts3D = sampleLoop3D(loop);
      if (pts3D.length < 3) continue;
      if (loop.kind === 'outer') outer3D = pts3D;
      else inners3D.push(pts3D);
    }
    if (!outer3D) continue;
    let faceMaxProj = -Infinity;
    let sumProj = 0;
    for (const p3 of outer3D) {
      const p = dot3(p3, n);
      if (p > faceMaxProj) faceMaxProj = p;
      sumProj += p;
    }
    if (Number.isFinite(bodyMaxProj) && faceMaxProj < bodyMaxProj - 0.05) continue;
    const meanProj = sumProj / outer3D.length;
    if (
      !bestTilted ||
      align > bestTilted.align + 1e-4 ||
      (Math.abs(align - bestTilted.align) <= 1e-4 && meanProj > bestTilted.meanProj)
    ) {
      bestTilted = {
        face,
        fn,
        origin: [a.origin[0], a.origin[1], a.origin[2]],
        align,
        meanProj,
        outer3D,
        inners3D,
      };
    }
  }

  if (bestTilted) {
    const fn = bestTilted.fn;
    const uDotN = dot3(uAxis, fn);
    let rawU: [number, number, number] = [
      uAxis[0] - uDotN * fn[0],
      uAxis[1] - uDotN * fn[1],
      uAxis[2] - uDotN * fn[2],
    ];
    let rawULen = Math.hypot(rawU[0], rawU[1], rawU[2]);
    if (rawULen < 1e-6) {
      const fallbackAxis: [number, number, number] = Math.abs(fn[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const fDotN = dot3(fallbackAxis, fn);
      rawU = [
        fallbackAxis[0] - fDotN * fn[0],
        fallbackAxis[1] - fDotN * fn[1],
        fallbackAxis[2] - fDotN * fn[2],
      ];
      rawULen = Math.hypot(rawU[0], rawU[1], rawU[2]) || 1;
    }
    const rotU: [number, number, number] = [rawU[0] / rawULen, rawU[1] / rawULen, rawU[2] / rawULen];
    const rotV = cross3(fn, rotU);

    const rawOuter = projectLoopTo2D(bestTilted.outer3D, bestTilted.origin, rotU, rotV);
    if (rawOuter.length >= 3) {
      let rMinU = Infinity;
      let rMaxU = -Infinity;
      let rMinV = Infinity;
      let rMaxV = -Infinity;
      for (const uv of rawOuter) {
        if (uv[0] < rMinU) rMinU = uv[0];
        if (uv[0] > rMaxU) rMaxU = uv[0];
        if (uv[1] < rMinV) rMinV = uv[1];
        if (uv[1] > rMaxV) rMaxV = uv[1];
      }
      const cU = 0.5 * (rMinU + rMaxU);
      const cV = 0.5 * (rMinV + rMaxV);
      const faceCenter: [number, number, number] = [
        bestTilted.origin[0] + cU * rotU[0] + cV * rotV[0],
        bestTilted.origin[1] + cU * rotU[1] + cV * rotV[1],
        bestTilted.origin[2] + cU * rotU[2] + cV * rotV[2],
      ];
      const centeredOuter: [number, number][] = rawOuter.map(([u, v]) => [u - cU, v - cV]);
      const centeredInners: [number, number][][] = bestTilted.inners3D
        .map((pts) => projectLoopTo2D(pts, faceCenter, rotU, rotV))
        .filter((poly) => poly.length >= 3);

      let minAlongFn = Infinity;
      let maxAlongFn = -Infinity;
      for (const v of brep.vertices) {
        const proj = dot3(v.point, fn);
        if (proj < minAlongFn) minAlongFn = proj;
        if (proj > maxAlongFn) maxAlongFn = proj;
      }
      const faceSpan = Number.isFinite(minAlongFn) && Number.isFinite(maxAlongFn)
        ? Math.max(1e-6, maxAlongFn - minAlongFn)
        : undefined;

      return {
        hasPlanarFace: true,
        minU: rMinU - cU,
        maxU: rMaxU - cU,
        minV: rMinV - cV,
        maxV: rMaxV - cV,
        faces: [{ outer: centeredOuter, inners: centeredInners }],
        plane: { origin: faceCenter, normal: fn, xAxis: rotU },
        ...(faceSpan !== undefined ? { faceSpan } : {}),
      };
    }
  }

  return { hasPlanarFace: false, minU: 0, maxU: 0, minV: 0, maxV: 0, faces: [] };
}
