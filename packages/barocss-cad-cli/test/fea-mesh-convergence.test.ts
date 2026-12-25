import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import { withNode } from '@barocss/cad-model/doc/graph';
import {
  CliRefusalError,
  analyzeFeaForDoc,
  analyzeThermalForDoc,
  createMcpDispatcher,
} from '../src/index.ts';

function makeUniformBarDoc() {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [36, 12],
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 0,
    height: 12,
  });
  return doc;
}

function makeHoledBracketDoc() {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [60, 20],
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 0,
    height: 12,
  });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    center: [24, 10],
    radius: 5,
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 2,
    height: 12,
  });
  doc = withNode(doc, {
    kind: 'difference',
    parent: { node: 1, side: 'solid' },
    tool: { node: 3, side: 'solid' },
  });
  return doc;
}

test('analyzeFeaForDoc convergence sweep: holed bracket flags unconverged (never certifies FoS), uniform bar converges cleanly, and 3-level Richardson works', () => {
  // 1. Coarse holed stress-concentration bracket under bending -> MUST flag unconverged even if baseline FoS >= target!
  const holedDoc = makeHoledBracketDoc();
  const holed = analyzeFeaForDoc(holedDoc, {
    material: 'aluminum-6061',
    voxelSizeMM: 6,
    fixedFace: '-x',
    loadFace: '+x',
    loadForceN: [0, 0, -200],
    targetSafetyFactor: 1.5,
    checkConvergence: true,
    convergenceThresholdPct: 5,
    refinementFactor: 0.65,
    levels: 2,
  });
  assert.equal(holed.ok, true);
  assert.equal(holed.converged, true, 'PCG solver converged, proving PCG convergence alone is insufficient');
  assert.ok(holed.minSafetyFactor >= 1.5, 'baseline FoS exceeds target, yet mesh is unconverged');
  assert.equal(holed.meshConverged, false, 'coarse holed bracket must NOT report meshConverged: true');
  assert.equal(holed.safetyStatus, 'unconverged');
  assert.equal(holed.passed, false, 'unconverged mesh must NEVER certify passed: true');
  assert.ok(Array.isArray(holed.warnings) && holed.warnings.length >= 1);
  assert.ok(holed.recommendedVoxelSizeMM !== null && holed.recommendedVoxelSizeMM !== undefined && holed.recommendedVoxelSizeMM < 6);
  assert.equal(holed.meshConvergence?.levels.length, 2);
  assert.ok((holed.meshConvergence?.maxDeltaPct ?? 0) > 5);

  // 2. Uniform bar under pure axial tension -> small delta, converged, zero warnings, passes FoS
  const barDoc = makeUniformBarDoc();
  const uniform = analyzeFeaForDoc(barDoc, {
    material: 'aluminum-6061',
    voxelSizeMM: 6,
    fixedFace: '-x',
    loadFace: '+x',
    loadForceN: [1000, 0, 0],
    targetSafetyFactor: 1.5,
    checkConvergence: true,
    convergenceThresholdPct: 5,
    refinementFactor: 0.67,
    levels: 3,
  });
  assert.equal(uniform.ok, true);
  assert.equal(uniform.meshConverged, true, `expected uniform bar convergence, got: ${JSON.stringify(uniform.meshConvergence)}`);
  assert.equal(uniform.safetyStatus, 'pass');
  assert.equal(uniform.passed, true);
  assert.deepEqual(uniform.warnings, []);
  assert.equal(uniform.recommendedVoxelSizeMM, null);
  assert.equal(uniform.meshConvergence?.levels.length, 3);
  assert.ok(uniform.meshConvergence?.richardson !== undefined);

  // 3. Invalid convergence options refuse cleanly
  assert.throws(
    () => analyzeFeaForDoc(barDoc, { checkConvergence: true, convergenceThresholdPct: 0 }),
    /INVALID_FEA_CONVERGENCE_OPTIONS/,
  );
  assert.throws(
    () => analyzeFeaForDoc(barDoc, { checkConvergence: true, refinementFactor: 0.99 }),
    /INVALID_FEA_CONVERGENCE_OPTIONS/,
  );
});

test('analyzeThermalForDoc & MCP analyze_fea / analyze_thermal expose structured mesh convergence & fea-cae skill documents guidance', async () => {
  const barDoc = makeUniformBarDoc();

  // Thermal steady-state 1D conduction converges cleanly at well-resolved grid [12, 8, 8] -> [17, 11, 11] -> [24, 16, 16]
  const thermalConv = analyzeThermalForDoc(barDoc, {
    material: 'aluminum-6061',
    resolution: [12, 8, 8],
    mode: 'steady',
    boundaries: {
      '-x': { kind: 'fixed-temp', tempC: 25 },
      '+x': { kind: 'heat-flux', fluxWPerM2: 5000 },
    },
    maxAllowedTempC: 100,
    checkConvergence: true,
    refinementFactor: 1.4,
    levels: 3,
  });
  assert.equal(thermalConv.meshConverged, true);
  assert.equal(thermalConv.thermalStatus, 'pass');
  assert.equal(thermalConv.passed, true);
  assert.deepEqual(thermalConv.warnings, []);
  assert.equal(thermalConv.meshConvergence?.levels.length, 3);
  assert.ok(thermalConv.meshConvergence?.richardson !== undefined);

  // Coarse transient conduction with tight threshold flags unconverged & blocks passed: true
  const thermalUnconv = analyzeThermalForDoc(barDoc, {
    material: 'abs',
    resolution: [3, 3, 3],
    mode: 'transient',
    durationSec: 5,
    boundaries: {
      '-x': { kind: 'fixed-temp', tempC: 25 },
      '+x': { kind: 'fixed-temp', tempC: 120 },
    },
    volumetricHeatWPerM3: 5e6,
    maxAllowedTempC: 500,
    checkConvergence: true,
    convergenceThresholdPct: 0.05,
    refinementFactor: 2.0,
    levels: 2,
  });
  assert.equal(thermalUnconv.meshConverged, false, `expected transient coarse thermal to flag unconverged: ${JSON.stringify(thermalUnconv.meshConvergence)}`);
  assert.equal(thermalUnconv.thermalStatus, 'unconverged');
  assert.equal(thermalUnconv.passed, false);
  assert.ok((thermalUnconv.warnings?.length ?? 0) >= 1);
  assert.ok(Array.isArray(thermalUnconv.recommendedResolution) && thermalUnconv.recommendedResolution[0] > 6);

  // MCP round-trip for analyze_fea & analyze_thermal with checkConvergence: true
  const dispatcher = await createMcpDispatcher({ toolExposure: 'full' });
  const callTool = async (id: number, name: string, args: Record<string, unknown>) => {
    const resp = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    return resp?.result as { isError?: boolean; structuredContent: Record<string, unknown> };
  };

  await callTool(1, 'doc_create', {});
  const added = await callTool(2, 'feature_add', {
    features: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [36, 12] },
      { kind: 'extrude', sketch: 0, height: 12 },
    ],
  });
  assert.notEqual(added.isError, true, `unexpected feature_add error: ${JSON.stringify(added.structuredContent)}`);
  const feaMcp = await callTool(3, 'analyze_fea', {
    voxelSizeMM: 6,
    fixedFace: '-x',
    loadFace: '+x',
    loadForceN: [1000, 0, 0],
    checkConvergence: true,
    refinementFactor: 0.67,
    levels: 2,
  });
  assert.notEqual(feaMcp.isError, true, `unexpected MCP analyze_fea error: ${JSON.stringify(feaMcp.structuredContent)}`);
  assert.equal(feaMcp.structuredContent.meshConverged, true);
  assert.equal(feaMcp.structuredContent.safetyStatus, 'pass');
  assert.ok(typeof feaMcp.structuredContent.meshConvergence === 'object' && feaMcp.structuredContent.meshConvergence !== null);

  const thermalMcp = await callTool(4, 'analyze_thermal', {
    resolution: [10, 8, 8],
    checkConvergence: true,
    levels: 2,
  });
  assert.notEqual(thermalMcp.isError, true, `unexpected MCP analyze_thermal error: ${JSON.stringify(thermalMcp.structuredContent)}`);
  assert.equal(thermalMcp.structuredContent.meshConverged, true);
  assert.equal(thermalMcp.structuredContent.thermalStatus, 'pass');

  // #4134: Refinement-level exception in runThermalMeshConvergenceSweep (e.g. CFL step limit exceeded on refined grid)
  // must be wrapped in structured CliRefusalError('THERMAL_CONVERGENCE_FAILED'), matching analyzeFeaForDoc parity.
  assert.throws(
    () => analyzeThermalForDoc(barDoc, {
      material: 'copper',
      resolution: [2, 2, 2],
      mode: 'transient',
      durationSec: 2500,
      checkConvergence: true,
      refinementFactor: 3.0,
      levels: 2,
    }),
    (err: unknown) =>
      err instanceof CliRefusalError
      && err.refusal.code === 'THERMAL_CONVERGENCE_FAILED'
      && /step count/i.test(err.refusal.message),
  );
  const thermalSweepErr = await callTool(5, 'analyze_thermal', {
    material: 'copper',
    resolution: [2, 2, 2],
    mode: 'transient',
    durationSec: 2500,
    checkConvergence: true,
    refinementFactor: 3.0,
    levels: 2,
  });
  assert.equal(thermalSweepErr.isError, true);
  assert.equal(
    (thermalSweepErr.structuredContent.refusal as { code?: string } | undefined)?.code,
    'THERMAL_CONVERGENCE_FAILED',
  );
  dispatcher.dispose();

  // #4143: Small precision part (5x2x2 mm, voxelSizeMM 0.3 -> 0.21 mm) must use strictly sub-voxel plane
  // selection tolerance in BOTH analyzeFeaForDoc (Level 0) and runFeaMeshConvergenceSweep (Level 1).
  let smallClipDoc = emptyDoc();
  smallClipDoc = withNode(smallClipDoc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [5, 2],
  });
  smallClipDoc = withNode(smallClipDoc, {
    kind: 'extrude',
    sketch: 0,
    height: 2,
  });
  const smallClipFea = analyzeFeaForDoc(smallClipDoc, {
    material: 'aluminum-6061',
    fixedFace: '-x',
    loadFace: '+x',
    loadForceN: [40, 0, 0],
    voxelSizeMM: 0.3,
    targetSafetyFactor: 1.5,
    checkConvergence: true,
    // 8-Gauss-point stress recovery (#5299/#5306) resolves the physical Williams O(r^-0.28)
    // clamped-face Poisson corner singularity on 17x7x7 -> 24x10x10 meshes (~10.9% corner stress shift)
    // while displacement stays < 2% (confirming single-layer boundary selection with zero 2-layer span shortening).
    convergenceThresholdPct: 12,
    refinementFactor: 0.7,
    levels: 2,
  });
  assert.equal(smallClipFea.meshConverged, true, `expected 5x2x2 mm clip to converge across 0.3 -> 0.21 mm: ${JSON.stringify(smallClipFea.meshConvergence)}`);
  assert.equal(smallClipFea.safetyStatus, 'pass');
  assert.equal(smallClipFea.passed, true);
  assert.ok((smallClipFea.meshConvergence?.maxDisplacementDeltaPct ?? 100) < 2);
  assert.ok((smallClipFea.meshConvergence?.maxVonMisesDeltaPct ?? 100) < 12);

  // Packaged fea-cae domain skill documents mesh convergence workflow
  const skillPath = resolve(import.meta.dirname, '..', 'skills', 'barocss-cad', 'domains', 'fea-cae.md');
  const skillMd = readFileSync(skillPath, 'utf8');
  assert.match(skillMd, /checkConvergence/);
  assert.match(skillMd, /recommendedVoxelSizeMM/);
  assert.match(skillMd, /Richardson/i);
});
