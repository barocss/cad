import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyDoc, type StudioDoc } from '../src/doc/types';
import { lookKey } from '../src/doc/lookKey';
import { evaluatePart } from '../src/engine/evaluate';
import { runTool } from '../src/chat/tools';
import type { ChatState } from '../src/chat/toolKit';

const evalDoc = async (doc: StudioDoc) => evaluatePart(doc, 1);

describe('#1890 Boolean Render PBR preservation & compact query.summary', () => {
  it('stores Render PBR under lineage-stable lookKey so Boolean Subtract preserves PBR appearance', async () => {
    const base = emptyDoc();
    let state: ChatState = { doc: base, bodies: [] };

    // 1. Create a base box (b1) and a cutter box (b2)
    const created = await runTool(
      state,
      'model',
      {
        source: `
          const a = box({ w: 40, d: 20, h: 15 });
          const c = box({ w: 10, d: 10, h: 20, x: 0, y: 0, z: 5 });
        `,
      },
      evalDoc,
    );
    assert.equal(created.isError, false, created.content);
    state = created.state;
    assert.equal(state.bodies.length, 2);
    const bodyA = state.bodies[0];
    const bodyC = state.bodies[1];

    // 2. Apply Render PBR (French Racing Blue metallic clearcoat) to bodyA
    const styled = await runTool(
      state,
      'features',
      {
        action: 'material',
        bodies: [bodyA.key],
        color: '#0b5ed7',
        metallic: 0.45,
        roughness: 0.06,
        clearcoat: 1,
        name: 'Front Body',
      },
      evalDoc,
    );
    assert.equal(styled.isError, false, styled.content);
    state = styled.state;
    const lookKeyBefore = lookKey(state.doc.nodes, bodyA);
    assert.equal(state.doc.render?.appearances?.[lookKeyBefore]?.color, '#0b5ed7');
    assert.equal(state.doc.render?.appearances?.[lookKeyBefore]?.clearcoat, 1);

    // 3. Subtract cutter from bodyA (mints a new body key bN != bodyA.key)
    const cut = await runTool(
      state,
      'model',
      { source: `difference("${bodyA.key}", "${bodyC.key}");` },
      evalDoc,
    );
    assert.equal(cut.isError, false, cut.content);
    state = cut.state;
    assert.equal(state.bodies.length, 1);
    const cutBody = state.bodies[0];
    assert.notEqual(cutBody.key, bodyA.key, 'subtract mints a new body key');

    // 4. Lineage lookKey stays identical, so BOTH Design color/name and Render PBR survive!
    const lookKeyAfter = lookKey(state.doc.nodes, cutBody);
    assert.equal(lookKeyAfter, lookKeyBefore);
    assert.equal(state.doc.bodies?.[lookKeyAfter]?.color, '#0b5ed7');
    assert.equal(state.doc.bodies?.[lookKeyAfter]?.name, 'Front Body');
    assert.equal(state.doc.render?.appearances?.[lookKeyAfter]?.color, '#0b5ed7');
    assert.equal(state.doc.render?.appearances?.[lookKeyAfter]?.metallic, 0.45);
    assert.equal(state.doc.render?.appearances?.[lookKeyAfter]?.clearcoat, 1);
  });

  it('auto-compacts query.summary features on large (>60 feature) models to stay under MCP token limits', async () => {
    const base = emptyDoc();
    // Build a synthetic 70-node document of independent boxes
    const scriptLines: string[] = [];
    for (let i = 0; i < 36; i++) {
      scriptLines.push(`box({ w: 4, d: 4, h: 4, x: ${i * 6}, y: 0, z: 0 });`);
    }
    const created = await runTool(
      { doc: base, bodies: [] },
      'model',
      { source: scriptLines.join('\n') },
      evalDoc,
    );
    assert.equal(created.isError, false, created.content);
    assert.ok(created.state.doc.nodes.length > 60, `expected >60 nodes, got ${created.state.doc.nodes.length}`);

    const summary = await runTool(created.state, 'query', { action: 'summary' }, evalDoc);
    assert.equal(summary.isError, false, summary.content);
    const parsed = JSON.parse(summary.content);
    assert.equal(parsed.feature_count, created.state.doc.nodes.length);
    assert.equal(parsed.features.length, created.state.doc.nodes.length);
    // Compact mode omits raw node payloads and adds a helpful note
    assert.equal('node' in parsed.features[0], false);
    assert.equal(typeof parsed.features[0].kind, 'string');
    assert.match(parsed.note, /Raw feature nodes omitted/);

    // Explicit response_format: "detailed" still returns full nodes when requested
    const detailed = await runTool(created.state, 'query', { action: 'summary', response_format: 'detailed' }, evalDoc);
    assert.equal(detailed.isError, false);
    const parsedDetailed = JSON.parse(detailed.content);
    assert.ok('node' in parsedDetailed.features[0]);
  });
});
