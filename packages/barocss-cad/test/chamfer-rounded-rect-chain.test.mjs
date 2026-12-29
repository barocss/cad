import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  tessellateBrep,
} from '../dist/index.js';

const roundedRectSegments = [
  { kind: 'line', start: [4, 0] },
  { kind: 'arc', start: [36, 0], center: [36, 4], direction: 'ccw' },
  { kind: 'line', start: [40, 4] },
  { kind: 'arc', start: [40, 17], center: [36, 17], direction: 'ccw' },
  { kind: 'line', start: [36, 21] },
  { kind: 'arc', start: [4, 21], center: [4, 17], direction: 'ccw' },
  { kind: 'line', start: [0, 17] },
  { kind: 'arc', start: [0, 4], center: [4, 4], direction: 'ccw' },
];

const baseFeatures = [
  { id: 'sk', kind: 'sketch', profile: 'loop', segments: roundedRectSegments },
  { id: 'ext', kind: 'extrude', sketch: 'sk', height: 10 },
];

test('rounded-rectangle top chamfer promotes tangent straight+arc partial selections without pre-notching corner cylinders (#4198)', () => {
  const baseBrep = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: baseFeatures,
  }).outputs[0].brep;
  const baseVol = brepMassProperties(baseBrep, 1).volume;
  assert.ok(Math.abs(baseVol - 8262.6548) < 0.05, `unexpected base volume ${baseVol}`);

  const topEdges = baseBrep.edges
    .filter(e => e.name?.includes('ext.top'))
    .map(e => e.name);
  assert.equal(topEdges.length, 8);

  const partialSelections = [
    ['adjacent line + arc', ['ext.side0|ext.top', 'ext.side1|ext.top']],
    ['arc + two adjacent lines', ['ext.side7|ext.top', 'ext.side0|ext.top', 'ext.side1|ext.top']],
    ['opposite straight lines + one arc', ['ext.side0|ext.top', 'ext.side1|ext.top', 'ext.side4|ext.top']],
    ['full 8-edge top loop', topEdges],
  ];

  for (const [label, edges] of partialSelections) {
    const res = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        ...baseFeatures,
        { id: 'ch', kind: 'chamfer', target: 'ext', edges, distance: 1.5 },
      ],
    });
    const brep = res.outputs.at(-1).brep;
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `${label}: strict B-Rep failed: ${chk.issues.join('; ')}`);
    const vol = brepMassProperties(brep, 1).volume;
    assert.ok(Math.abs(vol - 8136.66) < 0.1, `${label}: expected full top loop chamfer volume ~8136.66, got ${vol}`);

    const mesh = tessellateBrep(brep);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const x = mesh.positions[i];
      const y = mesh.positions[i + 1];
      const z = mesh.positions[i + 2];
      assert.ok(z >= -1e-4 && z <= 10 + 1e-4, `${label}: z out of bounds: ${z}`);
      assert.ok(x >= -1e-4 && x <= 40 + 1e-4 && y >= -1e-4 && y <= 21 + 1e-4, `${label}: xy fin/flap out of bounds: (${x}, ${y}, ${z})`);
    }
  }
});

test('mixed line/arc/bezier extrusions support planar-cap fillet and reflex-corner chamfer miters (#5878/#5904)', () => {
  // 1. #5878 curved_grip: G1-chained line + arc + line + cubic bezier meeting flat top cap and straight wall side4
  const gripSegs = [
    { kind: 'line', start: [0, 0] },
    { kind: 'arc', start: [40, 0], center: [40, 10], direction: 'ccw' },
    { kind: 'line', start: [50, 10] },
    { kind: 'nurbs', start: [50, 30], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[50, 30], [50, 45], [20, 50], [0, 35]], weights: [1, 1, 1, 1] },
    { kind: 'line', start: [0, 35] },
  ];
  const gripBaseDoc = [
    { id: 'sk', kind: 'sketch', profile: 'loop', segments: gripSegs },
    { id: 'ex', kind: 'extrude', sketch: 'sk', height: 20 },
  ];
  const gripBase = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: gripBaseDoc }).outputs[0].brep;
  const gripVol0 = brepMassProperties(gripBase, 1).volume;
  const gripTop = gripBase.edges.filter(e => e.name?.endsWith('|ex.top')).map(e => e.name);
  assert.equal(gripTop.length, 5);
  let prevDelta = 0;
  for (const r of [0.5, 1.0, 2.0]) {
    const res = evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [...gripBaseDoc, { id: 'fl', kind: 'fillet', target: 'ex', edges: gripTop, radius: r }],
    }).outputs.at(-1).brep;
    const chk = checkBrep(res, { strict: true });
    assert.equal(chk.valid, true, `grip fillet r=${r}: ${chk.issues.join('; ')}`);
    const delta = gripVol0 - brepMassProperties(res, 1).volume;
    assert.ok(delta > 0, `grip fillet r=${r} must remove material`);
    if (prevDelta > 0) {
      const ratio = delta / prevDelta;
      assert.ok(ratio > 3.7 && ratio < 4.2, `grip fillet r=${r} O(r^2) scaling ratio=${ratio}`);
    }
    prevDelta = delta;
  }

  // 2. #5904 p07_chamfer_mixed: line + non-tangent arc + reflex corner + cubic bezier + convex corner + line
  const p07Segs = [
    { kind: 'line', start: [-20, -15] },
    { kind: 'arc', start: [20, -15], center: [14.432235637169978, 0], direction: 'ccw' },
    { kind: 'nurbs', start: [20, 15], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[20, 15], [5, 28], [-15, 25], [-20, 15]], weights: [1, 1, 1, 1] },
    { kind: 'line', start: [-20, 15] },
  ];
  const p07BaseDoc = [
    { id: 'sk', kind: 'sketch', profile: 'loop', segments: p07Segs },
    { id: 'ex', kind: 'extrude', sketch: 'sk', height: 24 },
  ];
  const p07Base = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: p07BaseDoc }).outputs[0].brep;
  const p07Vol0 = brepMassProperties(p07Base, 1).volume;
  const p07Top = p07Base.edges.filter(e => e.name?.endsWith('|ex.top')).map(e => e.name);
  assert.equal(p07Top.length, 4);
  prevDelta = 0;
  for (const d of [0.5, 1.0, 2.0]) {
    const res = evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [...p07BaseDoc, { id: 'ch', kind: 'chamfer', target: 'ex', edges: p07Top, distance: d }],
    }).outputs.at(-1).brep;
    const chk = checkBrep(res, { strict: true });
    assert.equal(chk.valid, true, `p07 chamfer d=${d}: ${chk.issues.join('; ')}`);
    const delta = p07Vol0 - brepMassProperties(res, 1).volume;
    assert.ok(delta > 0, `p07 chamfer d=${d} must remove material`);
    if (prevDelta > 0) {
      const ratio = delta / prevDelta;
      assert.ok(ratio > 3.7 && ratio < 4.2, `p07 chamfer d=${d} O(d^2) scaling ratio=${ratio}`);
    }
    prevDelta = delta;
  }
});
