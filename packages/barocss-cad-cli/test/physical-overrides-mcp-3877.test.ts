import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { emptyCadPart, evaluateCadPart } from '@barocss/cad';
import { computeUrdfInertialFromBrep, exportUrdfXml, parseUrdfXml } from '@barocss/cad-cae/robotics';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { CORE_MCP_TOOL_NAMES, createMcpDispatcher } from '../src/index.ts';

function makeBracketDoc(): StudioDoc {
  return {
    ...emptyDoc(),
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
    ],
    outputs: { body: { node: 1, side: 'solid' } },
    bodies: { b1: { material: 'aluminium' } },
  };
}

test('#3877 MCP tools (get_physical_overrides / set_physical_override) & CAE robotics override/collision round-trip', async () => {
  // Core MCP tool tier stays exact 10
  assert.equal(CORE_MCP_TOOL_NAMES.size, 10);

  const dir = mkdtempSync(join(tmpdir(), 'barocss-phys-3877-'));
  try {
    const bcadPath = join(dir, 'motor.bcad');
    writeFileSync(bcadPath, JSON.stringify(makeBracketDoc()), 'utf8');
    const dispatcher = await createMcpDispatcher({
      toolExposure: 'full',
      workspaceDir: dir,
      docPath: bcadPath,
    });

    // 1. Set validated COTS physicalOverride + visual-separated collisionOverride via MCP
    const setResp = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'set_physical_override',
        arguments: {
          targetKind: 'body',
          targetId: 'b1',
          physicalOverride: {
            massKg: 0.45,
            centerOfMassLocal: [12, 4, 8],
            inertiaTensorLocal: [2.5e-4, 3.5e-4, 4.5e-4, 0, 0, 0],
            provenance: 'vendor_datasheet',
            sourceNote: 'COTS Motor Block 10mm',
          },
          collisionOverride: {
            enabled: true,
            mode: 'box',
            marginMm: 0.5,
          },
        },
      },
    });
    const setRes = (setResp as { result?: { isError?: boolean; structuredContent?: Record<string, unknown> } }).result;
    assert.equal(setRes?.isError, false, `set_physical_override failed: ${JSON.stringify(setRes)}`);
    assert.equal((setRes?.structuredContent?.overrides as unknown[])?.length, 1);

    // 2. Query overrides + Steiner assembly physical report via MCP
    const getResp = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'get_physical_overrides',
        arguments: { includeReport: true },
      },
    });
    const getRes = (getResp as { result?: { isError?: boolean; structuredContent?: Record<string, unknown> } }).result;
    assert.equal(getRes?.isError, false);
    const report = getRes?.structuredContent?.report as {
      totalMassKg: number;
      centerOfMassMm: number[];
      provenanceSummary: { overriddenCount: number; vendorDatasheetCount: number; overrideMassRatio: number };
    };
    assert.ok(Math.abs(report.totalMassKg - 0.45) < 1e-12);
    assert.deepEqual(report.centerOfMassMm, [12, 4, 8]);
    assert.equal(report.provenanceSummary.overriddenCount, 1);
    assert.equal(report.provenanceSummary.vendorDatasheetCount, 1);
    assert.equal(report.provenanceSummary.overrideMassRatio, 1);

    // 3. Unphysical inertia tensor (I1 + I2 < I3) must be refused cleanly via MCP
    const badResp = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'set_physical_override',
        arguments: {
          targetKind: 'body',
          targetId: 'b1',
          physicalOverride: {
            massKg: 0.45,
            inertiaTensorLocal: [0.001, 0.001, 0.005, 0, 0, 0],
            provenance: 'measured',
          },
        },
      },
    });
    const badRes = (badResp as { result?: { isError?: boolean } }).result;
    assert.equal(badRes?.isError, true);

    // 4. Clear overrides cleanly via MCP
    const clearResp = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'set_physical_override',
        arguments: {
          targetKind: 'body',
          targetId: 'b1',
          clearPhysical: true,
          clearCollision: true,
        },
      },
    });
    const clearRes = (clearResp as { result?: { isError?: boolean; structuredContent?: Record<string, unknown> } }).result;
    assert.equal(clearRes?.isError, false);
    assert.equal((clearRes?.structuredContent?.overrides as unknown[])?.length, 0);

    // 5. @barocss/cad-cae computeUrdfInertialFromBrep honors physicalOverride & refuses non-SPD/triangle violations
    const partRes = evaluateCadPart({
      ...emptyCadPart(),
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: 10 },
      ],
    });
    const brep = partRes.outputs[0].brep;
    const caeInr = computeUrdfInertialFromBrep(brep, 2.7, {
      massKg: 0.45,
      centerOfMassLocal: [12, 4, 8],
      inertiaTensorLocal: [2.5e-4, 3.5e-4, 4.5e-4, 0, 0, 0],
      provenance: 'vendor_datasheet',
    });
    assert.equal(caeInr.siProvenance, 'physical-override');
    assert.equal(caeInr.physicalProvenance, 'vendor_datasheet');
    assert.equal(caeInr.massKg, 0.45);
    assert.deepEqual(caeInr.origin?.xyz, [0.012, 0.004, 0.008]);
    assert.throws(
      () => computeUrdfInertialFromBrep(brep, 2.7, { massKg: 0.45, inertiaTensorLocal: [0.001, 0.001, 0.005, 0, 0, 0] }),
      /triangle inequality/,
    );

    // 6. @barocss/cad-cae URDF XML visual + separated collision proxy round-trip
    const xml = exportUrdfXml({
      name: 'cots_cae_bot',
      links: [
        {
          name: 'motor_link',
          inertial: caeInr,
          visual: { geometry: { kind: 'mesh', filename: 'meshes/motor_visual.stl' } },
          collision: { origin: { xyz: [0.005, 0.005, 0.005] }, geometry: { kind: 'box', size: [0.01, 0.01, 0.01] } },
        },
      ],
      joints: [],
    });
    const parsed = parseUrdfXml(xml);
    assert.equal(parsed.links[0]?.inertial?.massKg, 0.45);
    assert.equal(parsed.links[0]?.visual?.geometry.kind, 'mesh');
    assert.equal(parsed.links[0]?.collision?.geometry.kind, 'box');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
