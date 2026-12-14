import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildProfileSimilarityIndex,
  evaluateWithGradients,
  queryProfileSimilarity,
} from '../src/index.ts';

function rotatePt(x, y, deg) {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [x * c - y * s, x * s + y * c];
}

function makeRectLoop(w, h, deg = 0, tx = 0, ty = 0) {
  const pts = [
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2],
  ].map(([x, y]) => {
    const [rx, ry] = rotatePt(x, y, deg);
    return [rx + tx, ry + ty];
  });
  return pts.map(([x, y]) => ({ kind: 'line', start: [x, y] }));
}

function makeCircleLoop(cx, cy, r) {
  return [
    { kind: 'arc', start: [cx + r, cy], end: [cx - r, cy], center: [cx, cy], direction: 'ccw' },
    { kind: 'arc', start: [cx - r, cy], end: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
  ];
}

// ============================================================================
// #3811: SO(2) Rotation Invariance on Symmetric Outers with Eccentric Holes & Nested Hole Rejection
// ============================================================================

test('#3811 [1]: SO(2) rotation invariance holds for square, rectangle, and circle outer contours with eccentric holes', () => {
  const sqBase = {
    docId: 'd1',
    profileId: 'sq_ecc',
    name: 'Square with eccentric hole',
    sourceRevision: 'r1',
    units: 'mm',
    outer: makeRectLoop(40, 40, 0),
    holes: [makeCircleLoop(10, 5, 3)],
  };
  const rectBase = {
    docId: 'd2',
    profileId: 'rect_ecc',
    name: 'Rect with eccentric hole',
    sourceRevision: 'r1',
    units: 'mm',
    outer: makeRectLoop(60, 30, 0),
    holes: [makeCircleLoop(15, 5, 3)],
  };
  const circBase = {
    docId: 'd3',
    profileId: 'circ_ecc',
    name: 'Circle with eccentric hole',
    sourceRevision: 'r1',
    units: 'mm',
    outer: makeCircleLoop(0, 0, 30),
    holes: [makeCircleLoop(14, 0, 4)],
  };
  const circConcentricSq = {
    docId: 'd4',
    profileId: 'circ_sq_key',
    name: 'Circle with concentric square hole',
    sourceRevision: 'r1',
    units: 'mm',
    outer: makeCircleLoop(0, 0, 30),
    holes: [makeRectLoop(16, 10, 0)],
  };

  const index = buildProfileSimilarityIndex([sqBase, rectBase, circBase, circConcentricSq]);
  assert.equal(index.entries.length, 4);

  // 1a. Square + eccentric hole rotated by 90°, 180°, 270° (translated too) MUST match with score > 0.99!
  for (const deg of [90, 180, 270]) {
    const [hx, hy] = rotatePt(10, 5, deg);
    const query = {
      docId: 'q',
      profileId: `sq_${deg}`,
      name: `Square rotated ${deg}`,
      sourceRevision: 'r1',
      units: 'mm',
      outer: makeRectLoop(40, 40, deg, 50, -30),
      holes: [makeCircleLoop(hx + 50, hy - 30, 3)],
    };
    const res = queryProfileSimilarity(index, query, { mode: 'original-size', threshold: 0.9 });
    assert.equal(res.status, 'ok');
    assert.ok(res.matches.length >= 1, `expected match for square rotated ${deg}°`);
    assert.equal(res.matches[0].profileId, 'sq_ecc');
    assert.ok(res.matches[0].score > 0.99, `deg=${deg}: score=${res.matches[0].score}`);
  }

  // 1b. Rectangle + eccentric hole rotated by 180° MUST match with score > 0.99!
  const [rhx, rhy] = rotatePt(15, 5, 180);
  const rectRes = queryProfileSimilarity(index, {
    docId: 'q',
    profileId: 'rect_180',
    name: 'Rect 180',
    sourceRevision: 'r1',
    units: 'mm',
    outer: makeRectLoop(60, 30, 180),
    holes: [makeCircleLoop(rhx, rhy, 3)],
  });
  assert.equal(rectRes.matches[0]?.profileId, 'rect_ecc');
  assert.ok(rectRes.matches[0].score > 0.99);

  // 1c. Circle + eccentric hole rotated by arbitrary 37.5° MUST match with score > 0.99!
  const [chx, chy] = rotatePt(14, 0, 37.5);
  const circRes = queryProfileSimilarity(index, {
    docId: 'q',
    profileId: 'circ_37_5',
    name: 'Circle 37.5',
    sourceRevision: 'r1',
    units: 'mm',
    outer: makeCircleLoop(0, 0, 30),
    holes: [makeCircleLoop(chx, chy, 4)],
  });
  assert.equal(circRes.matches[0]?.profileId, 'circ_ecc');
  assert.ok(circRes.matches[0].score > 0.99);

  // 1d. Circle + concentric rectangular keyway hole rotated by 37° MUST match with score > 0.99!
  const keyRes = queryProfileSimilarity(index, {
    docId: 'q',
    profileId: 'circ_key_37',
    name: 'Circle key 37',
    sourceRevision: 'r1',
    units: 'mm',
    outer: makeCircleLoop(0, 0, 30),
    holes: [makeRectLoop(16, 10, 37)],
  });
  assert.equal(keyRes.matches[0]?.profileId, 'circ_sq_key');
  assert.ok(keyRes.matches[0].score > 0.99);

  // 1e. Genuine hole-position mismatch on square (hole moved to different radius) MUST STILL be rejected!
  const badHoleRes = queryProfileSimilarity(index, {
    docId: 'q',
    profileId: 'sq_bad_hole',
    name: 'Square wrong hole',
    sourceRevision: 'r1',
    units: 'mm',
    outer: makeRectLoop(40, 40, 0),
    holes: [makeCircleLoop(0, 0, 3)],
  });
  assert.equal(badHoleRes.matches.length, 0);
  const sqCand = badHoleRes.rejectedCandidates.find(c => c.profileId === 'sq_ecc');
  assert.ok(sqCand?.rejectionReasons.includes('HOLE_POSITION_MISMATCH'));
});

test('#3811 [2]: buildProfileSimilarityIndex rejects mutually nested and duplicate holes (no double area subtraction)', () => {
  const outer = makeRectLoop(100, 100);
  const bigHole = makeCircleLoop(0, 0, 20);
  const smallInsideBig = makeCircleLoop(2, 2, 5);

  const idx1 = buildProfileSimilarityIndex([
    {
      docId: 'd',
      profileId: 'nested_big_first',
      name: 'Nested big first',
      sourceRevision: 'r1',
      units: 'mm',
      outer,
      holes: [bigHole, smallInsideBig],
    },
    {
      docId: 'd',
      profileId: 'nested_small_first',
      name: 'Nested small first',
      sourceRevision: 'r1',
      units: 'mm',
      outer,
      holes: [smallInsideBig, bigHole],
    },
    {
      docId: 'd',
      profileId: 'dup_hole',
      name: 'Duplicate hole',
      sourceRevision: 'r1',
      units: 'mm',
      outer,
      holes: [bigHole, bigHole],
    },
  ]);

  assert.equal(idx1.entries.length, 0);
  assert.equal(idx1.excluded.length, 3);
  for (const ex of idx1.excluded) {
    assert.equal(ex.code, 'INVALID_HOLE');
  }
});

// ============================================================================
// #3812: Differentiable B-Rep Frustum Centroid, Polygon Draft, and pow(0, 0)
// ============================================================================

test('#3812 [1]: diffBrepEvalRevolve trapezoid uses exact frustum sector centroid & matches central FD gradients', () => {
  // 1a. Cylindrical special case r0 = r1 = 10, angleDeg = 180 MUST match rectangle (innerRadius=0, outerRadius=10)
  const trapCyl = evaluateWithGradients({
    parameters: [
      { name: 'r', value: 10, min: 1, max: 50 },
      { name: 'h', value: 20, min: 1, max: 100 },
      { name: 'ang', value: 180, min: 10, max: 360 },
    ],
    features: [
      { kind: 'revolve', id: 'rev_trap', profile: { kind: 'trapezoid', bottomRadius: 'r', topRadius: 'r', height: 'h' }, angleDeg: 'ang' },
    ],
  });
  const rectCyl = evaluateWithGradients({
    parameters: [
      { name: 'r', value: 10, min: 1, max: 50 },
      { name: 'h', value: 20, min: 1, max: 100 },
      { name: 'ang', value: 180, min: 10, max: 360 },
    ],
    features: [
      { kind: 'revolve', id: 'rev_rect', profile: { kind: 'rectangle', innerRadius: 0, outerRadius: 'r', height: 'h' }, angleDeg: 'ang' },
    ],
  });
  assert.ok(Math.abs(trapCyl.volumeMM3 - rectCyl.volumeMM3) < 1e-10);
  for (let k = 0; k < 3; k++) {
    assert.ok(
      Math.abs(trapCyl.centerOfMassMM[k] - rectCyl.centerOfMassMM[k]) < 1e-10,
      `axis ${k}: trap=${trapCyl.centerOfMassMM[k]} vs rect=${rectCyl.centerOfMassMM[k]}`,
    );
  }
  // Exact 180-deg half-cylinder centroid: (0, (4*R)/(3*pi), h/2) -> radial = (2/3)*10*(2/pi) = 40/(3*pi)
  const expectedRadial = (40) / (3 * Math.PI);
  assert.ok(Math.abs(trapCyl.centerOfMassMM[1] - expectedRadial) < 1e-10);

  // 1b. General conical frustum sector r0=12, r1=6, h=15, angleDeg=120 -> verify exact value & central FD gradients!
  const makeFrustum = (r0, r1, h, ang) => evaluateWithGradients({
    parameters: [
      { name: 'r0', value: r0, min: 1, max: 50 },
      { name: 'r1', value: r1, min: 1, max: 50 },
      { name: 'h', value: h, min: 1, max: 100 },
      { name: 'ang', value: ang, min: 10, max: 360 },
    ],
    features: [
      { kind: 'revolve', id: 'frust', profile: { kind: 'trapezoid', bottomRadius: 'r0', topRadius: 'r1', height: 'h' }, angleDeg: 'ang' },
    ],
  });
  const base = makeFrustum(12, 6, 15, 120);
  const th = (120 * Math.PI) / 180;
  const radialFac = Math.sin(th / 2) / (th / 2);
  const expectedRc = 0.5 * (12 ** 3 + 12 ** 2 * 6 + 12 * 6 ** 2 + 6 ** 3) / (12 ** 2 + 12 * 6 + 6 ** 2) * radialFac;
  assert.ok(Math.abs(Math.hypot(base.centerOfMassMM[0], base.centerOfMassMM[1]) - expectedRc) < 1e-10);

  const eps = 1e-5;
  const pVals = [12, 6, 15, 120];
  const pNames = ['r0', 'r1', 'h', 'ang'];
  for (let pi = 0; pi < pNames.length; pi++) {
    const plus = [...pVals]; plus[pi] += eps;
    const minus = [...pVals]; minus[pi] -= eps;
    const ePlus = makeFrustum(plus[0], plus[1], plus[2], plus[3]);
    const eMinus = makeFrustum(minus[0], minus[1], minus[2], minus[3]);
    for (let axis = 0; axis < 3; axis++) {
      const fd = (ePlus.centerOfMassMM[axis] - eMinus.centerOfMassMM[axis]) / (2 * eps);
      const ad = base.dCenterOfMassDp[pNames[pi]][axis];
      assert.ok(Math.abs(ad - fd) < 1e-6, `dCom[${axis}]/d${pNames[pi]}: AD=${ad} vs FD=${fd}`);
    }
  }
});

test('#3812 [2]: diffBrepEvalExtrude polygon applies draftAngleDeg with exact volume, surface area, centroid, and AD===FD gradients', () => {
  // 2a. 4-vertex polygon rectangle with draft MUST match rectangle frustum to machine precision!
  const polyRect = evaluateWithGradients({
    parameters: [
      { name: 'w', value: 40, min: 10, max: 100 },
      { name: 'd', value: 30, min: 10, max: 100 },
      { name: 'h', value: 20, min: 5, max: 100 },
      { name: 'draft', value: 6, min: 0, max: 20 },
    ],
    features: [
      {
        kind: 'extrude',
        id: 'poly_box',
        profile: {
          kind: 'polygon',
          vertices: [[0, 0], ['w', 0], ['w', 'd'], [0, 'd']],
        },
        height: 'h',
        draftAngleDeg: 'draft',
      },
    ],
  });
  const rectRef = evaluateWithGradients({
    parameters: [
      { name: 'w', value: 40, min: 10, max: 100 },
      { name: 'd', value: 30, min: 10, max: 100 },
      { name: 'h', value: 20, min: 5, max: 100 },
      { name: 'draft', value: 6, min: 0, max: 20 },
    ],
    features: [
      {
        kind: 'extrude',
        id: 'rect_box',
        profile: { kind: 'rectangle', width: 'w', depth: 'd' },
        height: 'h',
        draftAngleDeg: 'draft',
      },
    ],
  });
  assert.ok(Math.abs(polyRect.volumeMM3 - rectRef.volumeMM3) < 1e-9);
  assert.ok(Math.abs(polyRect.surfaceAreaMM2 - rectRef.surfaceAreaMM2) < 1e-9);
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs(polyRect.centerOfMassMM[k] - rectRef.centerOfMassMM[k]) < 1e-9);
  }
  for (const p of ['w', 'd', 'h', 'draft']) {
    assert.ok(Math.abs(polyRect.dVolumeDp[p] - rectRef.dVolumeDp[p]) < 1e-9, `dV/d${p}`);
    assert.ok(Math.abs(polyRect.dSurfaceAreaDp[p] - rectRef.dSurfaceAreaDp[p]) < 1e-9, `dA/d${p}`);
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(polyRect.dCenterOfMassDp[p][k] - rectRef.dCenterOfMassDp[p][k]) < 1e-9, `dCom[${k}]/d${p}`);
    }
  }
  assert.ok(polyRect.dVolumeDp.draft < -100, 'inward draft must have strong negative dVolume/dDraft');

  // 2b. Asymmetric concave L-polygon with draft: verify ALL dual-number gradients against central finite differences!
  const evalLPoly = (s, h, draft) => evaluateWithGradients({
    parameters: [
      { name: 's', value: s, min: 10, max: 100 },
      { name: 'h', value: h, min: 2, max: 50 },
      { name: 'draft', value: draft, min: -10, max: 15 },
    ],
    features: [
      {
        kind: 'extrude',
        id: 'l_poly',
        profile: {
          kind: 'polygon',
          vertices: [
            [0, 0],
            ['s', 0],
            ['s', 12],
            [14, 12],
            [14, 30],
            [0, 30],
          ],
        },
        height: 'h',
        draftAngleDeg: 'draft',
      },
    ],
  });
  const baseL = evalLPoly(40, 10, 5);
  const eps = 1e-5;
  const vals = [40, 10, 5];
  const names = ['s', 'h', 'draft'];
  for (let i = 0; i < names.length; i++) {
    const plus = [...vals]; plus[i] += eps;
    const minus = [...vals]; minus[i] -= eps;
    const ep = evalLPoly(plus[0], plus[1], plus[2]);
    const em = evalLPoly(minus[0], minus[1], minus[2]);
    const fdV = (ep.volumeMM3 - em.volumeMM3) / (2 * eps);
    const fdA = (ep.surfaceAreaMM2 - em.surfaceAreaMM2) / (2 * eps);
    assert.ok(Math.abs(baseL.dVolumeDp[names[i]] - fdV) / Math.max(1, Math.abs(fdV)) < 1e-6, `L-poly dV/d${names[i]}`);
    assert.ok(Math.abs(baseL.dSurfaceAreaDp[names[i]] - fdA) / Math.max(1, Math.abs(fdA)) < 1e-6, `L-poly dA/d${names[i]}`);
    for (let axis = 0; axis < 3; axis++) {
      const fdC = (ep.centerOfMassMM[axis] - em.centerOfMassMM[axis]) / (2 * eps);
      assert.ok(Math.abs(baseL.dCenterOfMassDp[names[i]][axis] - fdC) < 1e-6, `L-poly dCom[${axis}]/d${names[i]}`);
    }
  }
});

test('#3812 [3]: diffBrepPow(0, 0) produces finite value 1 and zero/finite gradients without NaN contamination', () => {
  const res = evaluateWithGradients({
    parameters: [
      { name: 'a', value: 0, min: -10, max: 10 },
      { name: 'b', value: 0, min: -10, max: 10 },
      { name: 'w', value: 20, min: 5, max: 50 },
    ],
    features: [
      {
        kind: 'extrude',
        id: 'pow_box',
        profile: {
          kind: 'rectangle',
          width: 'w',
          depth: { op: 'add', left: 10, right: { op: 'pow', left: 'a', right: 'b' } }, // 10 + 0^0 = 11
        },
        height: 5,
      },
    ],
  });
  assert.ok(Math.abs(res.volumeMM3 - 20 * 11 * 5) < 1e-12);
  assert.equal(res.dVolumeDp.a, 0);
  assert.equal(res.dVolumeDp.b, 0);
  assert.ok(Math.abs(res.dVolumeDp.w - 11 * 5) < 1e-12);
  assert.ok(Number.isFinite(res.dVolumeDp.a) && Number.isFinite(res.dVolumeDp.b) && Number.isFinite(res.dVolumeDp.w));
});
