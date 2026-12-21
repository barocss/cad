import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTwistLawSweepSolid,
  brepMassProperties,
  brepSurfaceArea,
  analyzeSurfaceCurvature,
} from '../dist/index.js';

function makeTwisted(deg, stationCount = 4) {
  const spine = {
    kind: 'curve',
    id: 's',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[0, 0, 0], [0, 0, 40]],
    weights: [1, 1],
  };
  return buildTwistLawSweepSolid({
    id: `tw_${deg}_${stationCount}`,
    spineCurve: spine,
    profile: { kind: 'rectangle', widthMM: 10, heightMM: 10 },
    twistLaw: { kind: 'linear', startAngleDeg: 0, endAngleDeg: deg },
    stationCount,
  }).brep;
}

describe('Wave 20 (#4998): Non-planar degree 1x1 bilinear saddle mass properties & surface kind', () => {
  const cases = [
    { deg: 90, stationCount: 4 },
    { deg: 180, stationCount: 4 },
    { deg: 180, stationCount: 20 },
    { deg: 45, stationCount: 8 },
  ];

  for (const { deg, stationCount } of cases) {
    it(`chiral parity & exact bilinear volume oracle for ±${deg}° (stationCount=${stationCount})`, () => {
      const dTheta = ((deg * Math.PI) / 180) / (stationCount - 1);
      const exactVol = 4000 * (1 - (1 - Math.cos(dTheta)) / 3);

      const bPos = makeTwisted(+deg, stationCount);
      const bNeg = makeTwisted(-deg, stationCount);
      const mpPos = brepMassProperties(bPos, 1);
      const mpNeg = brepMassProperties(bNeg, 1);

      assert.equal(mpPos.method, 'quadrature');
      assert.equal(mpNeg.method, 'quadrature');
      assert.ok(
        Math.abs(mpPos.volume - mpNeg.volume) <= 1e-9 * exactVol,
        `Chiral mismatch for ±${deg}°: +${mpPos.volume} vs -${mpNeg.volume}`,
      );
      assert.ok(
        Math.abs(mpPos.volume - exactVol) <= 1e-9 * exactVol,
        `Volume oracle mismatch for +${deg}°: got ${mpPos.volume}, expected ${exactVol}`,
      );

      const areaPos = brepSurfaceArea(bPos);
      const areaNeg = brepSurfaceArea(bNeg);
      assert.ok(
        Math.abs(areaPos - areaNeg) <= 1e-9 * areaPos,
        `Surface area chiral mismatch for ±${deg}°: ${areaPos} vs ${areaNeg}`,
      );
    });
  }

  it('analyzeSurfaceCurvature classifies non-planar degree 1x1 bilinear saddle walls as nurbs (not plane)', () => {
    const bPos = makeTwisted(90, 4);
    const sideFace = bPos.faces.find(f => f.surface.kind === 'surface' && f.surface.degreeU === 1 && f.surface.degreeV === 1 && f.id.includes('side'))
      ?? bPos.faces.find(f => {
        const diag = analyzeSurfaceCurvature(bPos, f.id);
        return diag.minGaussianCurvaturePerMM2 < -1e-6;
      });
    assert.ok(sideFace, 'expected at least one saddle side face');
    const diag = analyzeSurfaceCurvature(bPos, sideFace.id);
    assert.equal(diag.surfaceKind, 'nurbs');
    assert.ok(diag.minGaussianCurvaturePerMM2 < -1e-6);
  });
});
