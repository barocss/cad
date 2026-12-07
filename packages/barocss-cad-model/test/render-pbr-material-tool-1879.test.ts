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

test('#1879 features.material sets Render PBR presets, metallic, roughness, clearcoat, film, and finish', async () => {
  const state = await stateOf(starterDoc());
  const key = state.bodies[0].key;

  // 1. Preset by full id + engineering material
  const castAl = await dispatchTool(
    state,
    'features',
    { action: 'material', material: 'a356', appearance: 'look-cast-aluminium' },
    evaluate,
  );
  assert.equal(castAl.isError, false, castAl.content);
  assert.equal(lookOf(castAl.state.doc, state.bodies[0]).material, 'a356');
  assert.equal(lookOf(castAl.state.doc, state.bodies[0]).color, '#b9bcc1');
  const castRender = castAl.state.doc.render?.appearances[key];
  assert.ok(castRender);
  assert.equal(castRender.metallic, 1);
  assert.equal(castRender.roughness, 0.45);
  assert.equal(castRender.finish?.kind, 'cast');

  // 2. Preset shorthand + custom color override (lacquered blue paint!)
  const bluePaint = await dispatchTool(
    castAl.state,
    'features',
    { action: 'material', appearance: 'painted-red', color: '#1e40af', clearcoat: 0.9, roughness: 0.35 },
    evaluate,
  );
  assert.equal(bluePaint.isError, false, bluePaint.content);
  const paintRender = bluePaint.state.doc.render?.appearances[key];
  assert.ok(paintRender);
  assert.equal(paintRender.color, '#1e40af');
  assert.equal(paintRender.metallic, 0);
  assert.equal(paintRender.roughness, 0.35);
  assert.equal(paintRender.clearcoat, 0.9);
  assert.equal(lookOf(bluePaint.state.doc, state.bodies[0]).color, '#1e40af');

  // 3. Subsequent color-only update keeps existing Render appearance in sync
  const recolored = await dispatchTool(
    bluePaint.state,
    'features',
    { action: 'material', color: '#dc2626' },
    evaluate,
  );
  assert.equal(recolored.isError, false);
  assert.equal(recolored.state.doc.render?.appearances[key]?.color, '#dc2626');
  assert.equal(recolored.state.doc.render?.appearances[key]?.clearcoat, 0.9);

  // 4. Direct metallic/roughness/film/finish adjustment & finish clear
  const oiled = await dispatchTool(
    recolored.state,
    'features',
    { action: 'material', metallic: 1, roughness: 0.2, film: 0.65, finish: 'brushed' },
    evaluate,
  );
  assert.equal(oiled.isError, false, oiled.content);
  assert.equal(oiled.state.doc.render?.appearances[key]?.metallic, 1);
  assert.equal(oiled.state.doc.render?.appearances[key]?.roughness, 0.2);
  assert.equal(oiled.state.doc.render?.appearances[key]?.film, 0.65);
  assert.equal(oiled.state.doc.render?.appearances[key]?.finish?.kind, 'brushed');

  const noFinish = await dispatchTool(
    oiled.state,
    'features',
    { action: 'material', finish: 'none', clearcoat: 0 },
    evaluate,
  );
  assert.equal(noFinish.isError, false);
  assert.equal(noFinish.state.doc.render?.appearances[key]?.finish, undefined);
  assert.equal(noFinish.state.doc.render?.appearances[key]?.clearcoat, undefined);

  // 5. Reset Render appearance with appearance: null
  const reset = await dispatchTool(noFinish.state, 'features', { action: 'material', appearance: null }, evaluate);
  assert.equal(reset.isError, false);
  assert.equal(reset.state.doc.render?.appearances[key], undefined);

  // 6. Validation errors
  const badPreset = await dispatchTool(state, 'features', { action: 'material', appearance: 'unobtainium-glow' }, evaluate);
  assert.equal(badPreset.isError, true);
  assert.match(badPreset.content, /BAD_APPEARANCE/);

  const badRough = await dispatchTool(state, 'features', { action: 'material', roughness: 1.5 }, evaluate);
  assert.equal(badRough.isError, true);
  assert.match(badRough.content, /BAD_PBR/);

  const badFinish = await dispatchTool(state, 'features', { action: 'material', finish: 'hammered' }, evaluate);
  assert.equal(badFinish.isError, true);
  assert.match(badFinish.content, /BAD_FINISH/);
});

test('#1879 model script set_material assigns distinct Render PBR materials per body', async () => {
  const built = await dispatchTool(
    { doc: emptyDoc(), bodies: [] },
    'model',
    {
      source: [
        'const block = box({w: 40, d: 30, h: 20})',
        'const cover = box({w: 36, d: 26, h: 10, z: 20})',
        'set_material({bodies: ["b1"], material: "a356", appearance: "look-cast-aluminium", name: "Block"})',
        'set_material({bodies: ["b3"], material: "al6061", appearance: "chrome", color: "#e6e8ea", name: "Polished Cover"})',
      ].join('\n'),
    },
    evaluate,
  );
  assert.equal(built.isError, false, built.content);
  assert.equal(built.state.doc.render?.appearances['b1']?.finish?.kind, 'cast');
  assert.equal(built.state.doc.render?.appearances['b3']?.metallic, 1);
  assert.equal(built.state.doc.render?.appearances['b3']?.roughness, 0.04);
});
