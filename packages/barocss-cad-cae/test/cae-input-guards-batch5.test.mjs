import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeHertzianContact,
  computeMeshGeodesicField,
  generateHexBoxFeaMesh,
  generatePocketToolpath2D,
  generateProfileToolpath2D,
  generateDrillToolpath,
  generateTetBoxFeaMesh,
  solveAcTrunnionIk,
  solveFiveAxisKinematics,
  solveFourBarKinematics,
  solveInverseKinematics,
  solveLinearBuckling,
  solveSpaceFrame3D,
  solveStructuralFea3D,
  solveStructuralModal,
  solveThermalConduction3D,
  unwrapMeshConformalLscm,
} from '../src/index.ts';

test('#4266 & #4231: CAM profile/pocket/drill reject negative/zero tool diameter, safeZ below topZ, and NaN coords', () => {
  const params = { safeZMM: 10, feedRateMMPerMin: 500, stepdownMM: 2 };
  const rect = [[0, 0], [20, 0], [20, 20], [0, 20]];
  assert.throws(() => generateProfileToolpath2D({ diameterMM: -6 }, params, { contour: rect, topZMM: 0, bottomZMM: -4 }), RangeError);
  assert.throws(() => generateProfileToolpath2D({ diameterMM: 6 }, { ...params, safeZMM: -5 }, { contour: rect, topZMM: 0, bottomZMM: -4 }), RangeError);
  assert.throws(() => generateProfileToolpath2D({ diameterMM: 6 }, params, { contour: [[Number.NaN, 0], [20, 0], [20, 20]], topZMM: 0, bottomZMM: -4 }), RangeError);
  assert.throws(() => generatePocketToolpath2D({ diameterMM: 0 }, params, { boundary: rect, topZMM: 0, bottomZMM: -4 }), RangeError);
  assert.throws(() => generateDrillToolpath({ diameterMM: -3 }, params, { holes: [[5, 5]], topZMM: 0, bottomZMM: -5 }), RangeError);
  assert.throws(() => generateDrillToolpath({ diameterMM: 3 }, params, { holes: [[Number.NaN, 5]], topZMM: 0, bottomZMM: -5 }), RangeError);
});

test('#4229 & #4230: FEA box mesh & solver reject invalid bounds and invalid material properties', () => {
  assert.throws(() => generateHexBoxFeaMesh([[0, 0, 0], [0, 10, 10]], [2, 2, 2]), RangeError);
  assert.throws(() => generateTetBoxFeaMesh([[Number.NaN, 0, 0], [10, 10, 10]], [2, 2, 2]), RangeError);
  const box = generateHexBoxFeaMesh([[0, 0, 0], [10, 10, 10]], [1, 1, 1]);
  assert.throws(() => solveStructuralFea3D({
    mesh: box.mesh,
    material: { name: 'bad', youngsModulusMPa: -100, poissonsRatio: 0.3, densityKgPerM3: 7850, yieldStrengthMPa: 250 },
    fixedConstraints: box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
    pointLoads: [{ nodeIndex: box.boundaryNodes.maxX[0], forceN: [0, 0, -10] }],
  }), RangeError);
  assert.throws(() => solveStructuralFea3D({
    mesh: box.mesh,
    material: { name: 'bad', youngsModulusMPa: 210000, poissonsRatio: 0.5, densityKgPerM3: 7850, yieldStrengthMPa: 250 },
    fixedConstraints: box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
    pointLoads: [{ nodeIndex: box.boundaryNodes.maxX[0], forceN: [0, 0, -10] }],
  }), RangeError);
});

test('#4252-#4258, #4245, #4239: CAE solvers reject NaN/Infinity/invalid physical parameters', () => {
  assert.throws(() => solveSpaceFrame3D({
    nodes: [{ id: 'a', position: [0, 0, 0], fixedDofs: [true, true, true, true, true, true] }, { id: 'b', position: [100, 0, 0], forceN: [0, -10, 0] }],
    members: [{ id: 'm1', startNode: 'a', endNode: 'b', material: { youngsModulusMPa: -1, poissonRatio: 0.3 }, section: { areaMM2: 10, iyMM4: 10, izMM4: 10, jMM4: 10 } }],
  }), RangeError);

  assert.throws(() => solveThermalConduction3D({
    material: 'aluminum-6061',
    boundsMM: [[0, 0, 0], [10, 10, 10]],
    resolution: [3, 3, 3],
    boundaries: { minX: { kind: 'fixed-temp', tempC: Number.NaN }, maxX: { kind: 'fixed-temp', tempC: 20 } },
  }), RangeError);
  assert.throws(() => solveThermalConduction3D({
    material: 'aluminum-6061',
    boundsMM: [[0, 0, 0], [10, 10, 10]],
    resolution: [3, 3, 3],
    boundaries: { minX: { kind: 'fixed-temp', tempC: 100 }, maxX: { kind: 'convection', hWPerM2K: -5, ambientTempC: 25 } },
  }), RangeError);

  const box = generateHexBoxFeaMesh([[0, 0, 0], [10, 10, 10]], [1, 1, 1]);
  assert.throws(() => solveStructuralModal({
    mesh: box.mesh,
    material: 'steel-1018',
    fixedConstraints: box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
    modeCount: Number.NaN,
  }), RangeError);
  assert.throws(() => solveLinearBuckling({
    mesh: box.mesh,
    material: 'steel-1018',
    fixedConstraints: box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
    referenceLoads: [{ nodeIndex: box.boundaryNodes.maxX[0], forceN: [Number.NaN, 0, 0] }],
  }), RangeError);

  assert.throws(() => analyzeHertzianContact({
    geometry: 'crossed-cylinders',
    normalLoadN: 100,
    radius1MM: 10,
    radius2MM: 10,
    crossingAngleDeg: 0,
    material1: { elasticModulusMPa: 210000, poissonsRatio: 0.3 },
  }), RangeError);
  assert.throws(() => analyzeHertzianContact({
    geometry: 'sphere-on-plane',
    normalLoadN: Number.POSITIVE_INFINITY,
    radius1MM: 10,
    material1: { elasticModulusMPa: 210000, poissonsRatio: 0.3 },
  }), RangeError);

  assert.throws(() => unwrapMeshConformalLscm({
    positions: new Float64Array([0, 0, 0, Number.NaN, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }), RangeError);
  assert.throws(() => unwrapMeshConformalLscm({
    positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 9]),
  }), RangeError);

  assert.throws(() => solveInverseKinematics(
    { name: 'r', baseLink: 'base', links: [{ name: 'base' }, { name: 'ee' }], joints: [{ name: 'j1', type: 'revolute', parent: 'base', child: 'ee', origin: [0, 0, 0], axis: [0, 0, 1] }] },
    { endEffectorLink: 'ee', position: [Number.NaN, 0, 0] },
  ), RangeError);

  assert.throws(() => computeMeshGeodesicField(
    { positions: new Float64Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), indices: new Uint32Array([0, 1, 2]) },
    { sourcePoints: [[Number.NaN, 0, 0]] },
  ), RangeError);
  assert.throws(() => computeMeshGeodesicField(
    { positions: new Float64Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), indices: new Uint32Array([0, 1, 2]) },
    { sourceVertices: [0], weldTolerance: -1 },
  ), RangeError);

  assert.throws(() => solveAcTrunnionIk([0, 0, 0]), RangeError);
  assert.throws(() => solveFiveAxisKinematics([0, 0, 0]), RangeError);

  assert.throws(() => solveFourBarKinematics({
    groundL1MM: 100,
    crankL2MM: 30,
    couplerL3MM: 80,
    rockerL4MM: 70,
    crankAnglesDeg: [0, Number.NaN],
  }), RangeError);
});
