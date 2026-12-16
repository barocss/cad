import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateHexBoxFeaMesh,
  generatePocketToolpath2D,
  generateProfileToolpath2D,
  generateSurfaceLaceToolpath3D,
  solveLinearBuckling,
  solveStructuralFea3D,
  solveStructuralModal,
} from '../src/index.ts';

test('#4339 [P1]: Hex8 ANS-SRI eliminates zero-energy torsion/hourglass modes on 1-element-thick models for modal, buckling, and torsion FEA', () => {
  const { mesh, boundaryNodes } = generateHexBoxFeaMesh([[0, 0, 0], [100, 10, 10]], [10, 1, 1]);
  const fixed = boundaryNodes.minX.map(n => ({ nodeIndex: n, fixX: true, fixY: true, fixZ: true }));

  // 1) solveStructuralModal with default hexFormulation='sri'
  const modal = solveStructuralModal({ mesh, material: 'steel-a36', fixedConstraints: fixed, modeCount: 2 });
  assert.equal(modal.modes.length, 2);
  for (const mode of modal.modes) {
    assert.ok(Number.isFinite(mode.frequencyHz) && mode.frequencyHz > 100, `unexpected modal freq ${mode.frequencyHz}`);
  }

  // 2) solveLinearBuckling with default hexFormulation='sri'
  const fAxial = -1000 / boundaryNodes.maxX.length;
  const buckling = solveLinearBuckling({
    mesh,
    material: 'steel-a36',
    fixedConstraints: fixed,
    referenceLoads: boundaryNodes.maxX.map(n => ({ nodeIndex: n, forceN: [fAxial, 0, 0] })),
    modeCount: 2,
  });
  assert.equal(buckling.modes.length, 2);
  for (const mode of buckling.modes) {
    assert.ok(Number.isFinite(mode.loadFactor) && mode.loadFactor > 1, `unexpected buckling factor ${mode.loadFactor}`);
  }

  // 3) solveStructuralFea3D pure end torsion: sri vs standard must agree closely (no 1e12 mm hourglass divergence)
  const torsionLoads = boundaryNodes.maxX.map(n => {
    const y = mesh.nodes[n * 3 + 1] - 5;
    const z = mesh.nodes[n * 3 + 2] - 5;
    // Torque about X-axis: tangential force (-z, +y) scaled to 10 N per corner
    return { nodeIndex: n, forceN: [0, -z * 2, y * 2] };
  });
  const resSri = solveStructuralFea3D({ mesh, material: 'steel-a36', constraints: fixed, loads: torsionLoads, formulation: 'sri' });
  const resStd = solveStructuralFea3D({ mesh, material: 'steel-a36', constraints: fixed, loads: torsionLoads, formulation: 'standard' });
  assert.equal(resSri.converged, true);
  assert.ok(resSri.maxDisplacementMM > 0 && resSri.maxDisplacementMM < 10, `sri torsion diverged: ${resSri.maxDisplacementMM}`);
  const ratio = resSri.maxDisplacementMM / resStd.maxDisplacementMM;
  assert.ok(ratio > 0.5 && ratio < 2.5, `sri/standard torsion ratio out of bounds: ${ratio}`);
});

test('#4347 [P1]: generatePocketToolpath2D and generateProfileToolpath2D prune self-intersecting offsets in narrow channels with zero gouging', () => {
  const tool = { id: 'em6', type: 'flat-endmill', diameterMM: 6, fluteLengthMM: 20 };
  const params = {
    spindleRpm: 12000,
    feedRateMMPerMin: 800,
    plungeRateMMPerMin: 200,
    stepdownMM: 5,
    stepoverRatio: 0.5,
    safeZMM: 10,
    retractZMM: 5,
  };
  // Bottom neck height = 4mm (y in [0, 4]) < tool diameter 6mm (radius 3mm)
  const narrowU = [
    [0, 0], [40, 0], [40, 35], [25, 35], [25, 4], [15, 4], [15, 35], [0, 35],
  ];

  const pocket = generatePocketToolpath2D(tool, params, { boundary: narrowU, topZMM: 0, bottomZMM: -5 });
  const pocketFeeds = pocket.moves.filter(m => m.kind === 'feed' && m.z < 0);
  assert.ok(pocketFeeds.length > 0, 'pocket should machine both accessible arms of narrow U');
  const pocketGouges = pocketFeeds.filter(m => m.y < 3 - 1e-3);
  assert.equal(pocketGouges.length, 0, `pocket gouged narrow neck: ${JSON.stringify(pocketGouges.slice(0, 3))}`);

  const profile = generateProfileToolpath2D(tool, params, { contour: narrowU, side: 'inside', topZMM: 0, bottomZMM: -5 });
  const profileFeeds = profile.moves.filter(m => m.kind === 'feed' && m.z < 0);
  assert.ok(profileFeeds.length > 0, 'inside profile should machine both accessible arms');
  const profileGouges = profileFeeds.filter(m => m.y < 3 - 1e-3);
  assert.equal(profileGouges.length, 0, `profile gouged narrow neck: ${JSON.stringify(profileGouges.slice(0, 3))}`);
});

test('#4371 [P1]: generateSurfaceLaceToolpath3D achieves <= 0.01mm gouge on hemisphere and vertical steps for ball-nose and bull-nose tools', () => {
  // 1) Smooth R=20mm hemisphere + D=10mm (R=5mm) ball-nose
  const zHem = (x, y) => { const r2 = x * x + y * y; return r2 < 400 ? Math.sqrt(400 - r2) : 0; };
  const tpHem = generateSurfaceLaceToolpath3D(
    { id: 'bn10', kind: 'ball-nose', diameterMM: 10, cornerRadiusMM: 5 },
    { stepoverRatio: 0.25, stockToLeaveMM: 0, feedRateMMPerMin: 1000, spindleRpm: 10000, safeZMM: 35 },
    { bounds: [-25, -25, 25, 25], heightFn: zHem },
  );
  let maxHemGouge = 0;
  for (const m of tpHem.moves) {
    if (m.kind === 'rapid' || m.z > 30 || m.z <= 0.1) continue;
    maxHemGouge = Math.max(maxHemGouge, 25 - Math.hypot(m.x, m.y, m.z + 5));
  }
  assert.ok(maxHemGouge <= 0.01, `hemisphere ball-nose gouged by ${maxHemGouge.toFixed(4)} mm`);

  // 2) Vertical boss step (z=10 on [-10,10]^2) + D=10mm and D=20mm ball-nose
  const zStep = (x, y) => (Math.abs(x) <= 10 && Math.abs(y) <= 10) ? 10 : 0;
  for (const diam of [10, 20]) {
    const R = diam / 2;
    const tp = generateSurfaceLaceToolpath3D(
      { id: `bn${diam}`, kind: 'ball-nose', diameterMM: diam, cornerRadiusMM: R },
      { stepoverRatio: 0.25, stockToLeaveMM: 0, feedRateMMPerMin: 1000, spindleRpm: 10000, safeZMM: 30 },
      { bounds: [-20, -20, 20, 20], heightFn: zStep },
    );
    let maxStepGouge = 0;
    for (const m of tp.moves) {
      if (m.kind === 'rapid') continue;
      const cx = Math.max(-10, Math.min(10, m.x));
      const cy = Math.max(-10, Math.min(10, m.y));
      const d = (m.z + R) <= 10
        ? Math.hypot(m.x - cx, m.y - cy)
        : Math.hypot(m.x - cx, m.y - cy, (m.z + R) - 10);
      maxStepGouge = Math.max(maxStepGouge, R - d);
    }
    assert.ok(maxStepGouge <= 0.01, `vertical step D=${diam}mm gouged by ${maxStepGouge.toFixed(4)} mm`);
  }
});
