import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { rectanglePart, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { KicadPcbDocState } from '@barocss/cad-model/doc/kicadPcbTypes';
import { analyzeThermalForDoc, createMcpDispatcher } from '../src/index.ts';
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

function makeBoardDocWithPcbThermal(opts: {
  includeThermalDeclarations?: boolean;
  q1PowerW?: number;
  boardThicknessMM?: number;
  includeBottomComponent?: boolean;
} = {}): StudioDoc {
  const thicknessMM = opts.boardThicknessMM ?? 1.6;
  const includeDecl = opts.includeThermalDeclarations ?? true;
  const q1PowerW = opts.q1PowerW ?? 2.0;
  const board = rectanglePart(100, 60, thicknessMM);
  const pcb: KicadPcbDocState = {
    version: 1,
    fileName: 'driver-board.kicad_pcb',
    sourceDigest: 'a'.repeat(64),
    originOffsetMM: [0, 0],
    thicknessMM,
    boardBoundsMM: { min: [0, 0, 0], max: [100, 60, thicknessMM] },
    titleBlock: { title: 'Motor Driver Board', comments: {} },
    textVariables: {},
    drills: { includeCutouts: true, includeThruHoles: true, includeNpThruHoles: true, includeCastellations: true, includeVias: false },
    holes: [],
    layers: [],
    boardSketchNodeIndex: 0,
    boardEndNodeIndex: 1,
    boardBodyKey: 'b0',
    components: [
      {
        id: 'cmp_u1',
        instanceId: 'inst_u1',
        refdes: 'U1',
        value: 'STM32G4',
        footprint: 'LQFP-64',
        side: 'F.Cu',
        positionMM: [25, 30, thicknessMM],
        angleDeg: 0,
        heightMM: 1.6,
        sourceKind: 'parametric',
        ...(includeDecl
          ? {
              thermal: {
                powerW: 1.5,
                thetaJaCPerW: 20,
                maxJunctionTempC: 105,
                source: 'datasheet' as const,
                sourceNote: 'DS12288 Table 12',
              },
            }
          : {}),
      },
      {
        id: 'cmp_q1',
        instanceId: 'inst_q1',
        refdes: 'Q1',
        value: 'MOSFET-DRV',
        footprint: 'DPAK',
        side: 'F.Cu',
        positionMM: [70, 30, thicknessMM],
        angleDeg: 0,
        heightMM: 2.3,
        sourceKind: 'parametric',
        ...(includeDecl
          ? {
              thermal: {
                powerW: q1PowerW,
                thetaJaCPerW: 25,
                maxJunctionTempC: 105,
                source: 'estimated' as const,
                sourceNote: 'Preliminary switching loss estimate',
              },
            }
          : {}),
      },
      ...(opts.includeBottomComponent
        ? [
            {
              id: 'cmp_u2',
              instanceId: 'inst_u2',
              refdes: 'U2',
              value: 'LDO',
              footprint: 'SOT-223',
              side: 'B.Cu' as const,
              positionMM: [45, 15, 0] as readonly [number, number, number],
              angleDeg: 0,
              heightMM: 1.4,
              sourceKind: 'parametric' as const,
              ...(includeDecl
                ? {
                    thermal: {
                      powerW: 0.5,
                      thetaJaCPerW: 40,
                      maxJunctionTempC: 125,
                      source: 'manual' as const,
                    },
                  }
                : {}),
            },
          ]
        : []),
      {
        id: 'cmp_c1',
        instanceId: 'inst_c1',
        refdes: 'C1',
        value: '10uF',
        footprint: '0805',
        side: 'F.Cu',
        positionMM: [15, 10, thicknessMM],
        angleDeg: 0,
        heightMM: 1.2,
        sourceKind: 'parametric',
      },
    ],
  };
  return { ...board, pcb };
}

test('#4893 analyze_thermal auto-places PCB component heat sources, reports junction margins & provenance, separates uninspected parts, supports opt-out, and preserves non-PCB docs', async () => {
  // 1. Passing 2-component board (+1 undeclared C1) via direct API
  const passDoc = makeBoardDocWithPcbThermal({ q1PowerW: 2.0, includeBottomComponent: true });
  const passReport = analyzeThermalForDoc(passDoc, {
    material: 'fr4',
    resolution: [12, 8, 4],
    ambientTempC: 25,
  });
  assert.equal(passReport.ok, true);
  assert.equal(passReport.converged, true);
  assert.equal(passReport.thermalStatus, 'pass');
  assert.equal(passReport.passed, true);
  assert.ok(passReport.maxTempC > 25, `expected auto-placed PCB heat sources to raise board temperature above 25C, got ${passReport.maxTempC}`);
  assert.ok(Math.abs(passReport.totalHeatGenerationW - 4.0) < 1e-3, `expected 1.5+2.0+0.5=4.0 W placed heat generation, got ${passReport.totalHeatGenerationW}`);

  assert.ok(passReport.pcbThermal, 'expected pcbThermal section in analyze_thermal report');
  assert.equal(passReport.pcbThermal.heatSourcesIncluded, true);
  assert.equal(passReport.pcbThermal.ambientTempC, 25);
  assert.equal(passReport.pcbThermal.totalPowerW, 4.0);
  assert.equal(passReport.pcbThermal.placedPowerW, 4.0);
  assert.equal(passReport.pcbThermal.components.length, 3);

  const u1 = passReport.pcbThermal.components.find(c => c.refdes === 'U1')!;
  const q1 = passReport.pcbThermal.components.find(c => c.refdes === 'Q1')!;
  const u2 = passReport.pcbThermal.components.find(c => c.refdes === 'U2')!;
  assert.equal(u1.estimatedJunctionTempC, 55); // 25 + 1.5 * 20
  assert.equal(u1.marginC, 50);
  assert.equal(u1.pass, true);
  assert.equal(u1.source, 'datasheet');
  assert.equal(u1.isEstimated, false);
  assert.equal(u1.heatSourcePlaced, true);
  assert.equal(u1.placementKind, 'surface-top');

  assert.equal(q1.estimatedJunctionTempC, 75); // 25 + 2.0 * 25
  assert.equal(q1.marginC, 30);
  assert.equal(q1.pass, true);
  assert.equal(q1.source, 'estimated');
  assert.equal(q1.isEstimated, true);
  assert.equal(q1.heatSourcePlaced, true);

  assert.equal(u2.estimatedJunctionTempC, 45); // 25 + 0.5 * 40
  assert.equal(u2.source, 'manual');
  assert.equal(u2.isEstimated, false);
  assert.equal(u2.placementKind, 'surface-bottom');

  // Provenance honesty & uninspected separation
  assert.deepEqual(passReport.pcbThermal.provenanceSummary, {
    datasheetCount: 1,
    manualCount: 1,
    estimatedCount: 1,
    hasEstimatedValues: true,
  });
  assert.equal(passReport.pcbThermal.uninspected.length, 1);
  assert.equal(passReport.pcbThermal.uninspected[0].refdes, 'C1');
  assert.equal(passReport.pcbThermal.uninspected[0].status, 'uninspected');
  assert.equal(passReport.pcbThermal.summary.complete, false);
  assert.equal(passReport.pcbThermal.summary.peakJunctionTempC, 75);
  assert.equal(passReport.pcbThermal.summary.minMarginC, 30);
  assert.ok(passReport.warnings?.some(w => /Q1/.test(w) && /estimated/.test(w)), 'must warn about estimated provenance');
  assert.ok(passReport.warnings?.some(w => /C1/.test(w) && /uninspected/.test(w)), 'must warn about uninspected components');

  // 2. Over-temperature failing component (Q1: 25 + 3.5 * 25 = 112.5C > 105C => margin -7.5C)
  const failDoc = makeBoardDocWithPcbThermal({ q1PowerW: 3.5 });
  const failReport = analyzeThermalForDoc(failDoc, {
    material: 'fr4',
    resolution: [10, 6, 4],
    ambientTempC: 25,
  });
  assert.equal(failReport.thermalStatus, 'fail');
  assert.equal(failReport.passed, false);
  assert.equal(failReport.pcbThermal?.summary.ok, false);
  assert.equal(failReport.pcbThermal?.summary.failingCount, 1);
  assert.equal(failReport.pcbThermal?.summary.minMarginC, -7.5);
  assert.equal(failReport.pcbThermal?.components.find(c => c.refdes === 'Q1')?.status, 'fail');

  // 3. Opt-out (`includePcbHeatSources: false`): no PCB heat sources placed into the 3D conduction grid
  const optOutReport = analyzeThermalForDoc(failDoc, {
    material: 'aluminum-6061',
    resolution: [8, 6, 4],
    includePcbHeatSources: false,
  });
  assert.equal(optOutReport.totalHeatGenerationW, 0);
  assert.equal(optOutReport.pcbThermal?.heatSourcesIncluded, false);
  assert.equal(optOutReport.pcbThermal?.placedPowerW, 0);
  assert.equal(optOutReport.pcbThermal?.summary.placedHeatSourceCount, 0);
  assert.equal(optOutReport.pcbThermal?.components.every(c => !c.heatSourcePlaced && c.placementKind === 'disabled'), true);
  assert.equal(optOutReport.thermalStatus, 'pass');

  // 4. Documents without PCB thermal declarations (bare solid & PCB with only undeclared parts) remain 100% unchanged
  const bareSolid = rectanglePart(100, 60, 1.6);
  const undeclaredPcbDoc = makeBoardDocWithPcbThermal({ includeThermalDeclarations: false });
  const bareReport = analyzeThermalForDoc(bareSolid, { material: 'aluminum-6061', resolution: [8, 6, 4] });
  const undeclaredReport = analyzeThermalForDoc(undeclaredPcbDoc, { material: 'aluminum-6061', resolution: [8, 6, 4] });
  assert.equal(bareReport.pcbThermal, undefined);
  assert.equal(undeclaredReport.pcbThermal, undefined);
  assert.equal(undeclaredReport.maxTempC, bareReport.maxTempC);
  assert.equal(undeclaredReport.minTempC, bareReport.minTempC);
  assert.equal(undeclaredReport.totalHeatGenerationW, bareReport.totalHeatGenerationW);

  // 5. MCP end-to-end round-trip via `tools/call analyze_thermal` + `checkConvergence: true` + refusal guards
  const tmpDir = mkdtempSync(join(tmpdir(), 'barocss-pcb-thermal-4893-'));
  try {
    const bcadPath = join(tmpDir, 'driver-board.bcad');
    writeFileSync(bcadPath, JSON.stringify(passDoc), 'utf8');

    const dispatcher = await createMcpDispatcher({ toolExposure: 'full' });
    const mcpRes = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 41,
      method: 'tools/call',
      params: {
        name: 'analyze_thermal',
        arguments: {
          path: bcadPath,
          material: 'fr4',
          resolution: [8, 6, 4],
          ambientTempC: 25,
          checkConvergence: true,
        },
      },
    });
    assert.equal((mcpRes?.result as { isError: boolean }).isError, false, JSON.stringify(mcpRes));
    const sc = (mcpRes?.result as { structuredContent: Record<string, unknown> }).structuredContent;
    const mcpPcb = sc.pcbThermal as {
      heatSourcesIncluded: boolean;
      components: Array<{ refdes: string; source: string; marginC: number }>;
      uninspected: Array<{ refdes: string; status: string }>;
      summary: { placedHeatSourceCount: number; peakJunctionTempC: number };
    };
    assert.equal(mcpPcb.heatSourcesIncluded, true);
    assert.equal(mcpPcb.summary.placedHeatSourceCount, 3);
    assert.equal(mcpPcb.summary.peakJunctionTempC, 75);
    assert.equal(mcpPcb.uninspected.length, 1);
    assert.equal(mcpPcb.uninspected[0].refdes, 'C1');
    assert.ok(sc.meshConvergence, 'expected meshConvergence report alongside PCB heat sources');

    // Invalid option refusal
    assert.throws(
      () => analyzeThermalForDoc(passDoc, { includePcbHeatSources: 'yes' as never }),
      /includePcbHeatSources must be a boolean/,
    );
    assert.throws(
      () => analyzeThermalForDoc(passDoc, { ambientTempC: Number.NaN }),
      /Invalid ambientTempC/,
    );

    // Out-of-domain component does not crash solver; reported as outside-domain with explicit warning
    const outsideDoc: StudioDoc = {
      ...passDoc,
      pcb: {
        ...passDoc.pcb!,
        components: [
          ...passDoc.pcb!.components,
          {
            id: 'cmp_far',
            instanceId: 'inst_far',
            refdes: 'U_FAR',
            value: 'EXT-DRV',
            footprint: 'QFN-24',
            side: 'F.Cu',
            positionMM: [250, 250, 1.6],
            angleDeg: 0,
            heightMM: 1.5,
            sourceKind: 'parametric',
            thermal: { powerW: 1.0, thetaJaCPerW: 30, maxJunctionTempC: 105, source: 'manual' },
          },
        ],
      },
    };
    const outsideRes = analyzeThermalForDoc(outsideDoc, { material: 'fr4', resolution: [8, 6, 4] });
    const farEntry = outsideRes.pcbThermal?.components.find(c => c.refdes === 'U_FAR');
    assert.equal(farEntry?.heatSourcePlaced, false);
    assert.equal(farEntry?.placementKind, 'outside-domain');
    assert.equal(outsideRes.pcbThermal?.summary.unplacedHeatSourceCount, 1);
    assert.ok(outsideRes.warnings?.some(w => /U_FAR/.test(w) && /outside analyzed body/.test(w)));

    // Corrupted thermal declaration in doc.pcb refused cleanly
    const corruptDoc: StudioDoc = {
      ...passDoc,
      pcb: {
        ...passDoc.pcb!,
        components: [
          {
            ...passDoc.pcb!.components[0],
            thermal: { powerW: -2, source: 'manual' },
          },
        ],
      },
    };
    assert.throws(
      () => analyzeThermalForDoc(corruptDoc, { resolution: [6, 4, 4] }),
      /Invalid PCB thermal declaration on "U1"/,
    );

    // Blocker #1 regression: null component entries, null/NaN positionMM, non-positive heightMM refused cleanly
    const nullEntryDoc: StudioDoc = {
      ...passDoc,
      pcb: { ...passDoc.pcb!, components: [null as never] },
    };
    assert.throws(
      () => analyzeThermalForDoc(nullEntryDoc, { resolution: [6, 4, 4] }),
      /Invalid PCB component entry at index 0/,
    );
    const nullCoordDoc: StudioDoc = {
      ...passDoc,
      pcb: {
        ...passDoc.pcb!,
        components: [{ ...passDoc.pcb!.components[0], positionMM: [null, 30, 1.6] as never }],
      },
    };
    assert.throws(
      () => analyzeThermalForDoc(nullCoordDoc, { resolution: [6, 4, 4] }),
      /Invalid positionMM on PCB component "U1"/,
    );
    const badHeightDoc: StudioDoc = {
      ...passDoc,
      pcb: {
        ...passDoc.pcb!,
        components: [{ ...passDoc.pcb!.components[0], heightMM: 0 }],
      },
    };
    assert.throws(
      () => analyzeThermalForDoc(badHeightDoc, { resolution: [6, 4, 4] }),
      /Invalid heightMM "0" on PCB component "U1"/,
    );

    // Blocker #2 regression: duplicate component ids refused cleanly (no heat multiplication)
    const dupIdDoc: StudioDoc = {
      ...passDoc,
      pcb: {
        ...passDoc.pcb!,
        components: [
          passDoc.pcb!.components[0],
          { ...passDoc.pcb!.components[1], id: passDoc.pcb!.components[0].id },
        ],
      },
    };
    assert.throws(
      () => analyzeThermalForDoc(dupIdDoc, { resolution: [6, 4, 4] }),
      /Duplicate PCB component id "cmp_u1"/,
    );

    // Blocker #3 regression: insulated convection BC (hWPerM2K === 0) must NOT poison inferred ambientTempC
    const insulatedConvReport = analyzeThermalForDoc(passDoc, {
      material: 'fr4',
      resolution: [8, 6, 4],
      boundaries: {
        '+z': { kind: 'convection', hWPerM2K: 0, ambientTempC: -40 },
        '-z': { kind: 'fixed-temp', tempC: 90 },
      },
    });
    assert.equal(insulatedConvReport.pcbThermal?.ambientTempC, 90);
    // U1: 90 + 1.5 * 20 = 120C > 105C => must FAIL, never falsely pass at -40C!
    assert.equal(insulatedConvReport.pcbThermal?.components.find(c => c.refdes === 'U1')?.estimatedJunctionTempC, 120);
    assert.equal(insulatedConvReport.pcbThermal?.summary.ok, false);
    assert.equal(insulatedConvReport.passed, false);

    // Blocker #4 regression: all-outside-domain & 0 W declared PCB components must NOT fall back to 5000 W/m^2 wall flux,
    // and 0 W components with maxJunctionTempC < ambientTempC must fail honestly!
    const allOutsideDoc: StudioDoc = {
      ...rectanglePart(100, 60, 1.6),
      pcb: {
        ...passDoc.pcb!,
        components: [
          {
            ...passDoc.pcb!.components[0],
            positionMM: [250, 250, 1.6],
          },
        ],
      },
    };
    const allOutsideRes = analyzeThermalForDoc(allOutsideDoc, {
      material: 'fr4',
      resolution: [8, 6, 4],
      ambientTempC: 25,
    });
    assert.equal(allOutsideRes.totalHeatGenerationW, 0);
    assert.ok(Math.abs(allOutsideRes.maxTempC - 25) < 1e-3, `expected ambient 25C with no phantom 5000 W/m^2 flux, got ${allOutsideRes.maxTempC}`);

    const zeroPowerHotAmbientDoc: StudioDoc = {
      ...rectanglePart(100, 60, 1.6),
      pcb: {
        ...passDoc.pcb!,
        components: [
          {
            ...passDoc.pcb!.components[0],
            thermal: { powerW: 0, maxJunctionTempC: 85, source: 'datasheet' },
          },
        ],
      },
    };
    const zeroPowerRes = analyzeThermalForDoc(zeroPowerHotAmbientDoc, {
      material: 'fr4',
      resolution: [8, 6, 4],
      ambientTempC: 95,
    });
    assert.equal(zeroPowerRes.totalHeatGenerationW, 0);
    assert.ok(Math.abs(zeroPowerRes.maxTempC - 95) < 1e-3, `expected uniform 95C without phantom wall flux, got ${zeroPowerRes.maxTempC}`);
    const u1Zero = zeroPowerRes.pcbThermal?.components.find(c => c.refdes === 'U1');
    assert.equal(u1Zero?.placementKind, 'zero-power');
    assert.equal(u1Zero?.estimatedJunctionTempC, 95);
    assert.equal(u1Zero?.marginC, -10);
    assert.equal(u1Zero?.pass, false);
    assert.equal(zeroPowerRes.pcbThermal?.summary.ok, false);
    assert.equal(zeroPowerRes.passed, false);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
