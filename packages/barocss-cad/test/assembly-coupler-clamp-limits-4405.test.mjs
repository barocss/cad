import test from 'node:test';
import assert from 'node:assert/strict';
import * as asm from '../dist/assembly/index.js';
import * as api from '../dist/api/index.js';

function yawDegFromQuat(q) {
  const [x, y, z, w] = q;
  const siny = 2 * (w * z + x * y);
  const cosy = 1 - 2 * (y * y + z * z);
  return Math.atan2(siny, cosy) * (180 / Math.PI);
}

test('#4405: clampLimits=true back-propagates tightest limit across gear + rack-pinion chain preserving exact transmission ratios', () => {
  const a = asm.createAssembly('limit_coupler');
  a.addPart('base', api.createBoxBrep(100, 100, 10), { fixed: true });
  a.addPart('g1', api.createCylinderBrep(10, 10));
  a.addPart('g2', api.createCylinderBrep(10, 10));
  a.addPart('rack', api.createBoxBrep(40, 10, 10));
  a.addMate({
    id: 'rev1',
    kind: 'revolute',
    limitsDeg: [-90, 90],
    targetA: { part: 'base', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    targetB: { part: 'g1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  a.addMate({
    id: 'rev2',
    kind: 'revolute',
    limitsDeg: [-45, 45],
    targetA: { part: 'base', origin: [30, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    targetB: { part: 'g2', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  a.addMate({
    id: 'sl',
    kind: 'slider',
    limitsMm: [-5, 5],
    targetA: { part: 'base', origin: [30, 20, 10], axis: [1, 0, 0], xAxis: [0, 1, 0] },
    targetB: { part: 'rack', origin: [0, 0, 0], axis: [1, 0, 0], xAxis: [0, 1, 0] },
  });
  a.addMate({ id: 'cg', kind: 'gear', driverMateId: 'rev1', drivenMateId: 'rev2', ratio: 1, direction: 'same' });
  a.addMate({ id: 'crp', kind: 'rack-pinion', pinionMateId: 'rev2', rackMateId: 'sl', pitchRadiusMm: 20 });

  const r = asm.solveAssembly(a, { drives: { rev1: 150 }, clampLimits: true });
  const expectedDeg = (5 / 20) * (180 / Math.PI); // 14.323944878...°

  assert.equal(r.ok, true);
  assert.ok(r.limitViolations.length >= 3, 'pre-clamp limit violations recorded for rev1, rev2, sl');

  // Verify solved 3D poses strictly obey both gear (1:1) and rack-pinion (r=20) ratios
  const g1Deg = yawDegFromQuat(r.poses.g1.rotation);
  const g2Deg = yawDegFromQuat(r.poses.g2.rotation);
  const rackDx = r.poses.rack.position[0] - 30;
  assert.ok(Math.abs(g1Deg - expectedDeg) < 1e-4, `g1Deg=${g1Deg} vs ${expectedDeg}`);
  assert.ok(Math.abs(g2Deg - expectedDeg) < 1e-4, `g2Deg=${g2Deg} vs ${expectedDeg}`);
  assert.ok(Math.abs(rackDx - 5) < 1e-4, `rackDx=${rackDx} vs 5`);

  // Verify couplerRecords reflect actual clamped values with ~0 residual
  const cgRec = r.couplerRecords.find((c) => c.mateId === 'cg');
  const crpRec = r.couplerRecords.find((c) => c.mateId === 'crp');
  assert.ok(cgRec && crpRec);
  assert.ok(Math.abs(cgRec.driverValue - expectedDeg) < 1e-4);
  assert.ok(Math.abs(cgRec.drivenValue - expectedDeg) < 1e-4);
  assert.ok(cgRec.residual < 1e-6);
  assert.ok(Math.abs(crpRec.driverValue - expectedDeg) < 1e-4);
  assert.ok(Math.abs(crpRec.drivenValue - 5) < 1e-4);
  assert.ok(crpRec.residual < 1e-6);
});

test('#4405: opposite-direction gear chain with negative drive intersects reversed limits accurately', () => {
  const a = asm.createAssembly('opposite_gear_limit');
  a.addPart('base', api.createBoxBrep(100, 100, 10), { fixed: true });
  a.addPart('g1', api.createCylinderBrep(10, 10));
  a.addPart('g2', api.createCylinderBrep(10, 10));
  a.addMate({
    id: 'rev1',
    kind: 'revolute',
    limitsDeg: [-120, 120],
    targetA: { part: 'base', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    targetB: { part: 'g1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  a.addMate({
    id: 'rev2',
    kind: 'revolute',
    limitsDeg: [-30, 60],
    targetA: { part: 'base', origin: [30, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    targetB: { part: 'g2', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  // theta2 = -2 * theta1 => rev2 in [-30, 60] maps to rev1 in [-30, 15]
  a.addMate({ id: 'cg', kind: 'gear', driverMateId: 'rev1', drivenMateId: 'rev2', ratio: 2, direction: 'opposite' });

  const rPos = asm.solveAssembly(a, { drives: { rev1: 80 }, clampLimits: true });
  assert.equal(rPos.ok, true);
  assert.ok(Math.abs(yawDegFromQuat(rPos.poses.g1.rotation) - 15) < 1e-4);
  assert.ok(Math.abs(yawDegFromQuat(rPos.poses.g2.rotation) - -30) < 1e-4);

  const rNeg = asm.solveAssembly(a, { drives: { rev1: -90 }, clampLimits: true });
  assert.equal(rNeg.ok, true);
  assert.ok(Math.abs(yawDegFromQuat(rNeg.poses.g1.rotation) - -30) < 1e-4);
  assert.ok(Math.abs(yawDegFromQuat(rNeg.poses.g2.rotation) - 60) < 1e-4);
});

test('#4405: mutually incompatible coupled limits report non-zero coupler residual and conflictingMates instead of silent ok', () => {
  const a = asm.createAssembly('incompatible_limits');
  a.addPart('base', api.createBoxBrep(100, 100, 10), { fixed: true });
  a.addPart('g1', api.createCylinderBrep(10, 10));
  a.addPart('g2', api.createCylinderBrep(10, 10));
  a.addMate({
    id: 'rev1',
    kind: 'revolute',
    limitsDeg: [10, 20],
    targetA: { part: 'base', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    targetB: { part: 'g1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  a.addMate({
    id: 'rev2',
    kind: 'revolute',
    limitsDeg: [50, 60],
    targetA: { part: 'base', origin: [30, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    targetB: { part: 'g2', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  a.addMate({ id: 'cg', kind: 'gear', driverMateId: 'rev1', drivenMateId: 'rev2', ratio: 1, direction: 'same' });

  const r = asm.solveAssembly(a, { drives: { rev1: 15 }, clampLimits: true });
  assert.equal(r.ok, false, 'incompatible coupled limits cannot silently pass');
  assert.equal(r.status, 'over-constrained');
  assert.ok(r.conflictingMates.includes('cg'), 'gear coupler flagged as conflicting');
  const cgRec = r.couplerRecords.find((c) => c.mateId === 'cg');
  assert.ok(cgRec && cgRec.residual >= 30 - 1e-4, `expected >= 30 deg residual, got ${cgRec?.residual}`);
});
