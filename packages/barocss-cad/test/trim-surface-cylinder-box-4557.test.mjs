import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, offsetSurfaceSheet, trimSurfaceSheet, checkBrep } from '../dist/index.js';

const evalT = (features) =>
  evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features })
    .outputs.at(-1).brep;

test('#4557: trimSurfaceSheet cylinder sheet by closed box cuts both top (+Z) and bottom (-Z) planes', () => {
  const cyl = evalT([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'e', kind: 'extrude', sketch: 's', height: 40 },
  ]);
  const sideFaces = cyl.faces.filter((f) => f.analytic?.kind === 'cylinder').map((f) => f.name);
  assert.ok(sideFaces.length >= 1, 'cylinder has side faces');

  const sheet1 = offsetSurfaceSheet({ brep: cyl, faces: [sideFaces[0]], distance: 0 }).brep;
  const cutter = evalT([
    {
      id: 's',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-30, -30],
      max: [30, 30],
      plane: { origin: [0, 0, 15], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    { id: 'e', kind: 'extrude', sketch: 's', height: 10 },
  ]);

  const expectedHalfTotal = Math.PI * 20 * 40; // 180-deg half cylinder
  const expectedOut = expectedHalfTotal * 0.75; // z in [0,15] U [25,40]
  const expectedIn = expectedHalfTotal * 0.25;  // z in [15,25]

  const tOut = trimSurfaceSheet({ target: sheet1, tool: { kind: 'brep', brep: cutter }, keep: 'outside' });
  assert.equal(tOut.report.cutCount, 2, 'both z=15 (-Z normal) and z=25 (+Z normal) planes must cut');
  assert.equal(tOut.report.keptFaces, 2, 'outside keeps lower and upper cylinder bands');
  assert.ok(Math.abs(tOut.report.surfaceArea - expectedOut) < 1e-2, `outside area ${tOut.report.surfaceArea} vs ${expectedOut}`);
  assert.equal(checkBrep(tOut.brep, { strict: true }).valid, true, 'outside trimmed sheet strictly valid');

  const tIn = trimSurfaceSheet({ target: sheet1, tool: { kind: 'brep', brep: cutter }, keep: 'inside' });
  assert.equal(tIn.report.cutCount, 2);
  assert.equal(tIn.report.keptFaces, 1, 'inside keeps middle band');
  assert.ok(Math.abs(tIn.report.surfaceArea - expectedIn) < 1e-2, `inside area ${tIn.report.surfaceArea} vs ${expectedIn}`);
  assert.equal(checkBrep(tIn.brep, { strict: true }).valid, true, 'inside trimmed sheet strictly valid');

  // Full 360-deg cylinder sheet (all cylinder side faces)
  const fullSheet = offsetSurfaceSheet({ brep: cyl, faces: sideFaces, distance: 0 }).brep;
  const fullOut = trimSurfaceSheet({ target: fullSheet, tool: { kind: 'brep', brep: cutter }, keep: 'outside' });
  const fullIn = trimSurfaceSheet({ target: fullSheet, tool: { kind: 'brep', brep: cutter }, keep: 'inside' });
  const fullTotal = 2 * Math.PI * 20 * 40;
  assert.ok(Math.abs(fullOut.report.surfaceArea - fullTotal * 0.75) < 1e-2, `full outside area ${fullOut.report.surfaceArea}`);
  assert.ok(Math.abs(fullIn.report.surfaceArea - fullTotal * 0.25) < 1e-2, `full inside area ${fullIn.report.surfaceArea}`);
  assert.equal(checkBrep(fullOut.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(fullIn.brep, { strict: true }).valid, true);
});

test('#4557: trimSurfaceSheet cylinder sheet by downward-normal (-Z) single plane cuts at exact plane z', () => {
  const cyl = evalT([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'e', kind: 'extrude', sketch: 's', height: 40 },
  ]);
  const sideFace = cyl.faces.find((f) => f.analytic?.kind === 'cylinder').name;
  const sheet = offsetSurfaceSheet({ brep: cyl, faces: [sideFace], distance: 0 }).brep;

  const tNeg = trimSurfaceSheet({
    target: sheet,
    tool: { kind: 'plane', origin: [0, 0, 15], normal: [0, 0, -1] },
    keep: 'positive', // z <= 15
  });
  const expected = Math.PI * 20 * 15;
  assert.ok(Math.abs(tNeg.report.surfaceArea - expected) < 1e-2, `area ${tNeg.report.surfaceArea} vs ${expected}`);
  assert.equal(checkBrep(tNeg.brep, { strict: true }).valid, true);
});
