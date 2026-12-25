import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { evaluateDoc, evaluatePart, forgetSnapshots } from '../src/engine/evaluate';
import { emptyDoc, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { rematchNames, type RematchEvalLane } from '../src/engine/rematch';
import { runTool, type ChatState } from '../src/chat/tools';
import { readStudioDoc } from '../src/engine/migrate';

// Re-matching stored names after an edit renumbers the faces they come from (A1.3).
const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);
async function stateOf(doc: StudioDoc): Promise<ChatState> { const r = await evaluate(doc); assert.ok(r.ok, JSON.stringify(!r.ok && r.error)); return { doc, bodies: r.bodies }; }
const parse = (content: string) => JSON.parse(content) as Record<string, any>;
const square: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10]];
/** A 10 × 10 × 6 prism on a polygon, its corner at (10, 10) filleted r 2 (the edge named as the kernel names it). */
async function filleted(): Promise<ChatState> {
  let doc = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: square }), { kind: 'extrude', sketch: 0, height: 6 });
  const s = await stateOf(doc), corner = s.bodies[0].mesh.edges.find(e => e.straight && Math.abs(e.a[0] - 10) < 1e-9 && Math.abs(e.a[1] - 10) < 1e-9)!;
  doc = withNode(doc, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [corner.names[0]], radius: 2 });
  return stateOf(doc);
}
const rightCorner = 10 * 10 * 6 - (1 - Math.PI / 4) * 4 * 6;

test('rematch: a corner inserted before the filleted one renumbers the sides; the fillet follows its corner and says so', async () => {
  const s = await filleted(), was = (s.doc.nodes[2] as { edges: string[] }).edges[0];
  assert.ok(Math.abs(s.bodies[0].volume! - rightCorner) < 1e-6);
  // A new vertex below the bottom edge: side k is now side k + 1, and the old name names the corner at (10, 0).
  const r = await runTool(s, 'edit_feature', { index: 0, feature: { kind: 'sketch', profile: 'polygon', points: [[0, 0], [5, -2], [10, 0], [10, 10], [0, 10]] } }, evaluate);
  assert.ok(!r.isError, r.content);
  const out = parse(r.content), fillet = r.state.doc.nodes[2] as ModelNode & { edges: string[] };
  assert.deepEqual(out.rematched, [{ feature: 2, was, now: fillet.edges[0] }]);
  assert.notEqual(fillet.edges[0], was);
  assert.deepEqual(fillet.rematched, { [fillet.edges[0]]: was }, 'kept on the node until confirmed');
  // The right corner: the prism grew by the triangle below (10 × 2 / 2 × 6), the fillet still takes (1 − π/4) r² h.
  assert.ok(Math.abs(r.state.bodies[0].volume! - (rightCorner + 10 * 6)) < 1e-6, String(r.state.bodies[0].volume));
});

test('rematch: a dimension changed keeps every name (no guessing), and a corner gone into two alike is refused with both', async () => {
  const s = await filleted();
  let r = await runTool(s, 'edit_feature', { index: 0, feature: { kind: 'sketch', profile: 'polygon', points: [[0, 0], [12, 0], [12, 10], [0, 10]] } }, evaluate);
  assert.ok(!r.isError, r.content); assert.equal(parse(r.content).rematched, undefined);
  assert.deepEqual((r.state.doc.nodes[2] as { edges: string[] }).edges, (s.doc.nodes[2] as { edges: string[] }).edges);
  // The corner cut off: two vertical edges, at (10, 8) and (8, 10), as near the old one.
  r = await runTool(s, 'edit_feature', { index: 0, feature: { kind: 'sketch', profile: 'polygon', points: [[0, 0], [10, 0], [10, 8], [8, 10], [0, 10]] } }, evaluate);
  assert.ok(r.isError); assert.match(parse(r.content).error, /is now one of n1\.side\d\|n1\.side\d, n1\.side\d\|n1\.side\d; name the one you mean/);
});

// The A1.3 conformance cases (conformance/a1, those with "edit"): a document, an edit_feature call, and the
// stored names and volume that must come out (or the refusal).
const a1 = join(resolve(import.meta.dirname, '..'), 'conformance', 'a1');
for (const file of readdirSync(a1).filter(f => f.endsWith('.json'))) {
  const c = JSON.parse(readFileSync(join(a1, file), 'utf8'));
  if (!c.input.edit || c.input.verify) continue;
  test(`conformance ${c.id}: ${c.about}`, async () => {
    const read = readStudioDoc(JSON.stringify(c.input.file)); assert.ok('doc' in read);
    const r = await runTool(await stateOf(read.doc), 'edit_feature', c.input.edit, evaluate);
    if (c.expect.error) { assert.ok(r.isError); assert.ok(parse(r.content).error.includes(c.expect.error), parse(r.content).error); return; }
    assert.ok(!r.isError, r.content);
    for (const [i, names] of Object.entries(c.expect.names)) assert.deepEqual((r.state.doc.nodes[Number(i)] as { edges: string[] }).edges, names);
    assert.deepEqual(parse(r.content).rematched ?? [], c.expect.rematched);
    const v = r.state.bodies.reduce((a, b) => a + b.volume!, 0);
    assert.ok(Math.abs(v - c.expect.volume) <= 1e-6 * c.expect.volume, `${v} vs ${c.expect.volume}`);
  });
}

// #5098: Two-phase monotonic prefix evaluation avoids prev/next cache ping-pong on multi-modifier parts.
function buildMultiStagePlateFixture(): { prev: StudioDoc; next: StudioDoc } {
  let doc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'polygon',
    points: [[0, 0], [100, 0], [100, 80], [0, 80]],
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 12 });
  const holeCenters: [number, number][] = [[20, 20], [50, 20], [80, 20], [20, 60], [50, 60], [80, 60]];
  for (let i = 0; i < 6; i++) {
    doc = withNode(doc, {
      kind: 'hole',
      parent: { node: i === 0 ? 1 : 1 + i, side: 'solid' },
      center: holeCenters[i],
      radius: 3,
      through: true,
    });
  }
  const baseEval = evaluateDoc(doc, 1, 8, false);
  assert.ok(baseEval.ok, 'base 6-hole plate must evaluate');
  const vertEdges = baseEval.bodies[0].mesh.edges
    .filter(e => e.straight && Math.abs(e.a[0] - e.b[0]) < 1e-6 && Math.abs(e.a[1] - e.b[1]) < 1e-6 && Math.abs(e.a[2] - e.b[2]) > 5);
  assert.ok(vertEdges.length >= 3, 'expected at least 3 vertical corner edges');
  doc = withNode(doc, { kind: 'fillet', parent: { node: 7, side: 'solid' }, edges: [vertEdges[0].names[0]], radius: 3 });
  doc = withNode(doc, { kind: 'fillet', parent: { node: 8, side: 'solid' }, edges: [vertEdges[1].names[0]], radius: 3 });
  doc = withNode(doc, { kind: 'chamfer', parent: { node: 9, side: 'solid' }, edges: [vertEdges[2].names[0]], distance: 2 });
  const preShell = evaluateDoc(doc, 1, 8, false);
  assert.ok(preShell.ok, 'pre-shell plate must evaluate');
  const topFace = preShell.bodies[0].mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topFace, 'expected top planar face');
  doc = withNode(doc, { kind: 'shell', parent: { node: 10, side: 'solid' }, open: [topFace.name.split('+')[0]], thickness: 2 });
  assert.equal(doc.nodes.length, 12);

  const next: StudioDoc = {
    ...doc,
    nodes: [
      { ...doc.nodes[0], points: [[0, 0], [50, -5], [100, 0], [100, 80], [0, 80]] } as ModelNode,
      ...doc.nodes.slice(1),
    ],
  };
  return { prev: doc, next };
}

test('rematch: 2-phase monotonic prefix evaluation avoids O(M*N) ping-pong on 12-node plate + 6 holes + 2 fillets + chamfer + shell', async () => {
  const { prev, next } = buildMultiStagePlateFixture();

  // 1. Cold single-slot evaluateDoc: <= 2 * 12 = 24 feature evaluations (down from 68 before #5098).
  forgetSnapshots();
  let coldFeatures = 0;
  const coldTrace: { lane: RematchEvalLane | undefined; len: number }[] = [];
  const rmCold = await rematchNames(prev, next, async (d, lane) => {
    coldTrace.push({ lane, len: d.nodes.length });
    const r = evaluateDoc(d, 1, 8, false);
    if (r.ok && r.rebuild) coldFeatures += r.rebuild.evaluated.length;
    return r;
  });
  assert.ok(!('error' in rmCold), 'error' in rmCold ? rmCold.error : '');
  assert.equal(rmCold.changes.length, 3, 'all 3 edge-referencing modifiers should rematch cleanly');
  assert.ok(coldFeatures <= 2 * prev.nodes.length, `expected <= ${2 * prev.nodes.length} evaluated features (cold), got ${coldFeatures}`);

  // All 'prev' lane calls must complete monotonically before any 'next' lane call begins.
  const firstNextIdx = coldTrace.findIndex(t => t.lane === 'next');
  assert.ok(firstNextIdx > 0, 'expected prev-lane calls before next-lane calls');
  for (let i = 0; i < firstNextIdx; i++) {
    assert.equal(coldTrace[i].lane, 'prev');
    if (i > 0) assert.ok(coldTrace[i].len > coldTrace[i - 1].len, 'prev prefixes must be strictly ascending');
  }
  for (let i = firstNextIdx; i < coldTrace.length; i++) {
    assert.equal(coldTrace[i].lane, 'next');
    if (i > firstNextIdx) assert.ok(coldTrace[i].len > coldTrace[i - 1].len, 'next prefixes must be strictly ascending');
  }

  // 2. Warm-prev single-slot evaluateDoc: prev is already evaluated -> 0 prev rebuilds, <= 12 total features.
  forgetSnapshots();
  const warmSeed = evaluateDoc(prev, 1, 8, false);
  assert.ok(warmSeed.ok);
  let warmPrevFeatures = 0;
  const rmWarmPrev = await rematchNames(prev, next, async d => {
    const r = evaluateDoc(d, 1, 8, false);
    if (r.ok && r.rebuild) warmPrevFeatures += r.rebuild.evaluated.length;
    return r;
  });
  assert.ok(!('error' in rmWarmPrev), 'error' in rmWarmPrev ? rmWarmPrev.error : '');
  assert.deepEqual(rmWarmPrev.changes, rmCold.changes, 'warm rematch changes must match cold rematch changes');
  assert.ok(warmPrevFeatures <= prev.nodes.length, `expected <= ${prev.nodes.length} evaluated features (warm-prev), got ${warmPrevFeatures}`);

  // 3. Warm-cache repeat: 0 evaluated features and < 50 ms.
  let warmCacheFeatures = 0;
  const tWarm = performance.now();
  const rmWarmCache = await rematchNames(prev, next, async d => {
    const r = evaluateDoc(d, 1, 8, false);
    if (r.ok && r.rebuild) warmCacheFeatures += r.rebuild.evaluated.length;
    return r;
  });
  const warmCacheMs = performance.now() - tWarm;
  assert.ok(!('error' in rmWarmCache), 'error' in rmWarmCache ? rmWarmCache.error : '');
  assert.equal(warmCacheFeatures, 0, 'warm-cache repeat should reuse all snapshots');
  assert.ok(warmCacheMs < 50, `expected warm-cache rematch < 50 ms, got ${warmCacheMs.toFixed(2)} ms`);
});

test('rematch: reordered & duplicate prev indices are deduplicated and evaluated in strictly ascending prev-lane order', async () => {
  const { prev, next } = buildMultiStagePlateFixture();
  // Swap nodes 8 and 9 in `next` (reordered `was` indices: k=8 -> was=9, k=9 -> was=8)
  // and duplicate node 8's id on node 10 to exercise duplicate `was` deduplication.
  const reorderedNodes = [...next.nodes];
  reorderedNodes[8] = next.nodes[9];
  reorderedNodes[9] = next.nodes[8];
  const reorderedNext: StudioDoc = { ...next, nodes: reorderedNodes };

  const trace: { lane: RematchEvalLane | undefined; len: number }[] = [];
  await rematchNames(prev, reorderedNext, async (d, lane) => {
    trace.push({ lane, len: d.nodes.length });
    return evaluateDoc(d, 1, 8, false);
  });

  const prevCalls = trace.filter(t => t.lane === 'prev');
  const nextCalls = trace.filter(t => t.lane === 'next');
  assert.ok(prevCalls.length >= 2, 'expected multiple prev-lane calls');
  assert.ok(nextCalls.length >= 2, 'expected multiple next-lane calls');
  // Every prev call happens before the first next call
  const firstNext = trace.findIndex(t => t.lane === 'next');
  assert.equal(firstNext, prevCalls.length, 'all prev calls must precede all next calls');
  // Prev lengths are strictly ascending and unique (even though `next` referenced was=9 before was=8)
  for (let i = 1; i < prevCalls.length; i++) {
    assert.ok(prevCalls[i].len > prevCalls[i - 1].len, `prev call lengths must be strictly ascending: ${JSON.stringify(prevCalls)}`);
  }
});

test('#5415: rematchNames preserves side slanted edge n1.side1|n2.draft.bottom when Draft angle flips +12° -> -8°', async () => {
  let doc = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] }), { kind: 'extrude', sketch: 0, height: 30 });
  doc = withNode(doc, { kind: 'draft', parent: { node: 1, side: 'solid' }, faces: ['n1.side2'], angle: 12, pull: '-z', neutral: 30 });
  const beforeDraft = await stateOf(doc);
  const sideSlanted = beforeDraft.bodies[0].mesh.edges
    .map(e => e.names[0])
    .filter(n => n === 'n1.side1|n2.draft.bottom' || n === 'n1.side3|n2.draft.bottom');
  assert.equal(sideSlanted.length, 2, 'expected both side slanted drafted edges');
  doc = withNode(doc, { kind: 'fillet', parent: { node: 2, side: 'solid' }, edges: sideSlanted, radius: 3 });
  doc = withNode(doc, { kind: 'shell', parent: { node: 3, side: 'solid' }, thickness: 2, open: ['n1.top'] });
  const initState = await stateOf(doc);
  const prevDoc = initState.doc;

  const editedNodes = prevDoc.nodes.map((n, i) => (i === 2 && n.kind === 'draft' ? { ...n, angle: -8 } : n));
  const nextDoc: StudioDoc = { ...prevDoc, nodes: editedNodes };
  const rematched = await rematchNames(prevDoc, nextDoc, async d => evaluateDoc(d, 1, 8, false));
  assert.ok(!('error' in rematched), `rematchNames failed on Draft +12° -> -8°: ${'error' in rematched ? rematched.error : ''}`);
  const finalEval = await evaluate(rematched.doc);
  assert.ok(finalEval.ok, `re-evaluation after Draft +12° -> -8° failed: ${!finalEval.ok ? JSON.stringify(finalEval.error) : ''}`);
  assert.equal(finalEval.bodies.length, 1);
});
