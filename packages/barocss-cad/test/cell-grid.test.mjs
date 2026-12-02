import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  cellGridOperation,
  CellGridError,
  checkBrep,
  evaluateCadPart,
  faceGeometry,
  loadCadPart,
  saveCadPart,
  tessellateBrep,
} from '../dist/index.js';

const doc = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

function assertStrictSolid(brep, label) {
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `${label}: strict B-rep failed: ${check.issues.join('; ')}`);
  assert.equal(brep.bodies.length, 1, `${label}: expected 1 body`);
  assert.equal(brep.bodies[0].kind, 'solid', `${label}: expected solid body`);
  assert.ok(brep.shells.every(s => s.closed), `${label}: all shells must be closed`);
  const mass = brepMassProperties(brep, 1);
  assert.ok(Number.isFinite(mass.volume) && mass.volume > 0, `${label}: expected positive volume`);
  const mesh = tessellateBrep(brep);
  assert.ok(mesh && mesh.faces.length > 0, `${label}: tessellation failed`);
  return { brep, check, mass, mesh };
}

function makePlate(w = 60, d = 60, h = 10) {
  return doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: h },
  ]);
}

function topFaceOf(brep) {
  const f = brep.faces.find(face => {
    const g = faceGeometry(face);
    return g.kind === 'plane' && g.n[2] > 0.99;
  });
  assert.ok(f, 'expected +Z planar top face');
  return f;
}

test('cell-grid planar raised & cut across diamond, hex, square, and circle shapes', () => {
  const baseRes = evaluateCadPart(makePlate(50, 50, 10));
  const baseVol = brepMassProperties(baseRes.outputs[0].brep, 1).volume;

  for (const cellShape of ['diamond', 'hex', 'square', 'circle']) {
    for (const mode of ['raised', 'cut']) {
      const res = evaluateCadPart(doc([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] },
        { id: 'plate', kind: 'extrude', sketch: 'sk', height: 10 },
        {
          id: 'cg',
          kind: 'cell-grid',
          target: 'plate',
          face: topFaceOf(baseRes.outputs[0].brep).name,
          mode,
          cellShape,
          cellSize: 4,
          wallWidth: 2,
          depth: 1.5,
          margin: 3,
        },
      ]));
      const { mass } = assertStrictSolid(res.outputs[0].brep, `planar ${mode} ${cellShape}`);
      if (mode === 'raised') {
        assert.ok(mass.volume > baseVol + 10, `${cellShape} raised should add solid volume (base=${baseVol}, got=${mass.volume})`);
      } else {
        assert.ok(mass.volume < baseVol - 10, `${cellShape} cut should remove solid volume (base=${baseVol}, got=${mass.volume})`);
      }
    }
  }
});

test('cell-grid planar through-cut perforations increase shell genus and open matching back-face loops', () => {
  const baseRes = evaluateCadPart(makePlate(40, 40, 6));
  const baseBrep = baseRes.outputs[0].brep;
  const topName = topFaceOf(baseBrep).name;

  for (const cellShape of ['square', 'diamond', 'hex', 'circle']) {
    const res = evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 6 },
      {
        id: 'cg',
        kind: 'cell-grid',
        target: 'plate',
        face: topName,
        mode: 'cut',
        cellShape,
        cellSize: 4,
        ribWidth: 2,
        through: true,
        margin: 4,
      },
    ]));
    const { brep, check, mass } = assertStrictSolid(res.outputs[0].brep, `through ${cellShape}`);
    assert.ok(mass.volume < brepMassProperties(baseBrep, 1).volume - 50, `through ${cellShape} should subtract full depth`);
    const topF = brep.faces.find(f => faceGeometry(f).kind === 'plane' && faceGeometry(f).n[2] > 0.99);
    const botF = brep.faces.find(f => faceGeometry(f).kind === 'plane' && faceGeometry(f).n[2] < -0.99);
    assert.ok(topF && botF);
    const holeCount = topF.loops.length - 1;
    assert.ok(holeCount >= 4, `expected multiple through holes (${holeCount})`);
    assert.equal(botF.loops.length - 1, holeCount, 'back face should have matching inner loops');
    assert.equal(check.topology[0].genus, holeCount, 'genus should equal through-hole count');
  }
});

test('cell-grid drafted raised bumps and cut pockets maintain strict B-rep validity', () => {
  const baseRes = evaluateCadPart(makePlate(40, 40, 10));
  const topName = topFaceOf(baseRes.outputs[0].brep).name;

  for (const cellShape of ['square', 'hex', 'diamond', 'circle']) {
    for (const mode of ['raised', 'cut']) {
      const res = evaluateCadPart(doc([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
        { id: 'plate', kind: 'extrude', sketch: 'sk', height: 10 },
        {
          id: 'cg',
          kind: 'cell-grid',
          target: 'plate',
          face: topName,
          mode,
          cellShape,
          cellSize: 5,
          wallWidth: 2,
          depth: 2,
          draft: 12,
          margin: 4,
        },
      ]));
      assertStrictSolid(res.outputs[0].brep, `drafted ${mode} ${cellShape}`);
    }
  }
});

test('cell-grid boundary margin & sketch/region bounds keep complete cells strictly interior with zero partial boundary notches', () => {
  const baseRes = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 60] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
    { id: 'hole', kind: 'hole', target: 'plate', face: 'plate.top', radius: 6, center: [30, 30] },
  ]));
  const brepWithHole = baseRes.outputs[0].brep;
  const top = topFaceOf(brepWithHole);

  const out = cellGridOperation(brepWithHole, top, {
    mode: 'cut',
    cellShape: 'hex',
    pitch: 5,
    cellSize: 3.5,
    depth: 1.5,
    margin: 4,
  });
  assertStrictSolid(out.brep, 'planar cut with existing hole + 4mm margin');

  // Verify every new vertex on top plane stays at least 4mm inside [0, 60]x[0, 60] and 4mm clear of r=6 center hole at (30, 30).
  const cgVerts = out.brep.vertices.filter(v => v.id.startsWith('cg'));
  assert.ok(cgVerts.length > 0);
  for (const v of cgVerts) {
    const [x, y] = v.point;
    assert.ok(x >= 4 - 1e-5 && x <= 56 + 1e-5, `vertex X=${x} violated 4mm outer margin`);
    assert.ok(y >= 4 - 1e-5 && y <= 56 + 1e-5, `vertex Y=${y} violated 4mm outer margin`);
    const distHole = Math.hypot(x - 30, y - 30);
    assert.ok(distHole >= 6 + 4 - 1e-5, `vertex radius=${distHole} violated 4mm inner hole margin`);
  }

  // Sketch-bounded circular cell grid region on planar top face.
  const skBounded = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 60] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
    { id: 'boundSk', kind: 'sketch', profile: 'circle', center: [30, 30], radius: 18, plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    {
      id: 'cg',
      kind: 'cell-grid',
      target: 'plate',
      face: 'plate.top',
      mode: 'raised',
      cellShape: 'diamond',
      cellSize: 3,
      wallWidth: 1.5,
      depth: 1,
      margin: 2,
      sketch: 'boundSk',
    },
  ]));
  const { brep: skBrep } = assertStrictSolid(skBounded.outputs[0].brep, 'sketch-bounded diamond grip pad');
  for (const v of skBrep.vertices.filter(vx => vx.id.includes('cg0_v'))) {
    const distCenter = Math.hypot(v.point[0] - 30, v.point[1] - 30);
    assert.ok(distCenter <= 18 - 2 + 1e-4, `sketch-bounded cell escaped r=16 safe disc (${distCenter})`);
  }
});

test('cell-grid cylindrical knurl grip pad & radial through-cut hollow sleeve pass strict B-rep', () => {
  // 1) Extruded cylinder (two 180-deg half-cylinder faces) with diamond raised knurl pad on one half-cylinder wall.
  const cylRes = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 18 },
    { id: 'cyl', kind: 'extrude', sketch: 'sk', height: 36 },
  ]));
  const cylBrep = cylRes.outputs[0].brep;
  const halfCylFace = cylBrep.faces.find(f => faceGeometry(f).kind === 'cylinder');
  assert.ok(halfCylFace, 'expected cylindrical side face');

  const raisedKnurl = cellGridOperation(cylBrep, halfCylFace, {
    mode: 'raised',
    cellShape: 'diamond',
    cellSize: 3.5,
    wallWidth: 1.5,
    depth: 1.0,
    margin: 3,
    draft: 5,
  });
  assert.ok(raisedKnurl.report.cellCount >= 12, `expected dense cylindrical knurl cells, got ${raisedKnurl.report.cellCount}`);
  assertStrictSolid(raisedKnurl.brep, 'cylindrical raised diamond knurl');

  // 2) Full 360-deg revolved cylinder face with circumferential hex raised grip ring.
  const revRes = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [16, 30], plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] } },
    { id: 'knob', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ]));
  const revBrep = revRes.outputs[0].brep;
  const fullCylFace = revBrep.faces.find(f => faceGeometry(f).kind === 'cylinder');
  assert.ok(fullCylFace, 'expected revolved full cylindrical face');

  const revGrid = cellGridOperation(revBrep, fullCylFace, {
    mode: 'cut',
    cellShape: 'hex',
    cellSize: 4,
    wallWidth: 2,
    depth: 1.2,
    margin: 3,
  });
  assert.ok(revGrid.report.cellCount >= 12, `expected full-turn hex grid cells, got ${revGrid.report.cellCount}`);
  assertStrictSolid(revGrid.brep, 'full-360 revolved cylinder cut hex grid');

  // 3) Radial through-cut perforation on a hollow cylindrical sleeve (outer R=20, inner R=14).
  const sleeveRes = evaluateCadPart(doc([
    { id: 'skOut', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'outerCyl', kind: 'extrude', sketch: 'skOut', height: 32 },
    { id: 'skIn', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 14 },
    { id: 'innerCyl', kind: 'extrude', sketch: 'skIn', height: 32 },
    { id: 'sleeve', kind: 'difference', target: 'outerCyl', tool: 'innerCyl' },
  ]));
  const sleeveBrep = sleeveRes.outputs[0].brep;
  const outerWall = sleeveBrep.faces.find(f => {
    const g = faceGeometry(f);
    return g.kind === 'cylinder' && g.out === 1;
  });
  assert.ok(outerWall, 'expected outer cylindrical wall on sleeve');

  const throughSleeve = cellGridOperation(sleeveBrep, outerWall, {
    mode: 'cut',
    cellShape: 'square',
    cellSize: 4,
    wallWidth: 2,
    through: true,
    margin: 4,
  });
  assert.ok(throughSleeve.report.cellCount >= 6);
  assertStrictSolid(throughSleeve.brep, 'hollow cylinder sleeve radial through perforations');
});

test('cell-grid conformal curved NURBS extrusion face passes strict B-rep', () => {
  const curvedRes = evaluateCadPart(doc([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      closed: true,
      segments: [
        { kind: 'line', start: [0, 0], end: [40, 0] },
        { kind: 'line', start: [40, 0], end: [40, 12] },
        {
          kind: 'nurbs',
          start: [40, 12],
          end: [0, 12],
          degree: 3,
          knots: [0, 0, 0, 0, 1, 1, 1, 1],
          controlPoints: [[40, 12], [28, 19], [12, 19], [0, 12]],
          weights: [1, 1, 1, 1],
        },
        { kind: 'line', start: [0, 12], end: [0, 0] },
      ],
    },
    { id: 'wave', kind: 'extrude', sketch: 'sk', height: 24 },
  ]));
  const waveBrep = curvedRes.outputs[0].brep;
  const curvedFace = waveBrep.faces.find(f => faceGeometry(f).kind === 'other');
  assert.ok(curvedFace, 'expected smooth curved spline side face');

  const curvedGrid = cellGridOperation(waveBrep, curvedFace, {
    mode: 'raised',
    cellShape: 'diamond',
    cellSize: 3.5,
    wallWidth: 1.5,
    depth: 0.8,
    margin: 2.5,
  });
  assert.ok(curvedGrid.report.cellCount >= 6, `expected cells on curved spline face, got ${curvedGrid.report.cellCount}`);
  assertStrictSolid(curvedGrid.brep, 'curved spline NURBS face raised diamond grid');
});

test('cell-grid dense 1,000-cell planar grids execute cleanly and pass strict B-rep within latency budget', () => {
  // Exact 40 x 25 = 1,000 square cells inside a 108 x 68 plate (cellSize=1.5, wallWidth=0.5, pitch=2.0, margin=4 => safe box [4..104] x [4..64] -> 100 x 60, Wait: 50 x 30 = 1500! So with margin=4 on 88 x 58: safe 80 x 50 / 2.0 = 40 x 25 = 1,000 cells!).
  const plate88 = evaluateCadPart(makePlate(88, 58, 8)).outputs[0].brep;
  const top = topFaceOf(plate88);

  const t0 = performance.now();
  const cut1000 = cellGridOperation(plate88, top, {
    mode: 'cut',
    cellShape: 'square',
    cellSize: 1.5,
    wallWidth: 0.5,
    depth: 1.2,
    margin: 4,
  });
  const dtCut = performance.now() - t0;
  assert.equal(cut1000.report.cellCount, 1000, `expected exact 1000 square cells, got ${cut1000.report.cellCount}`);
  assertStrictSolid(cut1000.brep, '1,000-cell planar cut square grid');
  assert.ok(dtCut < 10_000, `1,000-cell cut grid took too long: ${dtCut.toFixed(1)} ms`);

  const t1 = performance.now();
  const raised1000 = cellGridOperation(plate88, top, {
    mode: 'raised',
    cellShape: 'square',
    cellSize: 1.5,
    wallWidth: 0.5,
    depth: 1.0,
    margin: 4,
  });
  const dtRaised = performance.now() - t1;
  assert.equal(raised1000.report.cellCount, 1000, `expected exact 1000 raised square cells, got ${raised1000.report.cellCount}`);
  assertStrictSolid(raised1000.brep, '1,000-cell planar raised square grid');
  assert.ok(dtRaised < 10_000, `1,000-cell raised grid took too long: ${dtRaised.toFixed(1)} ms`);
});

test('cell-grid typed refusals for invalid params, boundary collapse, missing face, and excessive cells (>1000)', () => {
  const plateRes = evaluateCadPart(makePlate(60, 60, 8));
  const plateBrep = plateRes.outputs[0].brep;
  const top = topFaceOf(plateBrep);

  // Direct kernel refusals
  assert.throws(
    () => cellGridOperation(plateBrep, top, { mode: 'raised', cellShape: 'square', pitch: 5, through: true }),
    err => err instanceof CellGridError && err.code === 'CELL_GRID_PARAMETER',
  );
  assert.throws(
    () => cellGridOperation(plateBrep, top, { mode: 'cut', cellShape: 'hex', cellSize: 4, wallWidth: 1, ribWidth: 2, depth: 2 }),
    err => err instanceof CellGridError && err.code === 'CELL_GRID_PARAMETER',
  );
  assert.throws(
    () => cellGridOperation(plateBrep, top, { mode: 'raised', cellShape: 'diamond', cellSize: 2, wallWidth: 0.5, depth: 5, draft: 30 }),
    err => err instanceof CellGridError && err.code === 'CELL_GRID_PARAMETER',
  );
  assert.throws(
    () => cellGridOperation(plateBrep, top, { mode: 'cut', cellShape: 'square', cellSize: 10, wallWidth: 2, depth: 2, margin: 28 }),
    err => err instanceof CellGridError && err.code === 'CELL_GRID_BOUNDS',
  );
  assert.throws(
    () => cellGridOperation(plateBrep, 'missing.face', { mode: 'cut', cellShape: 'square', pitch: 6, depth: 2 }),
    err => err instanceof CellGridError && err.code === 'CELL_GRID_FACES',
  );
  assert.throws(
    () => cellGridOperation(plateBrep, top, { mode: 'cut', cellShape: 'square', cellSize: 1.0, wallWidth: 0.4, depth: 1, margin: 2 }),
    err => err instanceof CellGridError && err.code === 'CELL_GRID_CELL_LIMIT',
  );

  // Solid cylinder through-cut without coaxial bore -> clean unsupported refusal
  const cylRes = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
    { id: 'cyl', kind: 'extrude', sketch: 'sk', height: 20 },
  ])).outputs[0].brep;
  const cylFace = cylRes.faces.find(f => faceGeometry(f).kind === 'cylinder');
  assert.throws(
    () => cellGridOperation(cylRes, cylFace, { mode: 'cut', cellShape: 'square', cellSize: 4, wallWidth: 2, through: true, margin: 2 }),
    err => err instanceof CellGridError && err.code === 'CELL_GRID_UNSUPPORTED_FACE',
  );

  // Through evaluateCadPart -> bracketed code preserved
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
      { id: 'cg', kind: 'cell-grid', target: 'plate', face: top.name, mode: 'cut', cellShape: 'square', cellSize: 0.8, wallWidth: 0.3, depth: 1, margin: 1 },
    ])),
    err => /\[CELL_GRID_CELL_LIMIT\]/.test(err.message),
  );
});

test('cell-grid native saveCadPart -> loadCadPart round-trip preserves exact geometry and strict B-rep', () => {
  const initialDoc = doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
    {
      id: 'cg',
      kind: 'cell-grid',
      target: 'plate',
      face: 'plate.top',
      mode: 'raised',
      cellShape: 'diamond',
      cellSize: 3.5,
      wallWidth: 1.5,
      depth: 1.2,
      draft: 6,
      margin: 4,
      angle: 15,
    },
  ]);

  const initial = evaluateCadPart(initialDoc);
  const vol1 = brepMassProperties(initial.outputs[0].brep, 1).volume;
  const saved = saveCadPart(initial);
  const reopened = loadCadPart(saved);
  const { mass } = assertStrictSolid(reopened.outputs[0].brep, 'saveCadPart -> loadCadPart cell-grid round-trip');
  assert.ok(Math.abs(mass.volume - vol1) < 1e-6, `volume drifted after round-trip: ${vol1} vs ${mass.volume}`);
});
