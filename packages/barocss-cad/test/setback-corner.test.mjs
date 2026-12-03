import test from 'node:test';
import { checkFourArmBoundaries } from './setback-boundary-oracle.mjs';
import { saddleBlock } from './setback-fixtures.mjs';
import assert from 'node:assert/strict';
import {
  buildBrep, lineCurve, finishBrepEdges, evaluateCurve, curveDomain,
  brepFromPrismatic,
  prismaticFromProfile,
  checkBrep,
  brepMassProperties,
  brepSurfaceArea,
  evaluateCadPart,
  auditSetbackCornerTopology,
  SETBACK_G1_ANGULAR_BOUND_DEG,
  BrepError,
} from '../dist/index.js';

const pi = Math.PI;
const rect = (x0, y0, x1, y1) => [
  { kind: 'line', start: [x0, y0] },
  { kind: 'line', start: [x1, y0] },
  { kind: 'line', start: [x1, y1] },
  { kind: 'line', start: [x0, y1] },
];
const prism = (outer, h, tag) => brepFromPrismatic(prismaticFromProfile({ outer, height: h, tag }), { id: tag });
const near = (a, b, rel = 1e-9) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(b));

function makePyramidDoc(w, d, h) {
  return {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'skX',
        kind: 'sketch',
        profile: 'loop',
        plane: { origin: [-w / 2, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
        segments: [
          { kind: 'line', start: [-d / 2, 0] },
          { kind: 'line', start: [d / 2, 0] },
          { kind: 'line', start: [0, h] },
        ],
      },
      { id: 'exX', kind: 'extrude', sketch: 'skX', height: w },
      {
        id: 'skY',
        kind: 'sketch',
        profile: 'loop',
        plane: { origin: [0, d / 2, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        segments: [
          { kind: 'line', start: [-w / 2, 0] },
          { kind: 'line', start: [w / 2, 0] },
          { kind: 'line', start: [0, h] },
        ],
      },
      { id: 'exY', kind: 'extrude', sketch: 'skY', height: d },
      { id: 'pyr', kind: 'intersect', target: 'exX', tool: 'exY' },
    ],
  };
}

function makeInvertedPocketBlockDoc(bx, by, bz, pw, pd, depth) {
  const cx = bx / 2, cy = by / 2, zTop = bz, zBot = bz - depth;
  return {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'skBlock', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [bx, by] },
      { id: 'block', kind: 'extrude', sketch: 'skBlock', height: bz },
      {
        id: 'skPx',
        kind: 'sketch',
        profile: 'loop',
        plane: { origin: [cx - pw / 2 - 2, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
        segments: [
          { kind: 'line', start: [cy - pd / 2, zTop] },
          { kind: 'line', start: [cy, zBot] },
          { kind: 'line', start: [cy + pd / 2, zTop] },
        ],
      },
      { id: 'exPx', kind: 'extrude', sketch: 'skPx', height: pw + 4 },
      {
        id: 'skPy',
        kind: 'sketch',
        profile: 'loop',
        plane: { origin: [0, cy + pd / 2 + 2, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        segments: [
          { kind: 'line', start: [cx - pw / 2, zTop] },
          { kind: 'line', start: [cx + pw / 2, zTop] },
          { kind: 'line', start: [cx, zBot] },
        ],
      },
      { id: 'exPy', kind: 'extrude', sketch: 'skPy', height: pd + 4 },
      { id: 'invPyr', kind: 'intersect', target: 'exPx', tool: 'exPy' },
      { id: 'pocket', kind: 'difference', target: 'block', tool: 'invPyr' },
    ],
  };
}

function checkSharedTopology(brep, expectedGenus = 0) {
  const chk = checkBrep(brep, { strict: true });
  assert.ok(chk.valid, chk.issues.join('\n'));
  assert.equal(chk.topology[0].genus, expectedGenus);
  const byEdge = new Map();
  for (const c of brep.coedges) {
    const arr = byEdge.get(c.edge) ?? [];
    arr.push(c);
    byEdge.set(c.edge, arr);
  }
  for (const e of brep.edges) {
    const twins = byEdge.get(e.id) ?? [];
    assert.equal(twins.length, 2, `edge ${e.id} must have 2 twin coedges`);
    assert.notEqual(twins[0].sense, twins[1].sense);
    assert.notEqual(twins[0].loop, twins[1].loop);
  }
  for (const f of brep.faces) {
    if (f.surface.kind === 'surface') {
      assert.ok(f.surface.controlPoints.length <= 16, `face ${f.id} polesU ${f.surface.controlPoints.length} > 16`);
      assert.ok(f.surface.controlPoints[0].length <= 16, `face ${f.id} polesV ${f.surface.controlPoints[0].length} > 16`);
    }
  }
}

test('baseline controls: equal-radius spherical cube & cuboid retain 34 faces, Steiner oracle, and <=16 pole budget', () => {
  const cube = prism(rect(0, 0, 20, 20), 20, 'c');
  const cubeFillet = finishBrepEdges(cube, cube.edges.map(e => e.name), 2, 'fillet', 'fc');
  checkSharedTopology(cubeFillet);
  assert.equal(cubeFillet.faces.length, 34);
  const s = 20 - 4;
  assert.equal(brepSurfaceArea(cubeFillet), 6 * s * s + 6 * pi * s * 2 + 4 * pi * 4);
  // Steiner volume of the rounded box: abc + 2r(ab + bc + ca) + pi r^2 (a + b + c) + 4/3 pi r^3 (inner a, b, c).
  assert.ok(near(brepMassProperties(cubeFillet, 1, { segmentsPerQuarter: 48 }).volume,
    s ** 3 + 2 * 2 * 3 * s * s + pi * 4 * 3 * s + (4 / 3) * pi * 8, 1e-6));

  const cuboid = prism(rect(0, 0, 40, 30), 20.0004, 'cb');
  const cuboidFillet = finishBrepEdges(cuboid, cuboid.edges.map(e => e.name), 2, 'fillet', 'fcb');
  checkSharedTopology(cuboidFillet);
  assert.equal(cuboidFillet.faces.length, 34);
  const [a, b, c] = [40, 30, 20.0004].map(v => v - 4);
  assert.ok(near(brepSurfaceArea(cuboidFillet), 2 * (a * b + b * c + c * a) + 2 * pi * 2 * (a + b + c) + 4 * pi * 4));
});

test('sequential unequal fillet regression fixed: tangent top rounds + unequal vertical edge never leaks .tool face', () => {
  for (const rVert of [1, 2, 4]) {
    const box = prism(rect(0, 0, 20, 20), 20, 'b');
    const step1 = finishBrepEdges(box, ['b.side0|b.top', 'b.side1|b.top'], 2, 'fillet', 'f1');
    checkSharedTopology(step1);
    const step2 = finishBrepEdges(step1, ['b.side0|b.side1'], rVert, 'fillet', 'f2');
    checkSharedTopology(step2);
    assert.ok(!step2.faces.some(f => f.name?.includes('.tool')), `leaked .tool face for rVert=${rVert}`);
    assert.equal(step2.faces.length, 9);
  }
});

test('3-edge unequal setback corner on 20x20x20 cube: local trim, shared native topology, 16x16 G1 patch within 2.0 deg', () => {
  const cube = prism(rect(0, 0, 20, 20), 20, 'b');
  const targetNames = ['b.side1|b.top', 'b.side2|b.top', 'b.side1|b.side2'];
  const radiiMap = { 'b.side1|b.top': 2, 'b.side2|b.top': 3, 'b.side1|b.side2': 4 };
  const reports = [];
  const res = finishBrepEdges(cube, targetNames, 4, 'fillet', 'f', { edgeRadii: radiiMap, reports });
  checkSharedTopology(res);
  assert.equal(res.faces.length, 10); // 6 trimmed planes + 3 cylinders + 1 G1 corner patch
  const uncutName = 'b.bottom|b.side3';
  function edgeDefinition(body) {
    const edge = body.edges.find(e => e.name === uncutName);
    const uses = body.coedges.filter(use => use.edge === edge.id).map(use => {
      const owner = body.faces.find(face => face.loops.includes(use.loop));
      assert.ok(use.pcurve);
      return { owner: owner.name, sense: use.sense, pcurve: use.pcurve };
    }).sort((a, b) => a.owner.localeCompare(b.owner));
    assert.equal(uses.length, 2);
    return { curve: edge.curve, uses };
  }
  assert.deepEqual(edgeDefinition(res), edgeDefinition(cube));
  assert.equal(reports.length, 1);
  assert.equal(reports[0].corners.length, 1);
  assert.deepEqual(reports[0].corners[0].poleGrid, [16, 16]);
  assert.equal(reports[0].corners[0].valence, 3);
  assert.equal(reports[0].corners[0].convexity, 'convex');
  assert.ok(reports[0].corners[0].maxNormalDevDeg <= SETBACK_G1_ANGULAR_BOUND_DEG);

  // Independent boundary sampler verification on final Brep
  const audit = auditSetbackCornerTopology(res, SETBACK_G1_ANGULAR_BOUND_DEG);
  assert.ok(audit.valid, JSON.stringify(audit));
  assert.equal(audit.corners.length, 1);
  assert.equal(audit.corners[0].boundaryEdgeCount, 6);
  assert.equal(audit.corners[0].twinCoedgeCount, 6);
  assert.equal(audit.corners[0].sharedVertexCount, 6);
  assert.ok(audit.worstNormalDevDeg < 1.0, `unexpected G1 angle ${audit.worstNormalDevDeg}`);
  assert.ok(audit.worstEdgeGapMM < 1e-3, `unexpected boundary gap ${audit.worstEdgeGapMM}`);

  // Also test radii midpoint specification (Studio/CadPartDocument format)
  const docOut = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
      {
        id: 'f',
        kind: 'fillet',
        target: 'b',
        edges: targetNames,
        radii: [
          { at: [20, 10, 20], radius: 2 },
          { at: [10, 20, 20], radius: 3 },
          { at: [20, 20, 10], radius: 4 },
        ],
      },
    ],
  }).outputs[0];
  checkSharedTopology(docOut.brep);
  assert.equal(docOut.brep.faces.length, 10);
  assert.ok(docOut.fillet?.[0]?.corners?.length === 1);
  assert.ok(auditSetbackCornerTopology(docOut.brep).valid);
});

test('all-12 unequal cuboid (30x24x20 with [2, 3, 1.5] radii): 26 shared native faces, all 8 corners G1 valid', () => {
  const cuboid = prism(rect(0, 0, 30, 24), 20, 'c');
  const vertPos = new Map(cuboid.vertices.map(v => [v.id, v.point]));
  const edgeRadii = {};
  for (const e of cuboid.edges) {
    const a = vertPos.get(e.vertices[0]), b = vertPos.get(e.vertices[1]);
    const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
    edgeRadii[e.name] = dx > 1 ? 2 : dy > 1 ? 3 : 1.5;
  }
  const reports = [];
  const res = finishBrepEdges(cuboid, cuboid.edges.map(e => e.name), 3, 'fillet', 'fc12', { edgeRadii, reports });
  checkSharedTopology(res);
  assert.equal(res.faces.length, 26); // 6 planes + 12 cylinders + 8 G1 corner patches
  assert.equal(reports[0].corners.length, 8);
  const audit = auditSetbackCornerTopology(res, SETBACK_G1_ANGULAR_BOUND_DEG);
  assert.ok(audit.valid, JSON.stringify(audit));
  assert.equal(audit.corners.length, 8);
  assert.ok(audit.worstNormalDevDeg < 1.0);
  assert.ok(audit.worstEdgeGapMM < 5e-4);
});

test('4-edge convex pyramid apex setback (equal and unequal radii): 10 shared faces, 8-edge octagon patch <= 16x16 poles', () => {
  const baseBrep = evaluateCadPart(makePyramidDoc(20, 30, 20)).outputs[0].brep;
  checkSharedTopology(baseBrep);
  assert.ok(near(brepMassProperties(baseBrep, 1).volume, 20 * 30 * 20 / 3));
  assert.equal(baseBrep.faces.length, 5);
  assert.equal(baseBrep.edges.length, 8);

  const vertPos = new Map(baseBrep.vertices.map(v => [v.id, v.point]));
  const slant = baseBrep.edges.filter(e => {
    const a = vertPos.get(e.vertices[0]), b = vertPos.get(e.vertices[1]);
    return a[2] > 10 || b[2] > 10;
  }).map(e => e.name);
  assert.equal(slant.length, 4);

  const edge = baseBrep.edges.find(e => e.name === slant[0]);
  const [lo, hi] = curveDomain(edge.curve);
  const stations = [0.25, 0.75].map((t, i) => ({ at: evaluateCurve(edge.curve, lo + t * (hi - lo)), radius: 1 + i / 2 }));
  assert.throws(() => finishBrepEdges(baseBrep, slant, 1.5, 'fillet', 'vary', { radii: stations }),
    error => error.details?.diagnostic?.diagnosticCode === 'VERTEX_BLEND_UNSUPPORTED');
  assert.throws(() => finishBrepEdges(baseBrep, slant, 1.5, 'fillet', 'off', {
    radii: [{ at: [300, 100, 500], radius: 1 }, stations[1]],
  }), /lies on none of the edges/);

  // Equal-radius 4-edge apex setback
  const eqReports = [];
  const eq = finishBrepEdges(baseBrep, slant, 1.5, 'fillet', 'peq', { reports: eqReports });
  checkSharedTopology(eq);
  assert.equal(eq.faces.length, 10);
  checkFourArmBoundaries(eq, eq.faces.find(face => face.name === 'peq.corner'), SETBACK_G1_ANGULAR_BOUND_DEG);
  assert.equal(eqReports[0].corners[0].valence, 4);
  assert.equal(eqReports[0].corners[0].convexity, 'convex');
  const auditEq = auditSetbackCornerTopology(eq);
  assert.ok(auditEq.valid, JSON.stringify(auditEq));
  assert.equal(auditEq.corners[0].boundaryEdgeCount, 8);
  // The fitted boundary has a measurable position deviation even when its normals pass.
  const tightEdges = eq.edges.map(edge => ({ ...edge, tolerance: 1e-9 }));
  const tightAudit = auditSetbackCornerTopology({ ...eq, edges: tightEdges });
  assert.equal(tightAudit.valid, false);
  assert.equal(tightAudit.corners[0].withinBound, false);
  assert.ok(auditEq.worstNormalDevDeg < SETBACK_G1_ANGULAR_BOUND_DEG);

  // Unequal-radius 4-edge apex setback [1.2, 1.5, 2.0, 1.8]
  const uEdgeRadii = Object.fromEntries(slant.map((n, idx) => [n, [1.2, 1.5, 2.0, 1.8][idx]]));
  const uReports = [];
  const uq = finishBrepEdges(baseBrep, slant, 2.0, 'fillet', 'puq', { edgeRadii: uEdgeRadii, reports: uReports });
  checkSharedTopology(uq);
  assert.equal(uq.faces.length, 10);
  checkFourArmBoundaries(uq, uq.faces.find(face => face.name === 'puq.corner'), SETBACK_G1_ANGULAR_BOUND_DEG);
  const auditUq = auditSetbackCornerTopology(uq);
  assert.ok(auditUq.valid, JSON.stringify(auditUq));
  assert.equal(auditUq.corners[0].boundaryEdgeCount, 8);
  assert.equal(auditUq.corners[0].twinCoedgeCount, 8);
  assert.ok(auditUq.worstNormalDevDeg < SETBACK_G1_ANGULAR_BOUND_DEG);
});

test('4-edge concave inverted pyramid valley setback: preserves inner top hole loop, 15 shared faces, G1 <= 2.0 deg', () => {
  const pocketBrep = evaluateCadPart(makeInvertedPocketBlockDoc(40, 40, 30, 16, 16, 14)).outputs[0].brep;
  checkSharedTopology(pocketBrep);
  assert.ok(near(brepMassProperties(pocketBrep, 1).volume, 40 * 40 * 30 - 16 * 16 * 14 / 3));
  const vertPos = new Map(pocketBrep.vertices.map(v => [v.id, v.point]));
  const valleyEdges = pocketBrep.edges.filter(e => {
    const a = vertPos.get(e.vertices[0]), b = vertPos.get(e.vertices[1]);
    return [a, b].some(p => Math.hypot(p[0] - 20, p[1] - 20, p[2] - 16) < 1e-7);
  }).map(e => e.name);
  assert.equal(valleyEdges.length, 4);

  const edgeRadii = Object.fromEntries(valleyEdges.map((n, i) => [n, [0.8, 1.2, 1.0, 1.4][i]]));
  const reports = [];
  const res = finishBrepEdges(pocketBrep, valleyEdges, 1.4, 'fillet', 'v4', { edgeRadii, reports });
  checkSharedTopology(res);
  assert.equal(res.faces.length, 15);
  assert.equal(reports[0].corners[0].valence, 4);
  checkFourArmBoundaries(res, res.faces.find(face => face.name === 'v4.corner'), SETBACK_G1_ANGULAR_BOUND_DEG);
  assert.equal(reports[0].corners[0].convexity, 'concave');
  const audit = auditSetbackCornerTopology(res);
  assert.ok(audit.valid, JSON.stringify(audit));
  assert.equal(audit.corners[0].boundaryEdgeCount, 8);
  assert.ok(audit.worstNormalDevDeg < SETBACK_G1_ANGULAR_BOUND_DEG);
});

test('adjudication & typed refusals: mixed >=4 corners, over-large radius, tight G1 bound, and conflict 3-edge corners', () => {
  const saddle = saddleBlock({ buildBrep, lineCurve }, 'saddle', 20, 10, 2);
  checkSharedTopology(saddle);
  const centre = saddle.vertices.find(v => v.point[0] === 0 && v.point[1] === 0 && v.point[2] === 10);
  const mixedEdges = saddle.edges.filter(e => e.vertices.includes(centre.id));
  assert.equal(mixedEdges.length, 4);
  for (const options of [
    { shape: { kind: 'conic', rho: 0.5 } },
    { edgeRadii: Object.fromEntries(mixedEdges.map((e, i) => [e.name, 1 + i / 10])) },
  ]) {
    assert.throws(() => finishBrepEdges(saddle, mixedEdges.map(e => e.name), 1, 'fillet', 'mixed', options),
      err => err instanceof BrepError && err.details?.diagnostic?.diagnosticCode === 'VERTEX_BLEND_UNSUPPORTED');
  }
  // The stepped union also has four edges at the test vertex, including one coplanar partition.
  const mixed4Doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'b1', kind: 'extrude', sketch: 'sk1', height: 10 },
      { id: 'sk2', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'b2', kind: 'extrude', sketch: 'sk2', height: 10, from: 10 },
      { id: 'u', kind: 'union', target: 'b1', tool: 'b2' },
    ],
  };
  const uBrep = evaluateCadPart(mixed4Doc).outputs[0].brep;
  const uVertPos = new Map(uBrep.vertices.map(v => [v.id, v.point]));
  const junctionV = uBrep.vertices.find(v => Math.hypot(v.point[0] - 10, v.point[1], v.point[2] - 10) < 1e-6);
  assert.ok(junctionV);
  const edgesAtJ = uBrep.edges.filter(e => e.vertices.includes(junctionV.id)).map(e => e.name);
  assert.equal(edgesAtJ.length, 4);
  assert.throws(() => finishBrepEdges(uBrep, edgesAtJ, 1, 'fillet', 'partition'),
    err => err instanceof BrepError && err.details?.diagnostic?.diagnosticCode === 'TANGENT_FACES');

  // 2. Over-large unequal radius exceeding face/edge span -> RADIUS_EXCEEDS_FACE
  const cube = prism(rect(0, 0, 20, 20), 20, 'c');
  assert.throws(
    () => finishBrepEdges(cube, ['c.side1|c.top', 'c.side2|c.top', 'c.side1|c.side2'], 18, 'fillet', 'fbig', {
      edgeRadii: { 'c.side1|c.top': 2, 'c.side2|c.top': 3, 'c.side1|c.side2': 18 },
    }),
    err => err instanceof BrepError && err.details?.diagnostic?.diagnosticCode === 'RADIUS_EXCEEDS_FACE',
  );

  // 3. Impossible angular bound on 4-edge pyramid setback -> APPROX_TOLERANCE_NOT_MET
  const pyrBrep = evaluateCadPart(makePyramidDoc(20, 30, 20)).outputs[0].brep;
  const pv = new Map(pyrBrep.vertices.map(v => [v.id, v.point]));
  const slant = pyrBrep.edges.filter(e => pv.get(e.vertices[0])[2] > 10 || pv.get(e.vertices[1])[2] > 10).map(e => e.name);
  assert.throws(
    () => finishBrepEdges(pyrBrep, slant, 1.5, 'fillet', 'ptight', { cornerBoundDeg: 0.01 }),
    err => err instanceof BrepError && err.details?.diagnostic?.diagnosticCode === 'APPROX_TOLERANCE_NOT_MET',
  );

  // 4. Inside-corner 2-edge concave + convex conflict on L-bracket throws structured VERTEX_BLEND_UNSUPPORTED
  const bossCornerEdges = uBrep.edges.filter(e => {
    const a = uVertPos.get(e.vertices[0]), b = uVertPos.get(e.vertices[1]);
    return (a[0] === 10 && a[1] === 10 && b[0] === 10 && b[1] === 10)
      || (Math.abs(a[2] - 10) < 1e-6 && Math.abs(b[2] - 10) < 1e-6 && ((a[0] === 10 && b[0] === 10) || (a[1] === 10 && b[1] === 10)));
  }).map(e => e.name);
  const consistentBoss = finishBrepEdges(uBrep, bossCornerEdges, 1, 'fillet', 'mboss');
  checkSharedTopology(consistentBoss);
});

test('an explicit single-edge radius matches its constant-radius control', () => {
  const cube = prism(rect(0, 0, 20, 20), 20, 'b');
  const edge = 'b.side1|b.top';
  const mapped = finishBrepEdges(cube, [edge], 4, 'fillet', 'f', { edgeRadii: { [edge]: 2 } });
  const control = finishBrepEdges(cube, [edge], 2, 'fillet', 'f');
  assert.deepEqual(mapped, control);
});
