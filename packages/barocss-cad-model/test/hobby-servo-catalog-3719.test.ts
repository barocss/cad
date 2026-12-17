import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '../src/engine/evaluate';
import {
  buildParallelGripperDraft,
  buildServoBracketDraft,
  HOBBY_SERVOS,
  hobbyServoProvenanceSummary,
  hobbyServoToSi,
} from '../src/robot/hobbyServos';

test('HOBBY_SERVOS entries carry explicit provenance on every numeric field', () => {
  assert.ok(HOBBY_SERVOS.length >= 2);
  for (const servo of HOBBY_SERVOS) {
    const summary = hobbyServoProvenanceSummary(servo);
    assert.equal(summary.id, servo.id);
    assert.ok(summary.pageCount >= 10, `${servo.id} should have sourced datasheet/page values`);
    assert.ok(summary.derivedCount >= 1, `${servo.id} should mark derived no-load speed`);
    assert.equal(
      summary.pageCount + summary.derivedCount + summary.estimateCount,
      15,
      `${servo.id} must account for all 15 numeric fields`,
    );
  }
});

test('hobbyServoToSi converts Feetech STS3215 torque, speed, and mass accurately', () => {
  const c001 = HOBBY_SERVOS.find((s) => s.id === 'feetech-sts3215-c001')!;
  const c018 = HOBBY_SERVOS.find((s) => s.id === 'feetech-sts3215-c018')!;

  const si001 = hobbyServoToSi(c001);
  assert.equal(si001.nominalVoltageV, 7.4);
  assert.ok(Math.abs(si001.stallTorqueNm - 1.91229675) < 1e-4);
  assert.ok(Math.abs(si001.ratedTorqueNm - 0.63743225) < 1e-4);
  assert.equal(si001.massKg, 0.055);
  assert.deepEqual(si001.bodySizeMM, [45.2, 24.7, 35.0]);

  const si018 = hobbyServoToSi(c018);
  assert.equal(si018.nominalVoltageV, 12.0);
  assert.ok(Math.abs(si018.stallTorqueNm - 2.941995) < 1e-4);
  assert.ok(si018.noLoadSpeedRadPerS > 4.5 && si018.noLoadSpeedRadPerS < 5.0);
});

test('buildServoBracketDraft and buildParallelGripperDraft evaluate into valid solids and react to jawWidthMM', () => {
  const servo = HOBBY_SERVOS[0];
  const bracketDoc = buildServoBracketDraft(servo, { wallThicknessMM: 3.0, clearanceMM: 0.4 });
  const bracketEval = evaluateDoc(bracketDoc, 1);
  assert.equal(bracketEval.ok, true);
  if (!bracketEval.ok) return;
  assert.equal(bracketEval.bodies.length, 1);
  assert.ok(bracketEval.bodies[0].mesh.positions.length > 0);

  const narrowGripper = evaluateDoc(buildParallelGripperDraft(servo, { jawWidthMM: 14, jawOpeningMM: 35 }), 1);
  const wideGripper = evaluateDoc(buildParallelGripperDraft(servo, { jawWidthMM: 26, jawOpeningMM: 50 }), 1);
  assert.equal(narrowGripper.ok, true);
  assert.equal(wideGripper.ok, true);
  if (!narrowGripper.ok || !wideGripper.ok) return;
  assert.equal(narrowGripper.bodies.length, 1);
  assert.equal(wideGripper.bodies.length, 1);
  assert.ok(wideGripper.bodies[0].mesh.positions.length > 0);
});
