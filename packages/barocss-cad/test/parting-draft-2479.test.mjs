import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepEnclosingBounds,
  brepMassProperties,
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
} from '../dist/index.js';

function evalPart(features) {
  return evaluateCadPart({ ...emptyCadPart(), features }).outputs;
}

test('two-sided symmetric parting-plane draft tapers both upper and lower halves inward on a 4-wall box (#2479)', () => {
  const base = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 20 },
  ];
  const [raw] = evalPart(base);
  const sideNames = raw.brep.faces
    .filter(f => f.name && !f.name.endsWith('.top') && !f.name.endsWith('.bottom'))
    .map(f => f.name);
  assert.equal(sideNames.length, 4);

  const [drafted] = evalPart([
    ...base,
    { id: 'dr', kind: 'draft', target: 'box', faces: sideNames, angle: 10, angle2: 10, pull: 'z', neutral: 10 },
  ]);

  assert.equal(checkBrep(drafted.brep, { strict: true }).valid, true);
  assert.equal(drafted.brep.bodies.length, 1);
  assert.equal(drafted.brep.bodies[0].kind, 'solid');
  // 1 bottom cap + 4 lower sloped walls + 4 upper sloped walls + 1 top cap = 10 faces
  assert.equal(drafted.brep.faces.length, 10);

  // Outer bounds at parting plane Z=10 stay full 40 x 30 x 20
  const b = brepEnclosingBounds(drafted.brep);
  assert.ok(Math.abs((b.max[0] - b.min[0]) - 40) < 1e-3);
  assert.ok(Math.abs((b.max[1] - b.min[1]) - 30) < 1e-3);
  assert.ok(Math.abs((b.max[2] - b.min[2]) - 20) < 1e-3);

  // Both top (Z=20) and bottom (Z=0) caps are inset inward by 10 * tan(10°) ≈ 1.763 mm per side -> volume strictly less than raw box
  const rawVol = brepMassProperties(raw.brep, 1).volume;
  const draftVol = brepMassProperties(drafted.brep, 1).volume;
  assert.ok(draftVol < rawVol - 1000 && draftVol > rawVol * 0.7, `expected drafted volume (${draftVol}) < raw (${rawVol})`);

  // Verify symmetric Z vertices on Z=0 and Z=20 have identical narrowed X/Y spans
  const inset = 10 * Math.tan((10 * Math.PI) / 180);
  const topXs = drafted.brep.vertices.filter(v => Math.abs(v.point[2] - 20) < 1e-4).map(v => v.point[0]);
  const botXs = drafted.brep.vertices.filter(v => Math.abs(v.point[2] - 0) < 1e-4).map(v => v.point[0]);
  assert.ok(Math.abs((Math.max(...topXs) - Math.min(...topXs)) - (40 - 2 * inset)) < 1e-3);
  assert.ok(Math.abs((Math.max(...botXs) - Math.min(...botXs)) - (40 - 2 * inset)) < 1e-3);
});

test('two-sided asymmetric parting-plane draft supports independent angle1 and angle2 and cylindrical stocks (#2479)', () => {
  const base = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 20 },
  ];
  const [raw] = evalPart(base);
  const sideNames = raw.brep.faces
    .filter(f => f.name && !f.name.endsWith('.top') && !f.name.endsWith('.bottom'))
    .map(f => f.name);

  const [asym] = evalPart([
    ...base,
    { id: 'dr', kind: 'draft', target: 'box', faces: sideNames, angle: 12, angle2: 4, pull: 'z', neutral: 8 },
  ]);
  assert.equal(checkBrep(asym.brep, { strict: true }).valid, true);
  const topXs = asym.brep.vertices.filter(v => Math.abs(v.point[2] - 20) < 1e-4).map(v => v.point[0]);
  const botXs = asym.brep.vertices.filter(v => Math.abs(v.point[2] - 0) < 1e-4).map(v => v.point[0]);
  const topSpan = Math.max(...topXs) - Math.min(...topXs);
  const botSpan = Math.max(...botXs) - Math.min(...botXs);
  assert.ok(topSpan < botSpan - 2, `upper 12° over 12 mm should narrow more than lower 4° over 8 mm (${topSpan} vs ${botSpan})`);

  // Cylinder two-sided parting draft -> exact biconic solid
  const cylBase = [
    { id: 'csk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
    { id: 'cyl', kind: 'extrude', sketch: 'csk', height: 20 },
  ];
  const [rawCyl] = evalPart(cylBase);
  const cylSides = rawCyl.brep.faces
    .filter(f => f.name && !f.name.endsWith('.top') && !f.name.endsWith('.bottom'))
    .map(f => f.name);
  const [draftCyl] = evalPart([
    ...cylBase,
    { id: 'cdr', kind: 'draft', target: 'cyl', faces: cylSides, angle: 8, angle2: 8, pull: 'z', neutral: 10 },
  ]);
  assert.equal(checkBrep(draftCyl.brep, { strict: true }).valid, true);
  assert.equal(draftCyl.brep.bodies[0].kind, 'solid');
  assert.ok(brepMassProperties(draftCyl.brep, 1).volume < brepMassProperties(rawCyl.brep, 1).volume);
});

test('two-sided parting draft refuses parting plane at or outside body ends (#2479)', () => {
  const base = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 20 },
  ];
  const [raw] = evalPart(base);
  const sideNames = raw.brep.faces
    .filter(f => f.name && !f.name.endsWith('.top') && !f.name.endsWith('.bottom'))
    .map(f => f.name);

  assert.throws(
    () => evalPart([...base, { id: 'dr', kind: 'draft', target: 'box', faces: sideNames, angle: 5, angle2: 5, pull: 'z', neutral: 0 }]),
    /strictly between/i,
  );
});
