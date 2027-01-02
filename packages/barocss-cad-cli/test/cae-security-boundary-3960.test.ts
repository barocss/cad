import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  analyzeFeaForDoc,
  analyzeThermalForDoc,
  analyzeToleranceStackUp,
} from '../src/cae.ts';
import { createMcpDispatcher } from '../src/mcp.ts';
import { CliRefusalError } from '../src/refusal.ts';

function makeBoxDoc(width = 40, depth = 20, height = 10): StudioDoc {
  const doc = emptyDoc();
  return {
    ...doc,
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [width, depth] } as never,
      { id: 'n1', kind: 'extrude', sketch: 0, height } as never,
    ],
  };
}

function makeTaperedWedgeDoc(): StudioDoc {
  // Right triangle in XY: (0,0)-(40,0)-(0,20), extruded Z=[0,10].
  // With voxelSizeMM=5, the +x apex (x=40, y=0) has 0 interior voxel centers in the final X column -> loadNodes.length === 0!
  const doc = emptyDoc();
  return {
    ...doc,
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'polygon', points: [[0, 0], [40, 0], [0, 20]] } as never,
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 } as never,
    ],
  };
}

function assertCliRefusal(fn: () => unknown, expectedCode: string): void {
  assert.throws(
    fn,
    (err: unknown) => {
      assert.ok(err instanceof CliRefusalError, `expected CliRefusalError, got ${String(err)}`);
      assert.equal(err.refusal.code, expectedCode, `expected code ${expectedCode}, got ${err.refusal.code}: ${err.refusal.message}`);
      return true;
    },
  );
}

test('#3960 prototype-chain keys and unknown materials/faces are rejected with CliRefusalError', () => {
  const box = makeBoxDoc();

  for (const protoKey of ['toString', 'constructor', 'valueOf', '__proto__', 'hasOwnProperty']) {
    assertCliRefusal(() => analyzeFeaForDoc(box, { fixedFace: protoKey as never }), 'INVALID_FACE_SIDE');
    assertCliRefusal(() => analyzeFeaForDoc(box, { loadFace: protoKey as never }), 'INVALID_FACE_SIDE');
    assertCliRefusal(() => analyzeFeaForDoc(box, { material: protoKey as never }), 'INVALID_MATERIAL');
    assertCliRefusal(() => analyzeThermalForDoc(box, { material: protoKey as never }), 'INVALID_MATERIAL');
    assertCliRefusal(
      () => analyzeThermalForDoc(box, {
        boundaries: { [protoKey]: { kind: 'fixed', tempC: 50 } } as never,
      }),
      'INVALID_THERMAL_BOUNDARIES',
    );
  }

  // Unregistered material presets must refuse instead of silently falling back to aluminum-6061.
  assertCliRefusal(() => analyzeFeaForDoc(box, { material: 'unobtainium-999' as never }), 'INVALID_MATERIAL');
  assertCliRefusal(() => analyzeThermalForDoc(box, { material: 'unobtainium-999' as never }), 'INVALID_MATERIAL');
  assertCliRefusal(() => analyzeFeaForDoc(box, { fixedFace: '' as never }), 'INVALID_FACE_SIDE');
});

test('#3960 analyzeFeaForDoc refuses loadNodes === 0, non-finite vectors, and out-of-range voxel/FoS inputs', () => {
  const box = makeBoxDoc();
  const wedge = makeTaperedWedgeDoc();

  // 1. Tapered wedge with coarse voxel misses +x apex -> loadNodes.length === 0 must throw FEA_NO_LOAD_NODES (never false PASS!)
  assertCliRefusal(
    () => analyzeFeaForDoc(wedge, {
      voxelSizeMM: 5,
      fixedFace: '-x',
      loadFace: '+x',
      loadForceN: [0, 0, -100],
    }),
    'FEA_NO_LOAD_NODES',
  );

  // Explicit gravity-only self-weight analysis (loadForceN = [0,0,0] + non-zero gravity) still succeeds on the wedge!
  const gravOnly = analyzeFeaForDoc(wedge, {
    voxelSizeMM: 5,
    fixedFace: '-x',
    loadFace: '+x',
    loadForceN: [0, 0, 0],
    gravityMPerS2: [0, 0, -9.81],
  });
  assert.equal(gravOnly.ok, true);
  assert.equal(gravOnly.converged, true);

  // 2. Non-finite or wrong-length loadForceN / gravityMPerS2
  for (const badVec of [[Number.NaN, 0, 0], [0, Number.POSITIVE_INFINITY, 0], [0, 0], [1, 2, 3, 4], 'invalid']) {
    assertCliRefusal(() => analyzeFeaForDoc(box, { loadForceN: badVec as never }), 'INVALID_FEA_INPUT');
    assertCliRefusal(() => analyzeFeaForDoc(box, { gravityMPerS2: badVec as never }), 'INVALID_FEA_INPUT');
  }

  // 3. Schema range violations for voxelSizeMM (> 0.1) and targetSafetyFactor (> 0)
  for (const badVoxel of [0, -5, 0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assertCliRefusal(() => analyzeFeaForDoc(box, { voxelSizeMM: badVoxel }), 'INVALID_VOXEL_SIZE');
  }
  for (const badFos of [0, -1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assertCliRefusal(() => analyzeFeaForDoc(box, { targetSafetyFactor: badFos }), 'INVALID_TARGET_SAFETY_FACTOR');
  }
});

test('#3960 analyzeThermalForDoc refuses non-finite resolution, invalid/empty user boundaries, and non-finite scalars', () => {
  const box = makeBoxDoc();

  // 1. Resolution validation (3 finite integers in [2, 32])
  for (const badRes of [
    [Number.NaN, 6, 6],
    [6, Number.POSITIVE_INFINITY, 6],
    [1, 6, 6],
    [64, 6, 6],
    [6.5, 6, 6],
    [6, 6],
    [6, 6, 6, 6],
  ]) {
    assertCliRefusal(() => analyzeThermalForDoc(box, { resolution: badRes as never }), 'INVALID_THERMAL_RESOLUTION');
  }

  // 2. User-supplied boundaries with unknown face, empty object, unknown kind, or non-finite numeric fields must refuse (no fallback to defaults!)
  assertCliRefusal(() => analyzeThermalForDoc(box, { boundaries: {} }), 'INVALID_THERMAL_BOUNDARIES');
  assertCliRefusal(
    () => analyzeThermalForDoc(box, { boundaries: { unknownFace: { kind: 'fixed', tempC: 25 } } as never }),
    'INVALID_THERMAL_BOUNDARIES',
  );
  assertCliRefusal(
    () => analyzeThermalForDoc(box, { boundaries: { '-x': { kind: 'fixed', tempC: Number.NaN } } as never }),
    'INVALID_THERMAL_BOUNDARIES',
  );
  assertCliRefusal(
    () => analyzeThermalForDoc(box, { boundaries: { '+x': { kind: 'heat-flux', fluxWPerM2: Number.POSITIVE_INFINITY } } as never }),
    'INVALID_THERMAL_BOUNDARIES',
  );
  assertCliRefusal(
    () => analyzeThermalForDoc(box, { boundaries: { '+x': { kind: 'convection', hWPerM2K: Number.NaN, ambientTempC: 25 } } as never }),
    'INVALID_THERMAL_BOUNDARIES',
  );
  assertCliRefusal(
    () => analyzeThermalForDoc(box, { boundaries: { '+x': { kind: 'convection', hWPerM2K: -10, ambientTempC: 25 } } as never }),
    'INVALID_THERMAL_BOUNDARIES',
  );
  assertCliRefusal(
    () => analyzeThermalForDoc(box, { boundaries: { '+x': { kind: 'convection', hWPerM2K: 15, ambientTempC: Number.NEGATIVE_INFINITY } } as never }),
    'INVALID_THERMAL_BOUNDARIES',
  );
  assertCliRefusal(
    () => analyzeThermalForDoc(box, { boundaries: { '-x': { kind: 'bogus' } } as never }),
    'INVALID_THERMAL_BOUNDARIES',
  );

  // 3. Non-finite scalar parameters
  assertCliRefusal(() => analyzeThermalForDoc(box, { volumetricHeatWPerM3: Number.NaN }), 'INVALID_THERMAL_INPUT');
  assertCliRefusal(() => analyzeThermalForDoc(box, { initialTempC: Number.POSITIVE_INFINITY }), 'INVALID_THERMAL_INPUT');
  assertCliRefusal(() => analyzeThermalForDoc(box, { durationSec: 0 }), 'INVALID_THERMAL_INPUT');
  assertCliRefusal(() => analyzeThermalForDoc(box, { durationSec: Number.NaN }), 'INVALID_THERMAL_INPUT');
  assertCliRefusal(() => analyzeThermalForDoc(box, { maxAllowedTempC: Number.NaN }), 'INVALID_THERMAL_INPUT');

  // 4. Omitting boundaries still cleanly applies defaults
  const okThermal = analyzeThermalForDoc(box, { resolution: [6, 4, 4] });
  assert.equal(okThermal.ok, true);
  assert.equal(okThermal.converged, true);
});

test('#3960 analyzeToleranceStackUp refuses non-positive or non-finite explicit targetCpk', () => {
  const validContributors = [
    { id: 'housing', name: 'Housing', nominal: 50, plusTol: 0.05, minusTol: 0.05, sensitivity: 1 },
    { id: 'shaft', name: 'Shaft', nominal: 49.5, plusTol: 0.04, minusTol: 0.04, sensitivity: -1 },
  ];

  for (const badCpk of [0, -1.33, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assertCliRefusal(
      () => analyzeToleranceStackUp({
        contributors: validContributors,
        spec: { lsl: 0.2, usl: 0.8, target: 0.5 },
        targetCpk: badCpk,
      }),
      'INVALID_TARGET_CPK',
    );
  }

  // Omitting targetCpk defaults cleanly to 1.33
  const okTol = analyzeToleranceStackUp({
    contributors: validContributors,
    spec: { lsl: 0.2, usl: 0.8, target: 0.5 },
  });
  assert.equal(okTol.ok, true);
  assert.equal(okTol.targetCpk, 1.33);
});

test('#3960 MCP dispatcher returns structured refusals for invalid CAE inputs end-to-end', async () => {
  const dispatcher = await createMcpDispatcher({ toolExposure: 'full' });
  await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'doc_create', arguments: {} },
  });
  await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'feature_add',
      arguments: {
        features: [
          { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] },
          { kind: 'extrude', sketch: 0, height: 10 },
        ],
      },
    },
  });

  const badMat = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'analyze_fea', arguments: { material: 'constructor' } },
  });
  assert.equal((badMat?.result as { isError: boolean }).isError, true);

  const badBound = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'analyze_thermal',
      arguments: { boundaries: { toString: { kind: 'fixed', tempC: 40 } } },
    },
  });
  assert.equal((badBound?.result as { isError: boolean }).isError, true);

  const badCpk = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: {
      name: 'analyze_tolerance',
      arguments: {
        contributors: [{ id: 'a', name: 'A', nominal: 10, plusTol: 0.1, minusTol: 0.1 }],
        targetCpk: -2,
      },
    },
  });
  assert.equal((badCpk?.result as { isError: boolean }).isError, true);

  // #6613 MCP analyze_fea structured refusals for fixedFace === loadFace and zero load
  const sameFaceRes = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: {
      name: 'analyze_fea',
      arguments: { fixedFace: '-x', loadFace: '-x', loadForceN: [0, 0, -100], voxelSizeMM: 5 },
    },
  });
  assert.equal((sameFaceRes?.result as { isError: boolean }).isError, true);
  assert.match(JSON.stringify(sameFaceRes?.result), /INVALID_BOUNDARY_CONDITION/);

  const zeroLoadRes = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: {
      name: 'analyze_fea',
      arguments: { fixedFace: '-x', loadFace: '+x', loadForceN: [0, 0, 0], voxelSizeMM: 5 },
    },
  });
  assert.equal((zeroLoadRes?.result as { isError: boolean }).isError, true);
  assert.match(JSON.stringify(zeroLoadRes?.result), /ZERO_LOAD/);

  // #6614 MCP analyze_tolerance with omitted spec returns passed: null and worstCase.passesSpec: null
  const noSpecTol = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 8,
    method: 'tools/call',
    params: {
      name: 'analyze_tolerance',
      arguments: {
        contributors: [{ id: 'A', name: 'a', nominal: 100, plusTol: 5, minusTol: 5, sensitivity: 1 }],
      },
    },
  });
  assert.equal((noSpecTol?.result as { isError: boolean }).isError, false, JSON.stringify(noSpecTol));
  const noSpecContent = (noSpecTol?.result as { structuredContent: Record<string, unknown> }).structuredContent;
  assert.equal(noSpecContent.passed, null);
  assert.equal((noSpecContent.worstCase as { passesSpec: unknown }).passesSpec, null);
  assert.equal((noSpecContent.rss as { passesSpec: unknown }).passesSpec, null);
});

test('#6613 analyzeFeaForDoc refuses fixedFace===loadFace and zero/near-zero loads with CliRefusalError instead of Evidence [UNOBSERVED_PASS]', () => {
  const beam = makeBoxDoc(80, 16, 12);

  // 1. Explicit fixedFace === loadFace with surface load
  assertCliRefusal(
    () => analyzeFeaForDoc(beam, {
      material: 'aluminum-6061',
      voxelSizeMM: 4,
      fixedFace: '-x',
      loadFace: '-x',
      loadForceN: [0, 0, -100],
    }),
    'INVALID_BOUNDARY_CONDITION',
  );

  // 2. Implicit collision: fixedFace: '+x' collides with default loadFace: '+x' under default force
  assertCliRefusal(
    () => analyzeFeaForDoc(beam, {
      material: 'aluminum-6061',
      voxelSizeMM: 4,
      fixedFace: '+x',
    }),
    'INVALID_BOUNDARY_CONDITION',
  );

  // 3. Explicit fixedFace === loadFace even when gravity is present
  assertCliRefusal(
    () => analyzeFeaForDoc(beam, {
      material: 'aluminum-6061',
      voxelSizeMM: 4,
      fixedFace: '-x',
      loadFace: '-x',
      loadForceN: [0, 0, 0],
      gravityMPerS2: [0, 0, -9.81],
    }),
    'INVALID_BOUNDARY_CONDITION',
  );

  // 4. Zero loadForceN with no gravity (or zero gravity)
  assertCliRefusal(
    () => analyzeFeaForDoc(beam, {
      material: 'aluminum-6061',
      voxelSizeMM: 4,
      fixedFace: '-x',
      loadFace: '+x',
      loadForceN: [0, 0, 0],
    }),
    'ZERO_LOAD',
  );
  assertCliRefusal(
    () => analyzeFeaForDoc(beam, {
      material: 'aluminum-6061',
      voxelSizeMM: 4,
      fixedFace: '-x',
      loadFace: '+x',
      loadForceN: [0, 0, 0],
      gravityMPerS2: [0, 0, 0],
    }),
    'ZERO_LOAD',
  );

  // 5. Sub-threshold load below solver residual cutoff (fNorm < 1e-18 -> u=0, vm=0) must refuse ZERO_LOAD, never throw UNOBSERVED_PASS
  assertCliRefusal(
    () => analyzeFeaForDoc(beam, {
      material: 'aluminum-6061',
      voxelSizeMM: 4,
      fixedFace: '-x',
      loadFace: '+x',
      loadForceN: [0, 0, -1e-20],
    }),
    'ZERO_LOAD',
  );

  // 6. Gravity-only self-weight analysis on fixedFace: '+x' with omitted loadFace succeeds cleanly with finite FoS & evidence
  const gravPlusX = analyzeFeaForDoc(beam, {
    material: 'aluminum-6061',
    voxelSizeMM: 4,
    fixedFace: '+x',
    loadForceN: [0, 0, 0],
    gravityMPerS2: [0, 0, -9.81],
  });
  assert.equal(gravPlusX.ok, true);
  assert.equal(gravPlusX.converged, true);
  assert.equal(Number.isFinite(gravPlusX.minSafetyFactor), true);
  assert.ok(gravPlusX.evidence);
  assert.equal(gravPlusX.evidence.checks[0]?.status, gravPlusX.passed ? 'PASS' : 'FAIL');
});

test('#6614 analyzeToleranceStackUp returns null passesSpec/passed and NOT_RUN evidence when spec limits are omitted, and handles zero-variance spec cleanly', () => {
  const contributors = [
    { id: 'A', name: 'a', nominal: 100, plusTol: 5, minusTol: 5, sensitivity: 1 },
  ];

  // 1. Omitted spec, empty spec, and target-only spec must NOT claim passed: true or passes_spec: true
  for (const spec of [undefined, {}, { target: 100 }]) {
    const r = analyzeToleranceStackUp({
      contributors,
      ...(spec !== undefined ? { spec } : {}),
    });
    assert.equal(r.ok, true);
    assert.equal(r.worstCase.min, 95);
    assert.equal(r.worstCase.max, 105);
    assert.equal(r.worstCase.halfBand, 5);
    assert.equal(r.worstCase.passesSpec, null);
    assert.equal(r.rss.passesSpec, null);
    assert.equal(r.capability.cp, null);
    assert.equal(r.capability.cpk, null);
    assert.equal(r.capability.estimatedYieldPct, null);
    assert.equal(r.capability.ppmDefect, null);
    assert.equal(r.passed, null);
    assert.ok(r.evidence);
    const primary = r.evidence.checks.find(c => c.id === 'analysis:tolerance');
    assert.equal(primary?.status, 'NOT_RUN');
    assert.equal(primary?.gap, 'not_attempted');
    assert.equal(primary?.observation, undefined);
  }

  // 2. One-sided spec limits still evaluate worstCase.passesSpec, rss.passesSpec, and passed accurately
  const oneSidedPass = analyzeToleranceStackUp({
    contributors,
    spec: { lsl: 90 },
    targetCpk: 1.33,
  });
  assert.equal(oneSidedPass.worstCase.passesSpec, true);
  assert.equal(oneSidedPass.rss.passesSpec, true);
  assert.equal(oneSidedPass.passed, true);
  assert.equal(oneSidedPass.capability.cp, null);
  assert.ok(oneSidedPass.capability.cpk !== null && oneSidedPass.capability.cpk > 1.33);
  assert.equal(oneSidedPass.evidence?.checks[0]?.status, 'PASS');

  const oneSidedFail = analyzeToleranceStackUp({
    contributors,
    spec: { usl: 102 },
    targetCpk: 1.33,
  });
  assert.equal(oneSidedFail.worstCase.passesSpec, false);
  assert.equal(oneSidedFail.passed, false);
  assert.equal(oneSidedFail.evidence?.checks[0]?.status, 'FAIL');

  // 3. Zero-variance contributor with spec limits must not emit Infinity or throw UNOBSERVED_PASS
  const zeroVarPass = analyzeToleranceStackUp({
    contributors: [{ id: 'Z', name: 'zero-tol', nominal: 100, plusTol: 0, minusTol: 0, sensitivity: 1 }],
    spec: { lsl: 95, usl: 105 },
  });
  assert.equal(zeroVarPass.worstCase.passesSpec, true);
  assert.equal(zeroVarPass.rss.passesSpec, true);
  assert.equal(zeroVarPass.passed, true);
  assert.equal(zeroVarPass.capability.cp, null);
  assert.equal(zeroVarPass.capability.cpk, null);
  assert.equal(zeroVarPass.evidence?.checks[0]?.status, 'PASS');
  assert.equal(zeroVarPass.evidence?.checks[0]?.observation?.metric, 'passes_spec');

  const zeroVarFail = analyzeToleranceStackUp({
    contributors: [{ id: 'Z', name: 'zero-tol', nominal: 110, plusTol: 0, minusTol: 0, sensitivity: 1 }],
    spec: { lsl: 95, usl: 105 },
  });
  assert.equal(zeroVarFail.worstCase.passesSpec, false);
  assert.equal(zeroVarFail.passed, false);
  assert.equal(zeroVarFail.evidence?.checks[0]?.status, 'FAIL');
});
