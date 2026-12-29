import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertMcpCatalogParity,
  checkMcpCatalogParity,
} from '../src/mcpCatalogParity.ts';
import { STRUCTURED_MCP_TOOLS } from '../src/schemas.ts';
import {
  createMcpAutonomyToolRegistry,
  getMcpToolRiskTier,
} from '../src/mcpProfilePolicy.ts';
import { ROBOT_MCP_TOOLS } from '../src/robotMcpTools.ts';

describe('MCP catalog parity checker (#4787)', () => {
  it('passes when catalog and registered tool sets match exactly', () => {
    const report = assertMcpCatalogParity(
      ['part_extrude', 'mate_add', 'optimize_pareto_sweep'],
      ['optimize_pareto_sweep', 'part_extrude', 'mate_add'],
      'full',
    );
    assert.equal(report.aligned, true);
    assert.equal(report.catalogCount, 3);
    assert.equal(report.registeredCount, 3);
    assert.deepEqual(report.ghostInCatalog, []);
    assert.deepEqual(report.hiddenFromCatalog, []);
  });

  it('detects ghost entries, hidden entries, and duplicate registrations', () => {
    const report = checkMcpCatalogParity(
      ['part_extrude', 'robot_ghost', 'part_extrude'],
      ['part_extrude', 'hidden_tool', 'hidden_tool'],
      'core',
    );
    assert.equal(report.aligned, false);
    assert.deepEqual(report.ghostInCatalog, ['robot_ghost']);
    assert.deepEqual(report.hiddenFromCatalog, ['hidden_tool']);
    assert.deepEqual(report.duplicateCatalogNames, ['part_extrude']);
    assert.deepEqual(report.duplicateRegisteredNames, ['hidden_tool']);

    assert.throws(
      () => assertMcpCatalogParity(['part_extrude', 'robot_ghost'], ['part_extrude'], 'full'),
      /ghostInCatalog=\[robot_ghost\]/,
    );
  });

  it('classifies 100% of built-in STRUCTURED_MCP_TOOLS and ROBOT_MCP_TOOLS in autonomy risk registry (#4973)', () => {
    const registry = createMcpAutonomyToolRegistry();
    assert.ok(STRUCTURED_MCP_TOOLS.length >= 67, `expected >= 67 STRUCTURED_MCP_TOOLS, got ${STRUCTURED_MCP_TOOLS.length}`);

    const missingStructured: string[] = [];
    for (const tool of STRUCTURED_MCP_TOOLS) {
      const tier = getMcpToolRiskTier(tool.name);
      if (!tier || !registry.hasTool(tool.name)) missingStructured.push(tool.name);
    }
    assert.deepEqual(missingStructured, [], `unclassified STRUCTURED_MCP_TOOLS: ${missingStructured.join(', ')}`);

    const missingRobot: string[] = [];
    for (const tool of ROBOT_MCP_TOOLS) {
      const tier = getMcpToolRiskTier(tool.name);
      if (!tier || !registry.hasTool(tool.name)) missingRobot.push(tool.name);
    }
    assert.deepEqual(missingRobot, [], `unclassified ROBOT_MCP_TOOLS: ${missingRobot.join(', ')}`);

    // Every export, persistence, mesh-repair, and plugin install/run tool MUST be classified as consequential
    for (const name of [
      'doc_save', 'save_with_cache', 'export_step', 'export_stl', 'export_asset',
      'export_drawing', 'export_script', 'export_command_script', 'render_job_export',
      'export_variants', 'mesh_repair', 'plugin_install', 'plugin_run',
      'export_urdf', 'export_mjcf',
    ]) {
      assert.equal(getMcpToolRiskTier(name), 'consequential', `expected "${name}" to be consequential`);
    }
  });
});
