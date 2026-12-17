import test from 'node:test';
import assert from 'node:assert/strict';

import {
  booleanAnalytic,
  buildTwistLawSweepSolid,
  buildVariableHelixCurves,
  checkBrep,
  transformBrep,
} from '../dist/index.js';
import { createCylinderBrep } from '../dist/api/index.js';

function subtractHelixGroove({ turns, stationCount, profileRadius, shaftAngleDeg = 0 }) {
  const rad = (shaftAngleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const shaft = transformBrep(createCylinderBrep(10, 20), {
    matrix: [c, -s, 0, s, c, 0, 0, 0, 1],
    offset: [0, 0, -4],
  });
  const helix = buildVariableHelixCurves({
    id: 'hx1',
    turns,
    radiusLaw: { kind: 'constant', radiusMM: 10 },
    pitchLaw: { kind: 'constant', pitchMM: 8 },
  });
  const groove = buildTwistLawSweepSolid({
    id: 'sw1',
    spineCurve: helix.starts[0].curve,
    profile: { kind: 'circle', radiusMM: profileRadius },
    twistLaw: { kind: 'constant', angleDeg: 0 },
    stationCount,
    capped: true,
  });
  const result = booleanAnalytic(shaft, groove.brep, 'difference', { id: 'sub1' });
  const report = checkBrep(result, { strict: true });
  return { result, report };
}

test('#4348: subtracting a helical oil groove from a cylinder produces a strict manifold solid across seam alignments', () => {
  const cases = [
    { turns: 0.25, stationCount: 8, profileRadius: 1.5, shaftAngleDeg: 0 },
    { turns: 0.25, stationCount: 8, profileRadius: 1.0, shaftAngleDeg: 0 },
    { turns: 0.25, stationCount: 8, profileRadius: 1.5, shaftAngleDeg: 17 },
  ];

  for (const cfg of cases) {
    const { result, report } = subtractHelixGroove(cfg);
    assert.equal(
      report.valid,
      true,
      `Expected valid strict B-Rep for ${JSON.stringify(cfg)}: ${JSON.stringify(report.issues ?? report)}`
    );
    assert.ok(result.faces.length > 20, `Expected groove faces for ${JSON.stringify(cfg)}`);
  }
});

test('#4348: full 1.5-turn helical oil groove difference (stationCount=40, r=1.5) stays strict manifold', () => {
  const { result, report } = subtractHelixGroove({
    turns: 1.5,
    stationCount: 40,
    profileRadius: 1.5,
    shaftAngleDeg: 0,
  });
  assert.equal(
    report.valid,
    true,
    `Expected valid strict B-Rep for full 1.5-turn groove: ${JSON.stringify(report.issues ?? report)}`
  );
  assert.ok(result.faces.length > 200);
});
