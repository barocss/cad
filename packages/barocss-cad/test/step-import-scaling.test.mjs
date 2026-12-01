import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  exportStep,
  importStep,
  checkBrep,
  brepMassProperties,
} from '../dist/index.js';

function makePeriodicCylindersStep(count) {
  const lines = [];
  let id = 1;
  const add = s => { const n = id++; lines.push(`#${n}=${s};`); return n; };
  const dirZ = add("DIRECTION('',(0.,0.,1.))");
  const dirX = add("DIRECTION('',(1.,0.,0.))");
  const solids = [];
  for (let k = 0; k < count; k++) {
    const cx = (k % 20) * 20, cy = Math.floor(k / 20) * 20, r = 5, h = 10;
    const p0 = add(`CARTESIAN_POINT('',(${cx}.,${cy}.,0.))`);
    const p1 = add(`CARTESIAN_POINT('',(${cx}.,${cy}.,${h}.))`);
    const ax0 = add(`AXIS2_PLACEMENT_3D('',#${p0},#${dirZ},#${dirX})`);
    const ax1 = add(`AXIS2_PLACEMENT_3D('',#${p1},#${dirZ},#${dirX})`);
    const v0p = add(`CARTESIAN_POINT('',(${cx + r}.,${cy}.,0.))`);
    const v1p = add(`CARTESIAN_POINT('',(${cx + r}.,${cy}.,${h}.))`);
    const v0 = add(`VERTEX_POINT('',#${v0p})`);
    const v1 = add(`VERTEX_POINT('',#${v1p})`);
    const c0 = add(`CIRCLE('',#${ax0},${r}.)`);
    const c1 = add(`CIRCLE('',#${ax1},${r}.)`);
    const vec = add(`VECTOR('',#${dirZ},1.)`);
    const seamLine = add(`LINE('',#${v0p},#${vec})`);
    const ec0 = add(`EDGE_CURVE('',#${v0},#${v0},#${c0},.T.)`);
    const ec1 = add(`EDGE_CURVE('',#${v1},#${v1},#${c1},.T.)`);
    const ecSeam = add(`EDGE_CURVE('',#${v0},#${v1},#${seamLine},.T.)`);
    const oe0F = add(`ORIENTED_EDGE('',*,*,#${ec0},.T.)`);
    const oe0R = add(`ORIENTED_EDGE('',*,*,#${ec0},.F.)`);
    const oe1F = add(`ORIENTED_EDGE('',*,*,#${ec1},.T.)`);
    const oe1R = add(`ORIENTED_EDGE('',*,*,#${ec1},.F.)`);
    const oeSF = add(`ORIENTED_EDGE('',*,*,#${ecSeam},.T.)`);
    const oeSR = add(`ORIENTED_EDGE('',*,*,#${ecSeam},.F.)`);
    const cylSurf = add(`CYLINDRICAL_SURFACE('',#${ax0},${r}.)`);
    const botPlane = add(`PLANE('',#${ax0})`);
    const topPlane = add(`PLANE('',#${ax1})`);
    // Outward CCW loops: cylinder side uses bottom .T. and top .F.; bottom cap uses .F.; top cap uses .T.
    const cylLoop = add(`EDGE_LOOP('',(#${oeSF},#${oe1R},#${oeSR},#${oe0F}))`);
    const cylBound = add(`FACE_OUTER_BOUND('',#${cylLoop},.T.)`);
    const cylFace = add(`ADVANCED_FACE('cyl${k}',(#${cylBound}),#${cylSurf},.T.)`);
    const botLoop = add(`EDGE_LOOP('',(#${oe0R}))`);
    const botBound = add(`FACE_OUTER_BOUND('',#${botLoop},.T.)`);
    const botFace = add(`ADVANCED_FACE('bot${k}',(#${botBound}),#${botPlane},.F.)`);
    const topLoop = add(`EDGE_LOOP('',(#${oe1F}))`);
    const topBound = add(`FACE_OUTER_BOUND('',#${topLoop},.T.)`);
    const topFace = add(`ADVANCED_FACE('top${k}',(#${topBound}),#${topPlane},.T.)`);
    const shell = add(`CLOSED_SHELL('',(#${cylFace},#${botFace},#${topFace}))`);
    const solid = add(`MANIFOLD_SOLID_BREP('cyl_${k}',#${shell})`);
    solids.push(solid);
  }
  const uLen = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
  const uAng = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
  const unc = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-06),#${uLen},'distance_accuracy_value','confusion accuracy')`);
  const ctx = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${unc}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#${uLen},#${uAng}))REPRESENTATION_CONTEXT('Context3D','3D Context'))`);
  add(`ADVANCED_BREP_SHAPE_REPRESENTATION('cyls',(${solids.map(s => `#${s}`).join(',')}),#${ctx})`);
  return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('BaroCSS'),'2;1');\nFILE_NAME('cyls.step','2026-12-01',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
}

test('64-hole plate STEP round-trip preserves exact topology, volume, centroid, and validity (#962)', () => {
  const rows = 8, cols = 8, pitch = 12, r = 3, pad = 10;
  const W = cols * pitch + pad * 2, H = rows * pitch + pad * 2;
  const holes = [];
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const cx = pad + j * pitch + pitch / 2;
      const cy = pad + i * pitch + pitch / 2;
      holes.push([{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }]);
    }
  }
  const out = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [W, H], holes },
      { id: 'e', kind: 'extrude', sketch: 's', height: 8 },
    ],
  }).outputs[0];

  const text = exportStep(out, { name: 'plate_64_holes' });
  const back = importStep(text);
  const report = checkBrep(back);
  assert.equal(report.valid, true, `invalid imported multi-hole plate: ${report.issues.join('; ')}`);
  assert.equal(back.faces.length, out.brep.faces.length);
  assert.equal(back.edges.length, out.brep.edges.length);
  assert.equal(back.vertices.length, out.brep.vertices.length);

  const expectedMass = brepMassProperties(out.brep, 1, { segmentsPerQuarter: 24 });
  const actualMass = brepMassProperties(back, 1, { segmentsPerQuarter: 24 });
  assert.ok(Math.abs(actualMass.volume - expectedMass.volume) <= 1e-7 * expectedMass.volume);
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs(actualMass.centroid[k] - expectedMass.centroid[k]) <= 1e-6);
  }
});

test('100 periodic-seam cylinders import validly with exact face/shell order and mass (#962)', () => {
  const count = 100;
  const text = makePeriodicCylindersStep(count);
  const back = importStep(text);
  const report = checkBrep(back);
  assert.equal(report.valid, true, `invalid periodic cylinders: ${report.issues.join('; ')}`);
  assert.equal(back.bodies.length, count);
  assert.equal(back.shells.length, count);
  // Each cylinder splits its single periodic face into 2 halves + 2 caps = 4 faces, 6 edges, 4 vertices.
  assert.equal(back.faces.length, count * 4);
  assert.equal(back.edges.length, count * 6);
  assert.equal(back.vertices.length, count * 4);

  // Verify exact face ordering preserved per cylinder: cyl#1, cyl#2, bot, top.
  assert.deepEqual(
    back.faces.slice(0, 4).map(f => f.name),
    ['cyl0#1', 'cyl0#2', 'bot0', 'top0'],
  );
  assert.deepEqual(
    back.faces.slice(-4).map(f => f.name),
    [`cyl${count - 1}#1`, `cyl${count - 1}#2`, `bot${count - 1}`, `top${count - 1}`],
  );

  const mass = brepMassProperties(back, 1, { segmentsPerQuarter: 24 });
  const expectedVolume = count * Math.PI * 25 * 10;
  assert.ok(
    Math.abs(mass.volume - expectedVolume) <= 1e-6 * expectedVolume,
    `expected volume ${expectedVolume}, got ${mass.volume}`,
  );
});
