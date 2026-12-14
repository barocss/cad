import assert from 'node:assert/strict';
import test from 'node:test';
import { createMcpDispatcher } from '../src/mcp.ts';
import { STRUCTURED_MCP_TOOLS } from '../src/schemas.ts';

async function callTool(
  dispatcher: Awaited<ReturnType<typeof createMcpDispatcher>>,
  id: number,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  assert.ok(res && !res.error, `JSON-RPC error calling ${name}: ${JSON.stringify(res)}`);
  return res.result as { isError: boolean; structuredContent: Record<string, unknown> };
}

test('#113 MCP exposes move_edge, move_face, resize_cylinder, inspect_entity_provenance, and edit_upstream_feature end-to-end', async () => {
  const dispatcher = await createMcpDispatcher({ toolExposure: 'full' });

  const listed = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  assert.ok(listed && !listed.error);
  const tools = (listed.result as {
    tools: Array<{ name: string; inputSchema: unknown; outputSchema: unknown; annotations?: { readOnlyHint?: boolean } }>;
  }).tools;
  const toolNames = new Set(tools.map(t => t.name));

  for (const name of [
    'move_edge',
    'move_face',
    'resize_cylinder',
    'inspect_entity_provenance',
    'edit_upstream_feature',
  ]) {
    assert.ok(toolNames.has(name), `expected ${name} in MCP tools/list`);
    assert.ok(STRUCTURED_MCP_TOOLS.some(t => t.name === name), `expected ${name} in STRUCTURED_MCP_TOOLS`);
    const spec = tools.find(t => t.name === name)!;
    assert.ok(spec.inputSchema && spec.outputSchema, `${name} must expose inputSchema and outputSchema`);
  }
  assert.equal(tools.find(t => t.name === 'inspect_entity_provenance')?.annotations?.readOnlyHint, true);

  // Build 64 x 32 x 8 plate with Ø8 (R4) through-hole at (32, 16)
  const created = await callTool(dispatcher, 2, 'doc_create', {});
  assert.equal(created.isError, false);

  const built = await callTool(dispatcher, 3, 'feature_add', {
    features: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] },
      { kind: 'extrude', sketch: 0, height: 8 },
      { kind: 'hole', parent: { node: 1, side: 'solid' }, face: 'n1.top', center: [32, 16], radius: 4 },
    ],
  });
  assert.equal(built.isError, false, JSON.stringify(built));
  const initialRev = String(built.structuredContent.revision);
  assert.equal(built.structuredContent.featureCount, 3);

  // 1. inspect_entity_provenance on top face & on edge with dragVector classification
  const topProv = await callTool(dispatcher, 4, 'inspect_entity_provenance', { face: 'n1.top' });
  assert.equal(topProv.isError, false, JSON.stringify(topProv));
  assert.equal(topProv.structuredContent.editable, true);
  const topParams = topProv.structuredContent.parameters as Array<{ nodeKind: string; key: string; value: number }>;
  assert.equal(topParams[0].nodeKind, 'extrude');
  assert.equal(topParams[0].key, 'height');
  assert.equal(topParams[0].value, 8);

  const edgeProv = await callTool(dispatcher, 5, 'inspect_entity_provenance', {
    edge: 'n1.side0|n1.top',
    dragVector: [0, 1, -1],
  });
  assert.equal(edgeProv.isError, false, JSON.stringify(edgeProv));
  const dragClass = edgeProv.structuredContent.dragClassification as { intent: string; maxSafeDistance: number };
  assert.equal(dragClass.intent, 'fillet');
  assert.ok(dragClass.maxSafeDistance > 0);

  // 2. edit_upstream_feature IN PLACE: extrude height 8 -> 12 mm (nodeCount stays 3!)
  const editedH = await callTool(dispatcher, 6, 'edit_upstream_feature', {
    face: 'n1.top',
    value: 12,
    expectedRevision: initialRev,
  });
  assert.equal(editedH.isError, false, JSON.stringify(editedH));
  assert.equal(editedH.structuredContent.nodeCount, 3, 'Instant3D edit must NOT append a history node');
  assert.equal(editedH.structuredContent.target, 'node');
  assert.equal(editedH.structuredContent.previous, 8);
  assert.equal(editedH.structuredContent.next, 12);
  const expectedVolAfterH = (64 * 32 - Math.PI * 16) * 12;
  assert.ok(Math.abs(Number(editedH.structuredContent.volume) - expectedVolAfterH) < 2);

  // Stale expectedRevision is refused cleanly without mutating the document
  const stale = await callTool(dispatcher, 7, 'edit_upstream_feature', {
    face: 'n1.top',
    value: 20,
    expectedRevision: initialRev,
  });
  assert.equal(stale.isError, true);
  assert.equal((stale.structuredContent.refusal as { code: string }).code, 'EDIT_STALE');

  // 3. edit_upstream_feature IN PLACE via delta on hole face: radius 4 -> 5 mm
  const editedHole = await callTool(dispatcher, 8, 'edit_upstream_feature', {
    face: 'n2.side0#1',
    delta: 1,
  });
  assert.equal(editedHole.isError, false, JSON.stringify(editedHole));
  assert.equal(editedHole.structuredContent.nodeCount, 3);
  assert.equal(editedHole.structuredContent.previous, 4);
  assert.equal(editedHole.structuredContent.next, 5);

  // 4. move_edge with dragVector auto-classification -> direct-move-edge fillet R2
  const filleted = await callTool(dispatcher, 9, 'move_edge', {
    edge: 'n1.side0|n1.top',
    dragVector: [0, 1, -1],
    amount: 2,
  });
  assert.equal(filleted.isError, false, JSON.stringify(filleted));
  assert.equal(filleted.structuredContent.mode, 'fillet');
  assert.equal(filleted.structuredContent.intent, 'fillet');
  assert.equal(filleted.structuredContent.nodeIndex, 3);
  assert.equal(filleted.structuredContent.featureId, 'n3');

  // 5. move_edge translate with autoReblend: true on adjacent top edge
  const shifted = await callTool(dispatcher, 10, 'move_edge', {
    edge: 'n1.side1|n1.top',
    mode: 'translate',
    offset: [6, 0, 0],
    targetFace: 'n1.side1',
    autoReblend: true,
  });
  assert.equal(shifted.isError, false, JSON.stringify(shifted));
  assert.equal(shifted.structuredContent.mode, 'translate');
  assert.equal(shifted.structuredContent.nodeIndex, 4);
  assert.ok(Number(shifted.structuredContent.volume) > Number(filleted.structuredContent.volume));

  // 6. move_face push/pull bottom face +2 mm on the filleted + autoReblend-shifted plate
  const pulled = await callTool(dispatcher, 11, 'move_face', {
    faces: ['n1.bottom'],
    distance: 2,
  });
  assert.equal(pulled.isError, false, JSON.stringify(pulled));
  assert.equal(pulled.structuredContent.nodeKind, 'transform-face');
  assert.ok(Number(pulled.structuredContent.volume) > Number(shifted.structuredContent.volume));

  // 7. resize_cylinder direct resize of hole from R5 -> R6.5 mm
  const resized = await callTool(dispatcher, 12, 'resize_cylinder', {
    faces: ['n2.side0#1', 'n2.side0#2'],
    radius: 6.5,
  });
  assert.equal(resized.isError, false, JSON.stringify(resized));
  assert.equal(resized.structuredContent.radius, 6.5);
  assert.ok(Number(resized.structuredContent.volume) < Number(pulled.structuredContent.volume));

  // 8. Strict B-rep check gate passes cleanly after full Instant3D + Direct Manipulation sequence
  const checked = await callTool(dispatcher, 13, 'check', {});
  assert.equal(checked.isError, false, JSON.stringify(checked));
  assert.equal(checked.structuredContent.ok, true);
  assert.equal(checked.structuredContent.exitCode, 0);

  // 9. skill_reference modeling topic documents the new direct manipulation & Instant3D tools
  const skill = await callTool(dispatcher, 14, 'skill_reference', { topic: 'modeling' });
  assert.equal(skill.isError, false);
  const md = String(skill.structuredContent.markdown);
  for (const name of ['move_edge', 'move_face', 'resize_cylinder', 'inspect_entity_provenance', 'edit_upstream_feature']) {
    assert.ok(md.includes(name), `modeling skill markdown should document ${name}`);
  }
});
