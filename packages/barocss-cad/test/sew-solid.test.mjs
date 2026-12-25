import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, CadPartError, exportStep, importStep, massPropertiesOf, brepMassProperties, kernelDiagnosticOf, sewSolid, sewBreps, isSewError, unstitchSurfaceSheet, finishBrepEdges, brepSurfaceArea } from '../dist/index.js';
import { assignBrepEdgeNames } from '../dist/brep/edge-names.js';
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

test('#5446: mutual trim + patch + sew solid assigns canonical faceA|faceB edge names and fillets cleanly (all 12 edges, single edge by name/id, chamfer, parametric rebuild)', () => {
  const buildTrimmedSewn = (widthX) => {
    const halfX = widthX / 2;
    const sk2 = {
      id: 'sk2',
      kind: 'sketch',
      plane: { origin: [0, 30, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      profile: 'polygon',
      closed: false,
      points: [[-halfX - 10, 21.9], [halfX + 10, 21.9]],
    };
    const base = [
      { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [-halfX, -20], max: [halfX, 20] },
      { id: 's1', kind: 'surface-extrude', sketch: 'sk1', distance: 30 },
      sk2,
      { id: 's2', kind: 'surface-extrude', sketch: 'sk2', distance: 60 },
      { id: 't1', kind: 'trim-surface', target: 's1', tool: { kind: 'target', target: 's2' }, keep: 'positive' },
      { id: 't2', kind: 'trim-surface', target: 's2', tool: { kind: 'target', target: 's1' }, keep: 'inside' },
    ];
    const pre = evaluateCadPart(D(base));
    const t1 = pre.outputs.find(o => o.id === 't1').brep;
    const botEdges = t1.edges
      .filter(e => Math.abs(e.curve.controlPoints[0][2]) < 1e-3 && Math.abs(e.curve.controlPoints.at(-1)[2]) < 1e-3)
      .map(e => e.name);
    assert.equal(botEdges.length, 4);
    return [
      ...base,
      { id: 'pbot', kind: 'surface-patch', sides: [{ target: 't1', edges: botEdges }], continuity: 'C0' },
      { id: 'st', kind: 'sew', targets: ['t1', 't2', 'pbot'] },
    ];
  };

  const features40 = buildTrimmedSewn(40);
  const st40 = evaluateCadPart(D(features40)).outputs.find(o => o.id === 'st').brep;
  assert.equal(checkBrep(st40, { strict: true }).valid, true);
  assert.equal(st40.bodies.length, 1);
  assert.equal(st40.shells.length, 1);
  assert.equal(st40.faces.length, 6);
  assert.equal(st40.edges.length, 12);
  assert.equal(st40.vertices.length, 8);
  assert.ok(Math.abs(brepMassProperties(st40, 1).volume - 35040) < 1e-4);
  assert.ok(Math.abs(brepSurfaceArea(st40) - 6704) < 1e-4);

  // Every sewn edge must have a unique canonical faceA|faceB name (never undefined).
  const names40 = st40.edges.map(e => e.name);
  assert.ok(names40.every(n => typeof n === 'string' && n.includes('|')), `expected canonical faceA|faceB names, got ${JSON.stringify(names40)}`);
  assert.equal(new Set(names40).size, 12);

  // 1. All 12 sharp edges filleted at R=2 mm: exact closed-form rounded cuboid volume.
  const r = 2;
  const fAll = evaluateCadPart(D([
    ...features40,
    { id: 'f_all', kind: 'fillet', target: 'st', edges: names40, radius: r },
  ])).outputs.find(o => o.id === 'f_all').brep;
  assert.equal(checkBrep(fAll, { strict: true }).valid, true);
  const expectedRoundedVol = 35040
    - (4 * (40 - 2 * r) + 4 * (40 - 2 * r) + 4 * (21.9 - 2 * r)) * r * r * (1 - Math.PI / 4)
    - 8 * (r * r * r - (Math.PI / 6) * r * r * r);
  const actualRoundedVol = brepMassProperties(fAll, 1).volume;
  assert.ok(Math.abs(actualRoundedVol - expectedRoundedVol) < 1e-1, `all-12 R2 vol ${actualRoundedVol} vs ${expectedRoundedVol}`);

  // 2. Single bottom-patch boundary edge filleted by canonical name AND by legacy edge id (st_e11).
  const bottomEdge = st40.edges.find(e => e.name.includes('pbot.face0'));
  assert.ok(bottomEdge);
  const expectedSingleFilletVol = 35040 - 40 * r * r * (1 - Math.PI / 4);
  for (const token of [bottomEdge.name, bottomEdge.id]) {
    const fOne = evaluateCadPart(D([
      ...features40,
      { id: 'f_one', kind: 'fillet', target: 'st', edges: [token], radius: r },
    ])).outputs.find(o => o.id === 'f_one').brep;
    assert.equal(checkBrep(fOne, { strict: true }).valid, true);
    const vOne = brepMassProperties(fOne, 1).volume;
    assert.ok(Math.abs(vOne - expectedSingleFilletVol) < 1e-2, `single fillet (${token}) vol ${vOne} vs ${expectedSingleFilletVol}`);
  }

  // 3. Single sewn edge chamfer 2 mm: closed-form volume 35040 - 40 * (2*2/2) = 34960.
  const cOne = evaluateCadPart(D([
    ...features40,
    { id: 'c_one', kind: 'chamfer', target: 'st', edges: [bottomEdge.name], distance: 2 },
  ])).outputs.find(o => o.id === 'c_one').brep;
  assert.equal(checkBrep(cOne, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(cOne, 1).volume - 34960) < 1e-2);

  // 4. Parametric width edit 40 -> 50 mm keeps canonical edge name stable and rebuilds cleanly.
  const features50 = buildTrimmedSewn(50);
  const f50 = evaluateCadPart(D([
    ...features50,
    { id: 'f_one', kind: 'fillet', target: 'st', edges: [bottomEdge.name], radius: r },
  ])).outputs.find(o => o.id === 'f_one').brep;
  assert.equal(checkBrep(f50, { strict: true }).valid, true);
  const st50 = evaluateCadPart(D(features50)).outputs.find(o => o.id === 'st').brep;
  const edgeLen50 = Math.hypot(
    st50.vertices.find(v => v.id === st50.edges.find(e => e.name === bottomEdge.name).vertices[1]).point[0]
      - st50.vertices.find(v => v.id === st50.edges.find(e => e.name === bottomEdge.name).vertices[0]).point[0],
    st50.vertices.find(v => v.id === st50.edges.find(e => e.name === bottomEdge.name).vertices[1]).point[1]
      - st50.vertices.find(v => v.id === st50.edges.find(e => e.name === bottomEdge.name).vertices[0]).point[1],
  );
  const expectedVol50 = 43800 - edgeLen50 * r * r * (1 - Math.PI / 4);
  assert.ok(Math.abs(brepMassProperties(f50, 1).volume - expectedVol50) < 1e-2);
});

test('#5446 adversarial (Pillars 1-5): non-convex L-shape sewn solid, multi-shell hollow sewn solid, sewSolid, and collision-safe assignBrepEdgeNames', () => {
  // 1. Non-convex L-shape surface extrude (area = 40*40 - 20*20 = 1200, H = 20 -> V = 24000) + top/bottom C0 patches -> sew -> fillet concave & convex edges.
  const lPts = [[0, 0], [40, 0], [40, 20], [20, 20], [20, 40], [0, 40]];
  const lPre = evaluateCadPart(D([
    { id: 'skL', kind: 'sketch', profile: 'polygon', points: lPts },
    { id: 'seL', kind: 'surface-extrude', sketch: 'skL', distance: 20 },
  ])).outputs[0].brep;
  const botL = lPre.edges.filter(e => Math.abs(e.curve.controlPoints[0][2]) < 1e-3 && Math.abs(e.curve.controlPoints.at(-1)[2]) < 1e-3).map(e => e.name);
  const topL = lPre.edges.filter(e => Math.abs(e.curve.controlPoints[0][2] - 20) < 1e-3 && Math.abs(e.curve.controlPoints.at(-1)[2] - 20) < 1e-3).map(e => e.name);
  const lFeatures = [
    { id: 'skL', kind: 'sketch', profile: 'polygon', points: lPts },
    { id: 'seL', kind: 'surface-extrude', sketch: 'skL', distance: 20 },
    { id: 'pbL', kind: 'surface-patch', sides: [{ target: 'seL', edges: botL }], continuity: 'C0' },
    { id: 'ptL', kind: 'surface-patch', sides: [{ target: 'seL', edges: topL }], continuity: 'C0' },
    { id: 'stL', kind: 'sew', targets: ['seL', 'pbL', 'ptL'] },
  ];
  const stL = evaluateCadPart(D(lFeatures)).outputs.find(o => o.id === 'stL').brep;
  assert.equal(checkBrep(stL, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(stL, 1).volume - 24000) < 1e-2);
  assert.ok(stL.edges.every(e => typeof e.name === 'string' && e.name.includes('|')));
  assert.equal(new Set(stL.edges.map(e => e.name)).size, stL.edges.length);

  // Fillet a horizontal sewn edge on the non-convex L-shape top cap (removes material: V < 24000).
  const topEdgeL = stL.edges.find(e => e.name.includes('ptL.face0'));
  assert.ok(topEdgeL);
  const fTopL = evaluateCadPart(D([
    ...lFeatures,
    { id: 'flL', kind: 'fillet', target: 'stL', edges: [topEdgeL.name], radius: 2 },
  ])).outputs.find(o => o.id === 'flL').brep;
  assert.equal(checkBrep(fTopL, { strict: true }).valid, true);
  assert.ok(brepMassProperties(fTopL, 1).volume < 24000 - 10);

  // 2. Multi-shell hollow sewn solid (outer 30x30x30 + inner cavity 10x10x10 -> 2 shells, 24 edges all uniquely named).
  const outerBox = evaluateCadPart(D([
    { id: 'sko', kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] },
    { id: 'bo', kind: 'extrude', sketch: 'sko', height: 30 },
  ])).outputs[0].brep;
  const innerBox = evaluateCadPart(D([
    { id: 'ski', kind: 'sketch', plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [-5, -5], max: [5, 5] },
    { id: 'bi', kind: 'extrude', sketch: 'ski', height: 10 },
  ])).outputs[0].brep;
  const hollow = sewBreps({
    id: 'hollow',
    breps: [...unstitchSurfaceSheet({ brep: outerBox }).breps, ...unstitchSurfaceSheet({ brep: innerBox }).breps],
  });
  assert.equal(checkBrep(hollow, { strict: true }).valid, true);
  assert.equal(hollow.shells.length, 2);
  assert.equal(hollow.edges.length, 24);
  assert.ok(hollow.edges.every(e => typeof e.name === 'string' && e.name.includes('|')));
  assert.equal(new Set(hollow.edges.map(e => e.name)).size, 24);
  assert.ok(Math.abs(brepMassProperties(hollow, 1).volume - (27000 - 1000)) < 1e-2);

  // 3. sewSolid 6-patch cube assigns canonical faceA|faceB edge names and fillets via part-model.
  const sewDoc = [
    { id: 's', kind: 'sew', surfaces: CUBE },
  ];
  const sewnCube = evaluateCadPart(D(sewDoc)).outputs[0].brep;
  assert.equal(sewnCube.edges.length, 12);
  assert.ok(sewnCube.edges.every(e => typeof e.name === 'string' && e.name.includes('|')));
  assert.equal(new Set(sewnCube.edges.map(e => e.name)).size, 12);
  const fSewCube = evaluateCadPart(D([
    ...sewDoc,
    { id: 'fc', kind: 'fillet', target: 's', edges: [sewnCube.edges[0].name], radius: 1.5 },
  ])).outputs[0].brep;
  assert.equal(checkBrep(fSewCube, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(fSewCube, 1).volume - (1000 - 10 * 1.5 * 1.5 * (1 - Math.PI / 4))) < 1e-2);

  // 4. Collision-safe disambiguation in assignBrepEdgeNames when an existing edge already carries base#1.
  const synthetic = {
    ...sewnCube,
    edges: sewnCube.edges.map((e, idx) => {
      if (idx === 0) return { ...e, name: `${sewnCube.faces[0].name}|${sewnCube.faces[1].name}#1` };
      if (idx === 1 || idx === 2) return { ...e, name: `${sewnCube.faces[0].name}|${sewnCube.faces[1].name}` };
      return e;
    }),
  };
  const named = assignBrepEdgeNames(synthetic);
  assert.equal(new Set(named.edges.map(e => e.name)).size, named.edges.length, 'assignBrepEdgeNames must never produce duplicate names');
});

test('#5446 critic CE3a & CE3c: strict e.name precedence over colliding e.id, and mixed upright vertical + legacy e.id general fillet remapping', () => {
  // CE3a: On a 20x10x5 box (vol = 1000 mm^3), when an earlier 20 mm edge has `name === laterEdge.id` (5 mm vertical edge),
  // finishBrepEdges must strictly prefer `e.name` over `e.id` so the 20 mm edge is filleted (vol = 1000 - 20*(1 - pi/4) = 995.7080 mm^3,
  // NOT 998.9270 mm^3 on the 5 mm edge).
  const box20 = evaluateCadPart(D([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
    { id: 'ex', kind: 'extrude', sketch: 'sk', height: 5 },
  ])).outputs[0].brep;
  const edgeLen = (b, e) => {
    const p0 = b.vertices.find(v => v.id === e.vertices[0]).point;
    const p1 = b.vertices.find(v => v.id === e.vertices[1]).point;
    return Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  };
  const longIdx = box20.edges.findIndex(e => Math.abs(edgeLen(box20, e) - 20) < 1e-6);
  const shortIdx = box20.edges.findIndex((e, i) => i > longIdx && Math.abs(edgeLen(box20, e) - 5) < 1e-6);
  assert.ok(longIdx >= 0 && shortIdx > longIdx, 'need a 20 mm edge before a 5 mm edge');
  const collidingToken = box20.edges[shortIdx].id;
  const collidingBrep = {
    ...box20,
    edges: box20.edges.map((e, i) => (i === longIdx ? { ...e, name: collidingToken } : e)),
  };
  const filletedLong = finishBrepEdges(collidingBrep, [collidingToken], 1, 'fillet', 'ce3a');
  assert.equal(checkBrep(filletedLong, { strict: true }).valid, true);
  const expectedLongVol = 1000 - 20 * (1 - Math.PI / 4); // 995.70796...
  const actualLongVol = brepMassProperties(filletedLong, 1).volume;
  assert.ok(
    Math.abs(actualLongVol - expectedLongVol) < 1e-3,
    `CE3a: expected 20 mm edge filleted (${expectedLongVol.toFixed(4)} mm^3), got ${actualLongVol.toFixed(4)} mm^3`,
  );

  // CE3c: Mixed upright `vertical` + legacy `e.id` `general` fillet on a 20x10x10 extruded box (vol = 2000 mm^3).
  // After the upright vertical pass rebuilds the prismatic solid, the non-adjacent top edge referenced by its legacy `e.id`
  // must remap via `orig.name` instead of failing with `no edge named <id>`.
  const box10Doc = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
    { id: 'ex', kind: 'extrude', sketch: 'sk', height: 10 },
  ];
  const box10 = evaluateCadPart(D(box10Doc)).outputs[0].brep;
  const vEdge = box10.edges.find(e => {
    const p0 = box10.vertices.find(v => v.id === e.vertices[0]).point;
    const p1 = box10.vertices.find(v => v.id === e.vertices[1]).point;
    return Math.abs(p0[0]) < 1e-6 && Math.abs(p0[1]) < 1e-6 && Math.abs(p1[0]) < 1e-6 && Math.abs(p1[1]) < 1e-6;
  });
  const farTopEdge = box10.edges.find(e => {
    const p0 = box10.vertices.find(v => v.id === e.vertices[0]).point;
    const p1 = box10.vertices.find(v => v.id === e.vertices[1]).point;
    return Math.abs(p0[2] - 10) < 1e-6 && Math.abs(p1[2] - 10) < 1e-6 && Math.abs(p0[0] - 20) < 1e-6 && Math.abs(p1[0] - 20) < 1e-6;
  });
  assert.ok(vEdge && farTopEdge, 'expected vertical edge at (0,0) and far top edge at x=20, z=10');
  const mixedRes = evaluateCadPart(D([
    ...box10Doc,
    { id: 'f_mix', kind: 'fillet', target: 'ex', edges: [vEdge.name, farTopEdge.id], radius: 1 },
  ])).outputs.find(o => o.id === 'f_mix').brep;
  assert.equal(checkBrep(mixedRes, { strict: true }).valid, true);
  // Both edges are length 10 mm and disjoint -> volume = 2000 - 2 * 10 * (1 - pi/4) = 1995.70796...
  const expectedMixedVol = 2000 - 20 * (1 - Math.PI / 4);
  const actualMixedVol = brepMassProperties(mixedRes, 1).volume;
  assert.ok(
    Math.abs(actualMixedVol - expectedMixedVol) < 1e-2,
    `CE3c: expected mixed vertical + legacy-id top fillet vol ${expectedMixedVol.toFixed(4)}, got ${actualMixedVol.toFixed(4)}`,
  );
});
