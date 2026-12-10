// #2173 Part 3: Grid/Face-Snap Kernel Robustness Fuzzer, Boolean Volume Identity Oracle & Automatic --minimise Shrinker.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as cad from '../dist/index.js';
import {
  FACE_SNAP_MODES,
  generateSnappedPair,
  minimiseFailingCase,
  mulberry32,
  runSnapFuzzSuite,
  verifyBooleanVolumeIdentities,
} from '../scripts/rb/snap-fuzz-core.mjs';

test('#2173 all 11 adversarial face-snap modes satisfy Boolean volume identities and checkBrep watertightness', () => {
  const rnd = mulberry32(20261210);
  for (const mode of FACE_SNAP_MODES) {
    const pair = generateSnappedPair(rnd, mode);
    const res = verifyBooleanVolumeIdentities(cad, pair);
    assert.ok(
      res.status === 'OK' || res.status === 'REFUSED',
      `mode=${mode} failed with ${res.status}: ${res.detail} (${JSON.stringify(pair)})`,
    );
  }
});

test('#2173 runSnapFuzzSuite passes seeded face-snapped pairs and multi-step CSG chains with zero findings', () => {
  const report = runSnapFuzzSuite(cad, { seed: 20261210, runs: 27, chains: 8, chainLength: 3 });
  assert.equal(
    report.findings.length,
    0,
    `unexpected snap-fuzz findings: ${JSON.stringify(report.findings, null, 2)}`,
  );
  assert.ok(report.pairCounts.OK >= 20, `expected >=20 OK pairs, got ${report.pairCounts.OK}`);
  assert.ok(report.chainCounts.OK >= 5, `expected >=5 OK chains, got ${report.chainCounts.OK}`);
});

test('#2173 minimiseFailingCase delta-debugs a 6-step failing CSG chain to its 1-step minimal reproducer and shrinks coordinates', () => {
  const syntheticChain = {
    base: { kind: 'box', x: 12.345, y: -7.89, w: 16, d: 16, z0: 4.5, h: 12 },
    steps: [
      { op: 'union', snapMode: 'grid-int', tool: { kind: 'box', x: 0, y: 0, w: 4, d: 4, z0: 0, h: 4 } },
      { op: 'difference', snapMode: 'coplanar-top', tool: { kind: 'box', x: 2, y: 2, w: 6, d: 6, z0: 2, h: 6 } },
      { op: 'union', snapMode: 'coaxial-cylinders', tool: { kind: 'cyl', x: 5.5, y: 5.5, r: 4, z0: 1.25, h: 8, poison: true } },
      { op: 'difference', snapMode: 'coplanar-side', tool: { kind: 'box', x: 1, y: 1, w: 3, d: 3, z0: 0, h: 5 } },
      { op: 'intersect', snapMode: 'stepped-overlap', tool: { kind: 'box', x: 0, y: 0, w: 10, d: 10, z0: 0, h: 10 } },
      { op: 'union', snapMode: 'grid-int', tool: { kind: 'box', x: 3, y: 3, w: 4, d: 4, z0: 0, h: 4 } },
    ],
  };

  // Synthetic oracle that fails whenever a chain still contains the poisoned step (triggering a known violation).
  const oracle = c => (c.steps.some(s => s.tool.poison)
    ? { status: 'IDENTITY_VIOLATION', violationKind: 'inclusion-exclusion', detail: 'synthetic mismatch' }
    : { status: 'OK' });

  const min = minimiseFailingCase(oracle, syntheticChain);
  assert.equal(min.signature, 'IDENTITY_VIOLATION:inclusion-exclusion');
  assert.equal(min.minimised.steps.length, 1, 'delta-debugger reduced 6 steps down to the single offending step');
  assert.equal(min.minimised.steps[0].tool.poison, true);
  assert.equal(min.minimised.base.x, 0, 'base x snapped toward 0');
  assert.equal(min.minimised.base.y, 0, 'base y snapped toward 0');
  assert.equal(min.minimised.base.z0, 0, 'base z0 snapped toward 0');
  assert.ok(min.minimised.base.w <= 2, `base width shrunk to minimal integer (${min.minimised.base.w})`);
  assert.ok(min.reductions >= 6, `expected >=6 reductions, got ${min.reductions}`);
});
