import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { editSavedDraftCommand } from '../src/app/draftEdit';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';

test('Draft command supports symmetric and asymmetric two-sided parting-plane draft with History edit (#2479)', () => {
  const cmd = commands.find(c => c.id === 'draft');
  assert.ok(cmd, 'draft command must be registered');

  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 20 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 1);
  const body = ev.bodies[0];
  const sideIndices = body.mesh.faces
    .map((f, idx) => ({ f, idx }))
    .filter(({ f }) => Math.abs(f.normal[2]) < 0.5)
    .map(({ idx }) => ({ body: 0, face: idx }));
  assert.equal(sideIndices.length, 4);

  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: sideIndices, edges: [], sketches: [] } };
  assert.equal(cmd.available(ctx).ok, true);

  // Symmetric parting draft at Z=10, ±8°
  const symDoc = cmd.build!(ctx, { sides: 'symmetric', deg: 8, deg2: 8, pull: 'z', neutral: 10 });
  const draftIdx = symDoc.nodes.length - 1;
  assert.equal(featureLabel(symDoc.nodes[draftIdx], draftIdx, symDoc.nodes), 'Draft ±8° × 4');
  const symEv = evaluateDoc(symDoc, 1);
  assert.ok(symEv.ok, symEv.ok ? '' : JSON.stringify(symEv.error));
  assert.equal(symEv.bodies.length, 1);
  assert.equal(symEv.bodies[0].topology?.kind, 'solid');
  assert.ok((symEv.bodies[0].mass ?? 0) < (body.mass ?? Infinity));

  // History edit into asymmetric two-sided draft (10° / 4°)
  const edit = editSavedDraftCommand(symDoc, draftIdx);
  assert.ok(edit, 'saved two-sided draft must support History edit');
  const asymDoc = edit.build!(
    { doc: symDoc, bodies: symEv.bodies, selection: ctx.selection },
    { sides: 'two', deg: 10, deg2: 4, pull: 'z', neutral: 10 },
  );
  assert.equal(featureLabel(asymDoc.nodes[draftIdx], draftIdx, asymDoc.nodes), 'Draft 10°/4° × 4');
  const asymEv = evaluateDoc(asymDoc, 1);
  assert.ok(asymEv.ok, asymEv.ok ? '' : JSON.stringify(asymEv.error));
  assert.equal(asymEv.bodies[0].topology?.kind, 'solid');
});
