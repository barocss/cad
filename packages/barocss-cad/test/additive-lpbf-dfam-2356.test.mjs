import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  LPBF_METAL_ALLOYS,
  analyzeLpbfProcessWindow,
  analyzeMeshOverhangAndSupports,
  rankBuildOrientations,
} from '../dist/index.js';

function buildBoxMesh(x0, x1, y0, y1, z0, z1) {
  const positions = [
    x0, y0, z0,  x1, y0, z0,  x1, y1, z0,  x0, y1, z0,
    x0, y0, z1,  x1, y0, z1,  x1, y1, z1,  x0, y1, z1,
  ];
  const indices = [
    0, 2, 1, 0, 3, 2, // bottom (-Z)
    4, 5, 6, 4, 6, 7, // top (+Z)
    0, 1, 5, 0, 5, 4, // -Y
    2, 3, 7, 2, 7, 6, // +Y
    1, 2, 6, 1, 6, 5, // +X
    3, 0, 4, 3, 4, 7, // -X
  ];
  return { positions, indices };
}

function buildInvertedTBracketMesh() {
  // Base vertical stem [0..10] x [0..10] x [0..30] + wide top flange [0..40] x [0..10] x [30..35]
  // Printing upright (+Z) creates a huge horizontal overhang under the flange (z=30)!
  // Flipping upside-down (-Z) puts the wide flange directly on the build plate -> ZERO overhangs!
  const stem = buildBoxMesh(0, 10, 0, 10, 0, 30);
  const flange = buildBoxMesh(0, 40, 0, 10, 30, 35);
  const positions = [...stem.positions, ...flange.positions];
  const offset = stem.positions.length / 3;
  const indices = [...stem.indices, ...flange.indices.map((i) => i + offset)];
  return { positions, indices };
}

describe('Wave 17 Item 3 (#2356) — LPBF Metal Additive DfAM, Rosenthal Melt-Pool & Overhang Estimator', () => {
  it('evaluates LPBF volumetric energy density, exact Rosenthal 3D melt-pool geometry, and defect regime boundaries', () => {
    assert.ok(LPBF_METAL_ALLOYS.ti6al4v.meltingTempC > 1600);

    // 1. Optimal Ti-6Al-4V LPBF parameter set: P=250 W, v=1100 mm/s, h=0.11 mm, t=0.03 mm -> Ev ~= 68.9 J/mm^3
    const opt = analyzeLpbfProcessWindow({
      alloy: 'ti6al4v',
      laserPowerW: 250,
      scanSpeedMMPerSec: 1100,
      hatchSpacingMM: 0.11,
      layerThicknessMM: 0.03,
    });
    const expectedEv = 250 / (1100 * 0.11 * 0.03);
    assert.ok(Math.abs(opt.volumetricEnergyDensityJPerMM3 - expectedEv) < 1e-9);
    assert.equal(opt.defectRegime, 'optimal-conduction');
    assert.equal(opt.withinRecommendedWindow, true);
    assert.ok(opt.meltPoolWidthUM > 120 && opt.meltPoolWidthUM < 320);
    assert.ok(opt.meltPoolDepthUM > 60 && opt.meltPoolDepthUM < 160);
    assert.ok(opt.lackOfFusionIndex <= 1.0);
    assert.ok(opt.buildRateCm3PerHour > 10);

    // 2. Too fast / too low power triggers lack-of-fusion
    const lof = analyzeLpbfProcessWindow({
      alloy: 'ti6al4v',
      laserPowerW: 120,
      scanSpeedMMPerSec: 1800,
      hatchSpacingMM: 0.14,
      layerThicknessMM: 0.04,
    });
    assert.equal(lof.defectRegime, 'lack-of-fusion');
    assert.ok(lof.meltPoolDepthUM < opt.meltPoolDepthUM);

    // 3. Excessive power / slow scan triggers keyhole-risk
    const key = analyzeLpbfProcessWindow({
      alloy: 'ti6al4v',
      laserPowerW: 400,
      scanSpeedMMPerSec: 400,
      hatchSpacingMM: 0.10,
      layerThicknessMM: 0.03,
    });
    assert.equal(key.defectRegime, 'keyhole-risk');
    assert.ok(key.meltPoolDepthUM > opt.meltPoolDepthUM * 1.4);
  });

  it('detects 3D overhang areas, estimates support volume, and ranks upside-down orientation ahead of cantilevered overhang', () => {
    const tMesh = buildInvertedTBracketMesh();

    // Upright (+Z): flange bottom face at z=30 (area = 40*10 = 400 mm^2) is a severe horizontal overhang!
    const upright = analyzeMeshOverhangAndSupports(tMesh.positions, tMesh.indices, {
      buildDirection: [0, 0, 1],
      criticalOverhangAngleDeg: 45,
      supportFillFraction: 0.15,
    });
    assert.ok(Math.abs(upright.buildHeightMM - 35) < 1e-9);
    assert.ok(upright.overhangAreaMM2 >= 399 && upright.overhangAreaMM2 <= 401);
    assert.ok(Math.abs(upright.grossSupportEnvelopeMM3 - 400 * 30) < 1e-6);
    assert.ok(Math.abs(upright.estimatedSupportVolumeMM3 - 400 * 30 * 0.15) < 1e-6);

    // Upside-down (-Z): flange rests on build plate -> stem bottom at z=0 is now facing +buildDir (top) -> only stem inner junction or zero overhang!
    const ranked = rankBuildOrientations(
      tMesh.positions,
      tMesh.indices,
      [[0, 0, 1], [0, 0, -1], [1, 0, 0]],
    );
    assert.equal(ranked.length, 3);
    assert.equal(ranked[0].rank, 1);
    // Upside-down (-Z) beats upright (+Z) decisively due to vastly lower support volume
    const rankUp = ranked.find((r) => r.analysis.buildDirection[2] > 0.9);
    const rankDown = ranked.find((r) => r.analysis.buildDirection[2] < -0.9);
    assert.ok((rankDown?.analysis.estimatedSupportVolumeMM3 ?? 0) < (rankUp?.analysis.estimatedSupportVolumeMM3 ?? 0) * 0.25);
    assert.ok((rankDown?.rank ?? 3) < (rankUp?.rank ?? 1));
  });
});
