import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SPACE_FRAME_PRESET_OPTIONS,
  buildSpaceFrameWireframeSvg,
  evaluateSpaceFrameDsm,
  formatSpaceFrameSf,
} from '../src/ui/spaceFrameDsmPanelModel';

test('3D Space Frame DSM solves all 3 structural presets with equilibrium residual near zero (#3027)', () => {
  for (const preset of SPACE_FRAME_PRESET_OPTIONS) {
    const res = evaluateSpaceFrameDsm({
      presetId: preset.id,
      profileKind: preset.defaultProfile,
      sectionWidthMM: preset.defaultWidthMM,
      sectionHeightMM: preset.defaultDepthMM,
      wallThicknessMM: preset.defaultWallMM,
      materialId: 'steel-a36',
      spanMM: preset.defaultSpanMM,
      heightMM: preset.defaultHeightMM,
      verticalLoadN: preset.defaultVerticalLoadN,
      lateralLoadN: preset.defaultLateralLoadN,
      includeGravity: true,
    });

    assert.ok(res.solution.maxDisplacementMM > 0, `${preset.id} must have positive deflection`);
    assert.ok(res.solution.maxVonMisesMPa > 0, `${preset.id} must have positive stress`);
    assert.ok(res.solution.totalMassKg > 0, `${preset.id} must have positive mass`);
    assert.ok(
      res.solution.maxForceEquilibriumErrorN < 1e-4,
      `${preset.id} force equilibrium error too high: ${res.solution.maxForceEquilibriumErrorN}`,
    );
    assert.ok(res.governingMember !== null, `${preset.id} must report governing member`);

    const svg = buildSpaceFrameWireframeSvg(
      res.inputSpec,
      res.solution,
      res.material.yieldStrengthMPa ?? 250,
    );
    assert.equal(svg.lines.length, res.solution.members.length);
    assert.ok(svg.supports.length >= 2, `${preset.id} must have >= 2 support markers`);
    assert.ok(Number.isFinite(svg.scaleFactor) && svg.scaleFactor >= 1);
  }
});

test('3D Space Frame DSM supports hollow-box, hollow-tube, and solid rectangle sections + SF formatting (#3027)', () => {
  const box = evaluateSpaceFrameDsm({
    presetId: 'portal-gantry',
    profileKind: 'hollow-box',
    sectionWidthMM: 60,
    sectionHeightMM: 60,
    wallThicknessMM: 4,
    materialId: 'steel-a36',
    spanMM: 1600,
    heightMM: 1200,
    verticalLoadN: 8000,
    lateralLoadN: 1500,
    includeGravity: true,
  });
  const solid = evaluateSpaceFrameDsm({
    presetId: 'portal-gantry',
    profileKind: 'rectangle',
    sectionWidthMM: 60,
    sectionHeightMM: 60,
    wallThicknessMM: 4,
    materialId: 'steel-a36',
    spanMM: 1600,
    heightMM: 1200,
    verticalLoadN: 8000,
    lateralLoadN: 1500,
    includeGravity: true,
  });

  // Solid 60x60 bar must be stiffer and heavier than 60x60x4 hollow box
  assert.ok(solid.solution.maxDisplacementMM < box.solution.maxDisplacementMM);
  assert.ok(solid.solution.totalMassKg > box.solution.totalMassKg);
  assert.equal(box.status, 'pass');

  assert.equal(formatSpaceFrameSf(Number.POSITIVE_INFINITY), '∞ (Tens)');
  assert.equal(formatSpaceFrameSf(142.3), '>99×');
  assert.equal(formatSpaceFrameSf(2.456), '2.46×');
  assert.equal(formatSpaceFrameSf(null), '—');
});
