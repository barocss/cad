import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, intersectPatches, SurfaceIntersectionError, tessellateBrep, checkOutput, massPropertiesOf } from '../dist/index.js';
import { oracle } from '../scripts/rb/fuzz-oracle.mjs';
import { documentOf } from '../scripts/rb/fuzz-gen.mjs';

/** A ball of radius r about c, (θ, φ) over [−π, π] × [−π/2, π/2]; `flip` puts its seam on the +x side. */
const ball = (c, r, flip) => ({
  at: ([u, v]) => [c[0] + r * (flip ? -1 : 1) * Math.cos(u) * Math.cos(v), c[1] + r * Math.sin(u) * Math.cos(v), c[2] + r * Math.sin(v)],
  box: [[-Math.PI, -Math.PI / 2], [Math.PI, Math.PI / 2]],
});

test('surface intersection: a closed curve closes on its first lap whatever the step (L4 fuzz seed 20261023 #119, D236)', () => {
  // Two unit balls 1.5 apart meet in a circle of radius √7/4 about the x axis. Before, the start was found again only
  // within 0.375 of a step (the loop had halved the step once more), so a quarter of the steps traced the circle twice.
  const A = ball([0, 0, 0], 1, false), B = ball([1.5, 0, 0], 1, true), laps = [];
  for (let i = 0; i < 40; i++) {
    const chains = intersectPatches(A, B, { step: 0.08 + 0.002 * i, tolerance: 1e-6 });
    assert.equal(chains.length, 1, `step ${0.08 + 0.002 * i}: one chain`);
    assert.equal(chains[0].closed, true, `step ${0.08 + 0.002 * i}: closed`);
    const ps = [...chains[0].points, chains[0].points[0]];
    let turn = 0;
    for (let k = 1; k < ps.length; k++) { const d = Math.atan2(ps[k][2], ps[k][1]) - Math.atan2(ps[k - 1][2], ps[k - 1][1]); turn += Math.atan2(Math.sin(d), Math.cos(d)); }
    laps.push(Math.abs(turn) / (2 * Math.PI));
  }
  assert.ok(laps.every(n => Math.abs(n - 1) < 1e-9), `laps per step: ${laps.map(n => n.toFixed(2)).join(' ')}`);
});

test('surface intersection: crossing planes reach their boundaries or refuse exhausted marching limits', () => {
  // Independent intersection: x in [-1, 1], y = z = 0 (coordinates and step in mm).
  const A = { at: ([u, v]) => [u, v, 0], box: [[-1, -1], [1, 1]] };
  const B = { at: ([u, v]) => [u, 0, v], box: [[-1, -1], [1, 1]] };
  const tolerance = 1e-6, options = { step: 0.1, tolerance, grid: 2 };
  const chains = intersectPatches(A, B, options);
  assert.equal(chains.length, 1);
  const chain = chains[0];
  assert.equal(chain.closed, false);
  assert.ok(chain.points.length >= 2);
  assert.equal(chain.uvA.length, chain.points.length);
  assert.equal(chain.uvB.length, chain.points.length);
  const ends = [chain.points[0], chain.points.at(-1)].sort((a, b) => a[0] - b[0]);
  for (let k = 0; k < 2; k++) assert.ok(Math.hypot(ends[k][0] - (k ? 1 : -1), ends[k][1], ends[k][2]) <= tolerance);
  for (let k = 0; k < chain.points.length; k++) {
    const p = chain.points[k], a = chain.uvA[k], b = chain.uvB[k];
    assert.ok(p.every(Number.isFinite) && a.every(Number.isFinite) && b.every(Number.isFinite));
    for (const uv of [a, b]) for (const value of uv) assert.ok(value >= -1 - tolerance && value <= 1 + tolerance);
    assert.ok(Math.hypot(p[1], p[2]) <= tolerance, 'point lies on the independent intersection line');
    const pa = A.at(a), pb = B.at(b);
    assert.ok(Math.hypot(...pa.map((v, j) => v - pb[j])) <= tolerance, 'both UV evaluations agree');
    for (const q of [pa, pb]) assert.ok(Math.hypot(...q.map((v, j) => v - p[j])) <= tolerance, 'chain point agrees with each surface');
  }
  const refused = message => error => error instanceof SurfaceIntersectionError && error.code === 'SURFACE_INTERSECTION' && error.message === message;
  assert.throws(() => intersectPatches(A, B, { ...options, budget: 0 }),
    refused('Surface intersection: too many marching steps (the surfaces touch or overlap along a curve)'));
  // At step 1e-5, 20 000 steps cover only 0.2 mm: one direction must exhaust the local cap.
  // Keep the default global budget to distinguish the local limit from total budget exhaustion.
  assert.throws(() => intersectPatches(A, B, { ...options, step: 1e-5 }),
    refused('Surface intersection: maximum marching steps reached before completion'));
});

test('surface intersection: invalid marching options refuse before evaluating regular patches', () => {
  let evaluations = 0;
  // The same regular crossing planes; counters observe admission without changing the geometry.
  const A = { at: ([u, v]) => { evaluations++; return [u, v, 0]; }, box: [[-1, -1], [1, 1]] };
  const B = { at: ([u, v]) => { evaluations++; return [u, 0, v]; }, box: [[-1, -1], [1, 1]] };
  const options = { step: 0.1, tolerance: 1e-6, grid: 2 };
  for (const [field, values, detail] of [
    ['step', [0, -1, NaN, Infinity, -Infinity], 'step must be a finite positive number'],
    ['tolerance', [-1, NaN, Infinity, -Infinity], 'tolerance must be a finite nonnegative number'],
    ['grid', [0, -1, 0.5, NaN, Infinity, -Infinity], 'grid must be a finite positive integer'],
    ['budget', [-1, NaN, Infinity, -Infinity], 'budget must be a finite nonnegative number'],
  ]) for (const value of values) {
    evaluations = 0;
    assert.throws(() => intersectPatches(A, B, { ...options, [field]: value }), error =>
      error instanceof SurfaceIntersectionError && error.code === 'SURFACE_INTERSECTION' && error.message === `Surface intersection: ${detail}`);
    assert.equal(evaluations, 0, `${field}=${value}: option admission precedes patch evaluation`);
  }
  // Zero tolerance and fractional budget remain admitted; the existing spend guard consumes 0.5.
  evaluations = 0;
  assert.throws(() => intersectPatches(A, B, { ...options, tolerance: 0, budget: 0.5 }), error =>
    error instanceof SurfaceIntersectionError && error.code === 'SURFACE_INTERSECTION'
    && error.message === 'Surface intersection: too many marching steps (the surfaces touch or overlap along a curve)');
  assert.ok(evaluations > 0, 'admitted options reach the regular patches before the budget is spent');
});

test('surface intersection: invalid domains and grid evaluations refuse before marching', () => {
  const options = { step: 0.1, tolerance: 1e-6, grid: 2 };
  const refused = detail => error => error instanceof SurfaceIntersectionError && error.code === 'SURFACE_INTERSECTION'
    && error.message === `Surface intersection: ${detail}`;
  const planes = counts => [
    { at: ([u, v]) => { counts[0]++; return [u, v, 0]; }, box: [[-1, -1], [1, 1]] },
    { at: ([u, v]) => { counts[1]++; return [u, 0, v]; }, box: [[-1, -1], [1, 1]] },
  ];
  // Both domains are admitted before either regular plane is evaluated. Zero spans are not invalid.
  const invalidBoxes = [
    [[NaN, -1], [1, 1]], [[-1, -1], [Infinity, 1]], [[-1, -Infinity], [1, 1]],
    [[1, -1], [-1, 1]], [[-1, 1], [1, -1]],
  ];
  for (const side of [0, 1]) for (const box of invalidBoxes) {
    const counts = [0, 0], patches = planes(counts); patches[side].box = box;
    assert.throws(() => intersectPatches(...patches, options), refused('patch domains must have finite ordered bounds'));
    assert.deepEqual(counts, [0, 0]);
  }
  // Finite ordered endpoints can still overflow the existing grid-parameter subtraction.
  {
    const counts = [0, 0], patches = planes(counts); patches[0].box = [[-1e308, -1], [1e308, 1]];
    assert.throws(() => intersectPatches(...patches, options), refused('grid parameters must be finite'));
    assert.deepEqual(counts, [0, 0]);
  }
  // Explicit invalid callback results are refusal inputs, not substitutes for valid geometry.
  for (const side of [0, 1]) for (const result of [[], [0, 0], [0, 0, 0, 0], [NaN, 0, 0], [0, Infinity, 0], [0, 0, -Infinity]]) {
    const counts = [0, 0], patches = planes(counts);
    patches[side].at = () => { counts[side]++; return result; };
    assert.throws(() => intersectPatches(...patches, options), refused('patch grid evaluation must return a finite 3D point'));
    assert.equal(counts[side], 1, 'the first invalid grid result refuses immediately');
  }
});

test('analytic Boolean: two balls patterned ∪ a ball, its circle traced once (L4 fuzz seed 20261023 #119, D236)', () => {
  // The circle where the second copy meets the ball passed its start 0.41 of a step away: traced twice, its two halves
  // ran over each other and the stitch found an edge used six times. The result is two bodies: the first copy alone.
  const tree = { op: 'union', a: { pattern: { kind: 'circular', axis: 'z', deg: 81.238, count: 2, pivot: [-0.834, 2.832, 0] }, child: { leaf: { kind: 'sphere', r: 1.655, rot: [{ axis: 'x', deg: 34.277 }], move: [-1.231, -2.668, -1.569] } } },
    b: { leaf: { kind: 'sphere', r: 2.021, rot: [{ axis: 'z', deg: 220.265 }], move: [1.763, 0.973, 0.703] } } };
  const { document, root } = documentOf(tree), o = evaluateCadPart(document).outputs.find(x => x.id === root), v = checkOutput(o);
  assert.equal(v.valid, true, v.issues[0]);
  assert.equal(o.bodyCount, 2);
  const mesh = tessellateBrep(o.brep, { segmentsPerQuarter: 8 }), P = mesh.positions, uses = new Map();
  for (let t = 0; t < mesh.indices.length; t += 3) for (let k = 0; k < 3; k++) {
    const a = mesh.indices[t + k], b = mesh.indices[t + (k + 1) % 3], ka = `${P[3 * a]},${P[3 * a + 1]},${P[3 * a + 2]}`, kb = `${P[3 * b]},${P[3 * b + 1]},${P[3 * b + 2]}`, e = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    uses.set(e, (uses.get(e) ?? 0) + 1);
  }
  assert.ok([...uses.values()].every(n => n === 2), 'watertight');
  const m = massPropertiesOf(o), q = oracle(tree, 256, 6);
  assert.ok(Math.abs(m.volume - q.volumeMM3) <= 3 * q.e + 1e-6, `${m.volume} vs the oracle ${q.volumeMM3} ± ${q.e}`);
});

test('planeSlabClearOfRegion never falsely culls polynomial or rational NURBS V_0 x V_- / V_0 x V_+ transverse plane crossings', async () => {
  const { buildBrep, bilinearSurface, brepOuterLoop, brepUse } = await import('../dist/brep/brep-core.js');
  const { makeCurve, makeSurface } = await import('../dist/core/math.js');
  const { facesOf } = await import('../dist/brep/boolean-geometry.js');
  const { cutPair } = await import('../dist/brep/boolean-intersections.js');
  const { segAt } = await import('../dist/brep/curved-arrangement.js');
  const { to3 } = await import('../dist/brep/analytic-surface.js');

  const makeSheet = (id, surface, corners) => {
    const [p00, p10, p11, p01] = corners;
    const verts = [
      { id: `${id}_v0`, point: p00 },
      { id: `${id}_v1`, point: p10 },
      { id: `${id}_v2`, point: p11 },
      { id: `${id}_v3`, point: p01 },
    ];
    const isQuadU = surface.degreeU === 2;
    const e0 = isQuadU
      ? makeCurve(`${id}_e0`, 2, [0, 0, 0, 1, 1, 1], [surface.controlPoints[0][0], surface.controlPoints[1][0], surface.controlPoints[2][0]], [surface.weights[0][0], surface.weights[1][0], surface.weights[2][0]])
      : makeCurve(`${id}_e0`, 1, [0, 0, 1, 1], [p00, p10], [1, 1]);
    const e1 = makeCurve(`${id}_e1`, 1, [0, 0, 1, 1], [p10, p11], [1, 1]);
    const e2 = isQuadU
      ? makeCurve(`${id}_e2`, 2, [0, 0, 0, 1, 1, 1], [surface.controlPoints[2][1], surface.controlPoints[1][1], surface.controlPoints[0][1]], [surface.weights[2][1], surface.weights[1][1], surface.weights[0][1]])
      : makeCurve(`${id}_e2`, 1, [0, 0, 1, 1], [p11, p01], [1, 1]);
    const e3 = makeCurve(`${id}_e3`, 1, [0, 0, 1, 1], [p01, p00], [1, 1]);
    return buildBrep({
      source: { family: 'test-sheet', id },
      vertices: verts,
      edges: [
        { id: `${id}_e0`, curve: e0, vertices: [`${id}_v0`, `${id}_v1`] },
        { id: `${id}_e1`, curve: e1, vertices: [`${id}_v1`, `${id}_v2`] },
        { id: `${id}_e2`, curve: e2, vertices: [`${id}_v2`, `${id}_v3`] },
        { id: `${id}_e3`, curve: e3, vertices: [`${id}_v3`, `${id}_v0`] },
      ],
      bodies: [{
        id: `${id}_b0`,
        kind: 'sheet',
        shells: [{
          id: `${id}_s0`,
          closed: false,
          faces: [{
            id: `${id}_f0`,
            name: `${id}.face`,
            surface,
            sense: 'forward',
            loops: [brepOuterLoop([
              brepUse(`${id}_e0`, 'forward'),
              brepUse(`${id}_e1`, 'forward'),
              brepUse(`${id}_e2`, 'forward'),
              brepUse(`${id}_e3`, 'forward'),
            ])],
          }],
        }],
      }],
    });
  };

  // Planar face on z = 0 covering [0, 10] x [0, 10]. With tol = 1e-4, broadPhasePadTol = 0.1 (slabTol = 0.1).
  const planeSurf = bilinearSurface('pl', [0, 0, 0], [10, 0, 0], [0, 10, 0], [10, 10, 0]);
  const planeBrep = makeSheet('pl', planeSurf, [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]]);
  const tol = 1e-4;

  // Degree-(2, 1) NURBS with row 0 inside the +-0.1 slab outside x<0 (V_0), and rows 1-2 strictly beyond +-0.1
  // inside x>0 (V_- or V_+), leaving the opposite half-space empty (V_+ = empty or V_- = empty).
  const cases = [
    { label: 'polynomial V_0 x V_-', z: [0.09, -0.105, -0.11], w0: 1, swap: false },
    { label: 'rational w0=100 V_0 x V_-', z: [0.09, -0.105, -0.11], w0: 100, swap: false },
    { label: 'polynomial V_0 x V_+', z: [-0.09, 0.105, 0.11], w0: 1, swap: false },
    { label: 'rational w0=100 V_0 x V_+ (nurbs x plane)', z: [-0.09, 0.105, 0.11], w0: 100, swap: true },
  ];

  for (const tc of cases) {
    const [z0, z1, z2] = tc.z;
    const cps = [
      [[-2, 2, z0], [-2, 8, z0]],
      [[5, 2, z1], [5, 8, z1]],
      [[9, 2, z2], [9, 8, z2]],
    ];
    const ws = [[tc.w0, tc.w0], [1, 1], [1, 1]];
    const nurbsSurf = makeSurface('nu', 2, 1, [0, 0, 0, 1, 1, 1], [0, 0, 1, 1], cps, ws);
    const nurbsBrep = makeSheet('nu', nurbsSurf, [[-2, 2, z0], [9, 2, z2], [9, 8, z2], [-2, 8, z0]]);
    const fa = facesOf(planeBrep, 0, tol)[0];
    const fb = facesOf(nurbsBrep, 1, tol)[0];
    if (tc.swap) cutPair(fb, fa, tol, 20);
    else cutPair(fa, fb, tol, 20);

    // Solve closed-form z(u) = 0 for u in (0, 1): w0*(1-u)^2*z0 + 2*u*(1-u)*z1 + u^2*z2 = 0.
    const aCoeff = tc.w0 * z0 - 2 * z1 + z2;
    const bCoeff = -2 * tc.w0 * z0 + 2 * z1;
    const cCoeff = tc.w0 * z0;
    const disc = Math.sqrt(bCoeff * bCoeff - 4 * aCoeff * cCoeff);
    const r1 = (-bCoeff - disc) / (2 * aCoeff);
    const r2 = (-bCoeff + disc) / (2 * aCoeff);
    const uRoot = r1 > 0 && r1 < 1 ? r1 : r2;
    const numX = tc.w0 * (1 - uRoot) ** 2 * (-2) + 2 * uRoot * (1 - uRoot) * 5 + uRoot ** 2 * 9;
    const denW = tc.w0 * (1 - uRoot) ** 2 + 2 * uRoot * (1 - uRoot) + uRoot ** 2;
    const expectedX = numX / denW;
    assert.ok(expectedX > 0.5 && expectedX < 9.5, `${tc.label}: expectedX=${expectedX}`);

    assert.equal(fa.cuts.length, 1, `${tc.label}: plane face must receive the transverse intersection cut (not falsely culled)`);
    assert.equal(fb.cuts.length, 1, `${tc.label}: NURBS face must receive the transverse intersection cut`);
    const pStart = to3(fa, segAt(fa.cuts[0], 0));
    const pMid = to3(fa, segAt(fa.cuts[0], 0.5));
    const pEnd = to3(fa, segAt(fa.cuts[0], 1));
    for (const p of [pStart, pMid, pEnd]) {
      assert.ok(Math.abs(p[0] - expectedX) < 1e-4, `${tc.label}: x=${p[0]} vs expectedX=${expectedX}`);
      assert.ok(Math.abs(p[2]) < 1e-6, `${tc.label}: z=${p[2]} must lie on z=0`);
    }
    const ySpan = Math.abs(pEnd[1] - pStart[1]);
    assert.ok(Math.abs(ySpan - 6) < 1e-3, `${tc.label}: expected full y span 6 mm, got ${ySpan}`);
  }

  // Control: a genuinely disjoint V_0 x V_- NURBS strictly at x in [-8, -1] must produce 0 cuts.
  const disjointSurf = makeSurface('disj', 2, 1, [0, 0, 0, 1, 1, 1], [0, 0, 1, 1], [
    [[-8, 2, 0.09], [-8, 8, 0.09]],
    [[-4, 2, -0.105], [-4, 8, -0.105]],
    [[-1, 2, -0.11], [-1, 8, -0.11]],
  ], [[1, 1], [1, 1], [1, 1]]);
  const disjBrep = makeSheet('disj', disjointSurf, [[-8, 2, 0.09], [-1, 2, -0.11], [-1, 8, -0.11], [-8, 8, 0.09]]);
  const faDisj = facesOf(planeBrep, 0, tol)[0];
  const fbDisj = facesOf(disjBrep, 1, tol)[0];
  cutPair(faDisj, fbDisj, tol, 20);
  assert.equal(faDisj.cuts.length, 0);
  assert.equal(fbDisj.cuts.length, 0);
});
