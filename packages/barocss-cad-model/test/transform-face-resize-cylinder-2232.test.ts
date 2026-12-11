import assert from 'node:assert/strict';
import test from 'node:test';
import { commandById, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { starterDoc } from '../src/engine/doc';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';

function bracketHoleCtx(): { ctx: Ctx; holeFaceIdx: number; baseVolume: number } {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, doc.nodes.length - 1);
  assert.ok(ev.ok, ev.ok ? '' : ev.message);
  const body = ev.bodies[0];
  assert.ok(body);
  const holeFaceIdx = body.mesh.faces.findIndex(f => f.exact?.kind === 'cylinder');
  assert.ok(holeFaceIdx >= 0, 'expected cylindrical hole face on starter bracket');
  return {
    ctx: { doc, bodies: ev.bodies, selection: { faces: [{ body: 0, face: holeFaceIdx }], edges: [], bodies: [] } },
    holeFaceIdx,
    baseVolume: body.volume,
  };
}

test('#2232 transform-face defaults to resize-cylinder on cylindrical faces with radial 3D handle', () => {
  const { ctx, holeFaceIdx } = bracketHoleCtx();
  const cmd = commandById('transform-face')!;
  const cyl = ctx.bodies[0].mesh.faces[holeFaceIdx].exact!;
  assert.equal(cyl.kind, 'cylinder');

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.mode, 'resize-cylinder');
  assert.ok(Math.abs(Number(defs.radius) - cyl.r) < 1e-3, `expected radius ${cyl.r}, got ${defs.radius}`);

  const handles = cmd.handles!(ctx, { ...defs, mode: 'resize-cylinder', radius: 6 });
  assert.equal(handles.length, 1);
  assert.equal(handles[0].key, 'radius');
  const dx = handles[0].at[0] - cyl.c[0];
  const dy = handles[0].at[1] - cyl.c[1];
  const radialDist = Math.hypot(dx, dy);
  assert.ok(Math.abs(radialDist - 6) < 1e-3, `expected radial handle at 6 mm from axis, got ${radialDist}`);
});

test('#2232 transform-face resize-cylinder resizes a cylindrical through-hole and supports History edit', () => {
  const { ctx, baseVolume } = bracketHoleCtx();
  const cmd = commandById('transform-face')!;

  const resizedDoc = cmd.build!(ctx, { mode: 'resize-cylinder', radius: 6 });
  const nodeIdx = resizedDoc.nodes.length - 1;
  assert.equal(resizedDoc.nodes[nodeIdx].kind, 'transform-face');
  assert.match(featureLabel(resizedDoc.nodes[nodeIdx], nodeIdx, resizedDoc.nodes), /Resize cylinder R6 mm/);

  const ev = evaluateDoc(resizedDoc, nodeIdx);
  assert.ok(ev.ok, ev.ok ? '' : ev.message);
  const expectedDelta = Math.PI * (6 * 6 - 4 * 4) * 8;
  assert.ok(
    Math.abs((baseVolume - ev.bodies[0].volume) - expectedDelta) < 2,
    `expected volume drop ~${expectedDelta.toFixed(1)}, got ${(baseVolume - ev.bodies[0].volume).toFixed(1)}`,
  );

  // History edit exposes New radius and updates cleanly
  const fields = editFields(resizedDoc.nodes, nodeIdx, resizedDoc.parameters);
  const radiusField = fields.find(f => f.key === 'radius');
  assert.ok(radiusField && radiusField.kind === 'number', 'expected radius History edit field');
  assert.equal(radiusField.get(resizedDoc.nodes), 6);
  const editedNodes = radiusField.set(resizedDoc.nodes, 5);
  const editedDoc = { ...resizedDoc, nodes: editedNodes };
  const evEdited = evaluateDoc(editedDoc, nodeIdx);
  assert.ok(evEdited.ok, evEdited.ok ? '' : evEdited.message);
  const expectedDelta5 = Math.PI * (5 * 5 - 4 * 4) * 8;
  assert.ok(
    Math.abs((baseVolume - evEdited.bodies[0].volume) - expectedDelta5) < 2,
    `expected edited volume drop ~${expectedDelta5.toFixed(1)}, got ${(baseVolume - evEdited.bodies[0].volume).toFixed(1)}`,
  );

  // Refuses non-positive radius
  assert.throws(() => cmd.build!(ctx, { mode: 'resize-cylinder', radius: 0 }), /positive radius/i);
});
