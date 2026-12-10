import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeCncMachinability } from '../src/index.ts';
import { evaluateCadPart, outputOf } from '@barocss/cad';

test('CNC FBM Single-Setup 3-Axis Plate: recognizes closed pocket, through-hole & blind hole, flags 4 sharp corners, plans 1 +Z setup', () => {
  // 60 x 40 x 16 plate with:
  // - closed top rectangular pocket (x in [-24, -4], y in [-12, 12], depth 6 mm from z=16 down to z=10)
  // - vertical through-hole at (12, 8), R=4 (Ø8, depth 16)
  // - vertical blind hole at (12, -8), R=2 (Ø4, from z=16 down to z=4 => depth 12)
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'skBase', kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] },
      { id: 'base', kind: 'extrude', sketch: 'skBase', height: 16 },

      {
        id: 'skPocket',
        kind: 'sketch',
        profile: 'rectangle',
        plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        min: [-24, -12],
        max: [-4, 12],
      },
      { id: 'pocketTool', kind: 'extrude', sketch: 'skPocket', height: 10 },
      { id: 'withPocket', kind: 'difference', target: 'base', tool: 'pocketTool' },

      {
        id: 'skThru',
        kind: 'sketch',
        profile: 'circle',
        plane: { origin: [0, 0, -2], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        center: [12, 8],
        radius: 4,
      },
      { id: 'thruTool', kind: 'extrude', sketch: 'skThru', height: 22 },
      { id: 'withThru', kind: 'difference', target: 'withPocket', tool: 'thruTool' },

      {
        id: 'skBlind',
        kind: 'sketch',
        profile: 'circle',
        plane: { origin: [0, 0, 4], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        center: [12, -8],
        radius: 2,
      },
      { id: 'blindTool', kind: 'extrude', sketch: 'skBlind', height: 16 },
      { id: 'part', kind: 'difference', target: 'withThru', tool: 'blindTool' },
    ],
  });

  const brep = outputOf(snap, 'part').brep;
  const report = analyzeCncMachinability(brep, { minToolRadiusMM: 2.0, maxHoleAspectRatio: 5.0 });

  const pockets = report.features.filter((f) => f.kind === 'closed-pocket');
  const thruHoles = report.features.filter((f) => f.kind === 'through-hole');
  const blindHoles = report.features.filter((f) => f.kind === 'blind-hole');

  assert.equal(pockets.length, 1, `expected 1 closed pocket, got ${pockets.length}`);
  assert.ok(Math.abs(pockets[0].depthMM - 6) < 0.1, `expected pocket depth 6 mm, got ${pockets[0].depthMM}`);
  assert.equal(pockets[0].sharpInternalCornerCount, 4, `rectangular pocket must have 4 sharp internal corners`);

  assert.equal(thruHoles.length, 1, `expected 1 through-hole, got ${thruHoles.length}`);
  assert.ok(Math.abs((thruHoles[0].diameterMM ?? 0) - 8) < 0.1);
  assert.equal(thruHoles[0].accessibleDirections.length, 2);

  assert.equal(blindHoles.length, 1, `expected 1 blind hole, got ${blindHoles.length}`);
  assert.ok(Math.abs((blindHoles[0].diameterMM ?? 0) - 4) < 0.1);
  assert.ok(Math.abs(blindHoles[0].depthMM - 12) < 0.1);
  assert.equal(blindHoles[0].accessibleDirections.length, 1);

  // Greedy Set-Cover collapses all 3 features into ONE +Z top-down 3-axis setup!
  assert.equal(report.setupCount, 1);
  assert.equal(report.machineClass, '3-axis-single-setup');
  assert.equal(report.setups[0].label, '+Z (Top)');
  assert.equal(report.setups[0].featureIds.length, 3);

  // Sharp internal corner DFM warning emitted
  assert.ok(report.issues.some((i) => i.code === 'SHARP_INTERNAL_CORNER'));
  assert.ok(report.buyToFlyRatio > 1.05 && report.removedVolumeMM3 > 3000);
});

test('CNC FBM Multi-Setup & Deep-Hole L/D Audit: top pocket + deep horizontal cross-bore requires 2 orthogonal setups and flags DEEP_HOLE_LD', () => {
  // 50 x 40 x 30 block with top pocket (+Z) AND deep horizontal Ø4 through-bore along X (L=50 => L/D = 12.5!)
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'skBase', kind: 'sketch', profile: 'rectangle', min: [-25, -20], max: [25, 20] },
      { id: 'base', kind: 'extrude', sketch: 'skBase', height: 30 },

      {
        id: 'skPocket',
        kind: 'sketch',
        profile: 'rectangle',
        plane: { origin: [0, 0, 22], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        min: [-12, -10],
        max: [12, 10],
      },
      { id: 'pocketTool', kind: 'extrude', sketch: 'skPocket', height: 12 },
      { id: 'withPocket', kind: 'difference', target: 'base', tool: 'pocketTool' },

      {
        id: 'skSideBore',
        kind: 'sketch',
        profile: 'circle',
        plane: { origin: [-30, 0, 10], normal: [1, 0, 0], xAxis: [0, 1, 0] },
        center: [0, 0],
        radius: 2,
      },
      { id: 'sideBore', kind: 'extrude', sketch: 'skSideBore', height: 60 },
      { id: 'part', kind: 'difference', target: 'withPocket', tool: 'sideBore' },
    ],
  });

  const brep = outputOf(snap, 'part').brep;
  const report = analyzeCncMachinability(brep, { maxHoleAspectRatio: 5.0 });

  assert.equal(report.setupCount, 2, `expected 2 orthogonal setups (+Z and +X), got ${report.setupCount}`);
  assert.equal(report.machineClass, '3-axis-multi-setup');
  assert.ok(report.issues.some((i) => i.code === 'DEEP_HOLE_LD'), 'must flag deep hole L/D = 12.5 > 5.0');

  const deepHole = report.features.find((f) => f.kind === 'through-hole');
  assert.ok(deepHole);
  assert.ok(Math.abs((deepHole.aspectRatioLD ?? 0) - 12.5) < 0.2);
});
