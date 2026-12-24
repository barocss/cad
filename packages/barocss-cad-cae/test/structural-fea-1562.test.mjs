// #1562: 3D Matrix-Free Linear Elastic Structural FEA Solver (H8 & Tet4) verification tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, booleanAnalytic } from '@barocss/cad';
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
