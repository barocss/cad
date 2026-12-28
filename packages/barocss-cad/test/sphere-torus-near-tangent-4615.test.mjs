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

test('Phase 3-A (#4942): sphere grazing torus crown across eps = 1e-4..0.01 mm and SE(3) frame preserves strict manifold and volume identity', () => {
  const evalSingle = (rawFeatures) => {
    const features = [];
    for (const f of rawFeatures) {
      if (f.sketch && typeof f.sketch === 'object') {
        const skId = `${f.id}_sk`;
        features.push({ id: skId, kind: 'sketch', ...f.sketch });
        features.push({ ...f, sketch: skId });
      } else features.push(f);
    }
    const r = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
    return Object.values(r.outputs)[0].brep;
  };
  const makeTorus = () => evalSingle([{
    id: 't', kind: 'revolve', axis: { origin: [0, 0], direction: 'y' }, angle: 360,
    sketch: { profile: 'circle', center: [20, 0], radius: 6, plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] } },
  }]);
  const makeSphereAt = (z) => evalSingle([{
    id: 's', kind: 'revolve', axis: { origin: [0, 0], direction: 'y' }, angle: 360,
    sketch: {
      profile: 'loop',
      segments: [
        { kind: 'arc', start: [0, -6], center: [0, 0], direction: 'ccw' },
        { kind: 'line', start: [0, 6] },
      ],
      plane: { origin: [20, 0, z], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
  }]);

  const torus = makeTorus();
  const vT = 2 * Math.PI * Math.PI * 20 * 36;
  const vS = (4 / 3) * Math.PI * 6 ** 3;
  for (const eps of [0.0001, 0.0002, 0.0005, 0.0007, 0.001, 0.002, 0.005, 0.01]) {
    const sphere = makeSphereAt(12 - eps);
    const u = booleanAnalytic(torus, sphere, 'union');
    const d = booleanAnalytic(torus, sphere, 'difference');
    const n = booleanAnalytic(torus, sphere, 'intersection');
    for (const [op, brep] of [['union', u], ['difference', d], ['intersection', n]]) {
      const rep = checkBrep(brep, { strict: true });
      assert.equal(rep.valid, true, `crown eps=${eps} ${op}: ${rep.issues.join('; ')}`);
    }
    const vU = brepMassProperties(u, 1).volume;
    const vD = brepMassProperties(d, 1).volume;
    const vI = brepMassProperties(n, 1).volume;
    assert.ok(vI > 0 && vI < 0.01, `crown eps=${eps} int volume ${vI}`);
    assert.ok(Math.abs(vU + vI - vT - vS) < 1e-2, `crown eps=${eps} U+I=${vU + vI} vs ${vT + vS}`);
    assert.ok(Math.abs(vU - vI - 2 * vD - vS + vT) < 1e-2, `crown eps=${eps} U-I identity`);
  }

  // Off-origin + rotated SE(3) variant at eps = 0.0005
  const rx = (35 * Math.PI) / 180, ry = (-50 * Math.PI) / 180, rz = (72 * Math.PI) / 180;
  const [cx, sx] = [Math.cos(rx), Math.sin(rx)], [cy, sy] = [Math.cos(ry), Math.sin(ry)], [cz, sz] = [Math.cos(rz), Math.sin(rz)];
  const matrix = [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
  const offset = [1200, -800, 500];
  const tSE3 = transformBrep(torus, { matrix, offset });
  const sSE3 = transformBrep(makeSphereAt(12 - 0.0005), { matrix, offset });
  for (const op of ['difference', 'intersection']) {
    const res = booleanAnalytic(tSE3, sSE3, op);
    const rep = checkBrep(res, { strict: true });
    assert.equal(rep.valid, true, `crown SE3 eps=0.0005 ${op}: ${rep.issues.join('; ')}`);
    const v = brepMassProperties(res, 1).volume;
    assert.ok(op === 'difference' ? Math.abs(v - vT) < 1e-2 : v > 0 && v < 1e-3, `crown SE3 eps=0.0005 ${op} vol=${v}`);
  }
});
