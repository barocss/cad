import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { encodeStudioFile } from '@barocss/cad-model/engine/container';
import { CORE_MCP_TOOL_NAMES, createMcpDispatcher } from '../src/index.ts';
import { STRUCTURED_MCP_TOOLS } from '../src/schemas.ts';

function makeConfigurablePart(width: number): StudioDoc {
  return {
    ...emptyDoc(),
    parameters: { W: width, D: 20, H: 25 },
    designTable: {
      version: 1,
      nextRowId: 3,
      defaultConfigurationId: 'cfg_1',
      activeConfigurationId: 'cfg_1',
      rows: [
        { rowId: 'cfg_1', id: 'short', name: 'Short', partNumber: 'P-S', parameters: { H: 25 } },
        { rowId: 'cfg_2', id: 'tall', name: 'Tall', partNumber: 'P-T', parameters: { H: 60 } },
      ],
    },
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, { parameter: 'D' }] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: { parameter: 'H' } },
    ],
    outputs: { body: { node: 1, side: 'solid' } },
    bodies: { b1: { material: 'aluminium' } },
  };
}

test('#3870 MCP tools (insert_linked_design, set_occurrence_configuration, relink_occurrence, refresh_linked_designs) preserve core 10-tool budget & execute full workspace E2E', async () => {
  // 1. Core 10-tool budget preserved; all 4 new tools in full tier with honest readOnlyHint=false
  assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
  for (const toolName of [
    'insert_linked_design',
    'set_occurrence_configuration',
    'relink_occurrence',
    'refresh_linked_designs',
  ]) {
    assert.equal(CORE_MCP_TOOL_NAMES.has(toolName), false, `${toolName} must stay in full tier`);
    const def = STRUCTURED_MCP_TOOLS.find(t => t.name === toolName);
    assert.ok(def, `expected ${toolName} schema definition`);
    assert.equal(def.annotations?.readOnlyHint, false);
  }

  const wsDir = mkdtempSync(join(tmpdir(), 'barocss-3870-mcp-'));
  try {
    const bracketPath = join(wsDir, 'bracket.bcad');
    const replacementPath = join(wsDir, 'replacement.bcad');
    const asmPath = join(wsDir, 'assembly.bcad');
    writeFileSync(bracketPath, encodeStudioFile(makeConfigurablePart(20)));
    writeFileSync(replacementPath, encodeStudioFile(makeConfigurablePart(35)));
    writeFileSync(asmPath, encodeStudioFile(emptyDoc()));

    const dispatcher = await createMcpDispatcher({ workspaceDir: wsDir, docPath: asmPath });
    let nextId = 1;
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: nextId++,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      const result = res?.result as { structuredContent?: Record<string, unknown>; isError?: boolean };
      return { isError: Boolean(result?.isError), payload: (result?.structuredContent ?? {}) as Record<string, unknown> };
    };

    // Insert short & tall occurrences from workspace bracket.bcad
    const insShort = await call('insert_linked_design', {
      sourcePath: 'bracket.bcad',
      sourceId: 'brk',
      name: 'Bracket Short',
      configurationId: 'short',
      position: [0, 0, 0],
      grounded: true,
    });
    assert.equal(insShort.isError, false, JSON.stringify(insShort.payload));
    assert.equal(insShort.payload.configurationId, 'short');
    const shortOccId = String(insShort.payload.occurrenceId);

    const insTall = await call('insert_linked_design', {
      sourceId: 'brk',
      name: 'Bracket Tall',
      configurationId: 'tall',
      position: [50, 0, 0],
    });
    assert.equal(insTall.isError, false, JSON.stringify(insTall.payload));
    assert.equal(insTall.payload.configurationId, 'tall');
    const tallOccId = String(insTall.payload.occurrenceId);

    // Switch tallOccId -> short via set_occurrence_configuration
    const sw = await call('set_occurrence_configuration', {
      occurrenceId: tallOccId,
      configurationId: 'short',
      parameterOverrides: { D: 25 },
    });
    assert.equal(sw.isError, false, JSON.stringify(sw.payload));
    assert.equal(sw.payload.configurationId, 'short');

    // Relink ONLY tallOccId to replacement.bcad
    const rel = await call('relink_occurrence', {
      occurrenceId: tallOccId,
      sourcePath: 'replacement.bcad',
      sourceId: 'brk_rep',
      configurationId: 'tall',
    });
    assert.equal(rel.isError, false, JSON.stringify(rel.payload));
    assert.equal(rel.payload.timelineOrderPreserved, true);
    assert.equal(rel.payload.newSourceId, 'brk_rep');

    // Modify bracket.bcad on disk and call refresh_linked_designs (auto-reloading from workspace!)
    writeFileSync(bracketPath, encodeStudioFile(makeConfigurablePart(28)));
    const ref = await call('refresh_linked_designs', {});
    assert.equal(ref.isError, false, JSON.stringify(ref.payload));
    assert.ok((ref.payload.refreshedDesignIds as string[]).includes('brk'));
    assert.ok((ref.payload.updatedOccurrences as string[]).includes(shortOccId));

    // Path traversal guard: escaping workspaceDir must be refused
    const escapeRes = await call('insert_linked_design', { sourcePath: '../outside.bcad' });
    assert.equal(escapeRes.isError, true, 'path traversal outside workspaceDir must be refused');

    dispatcher.dispose();
  } finally {
    rmSync(wsDir, { recursive: true, force: true });
  }
});
