import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStep,
  importStep,
  massPropertiesOf,
  tessellateBrep,
} from '../dist/index.js';

const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const out = features => evaluateCadPart(doc(features)).outputs.at(-1);

function watertight(brep) {
  const m = tessellateBrep(brep, { segmentsPerQuarter: 8 });
  const p = m.positions, ix = m.indices, he = new Map();
  const key = i => `${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]}`;
  for (let t = 0; t < ix.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const s = `${key(ix[t + e])}>${key(ix[t + (e + 1) % 3])}`;
      he.set(s, (he.get(s) ?? 0) + 1);
    }
  }
  return [...he].every(([s, n]) => {
    const [x, y] = s.split('>');
    return he.get(`${y}>${x}`) === n;
  });
}

test('draftedExtrusion: square, triangular, and hexagonal pyramids converge cleanly to a single apex with exact 1/3 B h volume (#30295)', () => {
  // 1. Square pyramid (20 × 20, h = 10, draft = 45° -> exact apex at (0, 0, 10))
  const sq = out([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 10, draft: 45 },
  ]);
  assert.equal(checkBrep(sq.brep, { strict: true }).valid, true);
  assert.equal(sq.brep.vertices.length, 5);
  assert.equal(sq.brep.edges.length, 8);
  assert.equal(sq.brep.faces.length, 5);
  assert.ok(watertight(sq.brep));
  assert.ok(Math.abs(massPropertiesOf(sq).volume - 4000 / 3) < 1e-9);

  // STEP round-trip on pyramid
  const step = exportStep(sq.brep);
  const rt = importStep(step);
  assert.equal(checkBrep(rt, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(rt, 1).volume - 4000 / 3) < 1e-6);

  // Downstream Boolean on pyramid (drilling a vertical hole through the base off-apex)
  const sqCut = out([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 10, draft: 45 },
    { id: 'cs', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3 },
    { id: 'c', kind: 'extrude', sketch: 'cs', height: 5, from: -1 },
    { id: 'u', kind: 'difference', target: 'e', tool: 'c' },
  ]);
  assert.equal(checkBrep(sqCut.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(massPropertiesOf(sqCut).volume - (4000 / 3 - Math.PI * 9 * 4)) < 1e-6);

  // 2. Equilateral triangle pyramid (inradius = 6, h = 6, draft = 45°)
  const rInTri = 6, rCircTri = 2 * rInTri;
  const triPts = Array.from({ length: 3 }, (_, i) => [
    rCircTri * Math.cos(i * 2 * Math.PI / 3),
    rCircTri * Math.sin(i * 2 * Math.PI / 3),
  ]);
  const tri = out([
    { id: 's', kind: 'sketch', profile: 'polygon', points: triPts },
    { id: 'e', kind: 'extrude', sketch: 's', height: rInTri, draft: 45 },
  ]);
  const triArea = 3 * Math.sqrt(3) * rInTri * rInTri;
  assert.equal(checkBrep(tri.brep, { strict: true }).valid, true);
  assert.equal(tri.brep.vertices.length, 4);
  assert.equal(tri.brep.faces.length, 4);
  assert.ok(Math.abs(massPropertiesOf(tri).volume - triArea * rInTri / 3) < 1e-9);

  // 3. Regular hexagonal pyramid (inradius = 10, h = 10, draft = 45°)
  const rHex = 10 / Math.cos(Math.PI / 6);
  const hexPts = Array.from({ length: 6 }, (_, i) => [rHex * Math.cos(i * Math.PI / 3), rHex * Math.sin(i * Math.PI / 3)]);
  const hex = out([
    { id: 's', kind: 'sketch', profile: 'polygon', points: hexPts },
    { id: 'e', kind: 'extrude', sketch: 's', height: 10, draft: 45 },
  ]);
  const hexArea = 6 * (10 * 20 / Math.sqrt(3)) / 2;
  assert.equal(checkBrep(hex.brep, { strict: true }).valid, true);
  assert.equal(hex.brep.vertices.length, 7);
  assert.equal(hex.brep.faces.length, 7);
  assert.ok(Math.abs(massPropertiesOf(hex).volume - hexArea * 10 / 3) < 1e-9);
});

test('draftedExtrusion and standalone face draft: hip-roof ridge convergence and box-to-pyramid collapse match exact analytical volumes', () => {
  // 1. Hip-roof ridge via draftedExtrusion (30 × 20, h = 10, draft = 45°)
  const hip = out([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [-15, -10], max: [15, 10] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 10, draft: 45 },
  ]);
  assert.equal(checkBrep(hip.brep, { strict: true }).valid, true);
  assert.equal(hip.brep.vertices.length, 6);
  assert.equal(hip.brep.edges.length, 9);
  assert.equal(hip.brep.faces.length, 5);
  assert.ok(watertight(hip.brep));
  assert.ok(Math.abs(massPropertiesOf(hip).volume - 10 * (30 * 20 / 2 - 20 * 20 / 6)) < 1e-9);

  // 2. Standalone face draft collapsing 20 × 20 × 20 box -> exact pyramid
  const deg = Math.atan(10 / 20) * 180 / Math.PI;
  const boxPyr = out([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
    { id: 'd', kind: 'draft', target: 'b', faces: ['b.side0', 'b.side1', 'b.side2', 'b.side3'], neutralPlane: 'b.bottom', angle: deg },
  ]);
  assert.equal(checkBrep(boxPyr.brep, { strict: true }).valid, true);
  assert.equal(boxPyr.brep.vertices.length, 5);
  assert.equal(boxPyr.brep.faces.length, 5);
  assert.ok(watertight(boxPyr.brep));
  assert.ok(Math.abs(massPropertiesOf(boxPyr).volume - 8000 / 3) < 1e-9);

  // 3. Standalone face draft collapsing 30 × 20 × 20 box -> exact hip-roof ridge
  const boxHip = out([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [-15, -10], max: [15, 10] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
    { id: 'd', kind: 'draft', target: 'b', faces: ['b.side0', 'b.side1', 'b.side2', 'b.side3'], neutralPlane: 'b.bottom', angle: deg },
  ]);
  assert.equal(checkBrep(boxHip.brep, { strict: true }).valid, true);
  assert.equal(boxHip.brep.vertices.length, 6);
  assert.equal(boxHip.brep.faces.length, 5);
  assert.ok(watertight(boxHip.brep));
  assert.ok(Math.abs(massPropertiesOf(boxHip).volume - 20 * (30 * 20 / 2 - 20 * 20 / 6)) < 1e-9);

  // 4. Steep overshoot past apex is still refused cleanly
  assert.throws(
    () => out([
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] },
      { id: 'e', kind: 'extrude', sketch: 's', height: 15, draft: 45 },
    ]),
    /closes a straight wall/,
  );
});
