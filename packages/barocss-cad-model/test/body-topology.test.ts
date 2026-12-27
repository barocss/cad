import test from 'node:test';
import assert from 'node:assert/strict';
import { subdBrep } from '@barocss/cad';
import { boxCage } from '../src/app/primitives';
import { nativeBodyTopology } from '../src/engine/bodyTopology';
import { emptyDoc, leafBodies, bodyKey, withNode, type StudioDoc } from '../src/engine/doc';
import { bodyKeyOf } from '../src/engine/partConversionState';
import { decodeStudioFile, encodeStudioFile, readStudioFileWithCache } from '../src/engine/container';
import { readStudioDoc } from '../src/engine/migrate';
import { deferMasses, evaluateDoc, evaluatePart, evaluatePreview, forgetSnapshots } from '../src/engine/evaluate';
const box = () => boxCage(30, 20, 16, 2, [0, 0, 0]);
const hole = () => { const cage = box(); return { ...cage, faces: cage.faces.slice(1) }; };
const doc = (open: boolean): StudioDoc => ({ ...emptyDoc(), nodes: [{ kind: 'subd', name: 'Topology box', cage: open ? hole() : box() }] });

test('native closed and open SubD classifications preserve input and count native boundary edges', () => {
  const closed = subdBrep(box()), open = subdBrep(hole());
  const before = JSON.stringify(open);
  assert.deepEqual(nativeBodyTopology(closed), { kind: 'solid', bodyCount: 1, openShells: 0, boundaryEdges: 0 });
  const result = nativeBodyTopology(open);
  assert.equal(result.kind, 'sheet'); assert.equal(result.openShells, 1);
  const expected = new Set(open.coedges.filter(c => c.twin === null).map(c => c.edge)).size;
  assert.ok(expected > 0); assert.equal(result.boundaryEdges, expected);
  assert.equal(JSON.stringify(open), before);
});

test('missing or contradictory native topology is unknown; mixed native body kinds are not called solid', () => {
  const closed = subdBrep(box());
  const unknown = { kind: 'unknown', openShells: null, boundaryEdges: null };
  assert.deepEqual(nativeBodyTopology(null), unknown); assert.deepEqual(nativeBodyTopology(undefined), unknown);
  assert.deepEqual(nativeBodyTopology({ ...closed, bodies: [] }), unknown);
  assert.deepEqual(nativeBodyTopology({ ...closed, shells: [] }), unknown);
  assert.deepEqual(nativeBodyTopology({ ...closed, shells: closed.shells.map(s => ({ ...s, closed: false })) }), unknown);
  const open = subdBrep(hole(), { id: 'other-sheet' });
  const mixed = { ...closed, bodies: [...closed.bodies, ...open.bodies], shells: [...closed.shells, ...open.shells],
    faces: [...closed.faces, ...open.faces], loops: [...closed.loops, ...open.loops],
    coedges: [...closed.coedges, ...open.coedges], edges: [...closed.edges, ...open.edges], vertices: [...closed.vertices, ...open.vertices] };
  assert.deepEqual(nativeBodyTopology(mixed), { kind: 'mixed', bodyCount: 2, openShells: 1, boundaryEdges: nativeBodyTopology(open).boundaryEdges });
  const closedSheet = { ...closed, bodies: closed.bodies.map(b => ({ ...b, kind: 'sheet' as const })) };
  assert.deepEqual(nativeBodyTopology(closedSheet), { kind: 'sheet', bodyCount: 1, openShells: 0, boundaryEdges: 0 });
});

test('main, part and preview evaluations carry topology without using volume or deferred mass', () => {
  for (const open of [false, true]) {
    const input = doc(open), before = JSON.stringify(input);
    const main = evaluateDoc(input, 101), part = evaluatePart(input, 102), preview = evaluatePreview(input, 103);
    assert.ok(main.ok); assert.ok(part.ok); assert.ok(preview.ok);
    assert.equal(main.bodies.length, 1);
    const expected = main.bodies[0].topology;
    assert.equal(expected?.kind, open ? 'sheet' : 'solid'); assert.equal(expected?.bodyCount, 1);
    assert.deepEqual(part.bodies[0].topology, expected); assert.deepEqual(preview.bodies[0].topology, expected);
    assert.equal(preview.bodies[0].volume, null);
    forgetSnapshots(); deferMasses(true);
    try { const pending = evaluateDoc(input, 104); assert.ok(pending.ok); assert.deepEqual(pending.bodies[0].topology, expected); }
    finally { deferMasses(false); forgetSnapshots(); }
    assert.equal(JSON.stringify(input), before);
  }
});


test('validated count distinguishes one output containing two native solids', () => {
  const a = subdBrep(box()), b = subdBrep(box(), { id: 'second-solid' });
  const joined = { ...a, bodies: [...a.bodies, ...b.bodies], shells: [...a.shells, ...b.shells],
    faces: [...a.faces, ...b.faces], loops: [...a.loops, ...b.loops],
    coedges: [...a.coedges, ...b.coedges], edges: [...a.edges, ...b.edges], vertices: [...a.vertices, ...b.vertices] };
  assert.deepEqual(nativeBodyTopology(joined), { kind: 'solid', bodyCount: 2, openShells: 0, boundaryEdges: 0 });
});

test('native encodeStudioFile -> decodeStudioFile -> readStudioDoc and instant-open cache preserve sheet and solid topology', async () => {
  const openDoc = withNode(emptyDoc(), { kind: 'subd', name: 'Topology box', cage: hole() });
  const initial = evaluateDoc(openDoc, 105);
  assert.ok(initial.ok);
  assert.equal(initial.bodies[0].topology?.kind, 'sheet');
  assert.equal(initial.bodies[0].topology?.openShells, 1);

  const bytes = encodeStudioFile(openDoc);
  const { text } = await decodeStudioFile(bytes);
  const reopened = readStudioDoc(text);
  assert.ok('doc' in reopened);
  const reEvaluated = evaluateDoc(reopened.doc, 106);
  assert.ok(reEvaluated.ok);
  assert.deepEqual(reEvaluated.bodies[0].topology, initial.bodies[0].topology);

  const cachedBytes = encodeStudioFile(openDoc, { cachedBodies: initial.bodies });
  const cachedRead = await readStudioFileWithCache(cachedBytes);
  assert.ok('doc' in cachedRead && cachedRead.cachedBodies?.length === 1);
  assert.deepEqual(cachedRead.cachedBodies[0].topology, initial.bodies[0].topology);
});

test('leafBodies and bodyKeyOf unwrap solid translate/rotate wrappers around multi-member frames without misclassifying split halves', () => {
  const frameDoc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      {
        id: 'n0',
        kind: 'frame',
        points: [[0, 0, 0], [20, 0, 0], [20, 20, 0]],
        segments: [[0, 1], [1, 2]],
        section: { kind: 'rect-tube', width: 10, height: 10, wall: 1, outerRadius: 0 },
      },
      { id: 'n1', kind: 'rotate', parent: { node: 0, side: 'solid' }, axis: 'z', angle: 90, pivot: [0, 0, 0] },
      { id: 'n2', kind: 'translate', parent: { node: 1, side: 'solid' }, offset: [50, 0, 0] },
    ],
  };
  const leaves = leafBodies(frameDoc.nodes);
  assert.deepEqual(leaves, [
    { node: 2, side: 'part0' },
    { node: 2, side: 'part1' },
  ]);
  assert.deepEqual(leaves.map(r => bodyKey(r, frameDoc.nodes)), ['b2_part0', 'b2_part1']);
  assert.equal(bodyKeyOf('n2/0', frameDoc.nodes), 'b2_part0');
  assert.equal(bodyKeyOf('n2/1', frameDoc.nodes), 'b2_part1');

  const splitSingleSideDoc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-5, -5], max: [5, 5] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
      { id: 'n2', kind: 'split', parent: { node: 1, side: 'solid' }, plane: { origin: [0, 0, 5], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'n3', kind: 'translate', parent: { node: 2, side: 'positive' }, offset: [20, 0, 0] },
    ],
  };
  const splitLeaves = leafBodies(splitSingleSideDoc.nodes);
  assert.deepEqual(splitLeaves, [
    { node: 2, side: 'negative' },
    { node: 3, side: 'solid' },
  ]);
  assert.equal(bodyKeyOf('n2/0', splitSingleSideDoc.nodes), 'b2_negative');
  assert.equal(bodyKeyOf('n2/1', splitSingleSideDoc.nodes), 'b2_positive');
});
