/**
 * #3505 — Analytic dual-number Shell and Hole feature evaluators.
 */
import type {
  DifferentiableHoleFeature,
  DifferentiableShellFeature,
  FeatureEvalOutput,
  InternalBoxEnvelope,
  InternalDual,
  InternalFaceDual,
} from './types.js';
import {
  diffBrepAdd,
  diffBrepConst,
  diffBrepEvalExpr,
  diffBrepEvalOrigin,
  diffBrepFail,
  diffBrepMul,
  diffBrepNeg,
  diffBrepScale,
  diffBrepSub,
  diffBrepVec3,
  diffBrepVec3Add,
  diffBrepVec3Const,
} from './dual-math.js';

export function diffBrepEvalShell(
  feat: DifferentiableShellFeature,
  env: ReadonlyMap<string, InternalDual>,
  n: number,
  lastEnvelope: InternalBoxEnvelope | undefined,
): FeatureEvalOutput {
  const t = diffBrepEvalExpr(feat.wallThickness, env, n);
  if (t.v <= 0) diffBrepFail(`Shell '${feat.id}' wallThickness must be positive`);

  const w = feat.outerWidth !== undefined
    ? diffBrepEvalExpr(feat.outerWidth, env, n)
    : lastEnvelope?.width;
  const d = feat.outerDepth !== undefined
    ? diffBrepEvalExpr(feat.outerDepth, env, n)
    : lastEnvelope?.depth;
  const h = feat.outerHeight !== undefined
    ? diffBrepEvalExpr(feat.outerHeight, env, n)
    : lastEnvelope?.height;
  if (!w || !d || !h) {
    diffBrepFail(`Shell '${feat.id}' requires outerWidth/outerDepth/outerHeight or a preceding rectangular extrude`);
  }
  if (w.v <= 0 || d.v <= 0 || h.v <= 0) {
    diffBrepFail(`Shell '${feat.id}' outerWidth, outerDepth, and outerHeight must be positive`);
  }
  const origin = feat.origin !== undefined
    ? diffBrepEvalOrigin(feat.origin, env, n)
    : (lastEnvelope ? lastEnvelope.origin : diffBrepVec3Const(0, 0, 0, n));

  const openTop = feat.openTopFace !== false;
  const twoT = diffBrepScale(t, 2);
  const iw = diffBrepSub(w, twoT);
  const id = diffBrepSub(d, twoT);
  const ih = openTop ? diffBrepSub(h, t) : diffBrepSub(h, twoT);
  if (iw.v <= 0 || id.v <= 0 || ih.v <= 0) {
    diffBrepFail(`Shell '${feat.id}' wallThickness exceeds outer solid dimensions`);
  }

  const cavityVol = diffBrepMul(diffBrepMul(iw, id), ih);
  const half = diffBrepConst(0.5, n);
  const cx = diffBrepAdd(origin.x, diffBrepMul(w, half));
  const cy = diffBrepAdd(origin.y, diffBrepMul(d, half));
  const cz = diffBrepAdd(diffBrepAdd(origin.z, t), diffBrepMul(ih, half));

  // Inner cavity surface area added (for openTop, removed top opening iw*id cancels inner floor iw*id)
  const innerFloorArea = diffBrepMul(iw, id);
  const innerWallsArea = diffBrepScale(diffBrepMul(diffBrepAdd(iw, id), ih), 2);
  const innerAreaDelta = openTop
    ? innerWallsArea
    : diffBrepAdd(diffBrepScale(innerFloorArea, 2), innerWallsArea);

  const zero = diffBrepConst(0, n);
  const one = diffBrepConst(1, n);
  const negOne = diffBrepConst(-1, n);

  const innerFaces: InternalFaceDual[] = [
    {
      faceId: `${feat.id}:inner_floor`,
      featureId: feat.id,
      featureKind: 'shell',
      point: diffBrepVec3(cx, cy, diffBrepAdd(origin.z, t)),
      normal: diffBrepVec3(zero, zero, one),
    },
    {
      faceId: `${feat.id}:inner_wall_x_pos`,
      featureId: feat.id,
      featureKind: 'shell',
      point: diffBrepVec3(diffBrepSub(diffBrepAdd(origin.x, w), t), cy, cz),
      normal: diffBrepVec3(negOne, zero, zero),
    },
  ];

  // Standalone shell without a preceding rectangular extrude (#5161):
  // emit the outer rectangular box minus the inner cavity, preserving exact dual-number AD derivatives.
  if (lastEnvelope === undefined) {
    const outerVol = diffBrepMul(diffBrepMul(w, d), h);
    const outerZMid = diffBrepAdd(origin.z, diffBrepMul(h, half));
    const netVol = diffBrepSub(outerVol, cavityVol);
    const firstMoment = diffBrepVec3(
      diffBrepSub(diffBrepMul(outerVol, cx), diffBrepMul(cavityVol, cx)),
      diffBrepSub(diffBrepMul(outerVol, cy), diffBrepMul(cavityVol, cy)),
      diffBrepSub(diffBrepMul(outerVol, outerZMid), diffBrepMul(cavityVol, cz)),
    );
    const outerArea = diffBrepScale(
      diffBrepAdd(diffBrepAdd(diffBrepMul(w, d), diffBrepMul(w, h)), diffBrepMul(d, h)),
      2,
    );
    const totalArea = diffBrepAdd(outerArea, innerAreaDelta);
    const outerFaces: InternalFaceDual[] = [
      {
        faceId: `${feat.id}:outer_top`,
        featureId: feat.id,
        featureKind: 'shell',
        point: diffBrepVec3(cx, cy, diffBrepAdd(origin.z, h)),
        normal: diffBrepVec3(zero, zero, one),
      },
      {
        faceId: `${feat.id}:outer_side_x_pos`,
        featureId: feat.id,
        featureKind: 'shell',
        point: diffBrepVec3(diffBrepAdd(origin.x, w), cy, outerZMid),
        normal: diffBrepVec3(one, zero, zero),
      },
      {
        faceId: `${feat.id}:outer_side_y_pos`,
        featureId: feat.id,
        featureKind: 'shell',
        point: diffBrepVec3(cx, diffBrepAdd(origin.y, d), outerZMid),
        normal: diffBrepVec3(zero, one, zero),
      },
    ];
    return {
      signedVolume: netVol,
      firstMoment,
      surfaceAreaDelta: totalArea,
      faces: [...outerFaces, ...innerFaces],
      envelope: { width: w, depth: d, height: h, origin },
    };
  }

  const signedVol = diffBrepNeg(cavityVol);
  const firstMoment = diffBrepVec3(
    diffBrepMul(signedVol, cx),
    diffBrepMul(signedVol, cy),
    diffBrepMul(signedVol, cz),
  );

  return {
    signedVolume: signedVol,
    firstMoment,
    surfaceAreaDelta: innerAreaDelta,
    faces: innerFaces,
  };
}

export function diffBrepEvalHole(
  feat: DifferentiableHoleFeature,
  env: ReadonlyMap<string, InternalDual>,
  n: number,
): FeatureEvalOutput {
  const dia = diffBrepEvalExpr(feat.diameter, env, n);
  const depth = diffBrepEvalExpr(feat.depth, env, n);
  if (dia.v <= 0 || depth.v <= 0) {
    diffBrepFail(`Hole '${feat.id}' diameter and depth must be positive`);
  }
  const r = diffBrepScale(dia, 0.5);
  const center = diffBrepEvalOrigin(feat.center, env, n);
  const rawAxis = feat.axis ?? [0, 0, -1];
  const axLen = Math.hypot(rawAxis[0], rawAxis[1], rawAxis[2]);
  if (axLen < 1e-12) diffBrepFail(`Hole '${feat.id}' axis cannot be zero`);
  const ax: readonly [number, number, number] = [rawAxis[0] / axLen, rawAxis[1] / axLen, rawAxis[2] / axLen];

  const halfDepth = diffBrepScale(depth, 0.5);
  const mainVol = diffBrepScale(diffBrepMul(diffBrepMul(r, r), depth), Math.PI);
  let mainArea = diffBrepScale(diffBrepMul(dia, depth), Math.PI);

  const mainCenter = diffBrepVec3(
    diffBrepAdd(center.x, diffBrepScale(halfDepth, ax[0])),
    diffBrepAdd(center.y, diffBrepScale(halfDepth, ax[1])),
    diffBrepAdd(center.z, diffBrepScale(halfDepth, ax[2])),
  );

  let signedVol = diffBrepNeg(mainVol);
  let firstMoment = diffBrepVec3(
    diffBrepMul(signedVol, mainCenter.x),
    diffBrepMul(signedVol, mainCenter.y),
    diffBrepMul(signedVol, mainCenter.z),
  );

  if (feat.counterbore) {
    const cbDia = diffBrepEvalExpr(feat.counterbore.diameter, env, n);
    const cbDepth = diffBrepEvalExpr(feat.counterbore.depth, env, n);
    if (cbDia.v <= dia.v || cbDepth.v <= 0 || cbDepth.v >= depth.v) {
      diffBrepFail(`Hole '${feat.id}' counterbore requires cbDiameter > diameter and 0 < cbDepth < depth`);
    }
    const cbR = diffBrepScale(cbDia, 0.5);
    const ringArea = diffBrepScale(diffBrepSub(diffBrepMul(cbR, cbR), diffBrepMul(r, r)), Math.PI);
    const cbExtraVol = diffBrepMul(ringArea, cbDepth);
    const cbSigned = diffBrepNeg(cbExtraVol);
    const halfCb = diffBrepScale(cbDepth, 0.5);
    const cbCenter = diffBrepVec3(
      diffBrepAdd(center.x, diffBrepScale(halfCb, ax[0])),
      diffBrepAdd(center.y, diffBrepScale(halfCb, ax[1])),
      diffBrepAdd(center.z, diffBrepScale(halfCb, ax[2])),
    );
    signedVol = diffBrepAdd(signedVol, cbSigned);
    firstMoment = diffBrepVec3Add(
      firstMoment,
      diffBrepVec3(
        diffBrepMul(cbSigned, cbCenter.x),
        diffBrepMul(cbSigned, cbCenter.y),
        diffBrepMul(cbSigned, cbCenter.z),
      ),
    );
    mainArea = diffBrepAdd(mainArea, diffBrepScale(diffBrepMul(diffBrepSub(cbDia, dia), cbDepth), Math.PI));
  }

  // Bore wall point on +X radial direction (or orthogonal to axis)
  const radX = Math.abs(ax[0]) < 0.9 ? 1 : 0;
  const radY = Math.abs(ax[0]) < 0.9 ? 0 : 1;
  const zero = diffBrepConst(0, n);
  const borePoint = diffBrepVec3(
    diffBrepAdd(mainCenter.x, diffBrepScale(r, radX)),
    diffBrepAdd(mainCenter.y, diffBrepScale(r, radY)),
    mainCenter.z,
  );
  const boreNormal = diffBrepVec3(
    diffBrepConst(-radX, n),
    diffBrepConst(-radY, n),
    zero,
  );

  return {
    signedVolume: signedVol,
    firstMoment,
    surfaceAreaDelta: mainArea,
    faces: [
      {
        faceId: `${feat.id}:bore_wall`,
        featureId: feat.id,
        featureKind: 'hole',
        point: borePoint,
        normal: boreNormal,
      },
    ],
    holeRecord: {
      featureId: feat.id,
      center,
      radius: r,
    },
  };
}
