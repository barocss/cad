import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CadPartLimits } from '@barocss/cad';
import { emptyDoc, type StudioDoc } from '../src/doc/types';
import { withNode } from '../src/doc/graph';
import { toPartDocument } from '../src/engine/part';
import { evaluatePart } from '../src/engine/evaluate';
import { runTool } from '../src/chat/tools';
import type { ChatState } from '../src/chat/toolKit';

const evalDoc = async (doc: StudioDoc) => evaluatePart(doc, 1);

describe('#1910 raised feature budget (16384) & kernel refusal detail propagation', () => {
  it('supports >512 features (e.g. 600 features) without hitting the legacy 512 cap while still enforcing CadPartLimits.features (16384)', () => {
    assert.equal(CadPartLimits.features, 16384);
    let doc = emptyDoc();
    for (let i = 0; i < 300; i++) {
      const sk = doc.nodes.length;
      doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [i * 5, 0], max: [i * 5 + 2, 2] });
      doc = withNode(doc, { kind: 'extrude', sketch: sk, height: 2 });
    }
    const part = toPartDocument(doc);
    assert.equal(part.features.length, 600);
    assert.ok(part.features.length > 512 && part.features.length <= CadPartLimits.features);
  });

  it('propagates kernel detail in model script and features.batch refusals instead of dropping it', async () => {
    const state: ChatState = { doc: emptyDoc(), bodies: [] };
    const created = await runTool(
      state,
      'model',
      { source: 'box({ w: 10, d: 10, h: 10, x: 0, y: 0, z: 0 });' },
      evalDoc,
    );
    assert.equal(created.isError, false);
    const b1 = created.state.bodies[0];
    const edgeName = b1.mesh.edges[0].names[0];

    // Impossible fillet (radius 50 on a 10mm cube) inside model script -> kernel refusal includes Detail:
    const scriptRes = await runTool(
      created.state,
      'model',
      { source: `fillet(["${edgeName}"], { radius: 50 });` },
      evalDoc,
    );
    assert.equal(scriptRes.isError, true, scriptRes.content);
    const parsed = JSON.parse(scriptRes.content);
    assert.match(parsed.error, /Detail:/i, `expected kernel Detail in script refusal, got: ${parsed.error}`);

    // Same inside features.batch -> kernel refusal includes Detail:
    const batchRes = await runTool(
      created.state,
      'features',
      {
        action: 'batch',
        ops: [{ tool: 'features', args: { action: 'command', command: 'fillet', edges: [edgeName], values: { radius: 50 } } }],
      },
      evalDoc,
    );
    assert.equal(batchRes.isError, true, batchRes.content);
    const parsedBatch = JSON.parse(batchRes.content);
    assert.match(parsedBatch.error, /Detail:/i, `expected kernel Detail in batch refusal, got: ${parsedBatch.error}`);
  });
});
