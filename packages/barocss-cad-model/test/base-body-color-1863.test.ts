import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, starterDoc, type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { lookOf } from '../src/app/bodyLook';
import { dispatchTool, type ChatState } from '../src/chat/tools';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

async function stateOf(doc: StudioDoc): Promise<ChatState> {
  const r = await evaluate(doc);
  assert.ok(r.ok);
  return { doc, bodies: r.bodies };
}

test('#1863 features.material sets color, opacity, and name directly on base-part bodies without requiring material or assembly conversion', async () => {
  const state = await stateOf(starterDoc());
  assert.equal(state.bodies.length, 1);

  // Color-only update (no material required)
  const colored = await dispatchTool(
    state,
    'features',
    { action: 'material', color: '#c0392b', opacity: 0.8, name: 'Valve Cover' },
    evaluate,
  );
  assert.equal(colored.isError, false, colored.content);
  assert.equal(colored.changed, true);
  const look = lookOf(colored.state.doc, state.bodies[0]);
  assert.equal(look.color, '#c0392b');
  assert.equal(look.opacity, 0.8);
  assert.equal(look.name, 'Valve Cover');

  // Reset color with null & expand 3-digit hex
  const shortHex = await dispatchTool(colored.state, 'features', { action: 'material', color: '#F0A' }, evaluate);
  assert.equal(shortHex.isError, false);
  assert.equal(lookOf(shortHex.state.doc, state.bodies[0]).color, '#ff00aa');

  const cleared = await dispatchTool(shortHex.state, 'features', { action: 'material', color: null, opacity: 1 }, evaluate);
  assert.equal(cleared.isError, false);
  assert.equal(lookOf(cleared.state.doc, state.bodies[0]).color, undefined);
  assert.equal(lookOf(cleared.state.doc, state.bodies[0]).opacity, undefined);

  // Reject invalid color and invalid opacity
  const badColor = await dispatchTool(state, 'features', { action: 'material', color: 'not-a-hex' }, evaluate);
  assert.equal(badColor.isError, true);
  assert.match(badColor.content, /BAD_COLOR/);

  const badOpacity = await dispatchTool(state, 'features', { action: 'material', opacity: 2.5 }, evaluate);
  assert.equal(badOpacity.isError, true);
  assert.match(badOpacity.content, /BAD_OPACITY/);
});

test('#1863 model script set_material colors multiple base-part bodies individually in one script', async () => {
  const built = await dispatchTool(
    { doc: emptyDoc(), bodies: [] },
    'model',
    {
      source: [
        'const b1 = box({w: 40, d: 30, h: 20})',
        'const b2 = box({w: 36, d: 26, h: 10, z: 20})',
        'set_material({bodies: ["b1"], material: "al6061", color: "#5b6470", name: "Block"})',
        'set_material({bodies: ["b3"], color: "#d9534f", name: "Valve Cover"})',
      ].join('\n'),
    },
    evaluate,
  );
  assert.equal(built.isError, false, built.content);
  assert.equal(built.state.bodies.length, 2);

  const [block, cover] = built.state.bodies;
  assert.equal(lookOf(built.state.doc, block).material, 'al6061');
  assert.equal(lookOf(built.state.doc, block).color, '#5b6470');
  assert.equal(lookOf(built.state.doc, block).name, 'Block');
  assert.equal(lookOf(built.state.doc, cover).color, '#d9534f');
  assert.equal(lookOf(built.state.doc, cover).name, 'Valve Cover');
});
