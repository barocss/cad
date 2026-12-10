import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeConcreteTorsionAci318 } from '../dist/index.js';

test('ACI 318-19 spandrel beam distinguishes threshold neglect, compatibility cap & equilibrium torsion', () => {
  const base = {
    widthMm: 400,
    depthMm: 600,
    effectiveDepthMm: 535,
    stirrupCenterlineCoverMm: 45,
    fcMpa: 35,
    fytMpa: 420,
    fyMpa: 420,
    factoredShearKn: 160,
  };

  // Below threshold torsion -> torsion steel not required
  const belowThreshold = analyzeConcreteTorsionAci318({ ...base, factoredTorsionKnM: 6 });
  assert.equal(belowThreshold.torsionRequired, false);
  assert.equal(belowThreshold.atOverSMm2PerMm, 0);
  assert.equal(belowThreshold.governingLongitudinalSteelMm2, 0);

  // Above cracking torsion: compatibility torsion caps Tu,design at phi*T_cr, whereas equilibrium keeps full Tu
  const compat = analyzeConcreteTorsionAci318({
    ...base,
    factoredTorsionKnM: 55,
    torsionType: 'compatibility',
  });
  const equil = analyzeConcreteTorsionAci318({
    ...base,
    factoredTorsionKnM: 55,
    torsionType: 'equilibrium',
  });

  assert.equal(compat.torsionRequired, true);
  assert.ok(compat.phiCrackingTorsionKnM > 3.9 * compat.phiThresholdTorsionKnM);
  assert.ok(Math.abs(compat.designTorsionKnM - compat.phiCrackingTorsionKnM) < 1e-9);
  assert.equal(equil.designTorsionKnM, 55);
  assert.ok(equil.atOverSMm2PerMm > compat.atOverSMm2PerMm);
  assert.ok(equil.combinedWebStressMpa > compat.combinedWebStressMpa);
});

test('ACI 318-19 400x600 mm beam under Vu=180 kN and Tu=40 kN*m satisfies crushing & computes stirrups/longitudinal steel', () => {
  const res = analyzeConcreteTorsionAci318({
    widthMm: 400,
    depthMm: 600,
    effectiveDepthMm: 535,
    stirrupCenterlineCoverMm: 45,
    fcMpa: 35,
    fytMpa: 420,
    fyMpa: 420,
    factoredShearKn: 180,
    factoredTorsionKnM: 40,
    torsionType: 'equilibrium',
  });

  // x1 = 310, y1 = 510 -> Aoh = 158100 mm2, ph = 1640 mm, Ao = 134385 mm2
  assert.equal(res.aohMm2, 310 * 510);
  assert.equal(res.phMm, 1640);
  assert.ok(Math.abs(res.aoMm2 - 0.85 * 158100) < 1e-9);
  assert.equal(res.torsionRequired, true);
  assert.equal(res.sectionAdequateAgainstCrushing, true);
  assert.ok(res.webCrushingUtilization > 0.4 && res.webCrushingUtilization < 0.95);
  assert.equal(res.maxStirrupSpacingMm, 205); // min(1640/8, 300) = 205 mm
  assert.ok(res.atOverSMm2PerMm > 0.4 && res.atOverSMm2PerMm < 0.6);
  assert.ok(res.governingLongitudinalSteelMm2 > 700 && res.governingLongitudinalSteelMm2 < 1200);
});
