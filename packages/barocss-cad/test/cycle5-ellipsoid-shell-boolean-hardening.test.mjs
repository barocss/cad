// SolidCraft Cycle #5 kernel hardening (#2168): OCCT closed bi-polar B-spline ellipsoids bounded only by VERTEX_LOOPs
// (#30664), thick-wall shells over a cylinder rim chamfer (#30700), and bounded-time adversarial Booleans / chamfers /
// thread-flank offsets (#30691, #30701, #30214, #30690).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStep,
  finishBrepEdges,
  importStep,
  intersectPatches,
  revolveProfile,
  SurfaceIntersectionError,
  transformBrep,
} from '../dist/index.js';

const relErr = (got, exp) => Math.abs(got - exp) / Math.max(1, Math.abs(exp));
const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const assertValid = (brep, label) => {
  const rep = checkBrep(brep, { strict: true });
  assert.equal(rep.valid, true, `${label}: ${rep.issues.join('; ')}`);
};

/** An OCCT-style exported ellipsoid: one rational bi-quadratic B-spline face closed in its periodic direction, both
 * ends of the other collapsed to poles, bounded only by two VERTEX_LOOPs (one of them a FACE_OUTER_BOUND). */
function ellipsoidStep({ a = 10, b = 6, c = 4, center = [0, 0, 0], outerPole = 'north', bothInner = false, transpose = false, reversedU = false } = {}) {
  const lines = [];
  let n = 0;
  const e = s => { n++; lines.push(`#${n}=${s};`); return `#${n}`; };
  const r = x => (Number.isInteger(x) ? `${x}.` : `${x}`);
  const pt = p => e(`CARTESIAN_POINT('',(${p.map(r).join(',')}))`);
  const s = Math.SQRT1_2;
  let circ = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
  if (reversedU) circ = [...circ].reverse();
  const cw = [1, s, 1, s, 1, s, 1, s, 1];
  const mer = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1]];
  const mw = [1, s, 1, s, 1];
  let cps = circ.map(([x, y]) => mer.map(([rr, z]) => [center[0] + a * x * rr, center[1] + b * y * rr, center[2] + c * z]));
  let ws = cw.map(wu => mw.map(wv => wu * wv));
  let multU = '(3,2,2,2,3)', multV = '(3,2,3)', kU = '(0.,0.25,0.5,0.75,1.)', kV = '(0.,0.5,1.)';
  if (transpose) {
    cps = cps[0].map((_, j) => cps.map(row => row[j]));
    ws = ws[0].map((_, j) => ws.map(row => row[j]));
    [multU, multV] = [multV, multU];
    [kU, kV] = [kV, kU];
  }
  const rows = cps.map(row => `(${row.map(pt).join(',')})`).join(',');
  const wrows = ws.map(row => `(${row.map(r).join(',')})`).join(',');
  const surf = e(`(BOUNDED_SURFACE()B_SPLINE_SURFACE(2,2,(${rows}),.UNSPECIFIED.,${transpose ? '.F.,.T.' : '.T.,.F.'},.F.)B_SPLINE_SURFACE_WITH_KNOTS(${multU},${multV},${kU},${kV},.UNSPECIFIED.)GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE((${wrows}))REPRESENTATION_ITEM('')SURFACE())`);
  const vN = e(`VERTEX_POINT('',${pt([center[0], center[1], center[2] + c])})`);
  const vS = e(`VERTEX_POINT('',${pt([center[0], center[1], center[2] - c])})`);
  const lN = e(`VERTEX_LOOP('',${vN})`), lS = e(`VERTEX_LOOP('',${vS})`);
  const outerL = outerPole === 'north' ? lN : lS, innerL = outerPole === 'north' ? lS : lN;
  const b1 = e(`${bothInner ? 'FACE_BOUND' : 'FACE_OUTER_BOUND'}('',${outerL},.T.)`), b2 = e(`FACE_BOUND('',${innerL},.T.)`);
  // Transposing or reversing the periodic direction turns Su × Sv inward: same_sense .F. keeps the face outward.
  const same = transpose !== reversedU ? '.F.' : '.T.';
  const face = e(`ADVANCED_FACE('ellipsoid',(${b1},${b2}),${surf},${same})`);
  const sh = e(`CLOSED_SHELL('',(${face}))`), solid = e(`MANIFOLD_SOLID_BREP('occt_ellipsoid',${sh})`);
  const lu = e('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
  const ctx = e(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((${lu}))REPRESENTATION_CONTEXT('',''))`);
  e(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${solid}),${ctx})`);
  return ['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('ellipsoid.stp','',(''),(''),'Open CASCADE STEP processor 7.8','Open CASCADE 7.8','');",
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));", 'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;', ''].join('\n');
}

test('#30664 OCCT closed bi-polar B-spline ellipsoid with a VERTEX_LOOP outer bound imports as a strict exact solid', () => {
  const cases = [
    { label: 'outer north pole', opts: {} },
    { label: 'outer south pole', opts: { outerPole: 'south' } },
    { label: 'both pole bounds inner', opts: { bothInner: true } },
    { label: 'periodic in v (transposed)', opts: { transpose: true } },
    { label: 'reversed periodic direction', opts: { reversedU: true } },
    { label: 'off-origin spheroid', opts: { a: 7, b: 7, c: 12, center: [120, -45, 30] } },
  ];
  for (const { label, opts } of cases) {
    const { a = 10, b = 6, c = 4 } = opts;
    const expected = (4 / 3) * Math.PI * a * b * c;
    const brep = importStep(ellipsoidStep(opts));
    assertValid(brep, label);
    assert.equal(brep.faces.length, 2, `${label}: two seam-free halves`);
    assert.deepEqual(brep.faces.map(f => f.name).sort(), ['ellipsoid#1', 'ellipsoid#2'], label);
    const vol = brepMassProperties(brep, 1).volume;
    assert.ok(relErr(vol, expected) < 1e-9, `${label}: volume ${vol} vs ${expected}`);
    const again = importStep(exportStep(brep, { name: 'ellipsoid_rt' }));
    assertValid(again, `${label} STEP round-trip`);
    assert.ok(relErr(brepMassProperties(again, 1).volume, expected) < 1e-9, `${label}: round-trip volume`);
  }
});

const R = 10, H = 20;
const cylinder = [
  { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R },
  { id: 'e', kind: 'extrude', sketch: 's', height: H },
];
const TOP_RIM = ['e.side0#2|e.top', 'e.side0#1|e.top'], BOTTOM_RIM = ['e.bottom|e.side0#2', 'e.bottom|e.side0#1'];
/** Closed-form volume of a shelled R × H cylinder whose rim(s) carry a chamfer of vertical leg a and radial leg b. */
function rimChamferShellVolume(a, b, t, rims = 1, closed = false) {
  const ring = (rc, va, hb) => Math.PI * (rc - hb / 3) * va * hb;
  const L = Math.hypot(a, b);
  const lv = a - t * (a + b - L) / b, lh = b - t * (a + b - L) / a;
  const outer = Math.PI * R * R * H - rims * ring(R, a, b);
  let cavity = Math.PI * (R - t) ** 2 * (H - (closed ? 2 : 1) * t);
  if (lv > 0 && lh > 0) cavity -= rims * ring(R - t, lv, lh);
  return outer - cavity;
}

test('#30700 thick-wall shell over a cylinder rim chamfer: the collapsed inner chamfer leaves a sharp exact inner corner', () => {
  for (const [d, t] of [[1, 0.5], [1, 2], [1.5, 3], [2, 4]]) {
    for (const [rim, open] of [[TOP_RIM, ['e.bottom']], [BOTTOM_RIM, ['e.top']]]) {
      const label = `${rim === TOP_RIM ? 'top' : 'bottom'} rim d=${d} t=${t}`;
      const res = evaluateCadPart(doc([...cylinder,
        { id: 'c', kind: 'chamfer', target: 'e', edges: rim, distance: d },
        { id: 'sh', kind: 'shell', target: 'c', open, thickness: t }]));
      const brep = res.outputs[0].brep;
      assertValid(brep, label);
      const collapsed = d <= t * (2 - Math.SQRT2);
      assert.equal(brep.faces.length, collapsed ? 9 : 11, `${label}: inner chamfer ${collapsed ? 'collapsed' : 'kept'}`);
      const vol = brepMassProperties(brep, 1).volume, expected = rimChamferShellVolume(d, d, t);
      assert.ok(relErr(vol, expected) < 1e-10, `${label}: ${vol} vs ${expected}`);
    }
  }
  // Both rims chamfered, shelled closed (no opening), and an unequal-leg chamfer.
  const closed = evaluateCadPart(doc([...cylinder,
    { id: 'c', kind: 'chamfer', target: 'e', edges: [...TOP_RIM, ...BOTTOM_RIM], distance: 1.5 },
    { id: 'sh', kind: 'shell', target: 'c', open: [], thickness: 3 }])).outputs[0].brep;
  assertValid(closed, 'both rims closed');
  assert.ok(relErr(brepMassProperties(closed, 1).volume, rimChamferShellVolume(1.5, 1.5, 3, 2, true)) < 1e-10, 'both rims closed volume');
  const asym = evaluateCadPart(doc([...cylinder,
    { id: 'c', kind: 'chamfer', target: 'e', edges: TOP_RIM, distance: 1, distance2: 2 },
    { id: 'sh', kind: 'shell', target: 'c', open: ['e.bottom'], thickness: 2 }])).outputs[0].brep;
  assertValid(asym, 'unequal-leg chamfer');
  assert.ok(relErr(brepMassProperties(asym, 1).volume, rimChamferShellVolume(1, 2, 2)) < 1e-10, 'unequal-leg chamfer volume');
});

const box = (id, x0, y0, x1, y1, z0, z1) => evaluateCadPart(doc([
  { id: `${id}_sk`, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] },
  { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 }])).outputs[0].brep;
const zUp = brep => transformBrep(brep, { matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0], offset: [0, 0, 0] });
const revolved = (id, pts) => zUp(revolveProfile({ id, profile: pts.map(start => ({ kind: 'line', start })), axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 }));

test('#30701 hollow cone notch and notch-edge chamfers stay strict and finish well within 2 s', () => {
  const started = performance.now();
  const hollow = revolved('hc', [[8, 0], [14, 0], [9, 20], [5, 20]]);
  const notched = booleanAnalytic(hollow, box('nt', -3, 0, 3, 20, 14, 25), 'difference', { id: 'hcn' });
  assertValid(notched, 'notched hollow cone');
  const edges = notched.edges.filter(e => e.curve.degree === 1 && e.name?.includes('nt')).map(e => e.name);
  assert.equal(edges.length, 4, JSON.stringify(edges));
  const base = brepMassProperties(notched, 1).volume;
  for (const name of edges) {
    const out = finishBrepEdges(notched, [name], 0.6, 'chamfer', 'nch');
    assertValid(out, `chamfer ${name}`);
    const dv = brepMassProperties(out, 1).volume - base;
    // A convex notch rim loses about a 0.18 mm² triangle along its run, a concave notch floor corner gains it.
    if (name.startsWith('hc.')) assert.ok(dv < -0.5 && dv > -1.2, `${name}: ${dv}`);
    else assert.ok(dv > 0.5 && dv < 1.5, `${name}: ${dv}`);
  }
  assert.ok(performance.now() - started < 2000, `took ${performance.now() - started} ms`);
});

test('#30214 revolved cuts touching a bore rim (counterbore, V-groove vertex, countersink) are exact', () => {
  const plate = box('pl', -15, -15, 15, 15, 0, 10);
  const holed = booleanAnalytic(plate, revolved('h', [[0, -1], [4, -1], [4, 11], [0, 11]]), 'difference', { id: 'ph' });
  const holedVol = 9000 - Math.PI * 16 * 10;
  const cases = [
    { id: 'cb', pts: [[4, 7], [7, 7], [7, 11], [4, 11]], removed: Math.PI * (49 - 16) * 3 },
    { id: 'vg', pts: [[4, 10], [7, 7], [7, 11], [4, 11]], removed: 2 * Math.PI * 6 * 4.5 },
    { id: 'cs', pts: [[4, 8], [6, 10], [6, 11], [4, 11]], removed: 2 * Math.PI * (14 / 3) * 2 },
  ];
  for (const { id, pts, removed } of cases) {
    const out = booleanAnalytic(holed, revolved(id, pts), 'difference', { id: `ph_${id}` });
    assertValid(out, id);
    assert.ok(relErr(brepMassProperties(out, 1).volume, holedVol - removed) < 1e-9, `${id}: volume`);
  }
});

test('#30690 offsetting one piece of a long M16 thread flank is refused by name in bounded time', () => {
  const rod = [{ id: 'r', kind: 'thread', diameter: 16, pitch: 2, seat: 60, length: 60, form: 'helical' }];
  const started = performance.now();
  assert.throws(
    () => evaluateCadPart(doc([...rod, { id: 'o', kind: 'offset-face', target: 'r', face: 'r.thread#1', distance: 0.05 }])),
    err => err.code === 'OFFSET_FACE_THREAD_FLANK' && err.details?.category === 'CAPABILITY' && /clearance/.test(err.message),
  );
  assert.ok(performance.now() - started < 2000);
});

test('#30691 & #28458 SSI fails closed on a stalled transversal crossing and preserves twoSum outward error bounds far from origin', () => {
  // 1. Far-from-origin orthogonal planes intersecting cleanly: every chain point respects tight tolerance under outward error bounds.
  const far = 1e4;
  const planeXY = {
    box: [[-5, -5], [5, 5]],
    at: ([u, v]) => [far + u, far + v, far],
  };
  const planeXZ = {
    box: [[-5, -5], [5, 5]],
    at: ([u, v]) => [far + u, far, far + v],
  };
  const tol = 1e-6;
  const chains = intersectPatches(planeXY, planeXZ, { step: 0.5, tolerance: tol });
  assert.equal(chains.length, 1);
  assert.ok(chains[0].points.length >= 10);
  for (let i = 0; i < chains[0].points.length; i++) {
    const p = chains[0].points[i];
    const a = planeXY.at(chains[0].uvA[i]);
    const b = planeXZ.at(chains[0].uvB[i]);
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tol);
    assert.ok(Math.hypot(a[0] - p[0], a[1] - p[1], a[2] - p[2]) <= tol);
    assert.ok(Math.hypot(b[0] - p[0], b[1] - p[1], b[2] - p[2]) <= tol);
  }

  // 2. Transversal crossing where stepping away from the isolated seed immediately leaves the surface (stalled both ways):
  // must throw SurfaceIntersectionError instead of silently dropping the curve (#30691).
  const jumpPlane = {
    box: [[-5, -5], [5, 5]],
    at: ([u, v]) => (Math.abs(u) < 1e-3 ? [u, v, 0] : [u, v, 10]),
  };
  const verticalPlane = {
    box: [[-5, -5], [5, 5]],
    at: ([u, v]) => [u, 0, v],
  };
  assert.throws(
    () => intersectPatches(jumpPlane, verticalPlane, { step: 0.5, tolerance: 1e-5, seeds: [[0, 0, 0]] }),
    err => err instanceof SurfaceIntersectionError && /could not be traced in either direction/.test(err.message),
  );
});
