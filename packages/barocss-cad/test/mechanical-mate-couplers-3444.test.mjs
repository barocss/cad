import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateCadPart, outputOf } from '../dist/index.js';
import {
  checkAssemblyInterference,
  createAssembly,
  evaluateCamLiftMm,
  solveAssembly,
  sweepJointContactLimits,
} from '../dist/assembly/index.js';

function createBoxBrep(dx, dy, dz) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [dx, dy] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: dz },
    ],
  });
  return outputOf(snap, 'b').brep;
}

function createCylinderBrep(radius, height) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius },
      { id: 'c', kind: 'extrude', sketch: 'sk', height },
    ],
  });
  return outputOf(snap, 'c').brep;
}

function near(actual, expected, tol = 1e-6, label = '') {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${actual} to be within ${tol} of ${expected} (diff=${Math.abs(actual - expected)})`,
  );
}

test('#3444 (1): multi-stage Gear + Rack-Pinion + Screw + Belt-Pulley chain solves with residual < 1e-6 and supports back-driving', () => {
  const frame = createBoxBrep(120, 40, 10);
  const gear1 = createCylinderBrep(12, 8);
  const gear2 = createCylinderBrep(6, 8);
  const gear3 = createCylinderBrep(12, 8);
  const rack = createBoxBrep(40, 8, 8);
  const nut = createBoxBrep(12, 12, 10);
  const pulley = createCylinderBrep(6, 8);

  const asm = createAssembly('MultiStageDriveTrain')
    .addPart('frame', frame, { fixed: true })
    .addPart('gear1', gear1)
    .addPart('gear2', gear2)
    .addPart('gear3', gear3)
    .addPart('rack', rack)
    .addPart('nut', nut)
    .addPart('pulley', pulley)
    // Base joints
    .addMate({
      id: 'rev_g1',
      kind: 'revolute',
      targetA: { part: 'frame', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'gear1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    })
    .addMate({
      id: 'rev_g2',
      kind: 'revolute',
      targetA: { part: 'frame', origin: [25, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'gear2', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    })
    .addMate({
      id: 'rev_g3',
      kind: 'revolute',
      targetA: { part: 'frame', origin: [50, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'gear3', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    })
    .addMate({
      id: 'slide_rack',
      kind: 'slider',
      targetA: { part: 'frame', origin: [50, 25, 10], axis: [1, 0, 0], xAxis: [0, 0, 1] },
      targetB: { part: 'rack', origin: [0, 0, 0], axis: [1, 0, 0], xAxis: [0, 0, 1] },
    })
    .addMate({
      id: 'slide_nut',
      kind: 'slider',
      targetA: { part: 'frame', origin: [85, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'nut', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    })
    .addMate({
      id: 'rev_pulley',
      kind: 'revolute',
      targetA: { part: 'frame', origin: [25, -30, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'pulley', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    })
    // Mechanical couplers across 4 stages
    .addMate({
      id: 'gear_1_2',
      kind: 'gear',
      driverMateId: 'rev_g1',
      drivenMateId: 'rev_g2',
      ratio: 2.0,
      direction: 'opposite',
    })
    .addMate({
      id: 'gear_2_3',
      kind: 'gear',
      driverMateId: 'rev_g2',
      drivenMateId: 'rev_g3',
      driverTeeth: 20,
      drivenTeeth: 40,
      direction: 'same',
    })
    .addMate({
      id: 'rp_3_rack',
      kind: 'rack-pinion',
      pinionMateId: 'rev_g3',
      rackMateId: 'slide_rack',
      pitchRadiusMm: 10,
    })
    .addMate({
      id: 'screw_3_nut',
      kind: 'screw',
      driverMateId: 'rev_g3',
      drivenMateId: 'slide_nut',
      pitchMm: 4,
      starts: 2,
      hand: 'right',
    })
    .addMate({
      id: 'belt_2_pulley',
      kind: 'belt-pulley',
      driverMateId: 'rev_g2',
      drivenMateId: 'rev_pulley',
      driverRadiusMm: 20,
      drivenRadiusMm: 10,
      crossed: false,
    });

  // Forward drive: rev_g1 = 90 deg -> rev_g2 = -180 deg -> rev_g3 = -90 deg
  // -> rack = 10 * (-pi/2) = -5*pi mm, nut = 8 * (-90/360) = -2 mm, pulley = 2 * (-180) = -360 deg
  const solved = solveAssembly(asm, { drives: { rev_g1: 90 } });
  assert.equal(solved.ok, true);
  assert.ok(solved.residualMm < 1e-6, `Expected residualMm < 1e-6, got ${solved.residualMm}`);
  assert.ok(solved.residualRad < 1e-6, `Expected residualRad < 1e-6, got ${solved.residualRad}`);
  assert.equal(solved.couplerRecords?.length, 5);

  const expectedRackX = 50 + 10 * (-Math.PI / 2);
  near(solved.poses.rack.position[0], expectedRackX, 1e-6, 'rack X');
  near(solved.poses.nut.position[2], 10 - 2, 1e-6, 'nut Z');

  const beltRec = solved.couplerRecords.find(r => r.mateId === 'belt_2_pulley');
  assert.ok(beltRec);
  near(beltRec.drivenValue, -360, 1e-6, 'pulley deg');

  // Bidirectional back-drive: drive rack to +10*pi mm -> rev_g3 = +180 deg -> rev_g2 = +360 deg -> rev_g1 = -180 deg
  const backDriven = solveAssembly(asm, { drives: { slide_rack: 10 * Math.PI } });
  assert.equal(backDriven.ok, true);
  assert.ok(backDriven.residualMm < 1e-6);
  assert.ok(backDriven.residualRad < 1e-6);
  const g12Back = backDriven.couplerRecords.find(r => r.mateId === 'gear_1_2');
  assert.ok(g12Back);
  near(g12Back.driverValue, -180, 1e-6, 'back-driven gear1 deg');
  near(backDriven.poses.nut.position[2], 10 + 4, 1e-6, 'back-driven nut Z');

  // Conflicting loop drive: force rev_g1 = 90 and rev_g2 = 0 (violates gear_1_2)
  const conflict = solveAssembly(asm, { drives: { rev_g1: 90, rev_g2: 0 } });
  assert.equal(conflict.ok, false);
  assert.ok(conflict.conflictingMates.includes('gear_1_2'));
});

test('#3444 (2): WidthCenterMate, SlotMate (straight + curved arc + limits), and direct helical ScrewCoupler', () => {
  const clevis = createBoxBrep(40, 30, 20);
  const tab = createBoxBrep(20, 10, 10);
  const pin = createCylinderBrep(3, 15);
  const arcPin = createCylinderBrep(3, 15);
  const bolt = createCylinderBrep(4, 20);

  const asm = createAssembly('HigherPairMechanisms')
    .addPart('clevis', clevis, { fixed: true })
    .addPart('tab', tab)
    .addPart('pin', pin)
    .addPart('arcPin', arcPin)
    .addPart('bolt', bolt)
    // Pin tab X & Z via rigid/coincident, center Y via WidthCenterMate (30 mm clevis vs 10 mm tab)
    .addMate({
      id: 'width_center',
      kind: 'width',
      widthTargets: [
        { part: 'clevis', origin: [0, 0, 0], axis: [0, -1, 0] },
        { part: 'clevis', origin: [0, 30, 0], axis: [0, 1, 0] },
      ],
      tabTargets: [
        { part: 'tab', origin: [0, 0, 0], axis: [0, -1, 0] },
        { part: 'tab', origin: [0, 10, 0], axis: [0, 1, 0] },
      ],
    })
    // Straight linear slot along +X centered at (20, 15, 20), length 40 mm -> [-20, +20]
    .addMate({
      id: 'linear_slot',
      kind: 'slot',
      slotTarget: { part: 'clevis', origin: [20, 15, 20], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      followerTarget: { part: 'pin', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      slotLengthMm: 40,
      positionMm: 12,
    })
    // Circular-arc slot of radius 50 mm centered at (20, -20, 20), length 50 mm
    .addMate({
      id: 'arc_slot',
      kind: 'slot',
      slotTarget: { part: 'clevis', origin: [20, -20, 20], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      followerTarget: { part: 'arcPin', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      slotLengthMm: 50,
      slotRadiusMm: 50,
      positionMm: 25,
    })
    // Direct helical screw mate (pitch = 6 mm, 180 deg -> +3 mm along Z)
    .addMate({
      id: 'helical_bolt',
      kind: 'screw',
      targetA: { part: 'clevis', origin: [0, 15, 20], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'bolt', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      pitchMm: 6,
      angleDeg: 180,
    });

  const solved = solveAssembly(asm);
  assert.equal(solved.ok, true);
  assert.ok(solved.residualMm < 1e-6);
  assert.ok(solved.residualRad < 1e-6);

  // Tab midplane (local Y=5) must align with clevis midplane (world Y=15) -> tab origin Y = 10
  const tabMidY = solved.poses.tab.position[1] + 5;
  near(tabMidY, 15, 1e-6, 'width centered tab midplane Y');

  // Straight slot at +12 mm from X=20 -> X=32
  near(solved.poses.pin.position[0], 32, 1e-6, 'linear slot pin X');
  near(solved.poses.pin.position[1], 15, 1e-6, 'linear slot pin Y');

  // Circular-arc slot at s=25, R=50 -> phi = 0.5 rad
  const phi = 25 / 50;
  near(solved.poses.arcPin.position[0], 20 + 50 * Math.sin(phi), 1e-6, 'arc slot pin X');
  near(solved.poses.arcPin.position[1], -20 + 50 * (Math.cos(phi) - 1), 1e-6, 'arc slot pin Y');

  // Direct helical screw at 180 deg with pitch 6 mm -> Z = 20 + 3 = 23
  near(solved.poses.bolt.position[2], 23, 1e-6, 'helical bolt Z');

  // Slot limit violation & clampLimits
  const clamped = solveAssembly(asm, { drives: { linear_slot: 28 }, clampLimits: true });
  assert.equal(clamped.ok, true);
  assert.equal(clamped.limitViolations.length, 1);
  assert.equal(clamped.limitViolations[0].kind, 'slot');
  near(clamped.poses.pin.position[0], 40, 1e-6, 'clamped slot pin X (20 + 20)');
});

test('#3444 (3): CamFollowerMate profiles & interoperability with sweepJointContactLimits and checkAssemblyInterference', () => {
  // Verify all 4 deterministic cam lift laws
  near(evaluateCamLiftMm({ kind: 'eccentric-circle', baseRadiusMm: 20, eccentricityMm: 5 }, 0), 10, 1e-6, 'eccentric max lift');
  near(evaluateCamLiftMm({ kind: 'eccentric-circle', baseRadiusMm: 20, eccentricityMm: 5 }, 180), 0, 1e-6, 'eccentric min lift');
  near(evaluateCamLiftMm({ kind: 'harmonic', liftMm: 20, riseDeg: 180, returnDeg: 180 }, 90), 10, 1e-6, 'harmonic mid-rise');
  near(evaluateCamLiftMm({ kind: 'cycloidal', liftMm: 20, riseDeg: 180, returnDeg: 180 }, 180), 20, 1e-6, 'cycloidal peak');
  near(evaluateCamLiftMm({ kind: 'table', points: [[0, 0], [90, 10], [180, 20], [360, 0]] }, 45), 5, 1e-6, 'table interp');

  const base = createBoxBrep(60, 40, 10);
  const cam = createCylinderBrep(8, 8);
  const follower = createBoxBrep(10, 10, 10);
  const stopBlock = createBoxBrep(10, 10, 10);

  // Follower slides along +Z starting at Z=20; stopBlock is fixed at Z=40 (gap = 10 mm when lift = 0).
  // Harmonic cam has liftMm = 20 over riseDeg = 180 -> follower hits stopBlock when lift = 10 mm (theta = 90 deg).
  const asm = createAssembly('CamStopAssembly')
    .addPart('base', base, { fixed: true })
    .addPart('stopBlock', stopBlock, { fixed: true, transform: { position: [30, 0, 40] } })
    .addPart('cam', cam)
    .addPart('follower', follower)
    .addMate({
      id: 'cam_rev',
      kind: 'revolute',
      targetA: { part: 'base', origin: [10, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'cam', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    })
    .addMate({
      id: 'follower_slide',
      kind: 'slider',
      targetA: { part: 'base', origin: [30, 0, 20], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'follower', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    })
    .addMate({
      id: 'cam_drive',
      kind: 'cam-follower',
      camMateId: 'cam_rev',
      followerMateId: 'follower_slide',
      profile: { kind: 'harmonic', liftMm: 20, riseDeg: 180, returnDeg: 180 },
    });

  // At theta = 0 deg -> lift = 0 -> follower Z in [20, 30], stopBlock Z in [40, 50] -> clearance = 10 mm, no collision
  const at0 = solveAssembly(asm, { drives: { cam_rev: 0 } });
  assert.equal(at0.ok, true);
  assert.ok(at0.residualMm < 1e-6);
  const int0 = checkAssemblyInterference(at0, { ignorePairs: [['base', 'cam'], ['base', 'stopBlock']] });
  assert.equal(int0.hasCollision, false);

  // Sweep cam_rev from 0 to 180 deg -> first physical contact with stopBlock near theta = 90 deg
  const sweep = sweepJointContactLimits(asm, {
    mateId: 'cam_rev',
    minValue: 0,
    maxValue: 180,
    steps: 18,
    refineSteps: 8,
    ignorePairs: [['base', 'cam'], ['base', 'stopBlock']],
  });
  assert.ok(sweep.firstContactValue !== null, 'Expected cam-driven follower to contact stopBlock');
  near(sweep.firstContactValue, 90, 1.5, 'cam contact angle deg');
  assert.deepEqual(
    [...(sweep.contactPair ?? [])].sort(),
    ['follower', 'stopBlock'],
  );
});

test('#5166: sweepJointContactLimits prevents thin-obstacle tunneling and solveAssembly flags undriven contradictory gear couplers', () => {
  const makeRectBox = (x0, x1, y0, y1, dz) => {
    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] },
        { id: 'b', kind: 'extrude', sketch: 'sk', height: dz },
      ],
    });
    return outputOf(snap, 'b').brep;
  };

  const asmTunnel = createAssembly('thin_wall_tunnel_5166')
    .addPart('base', makeRectBox(0, 2, -50, -48, 10), { fixed: true })
    .addPart('wall', makeRectBox(24.5, 25.5, 0, 10, 10), { fixed: true })
    .addPart('pin', makeRectBox(0, 1, 0, 10, 10))
    .addMate({
      id: 'pinSlide',
      kind: 'slider',
      targetA: { part: 'base', origin: [0, 0, 0], axis: [1, 0, 0], xAxis: [0, 1, 0] },
      targetB: { part: 'pin', origin: [0, 0, 0], axis: [1, 0, 0], xAxis: [0, 1, 0] },
    });

  const sw = sweepJointContactLimits(asmTunnel, { mateId: 'pinSlide', minValue: 0, maxValue: 100 });
  assert.ok(sw.firstContactValue !== null, 'must not tunnel through 1 mm wall under default 18-step grid');
  near(sw.firstContactValue, 23.5, 0.15, 'thin wall first contact mm');
  assert.deepEqual([...(sw.contactPair ?? [])].sort(), ['pin', 'wall']);
  assert.ok(sw.freeRange[1] < 24.0);

  // Undriven contradictory parallel gear couplers (c_a: j2 = j1 + 30, c_b: j2 = j1 + 0)
  const blk = createBoxBrep(10, 10, 10);
  const asmConflict = createAssembly('undriven_coupler_conflict_5166')
    .addPart('frame', createBoxBrep(50, 50, 10), { fixed: true })
    .addPart('g1', blk)
    .addPart('g2', blk)
    .addMate({ id: 'j1', kind: 'revolute', targetA: { part: 'frame', origin: [0, 0, 10], axis: [0, 0, 1] }, targetB: { part: 'g1', origin: [0, 0, 0], axis: [0, 0, 1] } })
    .addMate({ id: 'j2', kind: 'revolute', targetA: { part: 'frame', origin: [25, 0, 10], axis: [0, 0, 1] }, targetB: { part: 'g2', origin: [0, 0, 0], axis: [0, 0, 1] } })
    .addMate({ id: 'c_a', kind: 'gear', driverMateId: 'j1', drivenMateId: 'j2', ratio: 1, direction: 'same', phaseOffsetDeg: 30 })
    .addMate({ id: 'c_b', kind: 'gear', driverMateId: 'j1', drivenMateId: 'j2', ratio: 1, direction: 'same', phaseOffsetDeg: 0 });

  const conflictRes = solveAssembly(asmConflict);
  assert.equal(conflictRes.ok, false);
  assert.notEqual(conflictRes.status, 'under-constrained');
  assert.ok(conflictRes.conflictingMates.includes('c_a'));
  assert.ok(conflictRes.conflictingMates.includes('c_b'));
  assert.ok(conflictRes.residualRad > 0.5, `expected >= 30 deg (~0.52 rad) residual, got ${conflictRes.residualRad}`);

  // Undriven consistent non-unit-gain cycle (j2 = j1 + 15 and j2 = -j1 -> unique solution j1 = -7.5, j2 = 7.5)
  const asmUnique = createAssembly('undriven_coupler_unique_5166')
    .addPart('frame', createBoxBrep(50, 50, 10), { fixed: true })
    .addPart('g1', blk)
    .addPart('g2', blk)
    .addMate({ id: 'j1', kind: 'revolute', targetA: { part: 'frame', origin: [0, 0, 10], axis: [0, 0, 1] }, targetB: { part: 'g1', origin: [0, 0, 0], axis: [0, 0, 1] } })
    .addMate({ id: 'j2', kind: 'revolute', targetA: { part: 'frame', origin: [25, 0, 10], axis: [0, 0, 1] }, targetB: { part: 'g2', origin: [0, 0, 0], axis: [0, 0, 1] } })
    .addMate({ id: 'c_same', kind: 'gear', driverMateId: 'j1', drivenMateId: 'j2', ratio: 1, direction: 'same', phaseOffsetDeg: 15 })
    .addMate({ id: 'c_opp', kind: 'gear', driverMateId: 'j1', drivenMateId: 'j2', ratio: 1, direction: 'opposite', phaseOffsetDeg: 0 });

  const uniqueRes = solveAssembly(asmUnique);
  assert.equal(uniqueRes.ok, true);
  assert.equal(uniqueRes.conflictingMates.length, 0);
  assert.ok(uniqueRes.residualRad < 1e-6);
});
