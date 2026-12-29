import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateCadPart, splitFaceAlongCurve, splitFaceAlongIsocline, projectCurvesOntoFaces, ProjectCurveError, exportStep, importStep, brepFromPrismatic, prismaticFromProfile, revolveProfile, sewSolid, checkBrep, brepMassProperties, brepSurfaceArea, evaluateSurface, curveEvaluator, curveDomain, surfaceDomain, surfaceIsoclines } from '../dist/index.js';
import { projectBrepHiddenLines } from '../dist/brep/brep-hidden-line.js';
import { surfaceD1Near } from '../dist/nurbs/surfaces/surface-closest.js';
import { traceSurfaceScalarZero } from '../dist/nurbs/surfaces/surface-isocline.js';
import { makeNonFiniteValues } from './helpers/adversarial-fixtures.mjs';
import { faceIntegrals, oracleVolume, domainArea, distanceToSurface, bezierThrough } from './d149-oracle.mjs';
const load = name => JSON.parse(readFileSync(new URL(`./fixtures/legacy-inputs/${name}.json`, import.meta.url), 'utf8'));

// D149 (queue item 2, for IM5's two-half parting): a face split along a curve lying on it, or along its isocline n·d = 0.
// Oracles: closed-form areas (planes, cylinders, a cone, a sphere), the area of the same region integrated over the
// unsplit surface's domain (a biquadratic face), every other face unchanged, the volume (planes and cylinders: the kernel's
// exact integrals; general faces: the Green's-theorem oracle of d149-oracle.mjs, which does not mesh), and each new edge
// on the face within the tolerance.

const rect = (x0, y0, x1, y1) => [{ kind: 'line', start: [x0, y0] }, { kind: 'line', start: [x1, y0] }, { kind: 'line', start: [x1, y1] }, { kind: 'line', start: [x0, y1] }];
const prism = (outer, z0, z1, id) => brepFromPrismatic(prismaticFromProfile({ outer, height: z1 - z0, from: z0, tag: id }), { id });
const line = (p, q) => ({ kind: 'curve', id: 'l', degree: 1, knots: [0, 0, 1, 1], controlPoints: [p, q], weights: [1, 1] });
const bezier = cp => ({ kind: 'curve', id: 'b', degree: cp.length - 1, knots: [...cp.map(() => 0), ...cp.map(() => 1)], controlPoints: cp, weights: cp.map(() => 1) });
const W = Math.SQRT1_2;
/** A circle (four rational quadratic quarters) about c in the plane z = c[2], from angle a0 (radians). */
const circle = (c, r, a0 = 0) => {
  const at = k => [c[0] + r * Math.cos(a0 + k * Math.PI / 4) / (k % 2 ? W : 1), c[1] + r * Math.sin(a0 + k * Math.PI / 4) / (k % 2 ? W : 1), c[2]];
  return { kind: 'curve', id: 'k', degree: 2, knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1], controlPoints: Array.from({ length: 9 }, (_, k) => at(k)), weights: Array.from({ length: 9 }, (_, k) => k % 2 ? W : 1) };
};
const volume = b => brepMassProperties(b, 1).volume;
const code = f => { try { f(); return 'ok'; } catch (e) { return (/\[([A-Z_]+)\]/.exec(e.message) ?? [null, e.message])[1]; } };
const near = (a, b, rel, what) => assert.ok(Math.abs(a - b) <= rel * Math.max(1, Math.abs(b)), `${what}: ${a} vs ${b}`);
/** The result's faces named as the input's, except the split face's pieces. */
const keptNames = (before, after, split, pieces) => assert.deepEqual(after.faces.map(f => f.name).filter(n => !pieces.includes(n)).sort(), before.faces.map(f => f.name).filter(n => n !== split).sort());
/** Every edge between two of the pieces lies on the surface S within tol. */
function edgesOnSurface(brep, pieces, S, tol = 1e-6) {
  const faceOf = new Map(brep.loops.map(l => [l.id, brep.faces.find(f => f.id === l.face).name])), uses = new Map();
  for (const c of brep.coedges) uses.set(c.edge, [...(uses.get(c.edge) ?? []), faceOf.get(c.loop)]);
  let worst = 0, count = 0;
  for (const e of brep.edges) {
    if (!(uses.get(e.id) ?? []).every(n => pieces.includes(n))) continue;
    count++;
    const at = curveEvaluator(e.curve), [t0, t1] = curveDomain(e.curve);
    for (let k = 0; k <= 32; k++) worst = Math.max(worst, distanceToSurface(S, at(t0 + (t1 - t0) * k / 32)));
  }
  assert.ok(count > 0, 'a shared edge');
  assert.ok(worst <= tol, `the shared edges lie on the face: ${worst}`);
}
const box = () => prism(rect(0, 0, 40, 30), 0, 10, 'b');
// createCadModel's circle prism (r 5, h 10) as a B-rep, recorded from the build at fa79c9969 before its retirement (R7.3d).
const seamed = () => load('brep-cylinder');
const WALL = 'circle-prism/shell/m1_shell_wall';
// A biquadratic Bézier face over 40 × 30: its edges straight at z 10, its middle raised to 18; sewn to five flat sides.
const bil = (a, b, c, d) => ({ kind: 'surface', id: 'p', degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1], controlPoints: [[a, b], [c, d]], weights: [[1, 1], [1, 1]] });
const TOP = { kind: 'surface', id: 'top', degreeU: 2, degreeV: 2, knotsU: [0, 0, 0, 1, 1, 1], knotsV: [0, 0, 0, 1, 1, 1], controlPoints: [0, 1, 2].map(i => [0, 1, 2].map(j => [20 * i, 15 * j, i === 1 && j === 1 ? 18 : 10])), weights: [0, 1, 2].map(() => [1, 1, 1]) };
const bumped = () => sewSolid({ id: 'n', surfaces: [TOP, bil([0, 0, 0], [40, 0, 0], [0, 30, 0], [40, 30, 0]), bil([0, 0, 0], [0, 0, 10], [40, 0, 0], [40, 0, 10]), bil([40, 0, 0], [40, 0, 10], [40, 30, 0], [40, 30, 10]), bil([40, 30, 0], [40, 30, 10], [0, 30, 0], [0, 30, 10]), bil([0, 30, 0], [0, 30, 10], [0, 0, 0], [0, 0, 10])] });
/** The curve S(c(t)) on TOP for the domain segment c from p to q: degree 4 (exact), through five samples. */
const onTop = (p, q) => bezier(bezierThrough(Array.from({ length: 5 }, (_, i) => evaluateSurface(TOP, p[0] + (q[0] - p[0]) * i / 4, p[1] + (q[1] - p[1]) * i / 4))));
/** A closed domain polygon's path for domainArea: (u, v, du/dt, dv/dt), t ∈ [0, 1], a side per 1/n. */
const polygon = P => t => { const n = P.length, k = Math.min(n - 1, Math.floor(n * t)), s = n * t - k, a = P[k], c = P[(k + 1) % n]; return [a[0] + (c[0] - a[0]) * s, a[1] + (c[1] - a[1]) * s, n * (c[0] - a[0]), n * (c[1] - a[1])]; };
/** A face's area by the kernel (exact on planes and cylinders; the oracle cannot read a full turn's seam). */
const kernelArea = (brep, name) => brepSurfaceArea({ ...brep, faces: brep.faces.filter(f => f.name === name) });

test('D149 S0: a plane split along a line, an arc and a closed circle — closed-form areas, every other face and the volume kept', () => {
  const b = box(), v0 = volume(b);
  for (const [name, curve, expected, loops] of [
    ['line', line([10, 0, 10], [25, 30, 10]), [525, 675], [1, 1]],
    ['quarter arc about a corner', { ...circle([0, 0, 10], 10), knots: [0, 0, 0, 1, 1, 1], controlPoints: circle([0, 0, 10], 10).controlPoints.slice(0, 3), weights: [1, W, 1] }, [25 * Math.PI, 1200 - 25 * Math.PI], [1, 1]],
    ['closed circle inside: a disc and a hole', circle([20, 15, 10], 5), [25 * Math.PI, 1200 - 25 * Math.PI], [1, 2]],
  ]) {
    const r = splitFaceAlongCurve(b, 'b.top', curve), names = r.pieces.map(p => p.name);
    assert.equal(checkBrep(r.brep).valid, true, name);
    assert.deepEqual(names, ['b.top#1', 'b.top#2'], name);
    keptNames(b, r.brep, 'b.top', names);
    const got = names.map(n => faceIntegrals(r.brep, n).area), order = got[0] <= got[1] ? [0, 1] : [1, 0];
    order.forEach((k, i) => near(got[k], expected[i], 1e-12, `${name}: piece ${i}`));
    assert.deepEqual(order.map(k => r.brep.faces.find(f => f.name === names[k]).loops.length), loops, `${name}: loops`);
    near(volume(r.brep), v0, 1e-12, `${name}: volume`);
    edgesOnSurface(r.brep, names, b.faces.find(f => f.name === 'b.top').surface);
  }
  // Named pieces.
  assert.deepEqual(splitFaceAlongCurve(b, 'b.top', line([10, 0, 10], [25, 30, 10]), { names: ['b.top.left', 'b.top.right'] }).brep.faces.map(f => f.name).filter(n => n.startsWith('b.top')).sort(), ['b.top.left', 'b.top.right']);
});

test('D149 S0: a cylinder (a full turn with its seam) split along generators and a cross-section circle, and along its isocline', () => {
  const c = seamed(), v0 = 250 * Math.PI;
  near(volume(c), v0, 1e-12, 'the cylinder');
  // Two generators a quarter turn apart: 25π and 75π (the piece across the seam joined in one face).
  const g = splitFaceAlongCurve(c, WALL, [line([0, 5, 0], [0, 5, 10]), line([-5, 0, 0], [-5, 0, 10])]);
  assert.equal(checkBrep(g.brep).valid, true);
  assert.deepEqual(g.pieces.map(p => p.faces.length), [1, 1]);
  const quarters = g.pieces.map(p => faceIntegrals(g.brep, p.name).area).sort((a, b) => a - b);
  near(quarters[0], 25 * Math.PI, 1e-11, 'a quarter'); near(quarters[1], 75 * Math.PI, 1e-11, 'three quarters');
  near(volume(g.brep), v0, 1e-12, 'generators: volume');
  // A cross-section circle at z 4 starting on the seam (its whole turn: exactly() turned it the wrong way before D149).
  for (const a0 of [0, Math.PI / 2]) {
    const k = splitFaceAlongCurve(c, WALL, circle([0, 0, 4], 5, a0));
    assert.equal(checkBrep(k.brep).valid, true, `circle from ${a0}`);
    const areas = k.pieces.map(p => kernelArea(k.brep, p.name)).sort((x, y) => x - y);
    near(areas[0], 40 * Math.PI, 1e-10, 'below'); near(areas[1], 60 * Math.PI, 1e-10, 'above');
    near(volume(k.brep), v0, 1e-10, 'circle: volume');
  }
  // The isocline for a pull across the axis: two generators, the halves 50π each, + and − by the outward normal.
  for (const pull of [[1, 0, 0], [1, 1, 0], [0.3, -1, 0.5]]) {
    const r = splitFaceAlongIsocline(c, WALL, pull);
    assert.equal(checkBrep(r.brep).valid, true, String(pull));
    assert.deepEqual(r.pieces.map(p => p.side), [1, -1]);
    for (const p of r.pieces) {
      near(faceIntegrals(r.brep, p.name).area, 50 * Math.PI, 1e-11, `${pull}: ${p.name}`);
      // The + half faces along the pull: its middle generator's outward normal has n·d > 0.
      const f = r.brep.faces.find(x => x.name === p.name), D = surfaceDomain(f.surface), x = evaluateSurface(f.surface, (D.u[0] + D.u[1]) / 2, (D.v[0] + D.v[1]) / 2);
      assert.ok(Math.sign(x[0] * pull[0] + x[1] * pull[1]) === p.side, `${pull}: ${p.name} faces its side`);
    }
    near(volume(r.brep), v0, 1e-12, `${pull}: volume`);
    edgesOnSurface(r.brep, r.pieces.map(p => p.name), c.faces.find(f => f.id === WALL).surface);
  }
});

test('D149 S0: a biquadratic face split along an isoparametric curve, a diagonal and a closed chain of four — the areas of the same regions on the unsplit surface', () => {
  const b = bumped(), whole = faceIntegrals(b, 'n.surface0').area, v0 = oracleVolume(b), S = TOP;
  near(v0, volume(b), 1e-12, 'the oracle against the kernel on the whole body');
  const R = [[0.3, 0.25], [0.7, 0.25], [0.7, 0.75], [0.3, 0.75]], inside = domainArea(S, polygon(R), 64);
  const cases = [
    // u = ½ (a quadratic): by symmetry two equal halves.
    ['u = ½', bezier([0, 1, 2].map(j => [0, 1, 2].reduce((p, i) => { const w = [1, 2, 1][i] / 4; return p.map((x, k) => x + w * TOP.controlPoints[i][j][k]); }, [0, 0, 0]))), [whole / 2, whole / 2]],
    // (u, v) from (0, 0.2) to (1, 0.9) (degree 4): below it, the region v < 0.2 + 0.7u.
    ['diagonal', onTop([0, 0.2], [1, 0.9]), (() => { const below = domainArea(S, polygon([[0, 0], [1, 0], [1, 0.9], [0, 0.2]]), 64); return [below, whole - below]; })()],
    // The rectangle u 0.3 … 0.7, v 0.25 … 0.75 as four curves end to end: a patch and a holed face.
    ['closed chain', R.map((p, k) => onTop(p, R[(k + 1) % 4])), [inside, whole - inside]],
  ];
  for (const [name, curve, expected] of cases) {
    const r = splitFaceAlongCurve(b, 'n.surface0', curve), names = r.pieces.map(p => p.name);
    assert.equal(checkBrep(r.brep).valid, true, name);
    keptNames(b, r.brep, 'n.surface0', names);
    const got = names.map(n => faceIntegrals(r.brep, n).area).sort((x, y) => x - y), want = [...expected].sort((x, y) => x - y);
    got.forEach((a, i) => near(a, want[i], 1e-9, `${name}: piece ${i}`));
    near(got[0] + got[1], whole, 1e-10, `${name}: the pieces make the face`);
    near(oracleVolume(r.brep), v0, 1e-9, `${name}: volume`);
    edgesOnSurface(r.brep, names, S);
  }
  // Its isocline for a pull along x: the ridge u = ½ (by symmetry; n·d is 0 along its flat edges v = 0 and 1 too, left
  // out as boundary), two equal halves, + toward +x. Its edge is a C¹ cubic chain within tol/4 of the traced isocline: each
  // half's area to about its length × tol/4, their sum exact.
  const iso = splitFaceAlongIsocline(b, 'n.surface0', [1, 0, 0]);
  assert.deepEqual(iso.pieces.map(p => p.side), [1, -1]);
  const halves = iso.pieces.map(p => faceIntegrals(iso.brep, p.name).area);
  for (const a of halves) near(a, whole / 2, 1e-8, 'a half');
  near(halves[0] + halves[1], whole, 1e-10, 'the halves make the face');
  near(oracleVolume(iso.brep), v0, 1e-9, 'isocline: volume');
  edgesOnSurface(iso.brep, iso.pieces.map(p => p.name), S, 1e-6);
});

test('D149 S0: isoclines on a cone and a sphere (revolved general faces) — quarter areas in closed form, through the poles', () => {
  const tri = [{ kind: 'line', start: [0, 0] }, { kind: 'line', start: [10, 0] }, { kind: 'line', start: [4, 20] }, { kind: 'line', start: [0, 20] }];
  const cone = revolveProfile({ id: 'k', profile: tri, axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 });
  const frustum = Math.PI * 20 / 3 * (100 + 40 + 16), quarter = Math.PI * 14 * Math.hypot(6, 20) / 4;
  near(oracleVolume(cone), frustum, 1e-10, 'the oracle on the frustum');
  const k = splitFaceAlongIsocline(cone, 'k.side1#1', [1, 0, 0]);
  assert.equal(checkBrep(k.brep).valid, true);
  assert.deepEqual(k.pieces.map(p => p.side), [1, -1]);
  for (const p of k.pieces) near(faceIntegrals(k.brep, p.name).area, quarter, 1e-10, p.name);
  near(oracleVolume(k.brep), frustum, 1e-10, 'cone: volume');
  edgesOnSurface(k.brep, k.pieces.map(p => p.name), cone.faces.find(f => f.name === 'k.side1#1').surface);
  const sphere = revolveProfile({ id: 's', profile: [{ kind: 'arc', start: [0, -10], center: [0, 0], direction: 'ccw' }, { kind: 'line', start: [0, 10] }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 });
  // Across the axis: a meridian pole to pole; along it: the equator. Each piece a quarter sphere, 100π.
  for (const pull of [[1, 0, 0], [0, 1, 0]]) {
    const r = splitFaceAlongIsocline(sphere, 's.side0#1', pull);
    assert.equal(checkBrep(r.brep).valid, true, String(pull));
    for (const p of r.pieces) near(faceIntegrals(r.brep, p.name).area, 100 * Math.PI, 1e-10, `${pull}: ${p.name}`);
    near(oracleVolume(r.brep), 4000 * Math.PI / 3, 1e-10, `${pull}: volume`);
    edgesOnSurface(r.brep, r.pieces.map(p => p.name), sphere.faces.find(f => f.name === 's.side0#1').surface);
  }
  // The isocline for a pull along z runs along this half's own boundary (n·d = 0 on both its meridians): nothing to split.
  assert.equal(code(() => splitFaceAlongIsocline(sphere, 's.side0#1', [0, 0, 1])), 'NO_ISOCLINE');
});

test('D149: refusals — off the surface, off the face, along the boundary, an open end, tangent, self-crossing, no split, a wall', () => {
  const b = box(), c = seamed();
  assert.equal(code(() => splitFaceAlongCurve(b, 'b.top', line([10, 0, 11], [25, 30, 11]))), 'OFF_SURFACE');
  assert.equal(code(() => splitFaceAlongCurve(b, 'b.top', line([50, 0, 10], [60, 30, 10]))), 'OFF_FACE');
  assert.equal(code(() => splitFaceAlongCurve(b, 'b.top', line([0, 0, 10], [40, 0, 10]))), 'ON_BOUNDARY');
  assert.equal(code(() => splitFaceAlongCurve(b, 'b.top', line([10, 0, 10], [20, 15, 10]))), 'OPEN_END');
  // Leaving the boundary along it, and dipping to touch it.
  assert.equal(code(() => splitFaceAlongCurve(b, 'b.top', bezier([[5, 0, 10], [15, 0, 10], [25, 30, 10]]))), 'TANGENT');
  assert.equal(code(() => splitFaceAlongCurve(b, 'b.top', bezier([[5, 30, 10], [20, -30, 10], [35, 30, 10]]))), 'TANGENT');
  // A cubic with a loop, from (10, 0) to (30, 0).
  assert.equal(code(() => splitFaceAlongCurve(b, 'b.top', bezier([[10, 0, 10], [40, 25, 10], [0, 25, 10], [30, 0, 10]]))), 'SELF_CROSSING');
  // One generator only opens a full turn along its seam.
  assert.equal(code(() => splitFaceAlongCurve(c, WALL, line([0, 5, 0], [0, 5, 10]))), 'NO_SPLIT');
  // Isoclines: a flat face along the pull or across it, a cylinder along the pull, a face facing one way.
  assert.equal(code(() => splitFaceAlongIsocline(b, 'b.side0', [1, 0, 0])), 'WALL');
  assert.equal(code(() => splitFaceAlongIsocline(b, 'b.top', [0, 0, 1])), 'NO_ISOCLINE');
  assert.equal(code(() => splitFaceAlongIsocline(c, WALL, [0, 0, 1])), 'WALL');
  assert.equal(code(() => splitFaceAlongIsocline(bumped(), 'n.surface0', [0, 0, 1])), 'NO_ISOCLINE');
  // Inputs.
  assert.equal(code(() => splitFaceAlongCurve(b, 'b.nope', line([10, 0, 10], [25, 30, 10]))), 'NO_FACE');
  const cyl = revolveProfile({ id: 'r', profile: rect(0, 0, 10, 20), axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 });
  assert.equal(code(() => splitFaceAlongIsocline(cyl, 'r.side1', [1, 0, 0], { names: ['a', 'b'] })), 'AMBIGUOUS');
  assert.equal(code(() => splitFaceAlongIsocline(b, 'b.top', [0, 0, 0])), 'PULL');
  assert.equal(code(() => splitFaceAlongCurve(b, 'b.top', [])), 'CURVES');
  assert.equal(code(() => splitFaceAlongCurve(b, 'b.top', line([10, 0, 10], [25, 30, 10]), { names: ['one'] })), 'NAMES');
  assert.equal(code(() => splitFaceAlongCurve(b, 'b.top', line([10, 0, 10], [25, 30, 10]), { names: ['b.side0', 'x'] })), 'NAMES');
});

test('D149: the part feature split-face — curves or a pull, the face by name, its refusals mapped to the document\'s codes', () => {
  const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  const box = [{ id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] }, { id: 'b', kind: 'extrude', sketch: 's', height: 10 }];
  const crv = { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[10, 0, 10], [25, 30, 10]], weights: [1, 1] };
  const partCode = doc => { try { evaluateCadPart(doc); return 'ok'; } catch (e) { return e.code; } };
  const out = evaluateCadPart(D([...box, { id: 'p', kind: 'split-face', target: 'b', face: 'b.top', curves: [crv] }])).outputs;
  assert.deepEqual(out.map(o => o.brep.faces.map(f => f.name).filter(n => n.startsWith('b.top')).sort()), [['b.top#1', 'b.top#2']]);
  assert.equal(partCode(D([...box, { id: 'p', kind: 'split-face', target: 'b', face: 'b.nope', curves: [crv] }])), 'REFERENCE');
  assert.equal(partCode(D([...box, { id: 'p', kind: 'split-face', target: 'b', face: 'b.top', curves: [crv], pull: [0, 0, 1] }])), 'INPUT');
  assert.equal(partCode(D([...box, { id: 'p', kind: 'split-face', target: 'b', face: 'b.top' }])), 'INPUT');
  assert.equal(partCode(D([...box, { id: 'p', kind: 'split-face', target: 'b', face: 'b.top', curves: [{ ...crv, degree: 7 }] }])), 'INPUT');
  assert.equal(partCode(D([...box, { id: 'p', kind: 'split-face', target: 'b', face: 'b.top', curves: [crv], names: ['x'] }])), 'INPUT');
  assert.equal(partCode(D([...box, { id: 'p', kind: 'split-face', target: 'b', face: 'b.side0', pull: [1, 0, 0] }])), 'GEOMETRY');
});

test('D149: split-face works on open sheet bodies (planar sheet curve, cylindrical sheet isocline, and curved loft project-curve)', () => {
  const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });

  // 1. Planar open sheet split along a straight line
  const planarSheet = evaluateCadPart(D([
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'sh', kind: 'surface-extrude', sketch: 's1', distance: 20 },
  ])).outputs[0].brep;
  const f0 = planarSheet.faces[0].name;
  const origArea = faceIntegrals(planarSheet, f0).area;
  const splitPlanar = splitFaceAlongCurve(planarSheet, f0, line([0, 0, 10], [40, 0, 10]));
  assert.equal(splitPlanar.brep.bodies[0].kind, 'sheet');
  assert.equal(splitPlanar.brep.shells[0].closed, false);
  assert.equal(splitPlanar.brep.faces.length, planarSheet.faces.length + 1);
  assert.equal(checkBrep(splitPlanar.brep, { strict: true }).valid, true);
  const splitAreaSum = splitPlanar.pieces.reduce((s, p) => s + faceIntegrals(splitPlanar.brep, p.name).area, 0);
  near(splitAreaSum, origArea, 1e-8, 'planar sheet split preserves face area');

  // 2. Cylindrical open sheet split along isocline
  const cylSheet = evaluateCadPart(D([
    { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
    { id: 'sh', kind: 'surface-extrude', sketch: 's1', distance: 20 },
  ])).outputs[0].brep;
  const splitCyl = splitFaceAlongIsocline(cylSheet, cylSheet.faces[0].name, [1, 0, 0]);
  assert.equal(splitCyl.brep.bodies[0].kind, 'sheet');
  assert.equal(splitCyl.brep.shells[0].closed, false);
  assert.equal(splitCyl.brep.faces.length, cylSheet.faces.length + 1);
  assert.equal(checkBrep(splitCyl.brep, { strict: true }).valid, true);

  // 3. Curved lofted NURBS sheet -> project-curve -> split-face via evaluateCadPart
  const loftSplitOut = evaluateCadPart(D([
    { id: 's1', kind: 'sketch', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [-20, -15], max: [20, 15] },
    { id: 's2', kind: 'sketch', plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: 18 },
    { id: 'loft', kind: 'surface-loft', sections: ['s1', 's2'], smooth: true },
    { id: 'cutSk', kind: 'sketch', plane: { origin: [0, -40, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] }, profile: 'polygon', closed: false, points: [[-30, 15], [30, 15]] },
    { id: 'pc', kind: 'project-curve', target: 'loft', faces: ['loft.face0_0'], sketch: 'cutSk', mode: 'along-direction', direction: [0, 1, 0] },
    { id: 'sp', kind: 'split-face', target: 'loft', face: 'loft.face0_0', projectedCurve: 'pc' },
  ])).outputs[0].brep;
  assert.equal(loftSplitOut.bodies[0].kind, 'sheet');
  assert.equal(loftSplitOut.shells[0].closed, false);
  assert.equal(loftSplitOut.faces.length, 5);
  assert.equal(checkBrep(loftSplitOut, { strict: true }).valid, true);

  // 4. Truly off-surface curve (> 1 mm off) on curved loft sheet still refuses OFF_SURFACE
  const loftBrep = evaluateCadPart(D([
    { id: 's1', kind: 'sketch', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [-20, -15], max: [20, 15] },
    { id: 's2', kind: 'sketch', plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: 18 },
    { id: 'loft', kind: 'surface-loft', sections: ['s1', 's2'], smooth: true },
  ])).outputs[0].brep;
  assert.equal(code(() => splitFaceAlongCurve(loftBrep, 'loft.face0_0', line([-20, -25, 15], [20, -25, 15]))), 'OFF_SURFACE');
});

test('#5209: surfaceIsoclines preserves regular domain-boundary parting lines (hemisphere equator & half-cylinder edges) without emitting poles', () => {
  const R = 50;
  // 4-quarter rational quadratic circle control weights & directions in XY
  const azPts = Array.from({ length: 9 }, (_, k) => {
    const a = (k * Math.PI) / 4;
    const s = k % 2 ? 1 / W : 1;
    return [Math.cos(a) * s, Math.sin(a) * s];
  });
  const azW = Array.from({ length: 9 }, (_, k) => (k % 2 ? W : 1));
  const azKnots = [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1];

  // 1. NURBS upper hemisphere: v = 0 is regular equator (z = 0, r = 50), v = 1 is north pole (z = 50, r = 0)
  const hemiMer = [[R, 0], [R, R], [0, R]];
  const hemiW = [1, W, 1];
  const hemi = {
    kind: 'surface',
    id: 'hemi_5209',
    degreeU: 2,
    degreeV: 2,
    knotsU: azKnots,
    knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints: azPts.map(([cx, cy]) => hemiMer.map(([rho, z]) => [cx * rho, cy * rho, z])),
    weights: azW.map(wu => hemiW.map(wv => wu * wv)),
  };

  for (const pull of [[0, 0, 1], [0, 0, -1]]) {
    const lines = surfaceIsoclines(hemi, pull);
    assert.equal(lines.length, 1, `hemisphere pull ${pull} must emit exactly 1 equator parting line (no pole curve)`);
    assert.equal(lines[0].closed, false);
    assert.ok(lines[0].uv.length >= 16);
    assert.equal(lines[0].uv[0][0], 0);
    assert.equal(lines[0].uv[lines[0].uv.length - 1][0], 1);
    for (const [u, v] of lines[0].uv) {
      assert.equal(v, 0, 'hemisphere parting line must lie along regular boundary v = 0');
      const d1 = surfaceD1Near(hemi, u, v, [0, 1], [0, 1]);
      assert.ok(Math.abs(Math.hypot(d1.point[0], d1.point[1]) - R) < 1e-9 && Math.abs(d1.point[2]) < 1e-12);
      const nx = d1.du[1] * d1.dv[2] - d1.du[2] * d1.dv[1];
      const ny = d1.du[2] * d1.dv[0] - d1.du[0] * d1.dv[2];
      const nz = d1.du[0] * d1.dv[1] - d1.du[1] * d1.dv[0];
      const nl = Math.hypot(nx, ny, nz);
      assert.ok(nl > 1, 'equator boundary is non-singular (|du x dv| > 0)');
      assert.ok(Math.abs((nz * pull[2]) / nl) < 1e-12);
    }
  }

  // 2. Extruded NURBS half-cylinder (y >= 0, u in [0, 1] over [0, pi], v in [0, 1] over z in [0, 40]):
  //    u = 0 (x = 50, y = 0, n = [1, 0, 0]) and u = 1 (x = -50, y = 0, n = [-1, 0, 0]) are both regular parting lines for pull = [0, ±1, 0].
  const halfPts = azPts.slice(0, 5);
  const halfW = azW.slice(0, 5);
  const halfCyl = {
    kind: 'surface',
    id: 'half_cyl_5209',
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: halfPts.map(([cx, cy]) => [[cx * R, cy * R, 0], [cx * R, cy * R, 40]]),
    weights: halfW.map(wu => [wu, wu]),
  };

  for (const pull of [[0, 1, 0], [0, -1, 0]]) {
    const lines = surfaceIsoclines(halfCyl, pull);
    assert.equal(lines.length, 2, `half-cylinder pull ${pull} must emit both u = 0 and u = 1 side parting lines`);
    const uCoords = lines.map(l => l.uv[0][0]).sort((a, b) => a - b);
    assert.deepEqual(uCoords, [0, 1]);
    for (const lineIso of lines) {
      assert.equal(lineIso.uv[0][1], 0);
      assert.equal(lineIso.uv[lineIso.uv.length - 1][1], 1);
      for (const [u, v] of lineIso.uv) {
        const d1 = surfaceD1Near(halfCyl, u, v, [0, 1], [0, 1]);
        assert.ok(Math.abs(d1.point[1]) < 1e-12);
        const nx = d1.du[1] * d1.dv[2] - d1.du[2] * d1.dv[1];
        const ny = d1.du[2] * d1.dv[0] - d1.du[0] * d1.dv[2];
        const nz = d1.du[0] * d1.dv[1] - d1.du[1] * d1.dv[0];
        const nl = Math.hypot(nx, ny, nz);
        assert.ok(Math.abs(ny / nl) < 1e-12);
      }
    }
  }
});

test('#5209: doubly-closed full torus (4 corners at one seam point), anti-aliased sin(8*pi*u) boundary field, and maxPoints guards', () => {
  // 1. Full torus (major R = 5000 mm, minor r = 1000 mm): all 4 UV corners meet at [6000, 0, 0] so corner diagonal === 0!
  const Rmaj = 5000, rMin = 1000;
  const azPts = Array.from({ length: 9 }, (_, k) => {
    const a = (k * Math.PI) / 4;
    const s = k % 2 ? 1 / W : 1;
    return [Math.cos(a) * s, Math.sin(a) * s];
  });
  const azW = Array.from({ length: 9 }, (_, k) => (k % 2 ? W : 1));
  const azKnots = [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1];
  const torus = {
    kind: 'surface',
    id: 'torus_5000',
    degreeU: 2,
    degreeV: 2,
    knotsU: azKnots,
    knotsV: azKnots,
    controlPoints: azPts.map(([cu, su]) =>
      azPts.map(([cv, sv]) => {
        const rhoCtrl = Rmaj + rMin * cv;
        const zCtrl = rMin * sv;
        return [cu * rhoCtrl, su * rhoCtrl, zCtrl];
      }),
    ),
    weights: azW.map(wu => azW.map(wv => wu * wv)),
  };
  // Verify all 4 corners collapse to the single 3D seam point [6000, 0, 0]
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const p = evaluateSurface(torus, u, v);
    assert.ok(Math.hypot(p[0] - 6000, p[1], p[2]) < 1e-9);
  }
  // Pull along Z -> parting lines at v = 0.25 (top crown rho = 5000, z = +1000) and v = 0.75 (bottom crown rho = 5000, z = -1000)
  // Wait: at v = 0.25 (b = pi/2), minor normal points +Z, so n·[0,0,1] = +1; n·[0,0,1] = 0 at outer equator v = 0,1 (rho = 6000, z = 0) and inner equator v = 0.5 (rho = 4000, z = 0)!
  const torusLines = surfaceIsoclines(torus, [0, 0, 1]);
  // Outer equator sits along BOTH regular periodic seam boundaries v = 0 and v = 1, plus inner equator at v = 0.5!
  assert.equal(torusLines.length, 3, `expected inner v=0.5 + outer v=0,1 seam parting curves on torus, got ${torusLines.length}`);
  for (const lineIso of torusLines) {
    for (const [u, v] of lineIso.uv) {
      const p = evaluateSurface(torus, u, v);
      assert.ok(Math.abs(p[2]) < 1e-4, `torus parting point z=${p[2]} must lie on z=0`);
      const rho = Math.hypot(p[0], p[1]);
      assert.ok(Math.abs(rho - 6000) < 1e-4 || Math.abs(rho - 4000) < 1e-4, `unexpected torus parting radius ${rho}`);
    }
  }

  // 2. Anti-aliasing test: scalar field f(u, v) = v - 0.15 * sin(8 * pi * u) vanishes at all 9 dyadic boundary points
  //    u = 0, 1/8, 2/8, ..., 1 on v = 0, yet crosses v = 0 transversely 9 times!
  const flatPatch = bil([0, 0, 0], [100, 0, 0], [0, 100, 0], [100, 100, 0]);
  const waveFn = (u, v) => v - 0.15 * Math.sin(8 * Math.PI * u);
  const waveContours = traceSurfaceScalarZero(flatPatch, waveFn, { grid: 64, tolerance: 1e-6 });
  assert.equal(waveContours.length, 4, `expected 4 positive-lobe arches over v >= 0, got ${waveContours.length}`);
  for (const arch of waveContours) {
    assert.equal(arch.closed, false);
    assert.ok(Math.abs(arch.uv[0][1]) < 1e-6 && Math.abs(arch.uv[arch.uv.length - 1][1]) < 1e-6, 'arch endpoints must land cleanly on v = 0');
    for (const [u, v] of arch.uv) {
      assert.ok(Math.abs(waveFn(u, v)) < 1e-5, `contour residual ${waveFn(u, v)} at (${u}, ${v})`);
    }
  }

  // 3. Admission guards on maxPoints and tolerance (Pillar 3) & fair multi-component point budgeting (Critic P1-1)
  for (const bad of [...makeNonFiniteValues(), 1, 2.5]) {
    assert.throws(() => surfaceIsoclines(TOP, [1, 0, 0], { maxPoints: bad }), RangeError);
  }
  assert.throws(() => surfaceIsoclines(TOP, [1, 0, 0], { tolerance: Infinity }), RangeError);
  const capped = surfaceIsoclines(torus, [0, 0, 1], { maxPoints: 12 });
  const totalPts = capped.reduce((sum, l) => sum + l.uv.length, 0);
  assert.equal(capped.length, 3, 'all 3 torus parting curves preserved under maxPoints: 12');
  assert.ok(totalPts <= 12 && totalPts >= 6, `expected totalPts in 6..12, got ${totalPts}`);

  const capped30 = surfaceIsoclines(torus, [0, 0, 1], { maxPoints: 30 });
  assert.equal(capped30.length, 3, 'all 3 torus parting curves (1 inner + 2 outer boundary runs) preserved under maxPoints: 30');
  assert.ok(capped30.every(l => l.uv.length >= 2));
  assert.ok(capped30.reduce((sum, l) => sum + l.uv.length, 0) <= 30);

  // Tilted pull d = [0.6, 0, 0.8] on rational tori (R = 50, r = 5) and (R = 5000, r = 500) must return all 4 domain curves
  // (1 inner parting loop + 3 domain branches of the outer parting loop crossing v = 0/1) without starving trailing branches!
  const makeTorus = (Rm, rm) => ({
    kind: 'surface',
    id: `torus_${Rm}_${rm}`,
    degreeU: 2,
    degreeV: 2,
    knotsU: azKnots,
    knotsV: azKnots,
    controlPoints: azPts.map(([cu, su]) => azPts.map(([cv, sv]) => [cu * (Rm + rm * cv), su * (Rm + rm * cv), rm * sv])),
    weights: azW.map(wu => azW.map(wv => wu * wv)),
  });
  const tiltedPull = [0.6, 0, 0.8];
  for (const [Rm, rm] of [[50, 5], [5000, 500]]) {
    const tSurf = makeTorus(Rm, rm);
    for (const opts of [{}, { tolerance: 1e-8, maxPoints: 20000 }]) {
      const branches = surfaceIsoclines(tSurf, tiltedPull, opts);
      assert.equal(branches.length, 4, `torus (${Rm}, ${rm}) tilted pull must emit all 4 domain curves, got ${branches.length}`);
      assert.ok(branches.every(b => b.uv.length >= 2));
      const sumPts = branches.reduce((sum, b) => sum + b.uv.length, 0);
      assert.ok(sumPts <= (opts.maxPoints ?? 20000), `sumPts ${sumPts} exceeded maxPoints`);
      for (const br of branches) {
        for (const [u, v] of br.uv) {
          const d1 = surfaceD1Near(tSurf, u, v, [0, 1], [0, 1]);
          const nx = d1.du[1] * d1.dv[2] - d1.du[2] * d1.dv[1];
          const ny = d1.du[2] * d1.dv[0] - d1.du[0] * d1.dv[2];
          const nz = d1.du[0] * d1.dv[1] - d1.du[1] * d1.dv[0];
          const nl = Math.hypot(nx, ny, nz);
          assert.ok(Math.abs((nx * 0.6 + nz * 0.8) / nl) < 1e-6);
        }
      }
    }
  }
});

test('#6031: splitFaceAlongCurve with custom names preserves relation=split lineage and visible parting seams on SubD hulls (plus nested re-split, SE(3) rotation, and miss refusal)', () => {
  const makeSubdBoxCage = (w, d, h) => {
    const x = w / 2, y = d / 2, z = h / 2;
    return {
      positions: [
        -x, -y, -z, x, -y, -z, x, y, -z, -x, y, -z,
        -x, -y, z, x, -y, z, x, y, z, -x, y, z,
      ],
      faces: [
        [0, 3, 2, 1], [4, 5, 6, 7],
        [0, 1, 5, 4], [2, 3, 7, 6],
        [0, 4, 7, 3], [1, 2, 6, 5],
      ],
    };
  };

  // 1. Exact #6031 Case 1 SubD hull (110x64x34 at [0,0,17], level=2) + projected S-curve split with custom names
  const baseEval = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'n0', kind: 'subd', cage: makeSubdBoxCage(110, 64, 34), steps: 2 },
      { id: 'n1', kind: 'translate', target: 'n0', offset: [0, 0, 17] },
    ],
  });
  const baseBrep = baseEval.outputs[0].brep;
  assert.equal(checkBrep(baseBrep, { strict: true }).valid, true);
  const baseFaceCount = baseBrep.faces.length;
  const baseVol = volume(baseBrep);
  const sCurve = {
    kind: 'curve',
    id: 's0',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[-60, 0, 16], [0, -20, 28], [60, 0, 16]],
    weights: [1, 1, 1],
  };

  // Unsplit SubD hull has 0 non-silhouette visible interior edge curves in top hidden-line view
  const baseHlr = projectBrepHiddenLines([baseBrep], { toward: [0, 0, 1], up: [1, 0, 0] });
  const baseEdgeCount = baseHlr.edges.filter(e => e.kind !== 'silhouette' && !e.tangent && e.pieces.some(p => p.visible)).length;
  assert.equal(baseEdgeCount, 0, `unsplit smooth SubD hull should have 0 visible interior edge lines, got ${baseEdgeCount}`);

  let cur = baseBrep;
  let splitCount = 0;
  for (let fi = 0; fi < baseBrep.faces.length; fi++) {
    const f = baseBrep.faces[fi];
    let proj;
    try {
      proj = projectCurvesOntoFaces({
        id: `p_${fi}`,
        brep: cur,
        faces: [f.name],
        curves: [sCurve],
        mode: 'along-direction',
        direction: [0, 0, 1],
      });
    } catch (err) {
      assert.ok(err instanceof ProjectCurveError);
      continue;
    }
    const res = splitFaceAlongCurve(cur, f.name, proj.curves, {
      id: `sp_${splitCount}`,
      names: [`${f.name}_a`, `${f.name}_b`],
    });
    cur = res.brep;
    splitCount++;
  }
  assert.ok(splitCount >= 8, `expected >= 8 intersected SubD faces to split, got ${splitCount}`);
  assert.equal(cur.faces.length, baseFaceCount + splitCount);
  assert.equal(checkBrep(cur, { strict: true }).valid, true);
  near(volume(cur), baseVol, 1e-6, 'SubD split-face preserves volume');

  // Lineage must record relation='split' for every custom-named split face (never deleted+generated)
  const splitEntries = (cur.lineage?.entries ?? []).filter(
    e => e.entityKind === 'face' && e.opKind === 'split-face' && e.relation === 'split',
  );
  assert.equal(splitEntries.length, splitCount, `expected ${splitCount} split-face relation='split' lineage entries, got ${splitEntries.length}`);
  assert.ok(splitEntries.every(e => e.sourceEntityIds.length === 1 && e.targetEntityIds.length === 2));

  // Hidden-line projection must emit visible split-seam edges along the S-curve (while keeping unsplit SubD seams hidden)
  const splitHlr = projectBrepHiddenLines([cur], { toward: [0, 0, 1], up: [1, 0, 0] });
  const visibleSplitEdges = splitHlr.edges.filter(e => e.kind !== 'silhouette' && !e.tangent && e.pieces.some(p => p.visible));
  assert.ok(visibleSplitEdges.length >= 4, `expected visible top split-seam edges along S-curve, got ${visibleSplitEdges.length}`);

  // STEP roundtrip preserves volume within <= 1e-6
  const rtSubd = importStep(exportStep(cur, { name: 'subd_split' }));
  assert.equal(checkBrep(rtSubd, { strict: true }).valid, true);
  near(volume(rtSubd), baseVol, 1e-6, 'SubD split-face STEP RT volume');

  // 2. Nested re-split on a planar face with custom names: both split seams remain visible via splitRoot inheritance
  const box = prism(rect(-20, -20, 20, 20), 0, 10, 'bx');
  const sp1 = splitFaceAlongCurve(box, 'bx.top', line([0, -20, 10], [0, 20, 10]), {
    id: 'sp1',
    names: ['top_left', 'top_right'],
  });
  const sp2 = splitFaceAlongCurve(sp1.brep, 'top_right', line([0, 0, 10], [20, 0, 10]), {
    id: 'sp2',
    names: ['top_tr', 'top_br'],
  });
  assert.equal(checkBrep(sp2.brep, { strict: true }).valid, true);
  const nestedSplits = (sp2.brep.lineage?.entries ?? []).filter(
    e => e.entityKind === 'face' && e.opKind === 'split-face' && e.relation === 'split',
  );
  assert.equal(nestedSplits.length, 2, 'nested re-split must preserve both split-face lineage entries');
  const boxHlr = projectBrepHiddenLines([sp2.brep], { toward: [0, 0, 1], up: [0, 1, 0] });
  const topVisibleEdges = boxHlr.edges.filter(e => e.kind !== 'silhouette' && !e.tangent && e.pieces.some(p => p.visible));
  // 7 split outer top edges + 3 interior nested split-seam edges (top_left|top_tr, top_left|top_br, top_tr|top_br) = 10
  assert.equal(topVisibleEdges.length, 10, `expected 7 outer + 3 nested split-seam visible edges, got ${topVisibleEdges.length}`);
  const visNames = new Set(topVisibleEdges.map(e => e.name));
  for (const seam of ['top_left|top_tr', 'top_br|top_left', 'top_br|top_tr']) {
    assert.ok(visNames.has(seam), `expected nested split seam ${seam} to be visible in HLR`);
  }

  // 3. SE(3) rotated & translated SubD hull + miss-all-faces refusal (zero silent no-op)
  const rotEval = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'r0', kind: 'subd', cage: makeSubdBoxCage(80, 50, 30), steps: 1 },
      { id: 'r1x', kind: 'rotate', target: 'r0', axis: 'x', angle: 20 },
      { id: 'r1', kind: 'rotate', target: 'r1x', axis: 'z', angle: 35 },
      { id: 'r2', kind: 'translate', target: 'r1', offset: [15, -12, 20] },
    ],
  });
  const rotBrep = rotEval.outputs[0].brep;
  const missCurve = {
    kind: 'curve',
    id: 'miss',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[-50, 200, 20], [50, 200, 20]],
    weights: [1, 1],
  };
  assert.throws(
    () => projectCurvesOntoFaces({
      id: 'pmiss',
      brep: rotBrep,
      faces: rotBrep.faces.map(f => f.name),
      curves: [missCurve],
      mode: 'along-direction',
      direction: [0, 0, 1],
    }),
    err => err instanceof ProjectCurveError && /\[PROJECT_CURVE_MISS\]/.test(err.message),
  );
  const hitCurve = {
    kind: 'curve',
    id: 'hit',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[-45, -12, 20], [15, -22, 28], [75, -12, 20]],
    weights: [1, 1, 1],
  };
  let rotCur = rotBrep;
  let rotSplits = 0;
  for (let fi = 0; fi < rotBrep.faces.length; fi++) {
    const f = rotBrep.faces[fi];
    let proj;
    try {
      proj = projectCurvesOntoFaces({
        id: `rp_${fi}`,
        brep: rotCur,
        faces: [f.name],
        curves: [hitCurve],
        mode: 'along-direction',
        direction: [0, 0, 1],
      });
    } catch {
      continue;
    }
    rotCur = splitFaceAlongCurve(rotCur, f.name, proj.curves, {
      id: `rsp_${rotSplits}`,
      names: [`${f.name}_a`, `${f.name}_b`],
    }).brep;
    rotSplits++;
  }
  assert.ok(rotSplits >= 4, `expected >= 4 rotated SubD faces split, got ${rotSplits}`);
  assert.equal(checkBrep(rotCur, { strict: true }).valid, true);
  near(volume(rotCur), volume(rotBrep), 1e-6, 'rotated SubD split-face preserves volume');
});
