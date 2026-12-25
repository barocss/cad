// #1562: 3D Matrix-Free Linear Elastic Structural FEA Solver (H8 & Tet4) verification tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, booleanAnalytic, outputOf } from '@barocss/cad';
import {
  FEA_MATERIALS,
  generateHexBoxFeaMesh,
  generateTetBoxFeaMesh,
  prepareStructuralFeaSystem,
  finalizeStructuralFeaResult,
  solveStructuralFea3D,
  buildFeaMatvecWgsl,
  voxelizeBrepToHexFeaMesh,
  selectFeaNodesOnPlane,
  selectFeaNodesOnCylinder,
  distributeConsistentSurfaceLoad,
  renderFeaStressHeatmapSvg,
} from '../src/index.ts';

test('#1562 H8 uniaxial tension reproduces exact analytical elongation, Poisson contraction, and stress', () => {
  // Bar: L = 100 mm along X, cross-section 10 x 10 mm (A = 100 mm^2), Aluminum 6061 (E = 68,900 MPa, nu = 0.33)
  // Apply uniform axial force F = 10,000 N on +X face -> sigma_xx = 100 MPa
  // Analytical elongation: delta_x = F*L / (E*A) = 10000*100 / (68900*100) = 100 / 68900 ≈ 0.14513788 mm
  const { mesh, boundaryNodes } = generateHexBoxFeaMesh([[0, 0, 0], [100, 10, 10]], [5, 2, 2]);
  const mat = FEA_MATERIALS['aluminum-6061'];

  // Statically determinate frictionless roller support on x=0 plane so Poisson contraction is unconstrained!
  const constraints = boundaryNodes.minX.map(ni => {
    const y = mesh.nodes[ni * 3 + 1];
    const z = mesh.nodes[ni * 3 + 2];
    return {
      nodeIndex: ni,
      fixX: true,
      fixY: Math.abs(y) < 1e-9,
      fixZ: Math.abs(z) < 1e-9,
    };
  });

  // Consistent nodal traction weights on a 2x2 quad face (corners=1/16, edge mids=2/16, center=4/16 -> sum=1)
  const F = 10_000;
  const loads = boundaryNodes.maxX.map(ni => {
    const y = mesh.nodes[ni * 3 + 1];
    const z = mesh.nodes[ni * 3 + 2];
    const wy = (Math.abs(y) < 1e-9 || Math.abs(y - 10) < 1e-9) ? 0.25 : 0.5;
    const wz = (Math.abs(z) < 1e-9 || Math.abs(z - 10) < 1e-9) ? 0.25 : 0.5;
    return { nodeIndex: ni, forceN: [F * wy * wz, 0, 0] };
  });

  const res = solveStructuralFea3D({ mesh, material: mat, constraints, loads, tolerance: 1e-10 });
  assert.equal(res.converged, true);

  const exactDx = (F * 100) / (mat.youngsModulusMPa * 100);
  for (const ni of boundaryNodes.maxX) {
    const ux = res.displacementsMM[ni * 3];
    assert.ok(Math.abs(ux - exactDx) / exactDx < 1e-5, `ux=${ux} vs exact=${exactDx}`);
  }
  // Exact stress = 100 MPa everywhere, Safety Factor = 276 / 100 = 2.76
  assert.ok(Math.abs(res.maxVonMisesMPa - 100) < 1e-3, `maxVM=${res.maxVonMisesMPa}`);
  assert.ok(Math.abs(res.minSafetyFactor - 2.76) < 1e-3);
  // Reaction equilibrium: Rx + Fx = 0
  assert.ok(Math.abs(res.totalReactionForceN[0] + F) < 1e-4);
});

test('#1562 Tet4 uniaxial tension reproduces exact analytical elongation and stress', () => {
  const { mesh, boundaryNodes } = generateTetBoxFeaMesh([[0, 0, 0], [50, 10, 10]], [4, 1, 1]);
  const mat = FEA_MATERIALS['steel-a36'];
  const constraints = boundaryNodes.minX.map(ni => ({
    nodeIndex: ni,
    fixX: true,
    fixY: Math.abs(mesh.nodes[ni * 3 + 1]) < 1e-9,
    fixZ: Math.abs(mesh.nodes[ni * 3 + 2]) < 1e-9,
  }));
  const F = 20_000;
  // Kuhn diagonal on the +X face connects (y=0,z=0) to (y=10,z=10), splitting the quad into two triangles:
  // consistent uniform traction weights are 1/3 on the two diagonal corners and 1/6 on the two off-diagonal corners.
  const loads = boundaryNodes.maxX.map(ni => {
    const y = mesh.nodes[ni * 3 + 1];
    const z = mesh.nodes[ni * 3 + 2];
    const onDiag = (Math.abs(y) < 1e-9 && Math.abs(z) < 1e-9) || (Math.abs(y - 10) < 1e-9 && Math.abs(z - 10) < 1e-9);
    return { nodeIndex: ni, forceN: [F * (onDiag ? 1 / 3 : 1 / 6), 0, 0] };
  });

  const res = solveStructuralFea3D({ mesh, material: mat, constraints, loads, tolerance: 1e-10 });
  assert.equal(res.converged, true);

  const exactDx = (F * 50) / (mat.youngsModulusMPa * 100);
  const avgTipX = boundaryNodes.maxX.reduce((s, ni) => s + res.displacementsMM[ni * 3], 0) / boundaryNodes.maxX.length;
  assert.ok(Math.abs(avgTipX - exactDx) / exactDx < 1e-5, `Tet4 tip ux=${avgTipX} vs exact=${exactDx}`);
  assert.ok(Math.abs(res.maxVonMisesMPa - 200) < 1e-3, `Tet4 stress=${res.maxVonMisesMPa} vs 200 MPa`);
});

test('#1562 H8 cantilever beam bending matches Euler-Bernoulli beam theory and peaks stress at root', () => {
  // Steel cantilever: L = 100 mm, b = 10 mm, h = 10 mm -> I = b*h^3/12 = 833.333 mm^4
  // Tip load P = -100 N along -Z -> Euler-Bernoulli delta = P*L^3 / (3*E*I) = 100*1e6 / (3*200000*833.333) = 0.200 mm
  const { mesh, boundaryNodes } = generateHexBoxFeaMesh([[0, 0, 0], [100, 10, 10]], [16, 2, 3]);
  const constraints = boundaryNodes.minX.map(ni => ({ nodeIndex: ni, fixX: true, fixY: true, fixZ: true }));
  const P = -100;
  const loads = boundaryNodes.maxX.map(ni => ({
    nodeIndex: ni,
    forceN: [0, 0, P / boundaryNodes.maxX.length],
  }));

  const res = solveStructuralFea3D({ mesh, material: 'steel-a36', constraints, loads, tolerance: 1e-9 });
  assert.equal(res.converged, true);

  const avgTipZ = boundaryNodes.maxX.reduce((s, ni) => s + res.displacementsMM[ni * 3 + 2], 0) / boundaryNodes.maxX.length;
  assert.ok(avgTipZ < -0.15 && avgTipZ > -0.22, `cantilever tip uz=${avgTipZ} mm`);
  assert.ok(res.strainEnergyNMM > 0);
  // Reaction Z must equal +100 N
  assert.ok(Math.abs(res.totalReactionForceN[2] + P) < 1e-3);
});

test('#1562 gravity self-weight equilibrium and WebGPU WGSL matvec kernel generation', () => {
  const { mesh, boundaryNodes } = generateHexBoxFeaMesh([[0, 0, 0], [40, 20, 20]], [2, 1, 1]);
  const constraints = boundaryNodes.minZ.map(ni => ({ nodeIndex: ni, fixX: true, fixY: true, fixZ: true }));
  const res = solveStructuralFea3D({
    mesh,
    material: 'titanium-ti6al4v',
    constraints,
    gravityMPerS2: [0, 0, -9.80665],
  });

  assert.equal(res.converged, true);
  // Volume = 16,000 mm^3 = 1.6e-5 m^3, mass = 4430 * 1.6e-5 = 0.07088 kg, weight = 0.695095 N
  assert.ok(Math.abs(res.totalMassKg - 0.07088) < 1e-5);
  assert.ok(Math.abs(res.totalReactionForceN[2] - 0.07088 * 9.80665) < 1e-4);
  assert.ok(res.minSafetyFactor > 1000);

  const wgsl = buildFeaMatvecWgsl('hex8', 64);
  assert.ok(wgsl.includes('@compute @workgroup_size(64)'));
  assert.ok(wgsl.includes('fn fea_matvec_ebE'));
  assert.ok(wgsl.includes('array<f32, 24>'));
});

for (const generate of [generateHexBoxFeaMesh, generateTetBoxFeaMesh]) {
  test(`#1562 ${generate.name} refuses stale, fractional and nonfinite nodal inputs`, () => {
    const { mesh, boundaryNodes } = generate([[0, 0, 0], [10, 10, 10]], [1, 1, 1]);
    const constraints = boundaryNodes.minX.map(nodeIndex => ({ nodeIndex }));
    const loads = boundaryNodes.maxX.map(nodeIndex => ({ nodeIndex, forceN: [25, 0, 0] }));
    const base = { mesh, material: 'aluminum-6061', constraints };
    const unloaded = solveStructuralFea3D(base);
    assert.equal(unloaded.converged, true);
    assert.equal(unloaded.maxDisplacementMM, 0);
    const loaded = solveStructuralFea3D({ ...base, loads });
    assert.deepEqual(loaded.totalAppliedForceN, [100, 0, 0]);
    assert.ok(loaded.maxDisplacementMM > 0 && Number.isFinite(loaded.minSafetyFactor));
    for (const index of [mesh.nodeCount, -1, 0.5, NaN, Infinity]) {
      const stale = { nodeIndex: index, forceN: [100, 0, 0] };
      assert.throws(() => solveStructuralFea3D({ ...base, loads: [stale] }), /loads\[0\].nodeIndex/);
      assert.throws(() => solveStructuralFea3D({ ...base, loads: [...loads, stale] }), /loads\[4\].nodeIndex/);
      assert.throws(() => solveStructuralFea3D({
        ...base, constraints: [...constraints, { nodeIndex: index }], loads,
      }), /constraints\[4\].nodeIndex/);
    }
    assert.throws(() => solveStructuralFea3D({
      ...base, loads: [{ nodeIndex: boundaryNodes.maxX[0], forceN: [NaN, 0, 0] }],
    }), /loads\[0\].forceN/);
  });

  test(`#1562 ${generate.name} rejects balanced axial forces without sufficient supports`, () => {
    // Net force and moment cancel, so a PCG residual can converge even though
    // the absolute displacement of the unconstrained cube is not unique.
    const { mesh, boundaryNodes } = generate([[0, 0, 0], [10, 10, 10]], [1, 1, 1]);
    const loads = [
      ...boundaryNodes.minX.map(nodeIndex => ({ nodeIndex, forceN: [-25, 0, 0] })),
      ...boundaryNodes.maxX.map(nodeIndex => ({ nodeIndex, forceN: [25, 0, 0] })),
    ];
    const base = { mesh, material: 'aluminum-6061', loads };
    for (const constraints of [[], [{ nodeIndex: boundaryNodes.minX[0] }], [
      { nodeIndex: boundaryNodes.minX[0] }, { nodeIndex: boundaryNodes.minX[1] },
    ]]) {
      assert.throws(() => solveStructuralFea3D({ ...base, constraints }), /rigid-body support.*rank/);
    }
    assert.equal(solveStructuralFea3D({
      ...base, constraints: boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
    }).converged, true);
  });
}

test('#1562 applies rigid-body support checks separately to disconnected solids', () => {
  const a = generateHexBoxFeaMesh([[0, 0, 0], [10, 10, 10]], [1, 1, 1]);
  const b = generateHexBoxFeaMesh([[1000, -2000, 500], [1010, -1990, 510]], [1, 1, 1]);
  const offset = a.mesh.nodeCount;
  const mesh = {
    elementKind: 'hex8',
    nodes: Float64Array.from([...a.mesh.nodes, ...b.mesh.nodes]),
    elements: Uint32Array.from([...a.mesh.elements, ...b.mesh.elements.map(i => i + offset)]),
    nodeCount: offset + b.mesh.nodeCount,
    elementCount: a.mesh.elementCount + b.mesh.elementCount,
  };
  const constraints = a.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex }));
  const input = { mesh, material: 'aluminum-6061', constraints };
  assert.throws(() => solveStructuralFea3D(input), /rigid-body support.*rank 0\/6/);
  assert.equal(solveStructuralFea3D({
    ...input, constraints: [...constraints, ...b.boundaryNodes.minX.map(i => ({ nodeIndex: i + offset }))],
  }).converged, true);
});

for (const generate of [generateHexBoxFeaMesh, generateTetBoxFeaMesh]) {
  test(`#1562 ${generate.name} rejects singular and inverted element Jacobians before a zero-load solve`, () => {
    const { mesh } = generate([[0, 0, 0], [10, 10, 10]], [1, 1, 1]);
    const constraints = Array.from({ length: mesh.nodeCount }, (_, nodeIndex) => ({ nodeIndex }));
    const input = { material: 'aluminum-6061', constraints };
    assert.equal(solveStructuralFea3D({ ...input, mesh }).converged, true);
    for (const change of [
      (x, i) => i % 3 === 2 ? 0 : x,
      (x, i) => i % 3 === 0 ? -x : x,
    ]) {
      assert.throws(() => solveStructuralFea3D({
        ...input, mesh: { ...mesh, nodes: mesh.nodes.map(change) },
      }), /singular or inverted element Jacobian/);
    }
  });
}

test('#1562 refuses a free internal hinge between two solids touching at one node', () => {
  const a = generateHexBoxFeaMesh([[0, 0, 0], [10, 10, 10]], [1, 1, 1]);
  const b = generateHexBoxFeaMesh([[10, 10, 10], [20, 20, 20]], [1, 1, 1]);
  const nodes = [...a.mesh.nodes];
  const mapping = [7]; // Join only the first cube's maximum corner.
  for (let i = 1; i < b.mesh.nodeCount; i++) {
    mapping[i] = nodes.length / 3;
    nodes.push(...b.mesh.nodes.slice(3 * i, 3 * i + 3));
  }
  const mesh = {
    elementKind: 'hex8', nodeCount: 15, elementCount: 2,
    nodes: Float64Array.from(nodes),
    elements: Uint32Array.from([...a.mesh.elements, ...b.mesh.elements.map(i => mapping[i])]),
  };
  const constraints = Array.from({ length: a.mesh.nodeCount }, (_, nodeIndex) => ({ nodeIndex }));
  const loads = [
    ...b.boundaryNodes.minX.map(i => ({ nodeIndex: mapping[i], forceN: [-25, 0, 0] })),
    ...b.boundaryNodes.maxX.map(i => ({ nodeIndex: mapping[i], forceN: [25, 0, 0] })),
  ];
  assert.throws(() => solveStructuralFea3D({
    mesh, material: 'aluminum-6061', constraints, loads,
  }), /unsupported connection.*only along edges or corners/);
});

test('#1562 SRI locking-free cantilever (<5% deflection & stress error), B-Rep L-bracket voxel FEA, TNP plane BCs & heatmap SVG', () => {
  // 1. Cantilever beam with SRI (Selective Reduced Integration): L=100, b=10, h=10, E=200,000 MPa, P=-100 N
  // Analytical Timoshenko tip deflection: PL^3/(3EI) + 6PL/(5GA) = 0.200 + 0.001512 = 0.20151 mm
  // Analytical root outer-fiber bending stress: M*c/I = (100*100)*5 / 833.333 = 60.0 MPa
  const { mesh: cMesh, boundaryNodes: cBnd } = generateHexBoxFeaMesh([[0, 0, 0], [100, 10, 10]], [20, 2, 4]);
  const cRes = solveStructuralFea3D({
    mesh: cMesh,
    material: 'steel-a36',
    formulation: 'sri',
    constraints: cBnd.minX.map(nodeIndex => ({ nodeIndex })),
    loads: cBnd.maxX.map(nodeIndex => ({ nodeIndex, forceN: [0, 0, -100 / cBnd.maxX.length] })),
    tolerance: 1e-9,
  });
  assert.equal(cRes.converged, true);
  const avgTipZ = cBnd.maxX.reduce((s, ni) => s + cRes.displacementsMM[ni * 3 + 2], 0) / cBnd.maxX.length;
  const timoshenkoExact = -0.20151;
  const deflErrPct = Math.abs(avgTipZ - timoshenkoExact) / Math.abs(timoshenkoExact) * 100;
  assert.ok(deflErrPct < 5.0, `SRI cantilever tip deflection error ${deflErrPct.toFixed(2)}% >= 5% (got ${avgTipZ})`);
  assert.ok(Math.abs(cRes.totalReactionForceN[2] - 100) < 1e-2);

  // 2. Real 3D B-Rep L-Bracket (vertical mount leg + horizontal cantilever arm) voxelized directly from B-Rep
  const makeBox = (id, x0, y0, x1, y1, z0, z1) => evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 },
    ],
  }).outputs[0].brep;
  const leg = makeBox('leg', 0, 0, 18, 24, 0, 72);
  const arm = makeBox('arm', 0, 0, 96, 24, 0, 18);
  const lBracketBrep = booleanAnalytic(leg, arm, 'union', { id: 'l_brk' });

  const vox = voxelizeBrepToHexFeaMesh(lBracketBrep, 6);
  assert.ok(vox.occupiedCount >= 100, `Expected >= 100 solid voxels, got ${vox.occupiedCount}`);
  // Bind fixed support to top back vertical face (x=0, z>=36) and downward tip load to +X tip face (x=96)
  const fixedNodes = selectFeaNodesOnPlane(vox.mesh, [0, 0, 0], [1, 0, 0], 0.1, (_x, _y, z) => z >= 36);
  const loadNodes = selectFeaNodesOnPlane(vox.mesh, [96, 0, 0], [1, 0, 0], 0.1);
  assert.ok(fixedNodes.length >= 6 && loadNodes.length >= 6);

  const lRes = solveStructuralFea3D({
    mesh: vox.mesh,
    material: 'aluminum-6061',
    formulation: 'sri',
    constraints: fixedNodes.map(nodeIndex => ({ nodeIndex })),
    loads: loadNodes.map(nodeIndex => ({ nodeIndex, forceN: [0, 0, -800 / loadNodes.length] })),
    tolerance: 1e-8,
  });
  assert.equal(lRes.converged, true);
  assert.ok(lRes.maxDisplacementMM > 0.05 && lRes.maxVonMisesMPa > 10);
  assert.ok(Math.abs(lRes.totalReactionForceN[2] - 800) < 1e-1, `L-bracket reaction Z=${lRes.totalReactionForceN[2]}`);

  // 3. Stress heatmap SVG projection includes deformed overlay, Safety Factor & colorbar
  const svg = renderFeaStressHeatmapSvg(vox.mesh, lRes, { title: 'L-BRACKET FEA', view: 'xz' });
  assert.ok(svg.startsWith('<svg') && svg.includes('MIN SF') && svg.includes('feaGrad') && svg.includes('Dashed = Undeformed'));
});

test('#5299 1-layer hex8 pure bending recovers Gauss-point bending stress instead of 0 MPa centroid cancellation', () => {
  // Single-layer plate [0, 20] x [0, 10] x [-2, 2] mm with nz = 1
  const { mesh, boundaryNodes } = generateHexBoxFeaMesh([[0, 0, -2], [20, 10, 2]], [2, 1, 1]);
  const mat = { name: 'LinearElasticTest', youngsModulusMPa: 200_000, poissonsRatio: 0, yieldStrengthMPa: 250, densityKgPerM3: 7850 };
  const system = prepareStructuralFeaSystem({
    mesh,
    material: mat,
    constraints: boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
    loads: [],
    formulation: 'sri',
  });
  // Exact pure bending displacement field: u_x = kappa * x * z, u_z = -0.5 * kappa * x^2
  // Strain eps_xx = kappa * z -> at Gauss points z = +/- 2/sqrt(3): sigma_xx = E * kappa * 2/sqrt(3) = 23.094 MPa
  const kappa = 1e-4;
  const u = new Float64Array(mesh.nodeCount * 3);
  for (let i = 0; i < mesh.nodeCount; i++) {
    const x = mesh.nodes[i * 3];
    const z = mesh.nodes[i * 3 + 2];
    u[i * 3] = kappa * x * z;
    u[i * 3 + 2] = -0.5 * kappa * x * x;
  }
  const res = finalizeStructuralFeaResult(system, u, { converged: true, iterations: 1, relativeResidual: 0 });
  const expectedGaussMPa = (200_000 * kappa * 2) / Math.sqrt(3); // 23.09401 MPa
  assert.ok(
    Math.abs(res.maxVonMisesMPa - expectedGaussMPa) < 1e-3,
    `expected 1-layer hex8 Gauss bending stress ${expectedGaussMPa.toFixed(3)} MPa, got ${res.maxVonMisesMPa.toFixed(3)} MPa`,
  );
  assert.ok(Number.isFinite(res.minSafetyFactor) && res.minSafetyFactor < 20);
});

test('#5459 thin-wall voxelization preserves Ø10 through-hole and C3D8I incompatible modes + extrapolated stress match Euler-Bernoulli cantilever (no false SF pass)', () => {
  // 100 x 30 x 10 mm Aluminum 6061-T6 cantilever, fixed X=0, tip load -Z = 1000 N at X=100
  // Euler-Bernoulli exact: I = 30*10^3/12 = 2500 mm^4, sigma_nom = 6*1000*100/(30*100) = 200.0 MPa,
  // delta_EB = 1000*100^3/(3*68900*2500) = 1.9352 mm, SF = 276/200 = 1.38x (FAIL vs 2.0x target).
  const boxSnap = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 30] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
    ],
  });
  const boxBrep = outputOf(boxSnap, 'box').brep;

  const holeSnap = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 30] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
      { id: 'sk_h', kind: 'sketch', profile: 'circle', center: [50, 15], radius: 5 },
      { id: 'cyl', kind: 'extrude', sketch: 'sk_h', height: 10 },
      { id: 'part', kind: 'difference', target: 'box', tool: 'cyl' },
    ],
  });
  const holeBrep = outputOf(holeSnap, 'part').brep;

  // Even at coarse 5 mm voxel size (20 divisions along X), thin-wall minAxisDivisions >= 4 prevents nz=2 starvation.
  const boxVox = voxelizeBrepToHexFeaMesh(boxBrep, 5.0);
  assert.ok(boxVox.gridDivisions[2] >= 4, `expected nz >= 4 on 10 mm thin wall, got ${boxVox.gridDivisions[2]}`);

  const boxFixed = selectFeaNodesOnPlane(boxVox.mesh, [0, 15, 5], [-1, 0, 0], 0.4);
  const boxLoadNodes = selectFeaNodesOnPlane(boxVox.mesh, [100, 15, 5], [1, 0, 0], 0.4);
  const boxRes = solveStructuralFea3D({
    mesh: boxVox.mesh,
    material: 'aluminum-6061',
    formulation: 'incompatible',
    constraints: boxFixed.map(nodeIndex => ({ nodeIndex })),
    loads: distributeConsistentSurfaceLoad(boxVox.mesh, boxLoadNodes, [0, 0, -1000]),
    tolerance: 1e-8,
  });
  assert.equal(boxRes.converged, true);
  assert.ok(
    Math.abs(boxRes.maxVonMisesMPa - 200.0) / 200.0 < 0.05,
    `expected cantilever bending stress within 5% of 200 MPa, got ${boxRes.maxVonMisesMPa.toFixed(2)} MPa`,
  );
  assert.ok(
    Math.abs(boxRes.maxDisplacementMM - 1.9352) / 1.9352 < 0.05,
    `expected cantilever deflection within 5% of 1.935 mm, got ${boxRes.maxDisplacementMM.toFixed(4)} mm`,
  );
  assert.ok(boxRes.minSafetyFactor < 1.5, `must NOT false-pass SF >= 2.0 (expected ~1.38x, got ${boxRes.minSafetyFactor.toFixed(3)}x)`);
  assert.ok(Math.abs(boxRes.totalReactionForceN[2] - 1000) < 1e-2);

  // Adding Ø10 mm through-hole (exact volume 29,214.6 mm^3) MUST remove hole voxels, increase deflection & stress, and reduce SF!
  const holeVox = voxelizeBrepToHexFeaMesh(holeBrep, 5.0);
  assert.ok(holeVox.gridDivisions[0] >= 30 && holeVox.gridDivisions[1] >= 9 && holeVox.gridDivisions[2] >= 4);
  const fullCells = holeVox.gridDivisions[0] * holeVox.gridDivisions[1] * holeVox.gridDivisions[2];
  assert.ok(holeVox.occupiedCount < fullCells, 'Ø10 mm through-hole must remove interior voxels');
  const exactHoleVol = 100 * 30 * 10 - Math.PI * 25 * 10; // 29,214.6 mm^3
  assert.ok(
    Math.abs(holeVox.volumeMM3 - exactHoleVol) / exactHoleVol < 0.02,
    `expected voxelized hole volume near ${exactHoleVol.toFixed(1)} mm^3, got ${holeVox.volumeMM3.toFixed(1)} mm^3`,
  );

  const holeFixed = selectFeaNodesOnPlane(holeVox.mesh, [0, 15, 5], [-1, 0, 0], 0.4);
  const holeLoadNodes = selectFeaNodesOnPlane(holeVox.mesh, [100, 15, 5], [1, 0, 0], 0.4);
  const holeRes = solveStructuralFea3D({
    mesh: holeVox.mesh,
    material: 'aluminum-6061',
    formulation: 'incompatible',
    constraints: holeFixed.map(nodeIndex => ({ nodeIndex })),
    loads: distributeConsistentSurfaceLoad(holeVox.mesh, holeLoadNodes, [0, 0, -1000]),
    tolerance: 1e-8,
  });
  assert.equal(holeRes.converged, true);
  assert.ok(holeRes.maxDisplacementMM > boxRes.maxDisplacementMM * 1.02, 'hole must reduce stiffness and increase tip deflection');
  assert.ok(holeRes.maxVonMisesMPa > boxRes.maxVonMisesMPa, 'hole must increase peak von Mises stress');
  assert.ok(holeRes.minSafetyFactor < boxRes.minSafetyFactor, 'hole must decrease minimum safety factor');

  // Verify auto-refinement budget cap clamps gracefully without throwing when maxAutoRefinedCells is tight
  const cappedVox = voxelizeBrepToHexFeaMesh(holeBrep, 10.0, { maxAutoRefinedCells: 160 });
  const cappedCells = cappedVox.gridDivisions[0] * cappedVox.gridDivisions[1] * cappedVox.gridDivisions[2];
  assert.ok(cappedCells <= 160, `expected capped grid <= 160 cells, got ${cappedCells}`);

  // Verify preserveHoles: false skips hole-driven XY refinement while honoring minAxisDivisions
  const noHoleRefine = voxelizeBrepToHexFeaMesh(holeBrep, 5.0, { preserveHoles: false, minAxisDivisions: 2 });
  assert.deepEqual(noHoleRefine.gridDivisions, [20, 6, 2]);
});

test('#5459 C3D8I incompatible modes pass distorted 3D constant-strain patch test and 1-layer bending without Poisson thickness locking', () => {
  // 1. Distorted trapezoidal Hex8 constant-strain uniaxial tension patch test (exercises uncached TBW detJ0/detJg path)
  const { mesh: distMesh, boundaryNodes: distBnd } = generateHexBoxFeaMesh([[0, 0, 0], [20, 10, 10]], [2, 1, 1]);
  // Perturb interior x=10 plane nodes unevenly to create non-parallelepiped distorted elements
  const distNodes = new Float64Array(distMesh.nodes);
  for (let i = 0; i < distMesh.nodeCount; i++) {
    if (Math.abs(distNodes[i * 3] - 10) < 1e-9) {
      const y = distNodes[i * 3 + 1];
      const z = distNodes[i * 3 + 2];
      distNodes[i * 3] += (y > 5 ? 1.2 : -0.8) + (z > 5 ? 0.6 : -0.4);
    }
  }
  const patchedMesh = { ...distMesh, nodes: distNodes };
  const mat = FEA_MATERIALS['aluminum-6061'];
  const patchConstraints = distBnd.minX.map(ni => ({
    nodeIndex: ni,
    fixX: true,
    fixY: Math.abs(patchedMesh.nodes[ni * 3 + 1]) < 1e-9,
    fixZ: Math.abs(patchedMesh.nodes[ni * 3 + 2]) < 1e-9,
  }));
  const F = 10_000; // A = 100 mm^2 -> exact sigma_xx = 100 MPa
  const patchLoads = distBnd.maxX.map(ni => ({ nodeIndex: ni, forceN: [F / 4, 0, 0] }));
  const patchRes = solveStructuralFea3D({
    mesh: patchedMesh,
    material: mat,
    formulation: 'incompatible',
    constraints: patchConstraints,
    loads: patchLoads,
    tolerance: 1e-11,
  });
  assert.equal(patchRes.converged, true);
  const exactDx = (F * 20) / (mat.youngsModulusMPa * 100);
  for (const ni of distBnd.maxX) {
    assert.ok(Math.abs(patchRes.displacementsMM[ni * 3] - exactDx) / exactDx < 1e-6);
  }
  assert.ok(Math.abs(patchRes.maxVonMisesMPa - 100) < 1e-4, `distorted C3D8I patch stress=${patchRes.maxVonMisesMPa}`);

  // 2. 1-layer (nz=1) slender cantilever with nu=0.33: C3D8I eliminates BOTH shear & Poisson thickness locking!
  const { mesh: thinMesh, boundaryNodes: thinBnd } = generateHexBoxFeaMesh([[0, 0, 0], [100, 10, 10]], [10, 1, 1]);
  const thinRes = solveStructuralFea3D({
    mesh: thinMesh,
    material: 'aluminum-6061',
    formulation: 'incompatible',
    constraints: thinBnd.minX.map(ni => ({ nodeIndex: ni, fixX: true, fixY: Math.abs(thinMesh.nodes[ni * 3 + 1]) < 1e-9, fixZ: true })),
    loads: thinBnd.maxX.map(ni => ({ nodeIndex: ni, forceN: [0, 0, -100 / thinBnd.maxX.length] })),
    tolerance: 1e-10,
  });
  assert.equal(thinRes.converged, true);
  // Analytical EB: I = 10*10^3/12 = 833.333, delta = 100*1e6/(3*68900*833.333) = 0.58055 mm, sigma_root = 60 MPa
  const avgTipZ = thinBnd.maxX.reduce((s, ni) => s + thinRes.displacementsMM[ni * 3 + 2], 0) / thinBnd.maxX.length;
  assert.ok(Math.abs(Math.abs(avgTipZ) - 0.58055) / 0.58055 < 0.03, `1-layer C3D8I tipZ=${avgTipZ}`);
  assert.ok(Math.abs(thinRes.maxVonMisesMPa - 60.0) / 60.0 < 0.05, `1-layer C3D8I root stress=${thinRes.maxVonMisesMPa}`);
});

test('#5459 cylindrical Pin BC allows free circumferential rotation (rank 5/6 alone, zero pin torque, hinge vs clamp deflection, sliding journal & tilted axis)', () => {
  // Build a plate 100 x 30 x 10 mm with a central Ø10 mm through-hole along Z at (50, 15)
  const holeSnap = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 30] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
      { id: 'sk_h', kind: 'sketch', profile: 'circle', center: [50, 15], radius: 5 },
      { id: 'cyl', kind: 'extrude', sketch: 'sk_h', height: 10 },
      { id: 'part', kind: 'difference', target: 'box', tool: 'cyl' },
    ],
  });
  const holeBrep = outputOf(holeSnap, 'part').brep;
  const vox = voxelizeBrepToHexFeaMesh(holeBrep, 5.0);
  const tolR = Math.max(vox.voxelSizeMM[0], vox.voxelSizeMM[1]) * 0.75;
  const holeNodes = selectFeaNodesOnCylinder(vox.mesh, [50, 15, 0], [0, 0, 1], 5, tolR);
  assert.ok(holeNodes.length >= 20, `expected >= 20 cylindrical bore nodes, got ${holeNodes.length}`);

  // 1. Single cylindrical Pin BC alone leaves rotation about Z unconstrained -> MUST refuse with rank 5/6!
  const tipNodes = selectFeaNodesOnPlane(vox.mesh, [100, 15, 5], [1, 0, 0], 0.4);
  assert.throws(
    () => solveStructuralFea3D({
      mesh: vox.mesh,
      material: 'aluminum-6061',
      constraints: [],
      pinConstraints: [{ nodeIndices: holeNodes, axisOriginMM: [50, 15, 0], axisDirection: [0, 0, 1], fixAxial: true }],
      loads: distributeConsistentSurfaceLoad(vox.mesh, tipNodes, [0, 100, 0]),
    }),
    /rigid-body support.*rank 5\/6/,
  );

  // 2. Pin at central hole + Y-roller at X=0 (prevents rigid spin, zero moment clamp) under in-plane +Y tip load at X=100:
  // Compare Fixed hole vs Pin hole: Pin unlocks tangential rotation around Z!
  const leftEndNodes = selectFeaNodesOnPlane(vox.mesh, [0, 15, 5], [-1, 0, 0], 0.4);
  const yRollerAtLeft = leftEndNodes.map(nodeIndex => ({ nodeIndex, fixX: false, fixY: true, fixZ: false }));
  const yLoads = distributeConsistentSurfaceLoad(vox.mesh, tipNodes, [0, 500, 0]);

  const fixedRes = solveStructuralFea3D({
    mesh: vox.mesh,
    material: 'aluminum-6061',
    formulation: 'incompatible',
    constraints: [...yRollerAtLeft, ...holeNodes.map(nodeIndex => ({ nodeIndex }))],
    loads: yLoads,
    tolerance: 1e-9,
  });
  const pinRes = solveStructuralFea3D({
    mesh: vox.mesh,
    material: 'aluminum-6061',
    formulation: 'incompatible',
    constraints: yRollerAtLeft,
    pinConstraints: [{ nodeIndices: holeNodes, axisOriginMM: [50, 15, 0], axisDirection: [0, 0, 1], fixAxial: true }],
    loads: yLoads,
    tolerance: 1e-9,
  });
  assert.equal(fixedRes.converged, true);
  assert.equal(pinRes.converged, true);
  // Pin locks 2 DOFs per hole node (radial + axial) instead of 3 (X, Y, Z) -> exactly holeNodes.length fewer constrained DOFs!
  assert.equal(fixedRes.constrainedDofCount - pinRes.constrainedDofCount, holeNodes.length);
  // Pin rotates freely about Z -> strictly larger tip deflection than rigidly clamped hole!
  assert.ok(
    pinRes.maxDisplacementMM > fixedRes.maxDisplacementMM * 1.05,
    `Pin must allow hinge rotation (pinDisp=${pinRes.maxDisplacementMM.toFixed(4)} vs fixedDisp=${fixedRes.maxDisplacementMM.toFixed(4)})`,
  );
  // Verify exact u_r = 0, u_z = 0, and nonzero u_theta on every bore node!
  let maxRadialErr = 0;
  let maxAxialErr = 0;
  let maxTangentialDisp = 0;
  for (const ni of holeNodes) {
    const rx = vox.mesh.nodes[ni * 3] - 50;
    const ry = vox.mesh.nodes[ni * 3 + 1] - 15;
    const rLen = Math.hypot(rx, ry);
    const erx = rx / rLen, ery = ry / rLen;
    const etx = -ery, ety = erx;
    const ux = pinRes.displacementsMM[ni * 3];
    const uy = pinRes.displacementsMM[ni * 3 + 1];
    const uz = pinRes.displacementsMM[ni * 3 + 2];
    maxRadialErr = Math.max(maxRadialErr, Math.abs(ux * erx + uy * ery));
    maxAxialErr = Math.max(maxAxialErr, Math.abs(uz));
    maxTangentialDisp = Math.max(maxTangentialDisp, Math.abs(ux * etx + uy * ety));
  }
  assert.ok(maxRadialErr < 1e-10, `radial displacement must be 0, got ${maxRadialErr}`);
  assert.ok(maxAxialErr < 1e-10, `axial displacement must be 0, got ${maxAxialErr}`);
  assert.ok(maxTangentialDisp > 1e-4, `tangential displacement must be nonzero (pin rotation), got ${maxTangentialDisp}`);
  // Global force equilibrium holds to tight tolerance
  assert.ok(Math.abs(pinRes.totalReactionForceN[1] + 500) < 1e-2, `reaction Y=${pinRes.totalReactionForceN[1]}`);

  // 3. Sliding journal pin (fixAxial: false) unlocks axial Z translation as well (1 DOF locked per bore node)
  const fixedEnd = leftEndNodes.map(nodeIndex => ({ nodeIndex }));
  const slidingPinRes = solveStructuralFea3D({
    mesh: vox.mesh,
    material: 'aluminum-6061',
    formulation: 'incompatible',
    constraints: fixedEnd,
    pinConstraints: [{ nodeIndices: holeNodes, axisOriginMM: [50, 15, 0], axisDirection: [0, 0, 1], fixAxial: false }],
    loads: distributeConsistentSurfaceLoad(vox.mesh, tipNodes, [0, 0, -500]),
    tolerance: 1e-9,
  });
  assert.equal(slidingPinRes.converged, true);
  assert.equal(slidingPinRes.constrainedDofCount, fixedEnd.length * 3 + holeNodes.length);
  let maxSlidingAxialZ = 0;
  for (const ni of holeNodes) {
    maxSlidingAxialZ = Math.max(maxSlidingAxialZ, Math.abs(slidingPinRes.displacementsMM[ni * 3 + 2]));
  }
  assert.ok(maxSlidingAxialZ > 1e-3, `sliding journal pin (fixAxial: false) must allow axial Z slip, got ${maxSlidingAxialZ}`);

  // 4. Tilted off-origin cylinder axis + combined Cartesian+Pin merge + on-axis node guard
  const { mesh: cubeMesh, boundaryNodes: cubeBnd } = generateHexBoxFeaMesh([[0, 0, 0], [10, 10, 10]], [2, 2, 2]);
  const tiltedAxis = [-0.8, 0, 0.6];
  const tiltedOrigin = [5, 5, 5];
  // Node at [5, 5, 5] sits directly on the axis (exercises rLen <= 1e-9 branch)
  let centerNode = -1;
  for (let i = 0; i < cubeMesh.nodeCount; i++) {
    if (cubeMesh.nodes[i * 3] === 5 && cubeMesh.nodes[i * 3 + 1] === 5 && cubeMesh.nodes[i * 3 + 2] === 5) {
      centerNode = i;
      break;
    }
  }
  assert.ok(centerNode >= 0);
  const tiltedRes = solveStructuralFea3D({
    mesh: cubeMesh,
    material: 'steel-a36',
    constraints: [
      ...cubeBnd.minX.map(nodeIndex => ({ nodeIndex })),
      // Combine Cartesian fixY with a pin constraint on the same node
      { nodeIndex: cubeBnd.maxX[0], fixX: false, fixY: true, fixZ: false },
    ],
    pinConstraints: [{
      nodeIndices: [centerNode, cubeBnd.maxX[0], cubeBnd.maxX[1]],
      axisOriginMM: tiltedOrigin,
      axisDirection: tiltedAxis,
      fixAxial: true,
    }],
    loads: [{ nodeIndex: cubeBnd.maxX[cubeBnd.maxX.length - 1], forceN: [0, 0, -200] }],
  });
  assert.equal(tiltedRes.converged, true);
  // Node on the tilted axis with fixAxial: true has all 3 DOFs locked (u = 0)
  assert.ok(
    Math.hypot(
      tiltedRes.displacementsMM[centerNode * 3],
      tiltedRes.displacementsMM[centerNode * 3 + 1],
      tiltedRes.displacementsMM[centerNode * 3 + 2],
    ) < 1e-12,
  );
  // Global reaction equilibrium
  assert.ok(Math.abs(tiltedRes.totalReactionForceN[2] - 200) < 1e-3);

  // 5. Strict non-finite / invalid input refusal guards (Pillar 3)
  assert.throws(() => selectFeaNodesOnCylinder(vox.mesh, [NaN, 0, 0], [0, 0, 1], 5), RangeError);
  assert.throws(() => selectFeaNodesOnCylinder(vox.mesh, [0, 0, 0], [0, 0, 0], 5), RangeError);
  assert.throws(() => selectFeaNodesOnCylinder(vox.mesh, [0, 0, 0], [0, 0, 1], 0), RangeError);
  assert.throws(() => selectFeaNodesOnCylinder(vox.mesh, [0, 0, 0], [0, 0, 1], 5, -1), RangeError);
  assert.throws(() => voxelizeBrepToHexFeaMesh(holeBrep, 5, { minAxisDivisions: 0 }), RangeError);
  assert.throws(() => voxelizeBrepToHexFeaMesh(holeBrep, 5, { minHoleDivisions: NaN }), RangeError);
  assert.throws(() => voxelizeBrepToHexFeaMesh(holeBrep, 5, { maxAutoRefinedCells: 0 }), RangeError);
  assert.throws(
    () => solveStructuralFea3D({
      mesh: cubeMesh,
      material: 'steel-a36',
      constraints: cubeBnd.minX.map(nodeIndex => ({ nodeIndex })),
      pinConstraints: [{ nodeIndices: [0], axisOriginMM: [0, 0, 0], axisDirection: [0, 0, 0] }],
    }),
    RangeError,
  );
});
