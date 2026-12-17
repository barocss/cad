import assert from 'node:assert/strict';
import test from 'node:test';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
  transformBrep,
} from '../dist/index.js';

function getFeatureBrep(res, id) {
  const f = res.features instanceof Map ? res.features.get(id) : res.features[id];
  return f?.brep ?? res.outputs.at(-1)?.brep;
}

function rotX(deg) {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}

function makeSphereAndTorusBase() {
  const base = emptyCadPart();
  const sphereRes = evaluateCadPart({
    ...base,
    features: [
      {
        id: 's1',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'arc', start: [0, -10], end: [0, 10], center: [0, 0], direction: 'ccw' },
          { kind: 'line', start: [0, 10], end: [0, -10] },
        ],
      },
      { id: 'rev1', kind: 'revolve', sketch: 's1', angle: 360, axis: { origin: [0, 0], direction: 'y' } },
    ],
  });
  const torusRes = evaluateCadPart({
    ...base,
    features: [
      { id: 's1', kind: 'sketch', profile: 'circle', center: [20, 0], radius: 5 },
      { id: 'rev1', kind: 'revolve', sketch: 's1', angle: 360, axis: { origin: [0, 0], direction: 'y' } },
    ],
  });
  return {
    sphere: getFeatureBrep(sphereRes, 'rev1'),
    torusBase: getFeatureBrep(torusRes, 'rev1'),
  };
}

test('near-tangent sphere x torus union succeeds cleanly across eps = 1e-5..0.05 mm (#4615)', () => {
  const { sphere, torusBase } = makeSphereAndTorusBase();
  for (const eps of [1e-5, 1e-4, 1e-3, 1e-2, 0.05]) {
    const torus = transformBrep(torusBase, {
      matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      offset: [35 - eps, 0, 0],
    });
    const union = booleanAnalytic(sphere, torus, 'union');
    const report = checkBrep(union, { strict: true });
    assert.equal(report.valid, true, `eps=${eps}: expected valid union B-rep, got ${report.issues.join('; ')}`);
    assert.equal(union.faces.length, 6, `eps=${eps}: expected 6 merged faces`);
  }
});

test('near-tangent sphere x orthogonal torus (rotX 90) union and difference stay continuous across eps = 1e-5..0.1 mm (#4615)', () => {
  const { sphere, torusBase } = makeSphereAndTorusBase();
  const torusRot = transformBrep(torusBase, { matrix: rotX(90), offset: [0, 0, 0] });
  for (const eps of [1e-5, 1e-4, 1e-3, 1e-2, 0.1]) {
    const torus = transformBrep(torusRot, {
      matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      offset: [35 - eps, 0, 0],
    });
    const union = booleanAnalytic(sphere, torus, 'union');
    const uReport = checkBrep(union, { strict: true });
    assert.equal(uReport.valid, true, `rotX(90) eps=${eps} union: ${uReport.issues.join('; ')}`);
    const vol = brepMassProperties(union, 1, { segmentsPerQuarter: 32 }).volume;
    assert.ok(Math.abs(vol - 14058.3) < 0.5, `rotX(90) eps=${eps} union volume ${vol} out of expected range`);

    const diff = booleanAnalytic(sphere, torus, 'difference');
    const dReport = checkBrep(diff, { strict: true });
    assert.equal(dReport.valid, true, `rotX(90) eps=${eps} difference: ${dReport.issues.join('; ')}`);
  }
});

test('near-tangent sphere x torus difference and intersection succeed for eps = 1e-4..0.01 mm (#4615)', () => {
  const { sphere, torusBase } = makeSphereAndTorusBase();
  for (const eps of [1e-4, 1e-3, 1e-2]) {
    const torus = transformBrep(torusBase, {
      matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      offset: [35 - eps, 0, 0],
    });
    for (const op of ['difference', 'intersection']) {
      const result = booleanAnalytic(sphere, torus, op);
      const report = checkBrep(result, { strict: true });
      assert.equal(report.valid, true, `eps=${eps} ${op}: expected valid B-rep, got ${report.issues.join('; ')}`);
      assert.equal(result.faces.length, 6, `eps=${eps} ${op}: expected 6 faces`);
    }
  }
});
