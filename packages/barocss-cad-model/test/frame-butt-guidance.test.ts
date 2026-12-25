import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type ModelNode } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { friendly, friendlyCause } from '../src/engine/errors';
import { frameCommand } from '../src/app/frameCommands';
import { partCutList } from '../src/app/cutList';
const fixture: Extract<ModelNode, { kind: 'frame' }> = { kind: 'frame', points: [[0, 0, 0], [400, 0, 0], [200, 0, 0], [200, 300, 0]], segments: [[0, 1], [2, 3]], section: { kind: 'round-tube', diameter: 40, wall: 3 }, corners: { tee: 'butt' } };
test('round tube T refuses Butt precisely and the same frame supports Cope', () => {
  const doc = withNode(emptyDoc(), fixture), snapshot = JSON.stringify(doc), failed = evaluateDoc(doc, 1);
  assert.equal(failed.ok, false); if (failed.ok) return;
  assert.equal(failed.error.code, 'BUTT_ON_OPEN_SIDE');
  assert.match(failed.error.detail, /point 2: member 1 meets member 0: its end spans/);
  const repaired = evaluateDoc(withNode(emptyDoc(), { ...fixture, corners: { tee: 'cope' } }), 2);
  assert.ok(repaired.ok, JSON.stringify(repaired)); assert.equal(repaired.bodies.length, 2);
  assert.ok(repaired.bodies.every(body => body.volume! > 0)); assert.equal(JSON.stringify(doc), snapshot);
  assert.equal(failed.error.title, 'Butt joint would leave a gap');
  assert.match(failed.error.hint, /Point 3.*member 2.*member 1/);
  assert.match(failed.error.hint, /T-joints.*Cope/);
});
test('typed guidance preserves details and uses only strict, safe location indices', () => {
  const detail = '[BUTT_ON_OPEN_SIDE] point 2: member 1 meets member 0: its end spans -20 to 20 mm';
  const result = friendly(detail); assert.equal(result.detail, detail); assert.equal(result.code, 'BUTT_ON_OPEN_SIDE');
  assert.match(result.hint, /Point 3.*member 2.*member 1/);
  for (const where of ['point -1: member 1 meets member 0', 'point 2.5: member 1 meets member 0', 'point 9007199254740992: member 1 meets member 0', 'unknown location']) {
    const error = friendly(`[BUTT_ON_OPEN_SIDE] ${where}: its end spans -20 to 20 mm`);
    assert.equal(error.title, result.title); assert.doesNotMatch(error.hint, /Point \d/);
  }
  const typed = friendlyCause(Object.assign(new Error('unknown location'), { code: 'BUTT_ON_OPEN_SIDE' }));
  assert.equal(typed.title, result.title); assert.equal(typed.detail, 'unknown location');
  assert.notEqual(friendly('BUTT_ON_OPEN_SIDE without a typed code').title, result.title);
  assert.notEqual(friendly('[BUTT_NOT_ON_A_FACE] point 2').title, result.title);
});

test('#5422: RHS R6 butt rectangle produces 2 symmetric cut-list rows, I-beam mitre/cope stays native B-Rep with exact mass, and frameCommand exposes Cope', () => {
  // 1. Standard RHS 40×40×3 R6 400×300 rectangle with Butt + 1 mm weld gap
  const rhsRect: Extract<ModelNode, { kind: 'frame' }> = {
    kind: 'frame',
    points: [[0, 0, 0], [400, 0, 0], [400, 300, 0], [0, 300, 0]],
    segments: [[0, 1], [1, 2], [2, 3], [3, 0]],
    section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 6 },
    corners: { default: 'butt', gap: 1 },
  };
  const rhsDoc = withNode(emptyDoc(), rhsRect);
  const rhsRes = evaluateDoc(rhsDoc, 10);
  assert.ok(rhsRes.ok, JSON.stringify(rhsRes));
  assert.equal(rhsRes.bodies.length, 4);
  for (const b of rhsRes.bodies) {
    assert.equal(b.boundsBasis, 'native');
    assert.equal(b.areaBasis, 'exact');
    assert.ok(b.volume !== null && b.volume > 0);
    assert.ok(b.mass !== null && b.mass > 0);
  }
  const list = partCutList(rhsDoc, rhsRes.bodies);
  assert.ok(list, 'cut list must exist for RHS butt rectangle');
  assert.equal(list.rows.length, 2, '400×300 Butt rectangle must collapse to 2 symmetric rows');
  const pairs = list.rows.map(r => [r.quantity, Math.round(r.longPoint)]).sort((a, b) => b[1] - a[1]);
  assert.deepEqual(pairs, [[2, 440], [2, 258]]);

  // 2. I/H-beam 40×40×5×8 (rootRadius: 6) 500×500 L-corner with Mitre and Cope preserves native B-Rep & exact mass
  const ibeam = { kind: 'i-beam' as const, height: 40, width: 40, web: 5, flange: 8, rootRadius: 6, toeRadius: 0, flangeSlope: 0 };
  for (const mode of ['mitre', 'cope'] as const) {
    const ibDoc = withNode(emptyDoc(), {
      kind: 'frame',
      points: [[0, 0, 0], [500, 0, 0], [500, 500, 0]],
      segments: [[0, 1], [1, 2]],
      section: ibeam,
      corners: { default: mode },
    });
    const ibRes = evaluateDoc(ibDoc, 11);
    assert.ok(ibRes.ok, `I-beam ${mode}: ${JSON.stringify(ibRes)}`);
    assert.equal(ibRes.bodies.length, 2);
    for (const b of ibRes.bodies) {
      assert.equal(b.boundsBasis, 'native', `I-beam ${mode} must not downgrade to display mesh`);
      assert.equal(b.areaBasis, 'exact');
      assert.ok(b.volume !== null && b.volume > 300_000);
      assert.ok(b.mass !== null && b.mass > 800);
      assert.ok(Array.isArray(b.centroid) && b.centroid.every(Number.isFinite));
    }
  }

  // 3. frameCommand exposes Cope in corners choice and builds a valid corners.default === 'cope' frame
  const fakeCtx = { doc: emptyDoc(), bodies: [], selection: { bodies: [], faces: [], edges: [], vertices: [] } };
  const cornerField = frameCommand.fields(fakeCtx).find(f => f.key === 'corners');
  assert.ok(cornerField && cornerField.kind === 'choice');
  assert.ok(cornerField.options.some(o => o.value === 'cope'), 'frameCommand corners options must include cope');
  const defaults = frameCommand.defaults(fakeCtx);
  const built = frameCommand.build(fakeCtx, { ...defaults, skeleton: 'l', corners: 'cope', section: 'i-beam' });
  const builtNode = built.nodes[0];
  assert.equal(builtNode?.kind, 'frame');
  if (builtNode?.kind === 'frame') assert.equal(builtNode.corners?.default, 'cope');
});
