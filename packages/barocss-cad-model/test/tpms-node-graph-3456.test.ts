import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addGraphNode,
  connectGraphNodes,
  createNodeGraph,
  evaluateTpmsField,
  isInsideTpmsShell,
  sampleTpmsVolumeFraction,
  syncNodeParams,
  topologicalSortGraph,
} from '../src/procedural/tpmsNodeGraph.ts';

test('procedural node graph sorts deterministically, syncs params, and rejects cycles', () => {
  let graph = createNodeGraph();
  graph = addGraphNode(graph, {
    id: 'shell',
    kind: 'brep-shell',
    label: 'Outer Shell',
    params: { thicknessMM: 2 },
  });
  graph = addGraphNode(graph, {
    id: 'infill',
    kind: 'tpms-infill',
    label: 'Gyroid Infill',
    params: { cellSizeMM: 10 },
  });
  graph = addGraphNode(graph, {
    id: 'export',
    kind: 'export-3mf',
    label: '3MF Export',
    params: { binary: true },
  });

  graph = connectGraphNodes(graph, {
    fromNodeId: 'shell',
    fromPort: 'body',
    toNodeId: 'infill',
    toPort: 'boundary',
  });
  graph = connectGraphNodes(graph, {
    fromNodeId: 'infill',
    fromPort: 'volume',
    toNodeId: 'export',
    toPort: 'mesh',
  });

  assert.deepEqual(topologicalSortGraph(graph), ['shell', 'infill', 'export']);

  const synced = syncNodeParams(graph, 'infill', { cellSizeMM: 14 });
  assert.equal(synced.nodes.find((n) => n.id === 'infill')?.params.cellSizeMM, 14);

  assert.throws(
    () =>
      connectGraphNodes(graph, {
        fromNodeId: 'export',
        fromPort: 'out',
        toNodeId: 'shell',
        toPort: 'in',
      }),
    /cycle detected/,
  );
});

test('TPMS fields evaluate gyroid, schwarz-p, and diamond shells with bounded density', () => {
  assert.equal(evaluateTpmsField('gyroid', [0, 0, 0], 10), 0);
  assert.equal(evaluateTpmsField('schwarz-p', [0, 0, 0], 10), 3);
  assert.equal(evaluateTpmsField('diamond', [0, 0, 0], 10), 0);

  assert.equal(
    isInsideTpmsShell([0, 0, 0], { kind: 'gyroid', cellSizeMM: 10, wallHalfThickness: 0.3 }),
    true,
  );
  assert.equal(
    isInsideTpmsShell([0, 0, 0], { kind: 'schwarz-p', cellSizeMM: 10, wallHalfThickness: 0.3 }),
    false,
  );

  const thin = sampleTpmsVolumeFraction(
    { kind: 'gyroid', cellSizeMM: 10, wallHalfThickness: 0.25 },
    9,
  );
  const thick = sampleTpmsVolumeFraction(
    { kind: 'gyroid', cellSizeMM: 10, wallHalfThickness: 0.8 },
    9,
  );
  assert.equal(thin.sampleCount, 729);
  assert.ok(thin.volumeFraction > 0 && thin.volumeFraction < 1);
  assert.ok(thick.volumeFraction > thin.volumeFraction);
});

test('TPMS helpers guard invalid cell sizes and resolutions', () => {
  assert.throws(() => evaluateTpmsField('gyroid', [0, 0, 0], 0), /positive/);
  assert.throws(
    () => sampleTpmsVolumeFraction({ kind: 'gyroid', cellSizeMM: 10, wallHalfThickness: 0.3 }, 0),
    /positive integer/,
  );
});
