import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertMcpCatalogParity,
  checkMcpCatalogParity,
} from '../src/mcpCatalogParity.ts';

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
});
