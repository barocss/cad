import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  finishBrepEdges,
  kernelDiagnosticOf,
  prismaticFromProfile,
  tessellateBrep,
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
