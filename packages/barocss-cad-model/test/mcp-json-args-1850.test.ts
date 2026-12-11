import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { coerceSerializedJsonArgs, runTool, type ChatState } from '../src/chat/tools';

const evaluate = async (doc: StudioDoc) => evaluateDoc(doc, 1, 8, false);

test('#1850 coerceSerializedJsonArgs unwraps JSON-stringified objects/arrays without touching string fields', () => {
  const briefArgs = coerceSerializedJsonArgs('set_brief', {
    fields: JSON.stringify({ purpose: { value: 'engine display model', basis: 'assumed', why: 'test' } }),
  });
  assert.equal(typeof briefArgs.fields, 'object');
  assert.equal((briefArgs.fields as Record<string, { value: string }>).purpose.value, 'engine display model');

  const proposeArgs = coerceSerializedJsonArgs('propose', {
    title: '{"keep":"string"}',
    plan: '[keep as string]',
    ops: JSON.stringify([{ tool: 'features', args: { action: 'command', command: 'box', values: { w: 20, d: 20, h: 20 } } }]),
  });
  assert.equal(proposeArgs.title, '{"keep":"string"}', 'string title must never be parsed');
  assert.equal(proposeArgs.plan, '[keep as string]', 'string plan must never be parsed');
  assert.ok(Array.isArray(proposeArgs.ops), 'ops must be unwrapped to an array');
});

test('#1850 v2 MCP calls from Claude CLI with JSON-stringified fields, requirements, and ops succeed end-to-end', async () => {
  const baseDoc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { kind: 'extrude', sketch: 0, height: 10 },
    ],
  };
  const ev = await evaluate(baseDoc);
  assert.ok(ev.ok);
  let state: ChatState = { doc: baseDoc, turnBase: baseDoc, bodies: ev.bodies, autonomy: 2 };

  // 1) requirements.brief with JSON-stringified fields
  const briefRes = await runTool(
    state,
    'requirements',
    {
      action: 'brief',
      fields: JSON.stringify({
        purpose: { value: 'car engine display model', basis: 'assumed', why: 'user requested car engine' },
        process: { value: 'fdm', basis: 'assumed', why: 'desktop model' },
      }),
    },
    evaluate,
  );
  assert.equal(briefRes.isError, false, briefRes.content);
  state = briefRes.state;

  // 2) requirements.set with JSON-stringified requirements list
  const reqRes = await runTool(
    state,
    'requirements',
    {
      action: 'set',
      requirements: JSON.stringify([
        {
          id: 'R1',
          source: 'assumed: single solid',
          hard: false,
          basis: 'assumed',
          check: { op: '==', query: { fn: 'count_solids' }, value: 1 },
        },
      ]),
    },
    evaluate,
  );
  assert.equal(reqRes.isError, false, reqRes.content);
  state = reqRes.state;

  // 3) proposals.propose with JSON-stringified ops array (replacing existing box via model script)
  const propRes = await runTool(
    state,
    'proposals',
    {
      action: 'propose',
      title: 'Replace starter box with 20mm cube',
      plan: 'Delete old box and add 20x20x20 box',
      ops: JSON.stringify([
        { tool: 'features', args: { action: 'delete', index: 1 } },
        { tool: 'features', args: { action: 'command', command: 'box', values: { w: 20, d: 20, h: 20 } } },
      ]),
    },
    evaluate,
  );
  assert.equal(propRes.isError, false, propRes.content);
  assert.equal(propRes.state.doc.proposals?.length, 1);
  assert.equal(propRes.state.doc.proposals?.[0].status, 'open');
});
