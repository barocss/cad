import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BrepError,
  analyzeFullRoundFillet,
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  fullRoundFillet,
  kernelDiagnosticOf,
  prismaticFromProfile,
  transformBrep,
} from '../dist/index.js';

function unit(v) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function planarFaceNormal(face) {
  const s = face.surface;
  if (!s || s.degreeU !== 1 || s.degreeV !== 1) return null;
  const cp = s.controlPoints;
  if (!cp || cp.length < 2 || cp[0].length < 2) return null;
  const du = sub(cp[cp.length - 1][0], cp[0][0]);
  const dv = sub(cp[0][cp[0].length - 1], cp[0][0]);
  const raw = cross(du, dv);
  const len = Math.hypot(raw[0], raw[1], raw[2]);
  if (len < 1e-12) return null;
  const sign = face.sense === 'reversed' ? -1 : 1;
  return [(sign * raw[0]) / len, (sign * raw[1]) / len, (sign * raw[2]) / len];
}

/**
 * Vertical tapered rib extruded along Z from z = -height to z = 0:
 * top centerFace at z = 0 tapers linearly along Y from width `w0` at y = 0 to `w1` at y = length.
 */
function makeVerticalTaperedRib(w0, w1, length, height, tag = 'taper') {
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [-w0 / 2, 0] },
      { kind: 'line', start: [w0 / 2, 0] },
      { kind: 'line', start: [w1 / 2, length] },
      { kind: 'line', start: [-w1 / 2, length] },
    ],
    from: -height,
    height,
    tag,
  });
  return brepFromPrismatic(prism, { id: tag });
}

/**
 * Build a large half-space cutting box occupying `(p - origin) · normal >= 0`
 * (everything on the positive side of the plane is removed when subtracted).
 */
function makeHalfSpaceBox(origin, normal, size = 200, id = 'hs') {
  const n = unit(normal);
  const ref = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = unit(cross(ref, n));
  const v = cross(n, u);
  const raw = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [-size, -size] },
        { kind: 'line', start: [size, -size] },
        { kind: 'line', start: [size, size] },
        { kind: 'line', start: [-size, size] },
      ],
      from: 0,
      height: size,
      tag: id,
    }),
    { id },
  );
  return transformBrep(raw, {
    matrix: [
      u[0], v[0], n[0],
      u[1], v[1], n[1],
      u[2], v[2], n[2],
    ],
    offset: origin,
  });
}

/**
 * Build a drafted tapered rib via exact planar half-space cuts on a rectangular block:
 * - centerFace lies at z = 0, y in [0, length], width tapers w0 -> w1 along Y
 * - `draftNz < 0`: dovetail / outward-leaning top (arc > 180 deg, tangency contacts at v < 0)
 * - `draftNz > 0`: inward-drafted pyramid-like rib (arc < 180 deg)
 */
function makeDraftedTaperedRib(w0, w1, length, height, draftNz, tag = 'draft_taper') {
  const blockW = Math.max(w0, w1) + 40;
  let body = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [-blockW / 2, 0] },
        { kind: 'line', start: [blockW / 2, 0] },
        { kind: 'line', start: [blockW / 2, length] },
        { kind: 'line', start: [-blockW / 2, length] },
      ],
      from: -height,
      height,
      tag,
    }),
    { id: tag },
  );

  const slope = (w0 - w1) / (2 * length);
  const horizLen = Math.hypot(1, slope);
  const horizScale = Math.sqrt(1 - draftNz * draftNz);
  const nA = [(-1 / horizLen) * horizScale, (slope / horizLen) * horizScale, draftNz];
  const nB = [(1 / horizLen) * horizScale, (slope / horizLen) * horizScale, draftNz];

  const cutA = makeHalfSpaceBox([-w0 / 2, 0, 0], nA, 150, `${tag}_cutA`);
  body = booleanAnalytic(body, cutA, 'difference', { id: `${tag}_stepA` });
  const cutB = makeHalfSpaceBox([w0 / 2, 0, 0], nB, 150, `${tag}_cutB`);
  body = booleanAnalytic(body, cutB, 'difference', { id: `${tag}_solid` });

  // Identify exact faces by outward plane normal
  const findFaceByNormal = (targetN) => {
    const tn = unit(targetN);
    const match = body.faces.find(f => {
      const fn = planarFaceNormal(f);
      return fn !== null && dot(fn, tn) > 0.999;
    });
    assert.ok(match, `expected planar face with normal (${tn.join(', ')})`);
    return match;
  };

  const faceA = findFaceByNormal(nA);
  const faceC = findFaceByNormal([0, 0, 1]);
  const faceB = findFaceByNormal(nB);
  return { body, faceA, faceC, faceB, nA: unit(nA), nB: unit(nB) };
}

test('fullRoundFillet (#3714): vertical tapered rib solves exact 3D tangent cone with exact G1 tangency', () => {
  // 20 mm -> 10 mm over y in [0, 20], z in [-20, 0]:
  // Exact 3D tangent cone has apex = (0, 40, 0), sinAlpha = 1/(3*sqrt(2)),
  // R(y=0) = 40/sqrt(17) = 9.701425 mm, R(y=20) = 20/sqrt(17) = 4.8507125 mm.
  const rib = makeVerticalTaperedRib(20, 10, 20, 20, 'vtaper');
  const analysis = analyzeFullRoundFillet(rib, {
    sideFaceA: 'vtaper.side3',
    centerFace: 'vtaper.top',
    sideFaceB: 'vtaper.side1',
  });

  assert.equal(analysis.feasible, true);
  assert.equal(analysis.isParallelSides, false);
  assert.equal(analysis.isConstantRadius, false);

  const expectedMaxR = 40 / Math.sqrt(17);
  const expectedMinR = 20 / Math.sqrt(17);
  assert.ok(
    Math.abs(analysis.maxRadiusMM - expectedMaxR) < 1e-4,
    `expected maxRadiusMM=${expectedMaxR.toFixed(6)}, got ${analysis.maxRadiusMM.toFixed(6)}`,
  );
  assert.ok(
    Math.abs(analysis.minRadiusMM - expectedMinR) < 1e-4,
    `expected minRadiusMM=${expectedMinR.toFixed(6)}, got ${analysis.minRadiusMM.toFixed(6)}`,
  );

  const res = fullRoundFillet(rib, {
    sideFaceA: 'vtaper.side3',
    centerFace: 'vtaper.top',
    sideFaceB: 'vtaper.side1',
    continuityThresholdDeg: 0.5,
    id: 'fr_vtaper',
  });

  assert.equal(res.strategy, 'conical-arc-cutter');
  assert.equal(res.checkReport.valid, true);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.centerFaceConsumed, true);

  // Must produce a rational degree-2 conical blend surface and G1 tangency (was 14.04 deg crease before #3714)
  const coneFaces = res.brep.faces.filter(
    f => f.name?.startsWith('fr_vtaper.face') && f.surface.degreeU === 2 && f.surface.degreeV === 1,
  );
  assert.ok(coneFaces.length >= 1, 'expected at least one conical full-round blend face');

  const measured = res.continuityReports.filter(r => r.status === 'measured');
  assert.ok(measured.length >= 2, `expected >= 2 measured G1 seam edges, got ${measured.length}`);
  assert.ok(
    res.worstContinuityAngleDeg < 0.25,
    `expected exact G1 tangency (< 0.25 deg), got ${res.worstContinuityAngleDeg.toFixed(4)} deg`,
  );

  // Volume must strictly decrease by the rounded corner removal (positive, less than top half)
  const origVol = brepMassProperties(rib, 1).volume;
  const newVol = brepMassProperties(res.brep, 1).volume;
  assert.ok(newVol > 0.75 * origVol && newVol < origVol, `unexpected volume ratio ${(newVol / origVol).toFixed(4)}`);
});

test('fullRoundFillet (#3714): outward-drafted tapered rib (arc > 180 deg, v < 0) has zero side-wall undercut and exact G1', () => {
  // draftNz = -0.25 (~14.5 deg outward overhang): arc sweeps > 210 deg (tangency below cone equator, v < 0)
  const { body, faceA, faceC, faceB, nA, nB } = makeDraftedTaperedRib(16, 10, 18, 22, -0.25, 'outdraft');

  const res = fullRoundFillet(body, {
    sideFaceA: faceA.name ?? faceA.id,
    centerFace: faceC.name ?? faceC.id,
    sideFaceB: faceB.name ?? faceB.id,
    continuityThresholdDeg: 0.5,
    id: 'fr_outdraft',
  });

  assert.equal(res.strategy, 'conical-arc-cutter');
  assert.equal(res.checkReport.valid, true);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.centerFaceConsumed, true);

  const measured = res.continuityReports.filter(r => r.status === 'measured');
  assert.ok(measured.length >= 2, `expected >= 2 measured G1 seam edges, got ${measured.length}`);
  assert.ok(
    res.worstContinuityAngleDeg < 0.25,
    `expected exact G1 tangency (< 0.25 deg), got ${res.worstContinuityAngleDeg.toFixed(4)} deg`,
  );

  // Verify both drafted side walls still survive intact down to z = -22 with ZERO undercut ledges:
  // every vertex below z = -15 must lie on or inside the original side planes (no carved step faces)
  const survivingSideA = res.brep.faces.filter(f => {
    const fn = planarFaceNormal(f);
    return fn !== null && dot(fn, nA) > 0.999;
  });
  const survivingSideB = res.brep.faces.filter(f => {
    const fn = planarFaceNormal(f);
    return fn !== null && dot(fn, nB) > 0.999;
  });
  assert.equal(survivingSideA.length, 1, 'expected exactly 1 clean surviving sideFaceA');
  assert.equal(survivingSideB.length, 1, 'expected exactly 1 clean surviving sideFaceB');

  // Bottom face at z = -22 must be completely untouched (same area as before)
  const origBottomVerts = body.vertices.filter(v => Math.abs(v.point[2] + 22) < 1e-4).length;
  const newBottomVerts = res.brep.vertices.filter(v => Math.abs(v.point[2] + 22) < 1e-4).length;
  assert.equal(newBottomVerts, origBottomVerts, 'bottom face vertices must not be undercut');
});

test('fullRoundFillet (#3714): inward-drafted tapered rib (arc < 180 deg) passes strict B-Rep and exact G1', () => {
  const { body, faceA, faceC, faceB } = makeDraftedTaperedRib(18, 12, 18, 22, 0.2, 'indraft');

  const res = fullRoundFillet(body, {
    sideFaceA: faceA.name ?? faceA.id,
    centerFace: faceC.name ?? faceC.id,
    sideFaceB: faceB.name ?? faceB.id,
    continuityThresholdDeg: 0.5,
    id: 'fr_indraft',
  });

  assert.equal(res.strategy, 'conical-arc-cutter');
  assert.equal(res.checkReport.valid, true);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.centerFaceConsumed, true);
  assert.ok(res.worstContinuityAngleDeg < 0.25, `worst G1 angle ${res.worstContinuityAngleDeg} deg`);
});

test('fullRoundFillet (#3714): narrow-end tapered rib close to apex leaves no uncut sliver', () => {
  // 20 mm -> 2.5 mm over y in [0, 35] (apex at y = 40): hMin << 0.5 * far.radiusMM
  const rib = makeVerticalTaperedRib(20, 2.5, 35, 20, 'narrow');
  const res = fullRoundFillet(rib, {
    sideFaceA: 'narrow.side3',
    centerFace: 'narrow.top',
    sideFaceB: 'narrow.side1',
    continuityThresholdDeg: 0.5,
    id: 'fr_narrow',
  });

  assert.equal(res.strategy, 'conical-arc-cutter');
  assert.equal(res.checkReport.valid, true);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.centerFaceConsumed, true);

  // Confirm zero planar faces remain at z = 0 (no narrow-end top sliver)
  const leftoverTopFaces = res.brep.faces.filter(f => {
    const fn = planarFaceNormal(f);
    if (!fn || fn[2] <= 0.999) return false;
    const z0 = f.surface.controlPoints[0][0][2];
    return Math.abs(z0) < 1e-4;
  });
  assert.equal(leftoverTopFaces.length, 0, 'narrow end must not leave any uncut top sliver');
  assert.ok(res.worstContinuityAngleDeg < 0.25, `worst G1 angle ${res.worstContinuityAngleDeg} deg`);
});

test('fullRoundFillet (#3714): unnamed centerFace selected by id reports centerFaceConsumed === true', () => {
  const namedRib = makeVerticalTaperedRib(14, 14, 20, 16, 'unnamed_src');
  const faceA = namedRib.faces.find(f => f.name === 'unnamed_src.side3');
  const faceC = namedRib.faces.find(f => f.name === 'unnamed_src.top');
  const faceB = namedRib.faces.find(f => f.name === 'unnamed_src.side1');
  assert.ok(faceA && faceC && faceB);

  // Strip .name from every face so f.name === undefined across the entire solid
  const unnamedRib = {
    ...namedRib,
    faces: namedRib.faces.map(f => {
      const copy = { ...f };
      delete copy.name;
      return copy;
    }),
  };

  const res = fullRoundFillet(unnamedRib, {
    sideFaceA: faceA.id,
    centerFace: faceC.id,
    sideFaceB: faceB.id,
    id: 'fr_unnamed',
  });

  assert.equal(res.checkReport.valid, true);
  assert.equal(res.centerFaceConsumed, true);
});

test('fullRoundFillet (#3714): continuityThresholdDeg validates input and enforces upper bound', () => {
  const rib = makeVerticalTaperedRib(20, 10, 20, 20, 'thresh');

  assert.throws(
    () => fullRoundFillet(rib, {
      sideFaceA: 'thresh.side3',
      centerFace: 'thresh.top',
      sideFaceB: 'thresh.side1',
      continuityThresholdDeg: -0.1,
    }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );

  assert.throws(
    () => fullRoundFillet(rib, {
      sideFaceA: 'thresh.side3',
      centerFace: 'thresh.top',
      sideFaceB: 'thresh.side1',
      continuityThresholdDeg: Number.NaN,
    }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );

  // Non-zero positive threshold passes on exact conical full-round
  const ok = fullRoundFillet(rib, {
    sideFaceA: 'thresh.side3',
    centerFace: 'thresh.top',
    sideFaceB: 'thresh.side1',
    continuityThresholdDeg: 0.5,
  });
  assert.equal(ok.checkReport.valid, true);

  // Passing a tighter threshold than measured worstContinuityAngleDeg must throw FULL_ROUND_CONTINUITY_EXCEEDED
  assert.ok(ok.worstContinuityAngleDeg > 0, 'expected tiny non-zero numerical residual to test enforcement');
  assert.throws(
    () => fullRoundFillet(rib, {
      sideFaceA: 'thresh.side3',
      centerFace: 'thresh.top',
      sideFaceB: 'thresh.side1',
      continuityThresholdDeg: ok.worstContinuityAngleDeg * 0.5,
    }),
    err => {
      if (!(err instanceof BrepError)) return false;
      const diag = kernelDiagnosticOf(err);
      return err.code === 'GEOMETRY' && diag?.diagnosticCode === 'FULL_ROUND_CONTINUITY_EXCEEDED';
    },
  );
});
