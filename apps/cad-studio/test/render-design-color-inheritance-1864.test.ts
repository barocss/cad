import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultRender } from '@barocss/cad-model/doc';
import {
  rgbVecToHex,
  resolveBaseBodyRenderAppearance,
  resolveInstanceBodyRenderAppearance,
} from '../src/viewport/renderAppearanceResolve';
import { renderKeysOf } from '../src/assembly/nestedSelection';

test('#1864 rgbVecToHex converts normalized RGB floats to #rrggbb', () => {
  assert.equal(rgbVecToHex([1, 0, 0]), '#ff0000');
  assert.equal(rgbVecToHex([0.2, 0.4, 0.8]), '#3366cc');
});

test('#1864 base-part bodies inherit Design color in Render mode unless explicitly overridden', () => {
  const render = defaultRender();
  const redDesign: [number, number, number] = [0.85, 0.2, 0.2];

  // No explicit render override → inherits Design color while keeping default PBR roughness/metallic
  const inherited = resolveBaseBodyRenderAppearance(render, 'b1', redDesign);
  assert.equal(inherited.color, '#d93333');
  assert.equal(inherited.roughness, render.defaultAppearance.roughness);
  assert.equal(inherited.metallic, render.defaultAppearance.metallic);

  // Without Design color → falls back to defaultAppearance
  const plain = resolveBaseBodyRenderAppearance(render, 'b2', undefined);
  assert.equal(plain.color, render.defaultAppearance.color);

  // Explicit Render override wins over Design color
  const overridden = resolveBaseBodyRenderAppearance(
    { ...render, appearances: { b1: { ...render.defaultAppearance, color: '#22aa44', metallic: 0.9 } } },
    'b1',
    redDesign,
  );
  assert.equal(overridden.color, '#22aa44');
  assert.equal(overridden.metallic, 0.9);
});

test('#1864 placed assembly instance bodies inherit per-body Design colors and honor inst:<id>:<bodyKey> > inst:<id>', () => {
  const render = defaultRender();
  const blockColor: [number, number, number] = [0.35, 0.38, 0.42];
  const coverColor: [number, number, number] = [0.8, 0.12, 0.12];

  // Inherit per-body Design colors when no Render override exists
  assert.equal(resolveInstanceBodyRenderAppearance(render, 'p1', 'b1', blockColor).color, '#59616b');
  assert.equal(resolveInstanceBodyRenderAppearance(render, 'p1', 'b2', coverColor).color, '#cc1f1f');

  // Instance-wide Render override applies to bodies without per-body override
  const withInstOverride = {
    ...render,
    appearances: {
      'inst:p1': { ...render.defaultAppearance, color: '#8899aa', metallic: 0.7 },
    },
  };
  assert.equal(resolveInstanceBodyRenderAppearance(withInstOverride, 'p1', 'b1', blockColor).color, '#8899aa');

  // Per-body Render override inst:<id>:<bodyKey> overrides both Design color and inst:<id>
  const withBodyOverride = {
    ...withInstOverride,
    appearances: {
      ...withInstOverride.appearances,
      'inst:p1:b2': { ...render.defaultAppearance, color: '#ffcc00', roughness: 0.2 },
    },
  };
  assert.equal(resolveInstanceBodyRenderAppearance(withBodyOverride, 'p1', 'b2', coverColor).color, '#ffcc00');
  assert.equal(resolveInstanceBodyRenderAppearance(withBodyOverride, 'p1', 'b2', coverColor).roughness, 0.2);
  assert.equal(resolveInstanceBodyRenderAppearance(withBodyOverride, 'p1', 'b1', blockColor).color, '#8899aa');
});

test('#1864 renderKeysOf maps instance#bodyIndex selections to inst:<id>:<bodyKey>', () => {
  const bodiesByInst = new Map([
    ['p1', { bodies: [{ key: 'b1' }, { key: 'b3' }, { key: 'b7' }] }],
  ]);
  const entryOf = (id: string) => bodiesByInst.get(id);

  // Whole instance selection → inst:p1
  assert.deepEqual(renderKeysOf(['p1'], entryOf), { keys: ['inst:p1'], mode: 'keys', nested: false });

  // Double-clicked single body inside instance → inst:p1:b3
  assert.deepEqual(renderKeysOf(['p1#1'], entryOf), { keys: ['inst:p1:b3'], mode: 'keys', nested: false });

  // Shift-selected multiple bodies inside instance → both per-body keys
  assert.deepEqual(renderKeysOf(['p1#0', 'p1#2'], entryOf), { keys: ['inst:p1:b1', 'inst:p1:b7'], mode: 'keys', nested: false });

  // Fallback without entryOf falls back cleanly to inst:p1
  assert.deepEqual(renderKeysOf(['p1#1']), { keys: ['inst:p1'], mode: 'keys', nested: false });
});

test('#1879 engineering material provides realistic default PBR metallic/roughness and placed-part inner render appearances are honored', () => {
  const render = defaultRender();
  const blockTint: [number, number, number] = [0.7, 0.72, 0.75];

  // Base body with al6061 engineering material inherits metallic aluminium PBR + Design color
  const al = resolveBaseBodyRenderAppearance(render, 'b1', blockTint, 'al6061');
  assert.equal(al.color, '#b3b8bf');
  assert.ok(al.metallic >= 0.9);
  assert.ok(al.roughness <= 0.4);

  // Grey cast iron gets sand-cast finish automatically
  const iron = resolveBaseBodyRenderAppearance(render, 'b2', undefined, 'grey-iron');
  assert.equal(iron.finish?.kind, 'sand-cast');
  assert.ok(iron.metallic >= 0.75);

  // Placed instance honors inst.doc.render.appearances[bodyKey] when parent has no override,
  // while parent inst:<id>:<bodyKey> override still wins
  const instChrome = { color: '#e6e8ea' as const, metallic: 1, roughness: 0.04, opacity: 1 };
  const fromInstDef = resolveInstanceBodyRenderAppearance(render, 'p1', 'b1', blockTint, instChrome, 'al6061');
  assert.equal(fromInstDef.roughness, 0.04);
  assert.equal(fromInstDef.metallic, 1);

  const parentOverride = {
    ...render,
    appearances: { 'inst:p1:b1': { color: '#a8161a' as const, metallic: 0, roughness: 0.5, opacity: 1, clearcoat: 1 } },
  };
  const fromParent = resolveInstanceBodyRenderAppearance(parentOverride, 'p1', 'b1', blockTint, instChrome, 'al6061');
  assert.equal(fromParent.color, '#a8161a');
  assert.equal(fromParent.clearcoat, 1);
});
