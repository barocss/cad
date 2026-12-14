import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROFILE_SIMILARITY_DESCRIPTOR_VERSION,
  PROFILE_SIMILARITY_MANUFACTURING_NOTICE,
  buildProfileSimilarityIndex,
  queryProfileSimilarity,
} from '../src/index.ts';

function transformPt([x, y], { dx = 0, dy = 0, deg = 0, scale = 1, mirrorX = false } = {}) {
  const rad = (deg * Math.PI) / 180;
  const sx = (mirrorX ? -x : x) * scale;
  const sy = y * scale;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [sx * c - sy * s + dx, sx * s + sy * c + dy];
}

function transformLoop(loop, opts = {}) {
  const { mirrorX = false } = opts;
  return loop.map(seg => {
    const start = transformPt(seg.start, opts);
    const end = seg.end ? transformPt(seg.end, opts) : undefined;
    if (seg.kind === 'line') {
      return end ? { kind: 'line', start, end } : { kind: 'line', start };
    }
    const center = transformPt(seg.center, opts);
    const direction = mirrorX ? (seg.direction === 'ccw' ? 'cw' : 'ccw') : seg.direction;
    return end
      ? { kind: 'arc', start, end, center, direction }
      : { kind: 'arc', start, center, direction };
  });
}

function shiftLoop(loop, shift) {
  const n = loop.length;
  const s = ((shift % n) + n) % n;
  return loop.map((_, i) => loop[(i + s) % n]);
}

function reverseLoop(loop) {
  const n = loop.length;
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const seg = loop[i];
    const nextStart = seg.end ?? loop[(i + 1) % n].start;
    if (seg.kind === 'line') {
      out.push({ kind: 'line', start: nextStart });
    } else {
      out.push({
        kind: 'arc',
        start: nextStart,
        center: seg.center,
        direction: seg.direction === 'ccw' ? 'cw' : 'ccw',
      });
    }
  }
  return out;
}

function circleHole(cx, cy, r) {
  return [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }];
}

/**
 * Asymmetric CNC L-bracket with a filleted corner arc (R = 8 mm at (52, 8)) and one off-center M8 hole.
 * Independent analytic oracle:
 *   Base L-shape: 60×40 minus upper-right 32×20 = 2400 - 640 = 1760 mm²
 *   Corner fillet R=8 at (60, 0): removes 8² - (pi/4)*8² = 64 - 16*pi ≈ 13.7345175 mm²
 *   Exact outer area = 1760 - (64 - 16*pi) = 1696 + 16*pi ≈ 1746.2654825 mm²
 *   Exact outer perimeter = 52 + (pi/2)*8 + 12 + 32 + 20 + 28 + 40 = 184 + 4*pi ≈ 196.5663706 mm
 */
function asymmetricFilletedBracketOuter() {
  return [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [52, 0] },
    { kind: 'arc', start: [52, 0], center: [52, 8], direction: 'ccw' },
    // Wait: arc starts at (52, 0), goes to (60, 8) -> next segment starts at (60, 8)
  ];
}

function makeAsymmetricFilletedBracketOuter() {
  return [
    { kind: 'line', start: [0, 0] },
    { kind: 'arc', start: [52, 0], center: [52, 8], direction: 'ccw' },
    { kind: 'line', start: [60, 8] },
    { kind: 'line', start: [60, 20] },
    { kind: 'line', start: [28, 20] },
    { kind: 'line', start: [28, 40] },
    { kind: 'line', start: [0, 40] },
  ];
}

// Equal-area (1800 mm²) & equal-perimeter (200 mm) pair:
// 1) L-bracket: 60x40 minus single corner 30x20 -> Area = 2400 - 600 = 1800, Perim = 200
function makeEqualAreaLOuter() {
  return [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [60, 0] },
    { kind: 'line', start: [60, 20] },
    { kind: 'line', start: [30, 20] },
    { kind: 'line', start: [30, 40] },
    { kind: 'line', start: [0, 40] },
  ];
}

// 2) Z-stepped bracket: 60x40 minus bottom-left 15x20 and top-right 15x20 -> Area = 2400 - 300 - 300 = 1800, Perim = 200
function makeEqualAreaZOuter() {
  return [
    { kind: 'line', start: [15, 0] },
    { kind: 'line', start: [60, 0] },
    { kind: 'line', start: [60, 20] },
    { kind: 'line', start: [45, 20] },
    { kind: 'line', start: [45, 40] },
    { kind: 'line', start: [0, 40] },
    { kind: 'line', start: [0, 20] },
    { kind: 'line', start: [15, 20] },
  ];
}

test('exact analytic metrics, SO(2) + start-index + reversal + inch invariance, and strict separation of scale/mirror/holes', () => {
  const baseOuter = makeAsymmetricFilletedBracketOuter();
  const baseHole = circleHole(16, 12, 4);

  const exactAreaOracle = 1696 + 16 * Math.PI;
  const exactPerimOracle = 184 + 4 * Math.PI;

  const corpus = [
    {
      docId: 'doc-rigid-match',
      profileId: 'p-rigid',
      name: 'Bracket Rigid (Translated + Rotated + Shifted + Reversed)',
      sourceRevision: 'rev-101',
      units: 'mm',
      license: 'Apache-2.0',
      origin: 'local-library',
      confirmed: true,
      recipe: 'bracket-l-fillet-v1',
      outer: reverseLoop(shiftLoop(transformLoop(baseOuter, { dx: 137.5, dy: -82.25, deg: 63.7 }), 3)),
      holes: [reverseLoop(transformLoop(baseHole, { dx: 137.5, dy: -82.25, deg: 63.7 }))],
    },
    {
      docId: 'doc-inch-match',
      profileId: 'p-inch',
      name: 'Bracket Exact Inch Equivalent',
      sourceRevision: 'rev-102',
      units: 'in',
      license: 'MIT',
      origin: 'local-doc',
      confirmed: true,
      outer: transformLoop(baseOuter, { dx: 10, dy: 5, deg: -35, scale: 1 / 25.4 }),
      holes: [transformLoop(baseHole, { dx: 10, dy: 5, deg: -35, scale: 1 / 25.4 })],
    },
    {
      docId: 'doc-scaled-150',
      profileId: 'p-scaled',
      name: 'Bracket Scaled 1.5x (Shape-Only Match)',
      sourceRevision: 'rev-103',
      units: 'mm',
      license: 'Apache-2.0',
      origin: 'local-library',
      confirmed: true,
      outer: transformLoop(baseOuter, { dx: -40, dy: 25, deg: 112, scale: 1.5 }),
      holes: [transformLoop(baseHole, { dx: -40, dy: 25, deg: 112, scale: 1.5 })],
    },
    {
      docId: 'doc-mirrored',
      profileId: 'p-mirror',
      name: 'Bracket Mirrored Left-Hand (MUST NOT MATCH)',
      sourceRevision: 'rev-104',
      units: 'mm',
      license: 'Apache-2.0',
      origin: 'local-doc',
      confirmed: true,
      outer: transformLoop(baseOuter, { dx: 20, dy: 10, deg: 18, mirrorX: true }),
      holes: [transformLoop(baseHole, { dx: 20, dy: 10, deg: 18, mirrorX: true })],
    },
    {
      docId: 'doc-hole-shifted',
      profileId: 'p-hole-shift',
      name: 'Bracket Same Outer, Hole Shifted +10mm X',
      sourceRevision: 'rev-105',
      units: 'mm',
      license: 'Apache-2.0',
      origin: 'local-doc',
      confirmed: true,
      outer: baseOuter,
      holes: [circleHole(26, 12, 4)],
    },
    {
      docId: 'doc-hole-count',
      profileId: 'p-hole-2',
      name: 'Bracket Same Outer, Two Holes',
      sourceRevision: 'rev-106',
      units: 'mm',
      license: 'Apache-2.0',
      origin: 'local-doc',
      confirmed: true,
      outer: baseOuter,
      holes: [circleHole(16, 12, 4), circleHole(42, 10, 3)],
    },
  ];

  const index = buildProfileSimilarityIndex(corpus);
  assert.equal(index.descriptorVersion, PROFILE_SIMILARITY_DESCRIPTOR_VERSION);
  assert.equal(index.entries.length, 6);
  assert.equal(index.excluded.length, 0);

  const query = {
    docId: 'active-doc',
    profileId: 'sk-main',
    name: 'Active L-Bracket Query',
    sourceRevision: 'active-rev-1',
    units: 'mm',
    outer: baseOuter,
    holes: [baseHole],
  };

  // Mode 1: original-size
  const origRes = queryProfileSimilarity(index, query, { mode: 'original-size', threshold: 0.85 });
  assert.equal(origRes.status, 'ok');
  assert.equal(origRes.manufacturingNotice, PROFILE_SIMILARITY_MANUFACTURING_NOTICE);
  assert.ok(Math.abs(origRes.queryProvenance.areaMM2 - exactAreaOracle) < 1e-6, 'independent exact outer area oracle');
  assert.ok(Math.abs(origRes.queryProvenance.perimeterMM - exactPerimOracle) < 1e-6, 'independent exact perimeter oracle');
  assert.equal(origRes.queryProvenance.holeCount, 1);

  const origMatchIds = origRes.matches.map(m => m.docId).sort();
  assert.deepEqual(origMatchIds, ['doc-inch-match', 'doc-rigid-match']);
  for (const m of origRes.matches) {
    assert.equal(m.verificationStatus, 'verified-match');
    assert.ok(m.score > 0.99, `expected near-1.0 match score for ${m.docId}, got ${m.score}`);
    assert.ok(m.diff.outerHausdorffMM < 0.05, `expected tight native Hausdorff for ${m.docId}, got ${m.diff.outerHausdorffMM}`);
    assert.ok(m.diff.holeHausdorffMM < 0.05, `expected tight hole Hausdorff for ${m.docId}, got ${m.diff.holeHausdorffMM}`);
  }

  // Verify every rejected item has the exact expected geometric separation reason
  const rejById = new Map(origRes.rejectedCandidates.map(c => [c.docId, c]));
  assert.ok(rejById.get('doc-scaled-150').rejectionReasons.includes('SIZE_MISMATCH'));
  assert.ok(rejById.get('doc-mirrored').rejectionReasons.includes('MIRROR_ASYMMETRIC'));
  assert.equal(rejById.get('doc-mirrored').mirrorDetected, true);
  assert.ok(rejById.get('doc-hole-shifted').rejectionReasons.includes('HOLE_POSITION_MISMATCH'));
  assert.ok(Math.abs(rejById.get('doc-hole-shifted').diff.maxHoleCentroidDeltaMM - 10) < 0.15);
  assert.ok(rejById.get('doc-hole-count').rejectionReasons.includes('HOLE_COUNT_MISMATCH'));

  // Mode 2: shape-only (scaled 1.5x now matches, mirror & hole diffs STAY separated!)
  const shapeRes = queryProfileSimilarity(index, query, { mode: 'shape-only', threshold: 0.85 });
  assert.equal(shapeRes.status, 'ok');
  const shapeMatchIds = shapeRes.matches.map(m => m.docId).sort();
  assert.deepEqual(shapeMatchIds, ['doc-inch-match', 'doc-rigid-match', 'doc-scaled-150']);
  const scaledMatch = shapeRes.matches.find(m => m.docId === 'doc-scaled-150');
  assert.ok(Math.abs(scaledMatch.diff.scaleFactor - 1.5) < 1e-6);
  assert.ok(scaledMatch.score > 0.98);
  assert.ok(!shapeMatchIds.includes('doc-mirrored'), 'mirrored asymmetric shape MUST stay rejected in shape-only mode');
  assert.ok(!shapeMatchIds.includes('doc-hole-shifted'), 'shifted hole MUST stay rejected in shape-only mode');
  assert.ok(!shapeMatchIds.includes('doc-hole-count'), 'different hole count MUST stay rejected in shape-only mode');
});

test('separates equal-area and equal-perimeter distinct outlines (1800 mm², 200 mm)', () => {
  const lOuter = makeEqualAreaLOuter();
  const zOuter = makeEqualAreaZOuter();

  const index = buildProfileSimilarityIndex([
    {
      docId: 'doc-l-exact',
      profileId: 'p-l',
      name: 'L-Bracket 1800mm2/200mm',
      sourceRevision: 'r1',
      units: 'mm',
      outer: transformLoop(lOuter, { dx: 12, dy: -30, deg: 42 }),
    },
    {
      docId: 'doc-z-decoy',
      profileId: 'p-z',
      name: 'Z-Bracket Equal Area & Equal Perimeter Decoy',
      sourceRevision: 'r2',
      units: 'mm',
      outer: zOuter,
    },
  ]);

  const query = {
    docId: 'q-l',
    profileId: 'p-q',
    name: 'Query L-Bracket',
    sourceRevision: 'rq',
    units: 'mm',
    outer: lOuter,
  };

  for (const mode of ['original-size', 'shape-only']) {
    const res = queryProfileSimilarity(index, query, { mode, threshold: 0.85 });
    assert.equal(res.status, 'ok');
    assert.equal(res.matches.length, 1);
    assert.equal(res.matches[0].docId, 'doc-l-exact');
    const decoy = res.rejectedCandidates.find(c => c.docId === 'doc-z-decoy');
    assert.ok(decoy, 'Z decoy must be rejected');
    assert.ok(Math.abs(decoy.diff.areaDeltaMM2) < 1e-6, 'decoy has identical area 1800 mm²');
    assert.ok(Math.abs(decoy.diff.perimeterDeltaMM) < 1e-6, 'decoy has identical perimeter 200 mm');
    assert.ok(decoy.rejectionReasons.includes('OUTLINE_SHAPE_MISMATCH'));
  }
});

test('explicitly excludes open, self-intersecting, unsupported, unknown-unit, and invalid-hole profiles (never confused with 0 matches)', () => {
  const validRect = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [40, 0] },
    { kind: 'line', start: [40, 20] },
    { kind: 'line', start: [0, 20] },
  ];
  const openLoop = [
    { kind: 'line', start: [0, 0], end: [40, 0] },
    { kind: 'line', start: [40, 0], end: [40, 20] },
    { kind: 'line', start: [40, 20], end: [2, 20] },
  ];
  const bowtieLoop = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [30, 30] },
    { kind: 'line', start: [30, 0] },
    { kind: 'line', start: [0, 30] },
  ];
  const splineLoop = [
    { kind: 'spline', start: [0, 0] },
    { kind: 'line', start: [30, 0] },
    { kind: 'line', start: [30, 20] },
  ];

  const index = buildProfileSimilarityIndex([
    { docId: 'bad-units', profileId: 'p1', name: 'Unknown Units cm', sourceRevision: 'r1', units: 'cm', outer: validRect },
    { docId: 'bad-open', profileId: 'p2', name: 'Open Contour', sourceRevision: 'r2', units: 'mm', outer: openLoop },
    { docId: 'bad-self', profileId: 'p3', name: 'Self-Intersecting Bowtie', sourceRevision: 'r3', units: 'mm', outer: bowtieLoop },
    { docId: 'bad-spline', profileId: 'p4', name: 'Unsupported Spline', sourceRevision: 'r4', units: 'mm', outer: splineLoop },
    {
      docId: 'bad-hole',
      profileId: 'p5',
      name: 'Hole Crossing Outer Wall',
      sourceRevision: 'r5',
      units: 'mm',
      outer: validRect,
      holes: [circleHole(40, 10, 5)],
    },
  ]);

  assert.equal(index.entries.length, 0);
  assert.equal(index.excluded.length, 5);
  const byDoc = new Map(index.excluded.map(e => [e.docId, e.code]));
  assert.equal(byDoc.get('bad-units'), 'UNKNOWN_UNITS');
  assert.equal(byDoc.get('bad-open'), 'OPEN_PROFILE');
  assert.equal(byDoc.get('bad-self'), 'SELF_INTERSECTING');
  assert.equal(byDoc.get('bad-spline'), 'UNSUPPORTED_GEOMETRY');
  assert.equal(byDoc.get('bad-hole'), 'INVALID_HOLE');

  // Querying with a valid profile surfaces excludedEntries cleanly so caller knows corpus items were excluded
  const res = queryProfileSimilarity(index, {
    docId: 'q',
    profileId: 'q1',
    name: 'Valid Query',
    sourceRevision: 'rq',
    units: 'mm',
    outer: validRect,
  });
  assert.equal(res.status, 'ok');
  assert.equal(res.matches.length, 0);
  assert.equal(res.excludedEntries.length, 5);

  // Invalid query itself returns status = 'invalid-query'
  const invalidQueryRes = queryProfileSimilarity(index, {
    docId: 'q-bad',
    profileId: 'q2',
    name: 'Open Query',
    sourceRevision: 'rq',
    units: 'mm',
    outer: openLoop,
  });
  assert.equal(invalidQueryRes.status, 'invalid-query');
  assert.equal(invalidQueryRes.statusCode, 'OPEN_PROFILE');
});

test('marks coarse candidate as unverified when native verification fails or approximation error exceeds bound', () => {
  const outer = makeAsymmetricFilletedBracketOuter();
  const index = buildProfileSimilarityIndex([
    {
      docId: 'doc-arc-bracket',
      profileId: 'p1',
      name: 'Arc Bracket',
      sourceRevision: 'r1',
      units: 'mm',
      outer,
    },
  ]);
  const query = {
    docId: 'q',
    profileId: 'p0',
    name: 'Query',
    sourceRevision: 'rq',
    units: 'mm',
    outer,
  };

  // Case A: sampling approximation bound tighter than arc sagitta -> unverified
  const boundRes = queryProfileSimilarity(index, query, {
    mode: 'original-size',
    maxAllowedSamplingErrorMM: 1e-6,
  });
  assert.equal(boundRes.status, 'ok');
  assert.equal(boundRes.matches.length, 0);
  assert.equal(boundRes.rejectedCandidates.length, 1);
  assert.equal(boundRes.rejectedCandidates[0].verificationStatus, 'unverified');
  assert.ok(boundRes.rejectedCandidates[0].coarseScore > 0.99);
  assert.ok(boundRes.rejectedCandidates[0].rejectionReasons.includes('NATIVE_UNVERIFIED'));

  // Case B: explicit native verification failure -> unverified
  const failRes = queryProfileSimilarity(index, query, {
    mode: 'original-size',
    forceNativeVerificationError: 'Native 2D curve evaluator unavailable',
  });
  assert.equal(failRes.matches.length, 0);
  assert.equal(failRes.rejectedCandidates[0].verificationStatus, 'unverified');
  assert.match(failRes.rejectedCandidates[0].unverifiedReason, /unavailable/);
});

test('staleness, deletion, descriptor mismatch, query revision drift, out-of-order, and cancellation guards', () => {
  const outer = makeAsymmetricFilletedBracketOuter();
  const index = buildProfileSimilarityIndex([
    { docId: 'doc-a', profileId: 'p1', name: 'Part A', sourceRevision: 'rev-1', units: 'mm', outer },
    { docId: 'doc-b', profileId: 'p1', name: 'Part B', sourceRevision: 'rev-2', units: 'mm', outer },
  ]);
  const query = { docId: 'q', profileId: 'p0', name: 'Query', sourceRevision: 'q-rev-1', units: 'mm', outer };

  // 1) Corpus modification + deletion
  const staleRes = queryProfileSimilarity(index, query, {
    currentCorpusRevisions: { 'doc-a': 'rev-1-modified', 'doc-b': null },
  });
  assert.equal(staleRes.status, 'stale-index');
  assert.equal(staleRes.matches.length, 0);
  assert.equal(staleRes.staleEntries.length, 2);
  assert.equal(staleRes.staleEntries.find(s => s.docId === 'doc-a').reason, 'REVISION_CHANGED');
  assert.equal(staleRes.staleEntries.find(s => s.docId === 'doc-b').reason, 'DELETED');

  // 2) Descriptor version mismatch
  const verRes = queryProfileSimilarity(index, query, { expectedDescriptorVersion: 'profile-sim-v99' });
  assert.equal(verRes.status, 'descriptor-mismatch');
  assert.equal(verRes.statusCode, 'SIMILARITY_DESCRIPTOR_VERSION_MISMATCH');

  // 3) Query source revision changed
  const qRevRes = queryProfileSimilarity(index, query, { currentQueryRevision: 'q-rev-2' });
  assert.equal(qRevRes.status, 'stale-query');
  assert.equal(qRevRes.statusCode, 'SIMILARITY_QUERY_REVISION_CHANGED');

  // 4) Out-of-order completion guard
  const oooRes = queryProfileSimilarity(index, query, { querySequence: 3, latestQuerySequence: 4 });
  assert.equal(oooRes.status, 'stale-query');
  assert.equal(oooRes.statusCode, 'SIMILARITY_OUT_OF_ORDER');

  // 5) Cancelled query
  const cancelRes = queryProfileSimilarity(index, query, { signal: { aborted: true } });
  assert.equal(cancelRes.status, 'cancelled');
  assert.equal(cancelRes.statusCode, 'SIMILARITY_CANCELLED');
});

test('small-arc / close-line precision & bounded 40-profile corpus timing + repeated cancellation stability', () => {
  // Small fillet arc (r = 0.75 mm) and narrow slot feature
  const smallArcOuter = [
    { kind: 'line', start: [0, 0] },
    { kind: 'arc', start: [19.25, 0], center: [19.25, 0.75], direction: 'ccw' },
    { kind: 'line', start: [20, 0.75] },
    { kind: 'line', start: [20, 10] },
    { kind: 'line', start: [11, 10] },
    { kind: 'line', start: [11, 5] },
    { kind: 'line', start: [10.2, 5] },
    { kind: 'line', start: [10.2, 10] },
    { kind: 'line', start: [0, 10] },
  ];

  const corpus = [];
  for (let i = 0; i < 40; i++) {
    const scale = i === 0 ? 1 : 0.7 + (i % 10) * 0.12;
    corpus.push({
      docId: `corpus-${i}`,
      profileId: 'p',
      name: `Fixture ${i}`,
      sourceRevision: `rev-${i}`,
      units: 'mm',
      outer: transformLoop(smallArcOuter, { dx: i * 5, dy: -i * 3, deg: i * 17, scale }),
    });
  }

  const index = buildProfileSimilarityIndex(corpus);
  assert.equal(index.entries.length, 40);
  assert.ok(index.metrics.buildMs >= 0);

  const query = {
    docId: 'q-small',
    profileId: 'p0',
    name: 'Small Arc Query',
    sourceRevision: 'rq',
    units: 'mm',
    outer: smallArcOuter,
  };

  // Repeated cancellations leave no broken state
  for (let k = 0; k < 20; k++) {
    const c = queryProfileSimilarity(index, query, { signal: { aborted: true }, querySequence: k + 1 });
    assert.equal(c.status, 'cancelled');
  }

  // Cold and warm queries succeed and find exact original-size match `corpus-0`
  const cold = queryProfileSimilarity(index, query, { mode: 'original-size', threshold: 0.9 });
  const warm = queryProfileSimilarity(index, query, { mode: 'original-size', threshold: 0.9 });
  assert.equal(cold.status, 'ok');
  assert.equal(warm.status, 'ok');
  assert.ok(cold.matches.some(m => m.docId === 'corpus-0'));
  assert.ok(warm.matches.some(m => m.docId === 'corpus-0'));
  assert.ok(warm.metrics.totalMs < 2000, `expected fast bounded query, got ${warm.metrics.totalMs} ms`);
});

test('#29898: p0-anchored 2D area & centroid retain full precision at 1e6–1e7 mm off-origin', () => {
  const ox = 1e6;
  const oy = 1e6;
  const sx = 1e7;
  const sy = -1e7;
  const index = buildProfileSimilarityIndex([
    {
      docId: 'd1',
      profileId: 'rect_far',
      name: 'Far Rect',
      sourceRevision: 'r1',
      units: 'mm',
      outer: [
        { kind: 'line', start: [ox, oy], end: [ox + 10, oy] },
        { kind: 'line', start: [ox + 10, oy], end: [ox + 10, oy + 6] },
        { kind: 'line', start: [ox + 10, oy + 6], end: [ox, oy + 6] },
        { kind: 'line', start: [ox, oy + 6], end: [ox, oy] },
      ],
    },
    {
      docId: 'd2',
      profileId: 'slot_far',
      name: 'Far Slot',
      sourceRevision: 'r1',
      units: 'mm',
      outer: [
        { kind: 'line', start: [sx, sy], end: [sx + 10, sy] },
        { kind: 'arc', start: [sx + 10, sy], end: [sx + 10, sy + 6], center: [sx + 10, sy + 3], direction: 'ccw' },
        { kind: 'line', start: [sx + 10, sy + 6], end: [sx, sy + 6] },
        { kind: 'arc', start: [sx, sy + 6], end: [sx, sy], center: [sx, sy + 3], direction: 'ccw' },
      ],
    },
  ]);
  assert.equal(index.entries.length, 2, `excluded: ${JSON.stringify(index.excluded)}`);
  const rectEntry = index.entries.find((e) => e.profileId === 'rect_far');
  const slotEntry = index.entries.find((e) => e.profileId === 'slot_far');
  assert.ok(rectEntry && slotEntry);
  assert.ok(Math.abs(rectEntry.areaMM2 - 60.0) <= 1e-9);
  assert.ok(Math.abs(rectEntry._outer.centroid[0] - (ox + 5.0)) <= 1e-8);
  assert.ok(Math.abs(rectEntry._outer.centroid[1] - (oy + 3.0)) <= 1e-8);

  const expectedSlotArea = 60 + Math.PI * 9;
  assert.ok(Math.abs(slotEntry.areaMM2 - expectedSlotArea) <= 1e-7);
  assert.ok(Math.abs(slotEntry._outer.centroid[0] - (sx + 5.0)) <= 1e-7);
  assert.ok(Math.abs(slotEntry._outer.centroid[1] - (sy + 3.0)) <= 1e-7);
});
