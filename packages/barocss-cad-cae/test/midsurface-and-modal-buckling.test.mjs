import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanAnalytic, evaluateCadPart, outputOf, transformBrep } from '@barocss/cad';
import {
  FEA_MATERIALS,
  generateHexBoxFeaMesh,
  generateTetBoxFeaMesh,
  analyzeMidsurface,
  solveStructuralModal,
  solveLinearBuckling,
} from '../dist/index.js';

function makeLBracketBrep() {
  // Base plate: x in [0, 50], y in [0, 40], z in [0, 4]
  // Vertical wall at x = 0: x in [0, 4], y in [0, 40], z in [0, 36]
  const out = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
      { id: 'b1', kind: 'extrude', sketch: 's1', height: 4 },
      { id: 's2', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [4, 40] },
      { id: 'b2', kind: 'extrude', sketch: 's2', height: 36 },
      { id: 'l_bracket', kind: 'union', target: 'b1', tool: 'b2' },
    ],
  });
  return out.outputs[0].brep;
}

function makeTStiffenerBrep() {
  // Horizontal base plate: x in [-40, 40], y in [0, 50], z in [0, 4]
  // Vertical central rib: x in [-2, 2], y in [0, 50], z in [0, 30]
  const out = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [-40, 0], max: [40, 50] },
      { id: 'base', kind: 'extrude', sketch: 's1', height: 4 },
      { id: 's2', kind: 'sketch', profile: 'rectangle', min: [-2, 0], max: [2, 50] },
      { id: 'rib', kind: 'extrude', sketch: 's2', height: 30 },
      { id: 't_stiffener', kind: 'union', target: 'base', tool: 'rib' },
    ],
  });
  return out.outputs[0].brep;
}

function makeXRibbedHousingBrep() {
  // Base plate: x in [-40, 40], y in [-40, 40], z in [0, 4]
  // X-rib along X: x in [-40, 40], y in [-2, 2], z in [0, 26]
  // Y-rib along Y: x in [-2, 2], y in [-40, 40], z in [0, 26]
  const out = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sb', kind: 'sketch', profile: 'rectangle', min: [-40, -40], max: [40, 40] },
      { id: 'base', kind: 'extrude', sketch: 'sb', height: 4 },
      { id: 'sx', kind: 'sketch', profile: 'rectangle', min: [-40, -2], max: [40, 2] },
      { id: 'rx', kind: 'extrude', sketch: 'sx', height: 26 },
      { id: 'sy', kind: 'sketch', profile: 'rectangle', min: [-2, -40], max: [2, 40] },
      { id: 'ry', kind: 'extrude', sketch: 'sy', height: 26 },
      { id: 'u1', kind: 'union', target: 'base', tool: 'rx' },
      { id: 'u2', kind: 'union', target: 'u1', tool: 'ry' },
    ],
  });
  return out.outputs[0].brep;
}

test('#24556 analyzeMidsurface detects exact walls and L, T, X joints with 3D joint line segments', () => {
  // 1. L-bracket: 2 thin walls (t=4 mm), 1 L-joint of length ~40 mm at x=2, z=2 along Y
  const lRes = analyzeMidsurface(makeLBracketBrep());
  assert.equal(lRes.summary.wallCount, 2, `expected 2 walls, got ${JSON.stringify(lRes.summary)}`);
  assert.equal(lRes.summary.lJointCount, 1);
  assert.equal(lRes.summary.tJointCount, 0);
  assert.equal(lRes.summary.xJointCount, 0);
  for (const w of lRes.walls) {
    assert.ok(Math.abs(w.thicknessMm - 4) < 1e-4, `expected 4 mm wall thickness, got ${w.thicknessMm}`);
  }
  const lJoint = lRes.joints[0];
  assert.equal(lJoint.kind, 'L');
  assert.ok(Math.abs(lJoint.angleDeg - 90) < 1e-2);
  assert.ok(lJoint.lengthMm >= 39.5 && lJoint.lengthMm <= 44.5, `L-joint length ${lJoint.lengthMm}`);

  // 2. T-stiffener: 2 thin walls (t=4 mm), 1 T-joint of length ~50 mm along Y at x=0, z=2
  const tRes = analyzeMidsurface(makeTStiffenerBrep());
  assert.equal(tRes.summary.wallCount, 2, `expected 2 walls, got ${JSON.stringify(tRes.summary)}`);
  assert.equal(tRes.summary.tJointCount, 1);
  assert.equal(tRes.summary.lJointCount, 0);
  assert.equal(tRes.summary.xJointCount, 0);
  const tJoint = tRes.joints[0];
  assert.equal(tJoint.kind, 'T');
  assert.ok(tJoint.throughWallId && tJoint.branchWallId && tJoint.throughWallId !== tJoint.branchWallId);
  assert.ok(Math.abs(tJoint.start[0]) < 1e-3 && Math.abs(tJoint.end[0]) < 1e-3, 'T-joint line must lie on x=0');
  assert.ok(Math.abs(tJoint.start[2] - 2) < 1e-3 && Math.abs(tJoint.end[2] - 2) < 1e-3, 'T-joint line must lie on z=2');
  assert.ok(tJoint.lengthMm >= 49.5 && tJoint.lengthMm <= 54.5, `T-joint length ${tJoint.lengthMm}`);

  // 3. X-ribbed housing: 3 thin walls (base + X-rib + Y-rib), 1 X-joint (vertical at x=0,y=0) + 2 T-joints (ribs meeting base)
  const xRes = analyzeMidsurface(makeXRibbedHousingBrep());
  assert.equal(xRes.summary.wallCount, 3, `expected 3 walls, got ${JSON.stringify(xRes.summary)}`);
  assert.equal(xRes.summary.xJointCount, 1, `expected 1 X-joint, got ${JSON.stringify(xRes.joints)}`);
  assert.equal(xRes.summary.tJointCount, 2, `expected 2 T-joints, got ${JSON.stringify(xRes.joints)}`);
  const xJoint = xRes.joints.find(j => j.kind === 'X');
  assert.ok(xJoint);
  assert.ok(Math.abs(xJoint.direction[2]) > 0.99, 'X-joint line must run vertically along Z');
  assert.ok(Math.abs(xJoint.start[0]) < 1e-3 && Math.abs(xJoint.start[1]) < 1e-3, 'X-joint must pass through (0, 0)');
  assert.ok(xJoint.lengthMm >= 21.5 && xJoint.lengthMm <= 27, `X-joint length ${xJoint.lengthMm}`);
});

test('#3371 solveStructuralModal matches analytical Euler-Bernoulli cantilever natural frequency oracle (< 5%)', () => {
  // Slender Aluminum 6061-T6 cantilever beam: L = 200 mm, b = 10 mm, h = 10 mm
  const L = 200;
  const b = 10;
  const h = 10;
  const mat = FEA_MATERIALS['aluminum-6061'];
  const E = mat.youngsModulusMPa; // N/mm^2
  const rho = mat.densityKgPerM3 * 1e-12; // tonne/mm^3
  const A = b * h;
  const I = (b * h * h * h) / 12;
  // Exact Euler-Bernoulli 1st cantilever bending frequency: f1 = (1.875104^2 / (2*pi*L^2)) * sqrt(E*I / (rho*A))
  const f1OracleHz = ((1.8751040687 ** 2) / (2 * Math.PI * L * L)) * Math.sqrt((E * I) / (rho * A));

  const box = generateHexBoxFeaMesh([[0, 0, 0], [L, b, h]], [12, 2, 2]);
  const fixed = box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex }));

  const res = solveStructuralModal({
    mesh: box.mesh,
    material: mat,
    fixedConstraints: fixed,
    modeCount: 4,
    hexFormulation: 'sri',
    massFormulation: 'consistent',
  });

  assert.equal(res.converged, true);
  assert.equal(res.modes.length, 4);
  const f1 = res.modes[0].frequencyHz;
  const f2 = res.modes[1].frequencyHz;
  const relErr = Math.abs(f1 - f1OracleHz) / f1OracleHz;
  assert.ok(
    relErr < 0.05,
    `1st cantilever frequency ${f1.toFixed(2)} Hz must match Euler-Bernoulli oracle ${f1OracleHz.toFixed(2)} Hz within 5% (err=${(relErr * 100).toFixed(2)}%)`,
  );
  // Square cross-section -> modes 1 & 2 are orthogonal bending modes with equal frequency
  assert.ok(Math.abs(f1 - f2) / f1 < 1e-4, `square beam f1=${f1} and f2=${f2} must match`);
  // Higher bending modes strictly above fundamental
  assert.ok(res.modes[2].frequencyHz > f1 * 3.0);
  // Total mass check: V = 20,000 mm^3 * 0.0027 g/mm^3 = 54.0 g
  assert.ok(Math.abs(res.totalMassGrams - 54.0) < 1e-6);

  // Tet4 mesh smoke check
  const tetBox = generateTetBoxFeaMesh([[0, 0, 0], [100, 10, 10]], [4, 1, 1]);
  const tetRes = solveStructuralModal({
    mesh: tetBox.mesh,
    material: 'steel-a36',
    fixedConstraints: tetBox.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
    modeCount: 2,
  });
  assert.equal(tetRes.converged, true);
  assert.ok(tetRes.modes[0].frequencyHz > 0 && Number.isFinite(tetRes.modes[0].frequencyHz));
});

test('#3371 solveLinearBuckling matches analytical Euler fixed-free column buckling oracle P_cr = pi^2*E*I/(4*L^2) (< 5%)', () => {
  // Slender fixed-free column: L = 200 mm, b = 10 mm, h = 10 mm
  const L = 200;
  const b = 10;
  const h = 10;
  const mat = FEA_MATERIALS['aluminum-6061'];
  const E = mat.youngsModulusMPa;
  const I = (b * h * h * h) / 12;
  // Exact Euler fixed-free critical buckling load: P_cr = pi^2 * E * I / (4 * L^2)
  const pCrOracleN = (Math.PI * Math.PI * E * I) / (4 * L * L);

  const box = generateHexBoxFeaMesh([[0, 0, 0], [L, b, h]], [12, 2, 2]);
  const fixed = box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex }));
  const tipNodes = box.boundaryNodes.maxX;
  const pRef = 1000; // 1000 N reference compressive axial load
  const loads1 = tipNodes.map(nodeIndex => ({
    nodeIndex,
    forceN: [-pRef / tipNodes.length, 0, 0],
  }));

  const res1 = solveLinearBuckling({
    mesh: box.mesh,
    material: mat,
    fixedConstraints: fixed,
    referenceLoads: loads1,
    modeCount: 3,
    hexFormulation: 'sri',
  });

  assert.equal(res1.converged, true);
  assert.ok(res1.modes.length >= 2);
  const pCrComputed = res1.criticalLoadFactor * pRef;
  const relErr = Math.abs(pCrComputed - pCrOracleN) / pCrOracleN;
  assert.ok(
    relErr < 0.05,
    `Computed P_cr=${pCrComputed.toFixed(1)} N must match Euler oracle ${pCrOracleN.toFixed(1)} N within 5% (err=${(relErr * 100).toFixed(2)}%)`,
  );

  // Linearity check: doubling P_ref must halve criticalLoadFactor exactly!
  const loads2 = tipNodes.map(nodeIndex => ({
    nodeIndex,
    forceN: [(-2 * pRef) / tipNodes.length, 0, 0],
  }));
  const res2 = solveLinearBuckling({
    mesh: box.mesh,
    material: mat,
    fixedConstraints: fixed,
    referenceLoads: loads2,
    modeCount: 2,
    hexFormulation: 'sri',
  });
  assert.ok(Math.abs(res2.criticalLoadFactor * 2 - res1.criticalLoadFactor) / res1.criticalLoadFactor < 1e-6);
});

test('#5175 analyzeMidsurface is SE(3) rotation-invariant, rejects narrow side edges, and extracts hollow cutout frames', () => {
  const makeBox = (min, max) => {
    const s = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [min[0], min[1]], max: [max[0], max[1]] },
        { id: 'b', kind: 'extrude', sketch: 'sk', height: max[2] - min[2] },
      ],
    });
    const b = outputOf(s, 'b').brep;
    return min[2] !== 0
      ? transformBrep(b, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, min[2]] })
      : b;
  };

  // 1) 100 x 10 x 2 mm strip at 0 deg, 45 deg around Z, and arbitrary 3D tilt + translation
  const strip0 = makeBox([0, 0, 0], [100, 10, 2]);
  const c45 = Math.SQRT1_2;
  const strip45 = transformBrep(strip0, { matrix: [c45, -c45, 0, c45, c45, 0, 0, 0, 1], offset: [0, 0, 0] });
  const c30 = Math.cos(Math.PI / 6), s30 = Math.sin(Math.PI / 6);
  // Rx(30) * Rz(45) + translation (50, -30, 20)
  const strip3D = transformBrep(strip45, {
    matrix: [1, 0, 0, 0, c30, -s30, 0, s30, c30],
    offset: [50, -30, 20],
  });

  for (const [label, solid] of [['0deg', strip0], ['45deg', strip45], ['3D-tilt', strip3D]]) {
    const res = analyzeMidsurface(solid);
    assert.equal(res.summary.wallCount, 1, `${label}: expected 1 thin wall (no narrow side-edge pairing), got ${res.summary.wallCount}`);
    assert.ok(Math.abs(res.walls[0].thicknessMm - 2.0) < 1e-4, `${label}: thickness=${res.walls[0].thicknessMm}`);
    assert.ok(Math.abs(res.walls[0].areaMm2 - 1000.0) < 1e-2, `${label}: area=${res.walls[0].areaMm2} (expected 1000)`);
  }

  // 2) Hollow 100 x 100 x 2 mm frame with 80 x 80 mm central cutout (true area = 10000 - 6400 = 3600 mm^2)
  const frame0 = booleanAnalytic(makeBox([0, 0, 0], [100, 100, 2]), makeBox([10, 10, -1], [90, 90, 3]), 'difference');
  const frame45 = transformBrep(frame0, { matrix: [c45, -c45, 0, c45, c45, 0, 0, 0, 1], offset: [25, -15, 10] });
  for (const [label, solid] of [['frame-0deg', frame0], ['frame-45deg', frame45]]) {
    const res = analyzeMidsurface(solid);
    assert.equal(res.summary.wallCount, 1, `${label}: expected 1 horizontal 2mm wall, got ${JSON.stringify(res.walls.map(w => ({ t: w.thicknessMm, a: w.areaMm2 })))}`);
    assert.ok(Math.abs(res.walls[0].thicknessMm - 2.0) < 1e-4, `${label}: thickness=${res.walls[0].thicknessMm}`);
    assert.ok(Math.abs(res.walls[0].areaMm2 - 3600.0) < 1e-1, `${label}: area=${res.walls[0].areaMm2} (expected 3600)`);
  }
});
