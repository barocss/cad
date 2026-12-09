import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeStressTensor3D,
  decodeStrainGaugeRosette,
} from '../dist/index.js';

describe('Wave 16 Item 2 (#2349) — 3D Stress Tensor, Failure Theories & Strain-Gauge Rosette Decoder', () => {
  it('computes exact 3D principal stresses, eigenvectors, invariants, Lode angle, and ductile/brittle safety factors', () => {
    // 1. Construct a rotated 3D stress tensor from known principal stresses [200, 60, -100] MPa
    // Rotate by 35 deg around Z and 25 deg around X so all 6 components are non-zero!
    const p1 = 200, p2 = 60, p3 = -100;
    const c1 = Math.cos((35 * Math.PI) / 180), s1 = Math.sin((35 * Math.PI) / 180);
    const c2 = Math.cos((25 * Math.PI) / 180), s2 = Math.sin((25 * Math.PI) / 180);
    // R = Rz * Rx
    const R = [
      [c1, -s1 * c2, s1 * s2],
      [s1, c1 * c2, -c1 * s2],
      [0, s2, c2],
    ];
    const D = [p1, p2, p3];
    const S = Array.from({ length: 3 }, (_, i) =>
      Array.from({ length: 3 }, (__, j) =>
        R[i][0] * D[0] * R[j][0] + R[i][1] * D[1] * R[j][1] + R[i][2] * D[2] * R[j][2],
      ),
    );

    const res = analyzeStressTensor3D(
      { sx: S[0][0], sy: S[1][1], sz: S[2][2], txy: S[0][1], tyz: S[1][2], tzx: S[0][2] },
      { yieldStrengthMPa: 350, ultimateTensileMPa: 250, ultimateCompressiveMPa: 750 },
    );

    // Recovered principal stresses match [200, 60, -100] to machine precision
    assert.ok(Math.abs(res.principalStresses[0] - 200) < 1e-9);
    assert.ok(Math.abs(res.principalStresses[1] - 60) < 1e-9);
    assert.ok(Math.abs(res.principalStresses[2] - -100) < 1e-9);

    // Eigenvectors are orthonormal
    const [v1, v2, v3] = res.principalDirections;
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    assert.ok(Math.abs(dot(v1, v1) - 1) < 1e-12);
    assert.ok(Math.abs(dot(v1, v2)) < 1e-12);
    assert.ok(Math.abs(dot(v2, v3)) < 1e-12);

    // Tresca is strictly more conservative than von Mises
    assert.ok((res.trescaSafetyFactor ?? 0) < (res.vonMisesSafetyFactor ?? 0));
    // Brittle Mohr-Coulomb is strictly more conservative than Rankine & Modified Mohr in 4th quadrant
    assert.ok((res.brittleMohrCoulombSafetyFactor ?? 0) < (res.rankineSafetyFactor ?? 0));
    assert.ok((res.modifiedMohrSafetyFactor ?? 0) >= (res.brittleMohrCoulombSafetyFactor ?? 0));

    // 2. Canonical stress states: uniaxial tension -> triaxiality = +1/3, Lode = +30 deg; pure shear -> triaxiality = 0, Lode = 0 deg
    const uniaxial = analyzeStressTensor3D({ sx: 150, sy: 0, sz: 0, txy: 0, tyz: 0, tzx: 0 });
    assert.ok(Math.abs(uniaxial.triaxiality - 1 / 3) < 1e-12);
    assert.ok(Math.abs(uniaxial.lodeAngleDeg - 30) < 1e-9);

    const pureShear = analyzeStressTensor3D({ sx: 0, sy: 0, sz: 0, txy: 100, tyz: 0, tzx: 0 });
    assert.ok(Math.abs(pureShear.triaxiality) < 1e-12);
    assert.ok(Math.abs(pureShear.lodeAngleDeg) < 1e-9);
    assert.ok(Math.abs(pureShear.vonMisesStressMPa - Math.sqrt(3) * 100) < 1e-9);
  });

  it('decodes identical plane-stress states from both 45-degree rectangular and 60-degree delta strain rosettes', () => {
    // True strain state: epsX = 600e-6, epsY = -150e-6, gammaXY = 400e-6 on steel (E=200000, nu=0.3)
    const epsX = 600;
    const epsY = -150;
    const gammaXY = 400;
    const gaugeAt = (deg) => {
      const th = (deg * Math.PI) / 180;
      const c = Math.cos(th), s = Math.sin(th);
      return epsX * c * c + epsY * s * s + gammaXY * s * c;
    };

    const rect45 = decodeStrainGaugeRosette({
      rosetteType: 'rectangular-45',
      epsA: gaugeAt(0),
      epsB: gaugeAt(45),
      epsC: gaugeAt(90),
      unit: 'microstrain',
      elasticModulusMPa: 200000,
      poissonsRatio: 0.30,
    });

    const delta60 = decodeStrainGaugeRosette({
      rosetteType: 'delta-60',
      epsA: gaugeAt(0),
      epsB: gaugeAt(60),
      epsC: gaugeAt(120),
      unit: 'microstrain',
      elasticModulusMPa: 200000,
      poissonsRatio: 0.30,
    });

    assert.ok(Math.abs(rect45.epsX - 600e-6) < 1e-12);
    assert.ok(Math.abs(rect45.epsY - -150e-6) < 1e-12);
    assert.ok(Math.abs(rect45.gammaXY - 400e-6) < 1e-12);

    // 45-deg rectangular and 60-deg delta must recover identical principal strains, angle, and stresses!
    assert.ok(Math.abs(rect45.principalStrain1 - delta60.principalStrain1) < 1e-12);
    assert.ok(Math.abs(rect45.principalStrain2 - delta60.principalStrain2) < 1e-12);
    assert.ok(Math.abs(rect45.principalAngleDeg - delta60.principalAngleDeg) < 1e-9);
    assert.ok(Math.abs(rect45.principalStress1MPa - delta60.principalStress1MPa) < 1e-9);
    assert.ok(Math.abs(rect45.vonMisesStressMPa - delta60.vonMisesStressMPa) < 1e-9);
    assert.ok(rect45.outOfPlaneStrain3 < 0, 'positive in-plane dilation produces negative through-thickness Poisson contraction');
  });
});
