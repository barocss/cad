import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStep,
  finishBrepEdges,
  importStep,
  kernelDiagnosticOf,
  tessellateBrep,
} from '../dist/index.js';
import { makeNonFiniteValues } from './helpers/adversarial-fixtures.mjs';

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

test('rounded-rectangle top and bottom chamfers with setback d >= corner_r clip apex cleanly with exact closed-form volume (#5906)', () => {
  const makeRoundedRect = (w, h, r, ox = 0, oy = 0) => [
    { kind: 'line', start: [ox - w / 2 + r, oy - h / 2] },
    { kind: 'arc', start: [ox + w / 2 - r, oy - h / 2], center: [ox + w / 2 - r, oy - h / 2 + r], direction: 'ccw' },
    { kind: 'line', start: [ox + w / 2, oy - h / 2 + r] },
    { kind: 'arc', start: [ox + w / 2, oy + h / 2 - r], center: [ox + w / 2 - r, oy + h / 2 - r], direction: 'ccw' },
    { kind: 'line', start: [ox + w / 2 - r, oy + h / 2] },
    { kind: 'arc', start: [ox - w / 2 + r, oy + h / 2], center: [ox - w / 2 + r, oy + h / 2 - r], direction: 'ccw' },
    { kind: 'line', start: [ox - w / 2, oy + h / 2 - r] },
    { kind: 'arc', start: [ox - w / 2, oy - h / 2 + r], center: [ox - w / 2 + r, oy - h / 2 + r], direction: 'ccw' },
  ];

  // Closed-form volume removed by a 45-deg bevel of setback d >= r around a rounded rect (w x h, corner radius r):
  // Straight sides: 2*((w-2r) + (h-2r)) * d^2/2; four quarter-corner mitered cone-pyramid corners:
  // Integrate cross-section area A(z) from z=0..d:
  //   For u = d - z in [0, d]:
  //   - when u >= r: sharp square corner of side u removes (4-pi)*r^2 + 4*r*(u-r) + 0? Better: exact slice area!
  //   Original cross-section area = w*h - (4 - pi)*r^2.
  //   At height z above bevel bottom (setback u = d - z from outer box wall):
  //     if u <= r: inset rounded rect has corner radius (r - u), area = (w-2u)*(h-2u) - (4-pi)*(r-u)^2
  //     if u > r: sharp rectangle of size (w-2u) x (h-2u), area = (w-2u)*(h-2u)
  const exactBevelRemoved = (w, h, r, d) => {
    const a0 = w * h - (4 - Math.PI) * r * r;
    // Exact integral of (a0 - A(u)) du for u in [0, d]:
    // int_0^d [ a0 - (w - 2u)(h - 2u) ] du + int_0^r (4 - pi)(r - u)^2 du
    const rectPart = a0 * d - (w * h * d - (w + h) * d * d + (4 / 3) * d * d * d);
    const arcPart = (4 - Math.PI) * (r * r * r) / 3;
    return rectPart + arcPart;
  };

  // 1. Exact #5906 walnut plinth repro: w=196, h=240, r=2.5, depth=25, top d=5.5, bottom d=4.8
  const topLoop = Array.from({ length: 8 }, (_, i) => `ext.side${i}|ext.top`);
  const botLoop = Array.from({ length: 8 }, (_, i) => `ext.bottom|ext.side${i}`);
  const plinth = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'loop', segments: makeRoundedRect(196, 240, 2.5) },
      { id: 'ext', kind: 'extrude', sketch: 'sk', height: 25 },
      { id: 'ch_top', kind: 'chamfer', target: 'ext', edges: topLoop, distance: 5.5 },
      { id: 'ch_bot', kind: 'chamfer', target: 'ch_top', edges: botLoop, distance: 4.8 },
    ],
  }).outputs.at(-1).brep;
  const chkPlinth = checkBrep(plinth, { strict: true });
  assert.equal(chkPlinth.valid, true, `plinth strict failed: ${chkPlinth.issues.join('; ')}`);
  const baseVol = (196 * 240 - (4 - Math.PI) * 2.5 * 2.5) * 25;
  const expectedVol = baseVol - exactBevelRemoved(196, 240, 2.5, 5.5) - exactBevelRemoved(196, 240, 2.5, 4.8);
  const actualVol = brepMassProperties(plinth, 1).volume;
  assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 1e-9, `plinth vol=${actualVol} vs exact=${expectedVol}`);

  // 2. Boundary equality d === corner_r (r=4, d=4) and off-origin translated frame (ox=35, oy=-22)
  const eqRes = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'loop', segments: makeRoundedRect(40, 30, 4, 35, -22) },
      { id: 'ext', kind: 'extrude', sketch: 'sk', height: 15 },
      { id: 'ch', kind: 'chamfer', target: 'ext', edges: topLoop, distance: 4 },
    ],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(eqRes, { strict: true }).valid, true);
  const eqExpected = (40 * 30 - (4 - Math.PI) * 16) * 15 - exactBevelRemoved(40, 30, 4, 4);
  assert.ok(Math.abs(brepMassProperties(eqRes, 1).volume - eqExpected) / eqExpected < 1e-9);

  // 3. Asymmetric chamfer with planar leg > corner_r (distance=6, distance2=3, r=2.5)
  const asymRes = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'loop', segments: makeRoundedRect(60, 40, 2.5) },
      { id: 'ext', kind: 'extrude', sketch: 'sk', height: 20 },
      { id: 'ch', kind: 'chamfer', target: 'ext', edges: topLoop, distance: 6, distance2: 3 },
    ],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(asymRes, { strict: true }).valid, true);
  assert.ok(brepMassProperties(asymRes, 1).volume < (60 * 40 - (4 - Math.PI) * 6.25) * 20 - 100);

  // 4. Adversarial refusal: full closed circular rim with d >= R must STILL refuse cleanly
  assert.throws(() => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4 },
      { id: 'cyl', kind: 'extrude', sketch: 'sk', height: 20 },
      { id: 'ch', kind: 'chamfer', target: 'cyl', edges: ['cyl.side0#1|cyl.top', 'cyl.side0#2|cyl.top'], distance: 4.5 },
    ],
  }), /does not fit inside a circle|RADIUS_EXCEEDS_FACE/);

  // 5. Adversarial refusal: oversized d >= depth on rounded rect must STILL refuse cleanly
  assert.throws(() => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'loop', segments: makeRoundedRect(60, 40, 2.5) },
      { id: 'ext', kind: 'extrude', sketch: 'sk', height: 5 },
      { id: 'ch', kind: 'chamfer', target: 'ext', edges: ['ext.side0|ext.top'], distance: 5.5 },
    ],
  }), /too large|RADIUS_EXCEEDS_FACE/);
});

test('#6012: closed 4-bezier extrude cushion fillet edges=outer completes fast with compact patches at r=4.5 and r=2.25', () => {
  const mkBez = (p0, c1, c2, p3) => ({
    kind: 'nurbs',
    start: p0,
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [p0, c1, c2, p3],
  });
  const segs = [
    mkBez([0, 110], [32, 110], [46, 96], [46, 66]),
    mkBez([46, 66], [46, 36], [32, 22], [0, 22]),
    mkBez([0, 22], [-32, 22], [-46, 36], [-46, 66]),
    mkBez([-46, 66], [-46, 96], [-32, 110], [0, 110]),
  ];
  const yzPlane = { origin: [-21, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] };
  const baseFeatures = [
    { id: 'cush', kind: 'sketch', profile: 'loop', plane: yzPlane, segments: segs },
    { id: 'cush_body', kind: 'extrude', sketch: 'cush', height: 42 },
  ];
  const base = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: baseFeatures }).outputs[0].brep;
  const baseVol = brepMassProperties(base, 1).volume;
  const outerEdges = base.edges.filter(e => e.name?.includes('.top') || e.name?.includes('.bottom')).map(e => e.name);
  assert.equal(outerEdges.length, 8);

  const vols = new Map();
  for (const r of [2.25, 4.5]) {
    const t0 = performance.now();
    const out = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [...baseFeatures, { id: 'f1', kind: 'fillet', target: 'cush_body', edges: outerEdges, radius: r }],
    }).outputs[0].brep;
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 6000, `r=${r} exceeded performance ceiling: ${elapsedMs.toFixed(1)} ms`);
    const chk = checkBrep(out, { strict: true });
    assert.equal(chk.valid, true, `r=${r} strict check failed: ${chk.issues.join('; ')}`);
    assert.ok(out.faces.length <= 30, `r=${r} expected compact multi-span fillet patches (<= 30 faces), got ${out.faces.length}`);
    const vol = brepMassProperties(out, 1).volume;
    assert.ok(vol < baseVol && vol > baseVol * 0.9, `r=${r} unexpected vol=${vol} vs base=${baseVol}`);
    const rt = importStep(exportStep(out));
    const rtVol = brepMassProperties(rt, 1).volume;
    assert.ok(Math.abs(rtVol - vol) / vol < 1e-6, `r=${r} STEP RT relErr=${Math.abs(rtVol - vol) / vol}`);
    vols.set(r, vol);
  }
  assert.ok(vols.get(4.5) < vols.get(2.25), 'larger fillet radius must remove strictly more material');

  // Tilted SE(3) off-origin frame invariance
  const tiltedPlane = { origin: [15, -18, 24], normal: [0.6, 0, 0.8], xAxis: [0, 1, 0] };
  const tiltedBase = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'cush', kind: 'sketch', profile: 'loop', plane: tiltedPlane, segments: segs },
      { id: 'cush_body', kind: 'extrude', sketch: 'cush', height: 42 },
    ],
  }).outputs[0].brep;
  const tiltedOuter = tiltedBase.edges.filter(e => e.name?.includes('.top') || e.name?.includes('.bottom')).map(e => e.name);
  const tiltedOut = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'cush', kind: 'sketch', profile: 'loop', plane: tiltedPlane, segments: segs },
      { id: 'cush_body', kind: 'extrude', sketch: 'cush', height: 42 },
      { id: 'f1', kind: 'fillet', target: 'cush_body', edges: tiltedOuter, radius: 4.5 },
    ],
  }).outputs[0].brep;
  assert.equal(checkBrep(tiltedOut, { strict: true }).valid, true);
  const tiltedVol = brepMassProperties(tiltedOut, 1).volume;
  assert.ok(Math.abs(tiltedVol - vols.get(4.5)) / vols.get(4.5) < 1e-6, `SE(3) tilted vol mismatch: ${tiltedVol} vs ${vols.get(4.5)}`);
});

test('#6078: multi-bezier closed extrusion (walnut_handle) fillets all 24 sharp cap+vertical edges cleanly across radii, CW winding, SE(3), through-hole, G1 pole, and refusals', () => {
  const mkBez = (p0, c1, c2, p3) => ({
    kind: 'nurbs',
    start: p0,
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [p0, c1, c2, p3],
  });
  const handleSegs = [
    { kind: 'line', start: [61.85, 149.8] },
    mkBez([72.0, 149.9], [83.5, 149.8], [93.2, 145.0], [98.8, 134.0]),
    mkBez([98.8, 134.0], [102.8, 126.0], [106.2, 114.0], [110.2, 100.0]),
    mkBez([110.2, 100.0], [114.2, 86.0], [118.2, 72.0], [120.8, 63.0]),
    mkBez([120.8, 63.0], [122.5, 57.5], [122.4, 53.0], [116.2, 52.4]),
    mkBez([116.2, 52.4], [109.5, 51.8], [103.8, 56.8], [99.6, 64.2]),
    mkBez([99.6, 64.2], [95.4, 71.8], [92.6, 82.0], [90.8, 92.0]),
    mkBez([90.8, 92.0], [89.2, 101.0], [87.6, 111.0], [84.2, 120.0]),
    mkBez([84.2, 120.0], [80.6, 126.5], [74.5, 128.4], [66.0, 128.6]),
    { kind: 'line', start: [66.0, 128.6] },
    { kind: 'line', start: [61.85, 128.7] },
  ];
  const xzPlane = { origin: [0, 11.8, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
  const baseFeatures = [
    { id: 'handle_side', kind: 'sketch', profile: 'loop', plane: xzPlane, segments: handleSegs },
    { id: 'wh', kind: 'extrude', sketch: 'handle_side', height: 23.6 },
  ];
  const base = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: baseFeatures }).outputs[0].brep;
  const baseVol = brepMassProperties(base, 1).volume;
  // All 24 sharp edges: 11 bottom + 11 top + 2 sharp ~88.6 deg vertical corners (side0|side10, side10|side9)
  const sharpEdges = base.edges
    .filter(e => e.name?.includes('.bottom') || e.name?.includes('.top') || e.name === 'wh.side0|wh.side10' || e.name === 'wh.side10|wh.side9')
    .map(e => e.name);
  assert.equal(sharpEdges.length, 24);

  const vols = new Map();
  for (const r of [2.0, 4.0]) {
    const t0 = performance.now();
    const out = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [...baseFeatures, { id: 'fl', kind: 'fillet', target: 'wh', edges: sharpEdges, radius: r }],
    }).outputs[0].brep;
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 6000, `walnut_handle r=${r} took ${elapsedMs.toFixed(1)} ms (> 6000 ms)`);
    const chk = checkBrep(out, { strict: true });
    assert.equal(chk.valid, true, `walnut_handle r=${r} strict failed: ${chk.issues.join('; ')}`);
    assert.equal(out.shells.length, 1);
    assert.equal(out.shells[0].closed, true);
    assert.equal(out.faces.length, 53);
    const vol = brepMassProperties(out, 1).volume;
    const dVol = baseVol - vol;
    assert.ok(dVol > 100 && dVol < 5000, `walnut_handle r=${r} unexpected dVol=${dVol}`);
    const rt = importStep(exportStep(out));
    const rtVol = brepMassProperties(rt, 1).volume;
    assert.ok(Math.abs(rtVol - vol) / vol < 1e-6, `walnut_handle r=${r} STEP RT relErr=${Math.abs(rtVol - vol) / vol}`);
    vols.set(r, vol);
  }
  const dVol2 = baseVol - vols.get(2.0);
  const dVol4 = baseVol - vols.get(4.0);
  const ratio = dVol4 / dVol2;
  assert.ok(ratio > 3.7 && ratio < 4.1, `expected ~O(r^2) removal scaling (4x), got ${ratio.toFixed(3)}`);

  // Pillar 2: CW-reversed profile produces identical volume to CCW
  const cwSegs = [
    { kind: 'line', start: [61.85, 128.7] },
    mkBez([66.0, 128.6], [74.5, 128.4], [80.6, 126.5], [84.2, 120.0]),
    mkBez([84.2, 120.0], [87.6, 111.0], [89.2, 101.0], [90.8, 92.0]),
    mkBez([90.8, 92.0], [92.6, 82.0], [95.4, 71.8], [99.6, 64.2]),
    mkBez([99.6, 64.2], [103.8, 56.8], [109.5, 51.8], [116.2, 52.4]),
    mkBez([116.2, 52.4], [122.4, 53.0], [122.5, 57.5], [120.8, 63.0]),
    mkBez([120.8, 63.0], [118.2, 72.0], [114.2, 86.0], [110.2, 100.0]),
    mkBez([110.2, 100.0], [106.2, 114.0], [102.8, 126.0], [98.8, 134.0]),
    mkBez([98.8, 134.0], [93.2, 145.0], [83.5, 149.8], [72.0, 149.9]),
    { kind: 'line', start: [72.0, 149.9] },
    { kind: 'line', start: [61.85, 149.8] },
  ];
  const cwBaseFeatures = [
    { id: 'handle_cw', kind: 'sketch', profile: 'loop', plane: xzPlane, segments: cwSegs },
    { id: 'wh_cw', kind: 'extrude', sketch: 'handle_cw', height: 23.6 },
  ];
  const cwBase = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: cwBaseFeatures }).outputs[0].brep;
  const cwSharp = cwBase.edges
    .filter(e => e.name?.includes('.bottom') || e.name?.includes('.top') || e.name === 'wh_cw.side0|wh_cw.side10' || e.name === 'wh_cw.side10|wh_cw.side9')
    .map(e => e.name);
  assert.equal(cwSharp.length, 24);
  const cwOut = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...cwBaseFeatures, { id: 'fl_cw', kind: 'fillet', target: 'wh_cw', edges: cwSharp, radius: 4.0 }],
  }).outputs[0].brep;
  assert.equal(checkBrep(cwOut, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(cwOut, 1).volume - vols.get(4.0)) / vols.get(4.0) < 1e-6);

  // Pillar 2: SE(3) tilted off-origin frame invariance
  const tiltedPlane = { origin: [17.5, -23.4, 41.2], normal: [0.6, -0.48, 0.64], xAxis: [0.8, 0.36, -0.48] };
  const tiltedBaseFeatures = [
    { id: 'handle_t', kind: 'sketch', profile: 'loop', plane: tiltedPlane, segments: handleSegs },
    { id: 'wh_t', kind: 'extrude', sketch: 'handle_t', height: 23.6 },
  ];
  const tiltedBase = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: tiltedBaseFeatures }).outputs[0].brep;
  const tiltedSharp = tiltedBase.edges
    .filter(e => e.name?.includes('.bottom') || e.name?.includes('.top') || e.name === 'wh_t.side0|wh_t.side10' || e.name === 'wh_t.side10|wh_t.side9')
    .map(e => e.name);
  const tiltedOut = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...tiltedBaseFeatures, { id: 'fl_t', kind: 'fillet', target: 'wh_t', edges: tiltedSharp, radius: 4.0 }],
  }).outputs[0].brep;
  assert.equal(checkBrep(tiltedOut, { strict: true }).valid, true);
  const tiltedVol = brepMassProperties(tiltedOut, 1).volume;
  assert.ok(Math.abs(tiltedVol - vols.get(4.0)) / vols.get(4.0) < 1e-6, `SE(3) vol mismatch: ${tiltedVol} vs ${vols.get(4.0)}`);
  const tiltedRtVol = brepMassProperties(importStep(exportStep(tiltedOut)), 1).volume;
  assert.ok(Math.abs(tiltedRtVol - tiltedVol) / tiltedVol < 1e-6);

  // Pillar 1: Multi-loop planar cap (through-hole cut in walnut_handle) fillets both outer bezier rim and inner hole rim cleanly
  const pinBrep = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'pin_sk', kind: 'sketch', profile: 'circle', plane: { ...xzPlane, origin: [0, 15, 0] }, center: [82, 138], radius: 2.0 },
      { id: 'pin', kind: 'extrude', sketch: 'pin_sk', height: 30 },
    ],
  }).outputs[0].brep;
  const holedBase = booleanAnalytic(base, pinBrep, 'difference');
  const holedSharp = holedBase.edges
    .filter(e => e.name?.includes('.bottom') || e.name?.includes('.top') || e.name === 'wh.side0|wh.side10' || e.name === 'wh.side10|wh.side9')
    .map(e => e.name);
  assert.ok(holedSharp.length >= 26, `expected outer + inner hole + 2 vertical edges (>= 26), got ${holedSharp.length}`);
  const holedOut = finishBrepEdges(holedBase, holedSharp, 2.0, 'fillet', 'fl_hole');
  assert.equal(checkBrep(holedOut, { strict: true }).valid, true);
  assert.equal(holedOut.shells.length, 1);
  assert.equal(holedOut.shells[0].closed, true);
  const holedVol = brepMassProperties(holedOut, 1).volume;
  assert.ok(holedVol < vols.get(2.0) - 200, `holed filleted volume ${holedVol} must be well below unholed ${vols.get(2.0)}`);

  // Pillar 4: Pure G1-smooth multi-bezier + 2 sharp line-line vertical corners exercises eqCylPole when hasSubRimCrease is false
  const g1PoleSegs = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [0, 30] },
    mkBez([10, 30], [25, 30], [40, 25], [40, 15]),
    mkBez([40, 15], [40, 5], [25, 0], [10, 0]),
    { kind: 'line', start: [10, 0] },
  ];
  const g1Features = [
    { id: 'g1_sk', kind: 'sketch', profile: 'loop', segments: g1PoleSegs },
    { id: 'g1_ex', kind: 'extrude', sketch: 'g1_sk', height: 20 },
  ];
  const g1Base = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: g1Features }).outputs[0].brep;
  const g1Sharp = g1Base.edges
    .filter(e => e.name?.includes('.bottom') || e.name?.includes('.top') || e.name === 'g1_ex.side0|g1_ex.side1' || e.name === 'g1_ex.side0|g1_ex.side4')
    .map(e => e.name);
  assert.equal(g1Sharp.length, 12);
  const g1Out = finishBrepEdges(g1Base, g1Sharp, 3.0, 'fillet', 'fl_g1');
  assert.equal(checkBrep(g1Out, { strict: true }).valid, true);
  assert.equal(g1Out.shells.length, 1);
  assert.equal(g1Out.shells[0].closed, true);
  const g1Vol = brepMassProperties(g1Out, 1).volume;
  const g1RtVol = brepMassProperties(importStep(exportStep(g1Out)), 1).volume;
  assert.ok(Math.abs(g1RtVol - g1Vol) / g1Vol < 1e-6);

  // Pillar 3: Oversized r=6.5 (> 4.1512 mm short straight wall) refuses cleanly with RADIUS_EXCEEDS_FACE, and non-finite inputs refuse cleanly
  assert.throws(
    () => finishBrepEdges(base, sharpEdges, 6.5, 'fillet', 'fl_over'),
    /RADIUS_EXCEEDS_FACE/,
  );
  for (const bad of [...makeNonFiniteValues(), 0, -2]) {
    assert.throws(() => finishBrepEdges(base, sharpEdges, bad, 'fillet', 'fl_bad'));
  }

  // Pillar 3 (Critic R1 counterexample): pre-rounded vertical corners (R=3.0) accept top-cap fillet at r=3.0,
  // and refuse r=3.05 and r=3.5 immediately with [RADIUS_EXCEEDS_FACE] and diagnostic.limit ≈ 3.0 instead of
  // building an inverted horn-torus tool.
  const preVert = finishBrepEdges(base, ['wh.side0|wh.side10', 'wh.side10|wh.side9'], 3.0, 'fillet', 'pv');
  assert.equal(checkBrep(preVert, { strict: true }).valid, true);
  const preTopEdges = preVert.edges.filter(e => e.name?.includes('.top')).map(e => e.name);
  assert.equal(preTopEdges.length, 13);
  const preTopEq = finishBrepEdges(preVert, preTopEdges, 3.0, 'fillet', 'pt_eq');
  assert.equal(checkBrep(preTopEq, { strict: true }).valid, true);
  assert.equal(preTopEq.shells.length, 1);
  assert.equal(preTopEq.shells[0].closed, true);
  for (const overR of [3.05, 3.5]) {
    assert.throws(
      () => finishBrepEdges(preVert, preTopEdges, overR, 'fillet', `pt_over_${overR}`),
      err => {
        assert.match(String(err?.message ?? ''), /RADIUS_EXCEEDS_FACE/);
        const diag = kernelDiagnosticOf(err);
        assert.ok(diag, `expected KernelDiagnostic on error: ${err?.message}`);
        assert.equal(diag.diagnosticCode, 'RADIUS_EXCEEDS_FACE');
        assert.ok(Math.abs(diag.measured - overR) <= 1e-6, `expected measured ${overR}, got ${diag.measured}`);
        assert.ok(Math.abs(diag.limit - 3.0) < 1e-4, `expected limit ≈ 3.0, got ${diag.limit}`);
        return true;
      },
    );
  }
});

test('#5839: smooth loft + shell open=top rim fillet succeeds across outer and inner loops, SE(3) frames, and 2-station lofts while refusing competing overlaps', () => {
  const rrLoop = (w, h, r) => {
    const hw = w / 2, hh = h / 2;
    return [
      { kind: 'line', start: [-hw + r, -hh] },
      { kind: 'arc', start: [hw - r, -hh], center: [hw - r, -hh + r], direction: 'ccw' },
      { kind: 'line', start: [hw, -hh + r] },
      { kind: 'arc', start: [hw, hh - r], center: [hw - r, hh - r], direction: 'ccw' },
      { kind: 'line', start: [hw - r, hh] },
      { kind: 'arc', start: [-hw + r, hh], center: [-hw + r, hh - r], direction: 'ccw' },
      { kind: 'line', start: [-hw, hh - r] },
      { kind: 'arc', start: [-hw, -hh + r], center: [-hw + r, -hh + r], direction: 'ccw' },
    ];
  };
  const makeFlacon = (plane, twoStation = false) => twoStation
    ? [
      { id: 's0', kind: 'sketch', plane, profile: 'loop', segments: rrLoop(48, 30, 10) },
      { id: 's1', kind: 'sketch', plane, profile: 'circle', center: [0, 0], radius: 14 },
      { id: 'loft', kind: 'loft', sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 50 }], smooth: true },
      { id: 'sh', kind: 'shell', target: 'loft', thickness: 2.5, open: ['loft.top'] },
    ]
    : [
      { id: 's0', kind: 'sketch', plane, profile: 'loop', segments: rrLoop(52, 32, 10) },
      { id: 's1', kind: 'sketch', plane, profile: 'loop', segments: rrLoop(60, 38, 14) },
      { id: 's2', kind: 'sketch', plane, profile: 'circle', center: [0, 0], radius: 14 },
      { id: 'loft', kind: 'loft', sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 45 }, { sketch: 's2', z: 85 }], smooth: true },
      { id: 'sh', kind: 'shell', target: 'loft', thickness: 2.5, open: ['loft.top'] },
    ];
  const xyPlane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const baseF = makeFlacon(xyPlane);
  const shBrep = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: baseF }).outputs[0].brep;
  const shVol = brepMassProperties(shBrep, 1).volume;
  const topEdges = shBrep.edges.filter(e => e.name?.includes('sh.open.top')).map(e => e.name);
  assert.equal(topEdges.length, 16);

  const removed = new Map();
  let vol08 = 0;
  for (const r of [0.5, 0.8, 1.0]) {
    const out = evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [...baseF, { id: 'fl', kind: 'fillet', target: 'sh', edges: topEdges, radius: r }],
    }).outputs[0].brep;
    const chk = checkBrep(out, { strict: true });
    assert.equal(chk.valid, true, `flacon r=${r} strict failed: ${chk.issues.join('; ')}`);
    assert.equal(out.shells.length, 1);
    assert.equal(out.shells[0].closed, true);
    const vol = brepMassProperties(out, 1).volume;
    const dVol = shVol - vol;
    assert.ok(dVol > 5 && dVol < 80, `flacon r=${r} unexpected removed volume ${dVol}`);
    removed.set(r, dVol);
    if (r === 0.8) vol08 = vol;
    const rtVol = brepMassProperties(importStep(exportStep(out)), 1).volume;
    assert.ok(Math.abs(rtVol - vol) / vol < 1e-6, `flacon r=${r} STEP RT relErr=${Math.abs(rtVol - vol) / vol}`);
  }
  const ratio = removed.get(1.0) / removed.get(0.5);
  assert.ok(ratio > 3.7 && ratio < 4.3, `expected ~4x O(r^2) removal ratio from r=0.5 to r=1.0, got ${ratio.toFixed(3)}`);

  // Pillar 2: SE(3) tilted off-origin frame invariance
  const tiltedPlane = { origin: [37.5, -24.25, 19.75], normal: [0.6, 0, 0.8], xAxis: [0.8, 0, -0.6] };
  const tiltBase = makeFlacon(tiltedPlane);
  const tiltOut = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...tiltBase, { id: 'fl', kind: 'fillet', target: 'sh', edges: topEdges, radius: 0.8 }],
  }).outputs[0].brep;
  assert.equal(checkBrep(tiltOut, { strict: true }).valid, true);
  const tiltVol = brepMassProperties(tiltOut, 1).volume;
  assert.ok(Math.abs(tiltVol - vol08) / vol08 < 1e-6, `SE(3) flacon vol mismatch: ${tiltVol} vs ${vol08}`);
  const tiltRtVol = brepMassProperties(importStep(exportStep(tiltOut)), 1).volume;
  assert.ok(Math.abs(tiltRtVol - tiltVol) / tiltVol < 1e-6);

  // 2-station rounded-rect -> circle smooth loft + shell + top rim fillet
  const twoBase = makeFlacon(xyPlane, true);
  const twoOut = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...twoBase, { id: 'fl', kind: 'fillet', target: 'sh', edges: topEdges, radius: 0.8 }],
  }).outputs[0].brep;
  assert.equal(checkBrep(twoOut, { strict: true }).valid, true);
  const twoVol = brepMassProperties(twoOut, 1).volume;
  const twoRtVol = brepMassProperties(importStep(exportStep(twoOut)), 1).volume;
  assert.ok(Math.abs(twoRtVol - twoVol) / twoVol < 1e-6);

  // Oversized radii (>= t/2 = 1.25 mm) refuse immediately with [RADIUS_EXCEEDS_FACE] (circle vs NURBS curve branch)
  for (const overR of [1.25, 1.5]) {
    assert.throws(
      () => evaluateCadPart({
        format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
        features: [...baseF, { id: 'fl', kind: 'fillet', target: 'sh', edges: topEdges, radius: overR }],
      }),
      err => {
        const diag = kernelDiagnosticOf(err);
        assert.equal(diag?.diagnosticCode, 'RADIUS_EXCEEDS_FACE', `expected RADIUS_EXCEEDS_FACE, got ${err?.message}`);
        assert.ok(diag.limit > 1.0 && diag.limit < 1.25, `unexpected limit ${diag.limit}`);
        return true;
      },
    );
  }

  // Pillar 4: Competing non-circular NURBS vs NURBS and NURBS vs line loops on one planar face refuse with [RADIUS_EXCEEDS_FACE]
  const ovalSegs = (rx, ry) => {
    const k = 0.5522847498;
    const mkB = (p0, p1, p2, p3) => ({ kind: 'nurbs', start: p0, degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [p0, p1, p2, p3] });
    return [
      mkB([rx, 0], [rx, ry * k], [rx * k, ry], [0, ry]),
      mkB([0, ry], [-rx * k, ry], [-rx, ry * k], [-rx, 0]),
      mkB([-rx, 0], [-rx, -ry * k], [-rx * k, -ry], [0, -ry]),
      mkB([0, -ry], [rx * k, -ry], [rx, -ry * k], [rx, 0]),
    ];
  };
  const ovalOuter = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'os1', kind: 'sketch', plane: xyPlane, profile: 'loop', segments: ovalSegs(24, 15) },
      { id: 'oe1', kind: 'extrude', sketch: 'os1', height: 20 },
    ],
  }).outputs[0].brep;
  const ovalInner = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'os2', kind: 'sketch', plane: { ...xyPlane, origin: [0, 0, -2] }, profile: 'loop', segments: ovalSegs(22, 13) },
      { id: 'oe2', kind: 'extrude', sketch: 'os2', height: 24 },
    ],
  }).outputs[0].brep;
  const ovalTube = booleanAnalytic(ovalOuter, ovalInner, 'difference');
  const ovalTubeTop = ovalTube.edges.filter(e => e.name?.includes('oe1.top')).map(e => e.name);
  assert.equal(ovalTubeTop.length, 8);
  assert.throws(
    () => finishBrepEdges(ovalTube, ovalTubeTop, 1.3, 'fillet', 'oval_tube_over'),
    err => {
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'RADIUS_EXCEEDS_FACE');
      assert.ok(diag.limit > 0.9 && diag.limit < 1.1, `unexpected oval tube limit ${diag.limit}`);
      return true;
    },
  );
  const ovalShell = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'os', kind: 'sketch', plane: xyPlane, profile: 'loop', segments: ovalSegs(24, 15) },
      { id: 'oe', kind: 'extrude', sketch: 'os', height: 20 },
      { id: 'osh', kind: 'shell', target: 'oe', thickness: 2.0, open: ['oe.top'] },
    ],
  }).outputs[0].brep;
  const ovalTopEdges = ovalShell.edges.filter(e => e.name?.includes('oe.top')).map(e => e.name);
  assert.ok(ovalTopEdges.length >= 8);
  assert.throws(
    () => finishBrepEdges(ovalShell, ovalTopEdges, 1.3, 'fillet', 'oval_over'),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'RADIUS_EXCEEDS_FACE',
  );

  // Pillar 2/3 (Critic R1 counterexample): symmetric golden-section curve-to-curve distance check eliminates
  // chord-sagitta bias and order dependence on large-radius phase-shifted cubic-Bezier rings (R=40/38, R=200/198).
  const cubicCircleSegs = (rad, phase = 0) => {
    const k = (4 * (Math.SQRT2 - 1)) / 3;
    const segs = [];
    for (let i = 0; i < 4; i++) {
      const a0 = phase + (i * Math.PI) / 2, a1 = phase + ((i + 1) * Math.PI) / 2;
      const p0 = [rad * Math.cos(a0), rad * Math.sin(a0)];
      const p3 = [rad * Math.cos(a1), rad * Math.sin(a1)];
      const p1 = [p0[0] - k * rad * Math.sin(a0), p0[1] + k * rad * Math.cos(a0)];
      const p2 = [p3[0] + k * rad * Math.sin(a1), p3[1] - k * rad * Math.cos(a1)];
      segs.push({ kind: 'nurbs', start: p0, degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [p0, p1, p2, p3] });
    }
    return segs;
  };
  for (const [rOut, rIn, okR, expLim] of [[40, 38, 0.95, 0.997813], [200, 198, 0.8, 0.988305]]) {
    const cOut = evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [
        { id: 'cs1', kind: 'sketch', plane: xyPlane, profile: 'loop', segments: cubicCircleSegs(rOut, 0) },
        { id: 'ce1', kind: 'extrude', sketch: 'cs1', height: 20 },
      ],
    }).outputs[0].brep;
    const cIn = evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [
        { id: 'cs2', kind: 'sketch', plane: { ...xyPlane, origin: [0, 0, -2] }, profile: 'loop', segments: cubicCircleSegs(rIn, Math.PI / 32) },
        { id: 'ce2', kind: 'extrude', sketch: 'cs2', height: 24 },
      ],
    }).outputs[0].brep;
    const cTube = booleanAnalytic(cOut, cIn, 'difference');
    const outerTop = cTube.edges.filter(e => e.name?.includes('ce1.side') && e.name?.includes('ce1.top')).map(e => e.name);
    const innerTop = cTube.edges.filter(e => e.name?.includes('ce2.side') && e.name?.includes('ce1.top')).map(e => e.name);
    const lims = [];
    for (const ordered of [[...outerTop, ...innerTop], [...innerTop, ...outerTop]]) {
      const okOut = finishBrepEdges(cTube, ordered, okR, 'fillet', `ring_${rOut}_ok`);
      assert.equal(checkBrep(okOut, { strict: true }).valid, true);
      if (okR < 0.95) {
        // r=0.95 must also NOT be falsely refused by validateCompetingCurvedPlanarFillets on R=200/198 in either order
        const out95 = finishBrepEdges(cTube, ordered, 0.95, 'fillet', `ring_${rOut}_95`);
        assert.equal(out95.shells.length, 1);
        assert.equal(out95.shells[0].closed, true);
      }
      let seenLimit = NaN;
      assert.throws(
        () => finishBrepEdges(cTube, ordered, 1.02, 'fillet', `ring_${rOut}_over`),
        err => {
          const diag = kernelDiagnosticOf(err);
          assert.equal(diag?.diagnosticCode, 'RADIUS_EXCEEDS_FACE');
          seenLimit = diag.limit;
          return true;
        },
      );
      assert.ok(Math.abs(seenLimit - expLim) < 1e-4, `R=${rOut}/${rIn} expected limit≈${expLim}, got ${seenLimit}`);
      lims.push(seenLimit);
    }
    assert.equal(lims[0], lims[1], `R=${rOut}/${rIn} outerFirst vs innerFirst limits must match exactly`);
  }
});

test('#6146: composite bezier+line extruded planar-cap loops fillet cleanly across subtle convex G0 seams, G1 open-chain seams, and both caps', () => {
  const mkB = (p0, p1, p2, p3) => ({
    kind: 'nurbs',
    start: p0,
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [p0, p1, p2, p3],
  });
  const xzPlane = { origin: [0, -7, 0], xAxis: [1, 0, 0], yAxis: [0, 0, 1], normal: [0, -1, 0] };

  // 1. C-handle with 7.6 deg convex G0 bezier->line junction at (78,48) & 6.3 deg reflex G0 at (76,62), both caps r=4.6 mm
  const hndSegs = [
    { kind: 'line', start: [55, 168] },
    mkB([78, 168], [108, 168], [118, 145], [118, 112]),
    mkB([118, 112], [118, 78], [108, 52], [78, 48]),
    { kind: 'line', start: [78, 48] },
    { kind: 'line', start: [55, 48] },
    { kind: 'line', start: [55, 62] },
    mkB([76, 62], [94, 64], [102, 82], [102, 112]),
    mkB([102, 112], [102, 140], [94, 154], [76, 154]),
    { kind: 'line', start: [76, 154] },
    { kind: 'line', start: [55, 154] },
  ];
  const hndBase = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane: xzPlane, profile: 'loop', segments: hndSegs },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 14 },
    ],
  }).outputs[0].brep;
  const baseVol = brepMassProperties(hndBase, 1).volume;
  const topEdges = hndBase.edges.filter(e => e.name?.includes('ex.top')).map(e => e.name);
  const botEdges = hndBase.edges.filter(e => e.name?.includes('ex.bottom')).map(e => e.name);
  assert.equal(topEdges.length, 10);
  assert.equal(botEdges.length, 10);

  const afterBot = finishBrepEdges(hndBase, botEdges, 4.6, 'fillet', 'f_left');
  assert.equal(checkBrep(afterBot, { strict: true }).valid, true);
  const volAfterBot = brepMassProperties(afterBot, 1).volume;
  assert.ok(volAfterBot < baseVol && volAfterBot > baseVol * 0.85, `volAfterBot=${volAfterBot} baseVol=${baseVol}`);

  const remTop = afterBot.edges.filter(e => e.name?.includes('ex.top')).map(e => e.name);
  assert.equal(remTop.length, 10);
  const afterBoth = finishBrepEdges(afterBot, remTop, 4.6, 'fillet', 'f_right');
  assert.equal(checkBrep(afterBoth, { strict: true }).valid, true);
  const volAfterBoth = brepMassProperties(afterBoth, 1).volume;
  assert.ok(volAfterBoth < volAfterBot && volAfterBoth > baseVol * 0.75, `volAfterBoth=${volAfterBoth} volAfterBot=${volAfterBot}`);
  // Symmetric left+right r=4.6 fillets remove equal material on both caps
  const dv1 = baseVol - volAfterBot;
  const dv2 = volAfterBot - volAfterBoth;
  assert.ok(Math.abs(dv1 - dv2) / dv1 < 1e-4, `expected symmetric cap fillet removals: dv1=${dv1}, dv2=${dv2}`);
  // STEP round-trip fidelity
  const rtVol = brepMassProperties(importStep(exportStep(afterBoth)), 1).volume;
  assert.ok(Math.abs(rtVol - volAfterBoth) / volAfterBoth < 1e-5, `STEP RT vol drift: ${rtVol} vs ${volAfterBoth}`);

  // 2. Open-chain G1 bezier-bezier seam regression (rolling-ball-ring faceSeam bisection at r=1, 2, 4.6)
  const hnd2Segs = [
    mkB([55, 168], [98, 172], [122, 148], [122, 110]),
    mkB([122, 110], [122, 72], [98, 48], [55, 52]),
    { kind: 'line', start: [55, 52] },
    mkB([55, 66], [88, 63], [106, 82], [106, 110]),
    mkB([106, 110], [106, 138], [88, 157], [55, 154]),
    { kind: 'line', start: [55, 154] },
  ];
  const hnd2 = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk2', kind: 'sketch', plane: xzPlane, profile: 'loop', segments: hnd2Segs },
      { id: 'ex2', kind: 'extrude', sketch: 'sk2', height: 14 },
    ],
  }).outputs[0].brep;
  for (const r of [1.0, 2.0, 4.6]) {
    const f = finishBrepEdges(hnd2, ['ex2.side3|ex2.top', 'ex2.side4|ex2.top'], r, 'fillet', `h2_${Math.round(r * 10)}`);
    assert.equal(checkBrep(f, { strict: true }).valid, true, `open-chain G1 bezier-bezier seam failed at r=${r}`);
  }

  // 3. Convex G0 bezier->line corners across shallow (5 deg), borderline (12 deg), and sharp (25 deg) regimes on a tilted off-origin plane
  const xyPlane = { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] };
  const tiltedPlane = { origin: [12, -18, 7], xAxis: [0.6, 0, 0.8], yAxis: [0, 1, 0], normal: [-0.8, 0, 0.6] };
  for (const deg of [5, 12, 25]) {
    const rad = (deg * Math.PI) / 180;
    const p2 = [10 + 15 * Math.cos(rad), 30 - 15 * Math.sin(rad)];
    const segs = [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [40, 0] },
      mkB([40, 30], [32, 30], p2, [10, 30]),
      { kind: 'line', start: [10, 30] },
      { kind: 'line', start: [0, 30] },
    ];
    const part = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'skt', kind: 'sketch', plane: deg === 5 ? tiltedPlane : xyPlane, profile: 'loop', segments: segs },
        { id: 'ext', kind: 'extrude', sketch: 'skt', height: 14 },
      ],
    }).outputs[0].brep;
    const capEdges = part.edges.filter(e => e.name?.includes('ext.top')).map(e => e.name);
    const filleted = finishBrepEdges(part, capEdges, 4.6, 'fillet', `ang_${deg}`);
    assert.equal(checkBrep(filleted, { strict: true }).valid, true, `convex ${deg}deg bezier+line failed`);
    assert.ok(brepMassProperties(filleted, 1).volume < brepMassProperties(part, 1).volume);
  }
});
