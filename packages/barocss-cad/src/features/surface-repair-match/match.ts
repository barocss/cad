// Class-A Surface Repair & Continuity Matching (#3452) — G1/G2/G3 Continuity Matching.
import { checkBrep } from '../../brep/brep-core.js';
import { evaluateSurface } from '../../core/math.js';
import { add, addScaled, cross, dist, dot, len, midpoint3, neg, sub, subScaled } from '../../core/vec3.js';
import {
  analyzeSurfaceCurvature,
  checkEdgeContinuity,
  type EdgeContinuityCheckResult,
} from '../../analysis/surface-diagnostics.js';
import type { Point, Surface } from '../../types.js';
import type { MatchSurfaceContinuityOptions, MatchSurfaceContinuityResult } from './types.js';
import {
  SRM_CUBIC_KNOTS_7,
  SRM_CUBIC_KNOTS_U_12,
  SRM_STATIONS_U_12,
  SRM_U_COUNT,
  SRM_UNIT_WEIGHTS_12X7,
  srmCubicBasis,
  srmEdgeToUV,
  srmEvalSurfaceDerivs,
  srmEvaluateBoundaryFrame,
  srmFitPointsToCubic,
  srmInputError,
  srmResampleSurfaceToCanonical12x7,
  srmUnitSafe,
} from './math-frames.js';
import { srmFindSharedSeamEdge, srmSewOpenSheet } from './brep-sewing.js';

/**
 * Adjusts untrimmed NURBS control-point rows of `sourceSurface` along `sourceEdge` to achieve
 * G1 (tangent), G2 (curvature), or G3 (curvature-rate) continuity with `targetSurface` along
 * `targetEdge`, returning the matched surface, sewn B-Rep, and full diagnostic reports.
 */
export function matchSurfaceContinuity(
  options: MatchSurfaceContinuityOptions,
): MatchSurfaceContinuityResult {
  if (!options || !options.sourceSurface || options.sourceSurface.kind !== 'surface') {
    throw srmInputError('sourceSurface must be a valid NURBS surface');
  }
  if (!options.targetSurface || options.targetSurface.kind !== 'surface') {
    throw srmInputError('targetSurface must be a valid NURBS surface');
  }

  const id = options.id ?? `match_${options.continuity.toLowerCase()}`;
  const tolerance = options.tolerance ?? 1e-3;
  const preserveOpposite = options.preserveOppositeEnd !== false;
  const autoOrient = options.autoOrient !== false;

  const [su0, sv0] = srmEdgeToUV(options.sourceSurface, options.sourceEdge, 0, 0);
  const [su1, sv1] = srmEdgeToUV(options.sourceSurface, options.sourceEdge, 1, 0);
  const sP0 = evaluateSurface(options.sourceSurface, su0, sv0);
  const sP1 = evaluateSurface(options.sourceSurface, su1, sv1);

  const [tu0, tv0] = srmEdgeToUV(options.targetSurface, options.targetEdge, 0, 0);
  const [tu1, tv1] = srmEdgeToUV(options.targetSurface, options.targetEdge, 1, 0);
  const tP0 = evaluateSurface(options.targetSurface, tu0, tv0);
  const tP1 = evaluateSurface(options.targetSurface, tu1, tv1);

  const directDist = dist(sP0, tP0) + dist(sP1, tP1);
  const revDist = dist(sP0, tP1) + dist(sP1, tP0);
  const reverseTarget = autoOrient && revDist < directDist;

  const Q = srmResampleSurfaceToCanonical12x7(options.sourceSurface, options.sourceEdge);
  const stationsU = SRM_STATIONS_U_12;
  const targetFrames = stationsU.map((s) =>
    srmEvaluateBoundaryFrame(options.targetSurface, options.targetEdge, s, reverseTarget),
  );

  const targetBoundaryCtrl = srmFitPointsToCubic(
    targetFrames.map((f) => f.point),
    stationsU,
    SRM_CUBIC_KNOTS_U_12,
  );
  for (let i = 0; i < SRM_U_COUNT; i++) {
    Q[i][0] = [targetBoundaryCtrl[i][0], targetBoundaryCtrl[i][1], targetBoundaryCtrl[i][2]];
  }

  const row1Samples: Point[] = new Array<Point>(SRM_U_COUNT);
  const row2Samples: Point[] = new Array<Point>(SRM_U_COUNT);
  const row3Samples: Point[] = new Array<Point>(SRM_U_COUNT);
  const wantG2 = options.continuity === 'G2' || options.continuity === 'G3';
  const wantG3 = options.continuity === 'G3';

  for (let k = 0; k < SRM_U_COUNT; k++) {
    const s = stationsU[k];
    const tf = targetFrames[k];
    const p0 = tf.point;
    let oppX = 0;
    let oppY = 0;
    let oppZ = 0;
    for (let i = 0; i < SRM_U_COUNT; i++) {
      const b = srmCubicBasis(SRM_CUBIC_KNOTS_U_12, SRM_U_COUNT, i, s);
      oppX += b * Q[i][6][0];
      oppY += b * Q[i][6][1];
      oppZ += b * Q[i][6][2];
    }
    const chordVec = sub([oppX, oppY, oppZ], p0);
    const L = Math.max(len(chordVec), 1e-6);

    const dir = dot(tf.outwardTangent, chordVec) >= 0 ? tf.outwardTangent : neg(tf.outwardTangent);
    const signDir = dot(dir, tf.outwardTangent) >= 0 ? 1 : -1;
    const N = tf.normal;

    row1Samples[k] = addScaled(p0, dir, L / 12);

    if (wantG2) {
      const kappa = tf.transverseCurvature;
      const base2 = addScaled(p0, dir, L / 4);
      const tangDelta = sub(base2, p0);
      const tangProj = subScaled(tangDelta, N, dot(tangDelta, N));
      const normalLift2 = (kappa * L * L) / 48;
      row2Samples[k] = addScaled(add(p0, tangProj), N, normalLift2);

      if (wantG3) {
        const dKappa = signDir * tf.transverseCurvatureRate;
        const base3 = addScaled(p0, dir, L * 0.5);
        const tangDelta3 = sub(base3, p0);
        const tangProj3 = subScaled(tangDelta3, N, dot(tangDelta3, N));
        const normalLift3 = 5.5 * normalLift2 + (dKappa * L * L * L) / 64;
        row3Samples[k] = addScaled(add(p0, tangProj3), N, normalLift3);
      }
    }
  }

  const row1Ctrl = srmFitPointsToCubic(row1Samples, stationsU, SRM_CUBIC_KNOTS_U_12);
  for (let i = 0; i < SRM_U_COUNT; i++) Q[i][1] = row1Ctrl[i];
  if (wantG2) {
    const row2Ctrl = srmFitPointsToCubic(row2Samples, stationsU, SRM_CUBIC_KNOTS_U_12);
    for (let i = 0; i < SRM_U_COUNT; i++) Q[i][2] = row2Ctrl[i];
    if (wantG3) {
      const row3Ctrl = srmFitPointsToCubic(row3Samples, stationsU, SRM_CUBIC_KNOTS_U_12);
      for (let i = 0; i < SRM_U_COUNT; i++) Q[i][3] = row3Ctrl[i];
    } else if (!preserveOpposite) {
      for (let i = 0; i < SRM_U_COUNT; i++) {
        Q[i][3] = midpoint3(Q[i][2], Q[i][4]);
      }
    }
  }

  const probeSurf: Surface = {
    kind: 'surface',
    id: `${id}_matched`,
    degreeU: 3,
    degreeV: 3,
    knotsU: [...SRM_CUBIC_KNOTS_U_12],
    knotsV: [...SRM_CUBIC_KNOTS_7],
    controlPoints: Q,
    weights: SRM_UNIT_WEIGHTS_12X7.map((r) => [...r]),
  };
  const midTargetFrame = srmEvaluateBoundaryFrame(options.targetSurface, options.targetEdge, 0.5, reverseTarget);
  const dProbe = srmEvalSurfaceDerivs(probeSurf, 0.5, 0.05);
  const nProbe = srmUnitSafe(cross(dProbe.du, dProbe.dv), midTargetFrame.normal);
  const flippedU = dot(nProbe, midTargetFrame.normal) < 0;
  const finalQ = flippedU ? [...Q].reverse() : Q;

  const matchedSurface: Surface = {
    kind: 'surface',
    id: `${id}_matched`,
    degreeU: 3,
    degreeV: 3,
    knotsU: [...SRM_CUBIC_KNOTS_U_12],
    knotsV: [...SRM_CUBIC_KNOTS_7],
    controlPoints: finalQ,
    weights: SRM_UNIT_WEIGHTS_12X7.map((r) => [...r]),
  };

  const sewResult = options.sewResult !== false;
  const brep = srmSewOpenSheet(id, sewResult ? [options.targetSurface, matchedSurface] : [matchedSurface], tolerance);

  const strictCheck = checkBrep(brep, { strict: true });
  let seamContinuity: EdgeContinuityCheckResult | null = null;
  if (sewResult && brep.faces.length >= 2) {
    const seamEdgeId = srmFindSharedSeamEdge(brep, brep.faces[0].id, brep.faces[1].id);
    if (seamEdgeId) {
      seamContinuity = checkEdgeContinuity(brep, seamEdgeId, {
        samples: 9,
        g0ToleranceMM: Math.max(tolerance, 1e-3),
        g1ToleranceDeg: 0.5,
        g2TolerancePerMM: 1e-2,
      });
    }
  }

  const matchedFaceId = sewResult && brep.faces.length >= 2 ? brep.faces[1].id : brep.faces[0].id;
  const matchedCurvature = analyzeSurfaceCurvature(brep, matchedFaceId, { samplesU: 8, samplesV: 8 });

  let maxCurvatureRateJumpPerMM2 = 0;
  const rateStations = [0.15, 0.35, 0.5, 0.65, 0.85];
  for (let i = 0; i < rateStations.length; i++) {
    const s = rateStations[i];
    const tf = srmEvaluateBoundaryFrame(options.targetSurface, options.targetEdge, s, reverseTarget);
    const sMatched = flippedU ? 1 - s : s;
    const mf = srmEvaluateBoundaryFrame(matchedSurface, 'vMin', sMatched, false);
    const signDir = dot(mf.outwardTangent, tf.outwardTangent) >= 0 ? -1 : 1;
    const normalSign = dot(mf.normal, tf.normal) >= 0 ? 1 : -1;
    const matchedRateInSameDir = -signDir * normalSign * mf.transverseCurvatureRate;
    const jump = Math.abs(tf.transverseCurvatureRate - matchedRateInSameDir);
    if (Number.isFinite(jump) && jump > maxCurvatureRateJumpPerMM2) {
      maxCurvatureRateJumpPerMM2 = jump;
    }
  }

  return {
    continuity: options.continuity,
    matchedSurface,
    brep,
    strictCheck,
    seamContinuity,
    matchedCurvature,
    maxCurvatureRateJumpPerMM2,
  };
}
