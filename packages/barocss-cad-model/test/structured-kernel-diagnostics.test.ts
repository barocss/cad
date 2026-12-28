import test from 'node:test';
import assert from 'node:assert/strict';
import { CadPartError, type KernelDiagnostic } from '@barocss/cad';
import { emptyDoc, rectanglePart, withNode, type ModelNode } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { friendly, friendlyCause } from '../src/engine/errors';
import { accept, fail, type ChatState } from '../src/chat/toolKit';

test('friendly() dispatches on structured KernelDiagnostic first even when English prose changes', () => {
  const prose = 'completely reworded kernel message that matches no legacy regex';
  const cases: readonly { diagnostic: KernelDiagnostic; title: string; hintMatch: RegExp }[] = [
    {
      diagnostic: {
        diagnosticCode: 'BUTT_ON_OPEN_SIDE',
        entityIds: ['point:2', 'member:1', 'member:0'],
        location: [200, 0, 0],
        context: { pointIndex: 2, memberIndex: 1, throughMemberIndex: 0 },
      },
      title: 'Butt joint would leave a gap',
      hintMatch: /At Point 3, member 2 meets member 1\./,
    },
    {
      diagnostic: { diagnosticCode: 'SHELL_OPENING_WALL_LIMIT', entityIds: ['n1.top'], measured: 6, limit: 5, unit: 'mm' },
      title: 'The wall is too thick',
      hintMatch: /Enter Wall less than 5 mm to keep the selected face open\./,
    },
    {
      diagnostic: { diagnosticCode: 'SHELL_JOIN_WALL_LIMIT', measured: 4, limit: 3.5, unit: 'mm' },
      title: 'The wall is too thick',
      hintMatch: /Enter Wall less than 3\.5 mm to keep the cavity open inside the L shape\./,
    },
    {
      diagnostic: { diagnosticCode: 'SHELL_FACE_KIND', entityIds: ['n2.face#1'] },
      title: 'Shell does not support this face',
      hintMatch: /Shell cannot offset face n2\.face#1/,
    },
    {
      diagnostic: { diagnosticCode: 'SHELL_REGIONS_SHARP', entityIds: ['a', 'b'], location: [45, 0, 11.5] },
      title: 'Shell cannot cross this sharp edge',
      hintMatch: /near 45, 0, 11\.5 mm/,
    },
    {
      diagnostic: { diagnosticCode: 'SHELL_BOX_NO_CAVITY', measured: -2, limit: 0.01, unit: 'mm' },
      title: 'Wall thicknesses leave no cavity',
      hintMatch: /Reduce the thickness of one or more walls\./,
    },
    {
      diagnostic: { diagnosticCode: 'SHELL_FLOOR_NO_CAVITY', measured: 12, limit: 9.99, unit: 'mm' },
      title: 'The Shell floor is too thick',
      hintMatch: /Reduce Floor thickness/,
    },
    {
      diagnostic: { diagnosticCode: 'SHELL_CEILING_NO_CAVITY', measured: 12, limit: 9.99, unit: 'mm' },
      title: 'The Shell ceiling is too thick',
      hintMatch: /Reduce Ceiling thickness/,
    },
    {
      diagnostic: { diagnosticCode: 'SHELL_CAPS_NO_CAVITY', measured: 12, limit: 9.99, unit: 'mm' },
      title: 'The Shell floor and ceiling leave no cavity',
      hintMatch: /Reduce Floor thickness or Ceiling thickness\./,
    },
    {
      diagnostic: { diagnosticCode: 'SHELL_CYLINDER_NO_CAVITY', measured: 8, limit: 5, unit: 'mm' },
      title: 'The Shell wall leaves no cylindrical cavity',
      hintMatch: /Reduce Wall to leave a supported cavity radius\./,
    },
    {
      diagnostic: { diagnosticCode: 'SHELL_L_NO_CAVITY', measured: 8, limit: 5, unit: 'mm' },
      title: 'The Shell walls leave no supported L cavity',
      hintMatch: /leaves both arms open/,
    },
    {
      diagnostic: { diagnosticCode: 'SHELL_NO_HOLLOW', measured: 6, limit: 5, unit: 'mm' },
      title: 'The wall is too thick',
      hintMatch: /Use a thinner wall/,
    },
    {
      diagnostic: { diagnosticCode: 'DRAFT_ANGLE_RANGE', measured: 0, limit: 45, unit: 'deg' },
      title: 'Draft needs a nonzero angle below 45°',
      hintMatch: /nonzero.*−45°.*45°/,
    },
    {
      diagnostic: { diagnosticCode: 'DRAFT_ANNULAR_ANGLE_RANGE', measured: 50, limit: 45, unit: 'deg' },
      title: 'Tube Draft angle is out of range',
      hintMatch: /less than 45°/,
    },
    {
      diagnostic: { diagnosticCode: 'DRAFT_CYLINDER_AXIS_CROSSING', measured: 30, limit: 14.0362, unit: 'deg' },
      title: 'Draft reaches the cylinder axis',
      hintMatch: /keep a positive radius/,
    },
    {
      diagnostic: { diagnosticCode: 'DRAFT_BORE_AXIS_CROSSING', measured: 30, limit: 10, unit: 'deg' },
      title: 'Draft reaches the bore axis',
      hintMatch: /keep the bore open/,
    },
    {
      diagnostic: { diagnosticCode: 'DRAFT_BORE_OUTER_CROSSING', measured: 30, limit: 10, unit: 'deg' },
      title: 'Draft reaches the outer tube wall',
      hintMatch: /keep material around the bore/,
    },
    {
      diagnostic: { diagnosticCode: 'DRAFT_OUTER_BORE_CROSSING', measured: 30, limit: 10, unit: 'deg' },
      title: 'Draft reaches the retained bore',
      hintMatch: /keep material around the bore/,
    },
    {
      diagnostic: { diagnosticCode: 'DRAFT_ANNULAR_WALLS_CROSSING', measured: 30, limit: 8, unit: 'deg' },
      title: 'Drafted tube walls meet',
      hintMatch: /keep material between the walls/,
    },
    {
      diagnostic: { diagnosticCode: 'SEW_INDETERMINATE_CORNER', measured: 0.0048828125, limit: 0.0048828125, unit: 'mm' },
      title: 'Sew cannot resolve a corner at this tolerance',
      hintMatch: /too close to the weld limit/,
    },
    {
      diagnostic: {
        diagnosticCode: 'SEW_UNMATCHED_EDGES',
        entityIds: ['surface:1', 'surface:3'],
        measured: 4,
        limit: 0,
        unit: 'count',
        context: { unmatchedEdgeCount: 4, surfaceIndices: [1, 3] },
      },
      title: 'Sew leaves unmatched edges',
      hintMatch: /4 edges unmatched on surfaces 1, 3/,
    },
    {
      diagnostic: { diagnosticCode: 'PROFILE_RELIEF_OUTSIDE_CAP', entityIds: ['n1.top'] },
      title: 'Text relief extends outside the selected face',
      hintMatch: /Adjust Baseline X\/Y or Em size/,
    },
    {
      diagnostic: { diagnosticCode: 'FINISH_EDGES_LIMIT', measured: 513, limit: 512, unit: 'count' },
      title: 'Too many edges in one finish',
      hintMatch: /up to 512 edges/,
    },
    {
      diagnostic: { diagnosticCode: 'RADIUS_EXCEEDS_FACE', entityIds: ['n1.side0|n1.top'], measured: 12, limit: 10, unit: 'mm' },
      title: 'The chamfer or fillet is too large',
      hintMatch: /Use a smaller size/,
    },
    {
      diagnostic: { diagnosticCode: 'RADIUS_EXCEEDS_CURVATURE', entityIds: ['e1'], measured: 12, limit: 5, unit: 'mm' },
      title: 'The fillet is larger than the curve it sits in',
      hintMatch: /Use a smaller radius/,
    },
    {
      diagnostic: { diagnosticCode: 'CONTACT_LEAVES_FACE', entityIds: ['e1'], measured: 8, unit: 'mm', location: [1, 2, 3] },
      title: 'The fillet runs off its faces',
      hintMatch: /roll onto the next face/,
    },
    {
      diagnostic: { diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED', entityIds: ['e1', 'e2', 'e3', 'e4'], measured: 4, limit: 3, unit: 'count' },
      title: 'These fillets meet at a corner',
      hintMatch: /At most 3 filleted edges/,
    },
  ];

  for (const { diagnostic, title, hintMatch } of cases) {
    const result = friendly(prose, 'GEOMETRY', { diagnostic });
    assert.equal(result.title, title, diagnostic.diagnosticCode);
    assert.match(result.hint, hintMatch, diagnostic.diagnosticCode);
    assert.equal(result.detail, prose);
    assert.deepEqual(result.diagnostic, diagnostic);

    const cause = new CadPartError('GEOMETRY', 'n9', prose, undefined, diagnostic);
    const fromCause = friendlyCause(cause);
    assert.equal(fromCause.title, title, diagnostic.diagnosticCode);
    assert.equal(fromCause.feature, 'n9');
    assert.deepEqual(fromCause.diagnostic, diagnostic);
  }
});

test('evaluateDoc() surfaces structured KernelDiagnostic on FriendlyError across kernel refusal families', () => {
  // Shell refusal
  const box = rectanglePart(20, 20, 10);
  const badShell = withNode(box, { kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: 6, open: [] });
  const shellRes = evaluateDoc(badShell, 1);
  assert.equal(shellRes.ok, false);
  if (shellRes.ok) throw new Error('expected shell refusal');
  assert.equal(shellRes.error.diagnostic?.diagnosticCode, 'SHELL_NO_HOLLOW');
  assert.equal(shellRes.error.diagnostic?.measured, 6);
  assert.equal(shellRes.error.diagnostic?.limit, 5);
  assert.equal(shellRes.error.diagnostic?.unit, 'mm');

  // Frame BUTT_ON_OPEN_SIDE refusal
  const frameNode: Extract<ModelNode, { kind: 'frame' }> = {
    kind: 'frame',
    points: [[0, 0, 0], [400, 0, 0], [200, 0, 0], [200, 300, 0]],
    segments: [[0, 1], [2, 3]],
    section: { kind: 'round-tube', diameter: 40, wall: 3 },
    corners: { tee: 'butt' },
  };
  const frameRes = evaluateDoc(withNode(emptyDoc(), frameNode), 2);
  assert.equal(frameRes.ok, false);
  if (frameRes.ok) throw new Error('expected butt refusal');
  assert.equal(frameRes.error.diagnostic?.diagnosticCode, 'BUTT_ON_OPEN_SIDE');
  assert.deepEqual(frameRes.error.diagnostic?.entityIds, ['point:2', 'member:1', 'member:0']);
  assert.deepEqual(frameRes.error.diagnostic?.location, [200, 0, 0]);
});

test('chat toolKit fail() and accept() propagate structured diagnostic for 1-turn numeric self-repair', async () => {
  const baseDoc = rectanglePart(20, 20, 10);
  const baseEval = evaluateDoc(baseDoc, 1);
  assert.equal(baseEval.ok, true);
  if (!baseEval.ok) throw new Error('expected base box');

  const state: ChatState = { doc: baseDoc, bodies: baseEval.bodies };
  const evaluate = async (candidate: typeof baseDoc) => evaluateDoc(candidate, 2);
  const opts = { responseFormat: 'concise' as const, because: '' };

  // Direct fail() propagates diagnostic in both outcome and JSON payload, and omits it when absent
  const plainFail = fail(state, 'plain failure');
  assert.equal(plainFail.isError, true);
  assert.equal(plainFail.diagnostic, undefined);
  assert.equal('diagnostic' in JSON.parse(plainFail.content), false);

  const customDiag: KernelDiagnostic = { diagnosticCode: 'RADIUS_EXCEEDS_FACE', entityIds: ['n1.side0|n1.top'], measured: 15, limit: 10, unit: 'mm' };
  const diagFail = fail(state, 'fillet too large', { diagnostic: customDiag });
  assert.deepEqual(diagFail.diagnostic, customDiag);
  assert.deepEqual(JSON.parse(diagFail.content).diagnostic, customDiag);

  // accept() propagates KernelDiagnostic from engine refusal -> agent reads diagnostic.limit and repairs in 1 turn
  const edge = baseEval.bodies[0].mesh.edges[0].names[0];
  const tooLargeFillet = withNode(baseDoc, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [edge], radius: 15 });
  const refused = await accept(state, tooLargeFillet, evaluate, opts, 'fillet');
  assert.equal(refused.isError, true);
  const payload = JSON.parse(refused.content) as { ok: boolean; diagnostic?: KernelDiagnostic };
  assert.equal(payload.ok, false);
  assert.equal(payload.diagnostic?.diagnosticCode, 'RADIUS_EXCEEDS_FACE');
  assert.equal(payload.diagnostic?.measured, 15);
  assert.equal(payload.diagnostic?.limit, 10);
  assert.equal(payload.diagnostic?.unit, 'mm');
  assert.deepEqual(refused.diagnostic, payload.diagnostic);

  // 1-turn numeric repair using structured limit without guessing
  const repairedRadius = payload.diagnostic!.limit! * 0.4;
  const repairedFillet = withNode(baseDoc, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [edge], radius: repairedRadius });
  const repaired = await accept(state, repairedFillet, evaluate, opts, 'fillet');
  assert.equal(repaired.isError, false);
  assert.equal(repaired.changed, true);
});
