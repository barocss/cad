import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solveAiryWaveDispersion,
  analyzeOceanWaveAiryMorison,
} from '../dist/index.js';

test('Airy dispersion solver satisfies omega^2 = g * k * tanh(k * d) to machine precision across deep & shallow water', () => {
  for (const [T, d, expectedRegime] of [
    [8, 200, 'deep'],
    [10, 25, 'intermediate'],
    [14, 4, 'shallow'],
  ]) {
    const res = solveAiryWaveDispersion(T, d);
    const omega = (2 * Math.PI) / T;
    const residual = Math.abs(9.80665 * res.waveNumberRadPerM * Math.tanh(res.waveNumberRadPerM * d) - omega * omega);
    assert.ok(residual < 1e-11, `residual=${residual}`);
    assert.equal(res.depthRegime, expectedRegime);
  }
});

test('Offshore 6 m wind-turbine monopile under 12 m / 12 s storm wave matches analytical Morison force & moment', () => {
  const res = analyzeOceanWaveAiryMorison({
    waveHeightM: 12,
    wavePeriodS: 12,
    waterDepthM: 30,
    pileDiameterM: 6.0,
    dragCoefficientCd: 1.05,
    inertiaCoefficientCm: 2.0,
  });

  assert.equal(res.dispersion.depthRegime, 'intermediate');
  assert.equal(res.exceedsBreakingLimit, false);
  // Large-diameter 6 m monopile is strongly inertia-dominated (KC ~ 6-10)
  assert.ok(res.peakInertiaForceKn > res.peakDragForceKn);
  assert.ok(res.peakTotalHorizontalForceKn >= Math.max(res.peakDragForceKn, res.peakInertiaForceKn));
  // Effective lever arm must lie strictly between mid-depth (15 m) and mean water level (30 m)
  assert.ok(res.effectiveLeverArmAboveMudlineM > 15 && res.effectiveLeverArmAboveMudlineM < 30);
  // Verify exact analytical depth integral against 200-slice numerical trapezoid integration
  const k = res.dispersion.waveNumberRadPerM;
  const omega = res.dispersion.angularFrequencyRadPerS;
  const d = 30;
  const slices = 200;
  const dz = d / slices;
  let numDrag = 0;
  let numMomentDrag = 0;
  for (let i = 0; i <= slices; i++) {
    const s = i * dz;
    const w = i === 0 || i === slices ? 0.5 : 1;
    const u = ((12 * omega) / 2) * (Math.cosh(k * s) / Math.sinh(k * d));
    const fz = 0.5 * 1025 * 1.05 * 6.0 * u * u;
    numDrag += w * fz * dz;
    numMomentDrag += w * fz * s * dz;
  }
  assert.ok(Math.abs(res.peakDragForceKn - numDrag / 1000) / res.peakDragForceKn < 1e-4);
  assert.ok(Math.abs(res.peakDragMomentKnM - numMomentDrag / 1000) / res.peakDragMomentKnM < 1e-4);
});
