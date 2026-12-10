import assert from 'node:assert/strict';
import test from 'node:test';
import {
  WELD_PATTERN_OPTIONS,
  buildWeldHotspotSvgModel,
  runAwsWeldGroupCalculation,
} from '../src/ui/awsWeldGroupPanelModel';

test('AWS D1.1 Fillet Weld Group solves all 3 patterns with near-zero static equilibrium residual (#3037)', () => {
  for (const pat of WELD_PATTERN_OPTIONS) {
    const res = runAwsWeldGroupCalculation({
      pattern: pat.id,
      electrode: 'E70XX',
      widthMM: 80,
      heightMM: 120,
      legSizeMM: 8,
      shearLoadFyN: 28_000,
      eccentricityXMM: 180,
      outOfPlaneArmZMM: 40,
    });
    assert.ok(res.maxThroatStressMPa > 0, `${pat.id} throat stress must be positive`);
    assert.ok(res.requiredMinLegSizeMM > 0, `${pat.id} min leg size must be positive`);
    assert.ok(
      res.equilibriumResidual.forceN < 1e-3,
      `${pat.id} equilibrium force residual too high: ${res.equilibriumResidual.forceN}`,
    );

    const svg = buildWeldHotspotSvgModel(res, 180);
    assert.equal(svg.segments.length, res.segments.length);
    assert.ok(svg.segments.some(s => s.critical), `${pat.id} must highlight critical weld seam`);
  }
});

test('AWS D1.1 sizing increases required leg size proportionally when eccentricity doubles (#3037)', () => {
  const near = runAwsWeldGroupCalculation({
    pattern: 'c-channel',
    electrode: 'E70XX',
    widthMM: 80,
    heightMM: 120,
    legSizeMM: 8,
    shearLoadFyN: 25_000,
    eccentricityXMM: 100,
    outOfPlaneArmZMM: 0,
  });
  const far = runAwsWeldGroupCalculation({
    pattern: 'c-channel',
    electrode: 'E70XX',
    widthMM: 80,
    heightMM: 120,
    legSizeMM: 8,
    shearLoadFyN: 25_000,
    eccentricityXMM: 250,
    outOfPlaneArmZMM: 50,
  });
  assert.ok(far.maxThroatStressMPa > near.maxThroatStressMPa);
  assert.ok(far.requiredMinLegSizeMM > near.requiredMinLegSizeMM);
});
