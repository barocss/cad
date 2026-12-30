// Class-A Surface Repair & Continuity Matching (#3452) — G2 / Law-Angle Surface Extension.
import { checkBrep } from '../../brep/brep-core.js';
import { addScaled, cross, dot, scale } from '../../core/vec3.js';
import {
  analyzeSurfaceCurvature,
  checkEdgeContinuity,
  type EdgeContinuityCheckResult,
} from '../../analysis/surface-diagnostics.js';
import type { Point, Surface } from '../../types.js';
import type {
  ExtendSurfaceG2OrLawAngleOptions,
  ExtendSurfaceG2OrLawAngleResult,
  SrmBoundaryFrame,
} from './types.js';
import {
  SRM_CUBIC_KNOTS_6,
  SRM_CUBIC_KNOTS_U_12,
  SRM_GREVILLE_6,
  SRM_STATIONS_U_12,
  SRM_U_COUNT,
  SRM_UNIT_WEIGHTS_12X6,
  srmEvalSurfaceDerivs,
  srmEvaluateAngleLawDeg,
  srmEvaluateBoundaryFrame,
  srmFitPointsToCubic,
  srmInputError,
  srmUnitSafe,
} from './math-frames.js';
import { srmFindSharedSeamEdge, srmSewOpenSheet } from './brep-sewing.js';

/**
 * Extends a NURBS surface along a chosen boundary edge using either:
 * - `mode: 'g2'`: curvature-continuous (G2) extension preserving boundary position, tangent, and
 *   transverse normal curvature (and continuing along the osculating circular arc when curved).
 * - `mode: 'law-angle'`: ruled/ribbon extension departing from the source surface tangent plane
 *   at a smoothly varying law angle theta(s) along the boundary edge.
 */
export function extendSurfaceG2OrLawAngle(
  options: ExtendSurfaceG2OrLawAngleOptions,
): ExtendSurfaceG2OrLawAngleResult {
  if (!options || !options.surface || options.surface.kind !== 'surface') {
    throw srmInputError('a valid NURBS surface is required');
  }
  if (!Number.isFinite(options.distance) || options.distance <= 1e-6) {
    throw srmInputError(`distance must be a positive finite number, got ${options.distance}`);
  }

  const id = options.id ?? `extend_${options.mode}`;
  const tolerance = options.tolerance ?? 1e-3;
  const L = options.distance;
  const stationsU = SRM_STATIONS_U_12;

  const frames: SrmBoundaryFrame[] = stationsU.map((s) =>
    srmEvaluateBoundaryFrame(options.surface, options.edge, s, false),
  );
  const boundaryCtrl = srmFitPointsToCubic(
    frames.map((f) => f.point),
    stationsU,
    SRM_CUBIC_KNOTS_U_12,
  );

  const Q: Point[][] = Array.from({ length: SRM_U_COUNT }, () => new Array<Point>(6));
  if (options.mode === 'law-angle') {
    const dirSamples: Point[] = stationsU.map((s, i) => {
      const f = frames[i];
      const angleDeg = srmEvaluateAngleLawDeg(options.angleLaw, s);
      const rad = (angleDeg * Math.PI) / 180;
      return addScaled(scale(f.outwardTangent, Math.cos(rad)), f.normal, Math.sin(rad));
    });
    const dirCtrl = srmFitPointsToCubic(dirSamples, stationsU, SRM_CUBIC_KNOTS_U_12);
    for (let i = 0; i < SRM_U_COUNT; i++) {
      const p0 = boundaryCtrl[i];
      Q[i][0] = [p0[0], p0[1], p0[2]];
      for (let j = 1; j < 6; j++) {
        Q[i][j] = addScaled(p0, dirCtrl[i], SRM_GREVILLE_6[j] * L);
      }
    }
  } else {
    const rowSamples: Point[][] = Array.from({ length: 6 }, () => new Array<Point>(SRM_U_COUNT));
    const grevTail = [2 / 3, 8 / 9, 1];
    for (let i = 0; i < SRM_U_COUNT; i++) {
      const f = frames[i];
      const p0 = f.point;
      rowSamples[0][i] = [p0[0], p0[1], p0[2]];
      const kappa = f.transverseCurvature;
      rowSamples[1][i] = addScaled(p0, f.outwardTangent, L / 9);
      rowSamples[2][i] = addScaled(addScaled(p0, f.outwardTangent, L / 3), f.normal, (kappa * L * L) / 27);
      const absK = Math.abs(kappa);
      const useArc = absK > 1e-6 && absK * L < 1.2;
      for (let tIdx = 0; tIdx < 3; tIdx++) {
        const sLen = grevTail[tIdx] * L;
        if (useArc) {
          const R = 1 / absK;
          const sign = kappa >= 0 ? 1 : -1;
          const ang = sLen / R;
          const tComp = R * Math.sin(ang);
          const nComp = sign * R * (1 - Math.cos(ang));
          rowSamples[3 + tIdx][i] = addScaled(addScaled(p0, f.outwardTangent, tComp), f.normal, nComp);
        } else {
          const nComp = 0.5 * kappa * sLen * sLen;
          rowSamples[3 + tIdx][i] = addScaled(addScaled(p0, f.outwardTangent, sLen), f.normal, nComp);
        }
      }
    }
    for (let i = 0; i < SRM_U_COUNT; i++) {
      const p0 = boundaryCtrl[i];
      Q[i][0] = [p0[0], p0[1], p0[2]];
    }
    for (let j = 1; j < 6; j++) {
      const rowCtrl = srmFitPointsToCubic(rowSamples[j], stationsU, SRM_CUBIC_KNOTS_U_12);
      for (let i = 0; i < SRM_U_COUNT; i++) {
        Q[i][j] = rowCtrl[i];
      }
    }
  }

  const probeSurf: Surface = {
    kind: 'surface',
    id: `${id}_ext`,
    degreeU: 3,
    degreeV: 3,
    knotsU: [...SRM_CUBIC_KNOTS_U_12],
    knotsV: [...SRM_CUBIC_KNOTS_6],
    controlPoints: Q,
    weights: SRM_UNIT_WEIGHTS_12X6.map((r) => [...r]),
  };
  const midFrame = srmEvaluateBoundaryFrame(options.surface, options.edge, 0.5, false);
  let expectedN = midFrame.normal;
  if (options.mode === 'law-angle') {
    const midAngleRad = (srmEvaluateAngleLawDeg(options.angleLaw, 0.5) * Math.PI) / 180;
    expectedN = srmUnitSafe(
      addScaled(scale(midFrame.normal, Math.cos(midAngleRad)), midFrame.outwardTangent, -Math.sin(midAngleRad)),
      midFrame.normal,
    );
  }
  const testDeriv = srmEvalSurfaceDerivs(probeSurf, 0.5, 0.05);
  const extN = srmUnitSafe(cross(testDeriv.du, testDeriv.dv), expectedN);
  const flippedU = dot(extN, expectedN) < 0;
  const finalQ = flippedU ? [...Q].reverse() : Q;

  const extensionSurface: Surface = {
    kind: 'surface',
    id: `${id}_ext`,
    degreeU: 3,
    degreeV: 3,
    knotsU: [...SRM_CUBIC_KNOTS_U_12],
    knotsV: [...SRM_CUBIC_KNOTS_6],
    controlPoints: finalQ,
    weights: SRM_UNIT_WEIGHTS_12X6.map((r) => [...r]),
  };

  const sewWithSource = options.sewWithSource !== false;
  const surfacesToSew = sewWithSource ? [options.surface, extensionSurface] : [extensionSurface];
  const brep = srmSewOpenSheet(id, surfacesToSew, tolerance);

  const strictCheck = checkBrep(brep, { strict: true });
  let seamContinuity: EdgeContinuityCheckResult | null = null;
  if (sewWithSource && brep.faces.length >= 2) {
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

  const extFaceId = sewWithSource && brep.faces.length >= 2 ? brep.faces[1].id : brep.faces[0].id;
  const extensionCurvature = analyzeSurfaceCurvature(brep, extFaceId, { samplesU: 8, samplesV: 8 });

  const angleStations = [0, 0.25, 0.5, 0.75, 1];
  const sampledAnglesDeg: number[] = [];
  for (let i = 0; i < angleStations.length; i++) {
    const s = angleStations[i];
    const srcFrame = srmEvaluateBoundaryFrame(options.surface, options.edge, s, false);
    const uExt = flippedU ? 1 - s : s;
    const dExt = srmEvalSurfaceDerivs(extensionSurface, uExt, 0);
    const dir = srmUnitSafe(dExt.dv, srcFrame.outwardTangent);
    const cosA = dot(dir, srcFrame.outwardTangent);
    const sinA = dot(dir, srcFrame.normal);
    sampledAnglesDeg.push((Math.atan2(sinA, cosA) * 180) / Math.PI);
  }

  return {
    mode: options.mode,
    edge: options.edge,
    distanceMM: L,
    extensionSurface,
    brep,
    strictCheck,
    seamContinuity,
    extensionCurvature,
    sampledAnglesDeg,
  };
}
