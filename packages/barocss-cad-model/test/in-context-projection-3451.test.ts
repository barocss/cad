import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addExternalReference,
  createReferenceGraph,
  projectSiblingGeometry,
  resolveRebuildOrder,
  type SketchPlaneFrame,
} from '../src/assembly/inContextProjection.ts';

const XY_PLANE: SketchPlaneFrame = {
  origin: [0, 0, 0],
  xAxis: [1, 0, 0],
  yAxis: [0, 1, 0],
  normal: [0, 0, 1],
};

test('projectSiblingGeometry transforms sibling edge through assembly poses into sketch 2D', () => {
  const projected = projectSiblingGeometry(
    {
      id: 'edge-top',
      occurrenceId: 'bracket-a',
      kind: 'edge',
      start: [0, 0, 10],
      end: [20, 0, 10],
    },
    {
      translation: [100, 50, 0],
      rotation: [
        [0, -1, 0],
        [1, 0, 0],
        [0, 0, 1],
      ],
    },
    'plate-b',
    'sketch-1',
    { translation: [100, 40, 0] },
    XY_PLANE,
  );

  assert.equal(projected.sourceOccurrenceId, 'bracket-a');
  assert.equal(projected.targetOccurrenceId, 'plate-b');
  assert.deepEqual(projected.start2d, [0, 10]);
  assert.deepEqual(projected.end2d, [0, 30]);
});

test('reference graph detects circular dependencies and computes deterministic rebuild order', () => {
  let graph = createReferenceGraph();
  graph = addExternalReference(graph, {
    fromOccurrenceId: 'base',
    toOccurrenceId: 'bracket',
    sourceId: 'edge-1',
    targetSketchId: 's1',
  });
  graph = addExternalReference(graph, {
    fromOccurrenceId: 'bracket',
    toOccurrenceId: 'cover',
    sourceId: 'axis-1',
    targetSketchId: 's2',
  });
  graph = addExternalReference(graph, {
    fromOccurrenceId: 'base',
    toOccurrenceId: 'cover',
    sourceId: 'edge-2',
    targetSketchId: 's2',
  });

  assert.deepEqual(resolveRebuildOrder(graph, 'base'), ['bracket', 'cover']);

  assert.throws(
    () =>
      addExternalReference(graph, {
        fromOccurrenceId: 'cover',
        toOccurrenceId: 'base',
        sourceId: 'edge-3',
        targetSketchId: 's0',
      }),
    /circular dependency/,
  );
});

test('projectSiblingGeometry rejects same-occurrence self projection', () => {
  assert.throws(
    () =>
      projectSiblingGeometry(
        { id: 'pt-1', occurrenceId: 'part-a', kind: 'point', start: [1, 2, 3] },
        { translation: [0, 0, 0] },
        'part-a',
        's1',
        { translation: [0, 0, 0] },
        XY_PLANE,
      ),
    /distinct/,
  );
});
