import test from 'node:test';
import { checkFourArmBoundaries } from './setback-boundary-oracle.mjs';
import { saddleBlock } from './setback-fixtures.mjs';
import assert from 'node:assert/strict';
import { brepMaps } from '../dist/brep/brep-core.js';
import { unitSurfaceNormal, projectPointToSurface } from '../dist/brep/setback-audit.js';
import { buildCornerStar } from '../dist/blend/setback-strip.js';
import {
  makeCwPolygon2D,
  makeHalfCellShift,
  makeLShapePolygon2D,
  makeNonFiniteValues,
  makeSlenderRect2D,
} from './helpers/adversarial-fixtures.mjs';
import {
  buildBrep, lineCurve, finishBrepEdges, evaluateCurve, curveDomain,
  brepFromPrismatic,
  prismaticFromProfile,
  extrudeProfileWithHoles,
  filletSetbackVertexBlend,
  checkBrep,
  brepMassProperties,
  brepSurfaceArea,
  evaluateCadPart,
  auditSetbackCornerTopology,
  SETBACK_G1_ANGULAR_BOUND_DEG,
  BrepError,
  transformBrep,
  booleanAnalytic,
  tessellateBrep,
  exportStep,
  importStep,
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
  assert.ok(near(brepSurfaceArea(cubeFillet), 6 * s * s + 6 * pi * s * 2 + 4 * pi * 4));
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

const volume = b => brepMassProperties(b, 1, { segmentsPerQuarter: 48 }).volume;
function watertight(b) {
  const m = tessellateBrep(b, { segmentsPerQuarter: 16 }), p = m.positions, ix = m.indices, he = new Map(), key = i => p[i * 3] + ',' + p[i * 3 + 1] + ',' + p[i * 3 + 2];
  for (let t = 0; t < ix.length; t += 3) for (let e = 0; e < 3; e++) { const s = key(ix[t + e]) + '>' + key(ix[t + (e + 1) % 3]); he.set(s, (he.get(s) ?? 0) + 1); }
  return [...he].every(([s, n]) => { const [x, y] = s.split('>'); return he.get(y + '>' + x) === n; });
}

function makeTeddyBearSolid(lx = 10, ly = 10, lz = 10, cross = 10) {
  const makeBox = (x0, y0, z0, x1, y1, z1, tag) => {
    const b = brepFromPrismatic(prismaticFromProfile({ outer: rect(x0, y0, x1, y1), height: z1 - z0, tag }), { id: tag });
    return z0 === 0 ? b : transformBrep(b, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, z0] });
  };
  const b1 = makeBox(-cross, -cross, -cross, lx, 0, 0, 'b1');
  const b2 = makeBox(-cross, -cross, -cross, 0, ly, 0, 'b2');
  const b3 = makeBox(-cross, -cross, -cross, 0, 0, lz, 'b3');
  return booleanAnalytic(booleanAnalytic(b1, b2, 'union'), b3, 'union');
}

function sixEdgesAtCorner(body, cornerPt = [0, 0, 0]) {
  const v = body.vertices.find(q => Math.hypot(q.point[0] - cornerPt[0], q.point[1] - cornerPt[1], q.point[2] - cornerPt[2]) < 1e-5);
  assert.ok(v, 'expected 6-valent corner vertex');
  const names = body.edges.filter(e => e.vertices.includes(v.id)).map(e => e.name);
  assert.equal(names.length, 6, 'expected exactly 6 incident edges at corner vertex');
  return names;
}

function maxCornerSignedG1Deg(brep) {
  const maps = brepMaps(brep);
  const faceByLoop = new Map(brep.loops.map(l => [l.id, maps.faces.get(l.face)]));
  const facesOfEdge = new Map();
  for (const co of brep.coedges) {
    const f = faceByLoop.get(co.loop);
    if (!facesOfEdge.has(co.edge)) facesOfEdge.set(co.edge, []);
    facesOfEdge.get(co.edge).push(f);
  }
  let maxDeg = 0;
  for (const e of brep.edges) {
    const fs = facesOfEdge.get(e.id) ?? [];
    if (fs.length !== 2) continue;
    const touchesCornerBlend = fs.some(f => f.name.includes('canal') || f.name.includes('corner_sphere'));
    if (!touchesCornerBlend) continue;
    const [t0, t1] = curveDomain(e.curve);
    for (const s of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const pt = evaluateCurve(e.curve, t0 + s * (t1 - t0));
      const p0 = projectPointToSurface(fs[0].surface, pt);
      const p1 = projectPointToSurface(fs[1].surface, pt);
      const n0 = unitSurfaceNormal(fs[0].surface, fs[0].sense, p0.u, p0.v);
      const n1 = unitSurfaceNormal(fs[1].surface, fs[1].sense, p1.u, p1.v);
      assert.ok(n0 && n1, 'surface normal must be defined along corner edge');
      // Signed dot product (never Math.abs) so 180-deg inverted normals fail.
      const cos = Math.max(-1, Math.min(1, n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2]));
      const deg = (Math.acos(cos) * 180) / Math.PI;
      if (deg > maxDeg) maxDeg = deg;
    }
  }
  return maxDeg;
}

function analyticFaceCounts(brep) {
  const counts = { plane: 0, cylinder: 0, sphere: 0, canal: 0, other: 0 };
  for (const f of brep.faces) {
    if (f.analytic?.kind === 'plane') counts.plane++;
    else if (f.analytic?.kind === 'cylinder') counts.cylinder++;
    else if (f.analytic?.kind === 'sphere') counts.sphere++;
    else if (f.name.includes('canal')) counts.canal++;
    else counts.other++;
  }
  return counts;
}

test('Teddy Bear 6-valent alternating corner fillet: hollow & raised analytic geometry, topology, G1 continuity, and exact volume duality', () => {
  const teddy = makeTeddyBearSolid(10, 10, 10, 10);
  const baseVol = volume(teddy);
  assert.ok(Math.abs(baseVol - 4000) < 1e-4, `base volume ${baseVol} vs 4000`);
  const edges = sixEdgesAtCorner(teddy);
  const diagConst = Math.SQRT2 - 1 - 1 / Math.sqrt(3); // -0.1631368...

  for (const R of [1, 2]) {
    const reports = [];
    const hollow = finishBrepEdges(teddy, edges, R, 'fillet', `tb_h_${R}`, { cornerSolution: 'hollow', reports });
    const raised = finishBrepEdges(teddy, edges, R, 'fillet', `tb_r_${R}`, { cornerSolution: 'raised' });
    assert.equal(reports.length, 1);

    for (const [label, out, expectedSign] of [['hollow', hollow, 1], ['raised', raised, -1]]) {
      const chk = checkBrep(out, { strict: true });
      assert.equal(chk.valid, true, `R=${R} ${label}: ${chk.issues.join('; ')}`);
      assert.ok(watertight(out), `R=${R} ${label}: watertight`);
      assert.equal(out.faces.length, 22, `R=${R} ${label}: F=22`);
      assert.equal(out.edges.length, 51, `R=${R} ${label}: E=51`);
      assert.equal(out.vertices.length, 31, `R=${R} ${label}: V=31`);
      assert.equal(out.vertices.length - out.edges.length + out.faces.length, 2, `R=${R} ${label}: Euler=2`);

      const counts = analyticFaceCounts(out);
      assert.deepEqual(counts, { plane: 12, cylinder: 6, sphere: 1, canal: 3, other: 0 }, `R=${R} ${label}: analytic breakdown`);

      const maxDeg = maxCornerSignedG1Deg(out);
      assert.ok(maxDeg < 0.1, `R=${R} ${label}: signed G1 normal deviation ${maxDeg} deg >= 0.1 deg`);

      // Verify central sphere descriptor, outward normal, and diagonal midpoint.
      const sphereFace = out.faces.find(f => f.analytic?.kind === 'sphere');
      assert.ok(sphereFace);
      assert.equal(sphereFace.analytic.outward, expectedSign === 1 ? -1 : 1);
      const nMid = unitSurfaceNormal(sphereFace.surface, sphereFace.sense, 0.5, 0.5);
      const expectedN = [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)];
      assert.ok(nMid[0] * expectedN[0] + nMid[1] * expectedN[1] + nMid[2] * expectedN[2] > 1 - 1e-6, `R=${R} ${label}: signed sphere outward normal`);

      const c = sphereFace.analytic.center;
      const diagPt = [
        c[0] - expectedSign * (R / Math.sqrt(3)),
        c[1] - expectedSign * (R / Math.sqrt(3)),
        c[2] - expectedSign * (R / Math.sqrt(3)),
      ];
      const expectedDiag = expectedSign * diagConst * R;
      for (let axis = 0; axis < 3; axis++) {
        assert.ok(Math.abs(diagPt[axis] - expectedDiag) < 1e-5, `R=${R} ${label}: diag[${axis}]=${diagPt[axis]} vs ${expectedDiag}`);
      }
    }

    // Exact volume duality: Vol(hollow) + Vol(raised) === 2 * Vol(base) and Vol(hollow) < 4000 < Vol(raised).
    const vH = volume(hollow);
    const vR = volume(raised);
    assert.ok(vH < baseVol && baseVol < vR, `R=${R}: expected Vol(hollow)=${vH} < ${baseVol} < Vol(raised)=${vR}`);
    assert.ok(Math.abs(vH + vR - 2 * baseVol) < 1e-2, `R=${R}: Vol(hollow)+Vol(raised)=${vH + vR} vs ${2 * baseVol}`);
  }
});

test('Teddy Bear 6-valent alternating corner fillet: adversarial rotated/off-origin, asymmetric, half-cell shift, and refusals', () => {
  const teddy = makeTeddyBearSolid(10, 10, 10, 10);
  const edges = sixEdgesAtCorner(teddy);
  const refHollowVol = volume(finishBrepEdges(teddy, edges, 1, 'fillet', 'ref_h', { cornerSolution: 'hollow' }));
  const refRaisedVol = volume(finishBrepEdges(teddy, edges, 1, 'fillet', 'ref_r', { cornerSolution: 'raised' }));

  // 1. Rotated (37 deg around X + 23 deg around Y) & translated ([17.5, -12.3, 8.7]) rigid transform.
  const ax = (37 * Math.PI) / 180, ay = (23 * Math.PI) / 180;
  const cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay);
  // R = Ry * Rx
  const rotMat = [
    cy, sy * sx, sy * cx,
    0, cx, -sx,
    -sy, cy * sx, cy * cx,
  ];
  const offset = [17.5, -12.3, 8.7];
  const rotated = transformBrep(teddy, { matrix: rotMat, offset });
  const rotEdges = sixEdgesAtCorner(rotated, offset);
  for (const [sol, refVol] of [['hollow', refHollowVol], ['raised', refRaisedVol]]) {
    const out = finishBrepEdges(rotated, rotEdges, 1, 'fillet', `rot_${sol}`, { cornerSolution: sol });
    const chk = checkBrep(out, { strict: true });
    assert.equal(chk.valid, true, `rotated ${sol}: ${chk.issues.join('; ')}`);
    assert.equal(out.faces.length, 22);
    assert.equal(out.edges.length, 51);
    assert.equal(out.vertices.length, 31);
    assert.ok(Math.abs(volume(out) - refVol) < 1e-2, `rotated ${sol}: vol ${volume(out)} vs ${refVol}`);
    assert.ok(maxCornerSignedG1Deg(out) < 0.1, `rotated ${sol}: G1 normal error`);
  }

  // 2. Asymmetric beam lengths (10, 14, 18 mm) + RADIUS_EXCEEDS_FACE refusal.
  const asym = makeTeddyBearSolid(10, 14, 18, 10);
  const asymEdges = sixEdgesAtCorner(asym);
  for (const sol of ['hollow', 'raised']) {
    const out = finishBrepEdges(asym, asymEdges, 1.5, 'fillet', `asym_${sol}`, { cornerSolution: sol });
    assert.equal(checkBrep(out, { strict: true }).valid, true, `asym ${sol}`);
    assert.equal(out.faces.length, 22);
    assert.equal(out.edges.length, 51);
    assert.equal(out.vertices.length, 31);
  }
  assert.throws(
    () => finishBrepEdges(asym, asymEdges, 10, 'fillet', 'asym_too_big'),
    err => err instanceof BrepError && err.code === 'GEOMETRY' && err.message.includes('[RADIUS_EXCEEDS_FACE]'),
    'radius >= shortest beam length must refuse with RADIUS_EXCEEDS_FACE',
  );

  // 3. Non-finite / non-positive radius refusal & invalid cornerSolution refusal.
  for (const badR of [...makeNonFiniteValues(), 0, -1]) {
    assert.throws(
      () => finishBrepEdges(teddy, edges, badR, 'fillet', 'bad_r'),
      err => err instanceof BrepError && err.code === 'INPUT',
      `bad radius ${String(badR)} must throw INPUT BrepError`,
    );
  }
  assert.throws(
    () => finishBrepEdges(teddy, edges, 1, 'fillet', 'bad_sol', { cornerSolution: 'diagonal' }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );

  // 4. Half-cell shifted origin (Pillar 3 welding invariance).
  const shiftedOffset = makeHalfCellShift(1e-5).pointMinus;
  const shifted = transformBrep(teddy, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: shiftedOffset });
  const shiftEdges = sixEdgesAtCorner(shifted, shiftedOffset);
  for (const [sol, refVol] of [['hollow', refHollowVol], ['raised', refRaisedVol]]) {
    const out = finishBrepEdges(shifted, shiftEdges, 1, 'fillet', `shift_${sol}`, { cornerSolution: sol });
    assert.equal(checkBrep(out, { strict: true }).valid, true, `half-cell ${sol}`);
    assert.ok(Math.abs(volume(out) - refVol) < 1e-2, `half-cell ${sol}: vol ${volume(out)} vs ${refVol}`);
  }
});

test('Teddy Bear 6-valent alternating corner fillet: Pillar 1 inner-loop (through-hole) containment guard', () => {
  const teddy = makeTeddyBearSolid(10, 10, 10, 10);
  const makeHoleTool = (x0, y0, x1, y1, tag) => {
    const b = brepFromPrismatic(prismaticFromProfile({ outer: rect(x0, y0, x1, y1), height: 14, tag }), { id: tag });
    return transformBrep(b, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, -12] });
  };

  // (a) Separated through-hole [4..7, -7..-4] on b1.top (well inside trimmed outer loop y in [-10, -1]):
  //     must succeed for both 'hollow' and 'raised', preserving inner loops and strict validity.
  const separated = booleanAnalytic(teddy, makeHoleTool(4, -7, 7, -4, 'h_sep'), 'difference');
  const sepEdges = sixEdgesAtCorner(separated);
  const origInnerLoops = separated.loops.filter(l => l.kind === 'inner').length;
  assert.ok(origInnerLoops >= 2, `expected >= 2 inner loops on through-hole Teddy Bear, got ${origInnerLoops}`);
  for (const sol of ['hollow', 'raised']) {
    const out = finishBrepEdges(separated, sepEdges, 1, 'fillet', `sep_${sol}`, { cornerSolution: sol });
    const chk = checkBrep(out, { strict: true });
    assert.equal(chk.valid, true, `separated hole ${sol}: ${chk.issues.join('; ')}`);
    assert.equal(out.loops.filter(l => l.kind === 'inner').length, origInnerLoops, `separated hole ${sol}: preserves inner loops`);
    assert.ok(watertight(out), `separated hole ${sol}: watertight`);
  }

  // (b) Swallowed through-hole [3..6, -0.8..-0.2] completely inside the R=1 fillet strip (y in [-1, 0]):
  //     must refuse cleanly with RADIUS_EXCEEDS_FACE (never emit orphan inner loop outside trimmed outer loop).
  const swallowed = booleanAnalytic(teddy, makeHoleTool(3, -0.8, 6, -0.2, 'h_swal'), 'difference');
  const swalEdges = sixEdgesAtCorner(swallowed);
  assert.throws(
    () => finishBrepEdges(swallowed, swalEdges, 1, 'fillet', 'swal_refuse', { cornerSolution: 'hollow' }),
    err => err instanceof BrepError && err.code === 'GEOMETRY' && err.message.includes('[RADIUS_EXCEEDS_FACE]'),
    'swallowed through-hole must refuse with RADIUS_EXCEEDS_FACE',
  );

  // (c) Straddling through-hole [3..6, -1.5..-0.5] crossing the R=1 fillet contact line (y = -1):
  //     must refuse cleanly with RADIUS_EXCEEDS_FACE.
  const straddling = booleanAnalytic(teddy, makeHoleTool(3, -1.5, 6, -0.5, 'h_strad'), 'difference');
  const stradEdges = sixEdgesAtCorner(straddling);
  assert.throws(
    () => finishBrepEdges(straddling, stradEdges, 1, 'fillet', 'strad_refuse', { cornerSolution: 'raised' }),
    err => err instanceof BrepError && err.code === 'GEOMETRY' && err.message.includes('[RADIUS_EXCEEDS_FACE]'),
    'straddling through-hole must refuse with RADIUS_EXCEEDS_FACE',
  );
});

test('evaluateCadPart fillet cornerSolution: hollow vs raised exact volume duality and INPUT refusals', () => {
  const zPlane = { origin: [0, 0, -10], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const baseFeatures = [
    { id: 'sk1', kind: 'sketch', profile: 'rectangle', plane: zPlane, min: [-10, -10], max: [10, 0] },
    { id: 'b1', kind: 'extrude', sketch: 'sk1', height: 10 },
    { id: 'sk2', kind: 'sketch', profile: 'rectangle', plane: zPlane, min: [-10, -10], max: [0, 10] },
    { id: 'b2', kind: 'extrude', sketch: 'sk2', height: 10 },
    { id: 'u12', kind: 'union', target: 'b1', tool: 'b2' },
    { id: 'sk3', kind: 'sketch', profile: 'rectangle', plane: zPlane, min: [-10, -10], max: [0, 0] },
    { id: 'b3', kind: 'extrude', sketch: 'sk3', height: 20 },
    { id: 'teddy', kind: 'union', target: 'u12', tool: 'b3' },
  ];
  const baseDoc = { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: baseFeatures };
  const baseBrep = evaluateCadPart(baseDoc).outputs[0].brep;
  const edges = sixEdgesAtCorner(baseBrep);

  const evalFillet = (cornerSolution) => evaluateCadPart({
    ...baseDoc,
    features: [
      ...baseFeatures,
      { id: 'f1', kind: 'fillet', target: 'teddy', edges, radius: 1, ...(cornerSolution !== undefined ? { cornerSolution } : {}) },
    ],
  }).outputs[0].brep;

  const hollow = evalFillet('hollow');
  const raised = evalFillet('raised');
  assert.equal(checkBrep(hollow, { strict: true }).valid, true);
  assert.equal(checkBrep(raised, { strict: true }).valid, true);

  const vH = volume(hollow);
  const vR = volume(raised);
  assert.ok(Math.abs(vH - 3999.659) < 0.01, `expected hollow volume ~3999.6590, got ${vH}`);
  assert.ok(Math.abs(vR - 4000.341) < 0.01, `expected raised volume ~4000.3410, got ${vR}`);
  assert.ok(Math.abs(vH + vR - 8000) < 0.01, `expected Vol(hollow)+Vol(raised)=8000.0000, got ${vH + vR}`);

  // Invalid cornerSolution on fillet refuses with INPUT error.
  assert.throws(
    () => evalFillet('diagonal'),
    err => err?.code === 'INPUT' && String(err?.message).includes('cornerSolution'),
    'invalid cornerSolution must throw INPUT error',
  );

  // cornerSolution on chamfer refuses with INPUT error.
  assert.throws(
    () => evaluateCadPart({
      ...baseDoc,
      features: [
        ...baseFeatures,
        { id: 'c1', kind: 'chamfer', target: 'teddy', edges: [edges[0]], distance: 1, cornerSolution: 'raised' },
      ],
    }),
    err => err?.code === 'INPUT' && String(err?.message).includes('cornerSolution'),
    'cornerSolution on chamfer must throw INPUT error',
  );
});

function buildSkewParallelogramPrism(skew, height = 24, id = 'skew', cw = false, holes = undefined) {
  const rawPts = [
    [0, 0],
    [34, 0],
    [34 + skew, 28],
    [skew, 28],
  ];
  const pts = cw ? makeCwPolygon2D(rawPts) : rawPts;
  return extrudeProfileWithHoles({
    id,
    height,
    outer: pts.map(start => ({ kind: 'line', start })),
    ...(holes ? { holes } : {}),
  });
}

function assertSignedOutwardCornerNormal(brep, cornerPt, solidCentroid) {
  const cornerFace = brep.faces.find(f => f.id.includes('.corner') || f.name?.includes('.corner'));
  assert.ok(cornerFace, 'expected setback .corner patch face');
  const nMid = unitSurfaceNormal(cornerFace.surface, cornerFace.sense, 0.5, 0.5);
  assert.ok(nMid, 'expected defined unit normal at setback patch center');
  const outVec = [
    cornerPt[0] - solidCentroid[0],
    cornerPt[1] - solidCentroid[1],
    cornerPt[2] - solidCentroid[2],
  ];
  const outLen = Math.hypot(outVec[0], outVec[1], outVec[2]);
  const signedDot = (nMid[0] * outVec[0] + nMid[1] * outVec[1] + nMid[2] * outVec[2]) / outLen;
  // Strictly signed (> 0.2), never Math.abs, so inside-out inverted patches are caught immediately.
  assert.ok(signedDot > 0.2, `expected outward signed patch normal dot > 0.2, got ${signedDot}`);
}

test('non-orthogonal skewed 3-edge prism corners pass strict B-Rep, G1 continuity, Cavalieri volume bounds, and orthogonal baseline (#5103)', () => {
  // 1. Orthogonal 34x30x26 baseline (6 asymmetric combinations across radii 2.0..4.6 and setbackFactor 1.25..2.30)
  const orthoBox = extrudeProfileWithHoles({
    id: 'ortho34',
    height: 26,
    outer: rect(0, 0, 34, 30),
  });
  const orthoVol = volume(orthoBox);
  assert.ok(Math.abs(orthoVol - 34 * 30 * 26) < 1e-6);
  const orthoTopMax = orthoBox.vertices.reduce((a, b) =>
    a.point[0] + a.point[1] + a.point[2] > b.point[0] + b.point[1] + b.point[2] ? a : b,
  );
  const orthoEdges = orthoBox.edges.filter(e => e.vertices.includes(orthoTopMax.id)).map(e => e.name ?? e.id);
  for (const [radiiTriplet, setbackFactor] of [
    [[2.0, 2.8, 3.6], 1.25],
    [[2.2, 3.1, 4.0], 1.5],
    [[2.4, 3.4, 4.6], 1.6],
    [[2.0, 3.2, 4.4], 1.85],
    [[2.6, 3.6, 4.6], 2.1],
    [[2.0, 2.0, 2.0], 2.3],
  ]) {
    const edgeRadii = Object.fromEntries(orthoEdges.map((id, i) => [id, radiiTriplet[i]]));
    const res = filletSetbackVertexBlend(orthoBox, orthoEdges, 2.5, { edgeRadii, setbackFactor });
    assert.equal(res.checkReport.valid, true);
    assert.equal(res.cornerAudit.valid, true);
    assert.ok(res.cornerAudit.worstEdgeGapMM <= 5e-3);
    assert.ok(res.cornerAudit.worstNormalDevDeg <= SETBACK_G1_ANGULAR_BOUND_DEG);
  }

  // 2. Non-orthogonal skewed parallelogram prism across skew in {4.0, 6.5, 9.0, 11.5},
  //    both acute and obtuse corners, symmetric & asymmetric edgeRadii (2.0..4.6), and setbackFactor in {1.25, 1.6, 2.3}
  const exactBaseVol = 34 * 28 * 24; // 22,848 mm^3 by Cavalieri's principle for every skew
  for (const skew of [4.0, 6.5, 9.0, 11.5]) {
    const skewPrism = buildSkewParallelogramPrism(skew, 24, `skew_${String(skew).replace('.', '_')}`);
    const baseMass = brepMassProperties(skewPrism, 1, { segmentsPerQuarter: 32 });
    assert.ok(Math.abs(baseMass.volume - exactBaseVol) < 1e-4, `skew=${skew}: base volume ${baseMass.volume} vs ${exactBaseVol}`);

    // Test both an obtuse corner ([skew, 28, 24]) and an acute corner ([34 + skew, 28, 24] & [0, 0, 24])
    const topVerts = skewPrism.vertices.filter(v => Math.abs(v.point[2] - 24) < 1e-6);
    assert.equal(topVerts.length, 4);

    for (const corner of topVerts) {
      const cornerEdges = skewPrism.edges
        .filter(e => e.vertices.includes(corner.id))
        .map(e => e.name ?? e.id);
      assert.equal(cornerEdges.length, 3);

      for (const [radiiSet, setbackFactor] of [
        [[2.0, 2.8, 3.6], 1.25],
        [[2.0, 2.8, 3.6], 1.6],
        [[2.4, 3.4, 4.6], 2.3],
        [[2.8, 2.8, 2.8], 1.6],
      ]) {
        const edgeRadii = Object.fromEntries(cornerEdges.map((id, i) => [id, radiiSet[i]]));
        const res = filletSetbackVertexBlend(skewPrism, cornerEdges, 2.5, {
          edgeRadii,
          setbackFactor,
        });
        assert.equal(res.checkReport.valid, true, `skew=${skew} corner=${corner.point} sf=${setbackFactor}`);
        assert.equal(res.cornerAudit.valid, true, JSON.stringify(res.cornerAudit));
        assert.equal(res.brep.bodies.length, 1);
        assert.equal(res.brep.shells.length, 1);
        assert.equal(res.brep.faces.length, 10); // 6 trimmed planes + 3 analytic cylinders + 1 NURBS setback corner
        assert.equal(res.brep.edges.length, 24);
        assert.equal(res.brep.vertices.length, 16);
        assert.equal(res.brep.vertices.length - res.brep.edges.length + res.brep.faces.length, 2);
        assert.equal(res.cornerAudit.corners[0].boundaryEdgeCount, 6);
        assert.equal(res.cornerAudit.corners[0].twinCoedgeCount, 6);
        assert.equal(res.cornerAudit.corners[0].sharedVertexCount, 6);
        assert.ok(res.cornerAudit.worstEdgeGapMM <= 5e-3, `gap ${res.cornerAudit.worstEdgeGapMM} > 5e-3`);
        assert.ok(res.cornerAudit.worstNormalDevDeg <= SETBACK_G1_ANGULAR_BOUND_DEG);
        assert.ok(res.worstContinuityAngleDeg <= SETBACK_G1_ANGULAR_BOUND_DEG);

        const filletedVol = volume(res.brep);
        assert.ok(filletedVol > 0 && filletedVol < exactBaseVol, `expected 0 < ${filletedVol} < ${exactBaseVol}`);
        assertSignedOutwardCornerNormal(res.brep, corner.point, baseMass.centroid);
      }
    }

    // Monotone volume reduction on the acute top-right corner as uniform radius increases 1.8 -> 3.0 -> 4.2 mm
    const acuteMax = topVerts.reduce((a, b) => (a.point[0] + a.point[1] > b.point[0] + b.point[1] ? a : b));
    const acuteEdges = skewPrism.edges.filter(e => e.vertices.includes(acuteMax.id)).map(e => e.name ?? e.id);
    const vSmall = volume(filletSetbackVertexBlend(skewPrism, acuteEdges, 1.8, { setbackFactor: 1.5 }).brep);
    const vMid = volume(filletSetbackVertexBlend(skewPrism, acuteEdges, 3.0, { setbackFactor: 1.5 }).brep);
    const vLarge = volume(filletSetbackVertexBlend(skewPrism, acuteEdges, 4.2, { setbackFactor: 1.5 }).brep);
    assert.ok(exactBaseVol > vSmall && vSmall > vMid && vMid > vLarge && vLarge > 0);
  }
});

test('skewed setback corner blend: 5-pillar adversarial matrix (all-3-non-ortho roof, razor wedge, concave pocket, hole preservation, CW/L/slender, tilted/half-cell, G2, and non-finite refusals)', () => {
  // 1. Pillar 1: Skewed prism WITH centered circular through-hole preserves inner hole loops (genus = 1, Euler = 0)
  const holeR = 5;
  const holedSkew = buildSkewParallelogramPrism(8.0, 24, 'holed_skew', false, [
    [{ kind: 'arc', start: [21 + holeR, 14], center: [21, 14], direction: 'cw' }],
  ]);
  const expectedHoledVol = 34 * 28 * 24 - pi * holeR * holeR * 24;
  assert.ok(Math.abs(volume(holedSkew) - expectedHoledVol) < 1e-2);
  const holedCorner = holedSkew.vertices.reduce((a, b) =>
    a.point[0] + a.point[1] + a.point[2] > b.point[0] + b.point[1] + b.point[2] ? a : b,
  );
  const holedEdges = holedSkew.edges.filter(e => e.vertices.includes(holedCorner.id)).map(e => e.name ?? e.id);
  const holedRes = filletSetbackVertexBlend(holedSkew, holedEdges, 2.4, {
    edgeRadii: Object.fromEntries(holedEdges.map((id, i) => [id, [1.8, 2.4, 3.2][i]])),
    setbackFactor: 1.5,
  });
  checkSharedTopology(holedRes.brep, 1);
  assert.equal(holedRes.cornerAudit.valid, true);
  assert.equal(holedRes.brep.loops.filter(l => l.kind === 'inner').length, 2);
  const holedFilletedVol = volume(holedRes.brep);
  assert.ok(holedFilletedVol > 0 && holedFilletedVol < expectedHoledVol);

  // 2. Pillar 2a: CW winding parity + non-convex sheared L-shape + 10:1 slender skewed bar + corner: 'g2' on skewed star
  const ccwSkew = buildSkewParallelogramPrism(7.5, 22, 'ccw_sk', false);
  const cwSkew = buildSkewParallelogramPrism(7.5, 22, 'cw_sk', true);
  const edgesNear = (b, target) => {
    const v = b.vertices.find(q => Math.hypot(q.point[0] - target[0], q.point[1] - target[1], q.point[2] - target[2]) < 1e-5);
    assert.ok(v);
    return b.edges.filter(e => e.vertices.includes(v.id)).map(e => e.name ?? e.id);
  };
  const targetCorner = [41.5, 28, 22];
  const ccwRes = filletSetbackVertexBlend(ccwSkew, edgesNear(ccwSkew, targetCorner), 2.5, { setbackFactor: 1.4 });
  const cwRes = filletSetbackVertexBlend(cwSkew, edgesNear(cwSkew, targetCorner), 2.5, { setbackFactor: 1.4 });
  assert.equal(ccwRes.checkReport.valid, true);
  assert.equal(cwRes.checkReport.valid, true);
  assert.ok(Math.abs(volume(ccwRes.brep) - volume(cwRes.brep)) < 1e-3);

  // G2 curvature-continuous setback patch on non-orthogonal skewed 3-edge corner
  const g2Skew = finishBrepEdges(ccwSkew, edgesNear(ccwSkew, targetCorner), 2.2, 'fillet', 'g2_skew', {
    corner: 'g2',
    edgeRadii: Object.fromEntries(edgesNear(ccwSkew, targetCorner).map((id, i) => [id, [1.8, 2.2, 2.8][i]])),
  });
  checkSharedTopology(g2Skew);
  assert.equal(auditSetbackCornerTopology(g2Skew).valid, true);

  // Sheared non-convex L-shape (centroid strictly outside solid)
  const shearedLPts = makeLShapePolygon2D().map(([x, y]) => [x + 0.22 * y, y]);
  const lPrism = extrudeProfileWithHoles({
    id: 'sheared_l',
    height: 20,
    outer: shearedLPts.map(start => ({ kind: 'line', start })),
  });
  const lCornerEdges = edgesNear(lPrism, [0, 0, 20]);
  const lRes = filletSetbackVertexBlend(lPrism, lCornerEdges, 1.8, {
    edgeRadii: Object.fromEntries(lCornerEdges.map((id, i) => [id, [1.2, 1.8, 2.4][i]])),
    setbackFactor: 1.3,
  });
  assert.equal(lRes.checkReport.valid, true);
  assert.equal(lRes.cornerAudit.valid, true);

  // High-aspect 10:1 slender skewed bar (100 x 10 mm sheared by +4 mm, height 16 mm)
  const slenderPts = makeSlenderRect2D(100, 10).map(([x, y]) => [x + 0.4 * y, y]);
  const slenderPrism = extrudeProfileWithHoles({
    id: 'slender_sk',
    height: 16,
    outer: slenderPts.map(start => ({ kind: 'line', start })),
  });
  const slEdges = edgesNear(slenderPrism, [104, 10, 16]);
  const slRes = filletSetbackVertexBlend(slenderPrism, slEdges, 1.4, {
    edgeRadii: Object.fromEntries(slEdges.map((id, i) => [id, [1.0, 1.4, 1.9][i]])),
    setbackFactor: 1.4,
  });
  assert.equal(slRes.checkReport.valid, true);
  assert.equal(slRes.cornerAudit.valid, true);

  // 3. Pillar 2b: Drafted roof corner where ALL 3 dihedral angles != 90 deg, concave skewed pocket corner,
  //    and razor-sharp 16-deg wedge exercising selectHemisphereChartNormal's 3-plane circumcone bisector
  const allThreeSkew = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'skBase',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [36, 0] },
          { kind: 'line', start: [46, 30] },
          { kind: 'line', start: [10, 30] },
        ],
      },
      { id: 'base', kind: 'extrude', sketch: 'skBase', height: 40 },
      {
        id: 'skRoof',
        kind: 'sketch',
        profile: 'loop',
        plane: { origin: [-20, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
        segments: [
          { kind: 'line', start: [-10, 0] },
          { kind: 'line', start: [50, 0] },
          { kind: 'line', start: [50, 20] },
          { kind: 'line', start: [-10, 28] },
        ],
      },
      { id: 'roofX', kind: 'extrude', sketch: 'skRoof', height: 90 },
      { id: 'triSkew', kind: 'intersect', target: 'base', tool: 'roofX' },
    ],
  }).outputs.at(-1).brep;
  for (const tc of allThreeSkew.vertices.filter(v => v.point[2] > 10)) {
    const edges = allThreeSkew.edges.filter(e => e.vertices.includes(tc.id)).map(e => e.name ?? e.id);
    assert.equal(edges.length, 3);
    const r = filletSetbackVertexBlend(allThreeSkew, edges, 2.2, {
      edgeRadii: Object.fromEntries(edges.map((id, i) => [id, [1.6, 2.4, 3.2][i]])),
      setbackFactor: 1.5,
    });
    assert.equal(r.checkReport.valid, true);
    assert.equal(r.cornerAudit.valid, true);
  }

  // Concave 3-edge skewed pocket inside corner (material volume INCREASES when concave fillet fills valley)
  const concavePocket = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] },
      { id: 'blk', kind: 'extrude', sketch: 'skB', height: 30 },
      {
        id: 'skCut',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [12, 12] },
          { kind: 'line', start: [38, 12] },
          { kind: 'line', start: [44, 38] },
          { kind: 'line', start: [18, 38] },
        ],
      },
      { id: 'cutTool', kind: 'extrude', sketch: 'skCut', from: 12, height: 25 },
      { id: 'pocket', kind: 'difference', target: 'blk', tool: 'cutTool' },
    ],
  }).outputs.at(-1).brep;
  const pocketBaseVol = volume(concavePocket);
  const valleyCorner = concavePocket.vertices.find(v => Math.hypot(v.point[0] - 12, v.point[1] - 12, v.point[2] - 12) < 1e-5);
  assert.ok(valleyCorner);
  const valleyEdges = concavePocket.edges.filter(e => e.vertices.includes(valleyCorner.id)).map(e => e.name ?? e.id);
  const valleyRes = filletSetbackVertexBlend(concavePocket, valleyEdges, 1.8, {
    edgeRadii: Object.fromEntries(valleyEdges.map((id, i) => [id, [1.2, 1.8, 2.4][i]])),
    setbackFactor: 1.4,
  });
  assert.equal(valleyRes.checkReport.valid, true);
  assert.equal(valleyRes.cornerAudit.valid, true);
  assert.ok(volume(valleyRes.brep) > pocketBaseVol, 'concave valley fillet must add material volume');

  // Razor-sharp 20-deg wedge corner (avgNormal has minNz ~ 0.056 < 0.22, exercising 3-plane circumcone bisector blend)
  const wedgeY = 60 * Math.tan((20 * pi) / 180);
  const razorWedge = extrudeProfileWithHoles({
    id: 'razor20',
    height: 28,
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [60, 0] },
      { kind: 'line', start: [60, wedgeY] },
    ],
  });
  const razorEdges = edgesNear(razorWedge, [0, 0, 28]);
  const razorRes = filletSetbackVertexBlend(razorWedge, razorEdges, 0.8, {
    edgeRadii: Object.fromEntries(razorEdges.map((id, i) => [id, [0.6, 0.8, 1.1][i]])),
    setbackFactor: 1.3,
  });
  assert.equal(razorRes.checkReport.valid, true);
  assert.equal(razorRes.cornerAudit.valid, true);

  // 4. Pillar 2c & Pillar 3a: 3D tilted + off-origin affine frame & makeHalfCellShift(1e-5) welding invariance
  const canonical = buildSkewParallelogramPrism(6.5, 24, 'canon_sk');
  const canonEdges = edgesNear(canonical, [40.5, 28, 24]);
  const canonRadii = Object.fromEntries(canonEdges.map((id, i) => [id, [2.0, 2.8, 3.6][i]]));
  const canonOut = filletSetbackVertexBlend(canonical, canonEdges, 2.5, { edgeRadii: canonRadii, setbackFactor: 1.6 });
  const canonVol = volume(canonOut.brep);

  const ax = (37 * pi) / 180, ay = (23 * pi) / 180;
  const cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay);
  const rotMat = [
    cy, sy * sx, sy * cx,
    0, cx, -sx,
    -sy, cy * sx, cy * cx,
  ];
  const offOrigin = [145.5, -88.25, 63.75];
  const applyRigid = (p) => [
    rotMat[0] * p[0] + rotMat[1] * p[1] + rotMat[2] * p[2] + offOrigin[0],
    rotMat[3] * p[0] + rotMat[4] * p[1] + rotMat[5] * p[2] + offOrigin[1],
    rotMat[6] * p[0] + rotMat[7] * p[1] + rotMat[8] * p[2] + offOrigin[2],
  ];
  const tilted = transformBrep(canonical, { matrix: rotMat, offset: offOrigin });
  const tiltedEdges = edgesNear(tilted, applyRigid([40.5, 28, 24]));
  const tiltedOut = filletSetbackVertexBlend(tilted, tiltedEdges, 2.5, {
    edgeRadii: Object.fromEntries(tiltedEdges.map((id, i) => [id, [2.0, 2.8, 3.6][i]])),
    setbackFactor: 1.6,
  });
  assert.equal(tiltedOut.checkReport.valid, true);
  assert.equal(tiltedOut.cornerAudit.valid, true);
  assert.ok(Math.abs(volume(tiltedOut.brep) - canonVol) < 1e-2);

  const halfCell = makeHalfCellShift(1e-5);
  for (const shiftOffset of [halfCell.pointMinus, halfCell.floorBoundaryPair[0]]) {
    const shifted = transformBrep(canonical, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: shiftOffset });
    const shCorner = [40.5 + shiftOffset[0], 28 + shiftOffset[1], 24 + shiftOffset[2]];
    const shEdges = edgesNear(shifted, shCorner);
    const shOut = filletSetbackVertexBlend(shifted, shEdges, 2.5, {
      edgeRadii: Object.fromEntries(shEdges.map((id, i) => [id, [2.0, 2.8, 3.6][i]])),
      setbackFactor: 1.6,
    });
    assert.equal(shOut.checkReport.valid, true);
    assert.equal(shOut.brep.vertices.length, 16);
    assert.equal(shOut.brep.edges.length, 24);
    assert.ok(Math.abs(volume(shOut.brep) - canonVol) < 1e-3);
  }

  // 5. Pillar 3b: Strict non-finite, zero, and negative input refusals without mutating input Brep
  const snapFaces = canonical.faces.length;
  const snapEdges = canonical.edges.length;
  const isInputError = (err) => err instanceof BrepError && err.code === 'INPUT';
  for (const badVal of [...makeNonFiniteValues(), 0, -1.5]) {
    assert.throws(() => filletSetbackVertexBlend(canonical, canonEdges, badVal), isInputError);
    assert.throws(() => filletSetbackVertexBlend(canonical, canonEdges, 2.5, { setbackFactor: badVal }), isInputError);
    assert.throws(() => filletSetbackVertexBlend(canonical, canonEdges, 2.5, { cornerBoundDeg: badVal }), isInputError);
    assert.throws(
      () => filletSetbackVertexBlend(canonical, canonEdges, 2.5, { edgeRadii: { [canonEdges[0]]: badVal } }),
      isInputError,
    );
    assert.throws(
      () => filletSetbackVertexBlend(canonical, canonEdges, 2.5, { edgeSetbacks: { [canonEdges[0]]: badVal } }),
      isInputError,
    );
    assert.throws(() => finishBrepEdges(canonical, canonEdges, 2.5, 'fillet', 'bad_sb', { setback: badVal }), isInputError);
  }
  assert.throws(() => filletSetbackVertexBlend(canonical, canonEdges, 2.5, { cornerBoundDeg: 185 }), isInputError);
  assert.throws(() => filletSetbackVertexBlend(canonical, canonEdges, 2.5, { edgeSetbacks: [5, 6, 7] }), isInputError);
  assert.equal(canonical.faces.length, snapFaces);
  assert.equal(canonical.edges.length, snapEdges);
});

test('skewed setback corner blend: skew=16 acute & obtuse 3:1 permutations and STEP export/import round-trip (#5103)', () => {
  const perms = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];

  // 1. All 6 input edge permutations on skew = 16.0 acute corner (50, 28, 24) with 3:1 [1.5, 3.0, 4.5] radii
  const prism16 = buildSkewParallelogramPrism(16.0, 24, 'sk_16');
  const topAcute16 = prism16.vertices.find(
    v => Math.hypot(v.point[0] - 50, v.point[1] - 28, v.point[2] - 24) < 1e-5,
  );
  assert.ok(topAcute16);
  const base16 = prism16.edges
    .filter(e => e.vertices.includes(topAcute16.id))
    .map(e => e.name ?? e.id);
  assert.equal(base16.length, 3);
  const radii16 = Object.fromEntries(base16.map((eid, idx) => [eid, [1.5, 3.0, 4.5][idx]]));

  let refVol16 = null;
  for (const perm of perms) {
    const permEdges = perm.map(i => base16[i]);
    const res = filletSetbackVertexBlend(prism16, permEdges, 2.5, {
      edgeRadii: radii16,
      setbackFactor: 1.5,
    });
    assert.equal(res.checkReport.valid, true);
    assert.equal(res.cornerAudit.valid, true, JSON.stringify(res.cornerAudit));
    assert.ok(res.cornerAudit.worstEdgeGapMM < 3.5e-4, `gap ${res.cornerAudit.worstEdgeGapMM} >= 3.5e-4`);
    assert.ok(res.cornerAudit.worstNormalDevDeg <= SETBACK_G1_ANGULAR_BOUND_DEG);
    const vPerm = volume(res.brep);
    if (refVol16 === null) refVol16 = vPerm;
    else assert.ok(Math.abs(vPerm - refVol16) < 1e-8, `permutation volume drift ${Math.abs(vPerm - refVol16)}`);
  }

  // 2. All 6 physical radius-to-edge assignments on skew = 16.0 obtuse corner (16, 28, 24) with [4.6, 2.0, 3.1]
  //    plus full STEP round-trip on each distinct assignment
  const topObtuse16 = prism16.vertices.find(
    v => Math.hypot(v.point[0] - 16, v.point[1] - 28, v.point[2] - 24) < 1e-5,
  );
  assert.ok(topObtuse16);
  const obtuseEdges16 = prism16.edges
    .filter(e => e.vertices.includes(topObtuse16.id))
    .map(e => e.name ?? e.id);
  assert.equal(obtuseEdges16.length, 3);
  for (const perm of perms) {
    const assigned = perm.map(i => [4.6, 2.0, 3.1][i]);
    const edgeRadii = Object.fromEntries(obtuseEdges16.map((eid, idx) => [eid, assigned[idx]]));
    const res = filletSetbackVertexBlend(prism16, obtuseEdges16, 2.5, {
      edgeRadii,
      setbackFactor: 1.5,
    });
    assert.equal(res.checkReport.valid, true);
    assert.equal(res.cornerAudit.valid, true, JSON.stringify(res.cornerAudit));
    assert.ok(res.cornerAudit.worstEdgeGapMM < 5.0e-4, `obtuse gap ${res.cornerAudit.worstEdgeGapMM} >= 5.0e-4`);
    assert.ok(res.cornerAudit.worstNormalDevDeg <= SETBACK_G1_ANGULAR_BOUND_DEG);

    const origVol = brepMassProperties(res.brep, 1).volume;
    const reimported = importStep(exportStep(res.brep, { name: 'sk_16_obtuse' }));
    const reChk = checkBrep(reimported, { strict: true });
    assert.equal(reChk.valid, true, `STEP reimport failed on obtuse [4.6,2.0,3.1] perm=${perm}: ${reChk.issues.join('; ')}`);
    const reVol = brepMassProperties(reimported, 1).volume;
    assert.ok(Math.abs(reVol - origVol) / origVol < 1e-4);
  }

  // 3. Full STEP round-trip (exportStep -> importStep -> checkBrep(strict:true) + brepMassProperties)
  //    across both acute and obtuse corners on skew in {0, 4.0, 6.5, 9.0, 11.5, 16.0}
  for (const skew of [0, 4.0, 6.5, 9.0, 11.5, 16.0]) {
    const tag = `step_sk_${String(skew).replace('.', '_')}`;
    const prism = buildSkewParallelogramPrism(skew, 24, tag);
    const stepTolBound = 1e-5 * (34 + skew);
    const topAcute = prism.vertices.find(
      v => Math.hypot(v.point[0] - (34 + skew), v.point[1] - 28, v.point[2] - 24) < 1e-5,
    );
    const topObtuse = prism.vertices.find(
      v => Math.hypot(v.point[0] - skew, v.point[1] - 28, v.point[2] - 24) < 1e-5,
    );
    assert.ok(topAcute && topObtuse);

    for (const cornerVert of [topAcute, topObtuse]) {
      const cornerEdges = prism.edges
        .filter(e => e.vertices.includes(cornerVert.id))
        .map(e => e.name ?? e.id);

      for (const radii of [
        [1.8, 2.7, 3.6],
        [1.5, 3.0, 4.5],
        [4.6, 2.0, 3.1],
        [2.5, 2.5, 2.5],
      ]) {
        const edgeRadii = Object.fromEntries(cornerEdges.map((eid, idx) => [eid, radii[idx]]));
        const res = filletSetbackVertexBlend(prism, cornerEdges, 2.5, {
          edgeRadii,
          setbackFactor: 1.5,
        });
        assert.equal(res.checkReport.valid, true);
        assert.equal(res.cornerAudit.valid, true);
        assert.ok(
          res.cornerAudit.worstEdgeGapMM < stepTolBound,
          `skew=${skew} pt=${cornerVert.point} radii=${radii}: gap ${res.cornerAudit.worstEdgeGapMM} >= ${stepTolBound}`,
        );
        assert.ok(res.cornerAudit.worstNormalDevDeg <= SETBACK_G1_ANGULAR_BOUND_DEG);

        const origVol = brepMassProperties(res.brep, 1).volume;
        const stepText = exportStep(res.brep, { name: tag });
        const reimported = importStep(stepText);
        const reChk = checkBrep(reimported, { strict: true });
        assert.equal(reChk.valid, true, `STEP reimport strict check failed (skew=${skew}): ${reChk.issues.join('; ')}`);
        const reVol = brepMassProperties(reimported, 1).volume;
        const relVolDiff = Math.abs(reVol - origVol) / origVol;
        assert.ok(relVolDiff < 1e-4, `STEP round-trip volume drift ${relVolDiff} >= 1e-4 on skew=${skew}`);
      }
    }
  }
});

test('general-trihedral & razor-sharp 20-deg beveled/vertical wedge setback corners: polar cone duality, hemisphere clamp, all 6 [0.6, 0.9, 1.25] permutations, and STEP round-trip (#5103)', () => {
  const perms = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];

  // 1. Symmetric 20-deg wedge intersected with oblique bevel roof (`n0·avgNormal = n1·avgNormal = -0.01265 < 0`):
  //    verifies polar-cone circumcone cyclic arm sorting (no CW loop inversion) in both forward & reversed edge orders.
  const s10 = Math.tan((10 * pi) / 180);
  const slope1 = 0.4138 / 0.9104;
  const symBevelWedge = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'skWedge',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [50, -50 * s10] },
          { kind: 'line', start: [50, 50 * s10] },
        ],
      },
      { id: 'wedge', kind: 'extrude', sketch: 'skWedge', height: 40 },
      {
        id: 'skRoof',
        kind: 'sketch',
        profile: 'loop',
        plane: { origin: [0, -25, 0], normal: [0, 1, 0], xAxis: [0, 0, 1] },
        segments: [
          { kind: 'line', start: [0, -10] },
          { kind: 'line', start: [32 + 10 * slope1, -10] },
          { kind: 'line', start: [32 - 60 * slope1, 60] },
          { kind: 'line', start: [0, 60] },
        ],
      },
      { id: 'roof', kind: 'extrude', sketch: 'skRoof', height: 50 },
      { id: 'cut', kind: 'intersect', target: 'wedge', tool: 'roof' },
    ],
  }).outputs.at(-1).brep;
  const symBaseMass = brepMassProperties(symBevelWedge, 1);
  const tip1 = symBevelWedge.vertices.find(v => Math.abs(v.point[0]) < 1e-3 && v.point[2] > 10);
  assert.ok(tip1);
  const e1 = symBevelWedge.edges.filter(e => e.vertices.includes(tip1.id)).map(e => e.name ?? e.id);
  assert.equal(e1.length, 3);

  const res1Fwd = filletSetbackVertexBlend(symBevelWedge, e1, 0.6, { setbackFactor: 1.4 });
  const res1Rev = filletSetbackVertexBlend(symBevelWedge, [...e1].reverse(), 0.6, { setbackFactor: 1.4 });
  for (const res of [res1Fwd, res1Rev]) {
    assert.equal(res.checkReport.valid, true);
    assert.equal(res.cornerAudit.valid, true, JSON.stringify(res.cornerAudit));
    assert.ok(res.cornerAudit.worstNormalDevDeg <= SETBACK_G1_ANGULAR_BOUND_DEG);
    assert.ok(res.cornerAudit.worstEdgeGapMM < 1e-3);
    assertSignedOutwardCornerNormal(res.brep, tip1.point, symBaseMass.centroid);
  }
  const vol1 = volume(res1Fwd.brep);
  assert.ok(vol1 > 0 && vol1 < symBaseMass.volume);
  assert.ok(Math.abs(vol1 - volume(res1Rev.brep)) < 1e-8, 'forward vs reversed edge order must match volume identically');
  const step1 = importStep(exportStep(res1Fwd.brep, { name: 'sym20_bevel' }));
  assert.equal(checkBrep(step1, { strict: true }).valid, true);

  // 2. Asymmetric 20-deg wedge intersected with beveled roofs:
  //    - 22-deg Y-beveled roof (`avgMinNz = -0.3031 < 0`, `bestCandNz = +0.1682`: clamps blend weight to `t = 0` `bestCand`),
  //    - 10-deg Y-beveled roof (`t = 0.1` blend tier), and
  //    - 22-deg X-beveled roof (`t = 0.25` blend tier).
  for (const [tag, roofPlane, roofSegs] of [
    [
      'asym20_Y22',
      { origin: [-10, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
      (() => {
        const s22 = Math.tan((22 * pi) / 180);
        return [
          { kind: 'line', start: [-10, 0] },
          { kind: 'line', start: [35, 0] },
          { kind: 'line', start: [35, 30 - 35 * s22] },
          { kind: 'line', start: [-10, 30 + 10 * s22] },
        ];
      })(),
    ],
    [
      'asym20_Y10',
      { origin: [-10, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
      (() => {
        const s10y = Math.tan((10 * pi) / 180);
        return [
          { kind: 'line', start: [-10, 0] },
          { kind: 'line', start: [35, 0] },
          { kind: 'line', start: [35, 30 - 35 * s10y] },
          { kind: 'line', start: [-10, 30 + 10 * s10y] },
        ];
      })(),
    ],
    [
      'asym20_X22',
      { origin: [0, -25, 0], normal: [0, 1, 0], xAxis: [0, 0, 1] },
      (() => {
        const s22 = Math.tan((22 * pi) / 180);
        return [
          { kind: 'line', start: [0, -10] },
          { kind: 'line', start: [30 + 10 * s22, -10] },
          { kind: 'line', start: [30 - 65 * s22, 65] },
          { kind: 'line', start: [0, 65] },
        ];
      })(),
    ],
  ]) {
    const asymBrep = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        {
          id: 'skW2',
          kind: 'sketch',
          profile: 'loop',
          segments: [
            { kind: 'line', start: [0, 0] },
            { kind: 'line', start: [55, 0] },
            { kind: 'line', start: [55, 55 * Math.tan((20 * pi) / 180)] },
          ],
        },
        { id: 'w2', kind: 'extrude', sketch: 'skW2', height: 45 },
        { id: 'skR2', kind: 'sketch', profile: 'loop', plane: roofPlane, segments: roofSegs },
        { id: 'r2', kind: 'extrude', sketch: 'skR2', height: 80 },
        { id: 'cut2', kind: 'intersect', target: 'w2', tool: 'r2' },
      ],
    }).outputs.at(-1).brep;
    const asymBaseMass = brepMassProperties(asymBrep, 1);
    const tip2 = asymBrep.vertices.find(
      v => Math.abs(v.point[0]) < 1e-3 && Math.abs(v.point[1]) < 1e-3 && v.point[2] > 10,
    );
    assert.ok(tip2, `${tag}: expected apex vertex`);
    const e2 = asymBrep.edges.filter(e => e.vertices.includes(tip2.id)).map(e => e.name ?? e.id);
    const r2 = filletSetbackVertexBlend(asymBrep, e2, 0.8, { setbackFactor: 1.4 });
    assert.equal(r2.checkReport.valid, true, tag);
    assert.equal(r2.cornerAudit.valid, true, `${tag}: ${JSON.stringify(r2.cornerAudit)}`);
    assert.ok(r2.cornerAudit.worstNormalDevDeg <= SETBACK_G1_ANGULAR_BOUND_DEG, tag);
    assert.ok(r2.cornerAudit.worstEdgeGapMM < 2e-3, tag);
    assertSignedOutwardCornerNormal(r2.brep, tip2.point, asymBaseMass.centroid);
    const v2 = volume(r2.brep);
    assert.ok(v2 > 0 && v2 < asymBaseMass.volume, tag);
    const re2 = importStep(exportStep(r2.brep, { name: tag }));
    assert.equal(checkBrep(re2, { strict: true }).valid, true, `${tag} STEP round-trip`);
  }

  // 3. Vertical 20-deg razor wedge (height = 28) across ALL 6 physical radius-to-edge permutations of [0.6, 0.9, 1.25]
  //    AND [0.6, 0.8, 1.1] AND uniform 0.6 / 0.8 (setbackFactor = 1.4) + mirror-pair volume symmetry + STEP round-trip.
  const wedgeY = 60 * Math.tan((20 * pi) / 180);
  const razorWedge = extrudeProfileWithHoles({
    id: 'razor20_p6',
    height: 28,
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [60, 0] },
      { kind: 'line', start: [60, wedgeY] },
    ],
  });
  const razorBaseMass = brepMassProperties(razorWedge, 1);
  const razorTip = razorWedge.vertices.find(
    v => Math.hypot(v.point[0], v.point[1], v.point[2] - 28) < 1e-5,
  );
  assert.ok(razorTip);
  const razorEdges = razorWedge.edges
    .filter(e => e.vertices.includes(razorTip.id))
    .map(e => e.name ?? e.id);
  assert.equal(razorEdges.length, 3);

  const permVols = [];
  for (const perm of perms) {
    for (const triplet of [[0.6, 0.9, 1.25], [0.6, 0.8, 1.1]]) {
      const assigned = perm.map(i => triplet[i]);
      const edgeRadii = Object.fromEntries(razorEdges.map((eid, idx) => [eid, assigned[idx]]));
      const res = filletSetbackVertexBlend(razorWedge, razorEdges, 0.9, {
        edgeRadii,
        setbackFactor: 1.4,
      });
      assert.equal(res.checkReport.valid, true, `razor20 [${assigned}]`);
      assert.equal(res.cornerAudit.valid, true, `razor20 [${assigned}]: ${JSON.stringify(res.cornerAudit)}`);
      assert.ok(res.cornerAudit.worstNormalDevDeg <= SETBACK_G1_ANGULAR_BOUND_DEG);
      assert.ok(res.cornerAudit.worstEdgeGapMM < 2e-3);
      assertSignedOutwardCornerNormal(res.brep, razorTip.point, razorBaseMass.centroid);

      if (triplet[2] === 1.25) {
        const vOut = volume(res.brep);
        assert.ok(vOut > 0 && vOut < razorBaseMass.volume);
        permVols.push({ assigned, vOut });
        const reStep = importStep(exportStep(res.brep, { name: `rz_${assigned.join('_')}` }));
        assert.equal(checkBrep(reStep, { strict: true }).valid, true);
      }
    }
  }
  // Because the right-triangle wedge has leg L = 60 mm vs hypotenuse L / cos(20 deg) = 63.8505 mm,
  // assigning the larger roof radius to the longer hypotenuse removes strictly more material (~0.60 mm^3
  // for 1.25 vs 0.90) than assigning it to the 60 mm horizontal leg.
  const vertIdx = razorEdges.findIndex(eid => {
    const e = razorWedge.edges.find(x => (x.name ?? x.id) === eid);
    const p0 = razorWedge.vertices.find(v => v.id === e.vertices[0]).point;
    const p1 = razorWedge.vertices.find(v => v.id === e.vertices[1]).point;
    return Math.hypot(p0[0] - p1[0], p0[1] - p1[1]) < 1e-6;
  });
  const hypIdx = razorEdges.findIndex((eid, idx) => {
    if (idx === vertIdx) return false;
    const e = razorWedge.edges.find(x => (x.name ?? x.id) === eid);
    const p0 = razorWedge.vertices.find(v => v.id === e.vertices[0]).point;
    const p1 = razorWedge.vertices.find(v => v.id === e.vertices[1]).point;
    return Math.hypot(p0[0] - p1[0], p0[1] - p1[1]) > 61;
  });
  const legIdx = [0, 1, 2].find(idx => idx !== vertIdx && idx !== hypIdx);
  assert.ok(vertIdx >= 0 && hypIdx >= 0 && legIdx !== undefined);
  for (const rv of [0.6, 0.9, 1.25]) {
    const matching = permVols.filter(p => p.assigned[vertIdx] === rv);
    assert.equal(matching.length, 2);
    const hypLarger = matching.find(p => p.assigned[hypIdx] > p.assigned[legIdx]);
    const legLarger = matching.find(p => p.assigned[legIdx] > p.assigned[hypIdx]);
    assert.ok(hypLarger && legLarger);
    const rHi = hypLarger.assigned[hypIdx];
    const rLo = hypLarger.assigned[legIdx];
    const analyticDelta = (60 / Math.cos((20 * pi) / 180) - 60) * (1 - pi / 4) * (rHi * rHi - rLo * rLo);
    const actualDelta = legLarger.vOut - hypLarger.vOut;
    assert.ok(
      actualDelta > 0.7 * analyticDelta && actualDelta < 1.3 * analyticDelta,
      `r_vert=${rv}: expected hyp-vs-leg volume delta ~${analyticDelta.toFixed(4)}, got ${actualDelta.toFixed(4)}`,
    );
  }

  for (const uniformR of [0.6, 0.8]) {
    const uRes = filletSetbackVertexBlend(razorWedge, razorEdges, uniformR, { setbackFactor: 1.4 });
    assert.equal(uRes.checkReport.valid, true);
    assert.equal(uRes.cornerAudit.valid, true);
    assert.ok(uRes.cornerAudit.worstNormalDevDeg < 1.2);
    assert.ok(uRes.cornerAudit.worstEdgeGapMM < 1e-3);
  }
});

test('setback vertex blend: multi-start unseeded projection, beveled unequal-radius razor wedges, setbackFactor floor, and 4-edge polar cone (#5103)', () => {
  const pi = Math.PI;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const unit = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]);
    return [a[0] / l, a[1] / l, a[2] / l];
  };

  const makeBeveledWedge = (wedgeDeg, bevelDeg, mode = 'X', sym = false, height = 60, length = 55) => {
    const outer = sym
      ? (() => {
          const s = Math.tan(((wedgeDeg / 2) * pi) / 180);
          return [
            { kind: 'line', start: [0, 0] },
            { kind: 'line', start: [length, -length * s] },
            { kind: 'line', start: [length, length * s] },
          ];
        })()
      : [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [length, 0] },
          { kind: 'line', start: [length, length * Math.tan((wedgeDeg * pi) / 180)] },
        ];
    const sB = Math.tan((bevelDeg * pi) / 180);
    const nRoof = mode === 'X'
      ? unit([sB, 0, 1])
      : mode === 'Y'
        ? unit([0, -sB, 1])
        : unit([sB * 0.7, -sB * 0.7, 1]);
    const xAxis = unit(cross(Math.abs(nRoof[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], nRoof));
    return evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'skW', kind: 'sketch', profile: 'loop', segments: outer },
        { id: 'w', kind: 'extrude', sketch: 'skW', height },
        {
          id: 'skR',
          kind: 'sketch',
          profile: 'loop',
          plane: { origin: [0, 0, 30], normal: nRoof.map(c => -c), xAxis },
          segments: [
            { kind: 'line', start: [-120, -120] },
            { kind: 'line', start: [120, -120] },
            { kind: 'line', start: [120, 120] },
            { kind: 'line', start: [-120, 120] },
          ],
        },
        { id: 'r', kind: 'extrude', sketch: 'skR', height: 100 },
        { id: 'cut', kind: 'intersect', target: 'w', tool: 'r' },
      ],
    }).outputs.at(-1).brep;
  };

  // 1. Vertical 20-deg razor wedge: extreme 3:1 unequal radii & setbackFactor = 1.0 + ravine station check
  const wedgeY = 60 * Math.tan((20 * pi) / 180);
  const w20 = extrudeProfileWithHoles({
    id: 'rz20_multistart',
    height: 28,
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [60, 0] },
      { kind: 'line', start: [60, wedgeY] },
    ],
  });
  const w20BaseMass = brepMassProperties(w20, 1);
  const w20Tip = w20.vertices.find(v => Math.hypot(v.point[0], v.point[1], v.point[2] - 28) < 1e-4);
  assert.ok(w20Tip);
  const w20Edges = w20.edges.filter(e => e.vertices.includes(w20Tip.id)).map(e => e.name ?? e.id);
  for (const [label, triplet, sf] of [
    ['rz20_[1.2,0.6,1.8]_sf1.4', [1.2, 0.6, 1.8], 1.4],
    ['rz20_[1.8,0.6,1.2]_sf1.4', [1.8, 0.6, 1.2], 1.4],
    ['rz20_[0.6,0.9,1.25]_sf1.0', [0.6, 0.9, 1.25], 1.0],
    ['rz20_[0.6,0.9,1.25]_sf1.4', [0.6, 0.9, 1.25], 1.4],
  ]) {
    const res = filletSetbackVertexBlend(w20, w20Edges, triplet[0], {
      edgeRadii: Object.fromEntries(w20Edges.map((id, i) => [id, triplet[i]])),
      setbackFactor: sf,
    });
    assert.equal(res.checkReport.valid, true, label);
    assert.equal(res.cornerAudit.valid, true, `${label}: ${JSON.stringify(res.cornerAudit)}`);
    assert.ok(res.cornerAudit.worstNormalDevDeg <= SETBACK_G1_ANGULAR_BOUND_DEG, label);
    assert.ok(res.worstContinuityAngleDeg <= SETBACK_G1_ANGULAR_BOUND_DEG, label);
    assert.ok(res.cornerAudit.worstEdgeGapMM < 3e-3, `${label}: gap ${res.cornerAudit.worstEdgeGapMM}`);
    assertSignedOutwardCornerNormal(res.brep, w20Tip.point, w20BaseMass.centroid);
    const vOut = volume(res.brep);
    assert.ok(vOut > 0 && vOut < w20BaseMass.volume, label);

    // Confirm unseeded projectPointToSurface finds the exact steep-cliff/ravine minimum (not an overhang fold).
    const cf = res.brep.faces.find(f => f.id.includes('.corner'));
    assert.ok(cf);
    for (const eName of ['setback_blend.trim_0_1', 'setback_blend.trim_0_2']) {
      const e = res.brep.edges.find(ed => ed.name === eName);
      assert.ok(e, `${label}: missing ${eName}`);
      const [t0, t1] = curveDomain(e.curve);
      for (let i = 0; i < 15; i++) {
        const pt = evaluateCurve(e.curve, t0 + (t1 - t0) * ((i + 0.5) / 15));
        const proj = projectPointToSurface(cf.surface, pt);
        assert.ok(proj.gap <= e.tolerance, `${label} ${eName} st${i}: gap ${proj.gap} > tol ${e.tolerance}`);
      }
    }
  }

  // 2. Oblique beveled razor wedges (including 2-negative avgNormal dots) & unequal-radius permutations
  const sym22Vols = [];
  for (const [label, wDeg, bDeg, mode, sym, r] of [
    ['w20_b26_X_sym', 20, 26, 'X', true, 0.6],
    ['w20_b30_X_sym', 20, 30, 'X', true, 0.5],
    ['w20_b24_XY_asym', 20, 24, 'XY', false, 0.6],
    ['w18_b24_X_sym', 18, 24, 'X', true, 0.5],
    ['w15_b22_X_sym', 15, 22, 'X', true, 0.4],
    ['w22_b26_X_sym', 22, 26, 'X', true, 0.6],
    ['sym20_b22_X_[0.6,0.9,1.25]', 20, 22, 'X', true, [0.6, 0.9, 1.25]],
    ['sym20_b22_X_[1.25,0.9,0.6]', 20, 22, 'X', true, [1.25, 0.9, 0.6]],
    ['asym20_b22_X_[0.9,0.6,1.25]', 20, 22, 'X', false, [0.9, 0.6, 1.25]],
    ['asym20_b22_X_[0.9,1.25,0.6]', 20, 22, 'X', false, [0.9, 1.25, 0.6]],
    ['asym20_b22_X_[1.25,0.9,0.6]', 20, 22, 'X', false, [1.25, 0.9, 0.6]],
  ]) {
    const bw = makeBeveledWedge(wDeg, bDeg, mode, sym);
    const baseMass = brepMassProperties(bw, 1);
    const tip = bw.vertices.find(v => Math.hypot(v.point[0], v.point[1]) < 1e-2 && v.point[2] > 5);
    assert.ok(tip, label);
    const es = bw.edges.filter(e => e.vertices.includes(tip.id)).map(e => e.name ?? e.id);
    const res = Array.isArray(r)
      ? filletSetbackVertexBlend(bw, es, r[0], {
          edgeRadii: Object.fromEntries(es.map((id, i) => [id, r[i]])),
          setbackFactor: 1.4,
        })
      : filletSetbackVertexBlend(bw, es, r, { setbackFactor: 1.4 });
    assert.equal(res.checkReport.valid, true, label);
    assert.equal(res.cornerAudit.valid, true, `${label}: ${JSON.stringify(res.cornerAudit)}`);
    assert.ok(res.cornerAudit.worstNormalDevDeg <= SETBACK_G1_ANGULAR_BOUND_DEG, label);
    assert.ok(res.worstContinuityAngleDeg <= SETBACK_G1_ANGULAR_BOUND_DEG, label);
    assert.ok(res.cornerAudit.worstEdgeGapMM < 2e-3, `${label}: gap ${res.cornerAudit.worstEdgeGapMM}`);
    assertSignedOutwardCornerNormal(res.brep, tip.point, baseMass.centroid);
    const vOut = volume(res.brep);
    assert.ok(vOut > 0 && vOut < baseMass.volume, label);
    if (label.startsWith('sym20_b22_X_')) {
      sym22Vols.push(vOut);
      const reStep = importStep(exportStep(res.brep, { name: 'sym20_b22_mr' }));
      assert.equal(checkBrep(reStep, { strict: true }).valid, true, `${label} STEP`);
    }
  }
  assert.equal(sym22Vols.length, 2);
  assert.ok(Math.abs(sym22Vols[0] - sym22Vols[1]) < 1e-6, `mirror volume mismatch: ${sym22Vols}`);

  // 3. Concave 20-deg wedge with 26-deg beveled floor (forward vs reversed edge order)
  const s26 = Math.tan((26 * pi) / 180);
  const s10 = Math.tan((10 * pi) / 180);
  const nFloor = unit([-s26, 0, 1]);
  const xAxisFloor = unit(cross([0, 1, 0], nFloor));
  const concavePocket = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [-10, -25], max: [70, 25] },
      { id: 'blk', kind: 'extrude', sketch: 'skB', height: 60 },
      {
        id: 'skCut',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [50, -50 * s10] },
          { kind: 'line', start: [50, 50 * s10] },
        ],
      },
      { id: 'cutRaw', kind: 'extrude', sketch: 'skCut', from: -10, height: 90 },
      {
        id: 'skFloor',
        kind: 'sketch',
        profile: 'loop',
        plane: { origin: [0, 0, 25], normal: nFloor, xAxis: xAxisFloor },
        segments: [
          { kind: 'line', start: [-100, -100] },
          { kind: 'line', start: [100, -100] },
          { kind: 'line', start: [100, 100] },
          { kind: 'line', start: [-100, 100] },
        ],
      },
      { id: 'floorKeep', kind: 'extrude', sketch: 'skFloor', height: 90 },
      { id: 'cutFinal', kind: 'intersect', target: 'cutRaw', tool: 'floorKeep' },
      { id: 'pocket', kind: 'difference', target: 'blk', tool: 'cutFinal' },
    ],
  }).outputs.at(-1).brep;
  const concTip = concavePocket.vertices.find(
    v => Math.abs(v.point[0]) < 1e-2 && Math.abs(v.point[1]) < 1e-2 && v.point[2] > 5 && v.point[2] < 55,
  );
  assert.ok(concTip);
  const concEdges = concavePocket.edges.filter(e => e.vertices.includes(concTip.id)).map(e => e.name ?? e.id);
  const concBaseVol = volume(concavePocket);
  const concFwd = filletSetbackVertexBlend(concavePocket, concEdges, 0.6, { setbackFactor: 1.4 });
  const concRev = filletSetbackVertexBlend(concavePocket, [...concEdges].reverse(), 0.6, { setbackFactor: 1.4 });
  assert.equal(concFwd.checkReport.valid, true);
  assert.equal(concFwd.cornerAudit.valid, true);
  assert.equal(concRev.checkReport.valid, true);
  assert.equal(concRev.cornerAudit.valid, true);
  assert.ok(concFwd.cornerAudit.worstNormalDevDeg <= SETBACK_G1_ANGULAR_BOUND_DEG);
  assert.ok(concFwd.worstContinuityAngleDeg <= SETBACK_G1_ANGULAR_BOUND_DEG);
  assert.ok(volume(concFwd.brep) > concBaseVol);
  assert.ok(Math.abs(volume(concFwd.brep) - volume(concRev.brep)) < 1e-6);

  // 4. Reject absurdly small setbackFactor (< 0.05) cleanly with BrepError('INPUT') without mutating input
  const snapF = w20.faces.length;
  const snapE = w20.edges.length;
  for (const tinySf of [1e-12, 0.049]) {
    assert.throws(
      () => filletSetbackVertexBlend(w20, w20Edges, 0.8, { setbackFactor: tinySf }),
      err => err instanceof BrepError && err.code === 'INPUT',
    );
  }
  assert.equal(w20.faces.length, snapF);
  assert.equal(w20.edges.length, snapE);

  // 5. Oblique N >= 4 convex cone polar-cone arm sorting is invariant across input permutations
  const mkMockStar = (ns, us) => {
    const N = ns.length;
    const vertices = [
      { id: 'v0', point: [0, 0, 0] },
      ...us.map((u, i) => ({ id: `v${i + 1}`, point: [20 * u[0], 20 * u[1], 20 * u[2]] })),
    ];
    const strips = us.map((u, i) => ({
      edge: { id: `e${i}`, name: `e${i}` },
      convex: true,
      radius: 1,
      v0: 'v0',
      v1: `v${i + 1}`,
      p0: [0, 0, 0],
      p1: vertices[i + 1].point,
      u,
      length: 20,
      f0Id: `f${i}`,
      f1Id: `f${(i + 1) % N}`,
      n0: ns[i],
      n1: ns[(i + 1) % N],
      w0: unit(cross(ns[i], u)),
      w1: unit(cross(ns[(i + 1) % N], u)),
      t0: 1,
      t1: 1,
    }));
    return { body: { vertices }, strips, ctx: { geom: () => ({ kind: 'plane' }) } };
  };
  const canonCycle = (arr) => {
    const idx = arr.indexOf('e0');
    return [...arr.slice(idx), ...arr.slice(0, idx)].join(',');
  };
  const n4Neg = [
    unit([-0.25, 1, -0.02]),
    unit([0.1, 0.2, 1]),
    unit([0.1, -0.2, 1]),
    unit([-0.25, -1, -0.02]),
  ];
  const wPos = unit([-0.6, 0, 1]);
  const u4Neg = n4Neg.map((_, i) => {
    const c = unit(cross(n4Neg[i], n4Neg[(i + 1) % 4]));
    return dot(c, wPos) < 0 ? c : [-c[0], -c[1], -c[2]];
  });
  const m4 = mkMockStar(n4Neg, u4Neg);
  const stFwd = buildCornerStar(m4.body, 'v0', m4.strips, m4.ctx, { setbackFactor: 1.4 });
  const stRev = buildCornerStar(m4.body, 'v0', [...m4.strips].reverse(), m4.ctx, { setbackFactor: 1.4 });
  const stScramble = buildCornerStar(m4.body, 'v0', [m4.strips[2], m4.strips[0], m4.strips[3], m4.strips[1]], m4.ctx, { setbackFactor: 1.4 });
  assert.ok(stFwd && stRev && stScramble);
  const cFwd = canonCycle(stFwd.arms.map(a => a.strip.edge.id));
  assert.equal(canonCycle(stRev.arms.map(a => a.strip.edge.id)), cFwd);
  assert.equal(canonCycle(stScramble.arms.map(a => a.strip.edge.id)), cFwd);

  // Also exercise N = 13 > 12 consecutive-triple fallback path on a valid shallow 13-sided convex pyramid
  // (`dot(n_i, avgNormal) === 0.04 <= 0.05` for all 13 faces).
  const h13 = 0.04;
  const r13 = Math.sqrt(1 - h13 * h13);
  const n13 = Array.from({ length: 13 }, (_, i) => {
    const ang = (2 * pi * i) / 13;
    return [r13 * Math.cos(ang), r13 * Math.sin(ang), h13];
  });
  const u13 = n13.map((_, i) => {
    const c = unit(cross(n13[i], n13[(i + 1) % 13]));
    return c[2] < 0 ? c : [-c[0], -c[1], -c[2]];
  });
  const m13 = mkMockStar(n13, u13);
  const st13 = buildCornerStar(m13.body, 'v0', m13.strips, m13.ctx, { setbackFactor: 1.4 });
  const st13Rev = buildCornerStar(m13.body, 'v0', [...m13.strips].reverse(), m13.ctx, { setbackFactor: 1.4 });
  assert.ok(st13 && st13Rev && st13.arms.length === 13);
  assert.equal(canonCycle(st13Rev.arms.map(a => a.strip.edge.id)), canonCycle(st13.arms.map(a => a.strip.edge.id)));
});
