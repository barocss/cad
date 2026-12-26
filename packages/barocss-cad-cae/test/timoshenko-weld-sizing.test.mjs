import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTimoshenkoBeamStiffness12x12,
  computeMemberUtilization,
  computeTimoshenkoShearParameters,
  sizeFilletWeld,
} from '../src/structural/timoshenko-weld-sizing.ts';

test('buildTimoshenkoBeamStiffness12x12 is symmetric and matches axial/torsional terms', () => {
  const props = {
    length: 1000,
    modulusE: 200000,
    shearModulusG: 77000,
    area: 1200,
    inertiaY: 4e6,
    inertiaZ: 2e6,
    torsionJ: 1e6,
  };
  const { phiY, phiZ } = computeTimoshenkoShearParameters(props);
  assert.ok(phiY > 0 && phiZ > 0);

  const k = buildTimoshenkoBeamStiffness12x12(props);
  assert.equal(k.length, 144);
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 12; j++) {
      assert.ok(Math.abs(k[i * 12 + j] - k[j * 12 + i]) < 1e-6);
    }
  }
  assert.ok(Math.abs(k[0] - (props.modulusE * props.area) / props.length) < 1e-6);
  assert.ok(Math.abs(k[3 * 12 + 3] - (props.shearModulusG * props.torsionJ) / props.length) < 1e-6);
});

test('computeMemberUtilization returns combined ratio and clamped RGB color', () => {
  const u = computeMemberUtilization({
    axialForceN: 20000,
    axialCapacityN: 100000,
    bendingMomentNmm: 3e6,
    bendingCapacityNmm: 10e6,
    torsionNmm: 1e6,
    torsionCapacityNmm: 10e6,
  });
  assert.ok(Math.abs(u.ratio - 0.6) < 1e-12);
  assert.ok(Math.abs(u.clamped - 0.6) < 1e-12);
  for (const ch of u.colorRgb) {
    assert.ok(ch >= 0 && ch <= 1);
  }
});

test('sizeFilletWeld computes throat and leg sizes for AISC 360-22, Eurocode 3, and AWS D1.1', () => {
  const aisc = sizeFilletWeld({ code: 'AISC_360_22', forceN: 110250, weldLengthMm: 100, electrodeStrengthMpa: 490 });
  assert.ok(Math.abs(aisc.designStrengthMpa - 220.5) < 1e-6);
  assert.ok(Math.abs(aisc.throatThicknessMm - 5.0) < 1e-6);
  assert.ok(Math.abs(aisc.legSizeMm - 5.0 * Math.SQRT2) < 1e-6);

  const ec3 = sizeFilletWeld({ code: 'EUROCODE_3', forceN: 100000, weldLengthMm: 100 });
  assert.ok(ec3.throatThicknessMm > 0);

  const aws = sizeFilletWeld({ code: 'AWS_D1_1', forceN: 73500, weldLengthMm: 100, electrodeStrengthMpa: 490 });
  assert.ok(Math.abs(aws.designStrengthMpa - 147) < 1e-6);
  assert.ok(Math.abs(aws.throatThicknessMm - 5.0) < 1e-6);
  assert.throws(() => sizeFilletWeld({ code: 'AWS_D1_1', forceN: -1, weldLengthMm: 100 }));
  // #5208: unrecognized weld design code must throw instead of silently falling through to AWS ASD
  assert.throws(
    () => sizeFilletWeld({ code: 'ISO_5817_LRFD', forceN: 100000, weldLengthMm: 100 }),
    /Unsupported weld design code/,
  );
});
