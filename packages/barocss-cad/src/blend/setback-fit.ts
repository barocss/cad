import { bsplineBasisDers, clampedUniformKnots, solveSpdSystem } from '../brep/freeform-surface-utils.js';
import { curveDomain, evaluateCurve, validateSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';
import { SETBACK_MAX_POLE_GRID, unitSurfaceNormal } from '../brep/setback-audit.js';

export interface BoundarySegmentInfo {
  readonly curve: Curve;
  readonly adjFaceNormal: (pt: Point) => Point;
  readonly adjCylinder?: { readonly c0: Point; readonly axis: Point; readonly radius: number; readonly sgn: 1 | -1 };
}

/** Map perimeter progress `s in [0, 1)` onto `[0, 1]^2` boundary `(u, v)` + inward unit UV vector. */
function perimeterToSquareUV(s: number): { readonly u: number; readonly v: number; readonly inU: number; readonly inV: number } {
  const t = ((s % 1) + 1) % 1;
  const p = t * 4;
  if (p < 1) return { u: p, v: 0, inU: 0, inV: 1 };
  if (p < 2) return { u: 1, v: p - 1, inU: -1, inV: 0 };
  if (p < 3) return { u: 3 - p, v: 1, inU: 0, inV: -1 };
  return { u: 0, v: 4 - p, inU: 1, inV: 0 };
}

/** Fit `16x16` cubic G1 B-spline corner patch over `2N` CCW boundary segments using Monge tangent anchor & G1 pass. */
export function fitSetbackG1Patch(
  id: string,
  segments: readonly BoundarySegmentInfo[],
  avgNormal: Point,
  g2Curvature = false,
): Surface {
  const nU = SETBACK_MAX_POLE_GRID;
  const nV = SETBACK_MAX_POLE_GRID;
  const deg = 3;
  const knotsU = clampedUniformKnots(nU, deg);
  const knotsV = clampedUniformKnots(nV, deg);
  const nPoles = nU * nV;

  // Sample each segment densely to compute cumulative arc lengths and exact corner parameters.
  const samplesPerSeg = 25;
  interface BoundarySample {
    sParam: number;
    u: number;
    v: number;
    inU: number;
    inV: number;
    pt: Point;
    adjN: Point;
    isCorner: boolean;
  }
  const rawSegs = segments.map(seg => {
    const [t0, t1] = curveDomain(seg.curve);
    const pts: Point[] = [];
    for (let i = 0; i <= samplesPerSeg; i++) {
      pts.push(evaluateCurve(seg.curve, t0 + (t1 - t0) * (i / samplesPerSeg)));
    }
    const arc: number[] = [0];
    for (let i = 1; i <= samplesPerSeg; i++) arc.push(arc[i - 1] + len(sub(pts[i], pts[i - 1])));
    return { seg, pts, arc, total: arc[samplesPerSeg] };
  });
  const totalLen = rawSegs.reduce((acc, s) => acc + s.total, 0);
  // Square corners on segment junctions (nearest to each quarter of the perimeter): a corner mid-segment would leave
  // the patch a degenerate tangent there. Between the chosen junctions the perimeter maps linearly.
  const junctions: number[] = [];
  { let c = 0; for (const rs of rawSegs) { junctions.push(c / totalLen); c += rs.total; } }
  const knots4: number[] = [0];
  for (const q of [0.25, 0.5, 0.75]) {
    const prev = knots4[knots4.length - 1];
    const pick = junctions.filter(j => j > prev + 1e-9 && j < 1 - 1e-9).reduce((m, j) => (Math.abs(j - q) < Math.abs(m - q) ? j : m), Infinity);
    knots4.push(Number.isFinite(pick) ? pick : q);
  }
  knots4.push(1);
  const remap = (t: number): number => {
    for (let k = 0; k < 4; k++) if (t <= knots4[k + 1] + 1e-12) return (k + (t - knots4[k]) / Math.max(1e-12, knots4[k + 1] - knots4[k])) / 4;
    return 1;
  };
  const bSamples: BoundarySample[] = [];
  let cum = 0;
  for (const rs of rawSegs) {
    for (let i = 0; i < samplesPerSeg; i++) {
      const sParam = remap((cum + rs.arc[i]) / totalLen);
      const { u, v, inU, inV } = perimeterToSquareUV(sParam);
      const pt = rs.pts[i];
      bSamples.push({ sParam, u, v, inU, inV, pt, adjN: rs.seg.adjFaceNormal(pt), isCorner: i === 0 });
    }
    cum += rs.total;
  }

  // Ensure parameter orientation (u, v) has (Su x Sv) · avgNormal > 0 via centroid check.
  const centroid = bSamples.reduce((a, b) => add(a, b.pt), [0, 0, 0] as Point);
  const center = scale(centroid, 1 / bSamples.length);
  const s0Pt = bSamples[0].pt, sQuart = bSamples[Math.floor(bSamples.length / 4)].pt;
  const loopCross = cross(sub(s0Pt, center), sub(sQuart, center));
  const flipV = dot(loopCross, avgNormal) < 0;
  if (flipV) {
    for (const s of bSamples) {
      s.v = 1 - s.v;
      s.inV = -s.inV;
    }
  }

  // Assemble reusable normal-equation matrix A = sum w_k * R_k^T R_k, plus Monge tangent & biharmonic regularizers.
  const buildSystem = (tangentConstraints: readonly { readonly u: number; readonly v: number; readonly inU: number; readonly inV: number; readonly targetDeriv: Point; readonly w: number }[]) => {
    const A = new Float64Array(nPoles * nPoles);
    const rhsX = new Float64Array(nPoles);
    const rhsY = new Float64Array(nPoles);
    const rhsZ = new Float64Array(nPoles);

    const addRow = (entries: readonly { readonly idx: number; readonly val: number }[], weight: number, tx: number, ty: number, tz: number) => {
      for (let a = 0; a < entries.length; a++) {
        const ea = entries[a];
        const wv = weight * ea.val;
        rhsX[ea.idx] += wv * tx;
        rhsY[ea.idx] += wv * ty;
        rhsZ[ea.idx] += wv * tz;
        const rowOffset = ea.idx * nPoles;
        for (let b = 0; b < entries.length; b++) {
          const eb = entries[b];
          A[rowOffset + eb.idx] += wv * eb.val;
        }
      }
    };

    const evalRow = (u: number, v: number, duOrd: number, dvOrd: number) => {
      const bu = bsplineBasisDers(knotsU, deg, nU, u, duOrd);
      const bv = bsplineBasisDers(knotsV, deg, nV, v, dvOrd);
      const out: { idx: number; val: number }[] = [];
      for (let i = 0; i <= deg; i++) {
        const ui = bu.span - deg + i;
        for (let j = 0; j <= deg; j++) {
          const vj = bv.span - deg + j;
          const val = bu.ders[duOrd][i] * bv.ders[dvOrd][j];
          if (val !== 0) out.push({ idx: ui * nV + vj, val });
        }
      }
      return out;
    };

    // 1. High-weight boundary positions + exact corners (centroid-shifted for far-from-origin invariance).
    for (const s of bSamples) {
      const w = s.isCorner ? 900 : 450;
      addRow(evalRow(s.u, s.v, 0, 0), w, s.pt[0] - center[0], s.pt[1] - center[1], s.pt[2] - center[2]);
    }

    // 2. Interior biharmonic / isometric smoothing + Monge tangent stabilization.
    const K = 12;
    const h = 1 / K;
    // Thin-plate (biharmonic) energy plus a light membrane term: the interior follows the boundary alone (a Coons-like
    // fill) instead of an affine anchor, which folds the rim when the 2N-gon boundary meets the square's sides unevenly.
    const wBih = 0.02;
    const wMem = 0.002;
    for (let i = 1; i < K; i++) {
      const u = i * h;
      for (let j = 1; j < K; j++) {
        const v = j * h;
        const rUU = evalRow(u, v, 2, 0);
        const rVV = evalRow(u, v, 0, 2);
        const rUV = evalRow(u, v, 1, 1);
        addRow(rUU, wBih, 0, 0, 0);
        addRow(rVV, wBih, 0, 0, 0);
        addRow(rUV, 2 * wBih, 0, 0, 0);

        addRow(evalRow(u, v, 1, 0), wMem, 0, 0, 0);
        addRow(evalRow(u, v, 0, 1), wMem, 0, 0, 0);
      }
    }

    // 3. Optional cross-boundary G1 tangent constraints (inward derivative projected onto adjN^perp).
    for (const tc of tangentConstraints) {
      const rU = evalRow(tc.u, tc.v, 1, 0);
      const rV = evalRow(tc.u, tc.v, 0, 1);
      const combined = new Map<number, number>();
      for (const e of rU) combined.set(e.idx, (combined.get(e.idx) ?? 0) + tc.inU * e.val);
      for (const e of rV) combined.set(e.idx, (combined.get(e.idx) ?? 0) + tc.inV * e.val);
      const entries = [...combined.entries()].filter(([, val]) => val !== 0).map(([idx, val]) => ({ idx, val }));
      addRow(entries, tc.w, tc.targetDeriv[0], tc.targetDeriv[1], tc.targetDeriv[2]);
    }

    // 4. Optional cross-boundary G2 second-derivative fairness (zero normal curvature into planar trims & cylinder rulings).
    if (g2Curvature) {
      const wG2 = 2.0;
      for (const s of bSamples) {
        if (s.isCorner) continue;
        const rUU = evalRow(s.u, s.v, 2, 0);
        const rVV = evalRow(s.u, s.v, 0, 2);
        const rUV = evalRow(s.u, s.v, 1, 1);
        const combined = new Map<number, number>();
        const uu = s.inU * s.inU, uv = 2 * s.inU * s.inV, vv = s.inV * s.inV;
        if (uu !== 0) for (const e of rUU) combined.set(e.idx, (combined.get(e.idx) ?? 0) + uu * e.val);
        if (uv !== 0) for (const e of rUV) combined.set(e.idx, (combined.get(e.idx) ?? 0) + uv * e.val);
        if (vv !== 0) for (const e of rVV) combined.set(e.idx, (combined.get(e.idx) ?? 0) + vv * e.val);
        const entries = [...combined.entries()].filter(([, val]) => val !== 0).map(([idx, val]) => ({ idx, val }));
        addRow(entries, wG2, 0, 0, 0);
      }
    }

    // Solve SPD in centroid-local coordinates so refinement passes and normal checks are origin-invariant.
    const px = solveSpdSystem(A, rhsX, nPoles);
    const py = solveSpdSystem(A, rhsY, nPoles);
    const pz = solveSpdSystem(A, rhsZ, nPoles);
    const controlPoints: Point[][] = Array.from({ length: nU }, (_, ui) =>
      Array.from({ length: nV }, (_, vj) => {
        const k = ui * nV + vj;
        return [px[k], py[k], pz[k]] as Point;
      }),
    );
    const weights: number[][] = Array.from({ length: nU }, () => new Array<number>(nV).fill(1));
    const surf: Surface = {
      kind: 'surface',
      id,
      degreeU: deg,
      degreeV: deg,
      knotsU,
      knotsV,
      controlPoints,
      weights,
    };
    return surf;
  };

  let surf = buildSystem([]);

  // Check if any boundary sample needs cross-boundary G1 tangent refinement.
  const measureWorstDev = (candidate: Surface): { readonly worstDeg: number; readonly g1Targets: { u: number; v: number; inU: number; inV: number; targetDeriv: Point; w: number }[] } => {
    let worstDeg = 0;
    const g1Targets: { u: number; v: number; inU: number; inV: number; targetDeriv: Point; w: number }[] = [];
    for (const s of bSamples) {
      const nPatch = unitSurfaceNormal(candidate, 'forward', s.u, s.v);
      if (nPatch) {
        const ang = Math.acos(Math.max(-1, Math.min(1, dot(nPatch, s.adjN)))) * (180 / Math.PI);
        if (ang > worstDeg) worstDeg = ang;
      }
      const { span: su, ders: du } = bsplineBasisDers(knotsU, deg, nU, s.u, 1);
      const { span: sv, ders: dv } = bsplineBasisDers(knotsV, deg, nV, s.v, 1);
      let dxU = 0, dyU = 0, dzU = 0;
      let dxV = 0, dyV = 0, dzV = 0;
      for (let i = 0; i <= deg; i++) {
        const ui = su - deg + i;
        for (let j = 0; j <= deg; j++) {
          const vj = sv - deg + j;
          const cp = candidate.controlPoints[ui][vj];
          const wU = du[1][i] * dv[0][j];
          const wV = du[0][i] * dv[1][j];
          dxU += wU * cp[0]; dyU += wU * cp[1]; dzU += wU * cp[2];
          dxV += wV * cp[0]; dyV += wV * cp[1]; dzV += wV * cp[2];
        }
      }
      const derivIn: Point = [s.inU * dxU + s.inV * dxV, s.inU * dyU + s.inV * dyV, s.inU * dzU + s.inV * dzV];
      const dLen = len(derivIn);
      if (dLen > 1e-6) {
        const proj = sub(derivIn, scale(s.adjN, dot(derivIn, s.adjN)));
        // Keep the cross-boundary derivative's length but lay it in the adjacent face's tangent plane, pointing inward.
        const pl = len(proj);
        const toward = sub(center, s.pt);
        const dir = pl > 1e-9 ? scale(proj, dLen / pl) : sub(toward, scale(s.adjN, dot(toward, s.adjN)));
        const target = dot(dir, sub(toward, scale(s.adjN, dot(toward, s.adjN)))) < 0 ? scale(dir, -1) : dir;
        g1Targets.push({ u: s.u, v: s.v, inU: s.inU, inV: s.inV, targetDeriv: target, w: s.isCorner ? 40 : 150 });
      }
    }
    return { worstDeg, g1Targets };
  };

  for (let pass = 0; pass < 6; pass++) {
    const check = measureWorstDev(surf);
    if (check.worstDeg <= 0.25) break;
    const refined = buildSystem(check.g1Targets);
    const refinedCheck = measureWorstDev(refined);
    if (refinedCheck.worstDeg < check.worstDeg) {
      surf = refined;
    } else {
      break;
    }
  }

  // Orient outward in centroid-local coordinates: if the patch normal opposes the corner's outward normal, reverse the u rows.
  let facing = 0;
  for (const [u, v] of [[0.5, 0.5], [0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7]] as const) {
    const n = unitSurfaceNormal(surf, 'forward', u, v);
    if (n) facing += dot(n, avgNormal);
  }
  if (facing < 0) surf = { ...surf, controlPoints: [...surf.controlPoints].reverse(), weights: [...surf.weights].reverse() };
  // Restore world origin after all local solves, G1 refinement passes, and orientation checks.
  surf = {
    ...surf,
    controlPoints: surf.controlPoints.map(row => row.map(p => add(p, center))),
  };
  validateSurface(surf);
  return surf;
}
