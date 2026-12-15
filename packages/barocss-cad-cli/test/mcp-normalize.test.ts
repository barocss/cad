import assert from 'node:assert/strict';
import test from 'node:test';
import { createMcpDispatcher } from '../src/mcp.ts';
import { normalizeMcpFeatures } from '../src/mcpNormalize.ts';

test('normalizeMcpFeatures expands box/cylinder, resolves string IDs, target alias, loft sketches, direction & plane xAxis', () => {
  const out = normalizeMcpFeatures(
    [
      { kind: 'box', id: 'plate', width: 'w', depth: 40, height: 10 },
      { kind: 'cylinder', id: 'hole_tool', center: [20, 20, -1], radius: 5, height: 12 },
      { kind: 'difference', id: 'drilled', target: 'plate', tool: 'hole_tool' },
      { kind: 'sketch', id: 'sk_a', profile: 'circle', center: [80, 0], radius: 10, plane: { origin: [0, 0, 0], normal: [0, 0, 1] } },
      { kind: 'sketch', id: 'sk_b', profile: 'circle', center: [80, 0], radius: 6, plane: { origin: [0, 0, 25], normal: [0, 0, 1] } },
      { kind: 'loft', id: 'cone', sketches: ['sk_a', 'sk_b'] },
      { kind: 'linear-pattern', target: 'cone', direction: [1, 0, 0], spacing: 'pitch', count: 3 },
      { kind: 'gear', module: 2, teeth: 18, width: 10 },
      { kind: 'internal-gear', module: 2, teeth: 48, width: 10, rim: 112 },
      { kind: 'spring', wire: 2, diameter: 20, activeCoils: 6, freeLength: 40 },
    ],
    [],
    { w: 60, pitch: 30 },
  ) as Record<string, unknown>[];

  // box -> [0: sketch, 1: extrude(id='plate')], cylinder -> [2: sketch, 3: extrude(id='hole_tool')]
  assert.equal(out[0].kind, 'sketch');
  assert.deepEqual(out[0].max, [{ parameter: 'w' }, 40]);
  assert.equal(out[1].kind, 'extrude');
  assert.equal(out[1].id, 'plate');
  assert.equal(out[1].sketch, 0);

  // difference target -> parent { node: 1, side: 'solid' }, tool -> { node: 3, side: 'solid' }
  assert.equal(out[4].kind, 'difference');
  assert.deepEqual(out[4].parent, { node: 1, side: 'solid' });
  assert.deepEqual(out[4].tool, { node: 3, side: 'solid' });

  // sketch plane gets orthonormal xAxis when not lifted into loft Z; loft aligns XY offset sketches
  assert.equal(out[5].plane, undefined);
  assert.equal(out[6].plane, undefined);

  // loft.sketches -> sections with plane z
  assert.equal(out[7].kind, 'loft');
  assert.deepEqual(out[7].sections, [{ sketch: 5, z: 0 }, { sketch: 6, z: 25 }]);

  // linear-pattern direction -> axis, parameter string -> { parameter: 'pitch' }
  assert.equal(out[8].kind, 'linear-pattern');
  assert.equal(out[8].axis, 'x');
  assert.deepEqual(out[8].spacing, { parameter: 'pitch' });
  assert.deepEqual(out[8].parent, { node: 7, side: 'solid' });

  // gear / internal-gear / spring defaults
  assert.equal(out[9].faceWidth, 10);
  assert.equal(out[9].generator, 'spur-gear@1');
  assert.equal(out[10].generator, 'internal-gear@0');
  assert.equal(out[11].generator, 'spring@0');
  assert.equal(out[11].hand, 'right');
});

test('MCP feature_add evaluates ergonomic box, cylinder, difference, gear, and loft end-to-end', async () => {
  const mcp = await createMcpDispatcher({ structured: true });
  let reqId = 1;
  const callTool = async (name: string, args: Record<string, unknown>) => {
    const resp = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: reqId++,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    assert.ok(resp && resp.result, `missing result for ${name}: ${JSON.stringify(resp)}`);
    return resp.result as { isError?: boolean; structuredContent?: Record<string, unknown> };
  };

  const created = await callTool('doc_create', {});
  assert.equal(created.isError, false);

  const p = await callTool('parameter_set', { add: { plateW: 60 } });
  assert.equal(p.isError, false);

  const res = await callTool('feature_add', {
    features: [
      { kind: 'box', id: 'base', width: 'plateW', depth: 40, height: 10 },
      { kind: 'cylinder', id: 'bore', center: [30, 20, -1], radius: 6, height: 12 },
      { kind: 'difference', id: 'bracket', target: 'base', tool: 'bore' },
      { kind: 'gear', id: 'sun', module: 2, teeth: 18, width: 10, center: [120, 0] },
      { kind: 'internal-gear', id: 'ring', module: 2, teeth: 48, width: 10, rim: 112, center: [120, 0] },
      { kind: 'sketch', id: 's0', profile: 'circle', center: [-50, 0], radius: 12, plane: { origin: [0, 0, 0], normal: [0, 0, 1] } },
      { kind: 'sketch', id: 's1', profile: 'circle', center: [-50, 0], radius: 7, plane: { origin: [0, 0, 20], normal: [0, 0, 1] } },
      { kind: 'loft', id: 'nozzle', sketches: ['s0', 's1'] },
    ],
  });
  assert.equal(res.isError, false, JSON.stringify(res.structuredContent));
  const bodyKeys = (res.structuredContent as { bodyKeys: string[] }).bodyKeys;
  assert.equal(bodyKeys.length, 4, `expected 4 bodies (bracket, sun, ring, nozzle), got ${JSON.stringify(bodyKeys)}`);
});

test('MCP feature_add supports custom sketch cell-grid with cellSketch string ref, stagger, flip, web, and clip=free (#3861)', async () => {
  const normalized = normalizeMcpFeatures(
    [
      { kind: 'box', id: 'plate', width: 50, depth: 40, height: 8 },
      {
        kind: 'sketch',
        id: 'slot_cell',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [-1.8, -1.2], end: [1.8, -1.2] },
          { kind: 'arc', start: [1.8, -1.2], end: [1.8, 1.2], center: [1.8, 0], direction: 'ccw' },
          { kind: 'line', start: [1.8, 1.2], end: [-1.8, 1.2] },
          { kind: 'arc', start: [-1.8, 1.2], end: [-1.8, -1.2], center: [-1.8, 0], direction: 'ccw' },
        ],
      },
      {
        kind: 'cell-grid',
        id: 'grille',
        target: 'plate',
        face: 'plate.top',
        mode: 'cut',
        cellShape: 'sketch',
        cellSketch: 'slot_cell',
        pitchX: 'px',
        pitchY: 'py',
        web: 'minWeb',
        stagger: 0.5,
        cellAngle: 10,
        flip: true,
        cellOrigin: [0, 0],
        clip: 'free',
        depth: 1.5,
        margin: 2,
      },
    ],
    [],
    { px: 9.0, py: 5.5, minWeb: 1.0 },
  ) as Record<string, unknown>[];

  // box expands to [0: sketch, 1: extrude('plate')], slot_cell is index 2, cell-grid is index 3
  assert.equal(normalized[3].kind, 'cell-grid');
  assert.equal(normalized[3].cellSketch, 2);
  assert.deepEqual(normalized[3].pitchX, { parameter: 'px' });
  assert.deepEqual(normalized[3].pitchY, { parameter: 'py' });
  assert.deepEqual(normalized[3].web, { parameter: 'minWeb' });
  assert.equal(normalized[3].clip, 'free');

  const mcp = await createMcpDispatcher({ structured: true });
  let reqId = 1;
  const callTool = async (name: string, args: Record<string, unknown>) => {
    const resp = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: reqId++,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    assert.ok(resp && resp.result, `missing result for ${name}: ${JSON.stringify(resp)}`);
    return resp.result as { isError?: boolean; structuredContent?: Record<string, unknown> };
  };

  assert.equal((await callTool('doc_create', {})).isError, false);
  assert.equal((await callTool('parameter_set', { add: { px: 9.0, py: 5.5, minWeb: 1.0 } })).isError, false);

  const added = await callTool('feature_add', {
    features: [
      { kind: 'box', id: 'plate', width: 50, depth: 40, height: 8 },
      {
        kind: 'sketch',
        id: 'slot_cell',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [-1.8, -1.2], end: [1.8, -1.2] },
          { kind: 'arc', start: [1.8, -1.2], end: [1.8, 1.2], center: [1.8, 0], direction: 'ccw' },
          { kind: 'line', start: [1.8, 1.2], end: [-1.8, 1.2] },
          { kind: 'arc', start: [-1.8, 1.2], end: [-1.8, -1.2], center: [-1.8, 0], direction: 'ccw' },
        ],
      },
      {
        kind: 'cell-grid',
        id: 'grille',
        target: 'plate',
        face: 'n1.top',
        mode: 'cut',
        cellShape: 'sketch',
        cellSketch: 'slot_cell',
        pitchX: 'px',
        pitchY: 'py',
        web: 'minWeb',
        stagger: 0.5,
        cellAngle: 10,
        flip: true,
        clip: 'free',
        depth: 1.5,
        margin: 2,
      },
    ],
  });
  assert.equal(added.isError, false, JSON.stringify(added.structuredContent));
  const bodyKeys = (added.structuredContent as { bodyKeys: string[] }).bodyKeys;
  assert.equal(bodyKeys.length, 1, `expected 1 grille solid body, got ${JSON.stringify(bodyKeys)}`);
});
