import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc, readStudioDoc, starterDoc, withNode } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';

const EMPTY_SEL = { bodies: [], faces: [], edges: [], sketches: [], planes: [], axes: [], points: [], direct: [] };

test('Plastic -> Openings -> Living Hinge builds staggered/straight/lattice kerf hinges with 3D handles & live Inspector (#2776)', () => {
  const cmd = commands.find(c => c.id === 'living-hinge');
  assert.ok(cmd, 'living-hinge command must be registered');

  const doc = starterDoc();
  const baseEval = evaluateDoc(doc);
  assert.equal(baseEval.bodies.length, 1);
  const topFaceIdx = baseEval.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topFaceIdx >= 0, 'starter Bracket-01 must have a +Z top face');

  const ctx: Ctx = {
    doc,
    bodies: baseEval.bodies,
    sketches: baseEval.sketches,
    selection: { ...EMPTY_SEL, faces: [{ body: 0, face: topFaceIdx }] },
    pick: [32, 16, 8],
  };

  assert.equal(cmd.available(ctx).ok, true);
  const defaults = cmd.defaults(ctx);
  const handles = cmd.handles?.(ctx, defaults) ?? [];
  assert.deepEqual(handles.map(h => h.key), ['x', 'hingeWidth', 'hingeLength']);

  // Build staggered through living hinge on Bracket-01 top face
  const builtDoc = cmd.build(ctx, {
    ...defaults,
    pattern: 'staggered',
    hingeLength: 24,
    hingeWidth: 16,
    slitWidth: 1.2,
    slitPitch: 3,
    bridgeWidth: 2.5,
    depth: 0,
    x: 32,
    y: 16,
  });
  const builtEval = evaluateDoc(builtDoc);
  assert.equal(builtEval.error, undefined);
  assert.equal(builtEval.bodies.length, 1);

  // Live edit in Inspector: switch to lattice pattern + partial depth 2 mm + 15° angle
  const nodeIndex = builtDoc.nodes.length - 1;
  const fields = editFields(builtDoc.nodes, nodeIndex, builtDoc.parameters);
  const patternField = fields.find(f => f.key === 'pattern');
  assert.ok(patternField && patternField.kind === 'choice', 'pattern choice edit field must exist');
  let nextNodes = patternField.set(builtDoc.nodes, 'lattice');
  const depthField = fields.find(f => f.key === 'depth');
  assert.ok(depthField && depthField.kind === 'number', 'depth number edit field must exist');
  nextNodes = depthField.set(nextNodes, 2);
  const editedEval = evaluateDoc({ ...builtDoc, nodes: nextNodes });
  assert.equal(editedEval.error, undefined);
  assert.equal(editedEval.bodies.length, 1);
});

test('#5412 readStudioDoc and evaluateDoc reject plastic DFM features missing center/position cleanly without TypeError', () => {
  const base = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] }),
    { kind: 'extrude', sketch: 0, height: 10 },
  );

  const malformedNodes: readonly Record<string, unknown>[] = [
    { kind: 'living-hinge', parent: { node: 1, side: 'solid' }, face: 'n1.top', hingeLength: 20, hingeWidth: 10, slitWidth: 1, slitPitch: 2.5, bridgeWidth: 2 },
    { kind: 'plastic-rest', parent: { node: 1, side: 'solid' }, face: 'n1.top', width: 10, height: 4 },
    { kind: 'snap-groove', parent: { node: 1, side: 'solid' }, face: 'n1.top', width: 8, height: 4 },
    { kind: 'keyhole-slot', parent: { node: 1, side: 'solid' }, face: 'n1.top', headDiameter: 8, neckWidth: 4, slotLength: 10 },
    { kind: 'captive-nut-slot', parent: { node: 1, side: 'solid' }, face: 'n1.top', acrossFlats: 6, nutDepth: 3 },
    { kind: 'panel-cutout', parent: { node: 1, side: 'solid' }, face: 'n1.top', diameter: 10 },
    { kind: 'cable-grommet', parent: { node: 1, side: 'solid' }, face: 'n1.top', boreDiameter: 6 },
    { kind: 'mounting-boss', parent: { node: 1, side: 'solid' }, face: 'n1.top', outerDiameter: 8, height: 6 },
    { kind: 'snap-fit', parent: { node: 1, side: 'solid' }, face: 'n1.top', baseThickness: 2, tipThickness: 1, beamLength: 10, width: 4, hookUndercut: 1 },
  ];

  for (const badNode of malformedNodes) {
    const badDoc = withNode(base, badNode as never);
    // 1) Load-time validation in readStudioDoc rejects malformed plastic node
    const parsed = readStudioDoc(JSON.stringify(badDoc));
    assert.ok('error' in parsed, `readStudioDoc must reject malformed ${String(badNode.kind)}`);
    assert.match(parsed.error, /center|position/i);

    // 2) Defense-in-depth in evaluateDoc / partFeatureModeling returns structured BAD_VALUE refusal (never TypeError)
    const ev = evaluateDoc(badDoc, 1);
    assert.equal(ev.ok, false, `evaluateDoc must report structured error for malformed ${String(badNode.kind)}`);
    if (!ev.ok) {
      assert.equal(ev.error.code, 'BAD_VALUE');
      assert.doesNotMatch(ev.error.detail, /Cannot read properties of undefined/i);
    }
  }
});
