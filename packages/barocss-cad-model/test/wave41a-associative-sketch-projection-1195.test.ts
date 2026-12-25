import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, type DocPlane, type SketchNode, type StudioDoc } from '../src/doc/types';
import { parentsOf, usesOf } from '../src/doc/graph';
import { renumber } from '../src/doc/renumber';
import { SketchNodeSchema } from '../src/schema/nodes';
import { evaluateDoc } from '../src/engine/evaluate';
import {
  breakSketchProjectionLink,
  inspectSketchProjections,
} from '../src/engine/part';

const TOP_PLANE_Z10: DocPlane = {
  origin: [0, 0, 10],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
};

function findBodyByNodeIndex(doc: StudioDoc, nodeIndex: number) {
  const res = evaluateDoc(doc);
  const body = res.bodies.find(b => b.ref?.node === nodeIndex);
  assert.ok(body, `expected body for node ${nodeIndex}`);
  return body;
}

test('Wave 41A (#1195): upstream box width edit automatically re-projects straight edge onto Sketch 2 and moves Boss 2', () => {
  // Base Box 1: 20 x 20 x 10
  const baseDoc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { kind: 'extrude', sketch: 0, height: 10 },
    ],
  };

  const box1 = findBodyByNodeIndex(baseDoc, 1);
  // Find the +X top edge (x === 20, z === 10)
  const plusXTopEdge = box1.mesh.edges.find(
    e =>
      Math.abs(e.a[0] - 20) < 1e-3 &&
      Math.abs(e.b[0] - 20) < 1e-3 &&
      Math.abs(e.a[2] - 10) < 1e-3 &&
      Math.abs(e.b[2] - 10) < 1e-3,
  );
  assert.ok(plusXTopEdge && plusXTopEdge.names.length > 0, 'expected +X top edge on Box 1');
  const edgeName = plusXTopEdge.names[0];

  // Sketch 2 on top face (z = 10): loop [10,0] -> [20,0] -> [20,20] -> [10,20],
  // with segment 1 ([20,0] -> [20,20]) driven associatively by Box 1's +X top edge.
  const sketch2: SketchNode = {
    kind: 'sketch',
    profile: 'loop',
    plane: TOP_PLANE_Z10,
    segments: [
      { kind: 'line', start: [10, 0] },
      { kind: 'line', start: [20, 0] },
      { kind: 'line', start: [20, 20] },
      { kind: 'line', start: [10, 20] },
    ],
    projectedRefs: [
      {
        id: 'proj_edge_x',
        mode: 'project',
        sourceBody: { node: 1, side: 'solid' },
        entityName: edgeName,
        entityKind: 'edge',
        target: { kind: 'segment', loop: 'outer', segmentIndex: 1 },
      },
    ],
  };

  const doc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      baseDoc.nodes[0],
      baseDoc.nodes[1],
      sketch2,
      { kind: 'extrude', sketch: 2, height: 5 },
    ],
  };

  // Initial evaluation: Boss 2 spans X in [10, 20]
  const bossInitial = findBodyByNodeIndex(doc, 3);
  assert.ok(Math.abs(bossInitial.mesh.bounds.min[0] - 10) < 1e-3);
  assert.ok(Math.abs(bossInitial.mesh.bounds.max[0] - 20) < 1e-3);

  const initialStatus = inspectSketchProjections(doc, 2);
  assert.equal(initialStatus.length, 1);
  assert.equal(initialStatus[0].status, 'resolved');
  assert.equal(initialStatus[0].refId, 'proj_edge_x');

  // Edit Box 1 width: 20 -> 35
  const editedDoc: StudioDoc = {
    ...doc,
    nodes: doc.nodes.map((n, idx) =>
      idx === 0 ? { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [35, 20] } : n,
    ),
  };

  const bossUpdated = findBodyByNodeIndex(editedDoc, 3);
  assert.ok(Math.abs(bossUpdated.mesh.bounds.min[0] - 10) < 1e-3);
  assert.ok(Math.abs(bossUpdated.mesh.bounds.max[0] - 35) < 1e-3, `expected Boss 2 max X = 35, got ${bossUpdated.mesh.bounds.max[0]}`);
  assert.ok(Math.abs(bossUpdated.mesh.bounds.max[2] - 15) < 1e-3);
});

test('Wave 41A (#1195): upstream cylinder move & radius edit automatically re-projects circular edge/face onto Sketch 2', () => {
  const baseDoc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'circle', center: [10, 10], radius: 5 },
      { kind: 'extrude', sketch: 0, height: 10 },
    ],
  };

  const cyl = findBodyByNodeIndex(baseDoc, 1);
  const cylFace = cyl.mesh.faces.find(f => f.exact?.kind === 'cylinder');
  assert.ok(cylFace, 'expected cylindrical wall face on Cylinder 1');

  const sketch2: SketchNode = {
    kind: 'sketch',
    profile: 'circle',
    plane: TOP_PLANE_Z10,
    center: [10, 10],
    radius: 5,
    projectedRefs: [
      {
        id: 'proj_cyl_face',
        mode: 'project',
        sourceBody: { node: 1, side: 'solid' },
        entityName: cylFace.name,
        entityKind: 'face',
        target: { kind: 'circle' },
      },
    ],
  };

  const doc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      baseDoc.nodes[0],
      baseDoc.nodes[1],
      sketch2,
      { kind: 'extrude', sketch: 2, height: 6 },
    ],
  };

  // Move cylinder center [10, 10] -> [18, 12] and radius 5 -> 7
  const editedDoc: StudioDoc = {
    ...doc,
    nodes: doc.nodes.map((n, idx) =>
      idx === 0 ? { kind: 'sketch', profile: 'circle', center: [18, 12], radius: 7 } : n,
    ),
  };

  const boss = findBodyByNodeIndex(editedDoc, 3);
  assert.ok(Math.abs(boss.mesh.bounds.min[0] - 11) < 0.05, `expected min X ~ 11, got ${boss.mesh.bounds.min[0]}`);
  assert.ok(Math.abs(boss.mesh.bounds.max[0] - 25) < 0.05, `expected max X ~ 25, got ${boss.mesh.bounds.max[0]}`);
  assert.ok(Math.abs(boss.mesh.bounds.min[1] - 5) < 0.05, `expected min Y ~ 5, got ${boss.mesh.bounds.min[1]}`);
  assert.ok(Math.abs(boss.mesh.bounds.max[1] - 19) < 0.05, `expected max Y ~ 19, got ${boss.mesh.bounds.max[1]}`);

  const statuses = inspectSketchProjections(editedDoc, 2);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].status, 'resolved');
});

test('Wave 41A (#1195): planar face intersect mode tracks upstream side face on mid-height sketch plane', () => {
  const baseDoc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { kind: 'extrude', sketch: 0, height: 10 },
    ],
  };

  const box1 = findBodyByNodeIndex(baseDoc, 1);
  const plusXFace = box1.mesh.faces.find(
    f => f.kind === 'plane' && f.normal[0] > 0.99 && Math.abs(f.centroid[0] - 20) < 1e-3,
  );
  assert.ok(plusXFace, 'expected +X planar side face on Box 1');

  const midPlane: DocPlane = { origin: [0, 0, 5], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const sketch2: SketchNode = {
    kind: 'sketch',
    profile: 'loop',
    plane: midPlane,
    segments: [
      { kind: 'line', start: [10, 0] },
      { kind: 'line', start: [20, 0] },
      { kind: 'line', start: [20, 20] },
      { kind: 'line', start: [10, 20] },
    ],
    projectedRefs: [
      {
        id: 'intersect_side_x',
        mode: 'intersect',
        sourceBody: { node: 1, side: 'solid' },
        entityName: plusXFace.name,
        entityKind: 'face',
        target: { kind: 'segment', loop: 'outer', segmentIndex: 1 },
      },
    ],
  };

  const doc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [32, 20] },
      baseDoc.nodes[1],
      sketch2,
      { kind: 'extrude', sketch: 2, height: 4 },
    ],
  };

  const boss = findBodyByNodeIndex(doc, 3);
  assert.ok(Math.abs(boss.mesh.bounds.max[0] - 32) < 1e-3, `expected intersected Boss 2 max X = 32, got ${boss.mesh.bounds.max[0]}`);
  const statuses = inspectSketchProjections(doc, 2);
  assert.equal(statuses[0].status, 'resolved');
});

test('Wave 41A (#1195): broken link diagnostic & graceful degradation when upstream body is suppressed or entity missing', () => {
  const sketch2: SketchNode = {
    kind: 'sketch',
    profile: 'circle',
    plane: TOP_PLANE_Z10,
    center: [10, 10],
    radius: 5,
    projectedRefs: [
      {
        id: 'proj_missing_entity',
        mode: 'project',
        sourceBody: { node: 1, side: 'solid' },
        entityName: 'n2.does_not_exist',
        entityKind: 'face',
        target: { kind: 'circle' },
      },
    ],
  };

  const missingEntityDoc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { kind: 'extrude', sketch: 0, height: 10 },
      sketch2,
      { kind: 'extrude', sketch: 2, height: 5 },
    ],
  };

  // Must NOT crash evaluateDoc — falls back to static 2D circle [10, 10], r = 5
  const bossFallback = findBodyByNodeIndex(missingEntityDoc, 3);
  assert.ok(Math.abs(bossFallback.mesh.bounds.min[0] - 5) < 0.05);
  assert.ok(Math.abs(bossFallback.mesh.bounds.max[0] - 15) < 0.05);

  const missingStatuses = inspectSketchProjections(missingEntityDoc, 2);
  assert.equal(missingStatuses.length, 1);
  assert.equal(missingStatuses[0].status, 'broken');
  assert.ok(missingStatuses[0].reason && missingStatuses[0].reason.includes('not found'));

  // Now suppress upstream body (node 1)
  const suppressedDoc: StudioDoc = {
    ...missingEntityDoc,
    nodes: missingEntityDoc.nodes.map((n, idx) => (idx === 1 ? { ...n, suppressed: true } : n)),
  };

  const bossAfterSuppress = findBodyByNodeIndex(suppressedDoc, 3);
  assert.ok(Math.abs(bossAfterSuppress.mesh.bounds.max[0] - 15) < 0.05);

  const suppressedStatuses = inspectSketchProjections(suppressedDoc, 2);
  assert.equal(suppressedStatuses.length, 1);
  assert.equal(suppressedStatuses[0].status, 'broken');
  assert.ok(suppressedStatuses[0].reason && suppressedStatuses[0].reason.includes('suppressed'));
});

test('Wave 41A (#1195): breakSketchProjectionLink bakes live coordinates and detaches from subsequent upstream edits', () => {
  const baseDoc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'circle', center: [10, 10], radius: 5 },
      { kind: 'extrude', sketch: 0, height: 10 },
    ],
  };
  const cyl = findBodyByNodeIndex(baseDoc, 1);
  const cylFace = cyl.mesh.faces.find(f => f.exact?.kind === 'cylinder');
  assert.ok(cylFace);

  const doc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'circle', center: [22, 14], radius: 6 },
      { kind: 'extrude', sketch: 0, height: 10 },
      {
        kind: 'sketch',
        profile: 'circle',
        plane: TOP_PLANE_Z10,
        center: [10, 10],
        radius: 5,
        projectedRefs: [
          {
            id: 'proj_c1',
            mode: 'project',
            sourceBody: { node: 1, side: 'solid' },
            entityName: cylFace.name,
            entityKind: 'face',
            target: { kind: 'circle' },
          },
        ],
      },
      { kind: 'extrude', sketch: 2, height: 5 },
    ],
  };

  // Break the projection link — should bake live center [22, 14], radius 6
  const detachedDoc = breakSketchProjectionLink(doc, 2, 'proj_c1');
  const detachedSketch = detachedDoc.nodes[2] as Extract<SketchNode, { profile: 'circle' }>;
  assert.equal(detachedSketch.projectedRefs, undefined);
  assert.deepEqual(detachedSketch.center, [22, 14]);
  assert.equal(detachedSketch.radius, 6);
  assert.deepEqual(inspectSketchProjections(detachedDoc, 2), []);

  // Subsequent upstream edit [22, 14] -> [40, 40] must NOT move detached Boss 2
  const editedAfterDetach: StudioDoc = {
    ...detachedDoc,
    nodes: detachedDoc.nodes.map((n, idx) =>
      idx === 0 ? { kind: 'sketch', profile: 'circle', center: [40, 40], radius: 9 } : n,
    ),
  };
  const boss = findBodyByNodeIndex(editedAfterDetach, 3);
  assert.ok(Math.abs(boss.mesh.bounds.min[0] - 16) < 0.05);
  assert.ok(Math.abs(boss.mesh.bounds.max[0] - 28) < 0.05);
});

test('Wave 41A (#1195): dependency graph, node renumbering, and Zod schema preserve projectedRefs', () => {
  const sketch: SketchNode = {
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: 5,
    projectedRefs: [
      {
        id: 'p1',
        mode: 'project',
        sourceBody: { node: 2, side: 'solid' },
        entityName: 'n3.top|n3.side0',
        entityKind: 'edge',
        target: { kind: 'circle' },
      },
      {
        id: 'p2',
        mode: 'intersect',
        sourceBody: { node: 4, side: 'positive' },
        entityName: 'n5.side1',
        entityKind: 'face',
        target: { kind: 'segment', loop: 'outer', segmentIndex: 0 },
      },
    ],
  };

  // Dependency graph
  assert.deepEqual(parentsOf(sketch), [2, 4]);
  assert.deepEqual(usesOf(sketch), [2, 4]);

  // Renumbering
  const renumbered = renumber(sketch, i => i + 10) as SketchNode;
  assert.equal(renumbered.projectedRefs?.[0].sourceBody.node, 12);
  assert.equal(renumbered.projectedRefs?.[0].sourceBody.side, 'solid');
  assert.equal(renumbered.projectedRefs?.[1].sourceBody.node, 14);
  assert.equal(renumbered.projectedRefs?.[1].sourceBody.side, 'positive');

  // Zod schema validation
  const parsed = SketchNodeSchema.safeParse(sketch);
  assert.equal(parsed.success, true, parsed.success ? '' : JSON.stringify(parsed.error.issues));
});

test('#5325: 3D projected rectangle with R=5 corner fillets extrudes without sideTags mismatch and updates on parent resize (40 -> 60 mm)', () => {
  // Exact 40x40 rectangle with R=5 corner fillets (8 segments: 4 lines + 4 quarter-circle arcs)
  const filleted40Segments: Extract<SketchNode, { profile: 'loop' }>['segments'] = [
    { kind: 'line', start: [5, 0] },
    { kind: 'arc', start: [35, 0], center: [35, 5], direction: 'ccw' },
    { kind: 'line', start: [40, 5] },
    { kind: 'arc', start: [40, 35], center: [35, 35], direction: 'ccw' },
    { kind: 'line', start: [35, 40] },
    { kind: 'arc', start: [5, 40], center: [5, 35], direction: 'ccw' },
    { kind: 'line', start: [0, 35] },
    { kind: 'arc', start: [0, 5], center: [5, 5], direction: 'ccw' },
  ];
  const outerTags = ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8'];

  for (const target of [
    { kind: 'loop' as const, loop: 'outer' as const },
    { kind: 'rectangle' as const },
  ]) {
    const makeDoc = (size: number): StudioDoc => ({
      format: 'barocss-cad-model',
      schema: 3,
      units: 'mm',
      parameters: {},
      nodes: [
        { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [size, size] },
        { kind: 'extrude', sketch: 0, height: 20 },
        {
          kind: 'sketch',
          profile: 'loop',
          plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          segments: filleted40Segments,
          sideTags: { outer: [...outerTags] },
          projectedRefs: [
            {
              id: 'proj_top',
              mode: 'project',
              sourceBody: { node: 1, side: 'solid' },
              entityName: 'n1.top',
              entityKind: 'face',
              target,
            },
          ],
        },
        { kind: 'extrude', sketch: 2, height: 10 },
      ],
    });

    // 1. Initial 40x40 box -> extruded filleted profile has exact volume (1600 - (4 - pi)*25) * 10
    const doc40 = makeDoc(40);
    const statuses40 = inspectSketchProjections(doc40, 2);
    assert.equal(statuses40.length, 1);
    assert.equal(statuses40[0].status, 'resolved', statuses40[0].reason);
    const body40 = findBodyByNodeIndex(doc40, 3);
    const expectedVol40 = (40 * 40 - (4 - Math.PI) * 25) * 10;
    assert.ok(Math.abs(body40.volume - expectedVol40) < 5, `40x40 filleted extrude vol ${body40.volume} vs ${expectedVol40}`);

    // 2. Resize parent box 40 -> 60 mm -> projected filleted profile updates associatively to (3600 - (4 - pi)*25) * 10
    const doc60 = makeDoc(60);
    const statuses60 = inspectSketchProjections(doc60, 2);
    assert.equal(statuses60.length, 1);
    assert.equal(statuses60[0].status, 'resolved', statuses60[0].reason);
    const body60 = findBodyByNodeIndex(doc60, 3);
    const expectedVol60 = (60 * 60 - (4 - Math.PI) * 25) * 10;
    assert.ok(Math.abs(body60.volume - expectedVol60) < 5, `60x60 filleted extrude vol ${body60.volume} vs ${expectedVol60}`);
    assert.ok(Math.abs((body60.mesh.bounds.max[0] - body60.mesh.bounds.min[0]) - 60) < 0.05);
    assert.ok(Math.abs((body60.mesh.bounds.max[1] - body60.mesh.bounds.min[1]) - 60) < 0.05);
  }

  // 3. Non-fillet segment-count mismatch (e.g. 6-segment polygon with 6 sideTags updated to 4-segment face loop) reconciles sideTags cleanly
  const mismatchDoc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { kind: 'extrude', sketch: 0, height: 20 },
      {
        kind: 'sketch',
        profile: 'loop',
        plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        segments: [
          { kind: 'line', start: [5, 0] },
          { kind: 'line', start: [35, 0] },
          { kind: 'line', start: [40, 5] },
          { kind: 'line', start: [40, 35] },
          { kind: 'line', start: [35, 40] },
          { kind: 'line', start: [0, 35] },
        ],
        sideTags: { outer: ['e1', 'e2', 'e3', 'e4', 'e5', 'e6'] },
        projectedRefs: [
          {
            id: 'proj_top_plain',
            mode: 'project',
            sourceBody: { node: 1, side: 'solid' },
            entityName: 'n1.top',
            entityKind: 'face',
            target: { kind: 'loop', loop: 'outer' },
          },
        ],
      },
      { kind: 'extrude', sketch: 2, height: 10 },
    ],
  };
  const bodyPlain = findBodyByNodeIndex(mismatchDoc, 3);
  assert.ok(Math.abs(bodyPlain.volume - 40 * 40 * 10) < 1, `reconciled plain extrude vol ${bodyPlain.volume}`);
});
