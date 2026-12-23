import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart } from '@barocss/cad';
import {
  generateHexBoxFeaMesh,
  generateTetBoxFeaMesh,
  exportCalculixDeck,
  exportOpenFoamCase,
  exportElmerSif,
  parseLegacyVtkAscii,
  parseCalculixDat,
  parseCalculixFrd,
  externalSolverResultToEngineeringReport,
  generateDesignSweepSamples,
  extractParetoFrontier,
  runDesignSweep,
  SHEET_FORMING_MATERIALS,
  generateHollomonPlasticCurve,
  exportCalculixFormingDeck,
  buildSeesawFormingCalculixJob,
} from '../dist/index.js';
import {
  exportCalculixDeck as exportCalculixSubpath,
  parseCalculixFrd as parseFrdSubpath,
  generateHollomonPlasticCurve as generateHollomonSubpath,
  exportCalculixFormingDeck as exportFormingSubpath,
  buildSeesawFormingCalculixJob as buildSeesawSubpath,
} from '../dist/analysis/solver-bridge.js';

test('#3371 solver-bridge: CalculiX (.inp) exporter emits deterministic C3D8/C3D4 static & frequency decks', () => {
  assert.equal(exportCalculixDeck, exportCalculixSubpath);
  assert.equal(parseCalculixFrd, parseFrdSubpath);

  const hexBox = generateHexBoxFeaMesh([[0, 0, 0], [100, 20, 10]], [4, 2, 1]);
  const fixed = hexBox.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex }));
  const loads = hexBox.boundaryNodes.maxX.map(nodeIndex => ({
    nodeIndex,
    forceN: [0, 0, -250 / hexBox.boundaryNodes.maxX.length],
  }));

  const deckA = exportCalculixDeck({
    jobName: 'cantilever_beam',
    mesh: hexBox.mesh,
    material: 'aluminum-6061',
    fixedConstraints: fixed,
    nodalLoads: loads,
    gravityMmPerS2: [0, 0, -9806.65],
    pressureLoads: [{ elementIndices: [0, 1], faceLabel: 'P2', pressureMPa: 1.25 }],
  });
  const deckB = exportCalculixDeck({
    jobName: 'cantilever_beam',
    mesh: hexBox.mesh,
    material: 'aluminum-6061',
    fixedConstraints: fixed,
    nodalLoads: loads,
    gravityMmPerS2: [0, 0, -9806.65],
    pressureLoads: [{ elementIndices: [0, 1], faceLabel: 'P2', pressureMPa: 1.25 }],
  });

  assert.equal(deckA.solver, 'calculix');
  assert.equal(deckA.entryFile, 'cantilever_beam.inp');
  assert.equal(deckA.files['cantilever_beam.inp'], deckB.files['cantilever_beam.inp']);
  assert.equal(deckA.meshStats.nodeCount, hexBox.mesh.nodeCount);
  assert.equal(deckA.meshStats.elementCount, hexBox.mesh.elementCount);
  assert.equal(deckA.meshStats.elementKind, 'C3D8');

  const inp = deckA.files['cantilever_beam.inp'];
  assert.match(inp, /\*NODE, NSET=NALL/);
  assert.match(inp, /\*ELEMENT, TYPE=C3D8, ELSET=EALL/);
  assert.match(inp, /\*ELASTIC\n68900, 0\.33/);
  assert.match(inp, /\*DENSITY\n2\.700000e-9/);
  assert.match(inp, /\*BOUNDARY/);
  assert.match(inp, /\*STATIC/);
  assert.match(inp, /\*CLOAD/);
  assert.match(inp, /\*DLOAD/);
  assert.match(inp, /EALL, GRAV, 9806\.65, 0, 0, -1/);
  assert.match(inp, /1, P2, 1\.25/);
  assert.match(inp, /\*END STEP/);

  // Tet4 + Frequency modal deck
  const tetBox = generateTetBoxFeaMesh([[0, 0, 0], [40, 20, 10]], [2, 1, 1]);
  const modalDeck = exportCalculixDeck({
    jobName: 'modal_tet',
    mesh: tetBox.mesh,
    material: 'steel-a36',
    fixedConstraints: tetBox.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
    analysisType: 'frequency',
    eigenmodes: 8,
  });
  assert.equal(modalDeck.meshStats.elementKind, 'C3D4');
  assert.match(modalDeck.files['modal_tet.inp'], /\*ELEMENT, TYPE=C3D4, ELSET=EALL/);
  assert.match(modalDeck.files['modal_tet.inp'], /\*FREQUENCY\n8/);
});

test('#3371 solver-bridge: OpenFOAM & Elmer pure-TS exporters produce complete deterministic file trees', () => {
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15] },
      { id: 'pad', kind: 'extrude', sketch: 's', height: 25 },
    ],
  });
  const brep = part.outputs[0].brep;

  const foam = exportOpenFoamCase({
    partName: 'aero_fin',
    geometry: brep,
    inletVelocityMPerS: [12, 0, 0],
    cellResolution: [24, 16, 16],
  });
  assert.equal(foam.solver, 'openfoam');
  assert.equal(foam.entryFile, 'system/controlDict');
  for (const key of [
    'constant/triSurface/aero_fin.stl',
    'constant/transportProperties',
    'system/controlDict',
    'system/fvSchemes',
    'system/fvSolution',
    'system/blockMeshDict',
    '0/U',
    '0/p',
  ]) {
    assert.ok(typeof foam.files[key] === 'string' && foam.files[key].length > 50, `missing ${key}`);
  }
  assert.match(foam.files['constant/triSurface/aero_fin.stl'], /^solid aero_fin\n/);
  assert.match(foam.files['constant/triSurface/aero_fin.stl'], /endsolid aero_fin\n$/);
  assert.match(foam.files['system/blockMeshDict'], /hex \(0 1 2 3 4 5 6 7\) \(24 16 16\)/);
  assert.match(foam.files['0/U'], /uniform \(12 0 0\)/);
  assert.ok((foam.meshStats.triangleCount ?? 0) >= 12);
  assert.ok(foam.warnings.some(w => w.includes('Reynolds')), 'high Re should emit turbulence warning');

  const hexBox = generateHexBoxFeaMesh([[0, 0, 0], [50, 20, 10]], [2, 1, 1]);
  const elmer = exportElmerSif({
    jobName: 'thermal_bracket',
    mesh: hexBox.mesh,
    material: 'aluminum-6061',
    physics: 'thermo-mechanical',
    boundaryConditions: [
      { id: 1, name: 'FixedBase', targetBoundaries: [1], displacementX: 0, displacementY: 0, displacementZ: 0, temperatureC: 25 },
      { id: 2, name: 'HeatedTip', targetBoundaries: [2], normalForcePa: -2.5e6, heatFluxWPerM2: 4500 },
    ],
  });
  assert.equal(elmer.solver, 'elmer');
  assert.equal(elmer.entryFile, 'thermal_bracket.sif');
  assert.match(elmer.files['thermal_bracket.sif'], /Procedure = "StressSolve" "StressSolver"/);
  assert.match(elmer.files['thermal_bracket.sif'], /Procedure = "HeatSolve" "HeatSolver"/);
  assert.match(elmer.files['thermal_bracket.sif'], /Youngs modulus = 6\.890000e\+10/);
  assert.ok(elmer.files['mesh/mesh.header'] && elmer.files['mesh/mesh.nodes'] && elmer.files['mesh/mesh.elements']);
});

test('#3371 solver-bridge: VTK ASCII, CalculiX .dat, and CalculiX .frd parsers compute exact von Mises & report fragments', () => {
  // 1. Legacy ASCII VTK with displacement vector, temperature scalar, and 3x3 stress tensor
  const vtk = [
    '# vtk DataFile Version 3.0',
    'Bracket Verification',
    'ASCII',
    'DATASET UNSTRUCTURED_GRID',
    'POINTS 3 float',
    '0 0 0',
    '10 0 0',
    '10 10 0',
    'CELLS 1 4',
    '3 0 1 2',
    'CELL_TYPES 1',
    '5',
    'POINT_DATA 3',
    'VECTORS displacement float',
    '0.0 0.0 0.0',
    '0.03 0.04 0.0',
    '0.06 0.08 0.0',
    'SCALARS temperature float 1',
    'LOOKUP_TABLE default',
    '25.0',
    '48.5',
    '72.0',
    'CELL_DATA 1',
    'TENSORS stress float',
    '120.0 0.0 0.0',
    '0.0 0.0 0.0',
    '0.0 0.0 0.0',
  ].join('\n');

  const vtkRes = parseLegacyVtkAscii(vtk, { yieldStrengthMPa: 276 });
  assert.equal(vtkRes.format, 'vtk-ascii');
  assert.equal(vtkRes.nodeCount, 3);
  assert.equal(vtkRes.cellCount, 1);
  assert.ok(Math.abs((vtkRes.maxDisplacementMM ?? 0) - 0.1) < 1e-9);
  assert.ok(Math.abs((vtkRes.maxVonMisesMPa ?? 0) - 120) < 1e-9);
  assert.ok(Math.abs((vtkRes.minSafetyFactor ?? 0) - 276 / 120) < 1e-9);
  assert.equal(vtkRes.minTemperatureC, 25);
  assert.equal(vtkRes.maxTemperatureC, 72);

  // 2. CalculiX .dat with displacements, stresses (pure shear tau=100 -> von Mises = sqrt(3)*100), and eigenmodes
  const dat = [
    ' displacements (vx,vy,vz) for set NALL and time  0.1000000E+01',
    '',
    '         1  0.000000E+00  0.000000E+00  0.000000E+00',
    '         2  3.000000E-02  4.000000E-02  0.000000E+00',
    '',
    ' stresses (elem, integ.pnt,sxx,syy,szz,sxy,sxz,syz) for set EALL and time  0.1000000E+01',
    '',
    '         1   1  0.000000E+00  0.000000E+00  0.000000E+00  1.000000E+02  0.000000E+00  0.000000E+00',
    '         2   1  8.000000E+01  2.000000E+01  0.000000E+00  0.000000E+00  0.000000E+00  0.000000E+00',
    '',
    '     E I G E N V A L U E   O U T P U T',
    ' MODE NO    EIGENVALUE                       FREQUENCY',
    '                                    REAL PART       IMAGINARY PART',
    '                                   (RAD/TIME)       (CYCLES/TIME)',
    '       1   0.1579137E+07   0.1256637E+04   0.2000000E+03',
    '       2   0.6316547E+07   0.2513274E+04   0.4000000E+03',
  ].join('\n');

  const datRes = parseCalculixDat(dat, { yieldStrengthMPa: 276 });
  assert.ok(Math.abs((datRes.maxDisplacementMM ?? 0) - 0.05) < 1e-9);
  assert.ok(Math.abs((datRes.maxVonMisesMPa ?? 0) - Math.sqrt(3) * 100) < 1e-6);
  assert.equal(datRes.eigenmodes.length, 2);
  assert.ok(Math.abs(datRes.eigenmodes[0].frequencyHz - 200) < 1e-6);

  // 3. CalculiX .frd with packed negative scientific fields + bridge to Engineering Report fragment
  const frd = [
    '    2C                  2                                     1',
    ' -1         1 0.00000E+00 0.00000E+00 0.00000E+00',
    ' -1         2 1.00000E+02 0.00000E+00 0.00000E+00',
    ' -3',
    '  100CL  101 1.000000000                     2                     0    1',
    ' -4  DISP        4    1',
    ' -5  D1          1    2    1    0',
    ' -1         1 0.00000E+00 0.00000E+00 0.00000E+00',
    ' -1         2 0.00000E+00-1.20000E-01-1.60000E-01',
    ' -3',
    '  100CL  101 1.000000000                     2                     0    1',
    ' -4  STRESS      6    1',
    ' -1         1 1.10000E+02-2.00000E+01 0.00000E+00 0.00000E+00 0.00000E+00 0.00000E+00',
    ' -1         2 5.00000E+01 0.00000E+00 0.00000E+00 0.00000E+00 0.00000E+00 0.00000E+00',
    ' -3',
  ].join('\n');

  const frdRes = parseCalculixFrd(frd, { yieldStrengthMPa: 276 });
  assert.equal(frdRes.nodeCount, 2);
  assert.ok(Math.abs((frdRes.maxDisplacementMM ?? 0) - 0.2) < 1e-9);
  // sxx=110, syy=-20, szz=0 -> sqrt(0.5*(130^2 + (-20)^2 + (-110)^2)) = sqrt(14700) ≈ 121.2435565
  assert.ok(Math.abs((frdRes.maxVonMisesMPa ?? 0) - Math.sqrt(14700)) < 1e-6);

  const fragment = externalSolverResultToEngineeringReport(frdRes, {
    targetSafetyFactor: 1.5,
    maxDisplacementLimitMM: 0.5,
  });
  assert.ok(fragment.fea);
  assert.equal(fragment.fea.bins?.length, 5);
  assert.ok(fragment.fea.minSafetyFactor > 2.2);
  assert.equal(fragment.kpis.filter(k => k.status === 'PASS').length, 2);
});

test('#3371 design-sweep: deterministic Grid & LHS sampling, Pareto frontier, concurrency, and cooperative AbortSignal', async () => {
  // 1. Seeded LHS determinism & exact 1-per-stratum stratification
  const lhsPlan = {
    strategy: 'lhs',
    sampleCount: 10,
    seed: 4242,
    parameters: [
      { name: 'wallMm', min: 2, max: 12, precision: 3 },
      { name: 'ribHeightMm', min: 5, max: 25, precision: 3 },
      { name: 'material', kind: 'discrete', values: ['al6061', 'ti64'] },
    ],
  };
  const s1 = generateDesignSweepSamples(lhsPlan);
  const s2 = generateDesignSweepSamples(lhsPlan);
  assert.deepEqual(s1, s2, 'identical seed must produce identical LHS samples');
  assert.equal(s1.length, 10);

  // Check Latin-Hypercube stratification: every decile [0..9] hit exactly once along wallMm
  const wallBins = new Set(s1.map(v => Math.min(9, Math.floor(((Number(v.wallMm) - 2) / 10) * 10))));
  assert.equal(wallBins.size, 10, 'LHS must hit every stratum exactly once');

  // 2. Parametric Grid sweep with bounded concurrency, constraint filtering, and Pareto frontier
  const sweep = await runDesignSweep({
    strategy: 'grid',
    concurrency: 4,
    parameters: [
      { name: 'thicknessMm', min: 4, max: 12, steps: 5 },
      { name: 'widthMm', min: 20, max: 40, steps: 3 },
    ],
    objectives: [
      { key: 'massGrams', direction: 'min' },
      { key: 'safetyFactor', direction: 'max' },
    ],
    constraints: [{ key: 'safetyFactor', min: 1.5 }],
    evaluate: async params => {
      const t = Number(params.thicknessMm);
      const w = Number(params.widthMm);
      // Cantilever bending physics: mass ~ w*t, section modulus S ~ w*t^2 -> SF ~ w*t^2 / 1400
      const massGrams = 0.27 * 80 * w * t / 10;
      const safetyFactor = (w * t * t) / 1400;
      return { metrics: { massGrams, safetyFactor } };
    },
  });

  assert.equal(sweep.totalPlanned, 15);
  assert.equal(sweep.completedCount, 15);
  assert.equal(sweep.failedCount, 0);
  assert.equal(sweep.aborted, false);
  assert.ok(sweep.feasibleCount > 0 && sweep.feasibleCount < 15);
  assert.ok(sweep.paretoFrontier.length >= 2);
  assert.ok(sweep.recommended !== null && sweep.recommended.paretoOptimal);

  // Verify Pareto optimality mathematically: no feasible candidate dominates any frontier point
  const feasible = sweep.evaluations.filter(e => e.feasible);
  for (const frontPt of sweep.paretoFrontier) {
    for (const other of feasible) {
      const strictlyBetterAll =
        other.metrics.massGrams <= frontPt.metrics.massGrams + 1e-12 &&
        other.metrics.safetyFactor >= frontPt.metrics.safetyFactor - 1e-12 &&
        (other.metrics.massGrams < frontPt.metrics.massGrams - 1e-12 ||
          other.metrics.safetyFactor > frontPt.metrics.safetyFactor + 1e-12);
      assert.equal(strictlyBetterAll, false, 'frontier candidate must never be dominated');
    }
  }

  // Verify frontier is sorted by primary objective (massGrams ascending) and monotonically increasing safetyFactor
  for (let i = 1; i < sweep.paretoFrontier.length; i++) {
    assert.ok(sweep.paretoFrontier[i].metrics.massGrams >= sweep.paretoFrontier[i - 1].metrics.massGrams);
    assert.ok(sweep.paretoFrontier[i].metrics.safetyFactor >= sweep.paretoFrontier[i - 1].metrics.safetyFactor);
  }

  // 3. Cooperative AbortSignal returns partial completed results cleanly
  const ac = new AbortController();
  let seen = 0;
  const partial = await runDesignSweep({
    strategy: 'lhs',
    sampleCount: 20,
    seed: 99,
    concurrency: 1,
    signal: ac.signal,
    parameters: [{ name: 'x', min: 1, max: 10 }],
    objectives: [{ key: 'cost', direction: 'min' }],
    evaluate: params => {
      seen++;
      if (seen >= 5) ac.abort('user-stop');
      return { metrics: { cost: Number(params.x) * 2 } };
    },
  });
  assert.equal(partial.aborted, true);
  assert.equal(partial.completedCount, 5);
  assert.equal(partial.paretoFrontier.length, 1);

  // Direct extractParetoFrontier rank sorting check
  const ranked = extractParetoFrontier(
    [
      { sampleIndex: 0, params: { a: 1 }, metrics: { mass: 10, sf: 2.0 } },
      { sampleIndex: 1, params: { a: 2 }, metrics: { mass: 15, sf: 3.5 } },
      { sampleIndex: 2, params: { a: 3 }, metrics: { mass: 18, sf: 2.0 } }, // dominated by 0 & 1
    ],
    [
      { key: 'mass', direction: 'min' },
      { key: 'sf', direction: 'max' },
    ],
  );
  assert.deepEqual(ranked.frontier.map(x => x.sampleIndex), [0, 1]);
  assert.equal(ranked.ranked[2].paretoRank, 1);
  assert.equal(ranked.ranked[2].paretoOptimal, false);
});

test('#5239 solver-bridge: generateHollomonPlasticCurve produces strictly monotonic curves and rejects malformed inputs', () => {
  assert.equal(generateHollomonPlasticCurve, generateHollomonSubpath);
  assert.equal(exportCalculixFormingDeck, exportFormingSubpath);
  assert.equal(buildSeesawFormingCalculixJob, buildSeesawSubpath);

  for (const [id, mat] of Object.entries(SHEET_FORMING_MATERIALS)) {
    const curve = generateHollomonPlasticCurve(id, { pointCount: 14, maxPlasticStrain: 0.4 });
    assert.equal(curve.length, 14);
    assert.equal(curve[0].plasticStrain, 0);
    assert.equal(curve[0].stressMPa, mat.yieldStrengthMPa);
    assert.ok(Math.abs(curve[curve.length - 1].plasticStrain - 0.4) < 1e-12);
    for (let i = 1; i < curve.length; i++) {
      assert.ok(curve[i].plasticStrain > curve[i - 1].plasticStrain, `${id}: plasticStrain strictly increasing`);
      assert.ok(curve[i].stressMPa >= curve[i - 1].stressMPa, `${id}: stressMPa monotonically non-decreasing`);
    }
    if (mat.strainHardeningN > 0 && mat.ultimateTensileMPa > mat.yieldStrengthMPa) {
      assert.ok(curve[curve.length - 1].stressMPa > mat.yieldStrengthMPa, `${id}: strain hardening increases flow stress`);
    }
  }

  // Perfectly plastic custom material (n = 0)
  const perfPlastic = generateHollomonPlasticCurve({
    elasticModulusMPa: 200000,
    yieldStrengthMPa: 250,
    ultimateTensileMPa: 250,
    strainHardeningN: 0,
  }, { pointCount: 5, maxPlasticStrain: 0.2 });
  assert.equal(perfPlastic.length, 5);
  assert.ok(perfPlastic.every(p => p.stressMPa === 250));

  // Valid custom curve passthrough
  const custom = generateHollomonPlasticCurve('dc04-mild-steel', {
    customPoints: [
      { stressMPa: 185, plasticStrain: 0 },
      { stressMPa: 240, plasticStrain: 0.05 },
      { stressMPa: 310, plasticStrain: 0.2 },
    ],
  });
  assert.equal(custom.length, 3);
  assert.equal(custom[2].stressMPa, 310);

  // Validation guards (RangeError)
  assert.throws(() => generateHollomonPlasticCurve('nonexistent-alloy'), RangeError);
  assert.throws(() => generateHollomonPlasticCurve({
    elasticModulusMPa: -100,
    yieldStrengthMPa: 200,
    ultimateTensileMPa: 300,
    strainHardeningN: 0.2,
  }), RangeError);
  assert.throws(() => generateHollomonPlasticCurve({
    elasticModulusMPa: 200000,
    yieldStrengthMPa: 350,
    ultimateTensileMPa: 300, // UTS < yield
    strainHardeningN: 0.2,
  }), RangeError);
  assert.throws(() => generateHollomonPlasticCurve({
    elasticModulusMPa: Number.NaN,
    yieldStrengthMPa: 200,
    ultimateTensileMPa: 300,
    strainHardeningN: 0.2,
  }), RangeError);
  assert.throws(() => generateHollomonPlasticCurve('dc04-mild-steel', {
    customPoints: [
      { stressMPa: 200, plasticStrain: 0.01 }, // must start at 0
      { stressMPa: 250, plasticStrain: 0.1 },
    ],
  }), RangeError);
  assert.throws(() => generateHollomonPlasticCurve('dc04-mild-steel', {
    customPoints: [
      { stressMPa: 200, plasticStrain: 0 },
      { stressMPa: 250, plasticStrain: 0.1 },
      { stressMPa: 240, plasticStrain: 0.2 }, // softening / non-monotonic stress
    ],
  }), RangeError);
  assert.throws(() => generateHollomonPlasticCurve('dc04-mild-steel', {
    customPoints: [
      { stressMPa: 200, plasticStrain: 0 },
      { stressMPa: 250, plasticStrain: 0.1 },
      { stressMPa: 260, plasticStrain: 0.1 }, // duplicate plasticStrain
    ],
  }), RangeError);
});

test('#5239 solver-bridge: buildSeesawFormingCalculixJob + exportCalculixFormingDeck emits deterministic 2-step nonlinear forming & springback deck', () => {
  const job = buildSeesawFormingCalculixJob({
    material: 'ss304-stainless',
    thicknessMm: 1.8,
    stripLengthMm: 110,
    stripWidthMm: 24,
    punchStrokeMm: 18,
    rockerSwingDeg: 30,
    frictionMu: 0.15,
    enableSelfContact: true,
  });

  const resA = exportCalculixFormingDeck(job);
  const resB = exportCalculixFormingDeck(job);
  assert.equal(resA.deckText, resB.deckText, 'forming deck export must be byte-deterministic');
  assert.equal(resA.stepCount, 2);
  assert.equal(resA.unitSystem, 'mm-N-MPa');
  assert.equal(resA.contactPairCount, 4);
  assert.equal(resA.hasSelfContact, true);
  assert.equal(resA.hardeningPoints.length, 12);
  assert.equal(resA.hardeningPoints[0].plasticStrain, 0);
  assert.equal(resA.hardeningPoints[0].stressMPa, SHEET_FORMING_MATERIALS['ss304-stainless'].yieldStrengthMPa);
  assert.equal(resA.diagnostics.thicknessMm, 1.8);
  assert.equal(resA.diagnostics.frictionMu, 0.15);
  assert.deepEqual(resA.diagnostics.stepNames, ['FORMING', 'SPRINGBACK']);
  assert.equal(resA.diagnostics.warnings.length, 0);

  const deck = resA.deckText;
  assert.match(deck, /\*\* UNIT SYSTEM: mm-N-MPa/);
  assert.match(deck, /\*NODE, NSET=N_STRIP/);
  assert.match(deck, /\*ELEMENT, TYPE=S4R, ELSET=E_STRIP/);
  assert.match(deck, /\*SHELL SECTION, ELSET=E_STRIP, MATERIAL=SS304-STAINLESS\n1\.8/);
  assert.match(deck, /\*RIGID BODY, NSET=N_PUNCH, REF NODE=/);
  assert.match(deck, /\*ELASTIC\n193000, 0\.29/);
  assert.match(deck, /\*PLASTIC\n260, 0/);
  assert.match(deck, /\*SURFACE, TYPE=ELEMENT, NAME=SURF_STRIP_TOP/);
  assert.match(deck, /\*SURFACE, TYPE=ELEMENT, NAME=SURF_STRIP_LEFT_TIP/);
  assert.match(deck, /\*SURFACE INTERACTION, NAME=INT_STRIP_SELF_CONTACT/);
  assert.match(deck, /\*SURFACE BEHAVIOR, PRESSURE-OVERCLOSURE=LINEAR/);
  assert.match(deck, /\*FRICTION\n0\.15/);
  assert.match(deck, /\*CONTACT PAIR, INTERACTION=INT_PUNCH_STRIP, TYPE=SURFACE TO SURFACE/);
  assert.match(deck, /\*CONTACT PAIR, INTERACTION=INT_STRIP_SELF_CONTACT, TYPE=SURFACE TO SURFACE/);
  assert.match(deck, /\*STEP, NLGEOM, INC=500/);
  assert.match(deck, /\*EL FILE\nS, PEEQ/);
  assert.match(deck, /\*CONTACT FILE\nCDIS, CSTR/);
  assert.match(deck, /\*MODEL CHANGE, TYPE=CONTACT PAIR, REMOVE/);
  assert.match(deck, /\*BOUNDARY, OP=NEW/);

  const stepHeaders = deck.match(/^\*STEP,/gm) ?? [];
  const endSteps = deck.match(/^\*END STEP$/gm) ?? [];
  assert.equal(stepHeaders.length, 2);
  assert.equal(endSteps.length, 2);

  // Without self-contact
  const noSelfJob = buildSeesawFormingCalculixJob({ enableSelfContact: false, frictionMu: 0 });
  const noSelfRes = exportCalculixFormingDeck(noSelfJob);
  assert.equal(noSelfRes.hasSelfContact, false);
  assert.equal(noSelfRes.contactPairCount, 3);
  assert.match(noSelfRes.deckText, /\*FRICTION\n0/);

  // Solid element (C3D8R) forming strip support
  const solidDeck = exportCalculixFormingDeck({
    jobName: 'solid_strip_test',
    thicknessMm: 2.0,
    frictionMu: 0.1,
    bodies: [
      {
        id: 'strip',
        role: 'strip',
        elementType: 'C3D8R',
        nodes: [
          0, 0, 0,  10, 0, 0,  10, 10, 0,  0, 10, 0,
          0, 0, 2,  10, 0, 2,  10, 10, 2,  0, 10, 2,
        ],
        elements: [0, 1, 2, 3, 4, 5, 6, 7],
      },
      {
        id: 'punch',
        role: 'punch',
        rigid: true,
        elementType: 'S3',
        nodes: [2, 2, 2.1,  8, 2, 2.1,  5, 8, 2.1],
        elements: [0, 1, 2],
        refNodeMm: [5, 4, 5],
      },
    ],
    surfaces: [
      { name: 'PUNCH_BOT', bodyId: 'punch', elementIndices: [0], faceLabel: 'SNEG' },
      { name: 'STRIP_TOP', bodyId: 'strip', elementIndices: [0], faceLabel: 'S2' },
    ],
    contactPairs: [{ masterSurface: 'PUNCH_BOT', slaveSurface: 'STRIP_TOP' }],
    formingBoundaryConditions: [{ bodyId: 'punch', dofStart: 3, dofEnd: 3, value: -5 }],
  });
  assert.match(solidDeck.deckText, /\*ELEMENT, TYPE=C3D8R, ELSET=E_STRIP/);
  assert.match(solidDeck.deckText, /\*SOLID SECTION, ELSET=E_STRIP, MATERIAL=/);
  assert.match(solidDeck.deckText, /\*ELEMENT, TYPE=S3, ELSET=E_PUNCH/);
  assert.ok(solidDeck.diagnostics.warnings.length === 1, 'missing springback BCs emits auto-pin warning');

  // Negative validation guards (RangeError)
  assert.throws(() => exportCalculixFormingDeck({ ...job, thicknessMm: 0 }), RangeError);
  assert.throws(() => exportCalculixFormingDeck({ ...job, thicknessMm: -1 }), RangeError);
  assert.throws(() => exportCalculixFormingDeck({ ...job, frictionMu: -0.05 }), RangeError);
  assert.throws(() => exportCalculixFormingDeck({ ...job, contactPairs: [] }), RangeError);
  assert.throws(() => exportCalculixFormingDeck({
    ...job,
    contactPairs: [{ masterSurface: 'MISSING_SURF', slaveSurface: 'SURF_STRIP_TOP' }],
  }), RangeError);
  assert.throws(() => exportCalculixFormingDeck({
    ...job,
    plasticCurve: [
      { stressMPa: 200, plasticStrain: 0 },
      { stressMPa: 180, plasticStrain: 0.1 },
    ],
  }), RangeError);
  assert.throws(() => buildSeesawFormingCalculixJob({ thicknessMm: Number.NaN }), RangeError);
  assert.throws(() => buildSeesawFormingCalculixJob({ frictionMu: -0.1 }), RangeError);
  assert.throws(() => buildSeesawFormingCalculixJob({ stripSegmentsLength: 2 }), RangeError);
});
