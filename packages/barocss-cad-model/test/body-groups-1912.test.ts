import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyDoc, type StudioDoc } from '../src/doc/types';
import { lookOf } from '../src/app/bodies';
import { evaluatePart } from '../src/engine/evaluate';
import { runTool } from '../src/chat/tools';
import { SYSTEM_PROMPT_V2 } from '../src/chat/toolset';
import type { ChatState } from '../src/chat/toolKit';

const evalDoc = async (doc: StudioDoc) => evaluatePart(doc, 1);

describe('#1912 BodyLook.group, features.material group, and AI structural workflow prompt', () => {
  it('assigns, reports in query.summary, and clears collapsible body groups via features.material', async () => {
    const created = await runTool(
      { doc: emptyDoc(), bodies: [] } as ChatState,
      'model',
      {
        source: `
          box({ w: 20, d: 10, h: 10, x: 0, y: 0, z: 0 });
          box({ w: 10, d: 10, h: 10, x: 30, y: 0, z: 0 });
          box({ w: 8, d: 8, h: 8, x: 50, y: 0, z: 0 });
        `,
      },
      evalDoc,
    );
    assert.equal(created.isError, false, created.content);
    let state = created.state;
    const [b1, b2, b3] = state.bodies;

    const grouped = await runTool(
      state,
      'features',
      { action: 'material', bodies: [b1.key, b2.key], group: '차체' },
      evalDoc,
    );
    assert.equal(grouped.isError, false, grouped.content);
    state = grouped.state;
    assert.equal(lookOf(state.doc, b1).group, '차체');
    assert.equal(lookOf(state.doc, b2).group, '차체');
    assert.equal(lookOf(state.doc, b3).group, undefined);

    const summary = await runTool(state, 'query', { action: 'summary' }, evalDoc);
    assert.equal(summary.isError, false, summary.content);
    const parsed = JSON.parse(summary.content);
    assert.equal(parsed.bodies[0].group, '차체');
    assert.equal(parsed.bodies[1].group, '차체');
    assert.equal('group' in parsed.bodies[2], false);

    // Clearing group with null ungroups only that body
    const ungrouped = await runTool(
      state,
      'features',
      { action: 'material', bodies: [b2.key], group: null },
      evalDoc,
    );
    assert.equal(ungrouped.isError, false, ungrouped.content);
    assert.equal(lookOf(ungrouped.state.doc, b1).group, '차체');
    assert.equal(lookOf(ungrouped.state.doc, b2).group, undefined);
  });

  it('guides AI to use query.probe and features.material group in SYSTEM_PROMPT_V2', () => {
    assert.match(SYSTEM_PROMPT_V2, /query\.probe/);
    assert.match(SYSTEM_PROMPT_V2, /features\.material group/);
  });
});
