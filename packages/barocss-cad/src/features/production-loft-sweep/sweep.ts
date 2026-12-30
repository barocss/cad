/**
 * Production Loft & Sweep Controls (#3492) — Pillar 2 Public API: `productionSweepSolid`.
 */
import { BrepError, checkBrep } from '../../brep/brep-core.js';
import { assertNoSelfIntersectingRailPoints } from '../../brep/rail-validation-internal.js';
import { brepMassProperties } from '../../brep/solid-mass.js';
import { curveDomain, evaluateCurve, validateCurve } from '../../core/math.js';
import { add, addScaled, clamp, dist, dot, dotSub, len, scale, sub, unit, unitCross } from '../../core/vec3.js';
import { brepFromTriangles } from '../../mesh/mesh-brep.js';
import { triangulatePolygonWithHoles } from '../../brep/brep-tessellate.js';
import type { Point, XY } from '../../types.js';
import type { ProductionSweepOptions, ProductionSweepResult } from './types.js';
import { prodLoftSafeId, prodLoftSafeUnit, prodLoftSignedArea2D } from './profile-sampling.js';
import { computeRmfFramesAlongCurve } from './continuity-rmf.js';

export function productionSweepSolid(options: ProductionSweepOptions): ProductionSweepResult {
  if (!Array.isArray(options.outer) || options.outer.length < 3) {
    throw new BrepError('INPUT', '[INVALID_INPUT] productionSweepSolid requires an outer profile with at least 3 points.');
  }
  validateCurve(options.path);
  const opId = prodLoftSafeId(options.id ?? 'production_sweep');
  const twistRad = ((options.twistDeg ?? 0) * Math.PI) / 180;
  const endScale = options.endScale ?? 1.0;
  const rejectSI = options.rejectSelfIntersection ?? true;
  if (!Number.isFinite(twistRad)) {
    throw new BrepError('INPUT', '[INVALID_INPUT] twistDeg must be finite.');
  }
  if (!Number.isFinite(endScale) || endScale <= 0.01) {
    throw new BrepError('INPUT', `[INVALID_INPUT] endScale must be > 0.01 (got ${endScale}).`);
  }

  const outer0 = prodLoftSignedArea2D(options.outer) > 0 ? [...options.outer] : [...options.outer].reverse();
  let cx = 0;
  let cy = 0;
  for (const p of outer0) {
    cx += p[0];
    cy += p[1];
  }
  cx /= outer0.length;
  cy /= outer0.length;
  const loops: XY[][] = [
    outer0.map(p => [p[0] - cx, p[1] - cy] as XY),
    ...(options.holes ?? []).map(h => {
      const cw = prodLoftSignedArea2D(h) < 0 ? [...h] : [...h].reverse();
      return cw.map(p => [p[0] - cx, p[1] - cy] as XY);
    }),
  ];

  const [t0, t1] = curveDomain(options.path);
  const probe: Point[] = [];
  for (let k = 0; k <= 64; k++) {
    probe.push(evaluateCurve(options.path, t0 + ((t1 - t0) * k) / 64));
  }
  let pathLengthMM = 0;
  for (let k = 1; k < probe.length; k++) pathLengthMM += dist(probe[k], probe[k - 1]);
  if (!(pathLengthMM > 1e-6)) {
    throw new BrepError('INPUT', '[INVALID_INPUT] Sweep path has degenerate zero length.');
  }
  const isClosed = dist(probe[0], probe[probe.length - 1]) <= 1e-6 * Math.max(1, pathLengthMM);
  assertNoSelfIntersectingRailPoints(probe, 'production sweep path', isClosed);

  const guides = options.guides ?? [];
  for (let g = 0; g < guides.length; g++) {
    validateCurve(guides[g]);
  }

  const N = clamp(Math.round(options.samples ?? 48), 12, 256);
  const xInit = prodLoftSafeUnit(options.xAxis, 'xAxis');
  const frames = computeRmfFramesAlongCurve(options.path, N, xInit);

  let guideBaseRadius = 0;
  if (guides.length > 0) {
    const [gt0] = curveDomain(guides[0]);
    guideBaseRadius = dist(evaluateCurve(guides[0], gt0), frames[0].point);
  }

  let maxTwistStepDeg = 0;
  let minFoldOverMargin = Infinity;
  let hasSelfIntersection = false;

  const adjustedX: Point[] = [];
  const adjustedY: Point[] = [];
  const scaleFactors: number[] = [];

  for (let k = 0; k <= N; k++) {
    const frac = k / N;
    let xk = frames[k].xAxis;
    let yk = frames[k].yAxis;
    if (Math.abs(twistRad) > 1e-12) {
      const ang = twistRad * frac;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      xk = unit(addScaled(scale(frames[k].xAxis, ca), frames[k].yAxis, sa));
      yk = unitCross(frames[k].tangent, xk);
    }
    if (k > 0) {
      const stepDeg = (Math.acos(clamp(dot(adjustedX[k - 1], xk), -1, 1)) * 180) / Math.PI;
      if (stepDeg > maxTwistStepDeg) maxTwistStepDeg = stepDeg;
    }
    adjustedX.push(xk);
    adjustedY.push(yk);

    let sc = 1 + (endScale - 1) * frac;
    if (guides.length > 0 && guideBaseRadius > 1e-6) {
      const [gt0, gt1] = curveDomain(guides[0]);
      const gp = evaluateCurve(guides[0], gt0 + (gt1 - gt0) * frac);
      const rNow = dist(gp, frames[k].point);
      if (rNow > 1e-6) sc = (rNow / guideBaseRadius) * (1 + (endScale - 1) * frac);
    }
    scaleFactors.push(sc);
  }

  for (let k = 0; k < N; k++) {
    const dp = sub(frames[k + 1].point, frames[k].point);
    const ds = len(dp);
    if (!(ds > 1e-12)) continue;
    const tMid = unit(add(frames[k].tangent, frames[k + 1].tangent));
    for (const [u, v] of loops[0]) {
      const p0 = add(frames[k].point, addScaled(scale(adjustedX[k], u * scaleFactors[k]), adjustedY[k], v * scaleFactors[k]));
      const p1 = add(frames[k + 1].point, addScaled(scale(adjustedX[k + 1], u * scaleFactors[k + 1]), adjustedY[k + 1], v * scaleFactors[k + 1]));
      const margin = dotSub(p1, p0, tMid) / ds;
      if (margin < minFoldOverMargin) minFoldOverMargin = margin;
      if (margin <= 1e-6) {
        hasSelfIntersection = true;
      }
    }
  }
  if (rejectSI && hasSelfIntersection) {
    throw new BrepError(
      'GEOMETRY',
      `Production sweep folds over itself on a tight bend (minFoldOverMargin=${minFoldOverMargin.toFixed(4)}).`,
    );
  }

  const pos: number[] = [];
  const idx: number[] = [];
  const ringCount = isClosed ? N : N + 1;
  const rings: number[][][] = [];
  for (let k = 0; k < ringCount; k++) {
    const p = frames[k].point;
    const xk = adjustedX[k];
    const yk = adjustedY[k];
    const sc = scaleFactors[k];
    const loopIds: number[][] = [];
    for (const l of loops) {
      const ids: number[] = [];
      for (const [u, v] of l) {
        const q = add(p, addScaled(scale(xk, u * sc), yk, v * sc));
        pos.push(q[0], q[1], q[2]);
        ids.push(pos.length / 3 - 1);
      }
      loopIds.push(ids);
    }
    rings.push(loopIds);
  }

  for (let k = 0; k < N; k++) {
    const nextK = isClosed ? (k + 1) % N : k + 1;
    for (let li = 0; li < loops.length; li++) {
      const a = rings[k][li];
      const b = rings[nextK][li];
      const lenL = loops[li].length;
      for (let j = 0; j < lenL; j++) {
        const j1 = (j + 1) % lenL;
        idx.push(a[j], a[j1], b[j1], a[j], b[j1], b[j]);
      }
    }
  }

  if (!isClosed) {
    const tris = triangulatePolygonWithHoles(loops[0], loops.slice(1));
    const flat = loops.flat();
    const sRing = rings[0].flat();
    const eRing = rings[ringCount - 1].flat();
    for (const [ta, tb, tc] of tris) {
      const crossZ = (flat[tb][0] - flat[ta][0]) * (flat[tc][1] - flat[ta][1])
        - (flat[tc][0] - flat[ta][0]) * (flat[tb][1] - flat[ta][1]);
      const [a, b, c] = crossZ > 0 ? [ta, tb, tc] : [ta, tc, tb];
      idx.push(eRing[a], eRing[b], eRing[c], sRing[a], sRing[c], sRing[b]);
    }
  }

  const built = brepFromTriangles(pos, idx, { id: opId, maximumTriangles: 400_000 });
  const check = checkBrep(built, { strict: true });
  if (!check.valid) {
    throw new BrepError('GEOMETRY', `Production sweep produced invalid B-rep: ${check.issues[0] ?? 'unknown issue'}`);
  }
  const volumeMM3 = brepMassProperties(built, 1).volume;

  return {
    brep: built,
    operation: 'production-sweep',
    pathLengthMM,
    stationCount: ringCount,
    guideRailCount: guides.length,
    maxTwistStepDeg,
    minFoldOverMargin: Number.isFinite(minFoldOverMargin) ? minFoldOverMargin : 1,
    hasSelfIntersection,
    volumeMM3,
    check,
  };
}
