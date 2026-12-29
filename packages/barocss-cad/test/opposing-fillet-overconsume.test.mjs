import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStep,
  finishBrepEdges,
  importStep,
  kernelDiagnosticOf,
  outputOf,
  prismaticFromProfile,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

const rect = (x0, y0, x1, y1) => [
  { kind: 'line', start: [x0, y0] },
  { kind: 'line', start: [x1, y0] },
  { kind: 'line', start: [x1, y1] },
  { kind: 'line', start: [x0, y1] },
];

const boxDoc = (w, d, h, edges, radius, extra = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features: [
    { id: 's', kind: 'sketch', profile: 'loop', segments: rect(0, 0, w, d) },
    { id: 'b', kind: 'extrude', sketch: 's', height: h },
    { id: 'f', kind: 'fillet', target: 'b', edges, radius, ...extra },
  ],
});

const polygonDoc = (segments, h, edges, radius) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features: [
    { id: 's', kind: 'sketch', profile: 'loop', segments },
    { id: 'b', kind: 'extrude', sketch: 's', height: h },
    { id: 'f', kind: 'fillet', target: 'b', edges, radius },
  ],
});

function maxZ(brep) {
  let max = -Infinity;
  for (const v of brep.vertices) {
    if (v.point[2] > max) max = v.point[2];
  }
  return max;
}

function isWatertight(brep) {
  const m = tessellateBrep(brep, { segmentsPerQuarter: 16 });
  const p = m.positions;
  const ix = m.indices;
  const he = new Map();
  const key = (i) => `${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]}`;
  for (let t = 0; t < ix.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const s = `${key(ix[t + e])}>${key(ix[t + ((e + 1) % 3)])}`;
      he.set(s, (he.get(s) ?? 0) + 1);
    }
  }
  return [...he].every(([s, n]) => {
    const [x, y] = s.split('>');
    return he.get(`${y}>${x}`) === n;
  });
}

function assertRefusedExceedsFace(fn, expectedMeasured, expectedLimit, expectedEntities) {
  let caught;
  assert.throws(fn, (err) => {
    caught = err;
    return true;
  });
  const diag = kernelDiagnosticOf(caught);
  assert.ok(diag, `expected KernelDiagnostic on error: ${caught?.message}`);
  assert.equal(diag.diagnosticCode, 'RADIUS_EXCEEDS_FACE');
  assert.equal(diag.unit, 'mm');
  assert.ok(Math.abs(diag.measured - expectedMeasured) <= 1e-6, `measured ${diag.measured} !== ${expectedMeasured}`);
  assert.ok(Math.abs(diag.limit - expectedLimit) <= 1e-4, `limit ${diag.limit} !== ${expectedLimit}`);
  for (const entity of expectedEntities) {
    assert.ok(diag.entityIds?.includes(entity), `expected entityId ${entity} in ${JSON.stringify(diag.entityIds)}`);
  }
}

test('Issue #1199: 20mm box opposing top edges preserve top at R=9.9 and tangent at R=10.0, refuse R=10.1..25 cleanly', () => {
  const opp = ['b.side0|b.top', 'b.side2|b.top'];

  const pass99 = evaluateCadPart(boxDoc(20, 20, 20, opp, 9.9)).outputs[0].brep;
  assert.equal(checkBrep(pass99, { strict: true }).valid, true);
  assert.equal(isWatertight(pass99), true);
  assert.ok(pass99.faces.some((f) => f.name === 'b.top'), 'R=9.9 should preserve shared top face');
  assert.ok(Math.abs(maxZ(pass99) - 20) < 1e-6, `R=9.9 maxZ should remain 20 (got ${maxZ(pass99)})`);

  const pass100 = evaluateCadPart(boxDoc(20, 20, 20, opp, 10.0)).outputs[0].brep;
  assert.equal(checkBrep(pass100, { strict: true }).valid, true);
  assert.equal(isWatertight(pass100), true);
  assert.ok(Math.abs(maxZ(pass100) - 20) < 1e-6, `R=10.0 tangent maxZ should remain 20 (got ${maxZ(pass100)})`);

  for (const r of [10.1, 12, 15, 19, 20, 25]) {
    assertRefusedExceedsFace(() => evaluateCadPart(boxDoc(20, 20, 20, opp, r)), r, 10, ['b.side0|b.top', 'b.side2|b.top', 'b.top']);
  }
});

test('Issue #1199: 4-edge and 3-edge top perimeter fillets refuse when opposing span is exceeded and pass within limit', () => {
  const fourTop = ['b.side0|b.top', 'b.side1|b.top', 'b.side2|b.top', 'b.side3|b.top'];
  const threeTop = ['b.side0|b.top', 'b.side1|b.top', 'b.side2|b.top'];

  const pass4 = evaluateCadPart(boxDoc(20, 20, 20, fourTop, 9.9)).outputs[0].brep;
  assert.equal(checkBrep(pass4, { strict: true }).valid, true);
  assert.ok(pass4.faces.some((f) => f.name === 'b.top'));
  assert.ok(Math.abs(maxZ(pass4) - 20) < 1e-6);

  const tangent4 = evaluateCadPart(boxDoc(20, 20, 20, fourTop, 10.0)).outputs[0].brep;
  assert.equal(checkBrep(tangent4, { strict: true }).valid, true);
  assert.equal(isWatertight(tangent4), true);
  assert.ok(Math.abs(maxZ(tangent4) - 20) < 1e-6);
  const vol4 = brepMassProperties(tangent4, 1, { segmentsPerQuarter: 32 }).volume;
  assert.ok(Math.abs(vol4 - 20000 / 3) < 1e-2, `cross-vault R=10 volume ${vol4} should match 20000/3`);

  for (const r of [10.1, 12]) {
    assertRefusedExceedsFace(() => evaluateCadPart(boxDoc(20, 20, 20, fourTop, r)), r, 10, ['b.side0|b.top', 'b.side2|b.top', 'b.top']);
    assertRefusedExceedsFace(() => evaluateCadPart(boxDoc(20, 20, 20, threeTop, r)), r, 10, ['b.side0|b.top', 'b.side2|b.top', 'b.top']);
  }
});

test('Issue #1199: asymmetric cuboid, thin plate, section shapes (conic/g2), and non-competing adjacent edges behave accurately', () => {
  assertRefusedExceedsFace(
    () => evaluateCadPart(boxDoc(40, 20, 20, ['b.side0|b.top', 'b.side2|b.top'], 12)),
    12,
    10,
    ['b.side0|b.top', 'b.side2|b.top', 'b.top'],
  );

  const longPass = evaluateCadPart(boxDoc(40, 20, 20, ['b.side1|b.top', 'b.side3|b.top'], 12)).outputs[0].brep;
  assert.equal(checkBrep(longPass, { strict: true }).valid, true);
  assert.ok(longPass.faces.some((f) => f.name === 'b.top'));

  assertRefusedExceedsFace(
    () => evaluateCadPart(boxDoc(20, 20, 5, ['b.side0|b.top', 'b.side2|b.top'], 12)),
    12,
    5,
    ['b.side0|b.top'],
  );

  const adjPass = evaluateCadPart(boxDoc(20, 20, 20, ['b.side0|b.top', 'b.side1|b.top'], 15)).outputs[0].brep;
  assert.equal(checkBrep(adjPass, { strict: true }).valid, true);
  assert.ok(adjPass.faces.some((f) => f.name === 'b.top'));
  assert.ok(Math.abs(maxZ(adjPass) - 20) < 1e-6);

  const conicPass = evaluateCadPart(boxDoc(20, 20, 20, ['b.side0|b.top', 'b.side2|b.top'], 9.9, { section: { kind: 'conic', rho: 0.5 } })).outputs[0].brep;
  assert.equal(checkBrep(conicPass, { strict: true }).valid, true);
  assertRefusedExceedsFace(
    () => evaluateCadPart(boxDoc(20, 20, 20, ['b.side0|b.top', 'b.side2|b.top'], 12, { section: { kind: 'conic', rho: 0.5 } })),
    12,
    10,
    ['b.side0|b.top', 'b.side2|b.top', 'b.top'],
  );
  assertRefusedExceedsFace(
    () => evaluateCadPart(boxDoc(20, 20, 20, ['b.side0|b.top', 'b.side2|b.top'], 12, { section: { kind: 'g2', tension: 0.5 } })),
    12,
    10,
    ['b.side0|b.top', 'b.side2|b.top', 'b.top'],
  );
});

test('Issue #1199: polygons (wedge, U-channel, triangle, chamfered corner) and sequential rollovers handle competition accurately', () => {
  const wedge = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [30, 0] },
    { kind: 'line', start: [30, 10] },
    { kind: 'line', start: [0, 20] },
  ];
  assertRefusedExceedsFace(
    () => evaluateCadPart(polygonDoc(wedge, 20, ['b.side0|b.top', 'b.side2|b.top'], 6)),
    6,
    4.86833,
    ['b.side0|b.top', 'b.side2|b.top', 'b.top'],
  );

  const uChannel = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [40, 0] },
    { kind: 'line', start: [40, 20] },
    { kind: 'line', start: [30, 20] },
    { kind: 'line', start: [30, 10] },
    { kind: 'line', start: [10, 10] },
    { kind: 'line', start: [10, 20] },
    { kind: 'line', start: [0, 20] },
  ];
  assertRefusedExceedsFace(
    () => evaluateCadPart(polygonDoc(uChannel, 20, ['b.side0|b.top', 'b.side4|b.top'], 9.9)),
    9.9,
    5,
    ['b.side0|b.top', 'b.side4|b.top', 'b.top'],
  );

  const tri = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [20, 0] },
    { kind: 'line', start: [10, 10 * Math.sqrt(3)] },
  ];
  const triPass = evaluateCadPart(polygonDoc(tri, 20, ['b.side0|b.top', 'b.side1|b.top', 'b.side2|b.top'], 5.7)).outputs[0].brep;
  assert.equal(checkBrep(triPass, { strict: true }).valid, true);
  assertRefusedExceedsFace(
    () => evaluateCadPart(polygonDoc(tri, 20, ['b.side0|b.top', 'b.side1|b.top', 'b.side2|b.top'], 5.8)),
    5.8,
    5.773494,
    ['b.side0|b.top', 'b.side1|b.top', 'b.side2|b.top', 'b.top'],
  );

  const chamferedBox = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [20, 0] },
    { kind: 'line', start: [20, 15] },
    { kind: 'line', start: [15, 20] },
    { kind: 'line', start: [0, 20] },
  ];
  const chamferPass = evaluateCadPart(polygonDoc(chamferedBox, 20, ['b.side1|b.top', 'b.side3|b.top'], 4)).outputs[0].brep;
  assert.equal(checkBrep(chamferPass, { strict: true }).valid, true);

  const seq = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'loop', segments: rect(0, 0, 20, 20) },
      { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
      { id: 'f1', kind: 'fillet', target: 'b', edges: ['b.side0|b.top'], radius: 12 },
      { id: 'f2', kind: 'fillet', target: 'b', edges: ['b.side2|b.top'], radius: 8.1 },
    ],
  }).outputs[0].brep;
  assert.equal(checkBrep(seq, { strict: true }).valid, true);
  assert.ok(Math.abs(maxZ(seq) - 20) < 1e-6);
});

test('Issue #1199: direct finishBrepEdges and @barocss/cad/api surface typed RADIUS_EXCEEDS_FACE diagnostics', () => {
  const b = brepFromPrismatic(prismaticFromProfile({ outer: rect(0, 0, 20, 20), height: 20, tag: 'b' }), { id: 'b' });
  assertRefusedExceedsFace(
    () => finishBrepEdges(b, ['b.side0|b.top', 'b.side2|b.top'], 12, 'fillet', 'f'),
    12,
    10,
    ['b.side0|b.top', 'b.side2|b.top', 'b.top'],
  );

  assertRefusedExceedsFace(() => {
    part()
      .box({ w: 20, d: 20, h: 20 })
      .fillet((body) => body.edges().on('extrude1.top').along('x'), { radius: 12 });
  }, 12, 10, ['extrude1.top']);
});

test('Issue #5910: competing curved/annular fillets & chamfers on shared planar faces refuse in <50ms with exact safeMax while valid radii pass', () => {
  const mkCyl = (r, h, id, cx = 0, cy = 0, z0 = 0) => brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
        { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: 'ccw' },
      ],
      from: z0,
      height: h,
      tag: id,
    }),
    { id },
  );

  // 1. Concentric thin-walled annular hollow tube (R_out=6.6, R_in=4.8, wall W=1.8 mm, H=84 mm).
  const tube = booleanAnalytic(mkCyl(6.6, 84, 'out', 0, 0, -42), mkCyl(4.8, 90, 'in', 0, 0, -45), 'difference', { id: 'tube' });
  const rimEdges = tube.edges.filter((e) => e.curve.degree > 1).map((e) => e.name);
  assert.ok(rimEdges.length >= 4);

  // Strictly over-radius r=1.2 (2.4 > 1.8) and r=0.91 (1.82 > 1.8) refuse immediately with safeMax=0.9,
  // while exact tangency r=0.9 (0.9 + 0.9 = 1.8 mm) succeeds cleanly with exact Pappus volume and preserved 84 mm height (#6037).
  for (const badR of [1.2, 0.91]) {
    const t0 = performance.now();
    assertRefusedExceedsFace(
      () => finishBrepEdges(tube, rimEdges, badR, 'fillet', 'f_bad'),
      badR,
      0.9,
      [],
    );
    const dt = performance.now() - t0;
    assert.ok(dt < 50, `expected <50ms analytic pre-check refusal for r=${badR}, took ${dt.toFixed(2)} ms`);
  }
  const tanTube = finishBrepEdges(tube, rimEdges, 0.9, 'fillet', 'f_tan');
  assert.equal(checkBrep(tanTube, { strict: true }).valid, true);
  {
    let tMinZ = Infinity, tMaxZ = -Infinity;
    for (const v of tanTube.vertices) {
      if (v.point[2] < tMinZ) tMinZ = v.point[2];
      if (v.point[2] > tMaxZ) tMaxZ = v.point[2];
    }
    assert.ok(Math.abs((tMaxZ - tMinZ) - 84) < 1e-6, `tangent tube length must remain 84 mm, got ${tMaxZ - tMinZ}`);
    const rTan = 0.9, aTan = rTan * rTan * (1 - Math.PI / 4), dTan = rTan * (10 - 3 * Math.PI) / (3 * (4 - Math.PI));
    const vExpTan = Math.PI * (6.6 * 6.6 - 4.8 * 4.8) * 84 - 2 * (2 * Math.PI * (6.6 - dTan) * aTan + 2 * Math.PI * (4.8 + dTan) * aTan);
    assert.ok(Math.abs(brepMassProperties(tanTube, 1).volume - vExpTan) / vExpTan < 1e-6);
  }

  // Valid r=0.6 (0.6 + 0.6 = 1.2 < 1.8 mm) succeeds with strict manifold B-Rep, preserved 84 mm height, and exact closed-form volume.
  const okTube = finishBrepEdges(tube, rimEdges, 0.6, 'fillet', 'f_ok');
  assert.equal(checkBrep(okTube, { strict: true }).valid, true);
  let minZ = Infinity, maxZVal = -Infinity;
  for (const v of okTube.vertices) {
    if (v.point[2] < minZ) minZ = v.point[2];
    if (v.point[2] > maxZVal) maxZVal = v.point[2];
  }
  assert.ok(Math.abs((maxZVal - minZ) - 84) < 1e-6, `tube length must remain 84 mm, got ${maxZVal - minZ}`);
  // Exact closed-form volume of hollow cylinder with 4 torus fillets (r=0.6 on R_out=6.6 and R_in=4.8, both ends):
  // Corner cut area per rim: A_c = r^2 * (1 - pi/4); centroid of corner cut from rim: d_c = r * (10 - 3*pi) / (3 * (4 - pi)).
  // Pappus centroid theorem: V_cut_outer = 2*pi*(R_out - d_c)*A_c, V_cut_inner = 2*pi*(R_in + d_c)*A_c.
  const rOk = 0.6;
  const aCorner = rOk * rOk * (1 - Math.PI / 4);
  const dCentroid = rOk * (10 - 3 * Math.PI) / (3 * (4 - Math.PI));
  const vRaw = Math.PI * (6.6 * 6.6 - 4.8 * 4.8) * 84;
  const vExpected = vRaw - 2 * (2 * Math.PI * (6.6 - dCentroid) * aCorner + 2 * Math.PI * (4.8 + dCentroid) * aCorner);
  const vActual = brepMassProperties(okTube, 1).volume;
  assert.ok(Math.abs(vActual - vExpected) / vExpected < 1e-4, `volume ${vActual} vs exact ${vExpected}`);

  // Single-rim fillet (outer-only at r=1.2 < 1.8 mm) remains allowed.
  const outerOnly = rimEdges.filter((n) => n.includes('out.side'));
  const okSingle = finishBrepEdges(tube, outerOnly, 1.2, 'fillet', 'f_outer');
  assert.equal(checkBrep(okSingle, { strict: true }).valid, true);

  // Chamfer on thin annular wall: d=1.2 refused (safeMax=0.9), d=0.6 succeeds.
  assertRefusedExceedsFace(() => finishBrepEdges(tube, rimEdges, 1.2, 'chamfer', 'c_bad'), 1.2, 0.9, []);
  const okChamfer = finishBrepEdges(tube, rimEdges, 0.6, 'chamfer', 'c_ok');
  assert.equal(checkBrep(okChamfer, { strict: true }).valid, true);

  // Unequal per-edge radii: r_out=1.0 + r_in=0.9 = 1.9 >= 1.8 refused; r_out=1.0 + r_in=0.5 = 1.5 < 1.8 succeeds.
  const unequalBad = {};
  const unequalGood = {};
  for (const name of rimEdges) {
    unequalBad[name] = name.includes('out.side') ? 1.0 : 0.9;
    unequalGood[name] = name.includes('out.side') ? 1.0 : 0.5;
  }
  assertRefusedExceedsFace(() => finishBrepEdges(tube, rimEdges, 1.0, 'fillet', 'f_uneq_bad', { edgeRadii: unequalBad }), 1.0, 0.9, []);
  const okUnequal = finishBrepEdges(tube, rimEdges, 1.0, 'fillet', 'f_uneq_ok', { edgeRadii: unequalGood });
  assert.equal(checkBrep(okUnequal, { strict: true }).valid, true);

  // 2. Tilted & off-origin affine frame (rotation around arbitrary skew axis + offset [17, -23, 41]).
  const cT = Math.cos(0.67), sT = Math.sin(0.67);
  const ux = 0.6, uy = -0.8, uz = 0;
  const k = 1 - cT;
  const rotMat = [
    cT + ux * ux * k, ux * uy * k - uz * sT, ux * uz * k + uy * sT,
    uy * ux * k + uz * sT, cT + uy * uy * k, uy * uz * k - ux * sT,
    uz * ux * k - uy * sT, uz * uy * k + ux * sT, cT + uz * uz * k,
  ];
  const tiltedTube = transformBrep(tube, { matrix: rotMat, offset: [17, -23, 41] });
  const tiltedRims = tiltedTube.edges.filter((e) => e.curve.degree > 1).map((e) => e.name);
  assertRefusedExceedsFace(() => finishBrepEdges(tiltedTube, tiltedRims, 1.2, 'fillet', 'f_tilt_bad'), 1.2, 0.9, []);
  const tiltedOk = finishBrepEdges(tiltedTube, tiltedRims, 0.6, 'fillet', 'f_tilt_ok');
  assert.equal(checkBrep(tiltedOk, { strict: true }).valid, true);

  // 3. Eccentric bore (R_out=10, R_in=4, offset d=3 -> W_min = 10 - 4 - 3 = 3.0 mm -> safeMax=1.5 mm).
  const eccTube = booleanAnalytic(mkCyl(10, 20, 'eout', 0, 0, 0), mkCyl(4, 24, 'ein', 3, 0, -2), 'difference', { id: 'ecc' });
  const eccTopRims = eccTube.edges.filter((e) => e.curve.degree > 1 && e.name.includes('eout.top')).map((e) => e.name);
  assertRefusedExceedsFace(() => finishBrepEdges(eccTube, eccTopRims, 1.6, 'fillet', 'f_ecc_bad'), 1.6, 1.5, []);
  const eccOk = finishBrepEdges(eccTube, eccTopRims, 1.2, 'fillet', 'f_ecc_ok');
  assert.equal(checkBrep(eccOk, { strict: true }).valid, true);

  // 4. Two closely spaced holes in a plate (R=4, centers at [-5,0] and [5,0] -> web W=2.0 mm -> safeMax=1.0 mm).
  const plate = brepFromPrismatic(prismaticFromProfile({ outer: rect(-20, -15, 20, 15), height: 12, tag: 'pl' }), { id: 'pl' });
  const plateH1 = booleanAnalytic(plate, mkCyl(4, 16, 'h1', -5, 0, -2), 'difference', { id: 'pl1' });
  const plate2H = booleanAnalytic(plateH1, mkCyl(4, 16, 'h2', 5, 0, -2), 'difference', { id: 'pl2' });
  const twoHoleTop = plate2H.edges.filter((e) => e.curve.degree > 1 && e.name.includes('pl.top')).map((e) => e.name);
  assertRefusedExceedsFace(() => finishBrepEdges(plate2H, twoHoleTop, 1.1, 'fillet', 'f_2h_bad'), 1.1, 1.0, []);
  const twoHoleOk = finishBrepEdges(plate2H, twoHoleTop, 0.7, 'fillet', 'f_2h_ok');
  assert.equal(checkBrep(twoHoleOk, { strict: true }).valid, true);

  // 5. Hole beside a straight plate edge (plate x in [0, 20], hole R=4 at [6, 10] -> wall to x=0 is 2.0 mm -> safeMax=1.0 mm).
  const edgePlate0 = brepFromPrismatic(prismaticFromProfile({ outer: rect(0, 0, 20, 20), height: 12, tag: 'ep' }), { id: 'ep' });
  const edgePlate = booleanAnalytic(edgePlate0, mkCyl(4, 16, 'eh', 6, 10, -2), 'difference', { id: 'eph' });
  const holeAndEdge = [
    ...edgePlate.edges.filter((e) => e.curve.degree > 1 && e.name.includes('ep.top')).map((e) => e.name),
    ...edgePlate.edges.filter((e) => e.name === 'ep.side3|ep.top').map((e) => e.name),
  ];
  assert.ok(holeAndEdge.length >= 2);
  assertRefusedExceedsFace(() => finishBrepEdges(edgePlate, holeAndEdge, 1.2, 'fillet', 'f_he_bad'), 1.2, 1.0, []);
  const heOk = finishBrepEdges(edgePlate, holeAndEdge, 0.7, 'fillet', 'f_he_ok');
  assert.equal(checkBrep(heOk, { strict: true }).valid, true);
});

test('#5938: diverging sides of a polygonal inner hole do not false-fail with max radius 0 mm, while thin webs between holes still refuse accurately', () => {
  const hexAt = (cx, cy, r) => Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI * 2 * i) / 6;
    return { kind: 'line', start: [cx + r * Math.cos(a), cy + r * Math.sin(a)] };
  });

  // 1. Plate with a small hexagonal hole (r=1.5 mm) well inside a 20x20 top face: filleting ALL top edges at r=0.5 succeeds strictly
  const singleHexDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'loop', segments: rect(-10, -10, 10, 10), holes: [hexAt(0, 0, 1.5)] },
      { id: 'b', kind: 'extrude', sketch: 's', height: 5 },
      {
        id: 'f',
        kind: 'fillet',
        target: 'b',
        edges: [
          'b.side0|b.top', 'b.side1|b.top', 'b.side2|b.top', 'b.side3|b.top',
          'b.hole0.side0|b.top', 'b.hole0.side1|b.top', 'b.hole0.side2|b.top',
          'b.hole0.side3|b.top', 'b.hole0.side4|b.top', 'b.hole0.side5|b.top',
        ],
        radius: 0.5,
      },
    ],
  };
  const okBrep = evaluateCadPart(singleHexDoc).outputs[0].brep;
  assert.equal(checkBrep(okBrep, { strict: true }).valid, true);
  assert.equal(isWatertight(okBrep), true);
  const volOk = brepMassProperties(okBrep, 1).volume;
  const unfilletedVol = (20 * 20 - (3 * Math.sqrt(3) / 2) * 1.5 * 1.5) * 5;
  assert.ok(volOk < unfilletedVol - 2 && volOk > unfilletedVol - 20, `unexpected filleted vol ${volOk} vs ${unfilletedVol}`);

  // 2. Two square holes facing each other across a genuinely thin 0.6 mm web MUST still refuse with exact limit 0.3 mm
  const thinWebDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 's',
        kind: 'sketch',
        profile: 'loop',
        segments: rect(-15, -15, 15, 15),
        holes: [rect(-5.3, -3, -0.3, 3), rect(0.3, -3, 5.3, 3)],
      },
      { id: 'b', kind: 'extrude', sketch: 's', height: 5 },
      {
        id: 'f',
        kind: 'fillet',
        target: 'b',
        edges: ['b.hole0.side1|b.top', 'b.hole1.side3|b.top'],
        radius: 0.5,
      },
    ],
  };
  assertRefusedExceedsFace(
    () => evaluateCadPart(thinWebDoc),
    0.5,
    0.3,
    ['b.hole0.side1|b.top', 'b.hole1.side3|b.top', 'b.top'],
  );
});

test('#6041: box(20x20x10) all-12-edge fillet r=8 refuses symmetrically with RADIUS_EXCEEDS_FACE reporting 10 mm face span and max radius 5 mm', () => {
  const boxSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'loop', segments: rect(0, 0, 20, 20) },
      { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
    ],
  });
  const box = boxSnap.outputs[0].brep;
  const all12 = box.edges.map((e) => e.name);
  assert.equal(all12.length, 12);

  let caught;
  assert.throws(
    () => finishBrepEdges(box, all12, 8, 'fillet', 'f_all12'),
    (err) => { caught = err; return true; },
  );
  const diag = kernelDiagnosticOf(caught);
  assert.ok(diag, `expected KernelDiagnostic: ${caught?.message}`);
  assert.equal(diag.diagnosticCode, 'RADIUS_EXCEEDS_FACE');
  assert.ok(Math.abs(diag.limit - 5) <= 1e-6, `expected limit 5 mm, got ${diag.limit}`);
  assert.match(caught.message, /10 mm face span/i);
  assert.match(caught.message, /max radius 5 mm/i);
  assert.doesNotMatch(caught.message, /inside a circle/i);

  // Open quarter-circle transition arc: equal radius r === R (8 mm) succeeds as an exact spherical octant corner
  // (#6019), while strictly oversized r = 8.5 > R reports RADIUS_EXCEEDS_FACE (never bogus closed-circle message, #6041).
  const afterSingle = finishBrepEdges(box, ['b.bottom|b.side0'], 8, 'fillet', 'f_one');
  const arcEdge = afterSingle.edges.find((e) => e.name?.includes('b.side1') && e.name?.includes('f_one.face'));
  assert.ok(arcEdge, 'expected open quarter-circle transition edge');
  const equalSph = finishBrepEdges(afterSingle, [arcEdge.name], 8, 'fillet', 'f_arc_eq');
  assert.equal(checkBrep(equalSph, { strict: true }).valid, true);
  const expectedEqVol = 20 * 20 * 10 - (1 - Math.PI / 4) * 64 * (12 + 12 + 2) - 512 * (1 - Math.PI / 6);
  assert.ok(Math.abs(brepMassProperties(equalSph, 1).volume - expectedEqVol) / expectedEqVol < 1e-6);
  let arcCaught;
  assert.throws(
    () => finishBrepEdges(afterSingle, [arcEdge.name], 8.5, 'fillet', 'f_arc'),
    (err) => { arcCaught = err; return true; },
  );
  assert.match(arcCaught.message, /RADIUS_EXCEEDS_FACE/);
  assert.doesNotMatch(arcCaught.message, /does not fit inside a circle/i);

  // Symmetric valid radius r=4.5 < 5 mm succeeds across all 12 edges with exact closed-form volume
  const ok45 = finishBrepEdges(box, all12, 4.5, 'fillet', 'f_ok45');
  assert.equal(checkBrep(ok45, { strict: true }).valid, true);
  const r = 4.5;
  // Exact closed-form volume of a rounded box (W=20, D=20, H=10, r=4.5):
  // inner core + 6 slabs + 12 quarter-cylinders + 8 octant-spheres (= 1 full sphere of radius r)
  const w0 = 20 - 2 * r, d0 = 20 - 2 * r, h0 = 10 - 2 * r;
  const exactVol = w0 * d0 * h0
    + 2 * r * (w0 * d0 + w0 * h0 + d0 * h0)
    + Math.PI * r * r * (w0 + d0 + h0)
    + (4 / 3) * Math.PI * r * r * r;
  const actualVol = brepMassProperties(ok45, 1).volume;
  assert.ok(Math.abs(actualVol - exactVol) / exactVol < 1e-6, `rounded box vol ${actualVol} vs ${exactVol}`);
});

test('#6037: shell(t=3) exact boundary r=1.5 succeeds for both G1 and G2 (upright & tilted) while r=1.51 refuses cleanly with max radius 1.5 mm', () => {
  const rectR = (w, h, r) => {
    const x = w / 2, y = h / 2;
    return [
      { kind: 'line', start: [-x + r, -y] },
      { kind: 'arc', start: [x - r, -y], center: [x - r, -y + r], direction: 'ccw' },
      { kind: 'line', start: [x, -y + r] },
      { kind: 'arc', start: [x, y - r], center: [x - r, y - r], direction: 'ccw' },
      { kind: 'line', start: [x - r, y] },
      { kind: 'arc', start: [-x + r, y], center: [-x + r, y - r], direction: 'ccw' },
      { kind: 'line', start: [-x, y - r] },
      { kind: 'arc', start: [-x, -y + r], center: [-x + r, -y + r], direction: 'ccw' },
    ];
  };
  const shBrep = outputOf(evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'b', kind: 'sketch', profile: 'loop', segments: rectR(60, 40, 10) },
      { id: 'box1', kind: 'extrude', sketch: 'b', height: 24 },
      { id: 'sh', kind: 'shell', target: 'box1', thickness: 3, open: ['box1.top'] },
    ],
  }), 'sh').brep;
  const sharpEdges = shBrep.edges.filter((e) => e.name?.includes('.top') || e.name?.includes('.bottom')).map((e) => e.name);
  assert.equal(sharpEdges.length, 24);

  // Exact thickness/2 boundary r=1.5 passes for both G1 (circular) and G2 with strict B-Rep and lossless STEP round-trip.
  const g1Out = finishBrepEdges(shBrep, sharpEdges, 1.5, 'fillet', 'f_g1');
  const g2Out = finishBrepEdges(shBrep, sharpEdges, 1.5, 'fillet', 'f_g2', { shape: { kind: 'g2', tension: 0.5 }, strictG2Planar: true });
  assert.equal(checkBrep(g1Out, { strict: true }).valid, true);
  assert.equal(checkBrep(g2Out, { strict: true }).valid, true);
  const vG1 = brepMassProperties(g1Out, 1).volume;
  const vG2 = brepMassProperties(g2Out, 1).volume;
  const vG1Rt = brepMassProperties(importStep(exportStep(g1Out)), 1).volume;
  const vG2Rt = brepMassProperties(importStep(exportStep(g2Out)), 1).volume;
  assert.ok(Math.abs(vG1 - vG1Rt) / vG1 < 1e-12, `G1 STEP RT err ${(Math.abs(vG1 - vG1Rt) / vG1)}`);
  assert.ok(Math.abs(vG2 - vG2Rt) / vG2 < 1e-12, `G2 STEP RT err ${(Math.abs(vG2 - vG2Rt) / vG2)}`);
  assert.ok(vG2 > vG1, 'G2 curvature-continuous fillet removes strictly less corner volume than circular G1');

  // SE(3) tilted + translated frame invariance for G2 at exact r=1.5
  const cT = Math.cos(0.67), sT = Math.sin(0.67), ux = 0.6, uy = -0.8, uz = 0, k = 1 - cT;
  const rotMat = [
    cT + ux * ux * k, ux * uy * k - uz * sT, ux * uz * k + uy * sT,
    uy * ux * k + uz * sT, cT + uy * uy * k, uy * uz * k - ux * sT,
    uz * ux * k - uy * sT, uz * uy * k + ux * sT, cT + uz * uz * k,
  ];
  const tiltedSh = transformBrep(shBrep, { matrix: rotMat, offset: [11, -19, 7] });
  const tiltedSharp = tiltedSh.edges.filter((e) => e.name?.includes('.top') || e.name?.includes('.bottom')).map((e) => e.name);
  const tiltedG2 = finishBrepEdges(tiltedSh, tiltedSharp, 1.5, 'fillet', 'f_g2_tilt', { shape: { kind: 'g2', tension: 0.5 }, strictG2Planar: true });
  assert.equal(checkBrep(tiltedG2, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(tiltedG2, 1).volume - vG2) / vG2 < 1e-9);

  // Strictly over-span r=1.51 refuses cleanly with non-contradictory diagnostic (measured 1.51 > limit 1.5)
  assertRefusedExceedsFace(
    () => finishBrepEdges(shBrep, sharpEdges, 1.51, 'fillet', 'f_g2_over', { shape: { kind: 'g2', tension: 0.5 }, strictG2Planar: true }),
    1.51,
    1.5,
    ['box1.top'],
  );
});
