import test from 'node:test';
import assert from 'node:assert/strict';
import { extrudeCommand } from '../src/app/profileCommands';
import type { Ctx } from '../src/app/commands';
import { rectanglePart } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { evaluateDoc } from '../src/engine/evaluate';

test('extrudeCommand handle exposes flipOnZero when extruding a sketch on a base solid', () => {
  const baseDoc = rectanglePart(64, 32, 8);
  const baseEval = evaluateDoc(baseDoc, 1);
  const topFace = baseEval.bodies[0].mesh.faces.find(f => f.normal[2] > 0.99);
  assert.ok(topFace, 'expected top face');

  // Sketch anchored on the top face of the base solid (Z = 8).
  const doc = withNode(baseDoc, {
    kind: 'sketch',
    plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    on: baseEval.bodies[0].ref!,
    profile: 'rectangle',
    min: [20, 10],
    max: [32, 22],
  });
  const eval2 = evaluateDoc(doc, 2);
  const sketchIndex = doc.nodes.length - 1;
  const ctx: Ctx = {
    doc,
    bodies: eval2.bodies,
    selection: { bodies: [], faces: [], edges: [], sketches: [sketchIndex] },
    direct: [],
  };

  const joinHandles = extrudeCommand.handles!(ctx, { h: 8, draft: 0, op: 'join', depth: 'distance' });
  assert.equal(joinHandles.length, 1);
  assert.equal(joinHandles[0].key, 'h');
  assert.ok((joinHandles[0].min ?? 0) < 0, 'join handle on base solid should allow dragging below zero');
  assert.deepEqual(joinHandles[0].flipOnZero, { key: 'op', normal: 'join', flipped: 'cut', minAbs: 0.1 });

  const cutHandles = extrudeCommand.handles!(ctx, { h: 5, draft: 0, op: 'cut', depth: 'distance' });
  assert.equal(cutHandles.length, 1);
  assert.deepEqual(cutHandles[0].dir, [0, 0, -1]);
  assert.deepEqual(cutHandles[0].flipOnZero, { key: 'op', normal: 'cut', flipped: 'join', minAbs: 0.1 });
});

test('extrudeCommand handle on standalone sketch without base solid keeps min 0.1 and no flipOnZero', () => {
  const doc = {
    ...rectanglePart(20, 20, 8),
    nodes: [rectanglePart(20, 20, 8).nodes[0]],
  };
  const eval1 = evaluateDoc(doc, 1);
  const ctx: Ctx = {
    doc,
    bodies: eval1.bodies,
    selection: { bodies: [], faces: [], edges: [], sketches: [0] },
    direct: [],
  };
  const handles = extrudeCommand.handles!(ctx, { h: 8, draft: 0, depth: 'distance' });
  assert.equal(handles.length, 1);
  assert.equal(handles[0].min, 0.1);
  assert.equal(handles[0].flipOnZero, undefined);
});
