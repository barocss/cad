import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';

const EMPTY_SEL = { bodies: [], faces: [], edges: [], sketches: [], planes: [], axes: [], points: [], direct: [] };

test('Parts -> Hardware -> Pipe Flange builds slip-on, weld-neck, and blind flanges with 3D handles & live Inspector (#2806)', () => {
  const cmd = commands.find(c => c.id === 'pipe-flange');
  assert.ok(cmd, 'pipe-flange command registered');

  const doc = emptyDoc();
  const ctx: Ctx = { doc, bodies: [], sketches: [], selection: EMPTY_SEL };
  assert.equal(cmd.available(ctx).ok, true);

  const defs = cmd.defaults(ctx);
  assert.equal(defs.style, 'slip-on');
  const handles = cmd.handles?.(ctx, defs) ?? [];
  assert.deepEqual(handles.map(h => h.key), ['x', 'outerDiameter', 'flangeThickness', 'hubHeight']);

  const builtDoc = cmd.build(ctx, defs);
  const builtEval = evaluateDoc(builtDoc);
  assert.equal(builtEval.error, undefined);
  assert.equal(builtEval.bodies.length, 1);
  assert.equal(builtEval.bodies[0].topology?.kind, 'solid');

  // Round-trip save/load via schema/migrate.
  const reopened = readStudioDoc(JSON.stringify(builtDoc));
  assert.ok('doc' in reopened, 'round-trip readStudioDoc succeeds');

  // Live History Inspector edits to weld-neck and blind.
  const idx = builtDoc.nodes.length - 1;
  const fields = editFields(builtDoc.nodes, idx, builtDoc.parameters);
  const styleField = fields.find(f => f.key === 'style');
  assert.ok(styleField && styleField.kind === 'choice');

  const wnNodes = styleField.set(builtDoc.nodes, 'weld-neck');
  const wnEval = evaluateDoc({ ...builtDoc, nodes: wnNodes });
  assert.equal(wnEval.error, undefined);
  assert.equal(wnEval.bodies.length, 1);

  const blindNodes = styleField.set(builtDoc.nodes, 'blind');
  const blindEval = evaluateDoc({ ...builtDoc, nodes: blindNodes });
  assert.equal(blindEval.error, undefined);
  assert.equal(blindEval.bodies.length, 1);
});
