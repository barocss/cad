import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, CadPartError, exportStep, importStep, massPropertiesOf, kernelDiagnosticOf, sewSolid, sewBreps, isSewError, unstitchSurfaceSheet, finishBrepEdges, brepSurfaceArea } from '../dist/index.js';
import { part, BarocssError } from '../dist/api/index.js';

const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const clamped = d => [...Array(d + 1).fill(0), ...Array(d + 1).fill(1)];
const S = (du, dv, controlPoints, weights = controlPoints.map(r => r.map(() => 1))) => ({ degreeU: du, degreeV: dv, knotsU: clamped(du), knotsV: clamped(dv), controlPoints, weights });
// A 10 mm cube's six faces, facing every which way (sewing turns them outward).
const CUBE = [
  S(1, 1, [[[0, 0, 0], [10, 0, 0]], [[0, 10, 0], [10, 10, 0]]]), S(1, 1, [[[0, 0, 10], [10, 0, 10]], [[0, 10, 10], [10, 10, 10]]]),
  S(1, 1, [[[0, 0, 0], [0, 0, 10]], [[10, 0, 0], [10, 0, 10]]]), S(1, 1, [[[0, 10, 0], [0, 10, 10]], [[10, 10, 0], [10, 10, 10]]]),
  S(1, 1, [[[0, 0, 0], [0, 0, 10]], [[0, 10, 0], [0, 10, 10]]]), S(1, 1, [[[10, 0, 0], [10, 0, 10]], [[10, 10, 0], [10, 10, 10]]]),
];

test('sew: six patches of a cube close into a 1000 mm³ solid', () => {
  const out = evaluateCadPart(D([{ id: 's', kind: 'sew', surfaces: CUBE }])).outputs[0];
  assert.equal(checkBrep(out.brep).issues.length, 0);
  assert.ok(Math.abs(massPropertiesOf(out).volume - 1000) < 1e-6);
  assert.equal(out.brep.faces.length, 6);
});

test('sew refuses four unmatched cap edges as GEOMETRY without mutating the authored patches', () => {
  const surfaces = structuredClone(CUBE).filter((_, i) => i !== 1), before = structuredClone(surfaces);
  assert.throws(() => evaluateCadPart(D([{ id: 's', kind: 'sew', surfaces }])), error => {
    assert.ok(error instanceof CadPartError && error.code === 'GEOMETRY');
    const d = kernelDiagnosticOf(error);
    assert.equal(d?.diagnosticCode, 'SEW_UNMATCHED_EDGES');
    assert.equal(d.measured, 4);
    assert.equal(d.limit, 0);
    assert.equal(d.unit, 'count');
    assert.equal(d.context.toleranceMM, 0.01);
    return true;
  });
  assert.deepEqual(surfaces, before);
});

test('sew: a domed lid on ruled walls keeps its exact curved surface (1000 + 200 mm³)', () => {
  const h = 3, top = [0, 1, 2].map(i => [0, 1, 2].map(j => [i * 5, j * 5, 10 + ((i === 1) + (j === 1)) * h]));
  const wall = ps => S(1, 2, [ps.map(p => [p[0], p[1], 0]), ps]);
  const surfaces = [S(2, 2, top), S(1, 1, [[[0, 0, 0], [0, 10, 0]], [[10, 0, 0], [10, 10, 0]]]), wall(top[0]), wall(top[2]), wall(top.map(r => r[0])), wall(top.map(r => r[2]))];
  const out = evaluateCadPart(D([{ id: 's', kind: 'sew', surfaces }])).outputs[0];
  assert.equal(out.representation, 'curved');
  assert.ok(Math.abs(massPropertiesOf(out).volume - 1200) < 1e-3, `${massPropertiesOf(out).volume}`);
});

test('sew: a cylinder from quarter walls and quarter discs (their centres poles) is π r² h', () => {
  const w = Math.SQRT1_2, r = 5, hgt = 8, surfaces = [];
  for (let q = 0; q < 4; q++) {
    const a = q * Math.PI / 2, rot = ([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
    const arc = [[r, 0], [r, r], [0, r]].map(rot);
    surfaces.push(S(2, 1, arc.map(([x, y]) => [[x, y, 0], [x, y, hgt]]), [[1, 1], [w, w], [1, 1]]));
    for (const z of [0, hgt]) surfaces.push(S(2, 1, arc.map(([x, y]) => [[0, 0, z], [x, y, z]]), [[1, 1], [w, w], [1, 1]]));
  }
  const out = evaluateCadPart(D([{ id: 's', kind: 'sew', surfaces }])).outputs[0];
  assert.equal(checkBrep(out.brep).issues.length, 0);
  assert.ok(Math.abs(massPropertiesOf(out).volume - Math.PI * r * r * hgt) < 0.05, `${massPropertiesOf(out).volume}`);
});

test('sew: an open set, a gap wider than the tolerance and bad input are refused', () => {
  const geometry = e => e instanceof CadPartError && e.code === 'GEOMETRY';
  assert.throws(() => evaluateCadPart(D([{ id: 's', kind: 'sew', surfaces: CUBE.slice(1) }])), e => geometry(e) && /do not close: 4 edges/.test(e.message));
  const gap = CUBE.map((s, k) => k === 1 ? { ...s, controlPoints: s.controlPoints.map(r => r.map(([x, y, z]) => [x, y, z + 0.5])) } : s);
  assert.throws(() => evaluateCadPart(D([{ id: 's', kind: 'sew', surfaces: gap }])), geometry);
  assert.ok(evaluateCadPart(D([{ id: 's', kind: 'sew', surfaces: gap, tolerance: 0.6 }])).outputs[0]);
  assert.throws(() => evaluateCadPart(D([{ id: 's', kind: 'sew', surfaces: [CUBE[0]] }])), e => e instanceof CadPartError && e.code === 'INPUT');
  assert.throws(() => evaluateCadPart(D([{ id: 's', kind: 'sew', surfaces: CUBE, tolerance: 0 }])), e => e instanceof CadPartError && e.code === 'INPUT');
});

test('Sew default tolerance uses model extent, not distance from the coordinate origin', () => {
  const gapMM = 0.02;
  for (const offsetX of [0, 1000, -1000]) {
    const surfaces = gap => CUBE.map((s, face) => ({ ...s,
      controlPoints: s.controlPoints.map(row => row.map(([x, y, z]) => [x + offsetX, y, z + (face === 1 ? gap : 0)])),
    }));
    const authored = surfaces(gapMM), before = structuredClone(authored);
    const sew = (input, tolerance) => evaluateCadPart(D([{ id: 's', kind: 'sew', surfaces: input,
      ...(tolerance === undefined ? {} : { tolerance }),
    }])).outputs[0];
    const exact = sew(surfaces(0));
    const check = checkBrep(exact.brep, { strict: true });
    assert.ok(check.valid, check.issues.join('; '));
    assert.equal(exact.brep.faces.length, 6);
    assert.ok(Math.abs(massPropertiesOf(exact).volume - 1000) < 1e-6);
    assert.throws(() => sew(authored), error => {
      const diagnostic = kernelDiagnosticOf(error);
      return error instanceof CadPartError && error.code === 'GEOMETRY'
        && diagnostic?.diagnosticCode === 'SEW_UNMATCHED_EDGES'
        && diagnostic.measured === 8 && diagnostic.unit === 'count'
        && Math.abs(diagnostic.context.toleranceMM - 0.01002) < 1e-12;
    }, `implicit sewing should refuse the same ${gapMM} mm gap at X=${offsetX}`);
    const approximate = sew(authored, 0.03);
    assert.equal(approximate.brep.edges[0].tolerance, 0.03, 'an explicit mm tolerance still admits the gap');
    assert.ok(Math.abs(approximate.brep.faces[1].surface.controlPoints[0][0][2] - (10 + gapMM)) < 1e-12,
      'an approximate join does not rewrite the separated surface');
    assert.deepEqual(authored, before);
  }
});

test('raw Sew rejects a non-finite weld distance before testing geometry', () => {
  const surfaces = CUBE.map((s, i) => ({ ...s, kind: 'surface', id: `s${i}` }));
  const before = structuredClone(surfaces);
  for (const tolerance of [Infinity, -Infinity, NaN, 0]) {
    assert.throws(() => sewSolid({ surfaces, tolerance }), error => isSewError(error)
      && error.code === 'SEW' && /finite positive distance in mm/.test(error.message));
  }
  assert.deepEqual(surfaces, before);
});

const shiftedLid = (dx, dz) => CUBE.map((s, index) => index !== 1 ? structuredClone(s) : { ...structuredClone(s),
  controlPoints: s.controlPoints.map(row => row.map(([x, y, z]) => [x + dx, y, z + dz])),
});
const linearSew = (surfaces, tolerance) => evaluateCadPart(D([{ id: 's', kind: 'sew', surfaces, tolerance }])).outputs[0];

test('natural-line Sew: exact points remain exact; a resolved positive gap remains approximate', () => {
  // Exact dyadic 3–4–5 triangle; no dependency on the kernel distance/evaluator for the oracle.
  const mm = 1 / 1024, gap = 5 * mm, tolerance = gap + 1e-5;
  const exact = linearSew(CUBE, tolerance);
  const exactReport = checkBrep(exact.brep, { strict: true });
  assert.equal(exactReport.valid, true, exactReport.issues.join('; '));
  assert.ok(exactReport.maximumEdgeSurfaceGap < 1e-12 && exactReport.maximumVertexGap < 1e-12);
  assert.ok(Math.abs(massPropertiesOf(exact).volume - 1000) < 1e-6);
  assert.equal(importStep(exportStep(exact)).faces.length, 6);
  const surfaces = shiftedLid(3 * mm, 4 * mm), before = structuredClone(surfaces);
  const approximate = linearSew(surfaces, tolerance);
  const report = checkBrep(approximate.brep, { strict: true });
  assert.equal(report.valid, true, report.issues.join('; '));
  assert.ok(Math.abs(Math.max(report.maximumEdgeSurfaceGap, report.maximumVertexGap) - gap) < 1e-9);
  assert.deepEqual(approximate.brep.faces[1].surface.controlPoints, before[1].controlPoints);
  assert.deepEqual(surfaces, before);
});

test('natural-line Sew: an uncertainty interval that crosses the mm budget refuses, distinct from a resolved gap', () => {
  const mm = 1 / 1024, gap = 5 * mm;
  const surfaces = shiftedLid(3 * mm, 4 * mm), before = structuredClone(surfaces);
  const indeterminate = threshold => error => {
    assert.ok(error instanceof CadPartError && error.code === 'GEOMETRY');
    const d = kernelDiagnosticOf(error);
    assert.equal(d?.diagnosticCode, 'SEW_INDETERMINATE_CORNER');
    assert.equal(d.unit, 'mm');
    assert.equal(d.limit, threshold);
    assert.equal(d.context.classification, 'indeterminate');
    assert.equal(d.context.boundary, 'natural-linear-corner');
    assert.ok(d.context.gapLowerMM < threshold && threshold < d.context.gapUpperMM);
    assert.ok(Math.abs(d.measured - threshold) <= 2 * Number.EPSILON * threshold);
    return true;
  };
  for (const ordered of [surfaces, [...surfaces].reverse()]) {
    const snapshot = structuredClone(ordered);
    for (const threshold of [gap * (1 - Number.EPSILON), gap, gap * (1 + Number.EPSILON)]) {
      assert.throws(() => linearSew(ordered, threshold), indeterminate(threshold));
    }
    assert.deepEqual(ordered, snapshot);
  }
  assert.throws(() => linearSew(surfaces, gap - 1e-5),
    error => kernelDiagnosticOf(error)?.diagnosticCode === 'SEW_UNMATCHED_EDGES');
  assert.deepEqual(surfaces, before);
  // 0.5/0.5 mm shift: mathematical sqrt(1/2) lies between binary64 values. The old
  // matcher could silently produce a shell for the rounded-up value; it must refuse.
  const diagonal = shiftedLid(0.5, 0.5), saved = structuredClone(diagonal), rounded = Math.SQRT1_2;
  assert.throws(() => linearSew(diagonal, rounded), indeterminate(rounded));
  assert.deepEqual(diagonal, saved);
});

test('natural-line Sew: authored trimmed-face input is unsupported, not an uncertain full-domain match', () => {
  const surfaces = shiftedLid(0, 0);
  surfaces[1].trims = [];
  const before = structuredClone(surfaces), p = part('source'), doc = p.doc;
  assert.throws(() => p.sew(surfaces, { tol: 0.01 }),
    error => error instanceof BarocssError && error.code === 'VALUE' && error.where === 'facade'
      && kernelDiagnosticOf(error)?.diagnosticCode !== 'SEW_INDETERMINATE_CORNER');
  assert.deepEqual(surfaces, before);
  assert.deepEqual(p.doc, doc);
});

test('STEP refuses a measured Sew gap in either face order and permits coincident faces at the same tolerance', () => {
  const top = [0, 1, 2].map(i => [0, 1, 2].map(j => [40 + i * 5, j * 5, 10 + ((i === 1) + (j === 1)) * 3]));
  const roof = dz => S(2, 2, top.map(row => row.map(([x, y, z]) => [x, y, z + dz])));
  const wall = points => S(1, 2, [points.map(([x, y]) => [x, y, 0]), points]);
  const floor = S(1, 1, [[[40, 0, 0], [40, 10, 0]], [[50, 0, 0], [50, 10, 0]]]);
  const others = [floor, wall(top[0]), wall(top[2]), wall(top.map(row => row[0])), wall(top.map(row => row[2]))];
  for (const first of [true, false]) for (const dz of [0, 0.02]) {
    const surfaces = first ? [roof(dz), ...others] : [...others, roof(dz)];
    const output = evaluateCadPart(D([{ id: 's', kind: 'sew', surfaces, tolerance: 0.021 }])).outputs[0];
    const check = checkBrep(output.brep, { strict: true });
    assert.ok(check.valid);
    assert.ok(Math.abs(check.maximumEdgeSurfaceGap - dz) < 1e-7);
    assert.ok(Math.abs(check.maximumVertexGap - (first ? dz : 0)) < 1e-7);
    if (dz) {
      assert.throws(() => exportStep(output), error => error.code === 'GEOMETRY'
        && /Sewn boundary gap is about 0\.02 mm/.test(error.message));
    } else {
      const imported = importStep(exportStep(output));
      assert.ok(checkBrep(imported, { strict: true }).valid);
      assert.equal(imported.bodies.length, 1);
      assert.equal(imported.faces.length, 6);
    }
  }
});

test('#5330: sewBreps(allowOpenShell: true) stitches adjacent open multi-patch sheets and open-sheet interior edges fillet cleanly (circular & G2)', () => {
  const doc = D([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
    { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
  ]);
  const box = evaluateCadPart(doc).outputs[0].brep;
  const allUn = unstitchSurfaceSheet({ brep: box });
  assert.equal(allUn.breps.length, 6);

  // 2 touching faces (bottom + front wall) sew into a strict-valid open multi-patch sheet (800 mm^2).
  const bottom = allUn.breps.find(b => b.faces[0].name?.endsWith('bottom'));
  const side0 = allUn.breps.find(b => b.faces[0].name?.endsWith('side0'));
  const top = allUn.breps.find(b => b.faces[0].name?.endsWith('top'));
  assert.ok(bottom && side0 && top);
  const openL = sewBreps({ id: 'open_l', breps: [bottom, side0], allowOpenShell: true });
  assert.equal(checkBrep(openL, { strict: true }).valid, true);
  assert.equal(openL.bodies[0].kind, 'sheet');
  assert.equal(openL.shells[0].closed, false);
  assert.ok(Math.abs(brepSurfaceArea(openL) - 800) < 1e-3);

  // 2 disjoint opposite faces (bottom & top) still refuse even with allowOpenShell: true.
  assert.throws(() => sewBreps({ id: 'disjoint', breps: [bottom, top], allowOpenShell: true }), isSewError);

  // 5-face open box shell: circular R=3 mm & G2 R=3 mm interior shared-edge fillet.
  const topFace = box.faces.find(f => f.name?.endsWith('top'));
  const shell5 = unstitchSurfaceSheet({ brep: box, faces: [topFace.name] }).breps.find(b => b.faces.length === 5);
  assert.ok(shell5);
  const vertEdges = shell5.edges.filter(e => {
    const p0 = shell5.vertices.find(v => v.id === e.vertices[0]).point;
    const p1 = shell5.vertices.find(v => v.id === e.vertices[1]).point;
    return Math.abs(p0[0] - p1[0]) < 1e-6 && Math.abs(p0[1] - p1[1]) < 1e-6 && Math.abs(Math.abs(p0[2] - p1[2]) - 20) < 1e-3;
  });
  assert.equal(vertEdges.length, 4);

  const fCirc = finishBrepEdges(shell5, [vertEdges[0].name], 3, 'fillet', 'open_circ');
  assert.equal(checkBrep(fCirc, { strict: true }).valid, true);
  assert.equal(fCirc.bodies[0].kind, 'sheet');
  assert.equal(fCirc.faces.length, 6);
  // Closed-form area: 2000 - 2*3*20 + (pi/2)*3*20 - (3^2 - pi*3^2/4) = 1972.31637...
  const expectedArea = 2000 - 120 + (Math.PI / 2) * 3 * 20 - (9 - (Math.PI * 9) / 4);
  assert.ok(Math.abs(brepSurfaceArea(fCirc) - expectedArea) < 1e-2, `area ${brepSurfaceArea(fCirc)} vs ${expectedArea}`);

  const fG2 = finishBrepEdges(shell5, [vertEdges[0].name], 3, 'fillet', 'open_g2', { continuity: 'g2' });
  assert.equal(checkBrep(fG2, { strict: true }).valid, true);
  assert.equal(fG2.bodies[0].kind, 'sheet');
  assert.equal(fG2.faces.length, 6);

  // Free boundary edge on open sheet must be refused cleanly.
  const freeTopEdge = shell5.edges.find(e => {
    const p0 = shell5.vertices.find(v => v.id === e.vertices[0]).point;
    const p1 = shell5.vertices.find(v => v.id === e.vertices[1]).point;
    return Math.abs(p0[2] - 20) < 1e-3 && Math.abs(p1[2] - 20) < 1e-3;
  });
  assert.ok(freeTopEdge);
  assert.throws(() => finishBrepEdges(shell5, [freeTopEdge.name], 3, 'fillet', 'open_free'), /free boundary edges cannot be filleted/);
  assert.throws(() => finishBrepEdges(shell5, [vertEdges[0].name], 3, 'chamfer', 'open_ch'), /open-surface chamfer is not supported/);
});
