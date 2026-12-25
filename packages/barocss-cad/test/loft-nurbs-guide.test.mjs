import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, tessellateBrep, evaluateCadPart, massPropertiesOf, checkOutput, evaluateSurface, evaluateCurve } from '../dist/index.js';
import { loftSolid } from '../dist/features/loft.js';

// CG1.3: a general (polynomial B-spline) seam guide on a ruled loft of parallel sections. Each slice is the ruled one
// moved by the guide's departure from its chord, at the guide's height; the checks below are independent of that build:
// Cavalieri (a slice's area does not change when it moves), and the guide's own points by de Boor written here.
const sq = (x0, y0, w) => [[x0, y0], [x0 + w, y0], [x0 + w, y0 + w], [x0, y0 + w]].map(start => ({ kind: 'line', start }));
/** de Boor at t of a polynomial B-spline. */
function deBoor(p, U, P, t) {
  let k = p; while (k < P.length - 1 && t >= U[k + 1]) k++;
  const d = Array.from({ length: p + 1 }, (_, j) => [...P[k - p + j]]);
  for (let r = 1; r <= p; r++) for (let j = p; j >= r; j--) {
    const i = k - p + j, a = (t - U[i]) / (U[i + p + 1 - r] - U[i]);
    d[j] = d[j].map((x, c) => (1 - a) * d[j - 1][c] + a * x);
  }
  return d[p];
}
/** ∫ f(G(t)) dz(t) along the guide by the midpoint rule on N steps (dz from the guide's own points). */
function alongGuide(g, f, N = 200000) {
  const t0 = g.knots[0], t1 = g.knots.at(-1); let s = 0, prev = deBoor(g.degree, g.knots, g.controlPoints, t0);
  for (let i = 1; i <= N; i++) { const q = deBoor(g.degree, g.knots, g.controlPoints, t0 + (t1 - t0) * i / N), m = prev.map((x, c) => (x + q[c]) / 2); s += f(m) * (q[2] - prev[2]); prev = q; }
  return s;
}
function watertight(brep) {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 }), P = mesh.positions, uses = new Map();
  for (let t = 0; t < mesh.indices.length; t += 3) for (let k = 0; k < 3; k++) {
    const a = mesh.indices[t + k], b = mesh.indices[t + (k + 1) % 3], ka = `${P[3 * a]},${P[3 * a + 1]},${P[3 * a + 2]}`, kb = `${P[3 * b]},${P[3 * b + 1]},${P[3 * b + 2]}`;
    const e = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`; uses.set(e, (uses.get(e) ?? 0) + 1);
  }
  return [...uses.values()].every(n => n === 2);
}
const solid = input => { const r = loftSolid(input); assert.equal(checkBrep(r.brep, { strict: true }).valid, true, input.id); assert.ok(watertight(r.brep), `${input.id}: watertight`); return { ...r, m: r.mass(1) }; };

function turningRectangle(z, angle, centre, opposite = false) {
  const sign = opposite ? -1 : 1, c = sign * Math.cos(angle), s = sign * Math.sin(angle);
  const profile = [[-5, -3], [5, -3], [5, 3], [-5, 3]].map(([x, y]) => ({
    kind: 'line', start: [centre[0] + c * x - s * y, centre[1] + s * x + c * y],
  }));
  return { z, profile };
}

function turningGuide(sections) {
  const last = sections.length - 1;
  return {
    kind: 'nurbs', degree: 1, knots: [0, ...sections.map((_, index) => index), last],
    controlPoints: sections.map(({ profile, z }) => [...profile[0].start, z]),
  };
}

test('a guide through every vertex refuses an exact half-turn collapse in its own span', () => {
  const angle = 0.17;
  const sections = [
    turningRectangle(0, 0, [-13, 9]),
    turningRectangle(8, angle, [7, 11]),
    turningRectangle(19, angle, [33, -20], true),
    turningRectangle(30, 3.5, [34, -22]),
  ];
  const input = { id: 'turn', name: 'turn' };
  assert.throws(() => loftSolid({ ...input, sections, guide: turningGuide(sections) }),
    /loft: guide collapses the span between sections 2 and 3 to one point$/);
  const pair = sections.slice(1, 3);
  assert.throws(() => loftSolid({ ...input, sections: pair, guide: turningGuide(pair) }),
    /loft: guide collapses the span between sections 1 and 2 to one point$/);
  assert.equal(checkBrep(loftSolid({ ...input, sections: pair }).brep, { strict: true }).valid, true);
});

test('nearby signed turns have strict topology and retain their separate ruling midpoints', () => {
  for (const angle of [179, -179, 179.9999, -179.9999].map(degrees => degrees * Math.PI / 180)) {
    const sections = [turningRectangle(0, 0, [13, -8]), turningRectangle(10, angle, [13, -8])];
    const { brep, mass } = loftSolid({ id: 'near', name: 'near', sections, guide: turningGuide(sections) });
    assert.equal(checkBrep(brep, { strict: true }).valid, true);
    assert.ok(Math.abs(mass(1).volume - 200 * (2 + Math.cos(angle))) < 1e-8);
    const points = brep.edges.filter(edge => edge.id.startsWith('l0_')).map(edge => evaluateCurve(edge.curve, 0.5));
    assert.equal(points.length, 4);
    const distances = points.flatMap((point, index) => points.slice(index + 1).map(other =>
      Math.hypot(...point.map((value, axis) => value - other[axis]))));
    assert.ok(Math.abs(Math.min(...distances) - 6 * Math.cos(angle / 2)) < 1e-9);
  }
});

test('CG1.3 a straight guide at an uneven pace on an oblique prism: the prism (volume and centroid)', () => {
  const chord = s => [6 * s, 3 * s, 12 * s], sections = [{ profile: sq(0, 0, 10), z: 0 }, { profile: sq(6, 3, 10), z: 12 }];
  const { m } = solid({ id: 'a', name: 'a', sections, guide: { kind: 'nurbs', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [chord(0), chord(0.1), chord(0.3), chord(1)] } });
  assert.ok(Math.abs(m.volume - 1200) < 1e-9, `${m.volume}`);
  for (const [k, x] of [8, 6.5, 6].entries()) assert.ok(Math.abs(m.centroid[k] - x) < 1e-9, `centroid ${m.centroid}`);
});

test('CG1.3 a guide bowed sideways through equal squares (two spans of a quadratic): Cavalieri — A·H, the centroid the guide\'s mean offset', () => {
  const g = { kind: 'nurbs', degree: 2, knots: [0, 0, 0, 0.5, 1, 1, 1], controlPoints: [[0, 0, 0], [8, 0, 5], [-4, 2, 14], [0, 0, 20]] };
  const { m, brep } = solid({ id: 'b', name: 'b', sections: [{ profile: sq(0, 0, 10), z: 0 }, { profile: sq(0, 0, 10), z: 20 }], guide: g });
  assert.ok(Math.abs(m.volume - 2000) < 1e-9, `${m.volume}`);
  // Each slice is the square moved by the guide's (x, y) at its height: centroid = the square's + the mean of G over z.
  const cx = 5 + alongGuide(g, q => q[0]) / 20, cy = 5 + alongGuide(g, q => q[1]) / 20;
  assert.ok(Math.abs(m.centroid[0] - cx) < 1e-8 && Math.abs(m.centroid[1] - cy) < 1e-8 && Math.abs(m.centroid[2] - 10) < 1e-9, `${m.centroid} vs ${cx}, ${cy}`);
  // The seam edge is the guide itself.
  const seam = brep.edges.find(e => e.curve.degree === 2 && e.curve.controlPoints[0].every((x, c) => x === [0, 0, 0][c]));
  assert.ok(seam && seam.curve.controlPoints.length === 4, 'seam edge');
});

test('CG1.3 three sections, the guide through a corner of each with a height linear in its parameter: the unguided loft\'s volume (Cavalieri), its centroid moved by the guide', () => {
  const sections = [{ profile: sq(-10, -10, 20), z: 0 }, { profile: sq(-5, -5, 10), z: 10 }, { profile: sq(-10, -10, 20), z: 20 }];
  const g = { kind: 'nurbs', degree: 1, knots: [0, 0, 1, 2, 3, 4, 4], controlPoints: [[-10, -10, 0], [-4, -9, 5], [-5, -5, 10], [-9, -2, 15], [-10, -10, 20]] };
  const plain = solid({ id: 'c', name: 'c', sections }).m, { m } = solid({ id: 'c', name: 'c', sections, guide: g });
  assert.ok(Math.abs(m.volume - plain.volume) < 1e-9 * plain.volume, `${m.volume} vs ${plain.volume}`);
  // A slice's area at height z: the ruled square's side 20 − |10 − z|; moved by G(z) − its chord on that span.
  const chordAt = q => { const [a, b] = q[2] <= 10 ? [[-10, -10, 0], [-5, -5, 10]] : [[-5, -5, 10], [-10, -10, 20]], l = (q[2] - a[2]) / (b[2] - a[2]); return [0, 1].map(c => a[c] + l * (b[c] - a[c])); };
  const area = q => (20 - Math.abs(10 - q[2])) ** 2;
  const cx = alongGuide(g, q => area(q) * (q[0] - chordAt(q)[0])) / plain.volume, cy = alongGuide(g, q => area(q) * (q[1] - chordAt(q)[1])) / plain.volume;
  assert.ok(Math.abs(m.centroid[0] - cx) < 1e-6 && Math.abs(m.centroid[1] - cy) < 1e-6, `${m.centroid} vs ${cx}, ${cy}`);
});

test('CG1.3 a cubic crossing the middle section inside its one span (cut there): equal squares whose corner is the guide — A·H, the centroid the guide\'s mean', () => {
  // The cubic reaches z 10 at t ½, at (4.5, 0): the middle square's corner. Every slice's corner is G(t).
  const g = { kind: 'nurbs', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[0, 0, 0], [6, 0, 6], [6, 0, 14], [0, 0, 20]] };
  const { m, brep } = solid({ id: 'd', name: 'd', sections: [{ profile: sq(0, 0, 10), z: 0 }, { profile: sq(4.5, 0, 10), z: 10 }, { profile: sq(0, 0, 10), z: 20 }], guide: g });
  assert.ok(Math.abs(m.volume - 2000) < 1e-9, `${m.volume}`);
  const cx = 5 + alongGuide(g, q => q[0]) / 20;
  assert.ok(Math.abs(m.centroid[0] - cx) < 1e-8 && Math.abs(m.centroid[1] - 5) < 1e-9, `${m.centroid} vs ${cx}`);
  // Each span's seam edge is a whole cubic Bézier (the cut at t ½, knots on [0, 1]).
  const seams = brep.edges.filter(e => e.curve.degree === 3 && e.curve.controlPoints.some(p => p[0] === 0 && p[1] === 0));
  assert.ok(seams.length >= 2 && seams.every(e => JSON.stringify(e.curve.knots) === '[0,0,0,0,1,1,1,1]'), JSON.stringify(seams.map(e => e.curve.knots)));
});

test('CG1.3 refusals: smooth sections, a guide that misses a section\'s vertex, one that does not rise, one that ends off the top', () => {
  const sections = [{ profile: sq(-10, -10, 20), z: 0 }, { profile: sq(-5, -5, 10), z: 10 }, { profile: sq(-10, -10, 20), z: 20 }];
  const g = pts => ({ kind: 'nurbs', degree: 1, knots: [0, 0, ...pts.slice(1, -1).map((_, i) => i + 1), pts.length - 1, pts.length - 1], controlPoints: pts });
  const refused = (input, re) => assert.throws(() => loftSolid({ id: 'r', name: 'r', ...input }), e => re.test(e.message), String(re));
  refused({ sections, smooth: true, guide: g([[-10, -10, 0], [-5, -5, 10], [-10, -10, 20]]) }, /a guide takes ruled sections/);
  refused({ sections, guide: g([[-10, -10, 0], [-4, -5, 10], [-10, -10, 20]]) }, /guide must pass through a vertex of section 1/);
  refused({ sections, guide: g([[-10, -10, 0], [-5, -5, 12], [-6, -6, 11], [-10, -10, 20]]) }, /must rise along the sections' normal/);
  refused({ sections, guide: g([[-10, -10, 0], [-5, -5, 10], [-10, -10, 18]]) }, /must end on the top section/);
});

test('CG1.3 the part model: a guide in world coordinates on sketches stacked along a tilted plane\'s normal', () => {
  // The same bowed guide as above, the sketches on a plane turned 30° about X: the guide given in world coordinates.
  const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6), plane = { origin: [1, 2, 3], normal: [0, -s, c], xAxis: [1, 0, 0] };
  const world = q => [1 + q[0], 2 + c * q[1] - s * q[2], 3 + s * q[1] + c * q[2]];
  const local = [[0, 0, 0], [8, 0, 5], [-4, 2, 14], [0, 0, 20]], g = { kind: 'nurbs', degree: 2, knots: [0, 0, 0, 0.5, 1, 1, 1], controlPoints: local.map(world) };
  const doc = { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10], plane },
    { id: 'l', kind: 'loft', sections: [{ sketch: 's', z: 0 }, { sketch: 's', z: 20 }], guide: g }] };
  const o = evaluateCadPart(doc).outputs.at(-1), m = massPropertiesOf(o);
  assert.equal(checkOutput(o).valid, true);
  assert.ok(Math.abs(m.volume - 2000) < 1e-9, `${m.volume}`);
  const lc = [5 + alongGuide({ ...g, controlPoints: local }, q => q[0]) / 20, 5 + alongGuide({ ...g, controlPoints: local }, q => q[1]) / 20, 10], wc = world(lc);
  assert.ok(Math.hypot(...m.centroid.map((x, k) => x - wc[k])) < 1e-8, `${m.centroid} vs ${wc}`);
});


test('CG1.3 nonuniform guide height on a tapered square keeps the frustum geometry and moments', () => {
  const { m, brep } = solid({ id: 'frustum', name: 'frustum', sections: [{ profile: sq(0, 0, 1), z: 0 }, { profile: sq(0, 0, 2), z: 1 }], guide: { kind: 'nurbs', degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 0.1], [0, 0, 1]] } });
  // At height z, width = 1 + z. Integrate A = (1 + z)^2 and its section moments on 0 <= z <= 1.
  assert.ok(Math.abs(m.volume - 7 / 3) < 1e-9, `volume ${m.volume} != ${7 / 3}`);
  for (const [i, x] of [45 / 56, 45 / 56, 17 / 28].entries()) assert.ok(Math.abs(m.centroid[i] - x) < 1e-9, `${m.centroid}`);
  const expected = [[4927 / 6720, -97 / 2240, -97 / 1120], [-97 / 2240, 4927 / 6720, -97 / 1120], [-97 / 1120, -97 / 1120, 3763 / 3360]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) assert.ok(Math.abs(m.inertia[i][j] - expected[i][j] / 1000) < 1e-12, `${m.inertia}`);
  const side = brep.faces.find(f => f.name === 'frustum.side1').surface;
  const point = evaluateSurface(side, 0.5, 0.5);
  assert.ok(Math.abs(point[0] - (1 + point[2])) < 1e-9, `point ${point}: x must be 1+z`);
});

test('CG1.3 quintic nonuniform height and a wide bow retain independently integrated polynomial moments', () => {
  const result = loftSolid({ id: 'quintic', name: 'quintic', sections: [{ profile: sq(0, 0, 1), z: 0 }, { profile: sq(0, 0, 2), z: 1 }], guide: { kind: 'nurbs', degree: 5, knots: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1], controlPoints: [[0, 0, 0], [-10000, 0, 0.001], [10000, 0, 0.002], [-10000, 0, 0.003], [10000, 0, 0.004], [0, 0, 1]] } });
  assert.equal(checkBrep(result.brep, { strict: true }).valid, true);
  // Independent exact rational power-polynomial integration of the Bernstein inputs:
  // w=1+z, A=w², cx=gx+w/2, cy=w/2. Integrate A, A*cx, A*cy, A*z,
  // A*(gx²+gx*w+w²/3), A*w²/3, A*z² and the three products against z'(t).
  // Maximum degree is 24; the wide bow makes an insufficient 12-point Gauss rule observable.
  const expected = {"volume": 2.3333333333333335, "centroid": [1762.4248352229533, 0.8035714285714286, 0.6071428571428571], "inertia": [[0.0007331845238095238, 0.08610675203523183, 0.17221350407046365], [0.08610675203523183, 1830.6672563683599, -8.660714285714286e-05], [0.17221350407046365, -8.660714285714286e-05, 1830.6676431243122]]};
  const m = result.mass(1);
  assert.ok(Math.abs(m.volume - expected.volume) < 1e-9, `${m.volume}`);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(m.centroid[i] - expected.centroid[i]) < 1e-8, `${m.centroid}`);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) assert.ok(Math.abs(m.inertia[i][j] - expected.inertia[i][j]) < 1e-8, `inertia ${i},${j}: ${m.inertia[i][j]} != ${expected.inertia[i][j]}`);
});

test('#5319: descending top->bottom guide auto-reverses and edge-midpoint crossing splits section edges cleanly', () => {
  const rect = (w, d) => [
    { kind: 'line', start: [-w / 2, -d / 2], end: [w / 2, -d / 2] },
    { kind: 'line', start: [w / 2, -d / 2], end: [w / 2, d / 2] },
    { kind: 'line', start: [w / 2, d / 2], end: [-w / 2, d / 2] },
    { kind: 'line', start: [-w / 2, d / 2], end: [-w / 2, -d / 2] },
  ];
  const sections = [{ profile: rect(40, 30), z: 0 }, { profile: rect(24, 18), z: 50 }];
  // Descending top->bottom guide crossing right edge midpoints (12, 0, 50) -> (32, 0, 25) -> (20, 0, 0).
  const descMid = { kind: 'nurbs', degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[12, 0, 50], [32, 0, 25], [20, 0, 0]] };
  const ascMid = { kind: 'nurbs', degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[20, 0, 0], [32, 0, 25], [12, 0, 50]] };
  const rDesc = loftSolid({ id: 'l_desc', name: 'l_desc', sections, guide: descMid });
  const rAsc = loftSolid({ id: 'l_asc', name: 'l_asc', sections, guide: ascMid });
  assert.equal(checkBrep(rDesc.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(rAsc.brep, { strict: true }).valid, true);
  const mDesc = rDesc.mass(1), mAsc = rAsc.mass(1);
  // Cavalieri frustum volume: (50/3) * (40*30 + sqrt(40*30*24*18) + 24*18) = 39200 mm^3.
  assert.ok(Math.abs(mDesc.volume - 39200) < 1e-6, `desc volume ${mDesc.volume}`);
  assert.ok(Math.abs(mAsc.volume - 39200) < 1e-6, `asc volume ${mAsc.volume}`);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(mDesc.centroid[i] - mAsc.centroid[i]) < 1e-8);
});

test('#5423: strictly rising 3D spline guide with duplicate join Z or handle overshoot succeeds (and descending auto-reverses), while genuine Z dip still refuses', () => {
  const sections = [{ profile: sq(0, 0, 40), z: 0 }, { profile: sq(0, 0, 20), z: 50 }];
  // Expected Cavalieri frustum volume: (50 / 3) * (40^2 + 40*20 + 20^2) = 46666.6666667 mm^3.
  const expectedVol = (50 / 3) * (1600 + 800 + 400);

  // 1. Duplicate join Z (controlPoints[2].z === controlPoints[3].z === 25) on strictly rising 2-span cubic.
  const dupZ = {
    kind: 'nurbs', degree: 3, knots: [0, 0, 0, 0, 0.5, 0.5, 0.5, 1, 1, 1, 1],
    controlPoints: [[40, 40, 0], [42, 42, 10], [44, 44, 25], [45, 45, 25], [38, 38, 35], [28, 28, 44], [20, 20, 50]],
  };
  const rDup = solid({ id: 'dupZ', name: 'dupZ', sections, guide: dupZ });
  assert.ok(Math.abs(rDup.m.volume - expectedVol) < 1e-6, `dupZ volume ${rDup.m.volume}`);

  // 2. Descending reversed version auto-reverses and matches volume & centroid identically.
  const dupZDesc = {
    kind: 'nurbs', degree: 3, knots: [0, 0, 0, 0, 0.5, 0.5, 0.5, 1, 1, 1, 1],
    controlPoints: [...dupZ.controlPoints].reverse(),
  };
  const rDesc = solid({ id: 'dupZDesc', name: 'dupZDesc', sections, guide: dupZDesc });
  assert.ok(Math.abs(rDesc.m.volume - expectedVol) < 1e-6, `dupZDesc volume ${rDesc.m.volume}`);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(rDesc.m.centroid[i] - rDup.m.centroid[i]) < 1e-8);

  // 3. Genuine non-monotone dip in Z (z'(0.5) < 0) must still be refused.
  const dipping = {
    kind: 'nurbs', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [[40, 40, 0], [42, 42, 45], [30, 30, -10], [20, 20, 50]],
  };
  assert.throws(() => loftSolid({ id: 'dip', name: 'dip', sections, guide: dipping }), /must rise along the sections' normal/);
});
