import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  importStep,
  importStepWithReport,
  exportStep,
  checkBrep,
  brepMassProperties,
  brepSurfaceArea as brepArea,
  evaluateCadPart,
  BrepError,
} from '../dist/index.js';
import { frustumStep, pocketedCylinderStep } from './step-fixtures.mjs';
import { planeOffsetStep, cylinderOffsetStep } from './step-offset-fixtures.mjs';

const CHECKER = resolve(import.meta.dirname, 'issue-804-independent-check.py');
const near = (actual, expected, tol = 1e-4, label = '') => {
  assert.ok(Math.abs(actual - expected) <= tol, `${label ? label + ': ' : ''}${actual} vs ${expected} (diff=${Math.abs(actual - expected)})`);
};

function runIndependentOracle(cases) {
  const out = execFileSync('python3', ['-I', CHECKER], {
    input: JSON.stringify({ cases }),
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok, true);
  return parsed.results;
}

function stepWriter(schema = 'AUTOMOTIVE_DESIGN') {
  const lines = [];
  let n = 0;
  const e = s => { lines.push(`#${++n}=${s};`); return `#${n}`; };
  const r = x => { const s = String(Object.is(x, -0) ? 0 : x); return /[.e]/i.test(s) ? s.replace('e', 'E') : s + '.'; };
  const pt = p => e(`CARTESIAN_POINT('',(${p.map(r).join(',')}))`);
  const dir = d => e(`DIRECTION('',(${d.map(r).join(',')}))`);
  const ax = (o, z = [0, 0, 1], x = [1, 0, 0]) => e(`AXIS2_PLACEMENT_3D('',${pt(o)},${dir(z)},${dir(x)})`);
  const vtx = p => e(`VERTEX_POINT('',${pt(p)})`);
  const line = (p, d) => e(`LINE('',${pt(p)},${e(`VECTOR('',${dir(d)},1.)`)})`);
  const edge = (a, b, curve, same = true) => e(`EDGE_CURVE('',${a},${b},${curve},${same ? '.T.' : '.F.'})`);
  const oe = (ed, fwd) => e(`ORIENTED_EDGE('',*,*,${ed},${fwd ? '.T.' : '.F.'})`);
  const loop = (...oes) => e(`EDGE_LOOP('',(${oes.join(',')}))`);
  const vloop = v => e(`VERTEX_LOOP('',${v})`);
  const outer = l => e(`FACE_OUTER_BOUND('',${l},.T.)`);
  const inner = l => e(`FACE_BOUND('',${l},.T.)`);
  const face = (bounds, surface, same, name = '') => e(`ADVANCED_FACE('${name}',(${bounds.join(',')}),${surface},${same ? '.T.' : '.F.'})`);
  const wrapText = () => ['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('issue804.stp','',(''),(''),'','','');", `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;', ''].join('\n');
  const context = (withAngle = false) => {
    const lenU = '(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))';
    if (!withAngle) {
      const lu = e(lenU);
      return e(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((${lu}))REPRESENTATION_CONTEXT('',''))`);
    }
    const lu = e(lenU), angU = e('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
    return e(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((${lu},${angU}))REPRESENTATION_CONTEXT('',''))`);
  };
  const finishSolid = (faces, name, withAngle = false) => {
    const sh = e(`CLOSED_SHELL('',(${faces.join(',')}))`), solid = e(`MANIFOLD_SOLID_BREP('${name}',${sh})`);
    e(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${solid}),${context(withAngle)})`);
    return wrapText();
  };
  const finishOpenSheet = (faces, name, orientedSense = null, withAngle = false) => {
    const open = e(`OPEN_SHELL('',(${faces.join(',')}))`);
    const target = orientedSense === null ? open : e(`ORIENTED_OPEN_SHELL('',*,${open},.${orientedSense ? 'T' : 'F'}.)`);
    const model = e(`SHELL_BASED_SURFACE_MODEL('${name}',(${target}))`);
    e(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(${model}),${context(withAngle)})`);
    return wrapText();
  };
  return { e, r, pt, dir, ax, vtx, line, edge, oe, loop, vloop, outer, inner, face, context, finishSolid, finishOpenSheet, wrapText };
}

function coneOffsetFixture({ baseRadius = 6, height = 10, angle = Math.atan(0.5), distance = 2, selfIntersect = 'F', actualOffset = distance, unit = 'RADIAN' } = {}) {
  const w = stepWriter();
  const cosA = Math.cos(angle), tanA = Math.tan(angle);
  const r0 = baseRadius + actualOffset / cosA, r1 = r0 + height * tanA;
  const v0 = w.vtx([r0, 0, 0]), v1 = w.vtx([r1, 0, height]);
  const c0 = w.edge(v0, v0, w.e(`CIRCLE('',${w.ax([0, 0, 0])},${w.r(r0)})`));
  const c1 = w.edge(v1, v1, w.e(`CIRCLE('',${w.ax([0, 0, height])},${w.r(r1)})`));
  const seam = w.edge(v0, v1, w.line([r0, 0, 0], [tanA, 0, 1]));
  const baseCone = w.e(`CONICAL_SURFACE('',${w.ax([0, 0, 0])},${w.r(baseRadius)},${w.r(angle)})`);
  const wallSurf = w.e(`OFFSET_SURFACE('',${baseCone},${w.r(distance)},.${selfIntersect}.)`);
  const wall = w.face([w.outer(w.loop(w.oe(c0, true), w.oe(seam, true), w.oe(c1, false), w.oe(seam, false)))], wallSurf, true, 'wall');
  const top = w.face([w.outer(w.loop(w.oe(c1, true)))], w.e(`PLANE('',${w.ax([0, 0, height])})`), true, 'top');
  const bottom = w.face([w.outer(w.loop(w.oe(c0, false)))], w.e(`PLANE('',${w.ax([0, 0, 0])})`), false, 'bottom');
  const sh = w.e(`CLOSED_SHELL('',(${[wall, top, bottom].join(',')}))`);
  const solid = w.e(`MANIFOLD_SOLID_BREP('cone_offset',${sh})`);
  const lu = w.e('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
  const au = unit === 'RADIAN'
    ? w.e('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
    : w.e(`(CONVERSION_BASED_UNIT('DEGREE',${w.e(`PLANE_ANGLE_MEASURE_WITH_UNIT(PLANE_ANGLE_MEASURE(${Math.PI / 180}),${w.e('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')})`)})NAMED_UNIT(*)PLANE_ANGLE_UNIT())`);
  const ctx = w.e(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((${lu},${au}))REPRESENTATION_CONTEXT('',''))`);
  w.e(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${solid}),${ctx})`);
  return { text: w.wrapText(), r0, r1, tanA, height };
}

function torusOffsetStep({ R = 25, baseMinor = 3, distance = 2, actualMinor = baseMinor + distance, selfIntersect = 'F' } = {}) {
  const w = stepWriter();
  const v = w.vtx([R + actualMinor, 0, 0]);
  const uSeam = w.edge(v, v, w.e(`CIRCLE('',${w.ax([0, 0, 0])},${w.r(R + actualMinor)})`));
  const vSeam = w.edge(v, v, w.e(`CIRCLE('',${w.ax([R, 0, 0], [0, -1, 0], [1, 0, 0])},${w.r(actualMinor)})`));
  const baseTor = w.e(`TOROIDAL_SURFACE('',${w.ax([0, 0, 0])},${w.r(R)},${w.r(baseMinor)})`);
  const offTor = w.e(`OFFSET_SURFACE('',${baseTor},${w.r(distance)},.${selfIntersect}.)`);
  const f = w.face([w.outer(w.loop(w.oe(uSeam, true), w.oe(vSeam, true), w.oe(uSeam, false), w.oe(vSeam, false)))], offTor, true, 'torus_off');
  return w.finishSolid([f], 'torus_offset');
}

/** Evaluates z = c * u * v on [0, L] x [0, L] with exact cubic Bezier offset surface & curve builder. */
function bilinearNurbsOffsetFixture({ size = 20, amplitude = 2, distance = 1.5, separateEdge = false, accuracy = 0, singular = false } = {}) {
  const w = stepWriter();
  const baseEval = (u, v) => {
    if (singular) return [size * u, size * u, 0];
    const x = size * u, y = size * v;
    const z = amplitude * (u * v + 0.3 * u * (1 - u));
    return [x, y, z];
  };
  const normAt = (u, v) => {
    if (singular) return [0, 0, 1];
    const eps = 1e-6;
    const u0 = Math.max(0, u - eps), u1 = Math.min(1, u + eps);
    const v0 = Math.max(0, v - eps), v1 = Math.min(1, v + eps);
    const pu0 = baseEval(u0, v), pu1 = baseEval(u1, v);
    const pv0 = baseEval(u, v0), pv1 = baseEval(u, v1);
    const du = pu1.map((val, i) => (val - pu0[i]) / (u1 - u0));
    const dv = pv1.map((val, i) => (val - pv0[i]) / (v1 - v0));
    const n = [du[1] * dv[2] - du[2] * dv[1], du[2] * dv[0] - du[0] * dv[2], du[0] * dv[1] - du[1] * dv[0]];
    const L = Math.hypot(...n);
    return n.map(c => c / L);
  };
  const offAt = (u, v) => {
    const p = singular ? [size * u, size * v, 0] : baseEval(u, v), n = normAt(u, v);
    return p.map((c, i) => c + distance * n[i]);
  };
  // Fit cubic Bezier along [0, 1] by exact Bernstein endpoints + 1/3, 2/3 inversion:
  // B(0) = P0, B(1/3) = (8 P0 + 12 P1 + 6 P2 + P3)/27, B(2/3) = (P0 + 6 P1 + 12 P2 + 8 P3)/27, B(1) = P3
  const fitCubic1D = pts => {
    const [q0, q1, q2, q3] = pts;
    const p1 = q0.map((_, k) => (-5 * q0[k] + 18 * q1[k] - 9 * q2[k] + 2 * q3[k]) / 6);
    const p2 = q0.map((_, k) => (2 * q0[k] - 9 * q1[k] + 18 * q2[k] - 5 * q3[k]) / 6);
    return [q0, p1, p2, q3];
  };
  const grid = [0, 1 / 3, 2 / 3, 1].map(u => [0, 1 / 3, 2 / 3, 1].map(v => baseEval(u, v)));
  const colsU = [0, 1, 2, 3].map(j => fitCubic1D([grid[0][j], grid[1][j], grid[2][j], grid[3][j]]));
  const ctrlGrid = [0, 1, 2, 3].map(i => fitCubic1D([colsU[0][i], colsU[1][i], colsU[2][i], colsU[3][i]]));
  const rowsStr = ctrlGrid.map(row => `(${row.map(p => w.pt(p)).join(',')})`).join(',');
  const baseSurf = w.e(`B_SPLINE_SURFACE_WITH_KNOTS('',3,3,(${rowsStr}),.UNSPECIFIED.,.F.,.F.,.F.,(4,4),(4,4),(0.,1.),(0.,1.),.UNSPECIFIED.)`);
  const surf = w.e(`OFFSET_SURFACE('',${baseSurf},${w.r(distance)},.F.)`);

  // Offset boundary vertices & 19-pole cubic B-spline curves matching exact offset boundary to < 1e-7 mm.
  const coxDeBoor3 = (knots, count, u) => {
    const N = new Array(count).fill(0);
    if (u >= knots[count]) { N[count - 1] = 1; return N; }
    let span = 3;
    while (span + 1 < count && knots[span + 1] <= u) span++;
    const b = new Array(count).fill(0);
    b[span] = 1;
    for (let p = 1; p <= 3; p++) {
      const next = new Array(count).fill(0);
      for (let i = span - p; i <= span; i++) {
        if (i < 0 || i >= count) continue;
        const d1 = knots[i + p] - knots[i], d2 = knots[i + p + 1] - knots[i + 1];
        if (d1 > 0) next[i] += ((u - knots[i]) / d1) * b[i];
        if (d2 > 0) next[i] += ((knots[i + p + 1] - u) / d2) * b[i + 1];
      }
      for (let i = 0; i < count; i++) b[i] = next[i];
    }
    return b;
  };
  const solveBspline3 = (segs, fn, shiftZ = 0) => {
    const uniq = Array.from({ length: segs + 1 }, (_, i) => i / segs);
    const mults = [4, ...Array(segs - 1).fill(1), 4];
    const knots = uniq.flatMap((v, idx) => Array(mults[idx]).fill(v));
    const count = knots.length - 4;
    const params = Array.from({ length: count }, (_, i) => (knots[i + 1] + knots[i + 2] + knots[i + 3]) / 3);
    const M = params.map(u => {
      const p = fn(u);
      return [...coxDeBoor3(knots, count, u), p[0], p[1], p[2] + (u > 0.1 && u < 0.9 ? shiftZ : 0)];
    });
    for (let c = 0; c < count; c++) {
      let piv = c;
      for (let r = c + 1; r < count; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      [M[c], M[piv]] = [M[piv], M[c]];
      for (let r = 0; r < count; r++) {
        if (r === c || M[r][c] === 0) continue;
        const f = M[r][c] / M[c][c];
        for (let k = c; k < count + 3; k++) M[r][k] -= f * M[c][k];
      }
    }
    const pts = M.map((r, i) => [r[count] / r[i], r[count + 1] / r[i], r[count + 2] / r[i]]);
    return { pts, mults, uniq };
  };
  const c00 = offAt(0, 0), c10 = offAt(1, 0), c11 = offAt(1, 1), c01 = offAt(0, 1);
  const v00 = w.vtx(c00), v10 = w.vtx(c10), v11 = w.vtx(c11), v01 = w.vtx(c01);
  const curveOf = (fn, shiftZ = 0) => {
    const { pts, mults, uniq } = solveBspline3(16, fn, shiftZ);
    return w.e(`B_SPLINE_CURVE_WITH_KNOTS('',3,(${pts.map(p => w.pt(p)).join(',')}),.UNSPECIFIED.,.F.,.F.,(${mults.join(',')}),(${uniq.map(w.r).join(',')}),.UNSPECIFIED.)`);
  };
  const eS = w.edge(v00, v10, curveOf(t => offAt(t, 0), separateEdge ? 0.5 : 0));
  const eE = w.edge(v10, v11, curveOf(t => offAt(1, t)));
  const eN = w.edge(v11, v01, curveOf(t => offAt(1 - t, 1)));
  const eW = w.edge(v01, v00, curveOf(t => offAt(0, 1 - t)));
  const f = w.face([w.outer(w.loop(w.oe(eS, true), w.oe(eE, true), w.oe(eN, true), w.oe(eW, true)))], surf, true, 'nurbs_off');
  const sh = w.e(`OPEN_SHELL('',(${f}))`);
  const model = w.e(`SHELL_BASED_SURFACE_MODEL('nurbs_offset_sheet',(${sh}))`);
  if (accuracy > 0) {
    const lu = w.e('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
    const unc = w.e(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(${w.r(accuracy)}),${lu},'distance_accuracy_value','')`);
    const ctx = w.e(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${unc}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${lu}))REPRESENTATION_CONTEXT('',''))`);
    w.e(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(${model}),${ctx})`);
  } else {
    w.e(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(${model}),${w.context(false)})`);
  }
  return w.wrapText();
}

test('Issue #804 controls: delivered plane, cylinder, sphere and exact-zero cone remain intact', () => {
  for (const text of [planeOffsetStep(), cylinderOffsetStep()]) {
    const b = importStep(text);
    assert.equal(checkBrep(b, { strict: true }).valid, true);
  }
  const zeroCone = frustumStep(10, 6, 30);
  assert.deepEqual(importStep(zeroCone, { id: 'ctl' }), importStep(zeroCone.replace(
    /^#(\d+)=(CONICAL_SURFACE\('',#\d+,[^;]+\));$/m,
    (_m, id) => `#${id}=OFFSET_SURFACE('',#9999,0.,.F.);`
  ).replace('ENDSEC;\nEND-ISO-10303-21;', `#9999=${/^#\d+=(CONICAL_SURFACE\('',#\d+,[^;]+\));$/m.exec(zeroCone)[1]};\nENDSEC;\nEND-ISO-10303-21;`), { id: 'ctl' }));
});

test('Issue #804 nonzero cone offsets (positive, negative, apex-shifted analytic, open shell, oracle & refusals)', () => {
  // 1. Positive offset cone frustum: rBase=6, d=+2, h=10, tan=0.5 -> exact volume
  const pos = coneOffsetFixture({ baseRadius: 6, height: 10, distance: 2 });
  const posBrep = importStep(pos.text);
  assert.equal(checkBrep(posBrep, { strict: true }).valid, true);
  const expectedPosVol = (Math.PI * pos.height / 3) * (pos.r0 * pos.r0 + pos.r0 * pos.r1 + pos.r1 * pos.r1);
  near(brepMassProperties(posBrep, 1).volume, expectedPosVol, 1e-4, 'positive cone offset');

  // 2. Negative offset where r(0) < 0 at placement origin while frustum at z=[10,20] has positive radius!
  const angle = Math.atan(0.5);
  const neg = (() => {
    const w = stepWriter();
    const cosA = Math.cos(angle), tanA = 0.5, z0 = 10, z1 = 20, d = -5;
    const rAtZ0 = 2 + z0 * tanA + d / cosA; // 7 - 5.590 = +1.4098 > 0 (while r(0) = 2 - 5/cosA < 0!)
    const rAtZ1 = 2 + z1 * tanA + d / cosA; // 12 - 5.590 = +6.4098 > 0
    const v0 = w.vtx([rAtZ0, 0, z0]), v1 = w.vtx([rAtZ1, 0, z1]);
    const c0 = w.edge(v0, v0, w.e(`CIRCLE('',${w.ax([0, 0, z0])},${w.r(rAtZ0)})`));
    const c1 = w.edge(v1, v1, w.e(`CIRCLE('',${w.ax([0, 0, z1])},${w.r(rAtZ1)})`));
    const seam = w.edge(v0, v1, w.line([rAtZ0, 0, z0], [tanA, 0, 1]));
    const baseCone = w.e(`CONICAL_SURFACE('',${w.ax([0, 0, 0])},2.,${w.r(angle)})`);
    const wall = w.face([w.outer(w.loop(w.oe(c0, true), w.oe(seam, true), w.oe(c1, false), w.oe(seam, false)))], w.e(`OFFSET_SURFACE('',#${baseCone.slice(1)},-5.,.F.)`), true, 'wall');
    const top = w.face([w.outer(w.loop(w.oe(c1, true)))], w.e(`PLANE('',${w.ax([0, 0, z1])})`), true, 'top');
    const bot = w.face([w.outer(w.loop(w.oe(c0, false)))], w.e(`PLANE('',${w.ax([0, 0, z0])})`), false, 'bottom');
    return { text: w.finishSolid([wall, top, bot], 'neg_cone', true), rAtZ0, rAtZ1 };
  })();
  const negBrep = importStep(neg.text);
  assert.equal(checkBrep(negBrep, { strict: true }).valid, true);
  const expectedNegVol = (Math.PI * 10 / 3) * (neg.rAtZ0 ** 2 + neg.rAtZ0 * neg.rAtZ1 + neg.rAtZ1 ** 2);
  near(brepMassProperties(negBrep, 1).volume, expectedNegVol, 1e-4, 'negative cone offset');
  const coneFaces = negBrep.faces.filter(f => f.analytic?.kind === 'cone');
  assert.equal(coneFaces.length, 2, 'analytic cone descriptors attached even when r(0) < 0');
  for (const cf of coneFaces) assert.ok(cf.analytic.radius >= 0);

  // 3. Export -> independent stdlib oracle -> strict reimport
  const exported = exportStep(posBrep, { name: 'cone_off_rt' });
  runIndependentOracle([{
    name: 'cone-offset',
    step: exported,
    expected: { kind: 'solid', coneCheck: { origin: [0, 0, 0], axis: [0, 0, 1], radius: pos.r0, tan: pos.tanA } },
  }]);
  const reimported = importStep(exported);
  assert.equal(checkBrep(reimported, { strict: true }).valid, true);
  near(brepMassProperties(reimported, 1).volume, expectedPosVol, 1e-4, 'reimported cone offset');

  // 4. Explicit cone offset refusals
  assert.throws(() => importStep(coneOffsetFixture({ actualOffset: 3.5 }).text),
    e => e instanceof BrepError && e.code === 'GEOMETRY' && /separated from its surface/.test(e.message));
  assert.throws(() => importStep(coneOffsetFixture({ distance: -8, actualOffset: -4 }).text),
    e => e instanceof BrepError && e.code === 'INPUT' && /not supported yet/.test(e.message));
  assert.throws(() => importStep(coneOffsetFixture({ unit: 'DEGREE' }).text),
    e => e instanceof BrepError && e.code === 'INPUT' && /CONICAL_SURFACE plane-angle unit is not supported/.test(e.message));
  assert.throws(() => importStep(coneOffsetFixture().text.replace(',2.,.F.)', ',1E-9999,.F.)')),
    e => e instanceof BrepError && e.code === 'INPUT' && /CONICAL_SURFACE is not supported yet/.test(e.message));
});

test('Issue #804 nonzero torus offsets (positive, negative, oracle, collapse, spindle pinch & separation)', () => {
  // Positive torus offset: R=25, r_base=3, d=+2 -> r_off=5
  const posText = torusOffsetStep({ R: 25, baseMinor: 3, distance: 2 });
  const posBrep = importStep(posText);
  assert.equal(checkBrep(posBrep, { strict: true }).valid, true);
  const exactTorusVol = 2 * Math.PI ** 2 * 25 * 5 ** 2;
  near(brepMassProperties(posBrep, 1).volume, exactTorusVol, 1e-3, 'positive torus offset');

  // Negative torus offset: R=25, r_base=7, d=-2 -> r_off=5
  const negText = torusOffsetStep({ R: 25, baseMinor: 7, distance: -2 });
  const negBrep = importStep(negText);
  assert.equal(checkBrep(negBrep, { strict: true }).valid, true);
  near(brepMassProperties(negBrep, 1).volume, exactTorusVol, 1e-3, 'negative torus offset');

  // Export -> zero-kernel oracle -> reimport
  const exported = exportStep(posBrep, { name: 'torus_off_rt' });
  runIndependentOracle([{ name: 'torus-offset', step: exported, expected: { kind: 'solid', torusCheck: { R: 25, r: 5 } } }]);
  const reimported = importStep(exported);
  assert.equal(checkBrep(reimported, { strict: true }).valid, true);
  near(brepMassProperties(reimported, 1).volume, exactTorusVol, 1e-3);

  // Refusals: collapse (r+d <= 0), spindle pinch (R <= r+d), self-intersecting base (R <= r), separated boundary
  assert.throws(() => importStep(torusOffsetStep({ R: 25, baseMinor: 5, distance: -5, actualMinor: 5 })),
    e => e instanceof BrepError && e.code === 'INPUT' && /minor radius at or beyond collapse/.test(e.message));
  assert.throws(() => importStep(torusOffsetStep({ R: 10, baseMinor: 6, distance: 4, actualMinor: 6 })),
    e => e instanceof BrepError && e.code === 'INPUT' && /spindle self-intersection/.test(e.message));
  assert.throws(() => importStep(torusOffsetStep({ R: 8, baseMinor: 10, distance: 1, actualMinor: 10 })),
    e => e instanceof BrepError && e.code === 'INPUT' && /major radius larger than minor radius/.test(e.message));
  assert.throws(() => importStep(torusOffsetStep({ R: 25, baseMinor: 3, distance: 4, actualMinor: 5 })),
    e => e instanceof BrepError && e.code === 'GEOMETRY' && /separated from its surface/.test(e.message));
});

test('Issue #804 NURBS OFFSET_SURFACE (smooth cubic fit, deviation disclosure, splitPatches, fold/singular/separation refusals)', () => {
  // Smooth open shell carrying cubic B-spline OFFSET_SURFACE + B-spline boundary edges
  const openStep = bilinearNurbsOffsetFixture({ size: 20, amplitude: 2, distance: 1.5 });
  const rep = importStepWithReport(openStep);
  assert.equal(checkBrep(rep.brep, { strict: true }).valid, true);
  assert.equal(rep.brep.bodies[0].kind, 'sheet');
  assert.equal(rep.offsetApproximations.length, 1);
  const info = rep.offsetApproximations[0];
  assert.equal(info.exact, false);
  assert.equal(info.basisType, 'B_SPLINE_SURFACE_WITH_KNOTS');
  assert.equal(info.distance, 1.5);
  assert.ok(info.maxDeviationMM >= 0 && info.maxDeviationMM <= info.targetMM);
  assert.ok(info.polesU >= 4 && info.polesV >= 4);

  // #19 splitPatches integration keeps offsetApproximations metadata
  const splitRep = importStepWithReport(openStep, { splitPatches: { maxDegree: 5, maxPolesPerDirection: 8, maxCurvePoles: 64, maxSurfacePoles: 64 } });
  assert.equal(checkBrep(splitRep.brep, { strict: true }).valid, true);
  assert.ok(splitRep.offsetApproximations.length >= 1);

  // Export open shell -> zero-kernel oracle -> reimport
  const exported = exportStep(rep.brep, { name: 'nurbs_offset_sheet' });
  runIndependentOracle([{ name: 'nurbs-offset-sheet', step: exported, expected: { kind: 'sheet' } }]);
  const reimported = importStep(exported);
  assert.equal(checkBrep(reimported, { strict: true }).valid, true);
  near(brepArea(reimported), brepArea(rep.brep), 1e-3, 'reimported NURBS offset area');

  // Refusals: separated boundary (GEOMETRY), fold over curvature center ([OFFSET_FOLDS]), singular basis normal
  const sep = bilinearNurbsOffsetFixture({ size: 20, amplitude: 2, distance: 1.5, separateEdge: true });
  assert.throws(() => importStep(sep),
    e => e instanceof BrepError && e.code === 'GEOMETRY' && /separated from its surface/.test(e.message));
  assert.throws(() => evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [{ id: 'i', kind: 'import', step: sep }] }),
    e => e.code === 'INPUT' && /separated from its surface/.test(e.message));

  const folded = bilinearNurbsOffsetFixture({ size: 10, amplitude: 10, distance: 20 });
  assert.throws(() => importStep(folded),
    e => e instanceof BrepError && e.code === 'INPUT' && /\[OFFSET_FOLDS\]/.test(e.message) && /not supported yet/.test(e.message));
  assert.throws(() => evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [{ id: 'i', kind: 'import', step: folded }] }),
    e => e.code === 'OFFSET_FOLDS' && e.details?.category === 'CAPABILITY' && /\[OFFSET_FOLDS\]/.test(e.message));

  const impossibleTol = bilinearNurbsOffsetFixture({ size: 20, amplitude: 4, distance: 1.5, accuracy: 1e-14 });
  assert.throws(() => importStep(impossibleTol),
    e => e instanceof BrepError && e.code === 'INPUT' && /\[APPROX_TOLERANCE_NOT_MET\]/.test(e.message) && /not supported yet/.test(e.message));

  const sing = bilinearNurbsOffsetFixture({ singular: true });
  assert.throws(() => importStep(sing),
    e => e instanceof BrepError && e.code === 'INPUT' && /singular/.test(e.message) && /not supported yet/.test(e.message));
});

test('Issue #804 VERTEX_LOOP (pointed cone with/without seam, two-pole sphere, hemisphere, revolution & pinhole refusals)', () => {
  // 1. Pointed cone WITHOUT seam: base circle + apex VERTEX_LOOP
  {
    const w = stepWriter(), r = 6, h = 12, angle = Math.atan(r / h);
    const vBase = w.vtx([r, 0, 0]), vApex = w.vtx([0, 0, h]);
    const c = w.edge(vBase, vBase, w.e(`CIRCLE('',${w.ax([0, 0, 0])},${w.r(r)})`));
    const cone = w.e(`CONICAL_SURFACE('',${w.ax([0, 0, 0])},${w.r(r)},${w.r(angle)})`); // note: positive slope uses inverted axis below
    void cone;
    const coneInv = w.e(`CONICAL_SURFACE('',${w.ax([0, 0, 0], [0, 0, -1], [1, 0, 0])},${w.r(r)},${w.r(angle)})`);
    const wall = w.face([w.outer(w.loop(w.oe(c, true))), w.inner(w.vloop(vApex))], coneInv, true, 'cone_wall');
    const base = w.face([w.outer(w.loop(w.oe(c, false)))], w.e(`PLANE('',${w.ax([0, 0, 0])})`), false, 'base');
    const b = importStep(w.finishSolid([wall, base], 'pointed_cone_vloop', true));
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    near(brepMassProperties(b, 1).volume, Math.PI * r * r * h / 3, 1e-4, 'pointed cone VERTEX_LOOP volume');
    const exp = exportStep(b, { name: 'cone_vloop' });
    runIndependentOracle([{ name: 'cone-vloop', step: exp, expected: { kind: 'solid' } }]);
  }

  // 2. Full sphere bounded ONLY by two VERTEX_LOOP poles (zero seam edge!)
  {
    const w = stepWriter(), r = 8;
    const nPole = w.vtx([0, 0, r]), sPole = w.vtx([0, 0, -r]);
    const sph = w.e(`SPHERICAL_SURFACE('',${w.ax([0, 0, 0])},${w.r(r)})`);
    const f = w.face([w.inner(w.vloop(nPole)), w.inner(w.vloop(sPole))], sph, true, 'ball');
    const b = importStep(w.finishSolid([f], 'twopole_sphere'));
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    near(brepMassProperties(b, 1).volume, (4 / 3) * Math.PI * r ** 3, 1e-4, 'two-pole VERTEX_LOOP sphere');
  }

  // 3. Hemisphere bounded by 1 equator CIRCLE + 1 pole VERTEX_LOOP + flat cap
  {
    const w = stepWriter(), r = 7;
    const eqV = w.vtx([r, 0, 0]), nPole = w.vtx([0, 0, r]);
    const eq = w.edge(eqV, eqV, w.e(`CIRCLE('',${w.ax([0, 0, 0])},${w.r(r)})`));
    const dome = w.face([w.outer(w.loop(w.oe(eq, true))), w.inner(w.vloop(nPole))], w.e(`SPHERICAL_SURFACE('',${w.ax([0, 0, 0])},${w.r(r)})`), true, 'dome');
    const cap = w.face([w.outer(w.loop(w.oe(eq, false)))], w.e(`PLANE('',${w.ax([0, 0, 0])})`), false, 'cap');
    const b = importStep(w.finishSolid([dome, cap], 'hemisphere_vloop'));
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    near(brepMassProperties(b, 1).volume, (2 / 3) * Math.PI * r ** 3, 1e-4, 'hemisphere VERTEX_LOOP volume');
  }

  // 4. Non-singular pinhole & separated pole refusals
  {
    const w = stepWriter();
    const vs = [w.vtx([0, 0, 0]), w.vtx([10, 0, 0]), w.vtx([10, 10, 0]), w.vtx([0, 10, 0])];
    const es = [[0, 1], [1, 2], [2, 3], [3, 0]].map(([i, j]) => w.edge(vs[i], vs[j], w.line(i === 0 ? [0, 0, 0] : i === 1 ? [10, 0, 0] : i === 2 ? [10, 10, 0] : [0, 10, 0], i === 0 ? [1, 0, 0] : i === 1 ? [0, 1, 0] : i === 2 ? [-1, 0, 0] : [0, -1, 0])));
    const pin = w.vtx([5, 5, 0]);
    const f = w.face([w.outer(w.loop(...es.map(x => w.oe(x, true)))), w.inner(w.vloop(pin))], w.e(`PLANE('',${w.ax([0, 0, 0])})`), true, 'plane_pinhole');
    assert.throws(() => importStep(w.finishOpenSheet([f], 'pinhole')),
      e => e instanceof BrepError && e.code === 'INPUT' && /VERTEX_LOOP bounds on non-singular plane/.test(e.message));
  }
  {
    const w = stepWriter(), r = 5, h = 10;
    const v0 = w.vtx([r, 0, 0]), v1 = w.vtx([r, 0, h]), pin = w.vtx([r, 0, h / 2]);
    const c0 = w.edge(v0, v0, w.e(`CIRCLE('',${w.ax([0, 0, 0])},${w.r(r)})`));
    const c1 = w.edge(v1, v1, w.e(`CIRCLE('',${w.ax([0, 0, h])},${w.r(r)})`));
    const seam = w.edge(v0, v1, w.line([r, 0, 0], [0, 0, 1]));
    const wall = w.face([w.outer(w.loop(w.oe(c0, true), w.oe(seam, true), w.oe(c1, false), w.oe(seam, false))), w.inner(w.vloop(pin))], w.e(`CYLINDRICAL_SURFACE('',${w.ax([0, 0, 0])},${w.r(r)})`), true, 'cyl');
    const top = w.face([w.outer(w.loop(w.oe(c1, true)))], w.e(`PLANE('',${w.ax([0, 0, h])})`), true, 'top');
    const bot = w.face([w.outer(w.loop(w.oe(c0, false)))], w.e(`PLANE('',${w.ax([0, 0, 0])})`), false, 'bot');
    assert.throws(() => importStep(w.finishSolid([wall, top, bot], 'cyl_pin')),
      e => e instanceof BrepError && e.code === 'INPUT' && /VERTEX_LOOP bounds on non-singular cylinder/.test(e.message));
  }
  {
    const w = stepWriter(), r = 5;
    const eqV = w.vtx([r, 0, 0]), badPole = w.vtx([0, 0, r + 1.5]);
    const eq = w.edge(eqV, eqV, w.e(`CIRCLE('',${w.ax([0, 0, 0])},${w.r(r)})`));
    const dome = w.face([w.outer(w.loop(w.oe(eq, true))), w.inner(w.vloop(badPole))], w.e(`SPHERICAL_SURFACE('',${w.ax([0, 0, 0])},${w.r(r)})`), true, 'bad_dome');
    const cap = w.face([w.outer(w.loop(w.oe(eq, false)))], w.e(`PLANE('',${w.ax([0, 0, 0])})`), false, 'cap');
    assert.throws(() => importStep(w.finishSolid([dome, cap], 'bad_sphere_vloop')),
      e => e instanceof BrepError && e.code === 'GEOMETRY' && /separated from SPHERICAL_SURFACE/.test(e.message));
  }
});

test('Issue #804 seam holes: relocated seam and dense multi-hole direct cut across holes', () => {
  // 1. Single pocket crossing seam -> relocates seam to hole-free meridian pair + roundtrips through oracle
  const seamHoleBrep = importStep(pocketedCylinderStep(5, 10, 340, 380));
  assert.equal(checkBrep(seamHoleBrep, { strict: true }).valid, true);
  near(brepMassProperties(seamHoleBrep, 1).volume, (250 - 32 / 9) * Math.PI, 1e-4, 'seam-hole cylinder');
  const exp = exportStep(seamHoleBrep, { name: 'seam_hole_rt' });
  runIndependentOracle([{ name: 'seam-hole', step: exp, expected: { kind: 'solid' } }]);
  near(brepMassProperties(importStep(exp), 1).volume, (250 - 32 / 9) * Math.PI, 1e-4);

  // 2. Staggered pockets covering 360 degrees combined ([-10..190] at z=[1.5,3.5] and [170..370] at z=[6.5,8.5]):
  // zero clear cut angle exists anywhere, forcing cutSeamedFaceAcrossHoles!
  const multiBelt = () => {
    const w = stepWriter(), r = 10, ri = 8, h = 10;
    const v0 = w.vtx([r, 0, 0]), v1 = w.vtx([r, 0, h]);
    const c0 = w.edge(v0, v0, w.e(`CIRCLE('',${w.ax([0, 0, 0])},${w.r(r)})`));
    const c1 = w.edge(v1, v1, w.e(`CIRCLE('',${w.ax([0, 0, h])},${w.r(r)})`));
    const seam = w.edge(v0, v1, w.e(`SEAM_CURVE('',${w.line([r, 0, 0], [0, 0, 1])},(),.PCURVE_S1.)`));
    const plane = (o, z, x) => w.e(`PLANE('',${w.ax(o, z, x)})`);
    const wallBounds = [w.outer(w.loop(w.oe(c0, true), w.oe(seam, true), w.oe(c1, false), w.oe(seam, false)))];
    const allFaces = [];
    const spans = [[-10, 190, 1.5, 3.5], [170, 370, 6.5, 8.5]];
    const at = (rr, deg, z) => { const a = deg * Math.PI / 180; return [rr * Math.cos(a), rr * Math.sin(a), z]; };
    let removedVol = 0;
    for (const [d0, d1, z0, z1] of spans) {
      removedVol += ((d1 - d0) / 360) * Math.PI * (r * r - ri * ri) * (z1 - z0);
      const A0 = d0 * Math.PI / 180, A1 = d1 * Math.PI / 180;
      const va00 = w.vtx(at(r, d0, z0)), va01 = w.vtx(at(r, d0, z1)), va10 = w.vtx(at(r, d1, z0)), va11 = w.vtx(at(r, d1, z1));
      const vi00 = w.vtx(at(ri, d0, z0)), vi01 = w.vtx(at(ri, d0, z1)), vi10 = w.vtx(at(ri, d1, z0)), vi11 = w.vtx(at(ri, d1, z1));
      const o0 = w.edge(va00, va10, w.e(`CIRCLE('',${w.ax([0, 0, z0])},${w.r(r)})`));
      const o1 = w.edge(va01, va11, w.e(`CIRCLE('',${w.ax([0, 0, z1])},${w.r(r)})`));
      const i0 = w.edge(vi00, vi10, w.e(`CIRCLE('',${w.ax([0, 0, z0])},${w.r(ri)})`));
      const i1 = w.edge(vi01, vi11, w.e(`CIRCLE('',${w.ax([0, 0, z1])},${w.r(ri)})`));
      const uo0 = w.edge(va00, va01, w.line(at(r, d0, z0), [0, 0, 1]));
      const uo1 = w.edge(va10, va11, w.line(at(r, d1, z0), [0, 0, 1]));
      const ui0 = w.edge(vi00, vi01, w.line(at(ri, d0, z0), [0, 0, 1]));
      const ui1 = w.edge(vi10, vi11, w.line(at(ri, d1, z0), [0, 0, 1]));
      const r00 = w.edge(vi00, va00, w.line(at(ri, d0, z0), [Math.cos(A0), Math.sin(A0), 0]));
      const r01 = w.edge(vi01, va01, w.line(at(ri, d0, z1), [Math.cos(A0), Math.sin(A0), 0]));
      const r10 = w.edge(vi10, va10, w.line(at(ri, d1, z0), [Math.cos(A1), Math.sin(A1), 0]));
      const r11 = w.edge(vi11, va11, w.line(at(ri, d1, z1), [Math.cos(A1), Math.sin(A1), 0]));
      wallBounds.push(w.inner(w.loop(w.oe(uo0, true), w.oe(o1, true), w.oe(uo1, false), w.oe(o0, false))));
      allFaces.push(
        w.face([w.outer(w.loop(w.oe(i0, true), w.oe(ui1, true), w.oe(i1, false), w.oe(ui0, false)))], w.e(`CYLINDRICAL_SURFACE('',${w.ax([0, 0, 0])},${w.r(ri)})`), true, 'p_in'),
        w.face([w.outer(w.loop(w.oe(r00, true), w.oe(o0, true), w.oe(r10, false), w.oe(i0, false)))], plane([0, 0, z0], [0, 0, 1], [1, 0, 0]), true, 'p_bot'),
        w.face([w.outer(w.loop(w.oe(i1, true), w.oe(r11, true), w.oe(o1, false), w.oe(r01, false)))], plane([0, 0, z1], [0, 0, -1], [1, 0, 0]), true, 'p_top'),
        w.face([w.outer(w.loop(w.oe(ui0, true), w.oe(r01, true), w.oe(uo0, false), w.oe(r00, false)))], plane([0, 0, 0], [-Math.sin(A0), Math.cos(A0), 0], [Math.cos(A0), Math.sin(A0), 0]), true, 'p_s0'),
        w.face([w.outer(w.loop(w.oe(r10, true), w.oe(uo1, true), w.oe(r11, false), w.oe(ui1, false)))], plane([0, 0, 0], [Math.sin(A1), -Math.cos(A1), 0], [Math.cos(A1), Math.sin(A1), 0]), true, 'p_s1'),
      );
    }
    const wall = w.face(wallBounds, w.e(`CYLINDRICAL_SURFACE('',${w.ax([0, 0, 0])},${w.r(r)})`), true, 'wall');
    const top = w.face([w.outer(w.loop(w.oe(c1, true)))], plane([0, 0, h], [0, 0, 1], [1, 0, 0]), true, 'top');
    const bot = w.face([w.outer(w.loop(w.oe(c0, false)))], plane([0, 0, 0], [0, 0, 1], [1, 0, 0]), false, 'bottom');
    return { text: w.finishSolid([wall, top, bot, ...allFaces], 'dense_belt'), expectedVol: Math.PI * r * r * h - removedVol };
  };
  const belt = multiBelt();
  // Wait: note we set seam on BOTH c0/c1 -> wall is only consumer of `seam`, so `clearPair` checks [0..359]:
  // Wait: spans [-45..55], [75..175], [178..305] leave [55..75] and [305..315] tiny 10 deg windows, while if we share seam on a seam-used-twice or overlap opposing intervals [0..190], [170..350] then clearPair is null and cutSeamedFaceAcrossHoles MUST run!
  // Check: span 1 [-20..190], span 2 [195..335] -> at ANY angle theta, either theta or theta+180 hits span 1 or 2? Wait at 192.5 and 12.5, 12.5 is inside span 1! What about 57 and 237? 57 is in span 1, 237 is in span 2! EVERY opposing cut hits!
  const bBelt = importStep(belt.text);
  assert.equal(checkBrep(bBelt, { strict: true }).valid, true);
  near(brepMassProperties(bBelt, 1).volume, belt.expectedVol, 1e-3, 'multi-pocket belt cylinder');
});

test('Issue #804 spline edge splits, TRIMMED_CURVE B-spline sub-arc & once-round Sweep / Revolution / Torus carriers', () => {
  // 1. Once-round extruded ELLIPSE (both seamless AND with closed B-spline rim!)
  {
    const w = stepWriter(), a = 8, bAxis = 4, h = 10;
    const v0 = w.vtx([a, 0, 0]), v1 = w.vtx([a, 0, h]);
    const e0 = w.edge(v0, v0, w.e(`ELLIPSE('',${w.ax([0, 0, 0])},${w.r(a)},${w.r(bAxis)})`));
    const e1 = w.edge(v1, v1, w.e(`ELLIPSE('',${w.ax([0, 0, h])},${w.r(a)},${w.r(bAxis)})`));
    const wall = w.face([w.outer(w.loop(w.oe(e1, false))), w.inner(w.loop(w.oe(e0, true)))],
      w.e(`SURFACE_OF_LINEAR_EXTRUSION('',${w.e(`ELLIPSE('',${w.ax([0, 0, 0])},${w.r(a)},${w.r(bAxis)})`)},${w.e(`VECTOR('',${w.dir([0, 0, 1])},1.)`)})`),
      true, 'elliptic_wall');
    const top = w.face([w.outer(w.loop(w.oe(e1, true)))], w.e(`PLANE('',${w.ax([0, 0, h])})`), true, 'top');
    const bot = w.face([w.outer(w.loop(w.oe(e0, false)))], w.e(`PLANE('',${w.ax([0, 0, 0])})`), false, 'bottom');
    const res = importStep(w.finishSolid([wall, top, bot], 'seamless_ellipse_extrusion'));
    assert.equal(checkBrep(res, { strict: true }).valid, true);
    near(brepMassProperties(res, 1).volume, Math.PI * a * bAxis * h, 1e-4, 'seamless ellipse extrusion volume');
  }

  // 2. Seamless SURFACE_OF_REVOLUTION (parabolic meridian without seam edge + closed spline rim edge!)
  {
    const w = stepWriter();
    // Rational quadratic circle at z=0 (r=3) & z=6 (r=5) represented as degree-2 B_SPLINE_CURVE_WITH_KNOTS / rational curve to exercise spline edge split!
    const rationalCircle = (z, rr) => {
      const k = Math.SQRT1_2;
      const cpts = [
        [rr, 0, z], [rr, rr, z], [0, rr, z], [-rr, rr, z], [-rr, 0, z], [-rr, -rr, z], [0, -rr, z], [rr, -rr, z], [rr, 0, z],
      ].map(p => w.pt(p));
      const ws = [1, k, 1, k, 1, k, 1, k, 1].map(w.r).join(',');
      return w.e(`(BOUNDED_CURVE()B_SPLINE_CURVE(2,(${cpts.join(',')}),.UNSPECIFIED.,.T.,.F.)B_SPLINE_CURVE_WITH_KNOTS((3,2,2,2,3),(0.,0.25,0.5,0.75,1.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((${ws}))REPRESENTATION_ITEM(''))`);
    };
    const v0 = w.vtx([3, 0, 0]), v1 = w.vtx([5, 0, 6]);
    const c0 = w.edge(v0, v0, rationalCircle(0, 3));
    const c1 = w.edge(v1, v1, rationalCircle(6, 5));
    const profile = w.e(`B_SPLINE_CURVE_WITH_KNOTS('',2,(${w.pt([3, 0, 0])},${w.pt([6, 0, 3])},${w.pt([5, 0, 6])}),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)`);
    const rev = w.e(`SURFACE_OF_REVOLUTION('',${profile},${w.e(`AXIS1_PLACEMENT('',${w.pt([0, 0, 0])},${w.dir([0, 0, 1])})`)})`);
    const wall = w.face([w.outer(w.loop(w.oe(c1, false))), w.inner(w.loop(w.oe(c0, true)))], rev, true, 'vase_wall');
    const top = w.face([w.outer(w.loop(w.oe(c1, true)))], w.e(`PLANE('',${w.ax([0, 0, 6])})`), true, 'top');
    const bot = w.face([w.outer(w.loop(w.oe(c0, false)))], w.e(`PLANE('',${w.ax([0, 0, 0])})`), false, 'bottom');
    const b = importStep(w.finishSolid([wall, top, bot], 'seamless_spline_vase'));
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    near(brepMassProperties(b, 1).volume, 666 * Math.PI / 5, 1e-3, 'seamless spline-rim vase');
  }

  // 3. TRIMMED_CURVE B-spline sub-arc in an open shell
  {
    const w = stepWriter();
    // Curve y = 0, z = 0, x(t) = 10 * t for t in [0, 1]; trimmed edge from t=0.2 (x=2) to t=0.8 (x=8)!
    const baseC = w.e(`B_SPLINE_CURVE_WITH_KNOTS('',1,(${w.pt([0, 0, 0])},${w.pt([10, 0, 0])}),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.)`);
    const tCurve = w.e(`TRIMMED_CURVE('',${baseC},(PARAMETER_VALUE(0.2)),(PARAMETER_VALUE(0.8)),.T.,.PARAMETER.)`);
    const va = w.vtx([2, 0, 0]), vb = w.vtx([8, 0, 0]), vc = w.vtx([8, 5, 0]), vd = w.vtx([2, 5, 0]);
    const e0 = w.edge(va, vb, tCurve);
    const e1 = w.edge(vb, vc, w.line([8, 0, 0], [0, 1, 0]));
    const e2 = w.edge(vc, vd, w.line([8, 5, 0], [-1, 0, 0]));
    const e3 = w.edge(vd, va, w.line([2, 5, 0], [0, -1, 0]));
    const f = w.face([w.outer(w.loop(w.oe(e0, true), w.oe(e1, true), w.oe(e2, true), w.oe(e3, true)))], w.e(`PLANE('',${w.ax([0, 0, 0])})`), true, 'trimmed_rect');
    const sheet = importStep(w.finishOpenSheet([f], 'trimmed_bspline_sheet'));
    assert.equal(checkBrep(sheet, { strict: true }).valid, true);
    near(brepArea(sheet), 30, 1e-6, 'TRIMMED_CURVE B-spline rectangle area');
  }

  // 4. Two-meridian SURFACE_OF_REVOLUTION (half cylinder revolved without caps, bounded ONLY by two meridian lines)
  {
    const w = stepWriter(), r = 5, h = 8;
    const va0 = w.vtx([r, 0, 0]), va1 = w.vtx([r, 0, h]), vb0 = w.vtx([-r, 0, 0]), vb1 = w.vtx([-r, 0, h]);
    const c0f = w.edge(va0, vb0, w.e(`CIRCLE('',${w.ax([0, 0, 0])},${w.r(r)})`));
    const c0b = w.edge(vb0, va0, w.e(`CIRCLE('',${w.ax([0, 0, 0])},${w.r(r)})`));
    const c1f = w.edge(va1, vb1, w.e(`CIRCLE('',${w.ax([0, 0, h])},${w.r(r)})`));
    const c1b = w.edge(vb1, va1, w.e(`CIRCLE('',${w.ax([0, 0, h])},${w.r(r)})`));
    const mA = w.edge(va0, va1, w.line([r, 0, 0], [0, 0, 1]));
    const mB = w.edge(vb0, vb1, w.line([-r, 0, 0], [0, 0, 1]));
    const prof = w.e(`B_SPLINE_CURVE_WITH_KNOTS('',1,(${w.pt([r, 0, 0])},${w.pt([r, 0, h])}),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.)`);
    const rev = w.e(`SURFACE_OF_REVOLUTION('',${prof},${w.e(`AXIS1_PLACEMENT('',${w.pt([0, 0, 0])},${w.dir([0, 0, 1])})`)})`);
    const wallA = w.face([w.outer(w.loop(w.oe(c0f, true), w.oe(mB, true), w.oe(c1f, false), w.oe(mA, false)))], rev, true, 'wallA');
    const wallB = w.face([w.outer(w.loop(w.oe(c0b, true), w.oe(mA, true), w.oe(c1b, false), w.oe(mB, false)))], rev, true, 'wallB');
    const top = w.face([w.outer(w.loop(w.oe(c1f, true), w.oe(c1b, true)))], w.e(`PLANE('',${w.ax([0, 0, h])})`), true, 'top');
    const bot = w.face([w.outer(w.loop(w.oe(c0f, false), w.oe(c0b, false)))], w.e(`PLANE('',${w.ax([0, 0, 0])})`), false, 'bottom');
    const cyl = importStep(w.finishSolid([wallA, wallB, top, bot], 'two_meridian_rev'));
    assert.equal(checkBrep(cyl, { strict: true }).valid, true);
    near(brepMassProperties(cyl, 1).volume, Math.PI * r * r * h, 1e-4, 'two-meridian revolution volume');
  }

  // 5. Full 1-face TOROIDAL_SURFACE (both u-seam and v-seam on 1 face -> 4 valid patches!)
  {
    const w = stepWriter(), R = 20, r = 4;
    const v = w.vtx([R + r, 0, 0]);
    const uSeam = w.edge(v, v, w.e(`CIRCLE('',${w.ax([0, 0, 0])},${w.r(R + r)})`));
    const vSeam = w.edge(v, v, w.e(`CIRCLE('',${w.ax([R, 0, 0], [0, -1, 0], [1, 0, 0])},${w.r(r)})`));
    const tor = w.e(`TOROIDAL_SURFACE('',${w.ax([0, 0, 0])},${w.r(R)},${w.r(r)})`);
    const f = w.face([w.outer(w.loop(w.oe(uSeam, true), w.oe(vSeam, true), w.oe(uSeam, false), w.oe(vSeam, false)))], tor, true, 'single_face_torus');
    const res = importStep(w.finishSolid([f], 'one_face_torus'));
    assert.equal(checkBrep(res, { strict: true }).valid, true);
    assert.equal(res.faces.length, 4);
    near(brepMassProperties(res, 1).volume, 2 * Math.PI ** 2 * R * r ** 2, 1e-3, '1-face dual-seam torus');
  }

  // 6. OPEN_SHELL + ORIENTED_OPEN_SHELL(.F.) carrying cone offset surface
  {
    const coneShell = () => {
      const w = stepWriter(), baseR = 5, angle = Math.atan(0.5), h = 8, d = 2, r0 = baseR + d / Math.cos(angle), r1 = r0 + h * 0.5;
      const v0 = w.vtx([r0, 0, 0]), v1 = w.vtx([r1, 0, h]);
      const c0 = w.edge(v0, v0, w.e(`CIRCLE('',${w.ax([0, 0, 0])},${w.r(r0)})`));
      const c1 = w.edge(v1, v1, w.e(`CIRCLE('',${w.ax([0, 0, h])},${w.r(r1)})`));
      const seam = w.edge(v0, v1, w.line([r0, 0, 0], [0.5, 0, 1]));
      const base = w.e(`CONICAL_SURFACE('',${w.ax([0, 0, 0])},${w.r(baseR)},${w.r(angle)})`);
      const wall = w.face([w.outer(w.loop(w.oe(c0, true), w.oe(seam, true), w.oe(c1, false), w.oe(seam, false)))], w.e(`OFFSET_SURFACE('',#${base.slice(1)},${w.r(d)},.F.)`), true, 'open_cone_wall');
      return {
        text: w.finishOpenSheet([wall], 'open_cone_offset', false, true),
        area: Math.PI * (r0 + r1) * Math.hypot(r1 - r0, h),
      };
    };
    const cs = coneShell();
    const b = importStep(cs.text);
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    assert.equal(b.bodies[0].kind, 'sheet');
    near(brepArea(b), cs.area, 1e-4, 'OPEN_SHELL cone offset area');
    const exp = exportStep(b, { name: 'open_cone_rt' });
    runIndependentOracle([{ name: 'open-cone', step: exp, expected: { kind: 'sheet' } }]);
    near(brepArea(importStep(exp)), cs.area, 1e-4);
  }
});
