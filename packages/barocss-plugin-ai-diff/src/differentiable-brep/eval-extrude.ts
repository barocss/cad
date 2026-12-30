/**
 * #3505 — Analytic dual-number Extrude feature evaluator (rectangle, circle, and drafted polygon).
 */
import type {
  DifferentiableExtrudeFeature,
  FeatureEvalOutput,
  InternalBoxEnvelope,
  InternalDual,
  InternalDualVec3,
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

export function diffBrepEvalExtrude(
  feat: DifferentiableExtrudeFeature,
  env: ReadonlyMap<string, InternalDual>,
  n: number,
): FeatureEvalOutput {
  const height = diffBrepEvalExpr(feat.height, env, n);
  if (height.v <= 0) diffBrepFail(`Extrude '${feat.id}' height must be positive`);
  const origin = diffBrepEvalOrigin(feat.origin, env, n);
  const sign = feat.operation === 'cut' ? -1 : 1;
  const half = diffBrepConst(0.5, n);
  const zero = diffBrepConst(0, n);
  const one = diffBrepConst(1, n);
  const negOne = diffBrepConst(-1, n);

  const draftDeg = feat.draftAngleDeg !== undefined
    ? diffBrepEvalExpr(feat.draftAngleDeg, env, n)
    : zero;
  const draftRad = diffBrepScale(draftDeg, Math.PI / 180);
  const sinD = diffBrepSin(draftRad);
  const cosD = diffBrepCos(draftRad);
  const tanD = diffBrepDiv(sinD, cosD);
  const taper = diffBrepMul(height, tanD);

  const faces: InternalFaceDual[] = [];
  let vol: InternalDual;
  let area: InternalDual;
  let com: InternalDualVec3;
  let envelope: InternalBoxEnvelope | undefined;

  if (feat.profile.kind === 'rectangle') {
    const w0 = diffBrepEvalExpr(feat.profile.width, env, n);
    const d0 = diffBrepEvalExpr(feat.profile.depth, env, n);
    if (w0.v <= 0 || d0.v <= 0) diffBrepFail(`Extrude '${feat.id}' width/depth must be positive`);
    const twoTaper = diffBrepScale(taper, 2);
    const w1 = diffBrepSub(w0, twoTaper);
    const d1 = diffBrepSub(d0, twoTaper);
    if (w1.v <= 0 || d1.v <= 0) diffBrepFail(`Extrude '${feat.id}' draft angle collapses top face`);

    // Exact rectangular frustum volume: V = (H / 6) * (2*w0*d0 + w0*d1 + w1*d0 + 2*w1*d1)
    const a0 = diffBrepMul(w0, d0);
    const a1 = diffBrepMul(w1, d1);
    const crossTerms = diffBrepAdd(diffBrepMul(w0, d1), diffBrepMul(w1, d0));
    vol = diffBrepMul(
      diffBrepScale(height, 1 / 6),
      diffBrepAdd(diffBrepAdd(diffBrepScale(a0, 2), crossTerms), diffBrepScale(a1, 2)),
    );

    // Exact frustum centroid z-coordinate relative to origin.z:
    // z_c = (H^2 / (12 * V)) * (w0*d0 + w0*d1 + w1*d0 + 3*w1*d1)
    const zNumer = diffBrepMul(
      diffBrepMul(height, height),
      diffBrepAdd(diffBrepAdd(a0, crossTerms), diffBrepScale(a1, 3)),
    );
    const zLocal = diffBrepDiv(zNumer, diffBrepScale(vol, 12));
    const cx = diffBrepAdd(origin.x, diffBrepMul(w0, half));
    const cy = diffBrepAdd(origin.y, diffBrepMul(d0, half));
    const cz = diffBrepAdd(origin.z, zLocal);
    com = diffBrepVec3(cx, cy, cz);

    const slant = diffBrepDiv(height, cosD);
    const sideArea = diffBrepMul(
      slant,
      diffBrepAdd(diffBrepAdd(w0, w1), diffBrepAdd(d0, d1)),
    );
    area = diffBrepAdd(diffBrepAdd(a0, a1), sideArea);

    const zMid = diffBrepAdd(origin.z, diffBrepMul(height, half));
    const xPosSide = diffBrepAdd(origin.x, diffBrepSub(w0, diffBrepMul(taper, half)));
    const yPosSide = diffBrepAdd(origin.y, diffBrepSub(d0, diffBrepMul(taper, half)));

    faces.push(
      {
        faceId: `${feat.id}:top`,
        featureId: feat.id,
        featureKind: 'extrude',
        point: diffBrepVec3(cx, cy, diffBrepAdd(origin.z, height)),
        normal: diffBrepVec3(zero, zero, one),
      },
      {
        faceId: `${feat.id}:bottom`,
        featureId: feat.id,
        featureKind: 'extrude',
        point: diffBrepVec3(cx, cy, origin.z),
        normal: diffBrepVec3(zero, zero, negOne),
      },
      {
        faceId: `${feat.id}:side_x_pos`,
        featureId: feat.id,
        featureKind: 'extrude',
        point: diffBrepVec3(xPosSide, cy, zMid),
        normal: diffBrepVec3Normalize(diffBrepVec3(cosD, zero, sinD)),
      },
      {
        faceId: `${feat.id}:side_y_pos`,
        featureId: feat.id,
        featureKind: 'extrude',
        point: diffBrepVec3(cx, yPosSide, zMid),
        normal: diffBrepVec3Normalize(diffBrepVec3(zero, cosD, sinD)),
      },
    );

    envelope = { width: w0, depth: d0, height, origin };
  } else if (feat.profile.kind === 'circle') {
    const r0 = diffBrepEvalExpr(feat.profile.radius, env, n);
    if (r0.v <= 0) diffBrepFail(`Extrude '${feat.id}' radius must be positive`);
    const r1 = diffBrepSub(r0, taper);
    if (r1.v <= 0) diffBrepFail(`Extrude '${feat.id}' draft collapses circular top`);

    // Exact conical frustum volume: V = (π * H / 3) * (r0^2 + r0*r1 + r1^2)
    const r0Sq = diffBrepMul(r0, r0);
    const r1Sq = diffBrepMul(r1, r1);
    const r0r1 = diffBrepMul(r0, r1);
    const rPoly = diffBrepAdd(diffBrepAdd(r0Sq, r0r1), r1Sq);
    vol = diffBrepScale(diffBrepMul(height, rPoly), Math.PI / 3);

    // Exact frustum z centroid: z_c = (H / 4) * (r0^2 + 2*r0*r1 + 3*r1^2) / (r0^2 + r0*r1 + r1^2)
    const zTopPoly = diffBrepAdd(diffBrepAdd(r0Sq, diffBrepScale(r0r1, 2)), diffBrepScale(r1Sq, 3));
    const zLocal = diffBrepDiv(diffBrepScale(diffBrepMul(height, zTopPoly), 0.25), rPoly);
    com = diffBrepVec3(origin.x, origin.y, diffBrepAdd(origin.z, zLocal));

    const slant = diffBrepDiv(height, cosD);
    const sideArea = diffBrepScale(diffBrepMul(diffBrepAdd(r0, r1), slant), Math.PI);
    area = diffBrepAdd(diffBrepScale(diffBrepAdd(r0Sq, r1Sq), Math.PI), sideArea);

    const rMid = diffBrepScale(diffBrepAdd(r0, r1), 0.5);
    faces.push(
      {
        faceId: `${feat.id}:top`,
        featureId: feat.id,
        featureKind: 'extrude',
        point: diffBrepVec3(origin.x, origin.y, diffBrepAdd(origin.z, height)),
        normal: diffBrepVec3(zero, zero, one),
      },
      {
        faceId: `${feat.id}:wall`,
        featureId: feat.id,
        featureKind: 'extrude',
        point: diffBrepVec3(diffBrepAdd(origin.x, rMid), origin.y, diffBrepAdd(origin.z, diffBrepMul(height, half))),
        normal: diffBrepVec3Normalize(diffBrepVec3(cosD, zero, sinD)),
      },
    );
  } else {
    // General 2D polygon extrusion with exact miter-offset draft prismatoid volume,
    // exact 3D centroid (analytical z + exact 2-pt Gauss-Legendre xy for degree-3 cross-section moment),
    // and exact lateral slanted surface area in dual numbers (#3812).
    const verts = feat.profile.vertices;
    const m = verts.length;
    if (m < 3) diffBrepFail(`Extrude '${feat.id}' polygon requires at least 3 vertices`);
    const px: InternalDual[] = [];
    const py: InternalDual[] = [];
    for (let i = 0; i < m; i++) {
      px.push(diffBrepEvalExpr(verts[i][0], env, n));
      py.push(diffBrepEvalExpr(verts[i][1], env, n));
    }
    let twiceArea0 = zero;
    let perim0 = zero;
    const edgeDx0: InternalDual[] = [];
    const edgeDy0: InternalDual[] = [];
    const edgeLen0: InternalDual[] = [];
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      const cross = diffBrepSub(diffBrepMul(px[i], py[j]), diffBrepMul(px[j], py[i]));
      twiceArea0 = diffBrepAdd(twiceArea0, cross);
      const dx = diffBrepSub(px[j], px[i]);
      const dy = diffBrepSub(py[j], py[i]);
      const eLen = diffBrepSqrt(diffBrepAdd(diffBrepMul(dx, dx), diffBrepMul(dy, dy)));
      if (eLen.v < 1e-12) diffBrepFail(`Extrude '${feat.id}' polygon has degenerate zero-length edge`);
      edgeDx0.push(dx);
      edgeDy0.push(dy);
      edgeLen0.push(eLen);
      perim0 = diffBrepAdd(perim0, eLen);
    }
    if (Math.abs(twiceArea0.v) < 1e-12) diffBrepFail(`Extrude '${feat.id}' polygon has zero area`);
    const orient = twiceArea0.v >= 0 ? 1 : -1;
    const polyArea0 = diffBrepScale(twiceArea0, 0.5 * orient);

    // Exact inward unit normals per edge: n_i = orient * (-dy / L, dx / L)
    const nxIn: InternalDual[] = [];
    const nyIn: InternalDual[] = [];
    for (let i = 0; i < m; i++) {
      nxIn.push(diffBrepScale(diffBrepDiv(edgeDy0[i], edgeLen0[i]), -orient));
      nyIn.push(diffBrepScale(diffBrepDiv(edgeDx0[i], edgeLen0[i]), orient));
    }

    // Exact miter vertex offsets at top (s = 1): delta_i = taper * (n_{i-1} + n_i) / (1 + n_{i-1} · n_i)
    const dVx: InternalDual[] = [];
    const dVy: InternalDual[] = [];
    const px1: InternalDual[] = [];
    const py1: InternalDual[] = [];
    for (let i = 0; i < m; i++) {
      const prev = (i - 1 + m) % m;
      const dotN = diffBrepAdd(diffBrepMul(nxIn[prev], nxIn[i]), diffBrepMul(nyIn[prev], nyIn[i]));
      const denom = diffBrepAdd(one, dotN);
      if (denom.v < 1e-9) {
        diffBrepFail(`Extrude '${feat.id}' polygon contains 180-degree spike incompatible with draft offset`);
      }
      const scaleMiter = diffBrepDiv(taper, denom);
      const dvx = diffBrepMul(scaleMiter, diffBrepAdd(nxIn[prev], nxIn[i]));
      const dvy = diffBrepMul(scaleMiter, diffBrepAdd(nyIn[prev], nyIn[i]));
      dVx.push(dvx);
      dVy.push(dvy);
      px1.push(diffBrepAdd(px[i], dvx));
      py1.push(diffBrepAdd(py[i], dvy));
    }

    // Verify top polygon has not collapsed and compute top perimeter + exact quadratic cross-section area polynomial:
    // 2 * A(s) = orient * (c0 + c1*s + c2*s^2)
    let c0 = zero;
    let c1 = zero;
    let c2 = zero;
    let perim1 = zero;
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      const dx1 = diffBrepSub(px1[j], px1[i]);
      const dy1 = diffBrepSub(py1[j], py1[i]);
      const dotDir = dx1.v * edgeDx0[i].v + dy1.v * edgeDy0[i].v;
      if (dotDir <= 0) {
        diffBrepFail(`Extrude '${feat.id}' draft angle collapses polygon top face`);
      }
      perim1 = diffBrepAdd(perim1, diffBrepSqrt(diffBrepAdd(diffBrepMul(dx1, dx1), diffBrepMul(dy1, dy1))));

      c0 = diffBrepAdd(c0, diffBrepSub(diffBrepMul(px[i], py[j]), diffBrepMul(px[j], py[i])));
      const t1 = diffBrepSub(
        diffBrepAdd(diffBrepMul(px[i], dVy[j]), diffBrepMul(dVx[i], py[j])),
        diffBrepAdd(diffBrepMul(px[j], dVy[i]), diffBrepMul(dVx[j], py[i])),
      );
      c1 = diffBrepAdd(c1, t1);
      c2 = diffBrepAdd(c2, diffBrepSub(diffBrepMul(dVx[i], dVy[j]), diffBrepMul(dVx[j], dVy[i])));
    }
    const twiceArea1 = diffBrepAdd(diffBrepAdd(c0, c1), c2);
    if (twiceArea1.v * orient <= 1e-12) {
      diffBrepFail(`Extrude '${feat.id}' draft angle collapses polygon top face`);
    }
    const polyArea1 = diffBrepScale(twiceArea1, 0.5 * orient);

    // Exact integral V = H * integral_0^1 A(s) ds = (H / 2) * orient * (c0 + c1/2 + c2/3)
    const intTwiceA = diffBrepAdd(diffBrepAdd(c0, diffBrepScale(c1, 0.5)), diffBrepScale(c2, 1 / 3));
    vol = diffBrepMul(height, diffBrepScale(intTwiceA, 0.5 * orient));

    // Exact z-centroid: zLocal = H * (c0/2 + c1/3 + c2/4) / (c0 + c1/2 + c2/3)
    const intSTwiceA = diffBrepAdd(
      diffBrepAdd(diffBrepScale(c0, 0.5), diffBrepScale(c1, 1 / 3)),
      diffBrepScale(c2, 0.25),
    );
    const zLocal = diffBrepMul(height, diffBrepDiv(intSTwiceA, intTwiceA));

    // Exact x/y-centroid via 2-point Gauss-Legendre quadrature (exact for degree-3 cross-section first moments!)
    const gOffset = 1 / (2 * Math.sqrt(3));
    const gaussS = [0.5 - gOffset, 0.5 + gOffset];
    let int6Mx = zero;
    let int6My = zero;
    for (const sVal of gaussS) {
      let mxS = zero;
      let myS = zero;
      for (let i = 0; i < m; i++) {
        const j = (i + 1) % m;
        const xi = diffBrepAdd(px[i], diffBrepScale(dVx[i], sVal));
        const yi = diffBrepAdd(py[i], diffBrepScale(dVy[i], sVal));
        const xj = diffBrepAdd(px[j], diffBrepScale(dVx[j], sVal));
        const yj = diffBrepAdd(py[j], diffBrepScale(dVy[j], sVal));
        const cross = diffBrepSub(diffBrepMul(xi, yj), diffBrepMul(xj, yi));
        mxS = diffBrepAdd(mxS, diffBrepMul(diffBrepAdd(xi, xj), cross));
        myS = diffBrepAdd(myS, diffBrepMul(diffBrepAdd(yi, yj), cross));
      }
      int6Mx = diffBrepAdd(int6Mx, diffBrepScale(mxS, 0.5));
      int6My = diffBrepAdd(int6My, diffBrepScale(myS, 0.5));
    }
    const cxLocal = diffBrepDiv(int6Mx, diffBrepScale(intTwiceA, 3));
    const cyLocal = diffBrepDiv(int6My, diffBrepScale(intTwiceA, 3));

    const slant = diffBrepDiv(height, cosD);
    const sideArea = diffBrepMul(diffBrepScale(diffBrepAdd(perim0, perim1), 0.5), slant);
    area = diffBrepAdd(diffBrepAdd(polyArea0, polyArea1), sideArea);
    com = diffBrepVec3(
      diffBrepAdd(origin.x, cxLocal),
      diffBrepAdd(origin.y, cyLocal),
      diffBrepAdd(origin.z, zLocal),
    );

    // Top-face centroid at s = 1
    let cx1Sum = zero;
    let cy1Sum = zero;
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      const cross1 = diffBrepSub(diffBrepMul(px1[i], py1[j]), diffBrepMul(px1[j], py1[i]));
      cx1Sum = diffBrepAdd(cx1Sum, diffBrepMul(diffBrepAdd(px1[i], px1[j]), cross1));
      cy1Sum = diffBrepAdd(cy1Sum, diffBrepMul(diffBrepAdd(py1[i], py1[j]), cross1));
    }
    const cxTop = diffBrepDiv(cx1Sum, diffBrepScale(twiceArea1, 3));
    const cyTop = diffBrepDiv(cy1Sum, diffBrepScale(twiceArea1, 3));
    faces.push({
      faceId: `${feat.id}:top`,
      featureId: feat.id,
      featureKind: 'extrude',
      point: diffBrepVec3(diffBrepAdd(origin.x, cxTop), diffBrepAdd(origin.y, cyTop), diffBrepAdd(origin.z, height)),
      normal: diffBrepVec3(zero, zero, one),
    });
  }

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
    envelope,
  };
}
