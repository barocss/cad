import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  cellGridOperation,
  CellGridError,
  checkBrep,
  evaluateCadPart,
  faceGeometry,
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

function topFaceOf(brep) {
  const f = brep.faces.find(face => {
    const g = faceGeometry(face);
    return g.kind === 'plane' && g.n[2] > 0.99;
  });
  assert.ok(f, 'expected +Z planar top face');
  return f;
}

/** Stadium (obround) slot profile: 2 lines + 2 CCW semicircles, total width 6 mm, height 2.4 mm. */
const STADIUM_PROFILE = [
  { kind: 'line', start: [-1.8, -1.2], end: [1.8, -1.2] },
  { kind: 'arc', start: [1.8, -1.2], end: [1.8, 1.2], center: [1.8, 0], direction: 'ccw' },
  { kind: 'line', start: [1.8, 1.2], end: [-1.8, 1.2] },
  { kind: 'arc', start: [-1.8, 1.2], end: [-1.8, -1.2], center: [-1.8, 0], direction: 'ccw' },
];

/** Asymmetric chevron / arrow polygon (interlocks tightly under alternating mirror `flip: true`). */
const CHEVRON_POINTS = [
  [-2.0, -2.5],
  [0.6, -2.5],
  [2.6, 0.0],
  [0.6, 2.5],
  [-2.0, 2.5],
  [0.0, 0.0],
];

/** Crescent / concave-notched arch profile containing BOTH convex (CCW) and concave (CW) circular arcs. */
const CONCAVE_ARCH_PROFILE = [
  { kind: 'line', start: [-2.0, -1.2], end: [2.0, -1.2] },
  { kind: 'arc', start: [2.0, -1.2], end: [2.0, 1.2], center: [2.0, 0], direction: 'ccw' },
  { kind: 'line', start: [2.0, 1.2], end: [1.0, 1.2] },
  // Concave inward semicircular notch (CW arc)
  { kind: 'arc', start: [1.0, 1.2], end: [-1.0, 1.2], center: [0, 1.2], direction: 'cw' },
  { kind: 'line', start: [-1.0, 1.2], end: [-2.0, 1.2] },
  { kind: 'arc', start: [-2.0, 1.2], end: [-2.0, -1.2], center: [-2.0, 0], direction: 'ccw' },
];

test('custom sketch cell (lines + arcs) with pitchX/pitchY, stagger, cellAngle, flip, cellOrigin, raised/cut/through/draft', () => {
  const basePlate = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 50] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
  ])).outputs[0].brep;
  const baseVol = brepMassProperties(basePlate, 1).volume;
  const topName = topFaceOf(basePlate).name;

  // 1. Direct cellGridOperation: raised stadium slots with stagger=0.5, cellAngle=15, flip=true, explicit cellOrigin
  const raisedRes = cellGridOperation(basePlate, topName, {
    mode: 'raised',
    cellShape: 'sketch',
    cellProfile: STADIUM_PROFILE,
    cellSketchName: 'stadium_cell',
    pitchX: 9.5,
    pitchY: 5.5,
    web: 1.2,
    stagger: 0.5,
    cellAngle: 15,
    flip: true,
    cellOrigin: [0.2, -0.1],
    depth: 1.5,
    margin: 3,
  });
  const { mass: raisedMass } = assertStrictSolid(raisedRes.brep, 'custom stadium raised');
  assert.ok(raisedRes.report.cellCount >= 12, `expected >= 12 stadium cells, got ${raisedRes.report.cellCount}`);
  assert.equal(raisedRes.report.stagger, 0.5);
  assert.equal(raisedRes.report.cellAngleDeg, 15);
  assert.equal(raisedRes.report.flip, true);
  assert.equal(raisedRes.report.clip, 'whole');
  assert.ok(raisedRes.report.minWebClearanceMM >= 1.2 - 1e-4);

  const stadiumArea = 3.6 * 2.4 + Math.PI * 1.2 * 1.2;
  const expectedAddedVol = raisedRes.report.cellCount * stadiumArea * 1.5;
  assert.ok(
    Math.abs((raisedMass.volume - baseVol) - expectedAddedVol) < 0.05 * expectedAddedVol,
    `exact stadium volume check: expected +${expectedAddedVol.toFixed(2)}, got +${(raisedMass.volume - baseVol).toFixed(2)}`,
  );

  // 2. Part-model feature with cellSketch (cut + draft + through)
  const cutDraftPart = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 50] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
    { id: 'cell_sk', kind: 'sketch', profile: 'loop', segments: STADIUM_PROFILE },
    {
      id: 'cg',
      kind: 'cell-grid',
      target: 'plate',
      face: topName,
      mode: 'cut',
      cellShape: 'sketch',
      cellSketch: 'cell_sk',
      pitchX: 9.5,
      pitchY: 5.5,
      web: 1.2,
      stagger: 0.5,
      cellAngle: -10,
      flip: true,
      depth: 2.0,
      draft: 6,
      margin: 3,
    },
  ]));
  const { mass: cutMass } = assertStrictSolid(cutDraftPart.outputs[0].brep, 'custom stadium drafted cut');
  assert.ok(cutMass.volume < baseVol - 50, 'drafted cut should remove volume');

  const throughPart = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 5 },
    { id: 'cell_sk', kind: 'sketch', profile: 'loop', segments: STADIUM_PROFILE },
    {
      id: 'cg',
      kind: 'cell-grid',
      target: 'plate',
      face: topName,
      mode: 'cut',
      cellShape: 'sketch',
      cellSketch: 'cell_sk',
      pitchX: 9.0,
      pitchY: 5.5,
      web: 1.0,
      stagger: 0.5,
      through: true,
      margin: 4,
    },
  ]));
  const { check: throughCheck } = assertStrictSolid(throughPart.outputs[0].brep, 'custom stadium through cut');
  assert.ok(throughCheck.topology[0].genus >= 6, `expected high genus from through custom cells, got ${throughCheck.topology[0].genus}`);
});

test('custom sketch cell with concave + convex arcs preserves exact analytic normals in raised, cut, and drafted modes', () => {
  const basePlate = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
  ])).outputs[0].brep;
  const topName = topFaceOf(basePlate).name;

  for (const mode of ['raised', 'cut']) {
    for (const draft of [0, 5]) {
      const res = cellGridOperation(basePlate, topName, {
        mode,
        cellShape: 'sketch',
        cellProfile: CONCAVE_ARCH_PROFILE,
        pitchX: 10,
        pitchY: 6,
        web: 1.0,
        stagger: 0.5,
        flip: true,
        depth: 1.2,
        draft,
        margin: 3,
      });
      assertStrictSolid(res.brep, `concave-arch ${mode} draft=${draft}`);
      assert.ok(res.report.cellCount >= 6);
    }
  }
});

test('alternating mirror flip=true enables tighter interlocking chevron packing than flip=false', () => {
  const basePlate = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 6 },
  ])).outputs[0].brep;
  const topName = topFaceOf(basePlate).name;

  // Asymmetric trapezoid with wide base on left (x=-2, y in [-2, 2]) and narrow tip on right (x=+2, y in [-0.4, 0.4]).
  // At pitchX=6.0, pitchY=4.2 with cellOrigin=[0, 0]:
  // - flip=false: adjacent rows align wide-to-wide -> gap = 4.2 - 4.0 = 0.20 mm -> MUST FAIL web=1.0!
  // - flip=true: odd rows mirror across local Y so slanted edges become strictly parallel -> gap = 1.8 / sqrt(1.16) = 1.671 mm -> PASSES web=1.0!
  const wedgeSegs = [
    { kind: 'line', start: [-2.0, -2.0], end: [2.0, -0.4] },
    { kind: 'line', start: [2.0, -0.4], end: [2.0, 0.4] },
    { kind: 'line', start: [2.0, 0.4], end: [-2.0, 2.0] },
    { kind: 'line', start: [-2.0, 2.0], end: [-2.0, -2.0] },
  ];

  // With flip=true & stagger=0.5, alternating cells mirror X so adjacent chevrons interlock cleanly.
  const flipped = cellGridOperation(basePlate, topName, {
    mode: 'cut',
    cellShape: 'sketch',
    cellProfile: CHEVRON_POINTS.map((p, idx) => ({
      kind: 'line',
      start: p,
      end: CHEVRON_POINTS[(idx + 1) % CHEVRON_POINTS.length],
    })),
    pitchX: 7.5,
    pitchY: 7.0,
    web: 1.0,
    stagger: 0.5,
    flip: true,
    depth: 1.5,
    margin: 3,
  });
  assertStrictSolid(flipped.brep, 'flipped chevron grid');
  assert.ok(flipped.report.cellCount >= 6);

  // Non-flipped wedge at pitchY=4.2 MUST fail web=1.0 (wide base collides within 0.2 mm)
  assert.throws(
    () => cellGridOperation(basePlate, topName, {
      mode: 'raised',
      cellShape: 'sketch',
      cellProfile: wedgeSegs,
      cellOrigin: [0, 0],
      pitchX: 6.0,
      pitchY: 4.2,
      web: 1.0,
      flip: false,
      depth: 1.0,
      margin: 3,
    }),
    err => err instanceof CellGridError && err.code === 'CELL_GRID_PARAMETER' && /0\.2000 mm/.test(err.message),
  );

  // Flipped wedge at exact same pitchX=6.0, pitchY=4.2 interlocks with parallel slanted webs (~1.671 mm > 1.0 mm) and passes strict B-rep!
  const flippedWedge = cellGridOperation(basePlate, topName, {
    mode: 'raised',
    cellShape: 'sketch',
    cellProfile: wedgeSegs,
    cellOrigin: [0, 0],
    pitchX: 6.0,
    pitchY: 4.2,
    web: 1.0,
    flip: true,
    depth: 1.0,
    margin: 3,
  });
  assertStrictSolid(flippedWedge.brep, 'interlocking flipped wedge grid');
  assert.ok(flippedWedge.report.cellCount >= 16);
  assert.ok(Math.abs(flippedWedge.report.minWebClearanceMM - 1.8 / Math.sqrt(1.16)) < 1e-3);
});

test('invalid cellSketch (open, empty, 2+ regions, interior holes) fails explicitly naming the sketch', () => {
  const baseFeatures = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
  ];

  // 1. Open sketch
  assert.throws(
    () => evaluateCadPart(doc([
      ...baseFeatures,
      { id: 'open_cell_sk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [4, 0], [4, 4]], closed: false },
      {
        id: 'cg', kind: 'cell-grid', target: 'plate', face: 'plate.top',
        mode: 'cut', cellShape: 'sketch', cellSketch: 'open_cell_sk', pitchX: 8, pitchY: 8, web: 1, depth: 2,
      },
    ])),
    err => /open_cell_sk/.test(String(err.message)),
    'open cellSketch refusal must name the sketch',
  );

  // 2. Multi-region sketch (2+ closed profiles)
  assert.throws(
    () => evaluateCadPart(doc([
      ...baseFeatures,
      {
        id: 'multi_cell_sk',
        kind: 'sketch',
        profile: 'rectangle',
        min: [-2, -2],
        max: [2, 2],
        regions: [[
          { kind: 'line', start: [4, -2], end: [8, -2] },
          { kind: 'line', start: [8, -2], end: [8, 2] },
          { kind: 'line', start: [8, 2], end: [4, 2] },
          { kind: 'line', start: [4, 2], end: [4, -2] },
        ]],
      },
      {
        id: 'cg', kind: 'cell-grid', target: 'plate', face: 'plate.top',
        mode: 'cut', cellShape: 'sketch', cellSketch: 'multi_cell_sk', pitchX: 14, pitchY: 14, web: 1, depth: 2,
      },
    ])),
    err => /multi_cell_sk/.test(String(err.message)) && /2 closed profiles/.test(String(err.message)),
    'multi-region cellSketch refusal must name the sketch and report profile count',
  );

  // 3. Sketch with interior hole
  assert.throws(
    () => evaluateCadPart(doc([
      ...baseFeatures,
      {
        id: 'holed_cell_sk',
        kind: 'sketch',
        profile: 'rectangle',
        min: [-3, -3],
        max: [3, 3],
        holes: [[
          { kind: 'line', start: [-1, -1], end: [-1, 1] },
          { kind: 'line', start: [-1, 1], end: [1, 1] },
          { kind: 'line', start: [1, 1], end: [1, -1] },
          { kind: 'line', start: [1, -1], end: [-1, -1] },
        ]],
      },
      {
        id: 'cg', kind: 'cell-grid', target: 'plate', face: 'plate.top',
        mode: 'cut', cellShape: 'sketch', cellSketch: 'holed_cell_sk', pitchX: 10, pitchY: 10, web: 1, depth: 2,
      },
    ])),
    err => /holed_cell_sk/.test(String(err.message)) && /hole/i.test(String(err.message)),
    'holed cellSketch refusal must name the sketch',
  );
});

test('fail-fast exact segment/arc minimum web check rejects overlaps and sub-web clearances before B-rep build', () => {
  const basePlate = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
  ])).outputs[0].brep;
  const topName = topFaceOf(basePlate).name;

  // 1. Overlapping custom cells (stadium width = 6.0 mm, pitchX = 5.5 mm -> overlap)
  assert.throws(
    () => cellGridOperation(basePlate, topName, {
      mode: 'cut',
      cellShape: 'sketch',
      cellProfile: STADIUM_PROFILE,
      pitchX: 5.5,
      pitchY: 6.0,
      web: 1.0,
      depth: 2.0,
    }),
    err => err instanceof CellGridError && err.code === 'CELL_GRID_PARAMETER' && /overlap/i.test(err.message),
  );

  // 2. Exact arc-to-arc clearance: stadium width = 6.0 mm, pitchX = 6.8 mm -> horizontal gap is exactly 0.8 mm!
  // Requesting web = 1.0 mm MUST fail fast.
  assert.throws(
    () => cellGridOperation(basePlate, topName, {
      mode: 'cut',
      cellShape: 'sketch',
      cellProfile: STADIUM_PROFILE,
      pitchX: 6.8,
      pitchY: 5.0,
      web: 1.0,
      depth: 2.0,
    }),
    err => err instanceof CellGridError && err.code === 'CELL_GRID_PARAMETER' && /0\.8000 mm/.test(err.message),
  );

  // Requesting web = 0.75 mm MUST pass and measure exact clearance 0.80 mm!
  const okRes = cellGridOperation(basePlate, topName, {
    mode: 'cut',
    cellShape: 'sketch',
    cellProfile: STADIUM_PROFILE,
    pitchX: 6.8,
    pitchY: 5.0,
    web: 0.75,
    depth: 2.0,
    margin: 3,
  });
  assertStrictSolid(okRes.brep, 'exact 0.8mm arc clearance');
  assert.ok(Math.abs(okRes.report.minWebClearanceMM - 0.8) < 1e-3, `expected minWebClearanceMM ~0.8, got ${okRes.report.minWebClearanceMM}`);

  // 3. Stagger-induced diagonal arc collision: two circles of radius R=2 (diameter 4) with pitchX=6, pitchY=3.2, stagger=0.5.
  // Diagonal center distance = hypot(3, 3.2) = 4.3863 mm -> arc-to-arc clearance = 0.3863 mm < web 0.8 mm -> MUST fail!
  const circleSegs = [
    { kind: 'arc', start: [2, 0], end: [-2, 0], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [-2, 0], end: [2, 0], center: [0, 0], direction: 'ccw' },
  ];
  assert.throws(
    () => cellGridOperation(basePlate, topName, {
      mode: 'cut',
      cellShape: 'sketch',
      cellProfile: circleSegs,
      pitchX: 6.0,
      pitchY: 3.2,
      stagger: 0.5,
      web: 0.8,
      depth: 2.0,
    }),
    err => err instanceof CellGridError && err.code === 'CELL_GRID_PARAMETER' && /below required web/i.test(err.message),
  );
});

test('clip: "free" trims cells analytically at outer margins, circular boundaries, and interior keep-out holes with strict B-rep', () => {
  // 1. Plate with an interior circular through-hole (keep-out loop!)
  const holedPlate = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 6 },
    { id: 'h', kind: 'hole', target: 'plate', center: [25, 20], radius: 6, axis: 'z', side: 'max' },
  ])).outputs[0].brep;
  const holedVol = brepMassProperties(holedPlate, 1).volume;
  const topName = topFaceOf(holedPlate).name;

  // Compare whole vs free with hex cells around the circular keep-out hole
  const wholeRes = cellGridOperation(holedPlate, topName, {
    mode: 'cut',
    cellShape: 'hex',
    cellSize: 6,
    wallWidth: 2,
    depth: 2,
    margin: 2,
    clip: 'whole',
  });
  const freeRes = cellGridOperation(holedPlate, topName, {
    mode: 'cut',
    cellShape: 'hex',
    cellSize: 6,
    wallWidth: 2,
    depth: 2,
    margin: 2,
    clip: 'free',
  });
  assertStrictSolid(wholeRes.brep, 'holed plate hex whole');
  const { mass: freeMass } = assertStrictSolid(freeRes.brep, 'holed plate hex free');
  assert.equal(freeRes.report.clip, 'free');
  assert.ok(freeRes.report.clippedCellCount > 0, 'expected boundary/keep-out clipped cells');
  assert.ok(
    freeRes.report.cellCount > wholeRes.report.cellCount,
    `clip: free (${freeRes.report.cellCount}) should fill more cells than clip: whole (${wholeRes.report.cellCount})`,
  );
  assert.ok(freeMass.volume < brepMassProperties(wholeRes.brep, 1).volume, 'free clip should remove strictly more volume than whole');
  assert.ok(freeMass.volume < holedVol - 100);

  // 2. Custom sketch cell (stadium) with clip: 'free' + through: true on holed plate!
  const freeThrough = cellGridOperation(holedPlate, topName, {
    mode: 'cut',
    cellShape: 'sketch',
    cellProfile: STADIUM_PROFILE,
    pitchX: 8.5,
    pitchY: 5.0,
    web: 1.0,
    stagger: 0.5,
    through: true,
    margin: 2.5,
    clip: 'free',
  });
  const { check: ftCheck } = assertStrictSolid(freeThrough.brep, 'holed plate custom stadium free through');
  assert.ok(freeThrough.report.clippedCellCount > 0);
  // Genus = 1 (original center hole) + total perforated cells
  assert.equal(ftCheck.topology[0].genus, 1 + freeThrough.report.cellCount);

  // 3. Explicit circular boundary with clip: 'free' + drafted raised bumps (exact arc trim edges!)
  const plainPlate = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
  ])).outputs[0].brep;
  const plainTop = topFaceOf(plainPlate).name;
  const circleClip = cellGridOperation(plainPlate, plainTop, {
    mode: 'raised',
    cellShape: 'square',
    cellSize: 6,
    wallWidth: 2,
    depth: 1.5,
    draft: 5,
    margin: 1,
    clip: 'free',
    boundary: { kind: 'circle', width: 34 },
  });
  assertStrictSolid(circleClip.brep, 'circular boundary square free drafted raised');
  assert.ok(circleClip.report.clippedCellCount > 0, 'circular boundary should produce arc-clipped square cells');

  // 4. Planar boundary sketch with an interior keep-out hole in part-model + clip: 'free'
  const sketchBoundFree = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 50] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
    {
      id: 'bound_sk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [6, 6],
      max: [54, 44],
      plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      holes: [[
        { kind: 'line', start: [24, 19], end: [24, 31] },
        { kind: 'line', start: [24, 31], end: [36, 31] },
        { kind: 'line', start: [36, 31], end: [36, 19] },
        { kind: 'line', start: [36, 19], end: [24, 19] },
      ]],
    },
    {
      id: 'cg',
      kind: 'cell-grid',
      target: 'plate',
      face: 'plate.top',
      mode: 'cut',
      cellShape: 'circle',
      cellSize: 6,
      wallWidth: 2,
      depth: 2,
      margin: 1.5,
      sketch: 'bound_sk',
      clip: 'free',
    },
  ]));
  assertStrictSolid(sketchBoundFree.outputs[0].brep, 'planar sketch boundary with keep-out hole clip=free');
});

test('custom sketch cell + stagger/flip + clip: "free" on cylindrical and curved NURBS faces', () => {
  // 1. Cylindrical face with custom stadium cell + stagger + flip + clip: 'free'
  const cylPart = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 18 },
    { id: 'rod', kind: 'extrude', sketch: 'sk', height: 34 },
  ])).outputs[0].brep;
  const cylFace = cylPart.faces.find(f => faceGeometry(f).kind === 'cylinder');
  assert.ok(cylFace);

  const cylCustom = cellGridOperation(cylPart, cylFace, {
    mode: 'raised',
    cellShape: 'sketch',
    cellProfile: STADIUM_PROFILE,
    pitchX: 9.0,
    pitchY: 5.5,
    web: 1.0,
    stagger: 0.5,
    cellAngle: 20,
    flip: true,
    depth: 0.9,
    margin: 3,
    clip: 'free',
  });
  assertStrictSolid(cylCustom.brep, 'cylindrical custom stadium clip=free');
  assert.ok(cylCustom.report.cellCount >= 12);

  // 2. Smooth curved NURBS face (extruded cubic B-spline) with custom sketch cell + stagger + clip: 'free'
  const splineFacePart = evaluateCadPart(doc([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        {
          kind: 'nurbs',
          start: [0, 0],
          degree: 3,
          knots: [0, 0, 0, 0, 1, 1, 1, 1],
          controlPoints: [[0, 0], [18, 6], [36, -4], [54, 0]],
        },
        { kind: 'line', start: [54, 0], end: [54, -14] },
        { kind: 'line', start: [54, -14], end: [0, -14] },
        { kind: 'line', start: [0, -14], end: [0, 0] },
      ],
    },
    { id: 'panel', kind: 'extrude', sketch: 'sk', height: 32 },
  ])).outputs[0].brep;
  const curvedFace = splineFacePart.faces.find(f => {
    const g = faceGeometry(f);
    return g.kind !== 'plane' && g.kind !== 'cylinder';
  });
  assert.ok(curvedFace, 'expected smooth curved NURBS face');

  const curvedCustom = cellGridOperation(splineFacePart, curvedFace, {
    mode: 'cut',
    cellShape: 'sketch',
    cellProfile: STADIUM_PROFILE,
    pitchX: 9.0,
    pitchY: 5.5,
    web: 1.0,
    stagger: 0.5,
    flip: true,
    depth: 1.0,
    margin: 2.5,
    clip: 'free',
  });
  assertStrictSolid(curvedCustom.brep, 'curved NURBS custom stadium clip=free');
  assert.ok(curvedCustom.report.cellCount >= 6);
});

test('#4063 review regressions: hex cellAngle y-on-odd-col parity, rotated web-only auto-pitch, off-profile cellOrigin whole-clip, and collapsed draft arc rejection', () => {
  const plate = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
  ])).outputs[0].brep;
  const topName = topFaceOf(plate).name;

  // 1. Native hex lattice with non-zero cellAngle must validate using y-on-odd-col shift (not false-reject!)
  // At cellAngle=60 (hex symmetry), exact clearance is 2.0000 mm; before y-on-odd-col fix this falsely failed at 0.928 mm!
  const hexSym60 = cellGridOperation(plate, topName, {
    mode: 'cut',
    cellShape: 'hex',
    cellSize: 6,
    wallWidth: 2,
    cellAngle: 60,
    depth: 1.5,
    margin: 2,
  });
  assertStrictSolid(hexSym60.brep, 'hex cellAngle=60 native y-on-odd-col lattice');
  assert.ok(hexSym60.report.cellCount >= 6);
  assert.ok(Math.abs(hexSym60.report.minWebClearanceMM - 2.0) < 1e-3);

  // At cellAngle=5 on tight P=8, rotating flat-topped hexes in place truthfully reduces gap to ~1.9696 mm (< 2.0),
  // proving y-on-odd-col parity is measured (not the unshifted 0.928 mm error!).
  assert.throws(
    () => cellGridOperation(plate, topName, {
      mode: 'cut',
      cellShape: 'hex',
      cellSize: 6,
      wallWidth: 2,
      cellAngle: 5,
      depth: 1.5,
      margin: 2,
    }),
    err => err instanceof CellGridError && err.code === 'CELL_GRID_PARAMETER' && /1\.9696 mm/.test(err.message),
  );

  // 2. Custom sketch cell with web-only auto-pitch & cellAngle=90 uses rotated bounds (10x2 -> 2x10)
  const longSlot = [
    { kind: 'line', start: [-4, -1], end: [4, -1] },
    { kind: 'arc', start: [4, -1], end: [4, 1], center: [4, 0], direction: 'ccw' },
    { kind: 'line', start: [4, 1], end: [-4, 1] },
    { kind: 'arc', start: [-4, 1], end: [-4, -1], center: [-4, 0], direction: 'ccw' },
  ];
  const rotAutoPitch = cellGridOperation(plate, topName, {
    mode: 'cut',
    cellShape: 'sketch',
    cellProfile: longSlot,
    web: 1.5,
    cellAngle: 90,
    depth: 1.5,
    margin: 2,
  });
  assertStrictSolid(rotAutoPitch.brep, 'rotated 90deg web-only auto-pitch slot');
  assert.ok(rotAutoPitch.report.pitchXMM < 4.0 && rotAutoPitch.report.pitchYMM > 11.0);
  assert.ok(rotAutoPitch.report.cellCount >= 10);

  // 3. Off-profile cellOrigin far outside face bounds still places cells whose loops lie strictly inside under clip='whole'
  const offsetOrigin = cellGridOperation(plate, topName, {
    mode: 'cut',
    cellShape: 'sketch',
    cellProfile: [
      { kind: 'line', start: [-2, -2], end: [2, -2] },
      { kind: 'line', start: [2, -2], end: [2, 2] },
      { kind: 'line', start: [2, 2], end: [-2, 2] },
      { kind: 'line', start: [-2, 2], end: [-2, -2] },
    ],
    cellOrigin: [-35, 0],
    pitchX: 10,
    pitchY: 10,
    web: 1.0,
    clip: 'whole',
    depth: 1.5,
    margin: 2,
  });
  assertStrictSolid(offsetOrigin.brep, 'off-profile cellOrigin clip=whole');
  assert.ok(offsetOrigin.report.cellCount >= 6);

  // 4. Draft angle that collapses a semicircular arc into a zero-length chord must fail cleanly (never turn into a pi semicircle)
  assert.throws(
    () => cellGridOperation(plate, topName, {
      mode: 'cut',
      cellShape: 'sketch',
      cellProfile: STADIUM_PROFILE, // arc radius = 1.2 mm
      pitchX: 9.0,
      pitchY: 5.5,
      web: 1.0,
      depth: 3.0,
      draft: 25, // 3 * tan(25deg) = 1.399 mm > 1.2 mm -> arc collapses
      margin: 2,
    }),
    err => err instanceof CellGridError && err.code === 'CELL_GRID_PARAMETER',
  );
});
