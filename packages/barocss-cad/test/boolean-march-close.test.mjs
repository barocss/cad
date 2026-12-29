import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  checkOutput,
  evaluateCadPart,
  exportStep,
  importStep,
  intersectPatches,
  massPropertiesOf,
  outputOf,
  prismaticFromProfile,
  SurfaceIntersectionError,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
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

/** Closed Catmull-Rom spline loop encoded as exact piecewise cubic Bezier `nurbs` profile segments. */
function closedSplineLoop(pts) {
  const n = pts.length;
  const segs = [];
  for (let i = 0; i < n; i++) {
    const pm = pts[(i - 1 + n) % n], p0 = pts[i], p1 = pts[(i + 1) % n], p2 = pts[(i + 2) % n];
    const c1 = [p0[0] + (p1[0] - pm[0]) / 6, p0[1] + (p1[1] - pm[1]) / 6];
    const c2 = [p1[0] - (p2[0] - p0[0]) / 6, p1[1] - (p2[1] - p0[1]) / 6];
    segs.push({ kind: 'nurbs', start: p0, degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [p0, c1, c2, p1] });
  }
  return segs;
}

test('#6039: grazing closed-spline smooth loft x XY spline extrude intersect stays watertight, compact, fast, and STEP round-trip exact', () => {
  const yzPlane = (x) => ({ origin: [x, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] });
  const buildSplineLoft = (id, stations) => {
    const features = [
      ...stations.map(([x, pts], i) => ({
        id: `${id}_s${i}`,
        kind: 'sketch',
        profile: 'loop',
        segments: closedSplineLoop(pts),
        plane: yzPlane(x),
      })),
      {
        id,
        kind: 'loft',
        smooth: true,
        sections: stations.map((_, i) => ({ sketch: `${id}_s${i}` })),
      },
    ];
    return outputOf(evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features }), id).brep;
  };
  const hull4 = buildSplineLoft('hull4', [
    [-30, [[-28, 1], [0, 1], [28, 1], [31, 14], [0, 26], [-31, 14]]],
    [20, [[-46.5, 1], [0, 1], [33.5, 1], [37.5, 19], [0, 44], [-37.6, 28], [-33.2, 16], [-50.5, 5.4]]],
    [40, [[-44.0, 1], [0, 1], [32.0, 1], [36.2, 18], [0, 41.6], [-36.0, 26.5], [-34.8, 15.5], [-47.8, 5.6]]],
    [66, [[-20.5, 3.8], [0, 2.6], [17.0, 3.8], [20.5, 12.8], [0, 23.6], [-21.0, 15], [-23.0, 6.2]]],
  ]);
  assert.equal(checkBrep(hull4, { strict: true }).valid, true);

  const makeTrim = (y41, id) => {
    const raw = brepFromPrismatic(prismaticFromProfile({
      outer: closedSplineLoop([[-28, 0], [-20, -32], [21.3, -50.2], [41.3, y41], [65, -18], [66, 0], [55, 28], [18.7, 37.2], [-20, 34]]),
      height: 52,
      tag: id,
    }), { id });
    return transformBrep(raw, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, -2] }, `${id}_z`);
  };

  // 1. Exact #6039 grazing repro (y41 = -47.2) + adjacent grazing regime sweep (monotonic volume, compact edges, strict B-Rep).
  const vols = [];
  let baseInter = null;
  for (const [idx, y41] of [-47.8, -47.2, -46.8].entries()) {
    const trim = makeTrim(y41, `trim_${idx}`);
    const t0 = performance.now();
    const res = booleanAnalytic(hull4, trim, 'intersection', { id: `graze_${idx}` });
    const dt = performance.now() - t0;
    const rep = checkBrep(res, { strict: true });
    assert.equal(rep.valid, true, `y41=${y41}: ${rep.issues.join('; ')}`);
    assert.ok(res.edges.length <= 130, `y41=${y41}: expected compact marched edges (<= 130, down from 239), got ${res.edges.length}`);
    assert.ok(dt < 5000, `y41=${y41}: expected grazing intersect < 5000 ms, took ${dt.toFixed(1)} ms`);
    const mp = brepMassProperties(res, 1);
    assert.equal(mp.method, 'quadrature', `y41=${y41}: expected exact quadrature mass, got ${mp.method}`);
    assert.ok(mp.volume > 150000 && mp.volume < 250000, `y41=${y41}: unexpected volume ${mp.volume}`);
    vols.push(mp.volume);
    if (y41 === -47.2) baseInter = { brep: res, vol: mp.volume };
  }
  // Pulling y41 inward (-47.8 -> -47.2 -> -46.8) trims strictly more or equal material: volume is monotonically non-increasing.
  assert.ok(vols[0] >= vols[1] - 1e-3 && vols[1] >= vols[2] - 1e-3, `expected monotonic volumes, got ${vols.join(', ')}`);

  // 2. STEP round-trip volume parity on the exact #6039 intersection (< 1e-6 relative error).
  const stepText = exportStep(baseInter.brep);
  const reimported = importStep(stepText);
  assert.equal(checkBrep(reimported, { strict: true }).valid, true);
  const rtVol = brepMassProperties(reimported, 1).volume;
  const rtRelErr = Math.abs(rtVol - baseInter.vol) / baseInter.vol;
  assert.ok(rtRelErr < 1e-6, `STEP round-trip relErr=${rtRelErr} (orig=${baseInter.vol}, rt=${rtVol})`);

  // 3. Rigid SE(3) tilted off-origin affine invariance on grazing spline intersect.
  const ang = (23 * Math.PI) / 180, ca = Math.cos(ang), sa = Math.sin(ang);
  const xform = { matrix: [ca, -sa, 0, sa * ca, ca * ca, -sa, sa * sa, ca * sa, ca], offset: [85, -60, 35] };
  const tiltedRes = booleanAnalytic(
    transformBrep(hull4, xform, 'hull4_rot'),
    transformBrep(makeTrim(-47.2, 'trim_rot'), xform, 'trim4_rot'),
    'intersection',
    { id: 'graze_tilted' },
  );
  assert.equal(checkBrep(tiltedRes, { strict: true }).valid, true);
  const tiltedVol = brepMassProperties(tiltedRes, 1).volume;
  assert.ok(Math.abs(tiltedVol - baseInter.vol) / baseInter.vol < 1e-5, `tilted vol=${tiltedVol} vs ${baseInter.vol}`);

  // 4. 10-station closed-spline smooth loft + grazing XY spline extrude intersect stays compact and watertight.
  const hull10 = buildSplineLoft('hull10', [
    [-30, [[-28, 1], [0, 1], [28, 1], [31, 14], [0, 26], [-31, 14]]],
    [-18, [[-35, 1], [0, 1], [30, 1], [34, 16], [0, 34], [-35, 20], [-32, 12], [-38, 4]]],
    [-6, [[-41, 1], [0, 1], [32, 1], [36, 18], [0, 39], [-38, 25], [-33, 15], [-44, 4.8]]],
    [6, [[-45, 1], [0, 1], [33, 1], [37, 19], [0, 42], [-39, 27], [-33.5, 16], [-48.5, 5.2]]],
    [18, [[-46.5, 1], [0, 1], [33.5, 1], [37.5, 19], [0, 44], [-37.6, 28], [-33.2, 16], [-50.5, 5.4]]],
    [29, [[-45.5, 1], [0, 1], [32.8, 1], [36.9, 18.5], [0, 42.8], [-36.8, 27.2], [-34.0, 15.8], [-49.2, 5.5]]],
    [40, [[-44.0, 1], [0, 1], [32.0, 1], [36.2, 18], [0, 41.6], [-36.0, 26.5], [-34.8, 15.5], [-47.8, 5.6]]],
    [49, [[-37.0, 1.8], [0, 1.4], [27.5, 1.8], [31.5, 16.5], [0, 36.5], [-31.5, 23.0], [-32.0, 13.0], [-41.0, 5.8]]],
    [58, [[-28.5, 2.8], [0, 2.0], [22.0, 2.8], [26.0, 14.5], [0, 30.0], [-26.0, 19.0], [-27.5, 9.5], [-32.0, 6.0]]],
    [66, [[-20.5, 3.8], [0, 2.6], [17.0, 3.8], [20.5, 12.8], [0, 23.6], [-21.0, 15], [-23.0, 6.2]]],
  ]);
  const t10 = performance.now();
  const res10 = booleanAnalytic(hull10, makeTrim(-47.2, 'trim10'), 'intersection', { id: 'graze_10st' });
  const dt10 = performance.now() - t10;
  assert.equal(checkBrep(res10, { strict: true }).valid, true);
  assert.ok(res10.edges.length <= 150, `10-st expected compact edges (<= 150, down from 359), got ${res10.edges.length}`);
  assert.ok(dt10 < 8000, `10-st expected < 8000 ms, took ${dt10.toFixed(1)} ms`);
});

test('Boehm finite-cylinder broadphase cull never falsely culls intersecting rational/polynomial NURBS patches and prunes clear axial slabs (#6004)', async () => {
  const { facesOf } = await import('../dist/brep/boolean-geometry.js');
  const { cutPair } = await import('../dist/brep/boolean-intersections.js');
  const { buildBrep, brepOuterLoop, brepUse, lineCurve } = await import('../dist/brep/brep-core.js');
  const { makeCurve, makeSurface, evaluateSurface } = await import('../dist/core/math.js');

  const circleLoop = (r) => [
    { kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [-r, 0], center: [0, 0], direction: 'ccw' },
  ];
  // Finite cylinder radius 20, z in [0, 10]
  const cylBrep = brepFromPrismatic(prismaticFromProfile({ outer: circleLoop(20), height: 10, tag: 'fcyl' }), { id: 'fcyl' });
  assert.equal(facesOf(cylBrep, 0, 1e-6).filter(f => f.surf.kind === 'cylinder').length, 2);

  const makePatchSheet = (id, cps, ws) => {
    const surface = makeSurface(id, 2, 1, [0, 0, 0, 1, 1, 1], [0, 0, 1, 1], cps, ws);
    const p00 = evaluateSurface(surface, 0, 0), p10 = evaluateSurface(surface, 1, 0);
    const p11 = evaluateSurface(surface, 1, 1), p01 = evaluateSurface(surface, 0, 1);
    const mkEdgeCurve = (eid, pts) => {
      const a = pts[0], b = pts[pts.length - 1];
      return pts.length === 2 ? lineCurve(eid, a, b) : makeCurve(eid, 2, [0, 0, 0, 1, 1, 1], pts, [1, ws[1][0], 1]);
    };
    const c0 = mkEdgeCurve(`${id}_e0`, [cps[0][0], cps[1][0], cps[2][0]]);
    const c2 = mkEdgeCurve(`${id}_e2`, [cps[2][1], cps[1][1], cps[0][1]]);
    return buildBrep({
      id,
      source: { family: 'test', id },
      vertices: [
        { id: `${id}_v0`, point: p00 }, { id: `${id}_v1`, point: p10 },
        { id: `${id}_v2`, point: p11 }, { id: `${id}_v3`, point: p01 },
      ],
      edges: [
        { id: `${id}_e0`, vertices: [`${id}_v0`, `${id}_v1`], curve: c0 },
        { id: `${id}_e1`, vertices: [`${id}_v1`, `${id}_v2`], curve: lineCurve(`${id}_e1`, p10, p11) },
        { id: `${id}_e2`, vertices: [`${id}_v2`, `${id}_v3`], curve: c2 },
        { id: `${id}_e3`, vertices: [`${id}_v3`, `${id}_v0`], curve: lineCurve(`${id}_e3`, p01, p00) },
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
              brepUse(`${id}_e0`, 'forward'), brepUse(`${id}_e1`, 'forward'),
              brepUse(`${id}_e2`, 'forward'), brepUse(`${id}_e3`, 'forward'),
            ])],
          }],
        }],
      }],
    });
  };

  // 1. Clear patch: stays at r=12 inside z in [0, 10], flares to r=30 ONLY far above z=40 (outside finite cylinder slab).
  const clearSheet = makePatchSheet('clear_p', [
    [[12, -4, 0], [12, 4, 0]],
    [[12, -4, 25], [12, 4, 25]],
    [[30, -4, 50], [30, 4, 50]],
  ], [[1, 1], [1, 1], [1, 1]]);
  for (const cf of facesOf(cylBrep, 0, 1e-6).filter(f => f.surf.kind === 'cylinder')) {
    const nf = facesOf(clearSheet, 1, 1e-6)[0];
    cutPair(cf, nf, 1e-6, 100);
    assert.equal(cf.cuts.length, 0, 'clear patch must emit 0 cuts on cylinder wall');
    assert.equal(nf.cuts.length, 0, 'clear patch must receive 0 cuts');
  }

  // 2. Polynomial control-point overshoot (x=[12,24,12], w=1 -> surface peak r=18.44 < 20): Boehm subdivides & culls cleanly (0 cuts).
  const polyNoHit = makePatchSheet('poly_nohit', [
    [[12, -4, 2], [12, 4, 2]],
    [[24, -4, 5], [24, 4, 5]],
    [[12, -4, 8], [12, 4, 8]],
  ], [[1, 1], [1, 1], [1, 1]]);
  for (const cf of facesOf(cylBrep, 0, 1e-6).filter(f => f.surf.kind === 'cylinder')) {
    const nf = facesOf(polyNoHit, 1, 1e-6)[0];
    cutPair(cf, nf, 1e-6, 100);
    assert.equal(cf.cuts.length, 0, 'polynomial patch peaking at r=18.44 < 20 must emit 0 cuts');
  }

  // 3. Counterexamples (polynomial peak x=22 > 20 AND rational w=50 peak x=23.76 > 20): MUST NOT be falsely culled!
  for (const { label, xMid, wMid } of [
    { label: 'polynomial xMid=32 w=1', xMid: 32, wMid: 1 },
    { label: 'rational xMid=24 w=50', xMid: 24, wMid: 50 },
  ]) {
    const hitSheet = makePatchSheet(`hit_${xMid}_w${wMid}`, [
      [[12, -4, 2], [12, 4, 2]],
      [[xMid, -4, 5], [xMid, 4, 5]],
      [[12, -4, 8], [12, 4, 8]],
    ], [[1, 1], [wMid, wMid], [1, 1]]);
    let totalCuts = 0;
    for (const cf of facesOf(cylBrep, 0, 1e-6).filter(f => f.surf.kind === 'cylinder')) {
      const nf = facesOf(hitSheet, 1, 1e-6)[0];
      cutPair(cf, nf, 1e-6, 100);
      totalCuts += cf.cuts.length;
    }
    assert.ok(totalCuts >= 1, `${label}: intersecting NURBS patch must not be falsely culled`);
  }
});

test('exact knot-span Green area fast paths (tabulated, planar B-spline, cylindrical B-spline, and NurbsCurve2) match analytic integrals to < 1e-10', async () => {
  const { curve2 } = await import('../dist/brep/boolean-geometry.js');
  const { segArea, segReverse } = await import('../dist/brep/curved-arrangement.js');
  const { makeCurve, curveEvaluator } = await import('../dist/core/math.js');

  // 1. Planar cubic B-spline ellipse-like closed 4-span loop (exact Green's area vs dense Simpson reference).
  const planeFace = {
    surf: { kind: 'plane', o: [0, 0, 0], n: [0, 0, 1], e1: [1, 0, 0], e2: [0, 1, 0] },
  };
  const cp = [
    [10, 0, 0], [10, 4, 0], [4, 6, 0], [0, 6, 0],
    [-4, 6, 0], [-10, 4, 0], [-10, 0, 0],
    [-10, -4, 0], [-4, -6, 0], [0, -6, 0],
    [4, -6, 0], [10, -4, 0], [10, 0, 0],
  ];
  const knots = [0, 0, 0, 0, 0.25, 0.25, 0.25, 0.5, 0.5, 0.5, 0.75, 0.75, 0.75, 1, 1, 1, 1];
  const curve = makeCurve('pl_c', 3, knots, cp);
  const ev = curveEvaluator(curve);
  const segPlane = curve2(planeFace, { kind: 'param', at: ev, t0: 0, t1: 1, src: curve }, 1e-6);
  const areaFwd = segArea(segPlane);
  const areaRev = segArea(segReverse(segPlane));
  assert.ok(Math.abs(areaFwd + areaRev) < 1e-12, `plane reversal anti-symmetry: ${areaFwd} vs ${areaRev}`);
  // Independent high-order midpoint/trapezoid reference over 4096 intervals.
  const refArea = (f, t0, t1) => {
    const N = 4096, h = (t1 - t0) / N;
    let sum = 0, prev = f(t0);
    for (let i = 1; i <= N; i++) {
      const cur = f(t0 + h * i);
      sum += 0.5 * (prev[0] * cur[1] - prev[1] * cur[0]);
      prev = cur;
    }
    return sum;
  };
  const refPl = refArea(segPlane.f, 0, 1);
  assert.ok(Math.abs(areaFwd - refPl) < 1e-4, `plane Green area ${areaFwd} vs trapezoid ref ${refPl}`);
  // Exact closed-form Green's area of symmetric cubic Bezier quarter [ (10,0),(10,4),(4,6),(0,6) ]:
  // A_quarter = (3/20)*(2*x0*y1 + x0*y2 + x1*y2 + 2*x1*y3 + x2*y3 - 2*y0*x1 - y0*x2 - y1*x2 - 2*y1*x3 - y2*x3) + ...
  // Verify exactness on a single known cubic Bezier: P(t) = (t, t^3) on [0,1] -> 1/2 int (t*3t^2 - t^3*1) dt = 1/2 int 2t^3 dt = 0.25!
  const monoCurve = makeCurve('mono', 3, [0, 0, 0, 0, 1, 1, 1, 1], [[0, 0, 0], [1 / 3, 0, 0], [2 / 3, 0, 0], [1, 1, 0]]);
  const segMono = curve2(planeFace, { kind: 'param', at: curveEvaluator(monoCurve), t0: 0, t1: 1, src: monoCurve }, 1e-6);
  assert.ok(Math.abs(segArea(segMono) - 0.25) < 1e-14, `exact cubic Green area=${segArea(segMono)} vs 0.25`);

  // 2. Cylindrical B-spline fast path (forward, reversed, polynomial w=1, and steep rational w=[1,20,0.5,1] to < 1e-9).
  const cylFace = {
    surf: { kind: 'cylinder', c: [0, 0, 0], a: [0, 0, 1], e1: [1, 0, 0], e2: [0, 1, 0], r: 10, s: 1, ref: 0 },
  };
  const { curveD1Evaluator } = await import('../dist/core/derivatives.js');
  const cylRefExact = (srcCurve) => {
    // Independent 2048-subpanel 4-point Gauss-Legendre reference using analytic d1 (converged to ~1e-15 even for w=20).
    const d1 = curveD1Evaluator(srcCurve);
    const gx = [0.06943184420297371, 0.33000947820757187, 0.6699905217924281, 0.9305681557970263];
    const gw = [0.17392742256872692, 0.3260725774312731, 0.3260725774312731, 0.17392742256872692];
    const N = 2048, h = 1 / N;
    let sum = 0;
    for (let i = 0; i < N; i++) {
      const a = i * h;
      for (let g = 0; g < 4; g++) {
        const { point: p, derivative: d } = d1(a + h * gx[g]);
        const rho2 = p[0] * p[0] + p[1] * p[1];
        const u = 10 * Math.atan2(p[1], p[0]);
        const du = 10 * (p[0] * d[1] - p[1] * d[0]) / rho2;
        sum += 0.5 * (u * d[2] - p[2] * du) * h * gw[g];
      }
    }
    return sum;
  };
  for (const [label, weights] of [
    ['polynomial w=1', [1, 1, 1, 1]],
    ['steep rational w=[1,20,0.5,1]', [1, 20, 0.5, 1]],
  ]) {
    const cylCurve = makeCurve(`cyl_${weights[1]}`, 3, [0, 0, 0, 0, 1, 1, 1, 1], [
      [10, 0, 0], [10, 5.5228, 3.3333], [5.5228, 10, 6.6667], [0, 10, 10],
    ], weights);
    const segCyl = curve2(cylFace, { kind: 'param', at: curveEvaluator(cylCurve), t0: 0, t1: 1, src: cylCurve }, 1e-6);
    const cylAreaFwd = segArea(segCyl);
    const cylAreaRev = segArea(segReverse(segCyl));
    assert.ok(Math.abs(cylAreaFwd + cylAreaRev) < 1e-12, `${label} reversal anti-symmetry: ${cylAreaFwd} vs ${cylAreaRev}`);
    const refExact = cylRefExact(cylCurve);
    assert.ok(Math.abs(cylAreaFwd - refExact) < 1e-12, `${label}: cylinder Green area ${cylAreaFwd} vs exact ${refExact} (err=${Math.abs(cylAreaFwd - refExact)})`);
  }

  // 3. Direct NurbsCurve2 (s.nurbs) polynomial & steep rational fast paths.
  const polyNurbsSeg = {
    kind: 'curve',
    f: (t) => [t, t * t * t],
    t0: 0,
    t1: 1,
    nurbs: { degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[0, 0], [1 / 3, 0], [2 / 3, 0], [1, 1]] },
  };
  assert.ok(Math.abs(segArea(polyNurbsSeg) - 0.25) < 1e-14, `NurbsCurve2 poly area=${segArea(polyNurbsSeg)} vs 0.25`);
  const w45 = Math.SQRT1_2;
  const ratQuarterCircle = {
    kind: 'curve',
    f: (t) => [Math.cos(t * Math.PI / 2), Math.sin(t * Math.PI / 2)],
    t0: 0,
    t1: 1,
    nurbs: { degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[1, 0], [1, 1], [0, 1]], weights: [1, w45, 1] },
  };
  assert.ok(Math.abs(segArea(ratQuarterCircle) - Math.PI / 4) < 1e-10, `NurbsCurve2 rational quarter circle=${segArea(ratQuarterCircle)} vs ${Math.PI / 4}`);

  // Steep rational 2D NURBS w=[1, 20, 0.5, 1] must converge to < 1e-10 via adaptive GL8 (not single-panel).
  const steepRatCurve = makeCurve('steep_2d', 3, [0, 0, 0, 0, 1, 1, 1, 1], [
    [10, 0, 0], [10, 6, 0], [4, 10, 0], [0, 10, 0],
  ], [1, 20, 0.5, 1]);
  const steepEv = curveEvaluator(steepRatCurve);
  const steepD1 = curveD1Evaluator(steepRatCurve);
  const steepSeg = {
    kind: 'curve',
    f: (t) => { const p = steepEv(t); return [p[0], p[1]]; },
    t0: 0,
    t1: 1,
    nurbs: { degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[10, 0], [10, 6], [4, 10], [0, 10]], weights: [1, 20, 0.5, 1] },
  };
  let steepRef = 0;
  for (let i = 0; i < 2048; i++) {
    const a = i / 2048, h = 1 / 2048;
    for (const [gx, gw] of [[0.06943184420297371, 0.17392742256872692], [0.33000947820757187, 0.3260725774312731], [0.6699905217924281, 0.3260725774312731], [0.9305681557970263, 0.17392742256872692]]) {
      const { point: p, derivative: d } = steepD1(a + h * gx);
      steepRef += 0.5 * (p[0] * d[1] - p[1] * d[0]) * h * gw;
    }
  }
  const steepGot = segArea(steepSeg);
  assert.ok(Math.abs(steepGot - steepRef) < 1e-12, `steep rational NurbsCurve2 area=${steepGot} vs ${steepRef} (err=${Math.abs(steepGot - steepRef)})`);
});
