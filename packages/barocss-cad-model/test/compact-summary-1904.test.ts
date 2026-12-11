import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyDoc, type StudioDoc } from '../src/doc/types';
import { evaluatePart } from '../src/engine/evaluate';
import { runTool } from '../src/chat/tools';
import type { ChatState } from '../src/chat/toolKit';

const evalDoc = async (doc: StudioDoc) => evaluatePart(doc, 1);

describe('#1904 2-stage compact query.summary and authored body names', () => {
  it('summarizes >150-feature models via feature_counts + last 40 features while exposing authored body names', async () => {
    const scriptLines: string[] = [];
    for (let i = 0; i < 80; i++) {
      scriptLines.push(`box({ w: 3, d: 3, h: 3, x: ${i * 5}, y: 0, z: 0 });`);
    }
    const created = await runTool(
      { doc: emptyDoc(), bodies: [] } as ChatState,
      'model',
      { source: scriptLines.join('\n') },
      evalDoc,
    );
    assert.equal(created.isError, false, created.content);
    let state = created.state;
    assert.ok(state.doc.nodes.length > 150, `expected >150 nodes, got ${state.doc.nodes.length}`);

    const named = await runTool(
      state,
      'features',
      { action: 'material', bodies: [state.bodies[0].key], name: '전면 바디 (프렌치 레이싱 블루)', color: '#0b5ed7' },
      evalDoc,
    );
    assert.equal(named.isError, false, named.content);
    state = named.state;

    const summary = await runTool(state, 'query', { action: 'summary' }, evalDoc);
    assert.equal(summary.isError, false, summary.content);
    const parsed = JSON.parse(summary.content);

    assert.equal(parsed.feature_count, state.doc.nodes.length);
    assert.equal(parsed.features.length, 40, 'caps feature list to last 40 features');
    assert.equal(parsed.features[0].index, state.doc.nodes.length - 40);
    assert.equal(parsed.features[39].index, state.doc.nodes.length - 1);
    assert.ok(parsed.feature_counts && parsed.feature_counts.extrude === 80);
    assert.match(parsed.note, /Showing last 40 of/);
    assert.equal(parsed.bodies[0].name, '전면 바디 (프렌치 레이싱 블루)');
    assert.equal('name' in parsed.bodies[1], false);
    assert.ok(summary.content.length < 35_000, `expected compact payload <35K chars, got ${summary.content.length}`);

    // Explicit response_format: "detailed" still returns every feature node
    const detailed = await runTool(state, 'query', { action: 'summary', response_format: 'detailed' }, evalDoc);
    assert.equal(detailed.isError, false);
    const parsedDetailed = JSON.parse(detailed.content);
    assert.equal(parsedDetailed.features.length, state.doc.nodes.length);
    assert.equal('feature_counts' in parsedDetailed, false);
  });
});
