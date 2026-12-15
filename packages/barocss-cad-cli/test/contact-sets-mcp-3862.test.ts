import test from 'node:test';
import assert from 'node:assert/strict';
import { createMcpDispatcher } from '../src/mcp.ts';
import { CORE_MCP_TOOL_NAMES } from '../src/mcpHardening.ts';
import { STRUCTURED_MCP_TOOLS } from '../src/schemas.ts';

test('#3862 MCP surface: contact.enable_sets, contact.add_pair, contact.list exposed in full tier without bloating 10-tool core tier', async () => {
  // Core tier must remain strictly at 10 tools
  assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
  for (const name of ['contact.enable_sets', 'contact.add_pair', 'contact.list']) {
    assert.equal(CORE_MCP_TOOL_NAMES.has(name), false, `${name} must not bloat CORE_MCP_TOOL_NAMES`);
    assert.ok(STRUCTURED_MCP_TOOLS.some(t => t.name === name), `missing ${name} in STRUCTURED_MCP_TOOLS`);
  }

  const dispatcher = await createMcpDispatcher({ toolExposure: 'full' });

  // 1. Create empty session document
  const created = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'doc_create', arguments: {} },
  });
  assert.equal((created?.result as { isError?: boolean })?.isError, false);

  // 2. Enable contact sets
  const enResp = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'contact.enable_sets',
      arguments: { enabled: true, clearanceMm: 0.05, frictionCoefficient: 0.1 },
    },
  });
  const enOut = (enResp?.result as { structuredContent: Record<string, unknown> }).structuredContent;
  assert.equal(enOut.ok, true, `contact.enable_sets failed: ${JSON.stringify(enOut)}`);
  assert.equal(enOut.enabled, true);
  assert.equal(enOut.clearanceMm, 0.05);
  assert.equal(enOut.frictionCoefficient, 0.1);

  // 3. Add unordered contact pair
  const addResp = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'contact.add_pair',
      arguments: { occurrenceA: 'pin', occurrenceB: 'arm' },
    },
  });
  const addOut = (addResp?.result as { structuredContent: Record<string, unknown> }).structuredContent;
  assert.equal(addOut.ok, true);
  assert.equal(addOut.added, true);
  assert.deepEqual(addOut.pair, ['arm', 'pin']);

  // 4. Duplicate reversed pair is idempotent
  const dupResp = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'contact.add_pair',
      arguments: { occurrenceA: 'arm', occurrenceB: 'pin' },
    },
  });
  const dupOut = (dupResp?.result as { structuredContent: Record<string, unknown> }).structuredContent;
  assert.equal(dupOut.ok, true);
  assert.equal(dupOut.added, false);

  // 5. Self-pair is refused cleanly
  const selfResp = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: {
      name: 'contact.add_pair',
      arguments: { occurrenceA: 'arm', occurrenceB: 'arm' },
    },
  });
  const selfOut = (selfResp?.result as { structuredContent: Record<string, unknown> }).structuredContent;
  assert.equal(selfOut.ok, false);
  assert.equal((selfOut.refusal as { code: string }).code, 'CONTACT_SET_SELF_PAIR');

  // 6. List contact sets reflects active pair & metadata
  const listResp = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'contact.list', arguments: {} },
  });
  const listOut = (listResp?.result as { structuredContent: Record<string, unknown> }).structuredContent;
  assert.equal(listOut.ok, true);
  assert.equal(listOut.enabled, true);
  assert.deepEqual(listOut.resolvedPairs, [['arm', 'pin']]);
});
