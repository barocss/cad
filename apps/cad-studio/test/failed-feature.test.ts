import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelNode } from '@barocss/cad-model/engine/doc';
import { edgeFinishFailure, failedFeatureText, linkedInsetHistoryFailure } from '../src/app/failedFeature';
import { friendly } from '@barocss/cad-model/engine/errors';

const sketch: ModelNode = { kind: 'sketch', id: 'n11', profile: 'rectangle', min: [0, 0], max: [40, 30] };
const extrude: ModelNode = { kind: 'extrude', id: 'n23', sketch: 0, height: 20 };
const fillet: ModelNode = { kind: 'fillet', id: 'n41', parent: { node: 1, side: 'solid' }, edges: ['n23.side1|n23.top'], radius: 8 };
const accepted = [sketch, extrude, fillet];

test('D749: failure attribution follows a stable feature across different history positions', () => {
  const unrelated: ModelNode = { ...sketch, id: 'n2' };
  const candidate: ModelNode[] = [unrelated, sketch, { ...extrude, sketch: 1, height: 4 }, { ...fillet, parent: { node: 2, side: 'solid' } }];
  assert.equal(failedFeatureText('n41', candidate, accepted), 'Fillet R8 (n41)');
  assert.equal(failedFeatureText('n2', candidate, accepted), 'n2 · no matching history step');
  assert.equal(failedFeatureText('n0', candidate, accepted), 'n0 · no matching history step');
  assert.equal(failedFeatureText('n41', accepted.slice(0, 2), accepted), 'n41 · no matching history step');
  assert.equal(failedFeatureText('n41', accepted, [sketch, extrude]), 'n41 · no matching history step');
});

test('D749: supported internal IDs retain the full native ID beside the authored label', () => {
  const hole: ModelNode = {
    kind: 'hole', id: 'n45', parent: { node: 1, side: 'solid' }, center: [15, 10], radius: 2,
    pattern: { count: 3, step: [4, 0] },
  };
  const text: ModelNode = {
    kind: 'text', id: 'n49', text: 'AX', font: { blob: 'test', filename: 'test.ttf' }, size: 10, height: 2, tolerance: 0.01,
  };
  const history = [...accepted, hole, text];
  assert.match(failedFeatureText('n45_p1', history, history) ?? '', /^Hole Ø4 × 3 \(n45_p1\)$/);
  assert.equal(failedFeatureText('n49_g0_c1_extrude', history, history), 'Text · AX (n49_g0_c1_extrude)');
  assert.equal(failedFeatureText('n49_g00_c1_extrude', history, history), 'n49_g00_c1_extrude · no matching history step');
});

test('D749: missing, unrelated and ambiguous feature locations cannot name an authored step', () => {
  assert.equal(failedFeatureText(undefined, accepted, accepted), undefined);
  assert.equal(failedFeatureText('n41_turn0', accepted, accepted), 'n41_turn0 · no matching history step');
  assert.equal(failedFeatureText('lib0_turn0', accepted, accepted), 'lib0_turn0 · no matching history step');
  const different = [...accepted.slice(0, 2), { ...sketch, id: 'n41' }];
  assert.equal(failedFeatureText('n41', different, accepted), 'n41 · no matching history step');
});

test('edge finish failures retain kernel diagnostics and address the owned operation only', () => {
  const raw = 'B-rep: analytic Boolean: the result is not a manifold solid (edge 0 has 1 uses; the inputs touch along an edge or at a vertex)';
  const failure = { ...friendly(raw, 'GEOMETRY'), feature: 'n41' };
  assert.equal(failure.title, 'These bodies could not be joined into one solid');
  const corrected = edgeFinishFailure(failure, fillet);
  assert.deepEqual(corrected, { ...failure, title: 'The fillet could not make a solid', hint: 'Pick another edge for this fillet.' });
  assert.strictEqual(edgeFinishFailure(failure, { ...fillet, id: 'n42' }), failure);
  assert.strictEqual(edgeFinishFailure(failure, { ...extrude, id: 'n41' }), failure);
  const radius = { ...friendly('[RADIUS_EXCEEDS_FACE] edge n23.side1|n23.top: fillet 10 mm is too large', 'PARAMETER'), feature: 'n41' };
  assert.strictEqual(edgeFinishFailure(radius, fillet), radius);

  const chamfer: ModelNode = { kind: 'chamfer', id: 'n42', parent: fillet.parent, edges: fillet.edges, distance: 1 };
  const unsupported = { ...friendly('edge n23.side1|n23.top: chamfers between general faces are not supported yet', 'CAPABILITY'), feature: 'n42' };
  assert.equal(edgeFinishFailure(unsupported, chamfer).title, 'The chamfer does not support these faces');
  assert.equal(edgeFinishFailure(unsupported, chamfer).detail, unsupported.detail);
  assert.strictEqual(edgeFinishFailure({ ...unsupported, feature: undefined }, chamfer).title, unsupported.title);
});

test('History names an indirect linked inset only for edits on the source dependency path', () => {
  const hole: ModelNode = { kind: 'hole', id: 'n45', parent: { node: 1, side: 'solid' }, center: [15, 10], radius: 2 };
  const move: ModelNode = { kind: 'translate', id: 'n46', parent: { node: 3, side: 'solid' }, offset: [0, 30, 0] };
  const inset: ModelNode = {
    kind: 'sketch', id: 'n47', profile: 'polygon', points: [[0, 0], [40, 0], [40, 20], [0, 20]],
    association: { kind: 'planar-face-outline-inset', version: 1,
      source: { node: 4, side: 'solid' }, sourceFeature: 'n46', face: 'n23.side0', insetMM: 4.5 },
  };
  const unrelated: ModelNode = { ...extrude, id: 'n44' };
  const history = [sketch, extrude, unrelated, hole, move, inset];
  const candidate = [sketch, { ...extrude, height: 9 }, unrelated, hole, move, inset];
  const error = { ...friendly('inset failed', 'BAD_REFERENCE'), linkedInsetFeature: 'n47' };
  assert.deepEqual(linkedInsetHistoryFailure(error, history, candidate, 1), {
    ...error, title: 'The linked inset opening closes',
    hint: 'The 4.5 mm inset on n23.side0 fails with the new source size. Increase the source dimension or reset this edit.',
    failedFeature: 'Sketch · polygon (n47)',
  });
  assert.equal(linkedInsetHistoryFailure(error, history, candidate, 2), undefined);
});


test('new Hole preview omits missing-history attribution only for its exact native ID', () => {
  const hole: ModelNode = { kind: 'hole', id: 'n45', parent: { node: 1, side: 'solid' }, center: [30, 10], radius: 4 };
  const candidate = [...accepted, hole];
  assert.equal(failedFeatureText('n45', candidate, accepted), undefined);
  assert.equal(failedFeatureText('n45_p1', candidate, accepted), 'n45_p1 · no matching history step');
  assert.equal(failedFeatureText('n99', candidate, accepted), 'n99 · no matching history step');
  assert.equal(failedFeatureText('n45', candidate, candidate), 'Hole Ø8 (n45)');
  assert.equal(failedFeatureText('n41', candidate, accepted), 'Fillet R8 (n41)');
  assert.equal(failedFeatureText('n41', accepted, accepted.slice(0, 2)), 'n41 · no matching history step');
});

test('a new exact Shell has no missing History step, while accepted and unknown failures retain attribution',()=>{
  const shell:ModelNode={kind:'shell',id:'n50',parent:{node:1,side:'solid'},open:['n23.side0'],thickness:2.499};
  const next=[...accepted,shell];
  assert.equal(failedFeatureText('n50',next,accepted),undefined);
  assert.equal(failedFeatureText('n50',next,next),'Shell 2.499 mm (n50)');
  assert.equal(failedFeatureText('n50_unknown',next,accepted),'n50_unknown · no matching history step');
  assert.equal(failedFeatureText('n50_p0',next,accepted),'n50_p0 · no matching history step');
  assert.equal(failedFeatureText('n50',[...accepted,shell,{...shell}],accepted),'n50 · no matching history step');
  assert.equal(failedFeatureText('n50',[{...sketch},...accepted.slice(1),shell],accepted),'n50 · no matching history step');
  assert.equal(failedFeatureText('n41',next,accepted),'Fillet R8 (n41)');
});

test('#1959 new Thread preview omits missing-history attribution and FACE_THREAD_NOT_CLEAR yields clear titles', () => {
  const thread: ModelNode = {
    kind: 'face-thread', id: 'n51', parent: { node: 1, side: 'solid' }, face: 'n23.side0', pitch: 1, diameter: 10,
  };
  const next = [...accepted, thread];
  assert.equal(failedFeatureText('n51', next, accepted), undefined);
  assert.equal(failedFeatureText('n51', next, next), 'Thread M10×1 (n51)');
  assert.equal(failedFeatureText('n51_unknown', next, accepted), 'n51_unknown · no matching history step');
  assert.equal(failedFeatureText('n41', next, accepted), 'Fillet R8 (n41)');

  const thinHoleWall = friendly('[FACE_THREAD_NOT_CLEAR] the wall round n8.side0 is thinner than the thread needs (1.5 mm past the hole)', 'GEOMETRY');
  assert.equal(thinHoleWall.title, 'Wall around hole is too thin for this thread');
  const blockedEnds = friendly('[FACE_THREAD_NOT_CLEAR] the thread in n8.side0 would take 10 mm³, not the 12 its length holds: something stands past the hole\'s ends', 'GEOMETRY');
  assert.equal(blockedEnds.title, 'Geometry blocks the thread past the hole ends');
  const noRoom = friendly('[FACE_THREAD_NOT_CLEAR] material stands round n4.side0 within 1 mm of it: the thread has no room', 'GEOMETRY');
  assert.equal(noRoom.title, 'Not enough clearance around this shaft');
  const thinShaft = friendly('[FACE_THREAD_NOT_CLEAR] the thread on n4.side0 did not join the shaft\'s core as one body', 'GEOMETRY');
  assert.equal(thinShaft.title, 'Shaft wall is too thin for this thread');
});

test('#2120 uncommitted preview features omit missing-history attribution while committed and unknown IDs retain it', () => {
  const vent: ModelNode = {
    kind: 'vent', id: 'n52', parent: { node: 1, side: 'solid' }, face: 'n23.top',
    boundary: 'rectangle', center: [14, 16], width: 16, height: 12, pattern: 'linear', sparWidth: 2, slotWidth: 3,
  };
  const nextVent = [...accepted, vent];
  assert.equal(failedFeatureText('n52', nextVent, accepted), undefined);
  assert.equal(failedFeatureText('n52_unknown', nextVent, accepted), 'n52_unknown · no matching history step');
  assert.equal(failedFeatureText('n41', nextVent, accepted), 'Fillet R8 (n41)');
  assert.match(failedFeatureText('n52', nextVent, nextVent) ?? '', /\(n52\)$/);

  const weld: ModelNode = {
    kind: 'weld-bead', id: 'n53', frame: 0, on: { member: 0, end: 'start' }, leg: 4,
  };
  const nextWeld = [...accepted, weld];
  assert.equal(failedFeatureText('n53', nextWeld, accepted), undefined);
  assert.equal(failedFeatureText('n53_extra', nextWeld, accepted), 'n53_extra · no matching history step');
  assert.match(failedFeatureText('n53', nextWeld, nextWeld) ?? '', /\(n53\)$/);

  // #2124 blind-drill-hole and draft preview nodes also omit missing-history attribution
  const blindDrill: ModelNode = {
    kind: 'blind-drill-hole', id: 'n54', parent: { node: 1, side: 'solid' },
    face: 'n23.top', center: [15, 10], radius: 4, depth: 6,
  };
  const nextBlindDrill = [...accepted, blindDrill];
  assert.equal(failedFeatureText('n54', nextBlindDrill, accepted), undefined);
  assert.match(failedFeatureText('n54', nextBlindDrill, nextBlindDrill) ?? '', /\(n54\)$/);

  const draft: ModelNode = {
    kind: 'draft', id: 'n55', parent: { node: 1, side: 'solid' },
    faces: ['n23.top'], pull: 'x', angle: 5, neutral: 0,
  };
  const nextDraft = [...accepted, draft];
  assert.equal(failedFeatureText('n55', nextDraft, accepted), undefined);
  assert.match(failedFeatureText('n55', nextDraft, nextDraft) ?? '', /\(n55\)$/);
});
