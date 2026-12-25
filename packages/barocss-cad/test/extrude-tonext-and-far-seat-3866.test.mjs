import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  evaluateCadPart,
  massPropertiesOf,
  outputOf,
  reevaluate,
} from '../dist/index.js';

const volOf = (snap, id) => massPropertiesOf(outputOf(snap, id)).volume;

const docOf = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

function assertStrictValid(output, label) {
  const rep = checkBrep(output.brep, { strict: true });
  assert.equal(rep.valid, true, `${label} strict checkBrep failed: ${rep.issues.join('; ')}`);
}

// ---- 1. Extrude To Next -------------------------------------------------------------------------

test('#3866 Extrude To Next: joins cleanly to curved cylindrical wall with exact analytic volume', () => {
  // Horizontal cylinder along Y at (x=0, z=30), R=15, y in [0, 30]
  const R = 15;
  const ZC = 30;
  const doc = docOf([
    {
      id: 'sk_cyl',
      kind: 'sketch',
      profile: 'circle',
      center: [0, ZC],
      radius: R,
      plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
    { id: 'cyl', kind: 'extrude', sketch: 'sk_cyl', height: -30 },
    // Rectangular boss on XY (z=0), x in [-6, 6], y in [5, 15], extruding +Z To Next onto cylinder bottom wall
    { id: 'sk_boss', kind: 'sketch', profile: 'rectangle', min: [-6, 5], max: [6, 15] },
    { id: 'boss', kind: 'extrude', sketch: 'sk_boss', to: 'next', op: 'join' },
  ]);

  const snap = evaluateCadPart(doc);
  assert.equal(snap.outputs.length, 1);
  const out = outputOf(snap, 'boss');
  assertStrictValid(out, 'curved wall To Next join');

  const cylVol = Math.PI * R * R * 30;
  // Exact integral of (ZC - sqrt(R^2 - x^2)) over x in [-6, 6], width dy = 10:
  const x0 = 6;
  const underArc = x0 * Math.sqrt(R * R - x0 * x0) + R * R * Math.asin(x0 / R);
  const expectedBossVol = 10 * (ZC * 2 * x0 - underArc);
  const expectedTotal = cylVol + expectedBossVol;

  const actualVol = volOf(snap, out.id);
  assert.ok(
    Math.abs(actualVol - expectedTotal) < 0.05,
    `expected volume ~${expectedTotal.toFixed(3)}, got ${actualVol.toFixed(3)}`,
  );
});

test('#3866 Extrude To Next: joins cleanly to tilted planar wall with exact trapezoidal volume', () => {
  // Tilted slab: right-angled trapezoid in XZ extruded along Y in [0, 20],
  // bottom face lies on z = 10 + 0.5 * x for x in [0, 20], top face at z = 30.
  const doc = docOf([
    {
      id: 'sk_wedge',
      kind: 'sketch',
      profile: 'polygon',
      points: [[0, 10], [20, 20], [20, 30], [0, 30]],
      plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
    { id: 'wedge', kind: 'extrude', sketch: 'sk_wedge', height: -20 },
    { id: 'sk_boss', kind: 'sketch', profile: 'rectangle', min: [2, 4], max: [12, 14] },
    { id: 'boss', kind: 'extrude', sketch: 'sk_boss', to: 'next', op: 'join' },
  ]);

  const snap = evaluateCadPart(doc);
  assert.equal(snap.outputs.length, 1);
  const out = outputOf(snap, 'boss');
  assertStrictValid(out, 'tilted wall To Next join');

  // Wedge cross-section area = 20 * (20 + 10) / 2 = 300, extruded 20 => 6000 mm^3
  const wedgeVol = 6000;
  // Boss spans x in [2, 12], y in [4, 14] (10x10), height from z=0 to z=10+0.5x => z(2)=11, z(12)=16 => avg=13.5 => 1350 mm^3
  const bossVol = 10 * 10 * 13.5;
  const actualVol = volOf(snap, out.id);
  assert.ok(
    Math.abs(actualVol - (wedgeVol + bossVol)) < 0.05,
    `expected ${(wedgeVol + bossVol).toFixed(3)}, got ${actualVol.toFixed(3)}`,
  );
});

test('#3866 Extrude To Next: spans stepped 2-level floor across multiple faces with exact stepped volume', () => {
  const doc = docOf([
    { id: 'sk_left', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [15, 20] },
    { id: 'left', kind: 'extrude', sketch: 'sk_left', from: 12, height: 10 },
    { id: 'sk_right', kind: 'sketch', profile: 'rectangle', min: [15, 0], max: [30, 20] },
    { id: 'right', kind: 'extrude', sketch: 'sk_right', from: 18, height: 10 },
    { id: 'step_block', kind: 'union', target: 'left', tool: 'right' },
    // Profile spans x in [5, 25], y in [5, 15]: 10x10 under step1 (z=12) + 10x10 under step2 (z=18)
    { id: 'sk_boss', kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [25, 15] },
    { id: 'boss', kind: 'extrude', sketch: 'sk_boss', to: 'next', op: 'join' },
  ]);

  const snap = evaluateCadPart(doc);
  assert.equal(snap.outputs.length, 1);
  const out = outputOf(snap, 'boss');
  assertStrictValid(out, 'stepped 2-level To Next join');

  const baseVol = 15 * 20 * 10 + 15 * 20 * 10; // 6000
  const bossVol = 10 * 10 * 12 + 10 * 10 * 18; // 3000
  const actualVol = volOf(snap, out.id);
  assert.ok(
    Math.abs(actualVol - (baseVol + bossVol)) < 0.05,
    `expected ${(baseVol + bossVol).toFixed(3)}, got ${actualVol.toFixed(3)}`,
  );
});

test('#3866 Extrude Cut To Next: cuts Wall #1 of hollow body without touching Wall #2 across cavity', () => {
  const doc = docOf([
    { id: 'sk_outer', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'outer', kind: 'extrude', sketch: 'sk_outer', from: 0, height: 30 },
    { id: 'sk_cav', kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [35, 35] },
    { id: 'cav', kind: 'extrude', sketch: 'sk_cav', from: 10, height: 10 },
    { id: 'hollow', kind: 'difference', target: 'outer', tool: 'cav' },
    // Sketch circle R=5 on top face z=30, Cut To Next downward (-1): must exit at z=20 and NEVER touch Wall #2 (z in [0,10])
    {
      id: 'sk_cut',
      kind: 'sketch',
      profile: 'circle',
      center: [20, 20],
      radius: 5,
      plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    { id: 'cut1', kind: 'extrude', sketch: 'sk_cut', to: 'next', op: 'cut', direction: -1 },
  ]);

  const snap = evaluateCadPart(doc);
  assert.equal(snap.outputs.length, 1);
  const out = outputOf(snap, 'cut1');
  assertStrictValid(out, 'Cut To Next hollow wall #1');

  const hollowVol = 40 * 40 * 30 - 30 * 30 * 10; // 48000 - 9000 = 39000
  const wall1CutVol = Math.PI * 5 * 5 * 10; // ~785.398 (only top 10 mm wall, NOT bottom wall!)
  const expectedVol = hollowVol - wall1CutVol;
  const actualVol = volOf(snap, out.id);
  assert.ok(
    Math.abs(actualVol - expectedVol) < 0.05,
    `expected ${expectedVol.toFixed(3)} (Wall #1 cut only), got ${actualVol.toFixed(3)}`,
  );
  // Confirm bottom face z=0 still has zero inner hole loops (Wall #2 is completely intact)
  const bottomFace = out.brep.faces.find(f => f.name === 'outer.bottom');
  assert.ok(bottomFace, 'bottom face must still exist');
  assert.equal(bottomFace.loops.length, 1, 'Wall #2 bottom face must have no hole cut into it');
});

test('#3866 Extrude To Next: parametric rebuild tracks target face movement automatically', () => {
  const doc = docOf([
    { id: 'sk_plate', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
    { id: 'plate', kind: 'extrude', sketch: 'sk_plate', from: { parameter: 'GAP' }, height: 8 },
    { id: 'sk_boss', kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [15, 15] },
    { id: 'boss', kind: 'extrude', sketch: 'sk_boss', to: 'next', op: 'new' },
  ], { GAP: 14 });

  const snap1 = evaluateCadPart(doc);
  const boss1 = outputOf(snap1, 'boss');
  assertStrictValid(boss1, 'To Next parametric #1');
  assert.ok(Math.abs(volOf(snap1, 'boss') - 10 * 10 * 14) < 0.05);

  const snap2 = reevaluate(snap1, { parameters: { GAP: 26 } });
  const boss2 = outputOf(snap2, 'boss');
  assertStrictValid(boss2, 'To Next parametric #2');
  assert.ok(Math.abs(volOf(snap2, 'boss') - 10 * 10 * 26) < 0.05);
});

test('#3866 Extrude To Next: enforces all 4 explicit refusals (miss, partial miss, straddle, cut outside)', () => {
  // 1. Complete miss
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk_p', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'plate', kind: 'extrude', sketch: 'sk_p', from: 10, height: 10 },
      { id: 'sk_miss', kind: 'sketch', profile: 'rectangle', min: [30, 30], max: [40, 40] },
      { id: 'ext', kind: 'extrude', sketch: 'sk_miss', to: 'next', op: 'new' },
    ])),
    /EXTRUDE_TO_NEXT_MISS/,
  );

  // 2. Partial side overhang
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk_p', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'plate', kind: 'extrude', sketch: 'sk_p', from: 10, height: 10 },
      { id: 'sk_over', kind: 'sketch', profile: 'rectangle', min: [15, 5], max: [25, 15] },
      { id: 'ext', kind: 'extrude', sketch: 'sk_over', to: 'next', op: 'new' },
    ])),
    /EXTRUDE_TO_NEXT_PARTIAL_MISS/,
  );

  // 3. Straddling start (profile starts partially inside & partially outside solid)
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk_p', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'plate', kind: 'extrude', sketch: 'sk_p', from: 0, height: 20 },
      { id: 'sk_strad', kind: 'sketch', profile: 'rectangle', min: [15, 5], max: [25, 15] },
      { id: 'ext', kind: 'extrude', sketch: 'sk_strad', to: 'next', op: 'cut', direction: 1 },
    ])),
    /EXTRUDE_TO_NEXT_STRADDLE/,
  );

  // 4. Cut starting outside body in air
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk_p', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'plate', kind: 'extrude', sketch: 'sk_p', from: 0, height: 10 },
      {
        id: 'sk_air',
        kind: 'sketch',
        profile: 'rectangle',
        min: [5, 5],
        max: [15, 15],
        plane: { origin: [0, 0, 15], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      },
      { id: 'ext', kind: 'extrude', sketch: 'sk_air', to: 'next', op: 'cut', direction: -1 },
    ])),
    /EXTRUDE_TO_NEXT_CUT_OUTSIDE/,
  );
});

// ---- 2. Construction Plane & Construction Point To Object / From Object -------------------------

test('#3866 Extrude From/To Construction Plane (tilted) & Construction Point with parametric tracking', () => {
  // Tilted end plane: plane passing through (0,0,20) tilted so z(x) = 20 + x * tan(30°)
  const doc = docOf([
    {
      id: 'pl_start',
      kind: 'offset-plane',
      source: { plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      offset: { parameter: 'Z0' },
    },
    {
      id: 'pl_end',
      kind: 'plane-at-angle',
      axis: { origin: [0, 0, { parameter: 'Z1' }], direction: [0, 1, 0] },
      angle: { parameter: 'TILT' },
      referencePlane: { plane: { origin: [0, 0, { parameter: 'Z1' }], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    },
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
    {
      id: 'ext_plane',
      kind: 'extrude',
      sketch: 'sk',
      fromObject: { planeRef: 'pl_start' },
      to: { planeRef: 'pl_end' },
    },
    {
      id: 'ext_pt',
      kind: 'extrude',
      sketch: 'sk',
      fromObject: { constructPoint: [0, 0, { parameter: 'Z0' }] },
      to: { constructPoint: [0, 0, { parameter: 'Z1' }] },
    },
  ], { Z0: 4, Z1: 20, TILT: (20 * Math.PI) / 180 });

  const snap1 = evaluateCadPart(doc);
  const outPlane1 = outputOf(snap1, 'ext_plane');
  const outPt1 = outputOf(snap1, 'ext_pt');
  assertStrictValid(outPlane1, 'tilted plane extrude #1');
  assertStrictValid(outPt1, 'constructPoint extrude #1');

  // Check tilted plane volume: rectangle [0,10]x[0,10], z goes from Z0=4 to Z1 ± x*tan(20°), centroid x=5
  const tan20 = Math.tan((20 * Math.PI) / 180);
  const vPlane1 = volOf(snap1, 'ext_plane');
  const expectedA = 100 * (20 - 4 + 5 * tan20);
  const expectedB = 100 * (20 - 4 - 5 * tan20);
  assert.ok(
    Math.abs(vPlane1 - expectedA) < 0.05 || Math.abs(vPlane1 - expectedB) < 0.05,
    `expected tilted volume ${expectedA.toFixed(3)} or ${expectedB.toFixed(3)}, got ${vPlane1.toFixed(3)}`,
  );
  assert.ok(Math.abs(volOf(snap1, 'ext_pt') - 100 * (20 - 4)) < 0.05);

  // Parametric rebuild updates both plane-bound and point-bound extrudes
  const snap2 = reevaluate(snap1, { parameters: { Z0: 2, Z1: 30, TILT: 0 } });
  assert.ok(Math.abs(volOf(snap2, 'ext_plane') - 100 * 28) < 0.05);
  assert.ok(Math.abs(volOf(snap2, 'ext_pt') - 100 * 28) < 0.05);

  // Refusal: plane parallel to extrude direction
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'ext', kind: 'extrude', sketch: 'sk', to: { plane: 'yz' } },
    ])),
    /EXTRUDE_PLANE_PARALLEL/,
  );

  // Refusal: tilted plane crosses start plane inside profile
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] },
      {
        id: 'ext',
        kind: 'extrude',
        sketch: 'sk',
        to: { plane: { origin: [0, 0, 0], normal: [0.5, 0, 0.86602540378], xAxis: [0, 1, 0] } },
      },
    ])),
    /EXTRUDE_PLANE_CROSSES_START/,
  );
});

test('#3866 Revolve To/From Construction Plane & Construction Point + axis-containment refusal', () => {
  // Rectangle x in [10, 20], y in [0, 10], revolved about Y axis: full 360° volume = 2π * r_c * A = 2π * 15 * 100 = 3000π
  const fullVol = 2 * Math.PI * 15 * 100;
  const doc = docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 10] },
    // To origin plane YZ (90° from XY about Y axis)
    { id: 'rev_yz', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, to: { plane: 'yz' } },
    // To construction point at (10, 5, 10) => atan2(10, 10) = 45°
    { id: 'rev_pt', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, to: { constructPoint: [10, 5, { parameter: 'PZ' }] } },
    // From construction point at 45° to YZ plane (90°) => 45° slice
    {
      id: 'rev_from_to',
      kind: 'revolve',
      sketch: 'sk',
      axis: { origin: [0, 0], direction: 'y' },
      fromObject: { constructPoint: [10, 0, 10] },
      to: { plane: 'yz' },
    },
  ], { PZ: 10 });

  const snap1 = evaluateCadPart(doc);
  const rYz = outputOf(snap1, 'rev_yz');
  const rPt = outputOf(snap1, 'rev_pt');
  const rFt = outputOf(snap1, 'rev_from_to');
  assertStrictValid(rYz, 'revolve to YZ');
  assertStrictValid(rPt, 'revolve to constructPoint');
  assertStrictValid(rFt, 'revolve from point to plane');

  assert.ok(Math.abs(volOf(snap1, 'rev_yz') - fullVol * 0.25) < 0.2, `expected 90° vol ${(fullVol * 0.25).toFixed(2)}, got ${volOf(snap1, 'rev_yz').toFixed(2)}`);
  assert.ok(Math.abs(volOf(snap1, 'rev_pt') - fullVol * 0.125) < 0.2, `expected 45° vol ${(fullVol * 0.125).toFixed(2)}, got ${volOf(snap1, 'rev_pt').toFixed(2)}`);
  assert.ok(Math.abs(volOf(snap1, 'rev_from_to') - fullVol * 0.125) < 0.2, `expected 45° slice ${(fullVol * 0.125).toFixed(2)}, got ${volOf(snap1, 'rev_from_to').toFixed(2)}`);

  // Parametric update on constructPoint: PZ = 10 * sqrt(3) => 60°
  const snap2 = reevaluate(snap1, { parameters: { PZ: 10 * Math.sqrt(3) } });
  assert.ok(Math.abs(volOf(snap2, 'rev_pt') - fullVol / 6) < 0.2);

  // Refusal: plane NOT containing revolve axis (offset plane parallel to XY at z=5)
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 10] },
      {
        id: 'rev_bad',
        kind: 'revolve',
        sketch: 'sk',
        axis: { origin: [0, 0], direction: 'y' },
        to: { plane: { origin: [0, 0, 5], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      },
    ])),
    /REVOLVE_PLANE_NOT_CONTAINING_AXIS/,
  );

  // Refusal: plane perpendicular to revolve axis (XZ plane)
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 10] },
      { id: 'rev_bad2', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, to: { plane: 'xz' } },
    ])),
    /REVOLVE_PLANE_NOT_CONTAINING_AXIS/,
  );

  // Refusal: construction point lying on revolve axis
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 10] },
      { id: 'rev_bad3', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, to: { constructPoint: [0, 5, 0] } },
    ])),
    /REVOLVE_POINT_ON_AXIS/,
  );
});

test('#3866 Hole From/To Construction Plane & Construction Point with parametric tracking', () => {
  const doc = docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', from: 0, height: 20 },
    {
      id: 'pl_stop',
      kind: 'offset-plane',
      source: { plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      offset: { parameter: 'STOP_Z' },
    },
    {
      id: 'h1',
      kind: 'hole',
      target: 'plate',
      center: [12, 20],
      radius: 3,
      to: { planeRef: 'pl_stop' },
    },
    {
      id: 'h2',
      kind: 'hole',
      target: 'h1',
      center: [28, 20],
      radius: 3,
      fromObject: { constructPoint: [28, 20, 20] },
      to: { constructPoint: [28, 20, { parameter: 'STOP_Z' }] },
    },
  ], { STOP_Z: 8 });

  const snap1 = evaluateCadPart(doc);
  const out1 = outputOf(snap1, 'h2');
  assertStrictValid(out1, 'hole plane/point termination #1');
  const expected1 = 40 * 40 * 20 - 2 * Math.PI * 9 * (20 - 8);
  assert.ok(Math.abs(volOf(snap1, 'h2') - expected1) < 0.05);

  const snap2 = reevaluate(snap1, { parameters: { STOP_Z: 4 } });
  const out2 = outputOf(snap2, 'h2');
  assertStrictValid(out2, 'hole plane/point termination #2');
  const expected2 = 40 * 40 * 20 - 2 * Math.PI * 9 * (20 - 4);
  assert.ok(Math.abs(volOf(snap2, 'h2') - expected2) < 0.05);
});

// ---- 3. Through-Hole Far-Side Seat (`far`) ------------------------------------------------------

test('#3866 Through-Hole Far-Side Seat: single plate counterbore, countersink, far: "same", & exact-depth / to-plane', () => {
  const plateVol = 40 * 40 * 12;
  const r = 3;
  const boreVol = Math.PI * r * r * 12;
  const cbExtra = Math.PI * (5 * 5 - r * r) * 3; // Ø10 depth 3 counterbore extra volume
  // 90° countersink from Ø10 (R=5) down to r=3 => h = 2 mm; frustum vol minus cylinder = (π*h/3)*(R^2 + R*r + r^2) - π*r^2*h
  const cskH = 5 - r;
  const cskExtra = (Math.PI * cskH / 3) * (25 + 15 + 9) - Math.PI * 9 * cskH;

  // (a) Far-side counterbore on Through All
  const snapCb = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 12 },
    { id: 'h', kind: 'hole', target: 'plate', center: [20, 20], radius: r, far: { type: 'counterbore', diameter: 10, depth: 3 } },
  ]));
  assertStrictValid(outputOf(snapCb, 'h'), 'single plate far counterbore');
  assert.ok(Math.abs(volOf(snapCb, 'h') - (plateVol - boreVol - cbExtra)) < 0.05);

  // (b) Far-side countersink on Through All
  const snapCsk = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 12 },
    { id: 'h', kind: 'hole', target: 'plate', center: [20, 20], radius: r, far: { type: 'countersink', diameter: 10, angle: 90 } },
  ]));
  assertStrictValid(outputOf(snapCsk, 'h'), 'single plate far countersink');
  assert.ok(Math.abs(volOf(snapCsk, 'h') - (plateVol - boreVol - cskExtra)) < 0.05);

  // (c) Near counterbore + far: 'same'
  const snapSameCb = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 12 },
    { id: 'h', kind: 'hole', target: 'plate', center: [20, 20], radius: r, counterbore: { diameter: 10, depth: 3 }, far: 'same' },
  ]));
  assertStrictValid(outputOf(snapSameCb, 'h'), 'near counterbore + far: same');
  assert.ok(Math.abs(volOf(snapSameCb, 'h') - (plateVol - boreVol - 2 * cbExtra)) < 0.05);

  // (d) Near countersink + far: 'same'
  const snapSameCsk = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 12 },
    { id: 'h', kind: 'hole', target: 'plate', center: [20, 20], radius: r, countersink: 10, far: 'same' },
  ]));
  assertStrictValid(outputOf(snapSameCsk, 'h'), 'near countersink + far: same');
  assert.ok(Math.abs(volOf(snapSameCsk, 'h') - (plateVol - boreVol - 2 * cskExtra)) < 0.05);

  // (e) Exact exit-face depth (depth === plate thickness = 12) with far seat succeeds
  const snapExactDepth = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 12 },
    { id: 'h', kind: 'hole', target: 'plate', center: [20, 20], radius: r, depth: 12, far: { type: 'counterbore', diameter: 10, depth: 3 } },
  ]));
  assertStrictValid(outputOf(snapExactDepth, 'h'), 'exact exit depth far seat');
  assert.ok(Math.abs(volOf(snapExactDepth, 'h') - (plateVol - boreVol - cbExtra)) < 0.05);

  // (f) `to: { plane: 'xy' }` reaching exit face with far seat succeeds
  const snapToPlane = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 12 },
    { id: 'h', kind: 'hole', target: 'plate', center: [20, 20], radius: r, to: { plane: 'xy' }, far: { type: 'counterbore', diameter: 10, depth: 3 } },
  ]));
  assertStrictValid(outputOf(snapToPlane, 'h'), 'to-plane exit far seat');
  assert.ok(Math.abs(volOf(snapToPlane, 'h') - (plateVol - boreVol - cbExtra)) < 0.05);
});

test('#3866 Through-Hole Far-Side Seat: 2 spaced plates cuts far seat ONLY on Plate #2 outer exit face', () => {
  // C-channel / double-plate assembly: Plate 1 (z in [20, 30]) + Plate 2 (z in [0, 10]) connected at x in [0, 5]
  // Air gap between plates is z in [10, 20] over x in [5, 40].
  const doc = docOf([
    { id: 'sk_p1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'p1', kind: 'extrude', sketch: 'sk_p1', from: 20, height: 10 },
    { id: 'sk_p2', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'p2', kind: 'extrude', sketch: 'sk_p2', from: 0, height: 10 },
    { id: 'sk_web', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [5, 30] },
    { id: 'web', kind: 'extrude', sketch: 'sk_web', from: 10, height: 10 },
    { id: 'u1', kind: 'union', target: 'p1', tool: 'web' },
    { id: 'bracket', kind: 'union', target: 'u1', tool: 'p2' },
    // Through hole at (25, 15) passes through BOTH Plate 1 (z=30->20) and Plate 2 (z=10->0).
    // Far-side counterbore must be cut ONLY at Plate 2's outer exit face (z=0 going +Z), NOT at z=20!
    {
      id: 'bolt',
      kind: 'hole',
      target: 'bracket',
      center: [25, 15],
      radius: 3,
      counterbore: { diameter: 10, depth: 3 },
      far: 'same',
    },
  ]);

  const snap = evaluateCadPart(doc);
  const out = outputOf(snap, 'bolt');
  assertStrictValid(out, '2 spaced plates far-side counterbore');

  const bracketVol = 40 * 30 * 10 + 40 * 30 * 10 + 5 * 30 * 10; // 25500
  const boreVol = Math.PI * 9 * (10 + 10); // passes through 10mm Plate 1 + 10mm Plate 2
  const cbExtra = Math.PI * (25 - 9) * 3; // near seat on z=30 + far seat on z=0 ONLY (2 total, NOT 3!)
  const expectedVol = bracketVol - boreVol - 2 * cbExtra;
  const actualVol = volOf(snap, out.id);
  assert.ok(
    Math.abs(actualVol - expectedVol) < 0.08,
    `expected ${expectedVol.toFixed(3)} (near on Plate #1 + far on Plate #2 only), got ${actualVol.toFixed(3)}`,
  );

  // Verify far counterbore face lies at z in [0, 3], NOT at z in [20, 23]
  const farFaces = out.brep.faces.filter(f => f.name?.includes('far-counterbore'));
  assert.ok(farFaces.length >= 1, 'far-counterbore face must exist');
  for (const f of farFaces) {
    for (const lid of f.loops) {
      const loop = out.brep.loops.find(l => l.id === lid);
      for (const cid of loop.coedges) {
        const ce = out.brep.coedges.find(c => c.id === cid);
        const edge = out.brep.edges.find(e => e.id === ce.edge);
        for (const pt of edge.curve.controlPoints) {
          assert.ok(pt[2] >= -1e-4 && pt[2] <= 3 + 1e-4, `far counterbore vertex z=${pt[2]} must lie in Plate #2 outer zone [0, 3]`);
        }
      }
    }
  }
});

test('#3866 Through-Hole Far-Side Seat: 2 disjoint spaced plates (split multi-part target) cuts far seat ONLY on Plate #2', () => {
  // Split a block at z=15 into 2 separate parts, separate them via translate? Even simpler:
  // A single block z in [0, 30] split at z=15 -> two separate parts in one feature, OR union of 2 disjoint plates!
  const doc = docOf([
    { id: 'sk_p1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
    { id: 'p1', kind: 'extrude', sketch: 'sk_p1', from: 20, height: 10 },
    { id: 'sk_p2', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
    { id: 'p2', kind: 'extrude', sketch: 'sk_p2', from: 0, height: 10 },
    { id: 'plates', kind: 'union', target: 'p1', tool: 'p2' },
    {
      id: 'bolt',
      kind: 'hole',
      target: 'plates',
      center: [15, 15],
      radius: 3,
      far: { type: 'counterbore', diameter: 10, depth: 3 },
    },
  ]);

  const snap = evaluateCadPart(doc);
  const out = outputOf(snap, 'bolt');
  assertStrictValid(out, '2 disjoint spaced plates far-side counterbore');

  const expectedVol = 2 * (30 * 30 * 10) - 2 * (Math.PI * 9 * 10) - Math.PI * (25 - 9) * 3;
  const actualVol = volOf(snap, 'bolt');
  assert.ok(
    Math.abs(actualVol - expectedVol) < 0.08,
    `expected ${expectedVol.toFixed(3)}, got ${actualVol.toFixed(3)}`,
  );
});

test('#3866 Extrude To Next: multi-region sketch terminates each region at its own distinct wall height', () => {
  const doc = docOf([
    { id: 'sk_l', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
    { id: 'left', kind: 'extrude', sketch: 'sk_l', from: 10, height: 8 },
    { id: 'sk_r', kind: 'sketch', profile: 'rectangle', min: [25, 0], max: [45, 20] },
    { id: 'right', kind: 'extrude', sketch: 'sk_r', from: 22, height: 8 },
    {
      id: 'sk_multi',
      kind: 'sketch',
      profile: 'rectangle',
      min: [5, 5],
      max: [15, 15],
      regions: [[
        { kind: 'line', start: [30, 5] },
        { kind: 'line', start: [40, 5] },
        { kind: 'line', start: [40, 15] },
        { kind: 'line', start: [30, 15] },
      ]],
    },
    { id: 'bosses', kind: 'extrude', sketch: 'sk_multi', to: 'next', op: 'new' },
  ]);

  const snap = evaluateCadPart(doc);
  const out = outputOf(snap, 'bosses');
  assertStrictValid(out, 'multi-region To Next');
  // Region 1: 10x10x10 = 1000, Region 2: 10x10x22 = 2200 => total = 3200 mm^3
  assert.ok(Math.abs(volOf(snap, 'bosses') - 3200) < 0.05);
});

test('#3866 Extrude To Next with tilted fromObject plane preserves exact tilted start cap (positive & negative dir)', () => {
  // Target ceiling slab at z in [20, 28]; boss [0,10]x[0,10] starts on tilted plane z(x) = 2 + 0.5*x
  // Normal of z - 0.5*x = 2 is (-0.5, 0, 1) normalized. Average start z over x in [0,10] is 2 + 2.5 = 4.5.
  // Exact boss height averages 20 - 4.5 = 15.5 => volume = 10 * 10 * 15.5 = 1550 mm^3!
  // (If startHalf mistakenly clipped flat at z=2, volume would wrongly be 1800 mm^3!)
  const nLen = Math.hypot(-0.5, 0, 1);
  const tiltedStart = {
    origin: [0, 0, 2],
    normal: [-0.5 / nLen, 0, 1 / nLen],
    xAxis: [0, 1, 0],
  };
  const docPos = docOf([
    { id: 'sk_ceil', kind: 'sketch', profile: 'rectangle', min: [-5, -5], max: [15, 15] },
    { id: 'ceil', kind: 'extrude', sketch: 'sk_ceil', from: 20, height: 8 },
    { id: 'sk_boss', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
    { id: 'boss', kind: 'extrude', sketch: 'sk_boss', fromObject: { plane: tiltedStart }, to: 'next', op: 'new' },
  ]);
  const snapPos = evaluateCadPart(docPos);
  const outPos = outputOf(snapPos, 'boss');
  assertStrictValid(outPos, 'tilted fromObject + To Next (+Z)');
  assert.ok(
    Math.abs(volOf(snapPos, 'boss') - 1550) < 0.05,
    `expected exact tilted-start To Next volume 1550, got ${volOf(snapPos, 'boss').toFixed(3)}`,
  );

  // Negative-direction Cut To Next starting on a tilted plane inside a tall wall (z in [0, 60], maxExitT > pad)
  // Tilted start plane inside wall: z(x) = 45 + 0.5*x (x in [5, 15] => z in [47.5, 52.5], avg z = 50), cutting -Z down to z = 0!
  // Removed volume = 10 * 10 * 50 = 5000 mm^3 (block is 30x30x60 = 54000 => remaining = 49000).
  const tiltedCutStart = {
    origin: [0, 0, 45],
    normal: [-0.5 / nLen, 0, 1 / nLen],
    xAxis: [0, 1, 0],
  };
  const docNegCut = docOf([
    { id: 'sk_blk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
    { id: 'blk', kind: 'extrude', sketch: 'sk_blk', from: 0, height: 60 },
    { id: 'sk_cut', kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [15, 15] },
    { id: 'cut_neg', kind: 'extrude', sketch: 'sk_cut', fromObject: { plane: tiltedCutStart }, to: 'next', op: 'cut', direction: -1 },
  ]);
  const snapNeg = evaluateCadPart(docNegCut);
  const outNeg = outputOf(snapNeg, 'cut_neg');
  assertStrictValid(outNeg, 'tilted fromObject + Cut To Next (-Z, deep wall)');
  assert.ok(
    Math.abs(volOf(snapNeg, 'cut_neg') - (54000 - 5000)) < 0.1,
    `expected remaining volume 49000, got ${volOf(snapNeg, 'cut_neg').toFixed(3)}`,
  );
});

test('#3866 Through-Hole Far-Side Seat: refuses blind holes, far: "same" without near seat, and invalid inputs', () => {
  // Blind hole stops short of exit face -> HOLE_FAR_SEAT_BLIND
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 12 },
      { id: 'h', kind: 'hole', target: 'plate', center: [20, 20], radius: 3, depth: 6, far: { type: 'counterbore', diameter: 10, depth: 2 } },
    ])),
    /HOLE_FAR_SEAT_BLIND/,
  );

  // far: 'same' without near-side seat -> HOLE_FAR_SAME_WITHOUT_NEAR
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 12 },
      { id: 'h', kind: 'hole', target: 'plate', center: [20, 20], radius: 3, far: 'same' },
    ])),
    /HOLE_FAR_SAME_WITHOUT_NEAR/,
  );

  // Adversarial domain guards: diameter <= 2*r, NaN, angle >= 180
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 12 },
      { id: 'h', kind: 'hole', target: 'plate', center: [20, 20], radius: 3, far: { type: 'counterbore', diameter: 6, depth: 2 } },
    ])),
    /must exceed the hole diameter/,
  );
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 12 },
      { id: 'h', kind: 'hole', target: 'plate', center: [20, 20], radius: 3, far: { type: 'countersink', diameter: 10, angle: 180 } },
    ])),
    /between 0 and 180/,
  );
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 12 },
      { id: 'h', kind: 'hole', target: 'plate', center: [20, 20], radius: 3, far: { type: 'counterbore', diameter: Number.NaN, depth: 2 } },
    ])),
    /finite/,
  );
});

test('#3983 Extrude to: { target, faces } explicitly refuses parallel planar faces and nonexistent face refs without silent fallback', () => {
  // 1. Planar face parallel to extrude direction (+Z) MUST throw EXTRUDE_PLANE_PARALLEL
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk_box', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'box', kind: 'extrude', sketch: 'sk_box', from: 10, height: 10 },
      { id: 'sk_boss', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'boss', kind: 'extrude', sketch: 'sk_boss', to: { target: 'box', faces: ['box.side0'] }, op: 'new' },
    ])),
    /EXTRUDE_PLANE_PARALLEL/,
  );

  // 2. Nonexistent face name MUST throw REFERENCE error instead of silently falling back to body To Next
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk_box', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'box', kind: 'extrude', sketch: 'sk_box', from: 10, height: 10 },
      { id: 'sk_boss', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'boss', kind: 'extrude', sketch: 'sk_boss', to: { target: 'box', faces: ['box.nonexistent'] }, op: 'new' },
    ])),
    /not found|REFERENCE/i,
  );
});

test('#3983 Extrude draft !== 0 preserves exact start cross-section area on sloped end plane and does not collapse in To Next padding', () => {
  // Sloped end plane: z(x) = 10 + 0.2*x => normal = (-0.2, 0, 1) normalized
  const nLen = Math.hypot(-0.2, 0, 1);
  const slopedEnd = {
    origin: [0, 0, 10],
    normal: [-0.2 / nLen, 0, 1 / nLen],
    xAxis: [0, 1, 0],
  };

  // Both draft: +10 (inward taper) and draft: -10 (outward taper) on 10x10 XY sketch at z=0
  for (const draftDeg of [10, -10]) {
    const snap = evaluateCadPart(docOf([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', draft: draftDeg, to: { plane: slopedEnd }, op: 'new' },
    ]));
    const out = outputOf(snap, 'ex');
    assertStrictValid(out, `sloped end plane with draft=${draftDeg}`);

    // Verify z=0 bottom face footprint spans exact [0, 10] x [0, 10] (area = 100.0 mm^2, zero padding distortion!)
    const z0Verts = out.brep.vertices.filter(v => Math.abs(v.point[2]) < 1e-4);
    assert.ok(z0Verts.length >= 4, `expected >= 4 vertices at z=0 for draft=${draftDeg}`);
    const xs = z0Verts.map(v => v.point[0]);
    const ys = z0Verts.map(v => v.point[1]);
    const dx = Math.max(...xs) - Math.min(...xs);
    const dy = Math.max(...ys) - Math.min(...ys);
    assert.ok(Math.abs(dx * dy - 100) < 1e-3, `draft=${draftDeg} z=0 area must be 100 mm^2, got ${(dx * dy).toFixed(4)}`);
  }

  // Inward & outward draft with To Next against ceiling slab z in [10, 18] must NOT collapse inside artificial farMargin!
  for (const draftDeg of [10, -10]) {
    const snap = evaluateCadPart(docOf([
      { id: 'sk_ceil', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [20, 20] },
      { id: 'ceil', kind: 'extrude', sketch: 'sk_ceil', from: 10, height: 8 },
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', draft: draftDeg, to: 'next', op: 'new' },
    ]));
    const out = outputOf(snap, 'ex');
    assertStrictValid(out, `To Next with draft=${draftDeg}`);
    const z0Verts = out.brep.vertices.filter(v => Math.abs(v.point[2]) < 1e-4);
    const dx = Math.max(...z0Verts.map(v => v.point[0])) - Math.min(...z0Verts.map(v => v.point[0]));
    const dy = Math.max(...z0Verts.map(v => v.point[1])) - Math.min(...z0Verts.map(v => v.point[1]));
    assert.ok(Math.abs(dx * dy - 100) < 1e-3, `To Next draft=${draftDeg} z=0 area must be 100 mm^2, got ${(dx * dy).toFixed(4)}`);
  }
});

test('#3984 Hole with flat fromObject inside solid cuts strictly from sStart with zero 0.5 mm backward overcut', () => {
  // 1. 40x40x20 block (z in [0, 20], vol = 32000), blind interior hole from z=15 down to z=5, radius=3
  const snap1 = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 20 },
    {
      id: 'h',
      kind: 'hole',
      target: 'plate',
      center: [20, 20],
      radius: 3,
      fromObject: { constructPoint: [20, 20, 15] },
      to: { constructPoint: [20, 20, 5] },
    },
  ]));
  const out1 = outputOf(snap1, 'h');
  assertStrictValid(out1, 'interior flat fromObject -> to constructPoint hole');
  const expectedVol1 = 32000 - Math.PI * 9 * 10;
  const actualVol1 = volOf(snap1, 'h');
  assert.ok(
    Math.abs(actualVol1 - expectedVol1) < 0.05,
    `expected exact interior hole remaining volume ${expectedVol1.toFixed(3)}, got ${actualVol1.toFixed(3)}`,
  );

  // 2. Same block with interior planeRef at z=15 and to: 'through' cuts ONLY z in [0, 15] (depth 15.0 mm)
  const snap2 = evaluateCadPart(docOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 20 },
    { id: 'pl_z15', kind: 'offset-plane', source: { plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } }, offset: 15 },
    {
      id: 'h',
      kind: 'hole',
      target: 'plate',
      center: [20, 20],
      radius: 3,
      fromObject: { planeRef: 'pl_z15' },
      to: 'through',
    },
  ]));
  const out2 = outputOf(snap2, 'h');
  assertStrictValid(out2, 'interior flat planeRef -> through hole');
  const expectedVol2 = 32000 - Math.PI * 9 * 15;
  const actualVol2 = volOf(snap2, 'h');
  assert.ok(
    Math.abs(actualVol2 - expectedVol2) < 0.05,
    `expected exact interior through-hole remaining volume ${expectedVol2.toFixed(3)}, got ${actualVol2.toFixed(3)}`,
  );
});

test('#5463 Extrude direction: -1 works for op new, join, cut, intersect, and fromObject (flat & tilted)', () => {
  const zRangeOf = (out) => {
    const zs = out.brep.vertices.map(v => v.point[2]);
    return [Math.min(...zs), Math.max(...zs)];
  };
  const cylVol = Math.PI * 5 * 5 * 15;

  // 1. op: 'new' (default, no termination) on z=35 plane with direction: -1 -> Z in [20, 35]
  const snapNew = evaluateCadPart(docOf([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 5,
      plane: { origin: [0, 0, 35], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 15, direction: -1 },
  ]));
  const outNew = outputOf(snapNew, 'ext');
  assertStrictValid(outNew, 'extrude op:new direction:-1');
  const [minZNew, maxZNew] = zRangeOf(outNew);
  assert.ok(Math.abs(minZNew - 20) < 1e-6 && Math.abs(maxZNew - 35) < 1e-6, `expected Z [20, 35], got [${minZNew}, ${maxZNew}]`);
  assert.ok(Math.abs(volOf(snapNew, 'ext') - cylVol) < 0.05, `expected vol ${cylVol.toFixed(3)}, got ${volOf(snapNew, 'ext').toFixed(3)}`);

  // 1b. op: 'new' with draft and direction: -1 -> Z in [20, 35]
  const snapDraft = evaluateCadPart(docOf([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-10, -10],
      max: [10, 10],
      plane: { origin: [0, 0, 35], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 15, direction: -1, draft: 5 },
  ]));
  const outDraft = outputOf(snapDraft, 'ext');
  assertStrictValid(outDraft, 'extrude op:new drafted direction:-1');
  const [minZD, maxZD] = zRangeOf(outDraft);
  assert.ok(Math.abs(minZD - 20) < 1e-6 && Math.abs(maxZD - 35) < 1e-6, `expected drafted Z [20, 35], got [${minZD}, ${maxZD}]`);

  // 2. Host box [-15,15]x[-15,15]x[0,30] (vol = 27000) + circle at z=35 extruding -Z by 15 -> overlaps z in [20, 30]
  const boxVol = 30 * 30 * 30;
  const overlapVol = Math.PI * 5 * 5 * 10;
  const protrudeVol = Math.PI * 5 * 5 * 5;
  for (const [op, expectedVol] of [
    ['join', boxVol + protrudeVol],
    ['cut', boxVol - overlapVol],
    ['intersect', overlapVol],
  ]) {
    const snapOp = evaluateCadPart(docOf([
      { id: 'sk_box', kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] },
      { id: 'box', kind: 'extrude', sketch: 'sk_box', height: 30 },
      {
        id: 'sk_cyl',
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: 5,
        plane: { origin: [0, 0, 35], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      },
      { id: 'ext', kind: 'extrude', sketch: 'sk_cyl', height: 15, direction: -1, op, target: 'box' },
    ]));
    const outOp = outputOf(snapOp, 'ext');
    assertStrictValid(outOp, `extrude op:${op} direction:-1`);
    const v = volOf(snapOp, 'ext');
    assert.ok(
      Math.abs(v - expectedVol) < 0.5,
      `op:${op} expected volume ${expectedVol.toFixed(3)}, got ${v.toFixed(3)}`,
    );
  }

  // 3. fromObject (flat planeRef at z=35) + direction: -1 + height: 15 -> Z in [20, 35]
  const snapFromFlat = evaluateCadPart(docOf([
    { id: 'pl35', kind: 'offset-plane', source: { plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } }, offset: 35 },
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
    { id: 'ext', kind: 'extrude', sketch: 'sk', fromObject: { planeRef: 'pl35' }, height: 15, direction: -1 },
  ]));
  const outFromFlat = outputOf(snapFromFlat, 'ext');
  assertStrictValid(outFromFlat, 'extrude fromObject flat direction:-1');
  const [minZF, maxZF] = zRangeOf(outFromFlat);
  assert.ok(Math.abs(minZF - 20) < 1e-6 && Math.abs(maxZF - 35) < 1e-6, `expected flat fromObject Z [20, 35], got [${minZF}, ${maxZF}]`);
  assert.ok(Math.abs(volOf(snapFromFlat, 'ext') - cylVol) < 0.05);

  // 4. fromObject (tilted plane through z=35) + direction: -1 + height: 15 -> prism volume = area * 15
  const snapFromTilt = evaluateCadPart(docOf([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-5, -5],
      max: [5, 5],
    },
    {
      id: 'ext',
      kind: 'extrude',
      sketch: 'sk',
      fromObject: { plane: { origin: [0, 0, 35], normal: [0.2, 0, Math.sqrt(0.96)], xAxis: [0, 1, 0] } },
      height: 15,
      direction: -1,
    },
  ]));
  const outFromTilt = outputOf(snapFromTilt, 'ext');
  assertStrictValid(outFromTilt, 'extrude fromObject tilted direction:-1');
  assert.ok(Math.abs(volOf(snapFromTilt, 'ext') - 10 * 10 * 15) < 0.05);
  const [, maxZT] = zRangeOf(outFromTilt);
  assert.ok(maxZT < 36.5, `tilted direction:-1 should extrude downward below z~36, got maxZ=${maxZT}`);

  // 5. Invalid direction value on op: 'new' is refused
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'ext', kind: 'extrude', sketch: 'sk', height: 10, direction: 2 },
    ])),
    /extrude\.direction must be 1 or -1/,
  );
});
