import test from 'node:test';
import assert from 'node:assert/strict';
import {
  healSemanticSignatureAgainstCandidates,
  TOPOKEY_V2_HEAL_DEFAULTS,
} from '../dist/index.js';

const BOX = [100, 60, 10];
const rel = p => [p[0] / BOX[0], p[1] / BOX[1], p[2] / BOX[2]];

function makeHoleWall(id, x) {
  return {
    kind: 'face',
    entityId: id,
    entityName: id,
    centroid: [x, 30, 5],
    relativeCentroid: rel([x, 30, 5]),
    normalOrAxis: [0, 0, 1],
    axisOrigin: [x, 30, 5],
    relativeAxisOrigin: rel([x, 30, 5]),
    surfaceKind: 'cylinder',
    areaOrLengthMM: 2 * Math.PI * 5 * 10,
    radiusMM: 5,
    outward: -1,
    neighborKinds: ['plane', 'plane'],
    neighborNormals: [[0, 0, 1], [0, 0, -1]],
    adjacentEntityIds: [],
  };
}

function makePlateTopFace(id = 'plate.top') {
  return {
    kind: 'face',
    entityId: id,
    entityName: id,
    centroid: [50, 30, 10],
    relativeCentroid: rel([50, 30, 10]),
    normalOrAxis: [0, 0, 1],
    surfaceKind: 'plane',
    areaOrLengthMM: 100 * 60 - 2 * Math.PI * 25,
    neighborKinds: ['cylinder', 'plane', 'plane', 'plane', 'plane'],
    neighborNormals: [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]],
    adjacentEntityIds: [],
  };
}

test('#3600 (1): deleted hole A (x=25) NEVER silently auto-heals onto distant sibling hole B (x=75)', () => {
  const A = makeHoleWall('n3.hole.wall', 25);
  const B = makeHoleWall('n4.hole.wall', 75);

  // 1a. Single-candidate direct call (repro from #3600): margin must be 0, status must be needs-review.
  const singleRes = healSemanticSignatureAgainstCandidates(A, [B]);
  assert.notEqual(singleRes.status, 'auto-healed', `deleted hole A must NOT auto-heal onto B: ${JSON.stringify(singleRes)}`);
  assert.equal(singleRes.status, 'needs-review');
  assert.equal(singleRes.margin, 0, 'single non-coaxial candidate must not fabricate margin = best.score');
  assert.ok(
    (singleRes.topCandidates[0]?.breakdown.centroidProximity ?? 1) < TOPOKEY_V2_HEAL_DEFAULTS.minAutoAcceptProximity,
    'distant sibling hole proximity must lie below minAutoAcceptProximity',
  );

  // 1b. Full-body candidate list (with competing planar plate faces present so competitor !== null):
  // positional proximity floor MUST still block silent auto-heal onto B!
  const fullBodyRes = healSemanticSignatureAgainstCandidates(A, [B, makePlateTopFace()], { scaleMM: 29.26 });
  assert.notEqual(fullBodyRes.status, 'auto-healed', `deleted hole A must NOT auto-heal onto B even with planar competitors: ${JSON.stringify(fullBodyRes)}`);
  assert.equal(fullBodyRes.status, 'needs-review');
  assert.ok(
    (fullBodyRes.topCandidates[0]?.breakdown.centroidProximity ?? 1) < TOPOKEY_V2_HEAL_DEFAULTS.minAutoAcceptProximity,
  );
});

test('#3600 (2): moved hole A (+15 mm to x=40) auto-heals to A′, while boundary shift (+30 mm to x=55, margin ~0.044) deterministically requests needs-review', () => {
  const A = makeHoleWall('n3.hole.wall', 25);
  const B = makeHoleWall('n4.hole.wall', 75);

  // 2a. Moderate move (+15 mm): clearly closer and above minAutoAcceptProximity -> auto-healed to A'.
  const A15 = makeHoleWall('n3.hole.wall#2', 40);
  const res15 = healSemanticSignatureAgainstCandidates(A, [A15, B]);
  assert.equal(res15.status, 'auto-healed', `expected auto-healed for +15 mm shift: ${JSON.stringify(res15)}`);
  assert.equal(res15.reboundEntityId, 'n3.hole.wall#2');
  assert.ok(res15.margin >= TOPOKEY_V2_HEAL_DEFAULTS.minMargin, `margin=${res15.margin}`);
  assert.ok(
    (res15.topCandidates[0]?.breakdown.centroidProximity ?? 0) >= TOPOKEY_V2_HEAL_DEFAULTS.minAutoAcceptProximity,
  );

  // 2b. Boundary move (+30 mm to x=55, near margin 0.044, low proximity 0.335 < 0.40):
  // deterministic needs-review (never silently binds across 30% of the plate toward B).
  const A30 = makeHoleWall('n3.hole.wall#2', 55);
  const res30 = healSemanticSignatureAgainstCandidates(A, [A30, B]);
  assert.equal(res30.status, 'needs-review', `expected deterministic needs-review for +30 mm boundary shift: ${JSON.stringify(res30)}`);
  assert.equal(res30.reboundEntityId, 'n3.hole.wall#2');
  assert.ok(res30.margin > 0.04 && res30.margin < 0.06, `expected boundary margin in (0.04, 0.06), got ${res30.margin}`);
});

test('#3600 (3): reused exact ID/name on a distant sibling face does NOT bypass positional guard as exact-match', () => {
  const A = makeHoleWall('n3.hole.wall', 25);
  // Hole A was deleted and hole B at x=75 inherited the exact same name 'n3.hole.wall'.
  const BReusedName = makeHoleWall('n3.hole.wall', 75);
  const res = healSemanticSignatureAgainstCandidates(A, [BReusedName, makePlateTopFace()], { scaleMM: 29.26 });
  assert.notEqual(res.status, 'exact-match', 'reused name on distant sibling hole must NOT pass as exact-match');
  assert.notEqual(res.status, 'auto-healed', 'reused name on distant sibling hole must NOT silently auto-heal');
  assert.equal(res.status, 'needs-review');
});

test('#3621 (4): single-face sphere (competitor === null) at exact 0.0 mm / >= 0.99 auto-heals while shifted lone sphere stays needs-review', () => {
  const sphereSig = {
    kind: 'face',
    entityId: 'sph_old',
    entityName: 'n1.sphere',
    centroid: [0, 0, 0],
    relativeCentroid: [0.5, 0.5, 0.5],
    normalOrAxis: [0, 0, 1],
    surfaceKind: 'sphere',
    areaOrLengthMM: 4 * Math.PI * 100,
    radiusMM: 10,
    neighborKinds: [],
    neighborNormals: [],
    adjacentEntityIds: [],
  };
  const renamedExact = { ...sphereSig, entityId: 'sph_new', entityName: 'n2.sphere' };
  const exactReceipt = healSemanticSignatureAgainstCandidates(sphereSig, [renamedExact], { scaleMM: 10 });
  assert.equal(exactReceipt.status, 'auto-healed', `exact 0.0 mm lone sphere rename should auto-heal: ${JSON.stringify(exactReceipt)}`);
  assert.equal(exactReceipt.reboundEntityName, 'n2.sphere');

  const shiftedLone = { ...renamedExact, centroid: [30, 0, 0], relativeCentroid: [0.9, 0.5, 0.5] };
  const shiftedReceipt = healSemanticSignatureAgainstCandidates(sphereSig, [shiftedLone], { scaleMM: 10 });
  assert.notEqual(shiftedReceipt.status, 'auto-healed', `shifted lone sphere must NOT auto-heal: ${JSON.stringify(shiftedReceipt)}`);
  assert.equal(shiftedReceipt.status, 'needs-review');
});
