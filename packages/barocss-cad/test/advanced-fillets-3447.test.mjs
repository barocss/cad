import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CONIC_RHO_MIN,
  CONIC_RHO_MAX,
  BarocssError,
  BrepError,
  analyzeFullRoundFillet,
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  filletEdgesChordWidth,
  filletEdgesConicRho,
  filletEdgesResilient,
  filletSetbackVertexBlend,
  finishBrepEdges,
  fullRoundFillet,
  kernelDiagnosticOf,
  brepMassProperties,
  prismaticFromProfile,
  revolveProfile,
  transformBrep,
} from '../dist/index.js';
import { buildBrokenReferenceDiagnostic } from '../dist/brep/tnp-reference-diagnostics.js';
import { createBoxBrep, createCylinderBrep } from '../dist/api/index.js';

function makeBox(dx, dy, dz, tag = 'box') {
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [dx, 0] },
      { kind: 'line', start: [dx, dy] },
      { kind: 'line', start: [0, dy] },
    ],
    from: 0,
    height: dz,
    tag,
  });
  return brepFromPrismatic(prism, { id: tag });
}

function makeTrapezoidRib(bottomW, topW, height, length, tag = 'trap') {
  const dx = (bottomW - topW) / 2;
  // CCW in XY: bottom edge (0->bottomW, y=0), right drafted side (bottomW->bottomW-dx, y=height),
  // top center face (bottomW-dx->dx, y=height), left drafted side (dx->0, y=0).
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [bottomW, 0] },
      { kind: 'line', start: [bottomW - dx, height] },
      { kind: 'line', start: [dx, height] },
    ],
    from: 0,
    height: length,
    tag,
  });
  return brepFromPrismatic(prism, { id: tag });
}

function makeObliquePrism(angleDeg, width, depth, height, tag = 'oblique') {
  const rad = (angleDeg * Math.PI) / 180;
  const shift = depth / Math.tan(rad);
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [width, 0] },
      { kind: 'line', start: [width + shift, depth] },
      { kind: 'line', start: [shift, depth] },
    ],
    from: 0,
    height,
    tag,
  });
  return brepFromPrismatic(prism, { id: tag });
}

function edgesMeetingAtCorner(brep, cornerPt, tol = 1e-4) {
  const v = brep.vertices.find(
    vx => Math.hypot(vx.point[0] - cornerPt[0], vx.point[1] - cornerPt[1], vx.point[2] - cornerPt[2]) < tol,
  );
  assert.ok(v, `expected vertex near (${cornerPt.join(', ')})`);
  return brep.edges.filter(e => e.vertices.includes(v.id)).map(e => e.name);
}

// ============================================================================
// Pillar 1: Full-Round (3-Face) Fillet
// ============================================================================

test('fullRoundFillet: parallel-wall rib consumes centerFace with exact semi-cylindrical volume and G1 continuity', () => {
  // X width = 10, Y length = 24, Z height = 20
  // side3 (x=0), top (z=20), side1 (x=10)
  const rib = makeBox(10, 24, 20, 'rib');
  const analysis = analyzeFullRoundFillet(rib, {
    sideFaceA: 'rib.side3',
    centerFace: 'rib.top',
    sideFaceB: 'rib.side1',
  });
  assert.equal(analysis.feasible, true);
  assert.equal(analysis.isParallelSides, true);
  assert.equal(analysis.isConstantRadius, true);
  assert.ok(Math.abs(analysis.minRadiusMM - 5) < 1e-6);
  assert.ok(Math.abs(analysis.maxRadiusMM - 5) < 1e-6);

  const res = fullRoundFillet(rib, {
    sideFaceA: 'rib.side3',
    centerFace: 'rib.top',
    sideFaceB: 'rib.side1',
    id: 'fr_rib',
  });
  assert.equal(res.strategy, 'constant-arc-cutter');
  assert.equal(res.checkReport.valid, true);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.centerFaceConsumed, true);

  // Exact expected volume: 10*24*20 - 24 * (10*5 - 0.5*pi*25) = 24 * (150 + 12.5*pi)
  const expectedVol = 10 * 24 * 20 - 24 * (10 * 5 - 0.5 * Math.PI * 25);
  const actualVol = brepMassProperties(res.brep, 1).volume;
  assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 1e-4, `volume ${actualVol} vs expected ${expectedVol}`);

  // G1 continuity at blend boundary edges
  const measured = res.continuityReports.filter(r => r.status === 'measured');
  assert.ok(measured.length > 0, 'expected measured continuity edges');
  assert.ok(res.worstContinuityAngleDeg < 0.5, `worst G1 angle ${res.worstContinuityAngleDeg} deg`);
});

test('fullRoundFillet: thin plate edge full-round (4x30x18)', () => {
  const plate = makeBox(4, 30, 18, 'plate');
  const res = fullRoundFillet(plate, {
    sideFaceA: 'plate.side3',
    centerFace: 'plate.top',
    sideFaceB: 'plate.side1',
    id: 'fr_plate',
  });
  assert.equal(res.checkReport.valid, true);
  assert.equal(res.centerFaceConsumed, true);
  assert.ok(Math.abs(res.analysis.minRadiusMM - 2) < 1e-6);
  const expectedVol = 4 * 30 * 18 - 30 * (4 * 2 - 0.5 * Math.PI * 4);
  const actualVol = brepMassProperties(res.brep, 1).volume;
  assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 1e-4);
});

test('fullRoundFillet: drafted/tapered symmetric rib solves exact trapezoid incircle and consumes top face', () => {
  // side1 = right drafted wall, side2 = top center face, side3 = left drafted wall
  const trap = makeTrapezoidRib(16, 8, 18, 20, 'trap');
  const analysis = analyzeFullRoundFillet(trap, {
    sideFaceA: 'trap.side3',
    centerFace: 'trap.side2',
    sideFaceB: 'trap.side1',
  });
  assert.equal(analysis.feasible, true);
  assert.equal(analysis.isParallelSides, false);
  assert.equal(analysis.isConstantRadius, true);
  assert.ok(analysis.minRadiusMM > 4.0, `drafted trapezoid incircle radius ${analysis.minRadiusMM} should exceed W/2=4`);

  const res = fullRoundFillet(trap, {
    sideFaceA: 'trap.side3',
    centerFace: 'trap.side2',
    sideFaceB: 'trap.side1',
    id: 'fr_trap',
  });
  assert.equal(res.checkReport.valid, true);
  assert.equal(res.centerFaceConsumed, true);
  assert.ok(res.worstContinuityAngleDeg < 0.5);
});

test('fullRoundFillet: refuses non-adjacent, duplicate, missing, and too-short side faces with structured diagnostics', () => {
  const box = makeBox(10, 20, 20, 'b');

  // Non-adjacent (bottom does not touch top)
  const nonAdj = analyzeFullRoundFillet(box, { sideFaceA: 'b.side3', centerFace: 'b.top', sideFaceB: 'b.bottom' });
  assert.equal(nonAdj.feasible, false);
  assert.throws(
    () => fullRoundFillet(box, { sideFaceA: 'b.side3', centerFace: 'b.top', sideFaceB: 'b.bottom' }),
    err => err instanceof BrepError && kernelDiagnosticOf(err)?.diagnosticCode === 'FULL_ROUND_UNSUPPORTED',
  );

  // Missing face
  const missing = analyzeFullRoundFillet(box, { sideFaceA: 'b.nope', centerFace: 'b.top', sideFaceB: 'b.side1' });
  assert.equal(missing.feasible, false);

  // Duplicate face
  const dup = analyzeFullRoundFillet(box, { sideFaceA: 'b.side1', centerFace: 'b.top', sideFaceB: 'b.side1' });
  assert.equal(dup.feasible, false);

  // Side face too short (width 20 -> R=10, but height is only 6)
  const flat = makeBox(20, 20, 6, 'flat');
  const tooShort = analyzeFullRoundFillet(flat, { sideFaceA: 'flat.side3', centerFace: 'flat.top', sideFaceB: 'flat.side1' });
  assert.equal(tooShort.feasible, false);
  assert.match(tooShort.reason ?? '', /exceeds side face height/);
});

// ============================================================================
// Pillar 2: Hold-Line / Chord-Width & Conic-Rho (ρ ∈ [0.05, 0.95]) Fillets
// ============================================================================

test('filletEdgesChordWidth: constant chord width on 90-degree edge computes exact R = w / sqrt(2)', () => {
  const box = makeBox(20, 20, 20, 'cw');
  const edge = box.edges.find(e => e.name === 'cw.side0|cw.top')?.name;
  assert.ok(edge);

  const chordWidth = 4;
  const res = filletEdgesChordWidth(box, [edge], chordWidth, { id: 'cw_fillet', samplesPerEdge: 5 });
  assert.equal(res.checkReport.valid, true);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  const expectedR = chordWidth / Math.SQRT2;
  assert.ok(Math.abs(res.minRadiusMM - expectedR) < 1e-4, `minR=${res.minRadiusMM} vs ${expectedR}`);
  assert.ok(Math.abs(res.maxRadiusMM - expectedR) < 1e-4, `maxR=${res.maxRadiusMM} vs ${expectedR}`);
  assert.equal(res.stationCount, 5);
  assert.ok(res.worstContinuityAngleDeg < 1.0);
});

test('filletEdgesChordWidth: oblique 60-degree vs 120-degree edges adapt radius to preserve constant chord width', () => {
  const oblique = makeObliquePrism(60, 24, 20, 20, 'ob');
  const verticalEdges = oblique.edges.filter(e => e.name?.includes('ob.side') && !e.name.includes('top') && !e.name.includes('bottom'));
  assert.equal(verticalEdges.length, 4);

  const chordWidth = 3;
  // Side0|side3 is acute (60 deg interior), side0|side1 is obtuse (120 deg interior)
  const acuteEdge = oblique.edges.find(e => e.name === 'ob.side0|ob.side3')?.name;
  const obtuseEdge = oblique.edges.find(e => e.name === 'ob.side0|ob.side1')?.name;
  assert.ok(acuteEdge && obtuseEdge);

  const resAcute = filletEdgesChordWidth(oblique, [acuteEdge], chordWidth, { id: 'cw_acute' });
  const resObtuse = filletEdgesChordWidth(oblique, [obtuseEdge], chordWidth, { id: 'cw_obtuse' });
  assert.equal(resAcute.checkReport.valid, true);
  assert.equal(resObtuse.checkReport.valid, true);
  // For same chord width, obtuse corner (120°) needs a LARGER rolling-ball radius than acute corner (60°)
  assert.ok(resObtuse.maxRadiusMM > resAcute.maxRadiusMM * 1.4, `obtuse R=${resObtuse.maxRadiusMM} vs acute R=${resAcute.maxRadiusMM}`);
});

test('filletEdgesChordWidth: combines chord width with conic-rho section profile', () => {
  const box = makeBox(20, 20, 20, 'cwc');
  const edge = box.edges.find(e => e.name === 'cwc.side0|cwc.top')?.name;
  assert.ok(edge);

  const res = filletEdgesChordWidth(box, [edge], 4, { id: 'cwc_f', conicRho: 0.65 });
  assert.equal(res.checkReport.valid, true);
  assert.equal(res.conicRho, 0.65);
  assert.equal(res.conicKind, 'hyperbolic');
  assert.ok(res.worstContinuityAngleDeg < 1.0);
});

test('filletEdgesConicRho: elliptic (0.25), parabolic (0.5), and hyperbolic (0.75, 0.85) sections pass strict B-Rep and order volumes monotonically', () => {
  const box = makeBox(20, 20, 20, 'cr');
  const edge = box.edges.find(e => e.name === 'cr.side0|cr.top')?.name;
  assert.ok(edge);

  const rElliptic = filletEdgesConicRho(box, [edge], 3, 0.25, { id: 'cr_25' });
  const rParabolic = filletEdgesConicRho(box, [edge], 3, 0.5, { id: 'cr_50' });
  const rHyper75 = filletEdgesConicRho(box, [edge], 3, 0.75, { id: 'cr_75' });
  const rHyper85 = filletEdgesConicRho(box, [edge], 3, 0.85, { id: 'cr_85' });

  assert.equal(rElliptic.conicKind, 'elliptic');
  assert.equal(rParabolic.conicKind, 'parabolic');
  assert.equal(rHyper75.conicKind, 'hyperbolic');
  assert.equal(rHyper85.conicKind, 'hyperbolic');

  for (const r of [rElliptic, rParabolic, rHyper75, rHyper85]) {
    assert.equal(r.checkReport.valid, true);
    assert.equal(checkBrep(r.brep, { strict: true }).valid, true);
    assert.ok(r.worstContinuityAngleDeg < 1.0, `rho=${r.rho} worst G1 angle ${r.worstContinuityAngleDeg}`);
  }

  const v25 = brepMassProperties(rElliptic.brep, 1).volume;
  const v50 = brepMassProperties(rParabolic.brep, 1).volume;
  const v75 = brepMassProperties(rHyper75.brep, 1).volume;
  const v85 = brepMassProperties(rHyper85.brep, 1).volume;
  // Larger rho pushes the conic shoulder closer to the original sharp corner, removing less material
  assert.ok(v85 > v75 && v75 > v50 && v50 > v25, `expected monotonic volumes: v25=${v25}, v50=${v50}, v75=${v75}, v85=${v85}`);
});

test('filletEdgesConicRho: refuses rho outside [0.05, 0.95] with INVALID_CONIC_RHO diagnostic', () => {
  assert.equal(CONIC_RHO_MIN, 0.05);
  assert.equal(CONIC_RHO_MAX, 0.95);
  const box = makeBox(20, 20, 20, 'cr_bad');
  const edge = box.edges.find(e => e.name === 'cr_bad.side0|cr_bad.top')?.name;
  assert.ok(edge);

  for (const badRho of [0.01, 0.049, 0.951, 1.0, -0.2, Number.NaN]) {
    assert.throws(
      () => filletEdgesConicRho(box, [edge], 2, badRho),
      err => err instanceof BrepError && kernelDiagnosticOf(err)?.diagnosticCode === 'INVALID_CONIC_RHO',
    );
  }
});

// ============================================================================
// Pillar 3: Setback Multi-Edge Vertex Blends
// ============================================================================

test('filletSetbackVertexBlend: 3-edge equal-radius corner with setbackFactor passes strict B-Rep and G1 audit', () => {
  const box = makeBox(30, 30, 30, 'sb1');
  const cornerEdges = edgesMeetingAtCorner(box, [0, 0, 30]);
  assert.equal(cornerEdges.length, 3);

  const res = filletSetbackVertexBlend(box, cornerEdges, 3, {
    id: 'sb_eq',
    setbackFactor: 1.5,
  });
  assert.equal(res.checkReport.valid, true);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.cornerAudit.valid, true);
  assert.ok(res.cornerAudit.corners.length >= 1);
  assert.ok(res.cornerAudit.worstNormalDevDeg <= 2.0);
});

test('filletSetbackVertexBlend: 3-edge unequal radii corner produces valid G1 setback patch', () => {
  const box = makeBox(30, 30, 30, 'sb2');
  const cornerEdges = edgesMeetingAtCorner(box, [30, 30, 30]);
  assert.equal(cornerEdges.length, 3);

  const res = filletSetbackVertexBlend(box, cornerEdges, 4, {
    id: 'sb_uneq',
    edgeRadii: {
      [cornerEdges[0]]: 2,
      [cornerEdges[1]]: 3,
      [cornerEdges[2]]: 4,
    },
  });
  assert.equal(res.checkReport.valid, true);
  assert.equal(res.cornerAudit.valid, true);
  assert.ok(res.cornerAudit.corners.length >= 1);
  assert.ok(res.cornerAudit.worstNormalDevDeg <= 2.0);
});

test('filletSetbackVertexBlend: 3-edge explicit per-edge setbacks produce valid G1 setback patch', () => {
  const box = makeBox(30, 30, 30, 'sb3');
  const cornerEdges = edgesMeetingAtCorner(box, [0, 30, 30]);
  assert.equal(cornerEdges.length, 3);

  const res = filletSetbackVertexBlend(box, cornerEdges, 3, {
    id: 'sb_dist',
    edgeSetbacks: {
      [cornerEdges[0]]: 5,
      [cornerEdges[1]]: 6,
      [cornerEdges[2]]: 7,
    },
  });
  assert.equal(res.checkReport.valid, true);
  assert.equal(res.cornerAudit.valid, true);
  assert.ok(res.cornerAudit.corners.length >= 1);
  assert.ok(res.cornerAudit.worstNormalDevDeg <= 2.0);
});

test('filletSetbackVertexBlend: refuses fewer than 3 edges or non-positive radius', () => {
  const box = makeBox(20, 20, 20, 'sb_bad');
  const cornerEdges = edgesMeetingAtCorner(box, [0, 0, 20]);
  assert.throws(
    () => filletSetbackVertexBlend(box, cornerEdges.slice(0, 2), 2),
    err => err instanceof BrepError,
  );
  assert.throws(
    () => filletSetbackVertexBlend(box, cornerEdges, 0),
    err => err instanceof BrepError,
  );
});

test('#5102: filletEdgesConicRho / finishBrepEdges reject malformed options.radii and non-string edgeNames with structured BarocssError INPUT / INVALID_INPUT', () => {
  const box = createBoxBrep(36, 30, 22, { id: 'b' });
  const topEdge = box.edges.find(e => {
    const v0 = box.vertices.find(v => v.id === e.vertices[0]);
    const v1 = box.vertices.find(v => v.id === e.vertices[1]);
    return v0.point[2] === 22 && v1.point[2] === 22;
  });
  assert.ok(topEdge);
  const isInvalidInput = e =>
    e instanceof BarocssError
    && e instanceof BrepError
    && e.code === 'INPUT'
    && e.details?.diagnostic?.diagnosticCode === 'INVALID_INPUT';

  const badRadiiCases = [
    [{ t: 0.5, radius: 3.6 }],
    [{ at: undefined, radius: 3.6 }],
    [{ at: [NaN, 0, 0], radius: 3.6 }],
    [{ at: [Infinity, 0, 22], radius: 3.6 }],
    [{ at: [0, 0], radius: 3.6 }],
    [{ at: [0, 0, 22], radius: -1 }],
    [{ at: [0, 0, 22], radius: 0 }],
    [{ at: [0, 0, 22], radius: NaN }],
    [null],
    [],
  ];
  for (const radii of badRadiiCases) {
    assert.throws(() => filletEdgesConicRho(box, [topEdge.id], 3.0, 0.75, { radii }), isInvalidInput, `filletEdgesConicRho bad radii: ${JSON.stringify(radii)}`);
    assert.throws(() => finishBrepEdges(box, [topEdge.id], 3.0, 'fillet', 'f', { radii }), isInvalidInput, `finishBrepEdges bad radii: ${JSON.stringify(radii)}`);
  }

  const badEdgeNamesCases = [
    [undefined],
    [null],
    [123],
    [''],
    ['   '],
    [topEdge.id, undefined],
  ];
  for (const edgeNames of badEdgeNamesCases) {
    assert.throws(() => filletEdgesConicRho(box, edgeNames, 2.0, 0.5), isInvalidInput, `filletEdgesConicRho bad edgeNames: ${JSON.stringify(edgeNames)}`);
    assert.throws(() => finishBrepEdges(box, edgeNames, 2.0, 'fillet', 'f'), isInvalidInput, `finishBrepEdges bad edgeNames: ${JSON.stringify(edgeNames)}`);
    assert.throws(() => filletEdgesChordWidth(box, edgeNames, 2.0), isInvalidInput, `filletEdgesChordWidth bad edgeNames: ${JSON.stringify(edgeNames)}`);
  }
  assert.throws(() => filletSetbackVertexBlend(box, [topEdge.id, undefined, topEdge.id], 2.0), isInvalidInput);

  for (const badId of [undefined, null, 123]) {
    const diag = buildBrokenReferenceDiagnostic(box, 'edge', badId, { featureKind: 'fillet' });
    assert.equal(diag.diagnosticCode, 'TNP_BROKEN_REFERENCE');
    assert.equal(typeof diag.entityIds[0], 'string');
  }
});

test('#5123: filletEdgesResilient on cyl ∪ rot(torus) ∪ rot(revolve) stitches strictly manifold without STITCH_OPEN_EDGE (seed 25018)', () => {
  const mulberry = (a) => () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng = mulberry(25018);
  const v = Array.from({ length: 40 }, () => rng());
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const axisAngleMat = (axis, ang) => {
    const l = Math.hypot(axis[0], axis[1], axis[2]) || 1;
    const x = axis[0] / l, y = axis[1] / l, z = axis[2] / l;
    const c = Math.cos(ang), s = Math.sin(ang), t = 1 - c;
    return [
      t * x * x + c, t * x * y - s * z, t * x * z + s * y,
      t * x * y + s * z, t * y * y + c, t * y * z - s * x,
      t * x * z - s * y, t * y * z + s * x, t * z * z + c,
    ];
  };
  const h0 = 10 + v[5] * 14;
  const cyl = transformBrep(createCylinderBrep(3 + v[4] * 6, h0, { id: 's25018_p0' }), {
    matrix: I,
    offset: [(v[1] - 0.5) * 12, (v[2] - 0.5) * 12, (v[3] - 0.5) * 8 - h0 / 2],
  });
  const R = 6 + v[11] * 6, r = 1.8 + v[12] * 2.5;
  const tor = transformBrep(revolveProfile({
    id: 's25018_p1',
    profile: [
      { kind: 'arc', start: [R - r, 0], center: [R, 0], direction: 'ccw' },
      { kind: 'arc', start: [R + r, 0], center: [R, 0], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }), { matrix: I, offset: [(v[8] - 0.5) * 12, (v[9] - 0.5) * 12, (v[10] - 0.5) * 8] });
  const torRot = transformBrep(tor, { matrix: axisAngleMat([v[15] - 0.5, v[16] - 0.5, v[17] - 0.5], (v[18] - 0.5) * Math.PI), offset: [0, 0, 0] }, '_r');
  const r1 = 5 + v[23] * 5, r2 = 3 + v[24] * 4, hr = 10 + v[25] * 10;
  const rev = transformBrep(revolveProfile({
    id: 's25018_p2',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [r1, 0] },
      { kind: 'line', start: [r2, hr * 0.6] },
      { kind: 'line', start: [r1 * 0.7, hr] },
      { kind: 'line', start: [0, hr] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }), { matrix: I, offset: [(v[20] - 0.5) * 12, (v[21] - 0.5) * 12, (v[22] - 0.5) * 8] });
  const revRot = transformBrep(rev, { matrix: axisAngleMat([v[28] - 0.5, v[29] - 0.5, v[30] - 0.5], (v[31] - 0.5) * Math.PI), offset: [0, 0, 0] }, '_r');

  const u1 = booleanAnalytic(cyl, torRot, 'union', { id: 's25018_u1' });
  const u2 = booleanAnalytic(u1, revRot, 'union', { id: 's25018_u2' });
  const preChk = checkBrep(u2, { strict: true });
  assert.equal(preChk.valid, true, `#5123 pre-fillet strict check failed: ${preChk.issues.join('; ')}`);
  const preVol = brepMassProperties(u2, 1, { quadratureSegments: 32 }).volume;

  const res = filletEdgesResilient(u2, [u2.edges[0].name], 0.35);
  const postChk = checkBrep(res.brep, { strict: true });
  assert.equal(postChk.valid, true, `#5123 post-fillet strict check failed: ${postChk.issues.join('; ')}`);
  assert.equal(postChk.counts.bodies, 1, '#5123 post-fillet bodies');
  assert.equal(postChk.counts.shells, 1, '#5123 post-fillet shells');
  const postVol = brepMassProperties(res.brep, 1, { quadratureSegments: 32 }).volume;
  assert.ok(postVol > 0 && postVol < preVol, `#5123 convex rim fillet must reduce volume: ${postVol} vs ${preVol}`);
});

test('#5132: filletEdgesResilient on cyl − sphere ∪ cone − circ_pat stitches strictly manifold without STITCH_SAME_SENSE_EDGE (seed 26763)', () => {
  const mulberry = (a) => () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng = mulberry(26763);
  const v = Array.from({ length: 40 }, () => rng());
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const h0 = 10 + v[5] * 14;
  const cyl = transformBrep(createCylinderBrep(3 + v[4] * 6, h0, { id: 's26763_p0' }), {
    matrix: I,
    offset: [(v[1] - 0.5) * 12, (v[2] - 0.5) * 12, (v[3] - 0.5) * 8 - h0 / 2],
  });
  const rs = 5 + v[11] * 6;
  const sph = transformBrep(revolveProfile({
    id: 's26763_p1',
    profile: [
      { kind: 'arc', start: [0, -rs], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, rs] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }), { matrix: I, offset: [(v[8] - 0.5) * 12, (v[9] - 0.5) * 12, (v[10] - 0.5) * 8] });
  const rb = 5 + v[19] * 6, rt = 1 + v[20] * 3, h2 = 10 + v[21] * 12;
  const cone = transformBrep(revolveProfile({
    id: 's26763_p2',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [rb, 0] },
      { kind: 'line', start: [rt, h2] },
      { kind: 'line', start: [0, h2] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }), { matrix: I, offset: [(v[16] - 0.5) * 12, (v[17] - 0.5) * 12, (v[18] - 0.5) * 8] });

  let cur = booleanAnalytic(booleanAnalytic(cyl, sph, 'difference', { id: 's26763_d1' }), cone, 'union', { id: 's26763_u2' });
  const patCount = 3 + Math.floor(v[24] * 3);
  const patRad = 7 + v[25] * 5;
  const patHoleR = 1.5 + v[26] * 1.5;
  for (let k = 0; k < patCount; k++) {
    const a = (k * 2 * Math.PI) / patCount;
    const hole = createCylinderBrep(patHoleR, 40, { id: `s26763_cp${k}`, center: [patRad * Math.cos(a), patRad * Math.sin(a), -20] });
    cur = booleanAnalytic(cur, hole, 'difference', { id: `s26763_c${k}` });
  }
  const preChk = checkBrep(cur, { strict: true });
  assert.equal(preChk.valid, true, `#5132 pre-fillet strict check failed: ${preChk.issues.join('; ')}`);
  const preVol = brepMassProperties(cur, 1, { quadratureSegments: 32 }).volume;

  const res = filletEdgesResilient(cur, [cur.edges[0].name], 0.35);
  const postChk = checkBrep(res.brep, { strict: true });
  assert.equal(postChk.valid, true, `#5132 post-fillet strict check failed: ${postChk.issues.join('; ')}`);
  assert.equal(postChk.counts.bodies, 1, '#5132 post-fillet bodies');
  assert.equal(postChk.counts.shells, 1, '#5132 post-fillet shells');
  const postVol = brepMassProperties(res.brep, 1, { quadratureSegments: 32 }).volume;
  assert.ok(postVol > 0 && postVol < preVol, `#5132 convex rim fillet must reduce volume: ${postVol} vs ${preVol}`);
});

test('#5097: filletEdgesResilient on box minus tilted cylinder unioned with eccentric cylinder boss produces strict manifold solids without 1-use STITCH_OPEN_EDGE (seeds 30037, 30091, 30007, 30103)', () => {
  const mulberry32 = (seed) => {
    let a = seed >>> 0;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const rotMat = (rx, ry, rz) => {
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cz = Math.cos(rz), sz = Math.sin(rz);
    return [
      cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
      sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
      -sy, cy * sx, cy * cx,
    ];
  };
  const makeNamedBox = (cx, cy, cz, dx, dy, dz, tag) => {
    const x0 = cx - dx * 0.5, x1 = cx + dx * 0.5;
    const y0 = cy - dy * 0.5, y1 = cy + dy * 0.5;
    const z0 = cz - dz * 0.5;
    return brepFromPrismatic(
      prismaticFromProfile({
        outer: [
          { kind: 'line', start: [x0, y0] },
          { kind: 'line', start: [x1, y0] },
          { kind: 'line', start: [x1, y1] },
          { kind: 'line', start: [x0, y1] },
        ],
        from: z0,
        height: dz,
        tag,
      }),
      { id: tag },
    );
  };
  const ensureNames = (b, prefix = 'b') => {
    const faces = b.faces.map((f, i) => (f.name ? f : { ...f, name: `${prefix}.face${i}` }));
    const faceById = new Map(faces.map(f => [f.id, f]));
    const loopFace = new Map(b.loops.map(l => [l.id, l.face]));
    const edgeFaces = new Map();
    for (const co of b.coedges) {
      const fn = faceById.get(loopFace.get(co.loop))?.name;
      if (!fn) continue;
      const arr = edgeFaces.get(co.edge) ?? [];
      if (!arr.includes(fn)) arr.push(fn);
      edgeFaces.set(co.edge, arr);
    }
    const seen = new Map();
    const edges = b.edges.map((e, i) => {
      if (e.name) return e;
      const fns = (edgeFaces.get(e.id) ?? []).sort();
      const base = fns.length === 2 ? `${fns[0]}|${fns[1]}` : `${prefix}.edge${i}`;
      const cnt = (seen.get(base) ?? 0) + 1;
      seen.set(base, cnt);
      return { ...e, name: cnt === 1 ? base : `${base}#${cnt}` };
    });
    return { ...b, faces, edges };
  };

  for (const seed of [30037, 30091, 30007, 30103]) {
    const rng = mulberry32(seed);
    const box = makeNamedBox(0, 0, 12, 46 + rng() * 14, 36 + rng() * 12, 24, `s${seed}_blk`);
    const c1 = transformBrep(createCylinderBrep(4 + rng() * 3, 38, { id: `s${seed}_c1` }), {
      matrix: rotMat((rng() - 0.5) * 0.18, (rng() - 0.5) * 0.18, (rng() - 0.5) * 0.25),
      offset: [(rng() - 0.5) * 6, (rng() - 0.5) * 6, -4],
    });
    const c2 = createCylinderBrep(5.5 + rng() * 3, 32, {
      center: [(rng() - 0.5) * 7, (rng() - 0.5) * 7, -2],
      id: `s${seed}_c2`,
    });
    const b1 = ensureNames(booleanAnalytic(box, c1, 'difference', { id: `s${seed}_d0` }), `s${seed}_d0`);
    const body = ensureNames(booleanAnalytic(b1, c2, 'union', { id: `s${seed}_u1` }), `s${seed}_u1`);
    const preChk = checkBrep(body, { strict: true });
    assert.equal(preChk.valid, true, `#5097 seed=${seed} pre-fillet strict check failed: ${preChk.issues.join('; ')}`);

    const interEdges = body.edges.filter((e) => {
      const n = e.name ?? '';
      if (!n.includes('|')) return false;
      const [lhs, rhs] = n.split('|');
      return lhs.split('.')[0] !== rhs.split('.')[0];
    });
    const target = interEdges[Math.floor(rng() * interEdges.length)];
    const radius = 0.8 + rng() * 1.1;

    if (seed === 30037) {
      // Seed 30037 target edge genuinely runs off its adjacent face near z=24; verify clean structured refusal
      // (never a 1-use STITCH_OPEN_EDGE) and verify top rim edge succeeds strictly.
      assert.throws(
        () => filletEdgesResilient(body, [target.name], radius, { id: `s${seed}_fil` }),
        (err) => err instanceof BrepError && /PARAMETER:\s*\[CONTACT_LEAVES_FACE\]/.test(err.message),
        `#5097 seed=${seed} must emit structured CONTACT_LEAVES_FACE refusal`,
      );
      const topEdge = interEdges.find((e) => (e.name ?? '').includes('blk.top'));
      assert.ok(topEdge, '#5097 seed=30037 should have a blk.top intersection edge');
      const topRes = filletEdgesResilient(body, [topEdge.name], radius, { id: `s${seed}_top_fil` });
      const topChk = checkBrep(topRes.brep, { strict: true });
      assert.equal(topChk.valid, true, `#5097 seed=30037 top fillet invalid: ${topChk.issues.join('; ')}`);
      assert.equal(topChk.counts.bodies, 1);
      continue;
    }

    const res = filletEdgesResilient(body, [target.name], radius, { id: `s${seed}_fil` });
    const postChk = checkBrep(res.brep, { strict: true });
    assert.equal(postChk.valid, true, `#5097 seed=${seed} post-fillet invalid: ${postChk.issues.join('; ')}`);
    assert.equal(postChk.counts.bodies, 1, `#5097 seed=${seed} post-fillet bodies`);
    assert.equal(postChk.counts.shells, 1, `#5097 seed=${seed} post-fillet shells`);
    assert.ok(res.volumeAfterMM3 > 0 && Number.isFinite(res.volumeAfterMM3), `#5097 seed=${seed} positive volume`);
  }
});
