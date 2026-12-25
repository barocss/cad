import test from 'node:test';
import assert from 'node:assert/strict';

import {
  solveSpaceFrame3D,
  beamSectionRectangle,
  beamSectionHollowTube,
  beamSectionHollowBox,
} from '../src/index.ts';

const STEEL = {
  name: 'A36 Steel',
  youngsModulusMPa: 200_000,
  poissonRatio: 0.3,
  yieldStrengthMPa: 250,
  densityGPerCm3: 7.85,
};

test('3D Space Frame DSM: cantilever under biaxial bending + torsion matches exact Euler-Bernoulli & Saint-Venant closed-form solutions', () => {
  const L = 1000;
  const sec = beamSectionRectangle(20, 40); // widthZ=20, heightY=40 => Iz = 20*40^3/12, Iy = 40*20^3/12
  const G = STEEL.youngsModulusMPa / (2 * (1 + STEEL.poissonRatio));
  const Fy = -1000;
  const Fz = 500;
  const Tx = 100_000;

  const sol = solveSpaceFrame3D({
    nodes: [
      { id: 'wall', position: [0, 0, 0], support: { tx: true, ty: true, tz: true, rx: true, ry: true, rz: true } },
      { id: 'tip', position: [L, 0, 0], forceN: [0, Fy, Fz], momentNmm: [Tx, 0, 0] },
    ],
    members: [
      { id: 'beam', startNode: 'wall', endNode: 'tip', section: sec, material: STEEL, upHint: [0, 1, 0] },
    ],
  });

  const tip = sol.nodes.find((n) => n.id === 'tip');
  const wall = sol.nodes.find((n) => n.id === 'wall');
  const m = sol.members[0];

  const expectedDy = (Fy * L ** 3) / (3 * STEEL.youngsModulusMPa * sec.izMM4);
  const expectedDz = (Fz * L ** 3) / (3 * STEEL.youngsModulusMPa * sec.iyMM4);
  const expectedRz = (Fy * L ** 2) / (2 * STEEL.youngsModulusMPa * sec.izMM4);
  const expectedRy = -(Fz * L ** 2) / (2 * STEEL.youngsModulusMPa * sec.iyMM4);
  const expectedRx = (Tx * L) / (G * sec.torsionJMM4);

  assert.ok(Math.abs(tip.displacementMM[1] - expectedDy) < 1e-6, `dy=${tip.displacementMM[1]} vs ${expectedDy}`);
  assert.ok(Math.abs(tip.displacementMM[2] - expectedDz) < 1e-6, `dz=${tip.displacementMM[2]} vs ${expectedDz}`);
  assert.ok(Math.abs(tip.rotationRad[2] - expectedRz) < 1e-8);
  assert.ok(Math.abs(tip.rotationRad[1] - expectedRy) < 1e-8);
  assert.ok(Math.abs(tip.rotationRad[0] - expectedRx) < 1e-8);

  // Exact wall support reactions & zero global equilibrium residual
  assert.ok(Math.abs(wall.reactionForceN[1] - -Fy) < 1e-6);
  assert.ok(Math.abs(wall.reactionForceN[2] - -Fz) < 1e-6);
  assert.ok(Math.abs(wall.reactionMomentNmm[0] - -Tx) < 1e-4);
  assert.ok(Math.abs(m.maxMomentZ_Nmm - Math.abs(Fy * L)) < 1e-3);
  assert.ok(Math.abs(m.maxMomentY_Nmm - Math.abs(Fz * L)) < 1e-3);
  assert.ok(sol.maxForceEquilibriumErrorN < 1e-8);
  assert.ok(m.yieldSafetyFactor !== null && m.yieldSafetyFactor > 0.5);
});

test('3D Pin-Jointed Tripod Space Truss & Portal Frame: exact axial compression, Euler buckling safety factor & gravity mass', () => {
  // Symmetric 3-leg tripod supporting -15,000 N vertical load at apex (0, 0, 800)
  const R = 600;
  const H = 800;
  const L = Math.hypot(R, H); // exact 1000 mm leg length!
  const tube = beamSectionHollowTube(24, 2);

  const tripod = solveSpaceFrame3D({
    nodes: [
      { id: 'b0', position: [R, 0, 0], support: { tx: true, ty: true, tz: true } },
      { id: 'b1', position: [-R * 0.5, R * Math.sqrt(3) * 0.5, 0], support: { tx: true, ty: true, tz: true } },
      { id: 'b2', position: [-R * 0.5, -R * Math.sqrt(3) * 0.5, 0], support: { tx: true, ty: true, tz: true } },
      { id: 'apex', position: [0, 0, H], forceN: [0, 0, -15_000] },
    ],
    members: [
      { id: 'leg0', startNode: 'b0', endNode: 'apex', section: tube, material: STEEL, elementType: 'truss' },
      { id: 'leg1', startNode: 'b1', endNode: 'apex', section: tube, material: STEEL, elementType: 'truss' },
      { id: 'leg2', startNode: 'b2', endNode: 'apex', section: tube, material: STEEL, elementType: 'truss' },
    ],
  });

  // Vertical component per leg = 5000 N => axial compression N = -5000 * (L / H) = -6250 N!
  const expectedAxial = -5000 * (L / H);
  const expectedPcr = (Math.PI * Math.PI * STEEL.youngsModulusMPa * tube.iyMM4) / (L * L);
  for (const leg of tripod.members) {
    assert.ok(Math.abs(leg.axialForceN - expectedAxial) < 1e-4, `leg axial=${leg.axialForceN} vs ${expectedAxial}`);
    assert.ok(Math.abs(leg.eulerCriticalLoadN - expectedPcr) < 1e-2);
    assert.ok(Math.abs(leg.bucklingSafetyFactor - expectedPcr / Math.abs(expectedAxial)) < 1e-4);
  }
  assert.ok(tripod.maxForceEquilibriumErrorN < 1e-8);

  // Rigid Portal Frame (hollow 40x40x3 SHS steel) under gravity + 2000 N lateral wind load
  const boxSec = beamSectionHollowBox(40, 40, 3);
  const portal = solveSpaceFrame3D({
    nodes: [
      { id: 'fl', position: [0, 0, 0], support: { tx: true, ty: true, tz: true, rx: true, ry: true, rz: true } },
      { id: 'fr', position: [1200, 0, 0], support: { tx: true, ty: true, tz: true, rx: true, ry: true, rz: true } },
      { id: 'tl', position: [0, 0, 1000], forceN: [2000, 0, 0] },
      { id: 'tr', position: [1200, 0, 1000] },
    ],
    members: [
      { id: 'colL', startNode: 'fl', endNode: 'tl', section: boxSec, material: STEEL },
      { id: 'colR', startNode: 'fr', endNode: 'tr', section: boxSec, material: STEEL },
      { id: 'beamTop', startNode: 'tl', endNode: 'tr', section: boxSec, material: STEEL },
    ],
    gravityMPerS2: [0, 0, -9.81],
  });
  assert.ok(portal.maxForceEquilibriumErrorN < 1e-6);
  assert.ok(portal.maxDisplacementMM > 0.1 && portal.maxDisplacementMM < 20);
  // Total steel length = 3200 mm, area = 40*40 - 34*34 = 444 mm^2 => mass = 444*3200*7.85/1e6 = 11.153 kg
  assert.ok(Math.abs(portal.totalMassKg - (444 * 3200 * 7.85) / 1e6) < 1e-3);
});

test('3D Space Frame DSM (#5197): rejects unbraced truss mechanisms & preserves circular-tube rotational invariance and station-by-station bending stress', () => {
  const tube = beamSectionHollowTube(60, 4);

  // 1. Unbraced planar XY truss loaded out-of-plane (+Z) must throw singular mechanism error (never auto-weld in mid-air!)
  assert.throws(
    () =>
      solveSpaceFrame3D({
        nodes: [
          { id: 'A', position: [0, 0, 0], support: { tx: true, ty: true, tz: true } },
          { id: 'B', position: [1000, 0, 0], support: { tx: true, ty: true, tz: true } },
          { id: 'C', position: [500, 500, 0], forceN: [0, 0, 10000] },
        ],
        members: [
          { id: 'm1', startNode: 'A', endNode: 'C', section: tube, material: STEEL, elementType: 'truss' },
          { id: 'm2', startNode: 'B', endNode: 'C', section: tube, material: STEEL, elementType: 'truss' },
        ],
      }),
    /singular stiffness matrix|mechanism/i,
  );

  // 2. External nodal moment applied to a pure-truss pin joint must throw rotational mechanism error
  assert.throws(
    () =>
      solveSpaceFrame3D({
        nodes: [
          { id: 'b0', position: [600, 0, 0], support: { tx: true, ty: true, tz: true } },
          { id: 'b1', position: [-300, 519.615, 0], support: { tx: true, ty: true, tz: true } },
          { id: 'b2', position: [-300, -519.615, 0], support: { tx: true, ty: true, tz: true } },
          { id: 'apex', position: [0, 0, 800], momentNmm: [0, 0, 50000] },
        ],
        members: [
          { id: 'l0', startNode: 'b0', endNode: 'apex', section: tube, material: STEEL, elementType: 'truss' },
          { id: 'l1', startNode: 'b1', endNode: 'apex', section: tube, material: STEEL, elementType: 'truss' },
          { id: 'l2', startNode: 'b2', endNode: 'apex', section: tube, material: STEEL, elementType: 'truss' },
        ],
      }),
    /singular stiffness matrix|mechanism/i,
  );

  // 3. Axisymmetric circular hollow tube rotational invariance: 1000 N along +Y vs 45 deg ([0, 707.1, 707.1])
  const cant0 = solveSpaceFrame3D({
    nodes: [
      { id: 'w', position: [0, 0, 0], support: { tx: true, ty: true, tz: true, rx: true, ry: true, rz: true } },
      { id: 't', position: [1000, 0, 0], forceN: [0, 1000, 0] },
    ],
    members: [{ id: 'b', startNode: 'w', endNode: 't', section: tube, material: STEEL, upHint: [0, 1, 0] }],
  });
  const f45 = 1000 / Math.SQRT2;
  const cant45 = solveSpaceFrame3D({
    nodes: [
      { id: 'w', position: [0, 0, 0], support: { tx: true, ty: true, tz: true, rx: true, ry: true, rz: true } },
      { id: 't', position: [1000, 0, 0], forceN: [0, f45, f45] },
    ],
    members: [{ id: 'b', startNode: 'w', endNode: 't', section: tube, material: STEEL, upHint: [0, 1, 0] }],
  });
  const expectedTubeStress = (1000 * 1000) / tube.syMM3;
  assert.ok(Math.abs(cant0.maxVonMisesMPa - expectedTubeStress) < 1e-6);
  assert.ok(
    Math.abs(cant45.maxVonMisesMPa - cant0.maxVonMisesMPa) < 1e-6,
    `45-deg tube stress=${cant45.maxVonMisesMPa} vs 0-deg=${cant0.maxVonMisesMPa}`,
  );

  // 4. Opposite-end orthogonal moments on a simply-supported square beam must NOT double-count (1.0x, not 2.0x!)
  const rect = beamSectionRectangle(40, 40); // Sy = Sz = 40^3/6 = 10666.67 mm^3 -> 1e6 / S = 93.75 MPa
  const oppEnds = solveSpaceFrame3D({
    nodes: [
      { id: 'n0', position: [0, 0, 0], support: { tx: true, ty: true, tz: true, rx: true }, momentNmm: [0, 1e6, 0] },
      { id: 'n1', position: [1000, 0, 0], support: { ty: true, tz: true }, momentNmm: [0, 0, 1e6] },
    ],
    members: [{ id: 'b', startNode: 'n0', endNode: 'n1', section: rect, material: STEEL, upHint: [0, 1, 0] }],
  });
  assert.ok(
    Math.abs(oppEnds.members[0].bendingStressMPa - 93.75) < 1e-6,
    `expected 93.75 MPa (no opposite-end double-count), got ${oppEnds.members[0].bendingStressMPa}`,
  );

  // 5. Tilted off-axis 2-bar 3D truss mechanism lying in x + y + z = 0:
  // All global diagonal entries K[tx,tx], K[ty,ty], K[tz,tz] are positive (~1e5 N/mm), so only
  // scaled partial pivoting with a relative pivot threshold catches the out-of-plane mechanism!
  const tiltedTube = beamSectionHollowTube(50, 4);
  assert.throws(
    () =>
      solveSpaceFrame3D({
        nodes: [
          { id: 'n1', position: [0, 0, 0], support: { tx: true, ty: true, tz: true } },
          { id: 'n2', position: [1000, -1000, 0], support: { tx: true, ty: true, tz: true } },
          { id: 'n3', position: [300, 200, -500], forceN: [100, 100, 100] },
        ],
        members: [
          { id: 't1', startNode: 'n1', endNode: 'n3', section: tiltedTube, material: STEEL, elementType: 'truss' },
          { id: 't2', startNode: 'n2', endNode: 'n3', section: tiltedTube, material: STEEL, elementType: 'truss' },
        ],
      }),
    /singular|mechanism/i,
  );
});
