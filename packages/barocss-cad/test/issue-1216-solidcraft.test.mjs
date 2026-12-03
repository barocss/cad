import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CadPartError,
  checkBrep,
  checkOutput,
  evaluateCadPart,
  isoThreadRadius,
  massPropertiesOf,
  outputOf,
  parseThreadToleranceClass,
  tessellateBrep,
  threadFundamentalHeight,
} from '../dist/index.js';

const doc = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

const evalOut = (features, id, parameters = {}) => {
  const res = evaluateCadPart(doc(features, parameters));
  return { res, out: outputOf(res, id) };
};

const strictValid = (brep, label = 'brep') => {
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `${label} strict check failed: ${JSON.stringify(chk.issues)}`);
  return chk;
};

const near = (a, b, what, tol = 1e-4) =>
  assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${what}: ${a} vs ${b}`);

const rect = (x0, y0, x1, y1) => [
  { kind: 'line', start: [x0, y0] },
  { kind: 'line', start: [x1, y0] },
  { kind: 'line', start: [x1, y1] },
  { kind: 'line', start: [x0, y1] },
];

function isWatertight(brep) {
  const m = tessellateBrep(brep, { segmentsPerQuarter: 16 });
  const p = m.positions;
  const ix = m.indices;
  const he = new Map();
  const key = i => `${Math.round(p[i * 3] * 1e5)},${Math.round(p[i * 3 + 1] * 1e5)},${Math.round(p[i * 3 + 2] * 1e5)}`;
  for (let t = 0; t < ix.length; t += 3) {
    const k0 = key(ix[t]), k1 = key(ix[t + 1]), k2 = key(ix[t + 2]);
    for (const [a, b] of [[k0, k1], [k1, k2], [k2, k0]]) {
      const ek = `${a}->${b}`;
      he.set(ek, (he.get(ek) ?? 0) + 1);
    }
  }
  for (const [ek, count] of he) {
    const [a, b] = ek.split('->');
    if (count !== 1 || he.get(`${b}->${a}`) !== 1) return false;
  }
  return ix.length > 0;
}

function isoArea(d, P, flankAngleDeg = 60, clear = 0) {
  const H = threadFundamentalHeight(P, flankAngleDeg);
  const rMaj = d / 2 + clear;
  const rMin = d / 2 - (5 * H) / 8 + clear;
  const N = 100000;
  let sum = 0;
  for (let i = 0; i < N; i++) {
    const u = (i + 0.5) / N;
    const r = isoThreadRadius(d, P, u, flankAngleDeg) + clear;
    assert.ok(r >= rMin - 1e-12 && r <= rMaj + 1e-12);
    sum += r * r;
  }
  return (Math.PI * sum) / N;
}

test('transform-face: single planar face translate and rotate yield strict valid B-rep', () => {
  const base = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: rect(0, 0, 20, 20) },
    { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
  ];

  // Translate top face along +Z and +X (oblique shift)
  const { out: shifted } = evalOut([
    ...base,
    { id: 'tf', kind: 'transform-face', target: 'b', faces: ['b.top'], mode: 'translate', offset: [3, 0, 6] },
  ], 'tf');
  strictValid(shifted.brep, 'translate top');
  near(massPropertiesOf(shifted).volume, 20 * 20 * 16, 'translated volume', 1e-6);

  // Rotate top face 15 deg about center of top face [10, 10, 10] around Y axis (wedge volume conserved)
  const angleDeg = 15;
  const rad = (angleDeg * Math.PI) / 180;
  const { out: tilted } = evalOut([
    ...base,
    {
      id: 'tf',
      kind: 'transform-face',
      target: 'b',
      faces: ['b.top'],
      mode: 'rotate',
      pivot: [10, 10, 10],
      axis: 'y',
      angle: angleDeg,
    },
  ], 'tf');
  strictValid(tilted.brep, 'rotate top');
  near(massPropertiesOf(tilted).volume, 20 * 20 * 10, 'symmetric tilt volume', 1e-4);
  const topFace = tilted.brep.faces.find(f => f.name.includes('b.top'));
  assert.ok(topFace && topFace.surface.kind === 'surface');
  const maxZ = Math.max(...tilted.brep.vertices.map(v => v.point[2]));
  near(maxZ, 10 + 10 * Math.tan(rad), 'tilted top max Z', 1e-4);
});

test('transform-face: multiple adjacent faces rotated together & face on holed plate stay strict valid', () => {
  // Rotate top and +X side face of a 20x20x10 block together about X axis (should stay orthogonal to each other)
  const base = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: rect(0, 0, 20, 20) },
    { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
  ];
  const { out: multi } = evalOut([
    ...base,
    {
      id: 'tf',
      kind: 'transform-face',
      target: 'b',
      faces: ['b.top', 'b.side1'],
      mode: 'rotate',
      pivot: [0, 10, 10],
      axis: [1, 0, 0],
      angle: 10,
    },
  ], 'tf');
  strictValid(multi.brep, 'multi-face rotate');
  assert.ok(massPropertiesOf(multi).volume > 3000);

  // Rotate top face of a plate with a vertical cylindrical bore
  const holed = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: rect(0, 0, 24, 24) },
    { id: 'b', kind: 'extrude', sketch: 's', height: 8 },
    { id: 'h', kind: 'hole', target: 'b', center: [12, 12], radius: 3 },
  ];
  const { out: tfHole } = evalOut([
    ...holed,
    {
      id: 'tf',
      kind: 'transform-face',
      target: 'h',
      faces: ['b.top'],
      mode: 'rotate',
      pivot: [12, 12, 8],
      axis: [0, 1, 0],
      angle: 12,
    },
  ], 'tf');
  strictValid(tfHole.brep, 'holed plate tilted top');
  near(massPropertiesOf(tfHole).volume, 24 * 24 * 8 - Math.PI * 9 * 8, 'holed symmetric tilt volume', 1e-4);
});

test('transform-face: typed refusals for parallel/degenerate/missing inputs', () => {
  const base = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: rect(0, 0, 20, 20) },
    { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
  ];

  // Rotate top face by 90 deg so it becomes parallel to a side wall -> TRANSFORM_FACE_PARALLEL / DEGENERATE
  assert.throws(
    () => evaluateCadPart(doc([
      ...base,
      { id: 'tf', kind: 'transform-face', target: 'b', faces: ['b.top'], mode: 'rotate', pivot: [10, 10, 10], axis: 'y', angle: 90 },
    ])),
    e => e instanceof CadPartError && /\[TRANSFORM_FACE_(?:PARALLEL|DEGENERATE|INVALID)\]/.test(e.message),
  );

  // Push top face below bottom face -> degenerate / inverted
  assert.throws(
    () => evaluateCadPart(doc([
      ...base,
      { id: 'tf', kind: 'transform-face', target: 'b', faces: ['b.top'], mode: 'translate', offset: [0, 0, -15] },
    ])),
    e => e instanceof CadPartError && /\[TRANSFORM_FACE_(?:DEGENERATE|INVALID|TOPOLOGY)\]/.test(e.message),
  );
});

test('fillet rollOver & keepTopEdge: step rollover and low wall succeed strict, while default keeps RADIUS_EXCEEDS_FACE', () => {
  // Stepped bracket: wide base [0..30, 0..20] up to Z=6, narrow riser [0..30, 16..20] (depth 4 mm) up to Z=14 (step height 8 mm).
  // Corner concave/convex fillet r=6 > riser thickness 4 mm:
  // Actually simpler: X-Z stepped profile extruded along Y=30:
  // x: [0..20] z: [0..5], plus step at x: [0..4] z: [5..12] (narrow step width 4 mm, riser height 7 mm).
  const stepProfile = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [20, 0] },
    { kind: 'line', start: [20, 5] },
    { kind: 'line', start: [4, 5] },
    { kind: 'line', start: [4, 12] },
    { kind: 'line', start: [0, 12] },
  ];
  const xzPlane = { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
  const stepBase = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: stepProfile, plane: xzPlane },
    { id: 'b', kind: 'extrude', sketch: 's', height: 24 },
  ];
  const concaveEdge = 'b.side2|b.side3';

  // Without rollOver, r=6 exceeds riser width (or height? Wait riser height=7 > 6, make riser height=4 & r=6!)
  const lowStepProfile = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [20, 0] },
    { kind: 'line', start: [20, 6] },
    { kind: 'line', start: [6, 6] },
    { kind: 'line', start: [6, 9] }, // step riser is only 3 mm tall!
    { kind: 'line', start: [0, 9] },
  ];
  const lowStepBase = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: lowStepProfile, plane: xzPlane },
    { id: 'b', kind: 'extrude', sketch: 's', height: 24 },
  ];

  // Default fillet with r=5 on 3 mm riser refuses with RADIUS_EXCEEDS_FACE (#1199 contract)
  assert.throws(
    () => evaluateCadPart(doc([
      ...lowStepBase,
      { id: 'f', kind: 'fillet', target: 'b', edges: [concaveEdge], radius: 5 },
    ])),
    e => e instanceof CadPartError && /\[RADIUS_EXCEEDS_FACE\]/.test(e.message),
  );

  // With rollOver: true, r=5 rolls cleanly over the 3 mm step!
  const { out: rolledConcave } = evalOut([
    ...lowStepBase,
    { id: 'f', kind: 'fillet', target: 'b', edges: [concaveEdge], radius: 5, rollOver: true },
  ], 'f');
  strictValid(rolledConcave.brep, 'concave step rollOver');
  assert.equal(isWatertight(rolledConcave.brep), true, 'concave step rollOver watertight');

  // Convex low wall: 20 x 20 x 4 box, top edge filleted with r=6 (> height 4) using keepTopEdge: true
  const lowBox = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: rect(0, 0, 20, 20) },
    { id: 'b', kind: 'extrude', sketch: 's', height: 4 },
  ];
  assert.throws(
    () => evaluateCadPart(doc([
      ...lowBox,
      { id: 'f', kind: 'fillet', target: 'b', edges: ['b.side0|b.top'], radius: 6 },
    ])),
    e => e instanceof CadPartError && /\[RADIUS_EXCEEDS_FACE\]/.test(e.message),
  );

  const { out: keptTop } = evalOut([
    ...lowBox,
    { id: 'f', kind: 'fillet', target: 'b', edges: ['b.side0|b.top'], radius: 6, keepTopEdge: true },
  ], 'f');
  strictValid(keptTop.brep, 'convex keepTopEdge');
  assert.equal(isWatertight(keptTop.brep), true, 'convex keepTopEdge watertight');
  // Bottom Z=0 is kept, top edge y=0,z=4 is trimmed below z=4 (not extending above z=4)
  const maxZ = Math.max(...keptTop.brep.vertices.map(v => v.point[2]));
  assert.ok(maxZ <= 4 + 1e-6, `keepTopEdge maxZ=${maxZ} must not exceed 4`);

  // Competing opposing fillets on narrow box (width=8, r=5 on BOTH sides) STILL refused even if rollOver passed
  const narrowBox = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: rect(0, 0, 20, 8) },
    { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
  ];
  assert.throws(
    () => evaluateCadPart(doc([
      ...narrowBox,
      { id: 'f', kind: 'fillet', target: 'b', edges: ['b.side0|b.top', 'b.side2|b.top'], radius: 5, rollOver: true },
    ])),
    e => e instanceof CadPartError && /\[RADIUS_EXCEEDS_FACE\]/.test(e.message),
  );

  // Circular low boss (radius 7 on 24x24x6 base, boss height 3, concave root fillet r=5 > 3 with rollOver: true)
  const bossBase = [
    { id: 's0', kind: 'sketch', profile: 'loop', segments: rect(-12, -12, 12, 12) },
    { id: 'p', kind: 'extrude', sketch: 's0', height: 6 },
    { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 7 },
    { id: 'boss', kind: 'extrude', sketch: 'c0', from: 6, height: 3 },
    { id: 'u', kind: 'union', target: 'p', tool: 'boss' },
  ];
  const { out: bossOut } = evalOut(bossBase, 'u');
  const bossFoot = bossOut.brep.edges
    .filter(e => /p\.top/.test(e.name) && /boss\.side0/.test(e.name))
    .map(e => e.name);
  assert.ok(bossFoot.length >= 1, 'found circular boss foot edges');
  assert.throws(
    () => evaluateCadPart(doc([...bossBase, { id: 'f', kind: 'fillet', target: 'u', edges: bossFoot, radius: 5 }])),
    e => e instanceof CadPartError && /\[RADIUS_EXCEEDS_FACE\]/.test(e.message),
  );
  const { out: circularRolled } = evalOut([
    ...bossBase,
    { id: 'f', kind: 'fillet', target: 'u', edges: bossFoot, radius: 5, rollOver: true },
  ], 'f');
  strictValid(circularRolled.brep, 'circular low boss rollOver');
  assert.equal(isWatertight(circularRolled.brep), true, 'circular low boss rollOver watertight');

  // Avoid unused warning for stepBase if any
  assert.equal(stepBase.length, 2);
});

test('custom thread: 90 deg flank angle, toleranceClass metadata, and startOffset on helical, faceted, and face-thread', () => {
  // Fundamental height at 90 deg is P / (2 * tan(45 deg)) = 0.5 * P
  near(threadFundamentalHeight(1.25, 90), 0.625, 'H(P, 90deg)', 1e-12);
  near(threadFundamentalHeight(1.25, 60), (Math.sqrt(3) / 2) * 1.25, 'H(P, 60deg)', 1e-12);
  assert.deepEqual(parseThreadToleranceClass('M8-6g'), { designation: 'M8-6g', nominalMM: 8, toleranceClass: '6g', external: true });
  assert.deepEqual(parseThreadToleranceClass('M8-6H'), { designation: 'M8-6H', nominalMM: 8, toleranceClass: '6H', external: false });

  // Helical 90 deg rod without startOffset: verify strict B-rep + exact 90 deg cross-section area
  const { out: rod90 } = evalOut([
    {
      id: 't',
      kind: 'thread',
      diameter: 8,
      pitch: 1.25,
      center: [0, 0],
      seat: 10,
      length: 10,
      flankAngle: 90,
      toleranceClass: 'M8-6g',
      form: 'helical',
    },
  ], 't');
  assert.equal(checkOutput(rod90).valid, true);
  strictValid(rod90.brep, 'helical 90 deg rod');
  assert.deepEqual(rod90.thread, {
    diameter: 8,
    pitch: 1.25,
    flankAngle: 90,
    toleranceClass: 'M8-6g',
    startOffset: 0,
    hand: 'right',
    external: true,
  });
  near(massPropertiesOf(rod90).volume / 10, isoArea(8, 1.25, 90), '90 deg rod area', 5e-4);

  // Helical 90 deg bolt with startOffset: 2.5
  const { out: boltStart } = evalOut([
    {
      id: 'b',
      kind: 'thread',
      diameter: 8,
      pitch: 1.25,
      center: [0, 0],
      seat: 0,
      length: 12,
      hex: { across: 13, height: 5 },
      flankAngle: 90,
      toleranceClass: 'M8-6g',
      startOffset: 2.5,
      form: 'helical',
    },
  ], 'b');
  strictValid(boltStart.brep, 'helical 90 deg bolt with startOffset');
  assert.equal(boltStart.thread?.startOffset, 2.5);
  assert.equal(boltStart.thread?.toleranceClass, 'M8-6g');

  // Faceted 90 deg rod with startOffset
  const { out: facStart } = evalOut([
    {
      id: 'tf',
      kind: 'thread',
      diameter: 8,
      pitch: 1.25,
      center: [0, 0],
      seat: 12,
      length: 12,
      flankAngle: 90,
      toleranceClass: 'M8-6g',
      startOffset: 2.5,
      form: 'faceted',
    },
  ], 'tf');
  assert.equal(checkOutput(facStart).valid, true);
  assert.equal(facStart.thread?.flankAngle, 90);
  assert.equal(facStart.thread?.startOffset, 2.5);

  // Helical 90 deg M8-6H nut with startOffset
  const { out: nut90 } = evalOut([
    {
      id: 'n',
      kind: 'thread',
      diameter: 8,
      pitch: 1.25,
      center: [0, 0],
      seat: 0,
      hex: { across: 13, height: 8, internal: true },
      flankAngle: 90,
      toleranceClass: 'M8-6H',
      startOffset: 2,
      form: 'helical',
    },
  ], 'n');
  strictValid(nut90.brep, 'helical 90 deg nut');
  assert.equal(nut90.thread?.toleranceClass, 'M8-6H');

  // face-thread on external shaft with flankAngle=90, toleranceClass='M8-6g', startOffset=2
  const { out: ftExt } = evalOut([
    { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4 },
    { id: 'sh', kind: 'extrude', sketch: 'c', height: 20 },
    {
      id: 'ft',
      kind: 'face-thread',
      target: 'sh',
      face: 'sh.side0',
      pitch: 1.25,
      length: 12,
      flankAngle: 90,
      toleranceClass: 'M8-6g',
      startOffset: 2,
    },
  ], 'ft');
  strictValid(ftExt.brep, 'face-thread external 90 deg + startOffset');
  assert.deepEqual(ftExt.thread, {
    diameter: 8,
    pitch: 1.25,
    flankAngle: 90,
    toleranceClass: 'M8-6g',
    startOffset: 2,
    hand: 'right',
    external: true,
  });

  // face-thread in tapped hole with flankAngle=90, toleranceClass='M8-6H', startOffset=1.5
  const { out: ftHole } = evalOut([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
    { id: 'p', kind: 'extrude', sketch: 's', height: 12 },
    { id: 'h', kind: 'hole', target: 'p', center: [15, 15], radius: 3.375 },
    {
      id: 'ft',
      kind: 'face-thread',
      target: 'h',
      face: 'h.side0',
      pitch: 1.25,
      diameter: 8,
      flankAngle: 90,
      toleranceClass: 'M8-6H',
      startOffset: 1.5,
    },
  ], 'ft');
  strictValid(ftHole.brep, 'face-thread internal 90 deg + startOffset');
  assert.deepEqual(ftHole.thread, {
    diameter: 8,
    pitch: 1.25,
    flankAngle: 90,
    toleranceClass: 'M8-6H',
    startOffset: 1.5,
    hand: 'right',
    external: false,
  });

  // Typed refusals for invalid flankAngle, toleranceClass, startOffset
  assert.throws(
    () => evaluateCadPart(doc([{ id: 't', kind: 'thread', diameter: 8, pitch: 1.25, center: [0, 0], seat: 10, length: 10, flankAngle: 10, form: 'helical' }])),
    e => e instanceof CadPartError && /\[THREAD_FLANK_ANGLE\]/.test(e.message),
  );
  assert.throws(
    () => evaluateCadPart(doc([{ id: 't', kind: 'thread', diameter: 8, pitch: 1.25, center: [0, 0], seat: 10, length: 10, toleranceClass: 'M8-9z', form: 'helical' }])),
    e => e instanceof CadPartError && /\[THREAD_TOLERANCE_CLASS\]/.test(e.message),
  );
  assert.throws(
    () => evaluateCadPart(doc([{ id: 't', kind: 'thread', diameter: 8, pitch: 1.25, center: [0, 0], seat: 10, length: 5, startOffset: 4.5, form: 'helical' }])),
    e => e instanceof CadPartError && /\[THREAD_START_OFFSET\]/.test(e.message),
  );
});

test('two oblique prism walls offset equally along their own normals', () => {
  const stock = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: [[0, 0], [8, 0], [0, 6]].map(start => ({ kind: 'line', start })) },
    { id: 'b', kind: 'extrude', sketch: 's', height: 5 },
  ];
  const { out: rigid } = evalOut([...stock, { id: 'placed', kind: 'translate', target: 'b', offset: [-1, 2, 0] }], 'placed');
  near(massPropertiesOf(rigid).volume, 120, 'rigid prism volume', 1e-9);
  // Hold y=0. Move x=0 to -d and 3x+4y=24 to 24+5d.
  for (const d of [-1, 1]) {
    const { out } = evalOut([...stock, {
      id: 'offset', kind: 'transform-face', target: 'b',
      faces: ['b.side1', 'b.side2'], mode: 'normal-offset', distance: d,
    }], 'offset');
    strictValid(out.brep);
    // Measure both signed distances on the shared vertical edge of the output.
    const corner = out.brep.vertices.reduce((best, v) => v.point[1] > best.point[1] ? v : best);
    const [cx, cy] = corner.point;
    near(-cx, d, 'signed distance to the original x=0 wall', 1e-9);
    near((3 * cx + 4 * cy - 24) / 5, d, 'signed distance to the original inclined wall', 1e-9);
    const xEnd = (24 + 5 * d) / 3;
    const yEnd = (24 + 8 * d) / 4;
    near(massPropertiesOf(out).volume, 5 * (xEnd + d) * yEnd / 2, 'triangular prism volume', 1e-9);
    for (const z of [0, 5]) {
      for (const [x, y] of [[-d, 0], [xEnd, 0], [-d, yEnd]]) {
        assert.ok(out.brep.vertices.some(v => Math.hypot(v.point[0] - x, v.point[1] - y, v.point[2] - z) < 1e-8));
      }
    }
  }
});
