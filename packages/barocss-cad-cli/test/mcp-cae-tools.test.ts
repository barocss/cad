import assert from 'node:assert/strict';
import test from 'node:test';
import { createMcpDispatcher } from '../src/mcp.ts';
import { STRUCTURED_MCP_TOOLS } from '../src/schemas.ts';

test('#3371 MCP exposes analyze_fea, analyze_thermal, analyze_dfm, and analyze_tolerance and executes full CAD -> CAE loop', async () => {
  const dispatcher = await createMcpDispatcher({ toolExposure: 'full' });

  const init = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'cae-test', version: '1.0.0' } },
  });
  assert.ok(init && !init.error);

  const listed = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  assert.ok(listed && !listed.error);
  const tools = (listed.result as { tools: Array<{ name: string; inputSchema: unknown; outputSchema: unknown }> }).tools;
  const toolNames = new Set(tools.map(t => t.name));
  for (const name of ['analyze_fea', 'analyze_thermal', 'analyze_dfm', 'analyze_tolerance']) {
    assert.ok(toolNames.has(name), `expected ${name} in MCP tools/list`);
    assert.ok(STRUCTURED_MCP_TOOLS.some(t => t.name === name), `expected ${name} in STRUCTURED_MCP_TOOLS`);
    const spec = tools.find(t => t.name === name)!;
    assert.ok(spec.inputSchema && spec.outputSchema, `${name} must expose inputSchema and outputSchema`);
  }

  // Create a 40 x 20 x 10 mm solid block in the MCP session
  const created = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'doc_create', arguments: {} },
  });
  assert.equal((created?.result as { isError: boolean }).isError, false);

  const added = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 4,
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
  assert.equal((added?.result as { isError: boolean }).isError, false, JSON.stringify(added));

  // 1. analyze_fea (with SVG heatmap)
  const feaRes = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: {
      name: 'analyze_fea',
      arguments: {
        material: 'aluminum-6061',
        voxelSizeMM: 5,
        fixedFace: '-x',
        loadFace: '+x',
        loadForceN: [0, 0, -100],
        targetSafetyFactor: 1.5,
        includeHeatmapSvg: true,
      },
    },
  });
  assert.equal((feaRes?.result as { isError: boolean }).isError, false, JSON.stringify(feaRes));
  const fea = (feaRes?.result as { structuredContent: Record<string, unknown> }).structuredContent;
  assert.equal(fea.ok, true);
  assert.equal(fea.converged, true);
  assert.ok(Number(fea.maxVonMisesMPa) > 0 && Number.isFinite(Number(fea.maxVonMisesMPa)));
  assert.ok(Number(fea.maxDisplacementMM) > 0 && Number.isFinite(Number(fea.maxDisplacementMM)));
  assert.ok(Number(fea.minSafetyFactor) > 1.5);
  assert.equal(fea.passed, true);
  assert.match(String(fea.heatmapSvg), /^<svg[\s>]/);

  // 2. analyze_thermal
  const thermalRes = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: {
      name: 'analyze_thermal',
      arguments: {
        material: 'aluminum-6061',
        resolution: [8, 6, 6],
        mode: 'steady',
        maxAllowedTempC: 100,
      },
    },
  });
  assert.equal((thermalRes?.result as { isError: boolean }).isError, false, JSON.stringify(thermalRes));
  const thermal = (thermalRes?.result as { structuredContent: Record<string, unknown> }).structuredContent;
  assert.equal(thermal.ok, true);
  assert.equal(thermal.converged, true);
  assert.ok(Number(thermal.maxTempC) >= Number(thermal.minTempC));
  assert.equal(thermal.passed, true);

  // 3. analyze_dfm
  const dfmRes = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: {
      name: 'analyze_dfm',
      arguments: {
        minWallMM: 1.5,
      },
    },
  });
  assert.equal((dfmRes?.result as { isError: boolean }).isError, false, JSON.stringify(dfmRes));
  const dfm = (dfmRes?.result as { structuredContent: Record<string, unknown> }).structuredContent;
  assert.equal(dfm.ok, true);
  assert.equal(dfm.passed, true);
  const wt = dfm.wallThickness as { globalMinThicknessMM: number; globalMaxThicknessMM: number; passedMinWall: boolean };
  assert.equal(wt.passedMinWall, true);
  assert.ok(wt.globalMinThicknessMM >= 1.5 && wt.globalMaxThicknessMM >= 9.5);

  // 4. analyze_tolerance
  const tolRes = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 8,
    method: 'tools/call',
    params: {
      name: 'analyze_tolerance',
      arguments: {
        contributors: [
          { id: 'housing', name: 'Housing pocket', nominal: 50.0, plusTol: 0.05, minusTol: 0.05, sensitivity: 1 },
          { id: 'shaft', name: 'Shaft spacer', nominal: 49.5, plusTol: 0.04, minusTol: 0.04, sensitivity: -1 },
        ],
        spec: { lsl: 0.2, usl: 0.8, target: 0.5 },
        targetCpk: 1.33,
      },
    },
  });
  assert.equal((tolRes?.result as { isError: boolean }).isError, false, JSON.stringify(tolRes));
  const tol = (tolRes?.result as { structuredContent: Record<string, unknown> }).structuredContent;
  assert.equal(tol.ok, true);
  assert.ok(Math.abs(Number(tol.nominal) - 0.5) < 1e-6);
  assert.equal((tol.worstCase as { passesSpec: boolean }).passesSpec, true);
  assert.ok(Number((tol.capability as { cpk: number }).cpk) >= 1.33);
  assert.equal(tol.passed, true);
});
