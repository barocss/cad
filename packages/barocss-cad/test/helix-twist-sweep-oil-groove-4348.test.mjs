import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  booleanTolerant,
  brepMassProperties,
  buildTwistLawSweepSolid,
  buildVariableHelixCurves,
  checkBrep,
  diagnoseMesh,
  evaluateCadPart,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

function buildShaftAndHelicalOilGroove() {
  const hx = buildVariableHelixCurves({
    id: 'hx1',
    turns: 1.5,
    radiusLaw: { kind: 'constant', radiusMM: 10 },
    pitchLaw: { kind: 'constant', pitchMM: 8 },
  });
  const sw = buildTwistLawSweepSolid({
    id: 'sw1',
    spineCurve: hx.starts[0].curve,
    profile: { kind: 'circle', radiusMM: 1.5 },
    twistLaw: { kind: 'constant', angleDeg: 0 },
    stationCount: 40,
    capped: true,
  });
  const shaft = transformBrep(
    evaluateCadPart(part('sh').cylinder({ r: 10, h: 20 }).doc).outputs[0].brep,
    { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, -4] },
  );
  return { shaft, groove: sw.brep };
}

test('#4348: 3D helical twist-law sweep circular oil groove subtracted from coaxial cylinder passes booleanAnalytic & booleanTolerant strictly', () => {
  const { shaft, groove } = buildShaftAndHelicalOilGroove();
  assert.equal(checkBrep(shaft, { strict: true }).valid, true);
  assert.equal(checkBrep(groove, { strict: true }).valid, true);

  const shaftVol = brepMassProperties(shaft, 1).volume; // pi * 10^2 * 20 ≈ 6283.185

  for (const [label, fn] of [
    ['booleanAnalytic', (a, b) => booleanAnalytic(a, b, 'difference')],
    ['booleanTolerant', (a, b) => booleanTolerant(a, b, 'difference').brep],
  ]) {
    const res = fn(shaft, groove);
    const chk = checkBrep(res, { strict: true });
    assert.equal(chk.valid, true, `${label} strict check failed: ${chk.issues.join('; ')}`);
    assert.equal(res.bodies.length, 1, `${label} must produce 1 solid body`);

    const vol = brepMassProperties(res, 1).volume;
    assert.ok(vol > 5800 && vol < shaftVol - 250, `${label} unexpected grooved shaft volume: ${vol}`);

    const mesh = tessellateBrep(res, { segmentsPerQuarter: 8 });
    const diag = diagnoseMesh(mesh.positions, mesh.indices);
    assert.equal(diag.closed, true, `${label} mesh must be closed`);
    assert.equal(diag.nonManifoldEdges, 0, `${label} mesh must have 0 non-manifold edges`);
  }
});
