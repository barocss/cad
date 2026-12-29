import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  buildKnurlSleeveBrep,
  checkBrep,
  evaluateCadPart,
  exportStep,
  importStep,
} from '../dist/index.js';
import { makeNonFiniteValues } from './helpers/adversarial-fixtures.mjs';

test('buildKnurlSleeveBrep produces strict watertight B-reps for all 4 DIN 82 patterns (#2802)', () => {
  for (const pattern of ['diamond', 'straight', 'diagonal-right', 'diagonal-left']) {
    const brep = buildKnurlSleeveBrep({
      id: `k_${pattern}`,
      valleyRadius: 10,
      innerRadius: 9.2,
      depth: 0.6,
      z0: 2,
      z1: 14,
      count: 20,
      pattern,
      helixAngleDeg: 30,
    });
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `${pattern} sleeve strict check failed: ${chk.issues.join('; ')}`);
    const mass = brepMassProperties(brep, 7.85e-3);
    assert.ok(mass.volume > 0, `${pattern} sleeve must have positive closed volume`);
  }
});

test('face-knurl integrates raised diamond & cut straight knurling onto solid & hollow cylinders (#2802)', () => {
  // 1. Raised diamond knurl on a solid rotary knob cylinder (D=24, H=16)
  const raised = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
      { id: 'knob', kind: 'extrude', sketch: 'sk', height: 16 },
      {
        id: 'kn1',
        kind: 'face-knurl',
        target: 'knob',
        face: 'knob.side0',
        pattern: 'diamond',
        mode: 'raised',
        count: 20,
        depth: 0.7,
        helixAngle: 30,
        startOffset: 1.5,
        length: 13,
      },
    ],
  });
  const out1 = raised.outputs.find(o => o.id === 'kn1');
  assert.ok(out1, 'expected kn1 output');
  assert.equal(checkBrep(out1.brep, { strict: true }).valid, true);
  assert.ok(out1.knurl && out1.knurl.pattern === 'diamond' && out1.knurl.mode === 'raised');
  const maxR1 = Math.max(...out1.brep.vertices.map(v => Math.hypot(v.point[0], v.point[1])));
  assert.ok(Math.abs(maxR1 - 12.7) < 0.05, `expected raised knurl crest R=12.7, got ${maxR1}`);

  // 2. Cut straight knurl on a hollow ring knob (OD=24, ID=10, H=14) preserving central bore!
  const cutHollow = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'skRing',
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: 12,
        holes: [[{ kind: 'arc', start: [5, 0], center: [0, 0], direction: 'ccw' }]],
      },
      { id: 'ring', kind: 'extrude', sketch: 'skRing', height: 14 },
      {
        id: 'kn2',
        kind: 'face-knurl',
        target: 'ring',
        face: 'ring.side0',
        pattern: 'straight',
        mode: 'cut',
        count: 24,
        depth: 0.6,
        startOffset: 1.0,
        length: 12,
      },
    ],
  });
  const out2 = cutHollow.outputs.find(o => o.id === 'kn2');
  assert.ok(out2, 'expected kn2 output');
  assert.equal(checkBrep(out2.brep, { strict: true }).valid, true);
  assert.ok(out2.knurl && out2.knurl.mode === 'cut');
  const maxR2 = Math.max(...out2.brep.vertices.map(v => Math.hypot(v.point[0], v.point[1])));
  assert.ok(Math.abs(maxR2 - 12.0) < 0.05, `expected cut knurl crest flush at R=12.0, got ${maxR2}`);
  // Volume must be strictly smaller than unknurled hollow ring because material was cut!
  const ringVol = Math.PI * (12 * 12 - 5 * 5) * 14;
  const kn2Vol = brepMassProperties(out2.brep, 1).volume;
  assert.ok(kn2Vol < ringVol && kn2Vol > ringVol * 0.85, `expected cut hollow volume < ${ringVol.toFixed(1)}, got ${kn2Vol.toFixed(1)}`);
});

test('face-knurl diamond 24T avoids chord-cylinder slivers and completes well within 2500ms (studio#582)', () => {
  const t0 = performance.now();
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
      { id: 'cyl', kind: 'extrude', sketch: 'sk', height: 24 },
      {
        id: 'kn',
        kind: 'face-knurl',
        target: 'cyl',
        face: 'cyl.side0',
        pattern: 'diamond',
        mode: 'raised',
        count: 24,
        depth: 0.4,
        helixAngle: 30,
      },
    ],
  });
  const elapsedMs = performance.now() - t0;
  const out = res.outputs.find(o => o.id === 'kn');
  assert.ok(out, 'expected kn output');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  const maxR = Math.max(...out.brep.vertices.map(v => Math.hypot(v.point[0], v.point[1])));
  assert.ok(Math.abs(maxR - 8.4) < 0.05, `expected crest R=8.4, got ${maxR}`);
  assert.ok(elapsedMs < 2500, `expected diamond 24T knurl < 2500ms, took ${elapsedMs.toFixed(0)}ms`);
});

test('#6091: thin watch-crown cylinders (1.2 < h <= 2.5 mm) auto-scale symmetric startOffset cleanly across patterns, ends, hollow ring, SE(3), and refusals', () => {
  const xPlane = { origin: [19.5, 0, 6.2], normal: [1, 0, 0], xAxis: [0, 1, 0] };

  // 1. Exact #6091 thin crown sweep: h = 1.21, 1.3, 1.5, 1.8, 2.0, 2.5 mm with r=3.35, count=24, depth=0.16
  for (const h of [1.21, 1.3, 1.5, 1.8, 2.0, 2.5]) {
    for (const pattern of ['straight', 'diamond']) {
      const res = evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [
          { id: 'sk', kind: 'sketch', profile: 'circle', plane: xPlane, center: [0, 0], radius: 3.35 },
          { id: 'c', kind: 'extrude', sketch: 'sk', height: h },
          { id: 'kn', kind: 'face-knurl', target: 'c', face: 'c.side0', pattern, mode: 'raised', count: 24, depth: 0.16 },
        ],
      });
      const out = res.outputs.find(o => o.id === 'kn');
      assert.ok(out, `h=${h} ${pattern}: missing kn output`);
      const chk = checkBrep(out.brep, { strict: true });
      assert.equal(chk.valid, true, `h=${h} ${pattern}: strict failed: ${chk.issues.join('; ')}`);
      assert.equal(out.brep.shells.length, 1);
      assert.equal(out.brep.shells[0].closed, true);

      const expectedOffset = Math.min(1.0, Math.max(0.08, (h - 1.05) * 0.5));
      const expectedLen = Math.max(1.0, h - 2 * expectedOffset);
      assert.ok(Math.abs(out.knurl.startOffset - expectedOffset) < 1e-6, `h=${h} ${pattern}: startOffset=${out.knurl.startOffset} vs ${expectedOffset}`);
      assert.ok(Math.abs(out.knurl.length - expectedLen) < 1e-4, `h=${h} ${pattern}: length=${out.knurl.length} vs ${expectedLen}`);

      const baseVol = Math.PI * 3.35 * 3.35 * h;
      const vol = brepMassProperties(out.brep, 1).volume;
      assert.ok(vol > baseVol, `h=${h} ${pattern}: raised knurl vol ${vol} must exceed base cylinder ${baseVol}`);

      // STEP round-trip parity on key thin heights
      if (h === 1.3 || h === 2.0) {
        const rtVol = brepMassProperties(importStep(exportStep(out.brep)), 1).volume;
        assert.ok(Math.abs(rtVol - vol) / vol < 1e-6, `h=${h} ${pattern}: STEP RT relErr=${Math.abs(rtVol - vol) / vol}`);
      }
    }
  }

  // 2. end='+' vs end='-' symmetry & SE(3) tilted off-origin frame invariance at h=2.0
  const runAt = (plane, end) => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', plane, center: [0, 0], radius: 3.35 },
      { id: 'c', kind: 'extrude', sketch: 'sk', height: 2.0 },
      { id: 'kn', kind: 'face-knurl', target: 'c', face: 'c.side0', pattern: 'straight', mode: 'raised', count: 24, depth: 0.16, end },
    ],
  }).outputs.find(o => o.id === 'kn');
  const outPlus = runAt(xPlane, '+');
  const outMinus = runAt(xPlane, '-');
  const tiltedPlane = { origin: [-14.2, 27.8, -9.5], normal: [0.6, -0.48, 0.64], xAxis: [0.8, 0.36, -0.48] };
  const outTilted = runAt(tiltedPlane, '+');
  const volPlus = brepMassProperties(outPlus.brep, 1).volume;
  const volMinus = brepMassProperties(outMinus.brep, 1).volume;
  const volTilted = brepMassProperties(outTilted.brep, 1).volume;
  assert.equal(checkBrep(outMinus.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(outTilted.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(volPlus - volMinus) / volPlus < 1e-6, `end='+' vs '-' asymmetry: ${volPlus} vs ${volMinus}`);
  assert.ok(Math.abs(volTilted - volPlus) / volPlus < 1e-6, `SE(3) tilted mismatch: ${volTilted} vs ${volPlus}`);

  // 3. Pillar 1: hollow thin ring crown (OD=6.7, ID=3.0, h=1.8) + explicit startOffset=0 on h=1.25 + explicit length=1.6 on h=2.0
  const hollowOut = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3.35,
        holes: [[{ kind: 'arc', start: [1.5, 0], center: [0, 0], direction: 'ccw' }]],
      },
      { id: 'c', kind: 'extrude', sketch: 'sk', height: 1.8 },
      { id: 'kn', kind: 'face-knurl', target: 'c', face: 'c.side0', pattern: 'straight', mode: 'cut', count: 24, depth: 0.16 },
    ],
  }).outputs.find(o => o.id === 'kn');
  assert.equal(checkBrep(hollowOut.brep, { strict: true }).valid, true);
  const hollowBaseVol = Math.PI * (3.35 * 3.35 - 1.5 * 1.5) * 1.8;
  assert.ok(brepMassProperties(hollowOut.brep, 1).volume < hollowBaseVol, 'cut knurl must remove material on thin hollow ring');

  const zeroOffOut = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3.35 },
      { id: 'c', kind: 'extrude', sketch: 'sk', height: 1.25 },
      { id: 'kn', kind: 'face-knurl', target: 'c', face: 'c.side0', pattern: 'straight', count: 24, depth: 0.16, startOffset: 0 },
    ],
  }).outputs.find(o => o.id === 'kn');
  assert.equal(checkBrep(zeroOffOut.brep, { strict: true }).valid, true);
  assert.ok(zeroOffOut.knurl.length >= 1.0);

  const customLenOut = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3.35 },
      { id: 'c', kind: 'extrude', sketch: 'sk', height: 2.0 },
      { id: 'kn', kind: 'face-knurl', target: 'c', face: 'c.side0', pattern: 'straight', count: 24, depth: 0.16, length: 1.6 },
    ],
  }).outputs.find(o => o.id === 'kn');
  assert.equal(checkBrep(customLenOut.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(customLenOut.knurl.startOffset - 0.2) < 1e-6);
  assert.ok(Math.abs(customLenOut.knurl.length - 1.6) < 1e-4);

  // 4. Pillar 3: h <= 1.2 mm (both origin and off-origin translated frame) and invalid/non-finite startOffset refuse cleanly
  for (const [shortH, plane] of [[1.0, undefined], [1.2, undefined], [1.2, xPlane]]) {
    assert.throws(() => evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'circle', ...(plane ? { plane } : {}), center: [0, 0], radius: 3.35 },
        { id: 'c', kind: 'extrude', sketch: 'sk', height: shortH },
        { id: 'kn', kind: 'face-knurl', target: 'c', face: 'c.side0', pattern: 'straight', count: 24, depth: 0.16 },
      ],
    }), /minimum 1\.2 mm/);
  }
  for (const badOff of [...makeNonFiniteValues().filter(v => v !== 0), -0.5]) {
    assert.throws(() => evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3.35 },
        { id: 'c', kind: 'extrude', sketch: 'sk', height: 2.0 },
        { id: 'kn', kind: 'face-knurl', target: 'c', face: 'c.side0', pattern: 'straight', count: 24, depth: 0.16, startOffset: badOff },
      ],
    }));
  }
});

test('#5997: high-tooth-count optical knurling (count=120 & 180, straight & diamond, raised & cut) on Ø92 mm hollow chamfered ring stays strictly manifold and rejects count=7 / 181', () => {
  // 1. Direct sleeve checks at count=120 and count=180 across straight & diamond
  for (const [pattern, count] of [['straight', 120], ['diamond', 120], ['straight', 180], ['diamond', 180]]) {
    const brep = buildKnurlSleeveBrep({
      id: `opt_${pattern}_${count}`,
      valleyRadius: 46.2,
      innerRadius: 45.6,
      depth: 0.45,
      z0: 1.0,
      z1: 9.2,
      count,
      pattern,
      helixAngleDeg: 30,
    });
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `${pattern} ${count}T strict failed: ${chk.issues.join('; ')}`);
    const vol = brepMassProperties(brep, 1).volume;
    const baseAnn = Math.PI * (46.2 * 46.2 - 45.6 * 45.6) * 8.2;
    const fullCrest = Math.PI * (46.65 * 46.65 - 45.6 * 45.6) * 8.2;
    assert.ok(vol > baseAnn && vol < fullCrest, `${pattern} ${count}T vol=${vol} outside (${baseAnn}, ${fullCrest})`);
  }

  // 2. Full part integration: hollow ring (OD=92.4, ID=83.2, h=10.2) + straight/diamond raised/cut at count=80..180
  const baseRingFeatures = [
    {
      id: 'skRing',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 46.2,
      holes: [[{ kind: 'arc', start: [41.6, 0], center: [0, 0], direction: 'ccw' }]],
    },
    { id: 'ring', kind: 'extrude', sketch: 'skRing', height: 10.2 },
  ];
  const baseVol = Math.PI * (46.2 * 46.2 - 41.6 * 41.6) * 10.2;
  for (const [pattern, mode, count] of [
    ['straight', 'raised', 80],
    ['straight', 'raised', 96],
    ['straight', 'raised', 120],
    ['straight', 'cut', 120],
    ['diamond', 'raised', 120],
    ['straight', 'raised', 160],
    ['straight', 'raised', 180],
    ['diamond', 'cut', 180],
  ]) {
    const res = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        ...baseRingFeatures,
        { id: 'kn', kind: 'face-knurl', target: 'ring', face: 'ring.side0', pattern, mode, count, depth: 0.45 },
      ],
    });
    const out = res.outputs.find(o => o.id === 'kn');
    assert.ok(out, `${pattern}/${mode}/${count}T missing output`);
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `${pattern}/${mode}/${count}T strict failed: ${chk.issues.join('; ')}`);
    const maxR = Math.max(...out.brep.vertices.map(v => Math.hypot(v.point[0], v.point[1])));
    const expectedR = mode === 'raised' ? 46.65 : 46.2;
    assert.ok(Math.abs(maxR - expectedR) < 0.02, `${pattern}/${mode}/${count}T expected maxR~${expectedR}, got ${maxR}`);
    const vol = brepMassProperties(out.brep, 1).volume;
    if (mode === 'raised') assert.ok(vol > baseVol, `${pattern}/${mode}/${count}T vol ${vol} <= ${baseVol}`);
    else assert.ok(vol < baseVol, `${pattern}/${mode}/${count}T vol ${vol} >= ${baseVol}`);
  }

  // 2b. Chamfered vertical axis=z Ø92.4 mm hollow ring across seam/ray-sensitive counts (80, 88, 92, 96, 120, 160)
  const chamferedRingFeatures = [
    ...baseRingFeatures,
    {
      id: 'ch',
      kind: 'chamfer',
      target: 'ring',
      distance: 1.0,
      edges: [
        'ring.bottom|ring.side0#1',
        'ring.bottom|ring.side0#2',
        'ring.side0#1|ring.top',
        'ring.side0#2|ring.top',
        'ring.bottom|ring.hole0.side0#1',
        'ring.bottom|ring.hole0.side0#2',
        'ring.hole0.side0#1|ring.top',
        'ring.hole0.side0#2|ring.top',
      ],
    },
  ];
  for (const count of [80, 88, 92, 96, 120, 160]) {
    const res = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        ...chamferedRingFeatures,
        { id: 'kn', kind: 'face-knurl', target: 'ch', face: 'ring.side0', pattern: 'straight', mode: 'raised', count, depth: 0.45 },
      ],
    });
    const out = res.outputs.find(o => o.id === 'kn');
    assert.ok(out, `chamfered axis=z straight/raised/${count}T missing output`);
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `chamfered axis=z straight/raised/${count}T strict failed: ${chk.issues.join('; ')}`);
    const maxR = Math.max(...out.brep.vertices.map(v => Math.hypot(v.point[0], v.point[1])));
    assert.ok(Math.abs(maxR - 46.65) < 0.02, `chamfered axis=z ${count}T expected maxR~46.65, got ${maxR}`);
  }

  // 3. Bounds & non-finite refusal: count=7, count=181, non-integer, NaN, Infinity
  for (const badCount of [7, 181, 256, 24.5, ...makeNonFiniteValues()]) {
    assert.throws(() => buildKnurlSleeveBrep({
      id: 'bad_cnt',
      valleyRadius: 46.2,
      innerRadius: 45.6,
      depth: 0.45,
      z0: 1.0,
      z1: 9.2,
      count: badCount,
      pattern: 'straight',
    }), /between 8 and 180/);
    assert.throws(() => evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        ...baseRingFeatures,
        { id: 'kn', kind: 'face-knurl', target: 'ring', face: 'ring.side0', pattern: 'straight', count: badCount, depth: 0.45 },
      ],
    }), /between 8 and 180/);
  }
});
