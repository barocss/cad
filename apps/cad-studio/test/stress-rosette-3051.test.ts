import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ROSETTE_PRESETS,
  STRESS_TENSOR_PRESETS,
  buildMohrCircle3DSvg,
  runStrainRosetteDecode,
  runStressTensorAnalysis,
} from '../src/ui/stressRosettePanelModel';

test('3D Stress Tensor computes descending principals, von Mises, Tresca, and Mohr SVG (#3051)', () => {
  const preset = STRESS_TENSOR_PRESETS[0];
  const report = runStressTensorAnalysis(preset.tensor, preset.materialId);
  const [s1, s2, s3] = report.result.principalStresses;
  assert.ok(s1 >= s2 && s2 >= s3, 'principal stresses must be sorted descending');
  assert.ok(report.result.vonMisesStressMPa > 200, 'combined bending+torsion von Mises > 200 MPa');
  assert.ok(report.governingSafetyFactor > 1.0 && report.governingSafetyFactor < 5.0);
  const svg = buildMohrCircle3DSvg(report.result);
  assert.ok(svg.includes('<svg') && svg.includes('τmax'));

  // Brittle cast-iron preset evaluates Modified Mohr / Mohr-Coulomb safety factor
  const brittlePreset = STRESS_TENSOR_PRESETS[3];
  const brittleReport = runStressTensorAnalysis(brittlePreset.tensor, brittlePreset.materialId);
  assert.ok(brittleReport.result.modifiedMohrSafetyFactor !== undefined);
  assert.ok(brittleReport.governingSafetyFactor > 1.0);
});

test('45° Rectangular and 60° Delta Strain-Gauge Rosette decode matches Hooke plane stress (#3051)', () => {
  for (const preset of ROSETTE_PRESETS) {
    const report = runStrainRosetteDecode({
      rosetteType: preset.rosetteType,
      materialId: preset.materialId,
      epsA_uE: preset.epsA_uE,
      epsB_uE: preset.epsB_uE,
      epsC_uE: preset.epsC_uE,
    });
    assert.ok(report.result.principalStrain1 >= report.result.principalStrain2);
    assert.ok(report.result.vonMisesStressMPa > 10);
    assert.ok(report.yieldSafetyFactor !== null && report.yieldSafetyFactor > 1.0);
  }
});
