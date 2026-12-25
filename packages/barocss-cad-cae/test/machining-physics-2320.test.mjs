import test from 'node:test';
import assert from 'node:assert/strict';

import { MACHINING_WORKPIECE_MATERIALS, analyzeMillingCuttingPhysics, computeChatterStabilityLobes } from '../src/index.ts';

test('Kienzle Milling Cutting Physics: exact MRR, power-torque identity, radial chip thinning, cantilever deflection & Taylor tool life', () => {
  // 12 mm 4-flute solid carbide end mill in AISI 1045 steel: ap = 6 mm, ae = 3 mm (25% radial), 4000 RPM, fz = 0.08 mm
  const steel = analyzeMillingCuttingPhysics({
    material: 'steel-1045',
    toolDiameterMM: 12,
    fluteCount: 4,
    toolOverhangMM: 36,
    axialDepthMM: 6,
    radialEngagementMM: 3,
    spindleRpm: 4000,
    feedPerToothMM: 0.08,
    maxSpindlePowerKW: 15,
    maxAllowedDeflectionMM: 0.05,
  });

  // Exact kinematics: Vc = pi*12*4000/1000 = 150.796 m/min, vf = 0.08*4*4000 = 1280 mm/min, MRR = 6*3*1280/1000 = 23.04 cm^3/min
  assert.ok(Math.abs(steel.cuttingSpeedMPerMin - (Math.PI * 12 * 4000) / 1000) < 1e-6);
  assert.ok(Math.abs(steel.feedRateMMPerMin - 1280) < 1e-9);
  assert.ok(Math.abs(steel.materialRemovalRateCm3PerMin - 23.04) < 1e-9);

  // Exact mechanical power-torque identity: P(W) = T(N*m) * omega(rad/s)
  const omega = (2 * Math.PI * 4000) / 60;
  assert.ok(Math.abs(steel.netCuttingPowerKW * 1000 - steel.spindleTorqueNm * omega) < 1e-6);

  // Radial chip thinning at 25% immersion: mean chip thickness hm < fz
  assert.ok(steel.meanChipThicknessMM < steel.feedPerToothMM);
  assert.ok(steel.specificCuttingForceMPa > MACHINING_WORKPIECE_MATERIALS['steel-1045'].kienzleKc11MPa);

  // Doubling tool overhang L (36 -> 72 mm) must increase end-mill cantilever deflection by EXACTLY 2^3 = 8.0x!
  const longStickout = analyzeMillingCuttingPhysics({
    material: 'steel-1045',
    toolDiameterMM: 12,
    fluteCount: 4,
    toolOverhangMM: 72,
    axialDepthMM: 6,
    radialEngagementMM: 3,
    spindleRpm: 4000,
    feedPerToothMM: 0.08,
    maxAllowedDeflectionMM: 0.05,
  });
  assert.ok(Math.abs(longStickout.toolDeflectionMM / steel.toolDeflectionMM - 8.0) < 1e-9);
  assert.equal(longStickout.withinMachineAndToleranceLimits, false, '8x deflection on long stickout should exceed 0.05 mm wall tolerance');

  // Taylor tool life: Aluminum 6061 at same speed lasts orders of magnitude longer than Ti-6Al-4V!
  const al = analyzeMillingCuttingPhysics({
    material: 'aluminum-6061',
    toolDiameterMM: 12,
    fluteCount: 3,
    toolOverhangMM: 36,
    axialDepthMM: 6,
    radialEngagementMM: 3,
    spindleRpm: 4000,
    feedPerToothMM: 0.08,
  });
  const ti = analyzeMillingCuttingPhysics({
    material: 'titanium-ti6al4v',
    toolDiameterMM: 12,
    fluteCount: 4,
    toolOverhangMM: 36,
    axialDepthMM: 6,
    radialEngagementMM: 3,
    spindleRpm: 4000,
    feedPerToothMM: 0.08,
  });
  assert.ok(al.taylorToolLifeMin > steel.taylorToolLifeMin * 5);
  assert.ok(steel.taylorToolLifeMin > ti.taylorToolLifeMin * 10);
});

test('Altintas 1-DOF Regenerative Chatter Stability Lobe Diagram (SLD): exact unconditional floor & sweet-spot pocket detection', () => {
  // 4-flute end mill with natural frequency fn = 800 Hz, zeta = 0.03, k = 10e6 N/m, Ks = 750 MPa (Al 6061)
  // Primary tooth-passing resonance sweet-spot for k=0/1 occurs near N = 60*fn/z = 12,000 RPM!
  const sld = computeChatterStabilityLobes({
    naturalFrequencyHz: 800,
    dampingRatio: 0.03,
    modalStiffnessNPerM: 10e6,
    specificCuttingForceMPa: 750,
    fluteCount: 4,
    radialImmersionRatio: 0.5,
    minRpm: 4_000,
    maxRpm: 16_000,
    sampleCount: 150,
  });

  // Exact analytical unconditional stability floor: 2 * k(N/mm) * zeta * (1 + zeta) / (Ks * dirFactor)
  // k = 10,000 N/mm, dirFactor = 0.5 * 4 * 0.5 = 1.0 -> b_lim_min = 2*10000*0.03*1.03 / 750 = 0.824 mm
  const expectedFloor = (2 * 10_000 * 0.03 * 1.03) / 750;
  assert.ok(Math.abs(sld.unconditionalStableDepthMM - expectedFloor) < 1e-6);

  // Every envelope point must stay >= unconditional floor (within tiny interpolation tolerance)
  for (const pt of sld.stabilityEnvelope) {
    assert.ok(pt.criticalDepthMM >= sld.unconditionalStableDepthMM * 0.99);
  }

  // Sweet-spot stability pocket must permit significantly deeper chatter-free axial cuts than the unconditional floor!
  assert.ok(
    sld.sweetSpotCriticalDepthMM > sld.unconditionalStableDepthMM * 2.5,
    `expected sweet-spot depth >> floor (${sld.unconditionalStableDepthMM.toFixed(2)}), got ${sld.sweetSpotCriticalDepthMM.toFixed(2)} at ${sld.sweetSpotRpm.toFixed(0)} RPM`,
  );
  // Primary sweet-spot near tooth-pass harmonic 60*fn/z = 12,000 RPM
  assert.ok(sld.sweetSpotRpm >= 10_500 && sld.sweetSpotRpm <= 16_000);
});

test('#5235: SLD evaluates exact high-order low-RPM lobes (k > 40) and ultra-high RPM without 8x fallback, and rejects invalid milling inputs', () => {
  // Ti-6Al-4V low-RPM roughing: fn = 2200 Hz, z = 4, 300..700 RPM -> governing lobe orders k = 47..110 (far above 40)
  const lowRpm = computeChatterStabilityLobes({
    naturalFrequencyHz: 2200,
    dampingRatio: 0.03,
    modalStiffnessNPerM: 18e6,
    specificCuttingForceMPa: 1550,
    fluteCount: 4,
    radialImmersionRatio: 0.5,
    minRpm: 300,
    maxRpm: 700,
    sampleCount: 41,
  });
  for (const pt of lowRpm.stabilityEnvelope) {
    assert.ok(pt.governingLobe >= 45, `expected high-order lobe k >= 45 at ${pt.rpm} RPM, got k=${pt.governingLobe}`);
    // Dense low-RPM lobes converge tightly to unconditionalStableDepthMM (no 8x fallback spike!)
    assert.ok(
      pt.criticalDepthMM >= lowRpm.unconditionalStableDepthMM * 0.999 &&
        pt.criticalDepthMM <= lowRpm.unconditionalStableDepthMM * 1.15,
      `unexpected depth ${pt.criticalDepthMM} vs floor ${lowRpm.unconditionalStableDepthMM} at ${pt.rpm} RPM`,
    );
  }

  // Wide sweep 300..12000 RPM must select a genuine high-RPM pocket, never 300 RPM
  const wideSweep = computeChatterStabilityLobes({
    naturalFrequencyHz: 2200,
    dampingRatio: 0.03,
    modalStiffnessNPerM: 18e6,
    specificCuttingForceMPa: 1550,
    fluteCount: 4,
    radialImmersionRatio: 0.5,
    minRpm: 300,
    maxRpm: 12_000,
    sampleCount: 120,
  });
  assert.ok(wideSweep.sweetSpotRpm > 5000, `expected high-RPM sweet spot, got ${wideSweep.sweetSpotRpm} RPM`);

  // Ultra-high RPM above lobe k=0 (r > 1.802): fn = 800 Hz, z = 4, 24000..40000 RPM
  const ultraHigh = computeChatterStabilityLobes({
    naturalFrequencyHz: 800,
    dampingRatio: 0.03,
    modalStiffnessNPerM: 10e6,
    specificCuttingForceMPa: 750,
    fluteCount: 4,
    radialImmersionRatio: 0.5,
    minRpm: 24_000,
    maxRpm: 40_000,
    sampleCount: 25,
  });
  for (let i = 1; i < ultraHigh.stabilityEnvelope.length; i++) {
    assert.equal(ultraHigh.stabilityEnvelope[i].governingLobe, 0);
    // Above lobe 0 minimum, b_lim(r) increases monotonically with RPM (no flat 8x cap)
    assert.ok(
      ultraHigh.stabilityEnvelope[i].criticalDepthMM > ultraHigh.stabilityEnvelope[i - 1].criticalDepthMM,
    );
  }

  // Reject invalid fluteCount, spindleEfficiency, and radialImmersionRatio instead of silently clamping
  const validMill = {
    material: /** @type {const} */ ('steel-1045'),
    toolDiameterMM: 12,
    fluteCount: 4,
    toolOverhangMM: 36,
    axialDepthMM: 6,
    radialEngagementMM: 3,
    spindleRpm: 4000,
    feedPerToothMM: 0.08,
  };
  for (const badFlutes of [0, -2, 2.5, Number.NaN]) {
    assert.throws(() => analyzeMillingCuttingPhysics({ ...validMill, fluteCount: badFlutes }), RangeError);
    assert.throws(
      () => computeChatterStabilityLobes({
        naturalFrequencyHz: 800,
        dampingRatio: 0.03,
        modalStiffnessNPerM: 10e6,
        specificCuttingForceMPa: 750,
        fluteCount: badFlutes,
        minRpm: 4000,
        maxRpm: 16000,
      }),
      RangeError,
    );
  }
  for (const badEff of [0, -0.2, 1.05, Number.NaN]) {
    assert.throws(() => analyzeMillingCuttingPhysics({ ...validMill, spindleEfficiency: badEff }), RangeError);
  }
  for (const badImm of [0, -0.1, 1.2, Number.NaN]) {
    assert.throws(
      () => computeChatterStabilityLobes({
        naturalFrequencyHz: 800,
        dampingRatio: 0.03,
        modalStiffnessNPerM: 10e6,
        specificCuttingForceMPa: 750,
        fluteCount: 4,
        radialImmersionRatio: badImm,
        minRpm: 4000,
        maxRpm: 16000,
      }),
      RangeError,
    );
  }
});
