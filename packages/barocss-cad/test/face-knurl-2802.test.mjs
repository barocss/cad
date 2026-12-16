import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  buildKnurlSleeveBrep,
  checkBrep,
  evaluateCadPart,
} from '../dist/index.js';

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
