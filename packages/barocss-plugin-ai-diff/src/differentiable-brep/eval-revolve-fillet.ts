/**
 * #3505 — Analytic dual-number Revolve and Fillet feature evaluators.
 */
import type {
  DifferentiableFilletFeature,
  DifferentiableRevolveFeature,
  FeatureEvalOutput,
  InternalDual,
  InternalFaceDual,
} from './types.js';
import {
  diffBrepAdd,
  diffBrepConst,
  diffBrepCos,
  diffBrepDiv,
  diffBrepEvalExpr,
  diffBrepEvalOrigin,
  diffBrepFail,
  diffBrepMul,
  diffBrepNeg,
  diffBrepScale,
  diffBrepSin,
  diffBrepSqrt,
  diffBrepSub,
  diffBrepVec3,
  diffBrepVec3Normalize,
} from './dual-math.js';

export function diffBrepEvalRevolve(
  feat: DifferentiableRevolveFeature,
  env: ReadonlyMap<string, InternalDual>,
  n: number,
): FeatureEvalOutput {
  const angleDeg = feat.angleDeg !== undefined
    ? diffBrepEvalExpr(feat.angleDeg, env, n)
    : diffBrepConst(360, n);
  if (angleDeg.v <= 0 || angleDeg.v > 360 + 1e-9) {
    diffBrepFail(`Revolve '${feat.id}' angleDeg must be in (0, 360]`);
  }
  const theta = diffBrepScale(angleDeg, Math.PI / 180);
  const origin = diffBrepEvalOrigin(feat.origin, env, n);
  const sign = feat.operation === 'cut' ? -1 : 1;
  const zero = diffBrepConst(0, n);
  const one = diffBrepConst(1, n);
  const faces: InternalFaceDual[] = [];

  // Partial-revolution centroid radial factor: k_r = sin(θ/2) / (θ/2) along mid-angle θ/2
  const halfTheta = diffBrepScale(theta, 0.5);
  const isFullRev = Math.abs(angleDeg.v - 360) < 1e-9;
  const radialFactor = isFullRev ? zero : diffBrepDiv(diffBrepSin(halfTheta), halfTheta);
  const midCos = diffBrepCos(halfTheta);
  const midSin = diffBrepSin(halfTheta);

  let vol: InternalDual;
  let area: InternalDual;
  let rCentroid: InternalDual;
  let zCentroid: InternalDual;

  if (feat.profile.kind === 'rectangle') {
    const rIn = diffBrepEvalExpr(feat.profile.innerRadius, env, n);
    const rOut = diffBrepEvalExpr(feat.profile.outerRadius, env, n);
    const h = diffBrepEvalExpr(feat.profile.height, env, n);
    if (rIn.v < 0 || rOut.v <= rIn.v || h.v <= 0) {
      diffBrepFail(`Revolve '${feat.id}' requires 0 <= innerRadius < outerRadius and height > 0`);
    }
    const rOut2 = diffBrepMul(rOut, rOut);
    const rIn2 = diffBrepMul(rIn, rIn);
    const diffR2 = diffBrepSub(rOut2, rIn2);
    // V = (θ/2) * (rOut^2 - rIn^2) * h
    vol = diffBrepMul(diffBrepMul(halfTheta, diffR2), h);
    // Exact annular sector radial centroid: (2/3) * (rOut^3 - rIn^3) / (rOut^2 - rIn^2) * sin(θ/2)/(θ/2)
    const rOut3 = diffBrepMul(rOut2, rOut);
    const rIn3 = diffBrepMul(rIn2, rIn);
    const rAvg2D = diffBrepScale(diffBrepDiv(diffBrepSub(rOut3, rIn3), diffR2), 2 / 3);
    rCentroid = diffBrepMul(rAvg2D, radialFactor);
    zCentroid = diffBrepScale(h, 0.5);

    const capsArea = diffBrepMul(theta, diffR2);
    const wallArea = diffBrepMul(diffBrepMul(theta, diffBrepAdd(rOut, rIn)), h);
    area = diffBrepAdd(capsArea, wallArea);

    faces.push(
      {
        faceId: `${feat.id}:outer_wall`,
        featureId: feat.id,
        featureKind: 'revolve',
        point: diffBrepVec3(diffBrepAdd(origin.x, rOut), origin.y, diffBrepAdd(origin.z, zCentroid)),
        normal: diffBrepVec3(one, zero, zero),
      },
      {
        faceId: `${feat.id}:top_cap`,
        featureId: feat.id,
        featureKind: 'revolve',
        point: diffBrepVec3(
          diffBrepAdd(origin.x, diffBrepScale(diffBrepAdd(rIn, rOut), 0.5)),
          origin.y,
          diffBrepAdd(origin.z, h),
        ),
        normal: diffBrepVec3(zero, zero, one),
      },
    );
  } else if (feat.profile.kind === 'trapezoid') {
    const r0 = diffBrepEvalExpr(feat.profile.bottomRadius, env, n);
    const r1 = diffBrepEvalExpr(feat.profile.topRadius, env, n);
    const h = diffBrepEvalExpr(feat.profile.height, env, n);
    if (r0.v < 0 || r1.v < 0 || (r0.v === 0 && r1.v === 0) || h.v <= 0) {
      diffBrepFail(`Revolve '${feat.id}' trapezoid radii/height must be positive`);
    }
    const r0Sq = diffBrepMul(r0, r0);
    const r1Sq = diffBrepMul(r1, r1);
    const r0r1 = diffBrepMul(r0, r1);
    const rPoly = diffBrepAdd(diffBrepAdd(r0Sq, r0r1), r1Sq);
    vol = diffBrepScale(diffBrepMul(diffBrepMul(theta, h), rPoly), 1 / 6);
    const zTopPoly = diffBrepAdd(diffBrepAdd(r0Sq, diffBrepScale(r0r1, 2)), diffBrepScale(r1Sq, 3));
    zCentroid = diffBrepDiv(diffBrepScale(diffBrepMul(h, zTopPoly), 0.25), rPoly);
    // Exact revolved frustum sector radial centroid:
    // r_c = 0.5 * (r0 + r1) * (r0^2 + r1^2) / (r0^2 + r0*r1 + r1^2) * radialFactor (#3812)
    const rCubeSum = diffBrepMul(diffBrepAdd(r0, r1), diffBrepAdd(r0Sq, r1Sq));
    rCentroid = diffBrepMul(diffBrepScale(diffBrepDiv(rCubeSum, rPoly), 0.5), radialFactor);

    const dr = diffBrepSub(r0, r1);
    const slant = diffBrepSqrt(diffBrepAdd(diffBrepMul(dr, dr), diffBrepMul(h, h)));
    area = diffBrepAdd(
      diffBrepScale(diffBrepMul(theta, diffBrepAdd(r0Sq, r1Sq)), 0.5),
      diffBrepScale(diffBrepMul(diffBrepMul(theta, diffBrepAdd(r0, r1)), slant), 0.5),
    );
    faces.push({
      faceId: `${feat.id}:conical_wall`,
      featureId: feat.id,
      featureKind: 'revolve',
      point: diffBrepVec3(
        diffBrepAdd(origin.x, diffBrepScale(diffBrepAdd(r0, r1), 0.5)),
        origin.y,
        diffBrepAdd(origin.z, diffBrepScale(h, 0.5)),
      ),
      normal: diffBrepVec3Normalize(diffBrepVec3(h, zero, dr)),
    });
  } else {
    const R = diffBrepEvalExpr(feat.profile.majorRadius, env, n);
    const r = diffBrepEvalExpr(feat.profile.minorRadius, env, n);
    if (r.v <= 0 || R.v <= r.v) {
      diffBrepFail(`Revolve '${feat.id}' torus requires majorRadius > minorRadius > 0`);
    }
    // Exact torus volume: V = θ * π * r^2 * R
    const r2 = diffBrepMul(r, r);
    vol = diffBrepScale(diffBrepMul(diffBrepMul(theta, r2), R), Math.PI);
    area = diffBrepScale(diffBrepMul(diffBrepMul(theta, R), r), 2 * Math.PI);
    rCentroid = diffBrepMul(R, radialFactor);
    zCentroid = zero;
    faces.push({
      faceId: `${feat.id}:torus_outer`,
      featureId: feat.id,
      featureKind: 'revolve',
      point: diffBrepVec3(diffBrepAdd(origin.x, diffBrepAdd(R, r)), origin.y, origin.z),
      normal: diffBrepVec3(one, zero, zero),
    });
  }

  const com = diffBrepVec3(
    diffBrepAdd(origin.x, diffBrepMul(rCentroid, midCos)),
    diffBrepAdd(origin.y, diffBrepMul(rCentroid, midSin)),
    diffBrepAdd(origin.z, zCentroid),
  );
  const signedVol = sign > 0 ? vol : diffBrepNeg(vol);
  const firstMoment = diffBrepVec3(
    diffBrepMul(signedVol, com.x),
    diffBrepMul(signedVol, com.y),
    diffBrepMul(signedVol, com.z),
  );
  return {
    signedVolume: signedVol,
    firstMoment,
    surfaceAreaDelta: sign > 0 ? area : diffBrepNeg(area),
    faces,
  };
}

export function diffBrepEvalFillet(
  feat: DifferentiableFilletFeature,
  env: ReadonlyMap<string, InternalDual>,
  n: number,
): FeatureEvalOutput {
  const r = diffBrepEvalExpr(feat.radius, env, n);
  const len = diffBrepEvalExpr(feat.edgeLength, env, n);
  if (r.v <= 0 || len.v <= 0) {
    diffBrepFail(`Fillet '${feat.id}' radius and edgeLength must be positive`);
  }
  const count = feat.edgeCount ?? 1;
  if (!Number.isInteger(count) || count < 1) {
    diffBrepFail(`Fillet '${feat.id}' edgeCount must be a positive integer`);
  }
  const isConcave = feat.convexity === 'concave';
  const sign = isConcave ? 1 : -1;
  const anchor = diffBrepEvalOrigin(feat.anchorPoint, env, n);

  // Exact 90° constant-radius blend volume delta: (1 - π/4) * R^2 * L * count
  const kVol = (1 - Math.PI / 4) * count * sign;
  const r2 = diffBrepMul(r, r);
  const signedVol = diffBrepScale(diffBrepMul(r2, len), kVol);

  // Exact surface area delta: (π/2 - 2) * R * L * count
  const kArea = (Math.PI / 2 - 2) * count;
  const areaDelta = diffBrepScale(diffBrepMul(r, len), kArea);

  // Mid-blend point shifts inward along 45° diagonal by (1 - 1/√2) * R
  const shiftFactor = (1 - Math.SQRT1_2) * (isConcave ? -1 : 1);
  const shift = diffBrepScale(r, shiftFactor);
  const blendPoint = diffBrepVec3(
    diffBrepSub(anchor.x, shift),
    anchor.y,
    diffBrepSub(anchor.z, shift),
  );
  const diagN = diffBrepConst(Math.SQRT1_2, n);
  const zero = diffBrepConst(0, n);

  const firstMoment = diffBrepVec3(
    diffBrepMul(signedVol, blendPoint.x),
    diffBrepMul(signedVol, blendPoint.y),
    diffBrepMul(signedVol, blendPoint.z),
  );

  return {
    signedVolume: signedVol,
    firstMoment,
    surfaceAreaDelta: areaDelta,
    faces: [
      {
        faceId: `${feat.id}:blend`,
        featureId: feat.id,
        featureKind: 'fillet',
        point: blendPoint,
        normal: diffBrepVec3(diagN, zero, diagN),
      },
    ],
  };
}
