import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  reevaluate,
  saveCadPart,
  loadCadPart,
  outputOf,
  checkBrep,
  brepMassProperties,
  brepSurfaceArea,
  faceGeometry,
  booleanPolyhedra,
  booleanAnalytic,
  compileCadModel,
  buildMultiSpanVLinearSurfacePlaneSection,
  buildSectionExactSurfaceBinding,
  buildExactSurfaceLowerTrim,
  buildPairedSectionPlaneCap,
  buildTranslatedSurfaceBaseFace,
  buildTranslatedSurfaceEndFaces,
  measureTranslatedSurfaceStripVolume,
  buildQualifiedTranslatedStripBody,
  splitTranslatedStripBodyByPlane,
  validateTranslatedStripPlaneSplit,
  serializeTranslatedStripPlaneSplit,
  parseTranslatedStripPlaneSplit,
  TranslatedStripPlaneSplitError,
} from '../dist/index.js';

// ---------------------------------------------------------------------------
// Shared 1040 mm³ source solid (X ∈ [0, 40], Y ∈ [0, 8], 0 ≤ Z ≤ 2 + X/16)
// Exact XZ trapezoid area = 40 * (2 + 4.5) / 2 = 130 mm²; V = 130 * 8 = 1040 mm³
// Exact centroid:
//   x̄ = (∫₀⁴⁰ x(2 + x/16) dx) / 130 = (1600 + 64000/48) / 130 = (8800/3) / 130 = 880/39 mm
//   ȳ = 4 mm
//   z̄ = (∫₀⁴⁰ 0.5*(2 + x/16)² dx) / 130 = 0.5*(160 + 200 + 64000/768) / 130 = 266/156 = 133/78 mm
// ---------------------------------------------------------------------------
const SOURCE_VOLUME = 1040;
const SOURCE_CENTROID = [880 / 39, 4, 133 / 78];
// Surface area:
//   2 ends (Y=0, Y=8): 2 * 130 = 260
//   bottom (Z=0): 40 * 8 = 320
//   left (X=0): 2 * 8 = 16
//   right (X=40): 4.5 * 8 = 36
//   sloped roof: sqrt(40² + 2.5²) * 8 = sqrt(1606.25) * 8 = 2.5 * sqrt(257) * 8 = 20 * sqrt(257)
const SOURCE_AREA = 260 + 320 + 16 + 36 + 20 * Math.sqrt(257);

function wedgeFeatures(extra = []) {
  return [
    {
      id: 'profile',
      kind: 'sketch',
      profile: 'polygon',
      plane: { origin: [0, 8, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      points: [[0, 0], [40, 0], [40, 4.5], [0, 2]],
    },
    { id: 'stock', kind: 'extrude', sketch: 'profile', height: 8 },
    ...extra,
  ];
}

function wedgeDoc(splitFeature, parameters = {}) {
  return {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters,
    features: wedgeFeatures(splitFeature ? [splitFeature] : []),
  };
}

const close = (actual, expected, label, tol = 1e-9) =>
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tol, `${label}: ${actual} vs ${expected} (diff ${Math.abs(actual - expected)})`);

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = a => Math.hypot(a[0], a[1], a[2]);
const samePt = (a, b, tol = 1e-9) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tol;

/** Extract directed outer-loop boundary segments and Newell area vector for a planar B-Rep face. */
function cutFaceDetails(brep, prefix = 'split.cut') {
  const cutFaces = brep.faces.filter(f => f.name?.startsWith(prefix));
  assert.equal(cutFaces.length, 1, `expected exactly 1 generated cut face, got ${cutFaces.length}`);
  const face = cutFaces[0];
  const geom = faceGeometry(face);
  assert.equal(geom.kind, 'plane', `cut face ${face.name} must be planar`);
  const loops = new Map(brep.loops.map(l => [l.id, l]));
  const coedges = new Map(brep.coedges.map(c => [c.id, c]));
  const edges = new Map(brep.edges.map(e => [e.id, e]));
  const verts = new Map(brep.vertices.map(v => [v.id, v.point]));
  assert.equal(face.loops.length, 1, 'convex cut face should have 1 outer loop');
  const loop = loops.get(face.loops[0]);
  const segments = loop.coedges.map(cid => {
    const c = coedges.get(cid);
    const e = edges.get(c.edge);
    const start = verts.get(e.vertices[c.sense === 'forward' ? 0 : 1]);
    const end = verts.get(e.vertices[c.sense === 'forward' ? 1 : 0]);
    return { edgeId: e.id, edgeName: e.name, sense: c.sense, start, end };
  });
  // Verify closed loop chaining
  for (let i = 0; i < segments.length; i++) {
    assert.ok(samePt(segments[i].end, segments[(i + 1) % segments.length].start, 1e-11), 'cut face loop must chain cleanly');
  }
  // Compute oriented polygon area vector = 0.5 * Σ (p_i - p_0) × (p_{i+1} - p_0)
  const origin = segments[0].start;
  let areaVec = [0, 0, 0];
  for (let i = 1; i + 1 < segments.length; i++) {
    const cr = cross3(sub3(segments[i].start, origin), sub3(segments[i + 1].start, origin));
    areaVec = [areaVec[0] + cr[0] * 0.5, areaVec[1] + cr[1] * 0.5, areaVec[2] + cr[2] * 0.5];
  }
  return { face, geom, segments, vertices: segments.map(s => s.start), areaVec, area: norm3(areaVec) };
}

/** Compute ground-truth face vertex sets of a B-Rep keyed by face name. */
function faceVerticesByName(brep) {
  const loops = new Map(brep.loops.map(l => [l.id, l]));
  const coedges = new Map(brep.coedges.map(c => [c.id, c]));
  const edges = new Map(brep.edges.map(e => [e.id, e]));
  const verts = new Map(brep.vertices.map(v => [v.id, v.point]));
  const map = new Map();
  for (const f of brep.faces) {
    const pts = [];
    for (const lid of f.loops) {
      for (const cid of loops.get(lid).coedges) {
        const c = coedges.get(cid);
        const e = edges.get(c.edge);
        pts.push(verts.get(e.vertices[c.sense === 'forward' ? 0 : 1]));
      }
    }
    map.set(f.name, pts);
  }
  return map;
}

function sameVertexSet(a, b, tol = 1e-7) {
  if (a.length !== b.length) return false;
  const used = new Uint8Array(b.length);
  for (const pa of a) {
    let found = false;
    for (let j = 0; j < b.length; j++) {
      if (!used[j] && samePt(pa, b[j], tol)) { used[j] = 1; found = true; break; }
    }
    if (!found) return false;
  }
  return true;
}

/**
 * Full 6-invariant independent qualification oracle for a conserved Solid Split on the 1040 mm³ source:
 * 1. Two strictly valid closed solids (checkBrep({ strict: true }), genus 0, Euler V-E+F=2)
 * 2. Disjoint interiors (half-space separation + empty exact polyhedral intersection + conserved union = 1040)
 * 3. Opposite effective uses & outward orientations on the common cut face
 * 4. Independent volume, centroid (first moment), and surface-area conservation
 * 5. Ground-truth source face/edge lineage (retained vs modified vs deleted + generated cut face/edges)
 */
function verifyConservedSplit(label, baseBrep, snap, planeNormal, planeLevel, expectedVolumes, expectedCounts = null) {
  assert.equal(snap.outputs.length, 2, `${label}: expected 2 output solids`);
  const [out0, out1] = snap.outputs;
  assert.equal(out0.id, 'split/0');
  assert.equal(out1.id, 'split/1');

  const nLen = norm3(planeNormal);
  const nUnit = planeNormal.map(v => v / nLen);
  const dUnit = planeLevel / nLen;

  // 1. Two strictly valid closed solids
  const checks = [out0, out1].map(out => {
    const rep = checkBrep(out.brep, { strict: true });
    assert.equal(rep.valid, true, `${label} ${out.id} strict check failed: ${JSON.stringify(rep.issues)}`);
    assert.equal(rep.counts.bodies, 1);
    assert.equal(rep.counts.shells, 1);
    assert.equal(out.brep.shells[0].closed, true);
    assert.equal(rep.topology[0].genus, 0);
    assert.equal(rep.counts.vertices - rep.counts.edges + rep.counts.faces, 2, `${label} ${out.id} Euler V-E+F=2`);
    assert.ok(rep.maximumVertexGap <= 1e-9, `${label} ${out.id} vertex gap`);
    assert.ok(rep.maximumEdgeSurfaceGap <= 1e-9, `${label} ${out.id} edge-surface gap`);
    return rep;
  });
  if (expectedCounts) {
    assert.deepEqual(
      checks.map(r => [r.counts.faces, r.counts.edges, r.counts.vertices]),
      expectedCounts,
      `${label}: topology counts`,
    );
  }

  // 2. Disjoint open interiors + exact half-space separation + closed union equals input
  const d0 = out0.brep.vertices.map(v => dot3(nUnit, v.point) - dUnit);
  const d1 = out1.brep.vertices.map(v => dot3(nUnit, v.point) - dUnit);
  assert.ok(d0.every(v => v <= 1e-9), `${label}: split/0 must stay on negative side of plane (max=${Math.max(...d0)})`);
  assert.ok(d1.every(v => v >= -1e-9), `${label}: split/1 must stay on positive side of plane (min=${Math.min(...d1)})`);
  assert.ok(Math.min(...d0) < -1e-5, `${label}: split/0 must have interior depth`);
  assert.ok(Math.max(...d1) > 1e-5, `${label}: split/1 must have interior depth`);

  const safeBoolean = (a, b, op, id) => {
    try { return booleanPolyhedra(a, b, op, { id }); }
    catch (err) {
      if (err && err.reason === 'NOT_PLANAR_WITHIN_FLOAT') return booleanAnalytic(a, b, op, { id });
      throw err;
    }
  };
  const overlap = safeBoolean(out0.brep, out1.brep, 'intersection', 'overlap_check');
  assert.equal(overlap.faces.length, 0, `${label}: exact intersection of split halves must be empty (disjoint interiors)`);
  const reunited = safeBoolean(out0.brep, out1.brep, 'union', 'union_check');
  assert.equal(checkBrep(reunited, { strict: true }).valid, true, `${label}: reunited halves must form a strictly valid closed solid`);
  close(brepMassProperties(reunited, 1).volume, SOURCE_VOLUME, `${label}: reunited closed union volume`, 1e-8);

  // 3. Opposite effective uses and outward orientations on the common cut face
  const cut0 = cutFaceDetails(out0.brep);
  const cut1 = cutFaceDetails(out1.brep);
  assert.equal(cut0.segments.length, cut1.segments.length, `${label}: common cut faces must have equal edge counts`);
  // Outward normals must be +nUnit on split/0 and -nUnit on split/1
  for (let k = 0; k < 3; k++) {
    close(cut0.geom.n[k], nUnit[k], `${label}: split/0 cut normal[${k}]`, 1e-11);
    close(cut1.geom.n[k], -nUnit[k], `${label}: split/1 cut normal[${k}]`, 1e-11);
    close(cut0.geom.n[k] + cut1.geom.n[k], 0, `${label}: opposite cut normals[${k}]`, 1e-11);
    close(cut0.areaVec[k] + cut1.areaVec[k], 0, `${label}: opposite oriented cut area vectors[${k}]`, 1e-9);
  }
  close(cut0.area, cut1.area, `${label}: cut face area equality`, 1e-9);
  assert.ok(cut0.area > 1e-6, `${label}: cut face must have positive area`);
  // Every vertex of both cut faces lies on the exact authored plane normal · p = level
  for (const pt of [...cut0.vertices, ...cut1.vertices]) {
    close(dot3(planeNormal, pt), planeLevel, `${label}: cut vertex on authored plane`, 1e-9);
  }
  // Every directed boundary edge (start -> end) on cut0 matches an opposite directed boundary edge (end -> start) on cut1
  for (const seg0 of cut0.segments) {
    const opposite = cut1.segments.find(seg1 => samePt(seg0.start, seg1.end, 1e-9) && samePt(seg0.end, seg1.start, 1e-9));
    assert.ok(opposite, `${label}: cut0 boundary edge ${seg0.edgeName} must have opposite effective use on cut1`);
  }

  // 4. Independent volume, centroid (first moment), and surface-area conservation
  const m0 = brepMassProperties(out0.brep, 1);
  const m1 = brepMassProperties(out1.brep, 1);
  close(m0.volume, expectedVolumes[0], `${label}: split/0 analytic volume`, 1e-8);
  close(m1.volume, expectedVolumes[1], `${label}: split/1 analytic volume`, 1e-8);
  close(m0.volume + m1.volume, SOURCE_VOLUME, `${label}: exact volume conservation`, 1e-9);
  for (let k = 0; k < 3; k++) {
    const combinedCentroid = (m0.volume * m0.centroid[k] + m1.volume * m1.centroid[k]) / (m0.volume + m1.volume);
    close(combinedCentroid, SOURCE_CENTROID[k], `${label}: center-of-mass conservation[${k}]`, 1e-9);
  }
  close(brepSurfaceArea(out0.brep) + brepSurfaceArea(out1.brep) - 2 * cut0.area, SOURCE_AREA, `${label}: surface area conservation`, 1e-8);

  // 5. Source lineage accuracy against geometric ground truth
  const baseFaces = faceVerticesByName(baseBrep);
  const baseFaceNames = [...baseFaces.keys()];
  const baseEdgeNames = baseBrep.edges.map(e => e.name);
  for (const [sideIndex, out] of [out0, out1].entries()) {
    assert.ok(out.lineage && out.lineage.version === 1, `${label} ${out.id}: lineage table required`);
    const splitEntries = out.lineage.entries.filter(e => e.opId === 'split');
    const faceEntries = splitEntries.filter(e => e.entityKind === 'face');
    const edgeEntries = splitEntries.filter(e => e.entityKind === 'edge');
    const outFaceMap = faceVerticesByName(out.brep);
    // Every original source face is classified with exact geometric truth (retained vs modified vs deleted)
    for (const srcName of baseFaceNames) {
      const entry = faceEntries.find(e => e.sourceEntityIds.includes(srcName));
      assert.ok(entry, `${label} ${out.id}: missing face lineage for ${srcName}`);
      const outVerts = outFaceMap.get(srcName);
      if (!outVerts) {
        assert.equal(entry.relation, 'deleted', `${label} ${out.id}: absent ${srcName} must be deleted`);
      } else {
        const unchanged = sameVertexSet(baseFaces.get(srcName), outVerts);
        assert.equal(
          entry.relation,
          unchanged ? 'retained' : 'modified',
          `${label} ${out.id}: ${srcName} lineage mismatch (expected ${unchanged ? 'retained' : 'modified'}, got ${entry.relation})`,
        );
      }
    }
    // Generated cut face recorded
    const cutName = sideIndex === 0 ? cut0.face.name : cut1.face.name;
    const genFace = faceEntries.find(e => e.relation === 'generated');
    assert.ok(genFace && genFace.targetEntityIds.includes(cutName), `${label} ${out.id}: cut face ${cutName} must be generated`);
    // Every original source edge accounted for, and cut boundary edges generated
    for (const srcEdge of baseEdgeNames) {
      assert.ok(edgeEntries.some(e => e.sourceEntityIds.includes(srcEdge)), `${label} ${out.id}: missing edge lineage for ${srcEdge}`);
    }
    const genEdge = edgeEntries.find(e => e.relation === 'generated');
    assert.ok(genEdge, `${label} ${out.id}: generated cut boundary edges missing`);
    const expectedCutEdgeNames = (sideIndex === 0 ? cut0 : cut1).segments.map(s => s.edgeName);
    for (const cutEdgeName of expectedCutEdgeNames) {
      assert.ok(genEdge.targetEntityIds.includes(cutEdgeName), `${label} ${out.id}: cut edge ${cutEdgeName} must be in generated lineage`);
    }
  }

  return { m0, m1, cut0, cut1 };
}

// ---------------------------------------------------------------------------
// Helper for Test 1: exact rational translated-strip 1040 mm³ control fixture
// ---------------------------------------------------------------------------
function translatedStripAsset(sourceId, surface) {
  const source =
    '/* 설계: original assets, source context and cut intent remain whole. */\r\n'
    + '@model original_model { version:0; length-unit:mm;\r\n'
    + `@curve #${sourceId}_unused { type:nurbs; degree:1; knots:[0.000,0,1,1.00]; control-points:[[-0,1,2],[3,4,2]]; weights:[1,2]; }\r\n`
    + `@surface #${surface.id} { type:nurbs; degree-u:1; degree-v:1; knots-u:${JSON.stringify(surface.knotsU)}; knots-v:${JSON.stringify(surface.knotsV)}; control-points:${JSON.stringify(surface.controlPoints)}; weights:${JSON.stringify(surface.weights)}; }\r\n`
    + `@surface #${sourceId}_sibling { type:nurbs; degree-u:1; degree-v:1; knots-u:[0,0,1,1]; knots-v:[0,0,1,1]; control-points:[[[2,3,-0],[2,5,1]],[[4,3,2],[4,5,4]]]; weights:[[1,2],[3,4]]; }\r\n`
    + '}\r\n';
  const compiled = compileCadModel(source, { sourceVersion: 0 });
  assert.equal(compiled.ok, true);
  return { sourceId, source, surface: structuredClone(compiled.model.objects[1]) };
}

function stripRecipe(prefix) {
  const sec = side => ({
    evaluationId: `${prefix}_${side}_section`,
    curveId: `${prefix}_${side}_cut`,
    surfacePcurveId: `${prefix}_${side}_old_uv`,
    planePcurveId: `${prefix}_${side}_plane_uv`,
    maximumObservations: 17,
  });
  return {
    lowerSection: sec('lo'),
    upperSection: sec('hi'),
    lowerBinding: { evaluationId: `${prefix}_lo_binding`, pcurveId: `${prefix}_lo_exact_uv`, maximumObservations: 17 },
    upperBinding: { evaluationId: `${prefix}_hi_binding`, pcurveId: `${prefix}_hi_exact_uv`, maximumObservations: 17 },
    lowerWall: { evaluationId: `${prefix}_lo_wall`, resultIdPrefix: `${prefix}_lw`, orientation: 'forward', maximumObservations: 40 },
    upperWall: { evaluationId: `${prefix}_hi_wall`, resultIdPrefix: `${prefix}_uw`, orientation: 'reverse', maximumObservations: 40 },
    cap: { evaluationId: `${prefix}_cap`, resultIdPrefix: `${prefix}_cp`, maximumSections: 2, maximumConnectors: 2, maximumObservations: 40 },
    base: { evaluationId: `${prefix}_base`, resultIdPrefix: `${prefix}_bs`, baseLeftCurveId: `${prefix}_base_left`, baseRightCurveId: `${prefix}_base_right`, maximumParents: 2, maximumObservations: 40 },
    ends: { evaluationId: `${prefix}_ends`, resultIdPrefix: `${prefix}_en`, baseLeftCurveId: `${prefix}_base_left`, baseRightCurveId: `${prefix}_base_right`, maximumParents: 3, maximumObservations: 24 },
    volume: { evaluationId: `${prefix}_volume`, maximumParents: 3, maximumObservations: 17 },
    body: { evaluationId: `${prefix}_body_eval`, resultIdPrefix: `${prefix}_bd`, maximumParents: 3, maximumModels: 2, maximumObservations: 24 },
  };
}

function buildStripBody(lower, upper, roof, r) {
  const lo = buildMultiSpanVLinearSurfacePlaneSection(lower, roof, r.lowerSection);
  const hi = buildMultiSpanVLinearSurfacePlaneSection(upper, roof, r.upperSection);
  const lb = buildSectionExactSurfaceBinding(lo, r.lowerBinding);
  const hb = buildSectionExactSurfaceBinding(hi, r.upperBinding);
  const lw = buildExactSurfaceLowerTrim(lb, r.lowerWall);
  const uw = buildExactSurfaceLowerTrim(hb, r.upperWall);
  const cp = buildPairedSectionPlaneCap(lo, hi, r.cap);
  const bs = buildTranslatedSurfaceBaseFace(lw, uw, r.base);
  const en = buildTranslatedSurfaceEndFaces(lw, uw, cp, r.ends);
  const vol = measureTranslatedSurfaceStripVolume(lw, uw, cp, r.volume);
  return buildQualifiedTranslatedStripBody(bs, en, vol, r.body);
}

// ===========================================================================
// TESTS
// ===========================================================================

test('Control 1: accepted 1040 mm³ translated-strip constant-Y split (Y=3 → 390+650, Y=4 → 520+520) and inherited refusals remain intact', () => {
  const sideSurface = (id, y) => ({
    kind: 'surface', id, degreeU: 1, degreeV: 1, knotsU: [0, 0, 4, 4], knotsV: [0, 0, 1, 1],
    controlPoints: [[[0, y, 0], [0, y, 8]], [[40, y, 0], [40, y, 8]]], weights: [[1, 1], [1, 1]],
  });
  const roofSurface = {
    kind: 'surface', id: 'roof_plane', degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
    controlPoints: [[[0, 0, 2], [0, 64, 2]], [[64, 0, 6], [64, 64, 6]]], weights: [[1, 1], [1, 1]],
  };
  const lower = translatedStripAsset('lower_source', sideSurface('lower_surface', 0));
  const upper = translatedStripAsset('upper_source', sideSurface('upper_surface', 8));
  const roof = translatedStripAsset('roof_source', roofSurface);
  const inputBody = buildStripBody(lower, upper, roof, stripRecipe('orig'));
  assert.deepEqual(inputBody.report.exactVolumeMM3, { numerator: '1040', denominator: '1' });

  const options = { evaluationId: 'ctrl_split', maximumOutputBodies: 2, maximumProducerDelegations: 22, outputRecipes: [stripRecipe('p0'), stripRecipe('p1')] };
  for (const [yCut, expected] of [[3, ['390', '650']], [4, ['520', '520']]]) {
    const cutAsset = translatedStripAsset(`cut_source_y${yCut}`, sideSurface(`cut_surface_y${yCut}`, yCut));
    const res = splitTranslatedStripBodyByPlane({ body: inputBody, cutAsset, options });
    assert.deepEqual(res.report.exactVolumeMM3, { numerator: '1040', denominator: '1' });
    assert.deepEqual(res.report.conservationResidual, { numerator: '0', denominator: '1' });
    assert.deepEqual(res.report.outputExactVolumesMM3.map(v => v.numerator), expected);
    assert.deepEqual(res.bindings.cut.effectiveOrientations, ['reverse', 'forward']);
    assert.deepEqual(res.bindings.cut.outwardNormalYSigns, [1, -1]);
    assert.equal(res.bindings.cut.boundaryMaps.length, 4);
    if (yCut === 3) {
      assert.deepEqual(validateTranslatedStripPlaneSplit(res), res.report);
      const authored = serializeTranslatedStripPlaneSplit(res);
      assert.deepEqual(parseTranslatedStripPlaneSplit(authored), res);
    }
  }

  // Inherited refusal for non-constant-Y (tilted) cut and out-of-range Y remains explicit
  const tilted = sideSurface('tilted_cut', 3);
  tilted.controlPoints[1][0][1] = tilted.controlPoints[1][1][1] = 3.25;
  const tiltedAsset = translatedStripAsset('tilted_source', tilted);
  assert.throws(
    () => splitTranslatedStripBodyByPlane({ body: inputBody, cutAsset: tiltedAsset, options }),
    err => err instanceof TranslatedStripPlaneSplitError && (err.code === 'SUPPORT' || err.code === 'CUT'),
  );
  const outY = translatedStripAsset('out_y_source', sideSurface('out_y_surface', 8));
  assert.throws(
    () => splitTranslatedStripBodyByPlane({ body: inputBody, cutAsset: outY, options }),
    err => err instanceof TranslatedStripPlaneSplitError && err.code === 'CUT',
  );
});

test('Control 2: native B-Rep 1040 mm³ source and constant-Y controls (Y=3 → 390+650, Y=4 → 520+520) satisfy all 6 invariants', () => {
  const baseSnap = evaluateCadPart(wedgeDoc(null));
  const baseBrep = baseSnap.outputs[0].brep;
  assert.equal(checkBrep(baseBrep, { strict: true }).valid, true);
  const baseMass = brepMassProperties(baseBrep, 1);
  close(baseMass.volume, SOURCE_VOLUME, 'base volume', 1e-10);
  baseMass.centroid.forEach((v, k) => close(v, SOURCE_CENTROID[k], `base centroid[${k}]`, 1e-10));
  close(brepSurfaceArea(baseBrep), SOURCE_AREA, 'base area', 1e-10);

  for (const [yCut, expected] of [[3, [390, 650]], [4, [520, 520]]]) {
    const snap = evaluateCadPart(wedgeDoc({ id: 'split', kind: 'split', target: 'stock', axis: 'y', at: yCut }));
    verifyConservedSplit(`control-Y=${yCut}`, baseBrep, snap, [0, 1, 0], yCut, expected, [[6, 12, 8], [6, 12, 8]]);
    // Save / load round-trip preserves exact geometry and lineage
    const reopened = loadCadPart(saveCadPart(snap));
    verifyConservedSplit(`control-Y=${yCut}-reopened`, baseBrep, reopened, [0, 1, 0], yCut, expected, [[6, 12, 8], [6, 12, 8]]);
  }
});

test('Extended finite planar family 1: constant-X cuts (X=16, X=24) and reversed normal (-X=-16)', () => {
  const baseBrep = evaluateCadPart(wedgeDoc(null)).outputs[0].brep;
  // X=16: [0,16] heights 2..3 → area 40 → V=320; [16,40] heights 3..4.5 → area 90 → V=720
  const s16 = evaluateCadPart(wedgeDoc({ id: 'split', kind: 'split', target: 'stock', axis: 'x', at: 16 }));
  verifyConservedSplit('X=16', baseBrep, s16, [1, 0, 0], 16, [320, 720], [[6, 12, 8], [6, 12, 8]]);

  // X=24: [0,24] heights 2..3.5 → area 66 → V=528; [24,40] heights 3.5..4.5 → area 64 → V=512
  const s24 = evaluateCadPart(wedgeDoc({ id: 'split', kind: 'split', target: 'stock', axis: 'x', at: 24 }));
  verifyConservedSplit('X=24', baseBrep, s24, [1, 0, 0], 24, [528, 512], [[6, 12, 8], [6, 12, 8]]);

  // Reversed normal [-1, 0, 0] · p = -16 swaps negative/positive sides cleanly
  const sRev = evaluateCadPart(wedgeDoc({ id: 'split', kind: 'split', target: 'stock', normal: [-1, 0, 0], at: -16 }));
  verifyConservedSplit('reversed -X=-16', baseBrep, sRev, [-1, 0, 0], -16, [720, 320], [[6, 12, 8], [6, 12, 8]]);
});

test('Extended finite planar family 2: constant-Z cuts (Z=1 sub-roof, Z=2 through edge, Z=3 crossing sloped roof)', () => {
  const baseBrep = evaluateCadPart(wedgeDoc(null)).outputs[0].brep;
  // Z=1 (below z=2): bottom 40*8*1 = 320, top 720; both 6F/12E/8V
  const sz1 = evaluateCadPart(wedgeDoc({ id: 'split', kind: 'split', target: 'stock', axis: 'z', at: 1 }));
  verifyConservedSplit('Z=1', baseBrep, sz1, [0, 0, 1], 1, [320, 720], [[6, 12, 8], [6, 12, 8]]);

  // Z=2 (passes right through top-left edge (0, y, 2)): bottom 40*8*2 = 640 (6F), top triangle 0.5*40*2.5*8 = 400 (5F)
  const sz2 = evaluateCadPart(wedgeDoc({ id: 'split', kind: 'split', target: 'stock', axis: 'z', at: 2 }));
  verifyConservedSplit('Z=2 (through edge)', baseBrep, sz2, [0, 0, 1], 2, [640, 400], [[6, 12, 8], [5, 9, 6]]);

  // Z=3 (crosses sloped roof at X=16): top triangle [16,40]×[3,4.5] → 0.5*24*1.5*8 = 144 (5F), bottom pentagon 896 (7F)
  const sz3 = evaluateCadPart(wedgeDoc({ id: 'split', kind: 'split', target: 'stock', axis: 'z', at: 3 }));
  verifyConservedSplit('Z=3 (crosses roof)', baseBrep, sz3, [0, 0, 1], 3, [896, 144], [[7, 15, 10], [5, 9, 6]]);
});

test('Extended finite planar family 3: oblique angled finite planar cuts (XZ-tilted, XY-mitre, exact corner-to-corner diagonal, 3D tri-axial, reversed normal, parameter re-eval)', () => {
  const baseBrep = evaluateCadPart(wedgeDoc(null)).outputs[0].brep;

  // 1. XZ-tilted X + 4Z = 28: exact integer vertices (28,y,0) and (16,y,3) → V = 464 + 576 = 1040
  const sXZ = evaluateCadPart(wedgeDoc({ id: 'split', kind: 'split', target: 'stock', normal: [1, 0, 4], at: 28 }));
  verifyConservedSplit('oblique X+4Z=28', baseBrep, sXZ, [1, 0, 4], 28, [464, 576], [[6, 12, 8], [6, 12, 8]]);

  // 2. Reversed oblique normal -X - 4Z = -28 swaps sides & cut normals cleanly
  const sXZRev = evaluateCadPart(wedgeDoc({ id: 'split', kind: 'split', target: 'stock', normal: [-1, 0, -4], at: -28 }));
  verifyConservedSplit('oblique reversed -X-4Z=-28', baseBrep, sXZRev, [-1, 0, -4], -28, [576, 464], [[6, 12, 8], [6, 12, 8]]);

  // 3. XY-angled X + Y = 24 across sloped roof: tilted trapezoidal cut face → 1264/3 + 1856/3 = 1040
  const sXY = evaluateCadPart(wedgeDoc({ id: 'split', kind: 'split', target: 'stock', normal: [1, 1, 0], at: 24 }));
  verifyConservedSplit('oblique X+Y=24', baseBrep, sXY, [1, 1, 0], 24, [1264 / 3, 1856 / 3], [[6, 12, 8], [6, 12, 8]]);

  // 4. Exact corner-to-corner diagonal X + 5Y = 40 passing through (0, 8, z) and (40, 0, z) → 1360/3 + 1760/3 = 1040 (5F + 5F)
  const sDiag = evaluateCadPart(wedgeDoc({ id: 'split', kind: 'split', target: 'stock', normal: [1, 5, 0], at: 40 }));
  verifyConservedSplit('oblique diagonal X+5Y=40', baseBrep, sDiag, [1, 5, 0], 40, [1360 / 3, 1760 / 3], [[5, 9, 6], [5, 9, 6]]);

  // 5. Corner clip X + Y = 4 → ∫₀⁴ (2(4-y) + (4-y)²/32) dy = 16 + 2/3 = 50/3 and 3070/3 (5F + 7F)
  const sCorner = evaluateCadPart(wedgeDoc({ id: 'split', kind: 'split', target: 'stock', normal: [1, 1, 0], at: 4 }));
  verifyConservedSplit('oblique corner X+Y=4', baseBrep, sCorner, [1, 1, 0], 4, [50 / 3, 3070 / 3], [[5, 9, 6], [7, 15, 10]]);

  // 6. 3D tri-axial oblique X + 2Y + 4Z = 36 → exact analytic 7024/15 + 8576/15 = 1040
  const s3D = evaluateCadPart(wedgeDoc({ id: 'split', kind: 'split', target: 'stock', normal: [1, 2, 4], at: 36 }));
  verifyConservedSplit('oblique 3D X+2Y+4Z=36', baseBrep, s3D, [1, 2, 4], 36, [7024 / 15, 8576 / 15], [[6, 12, 8], [6, 12, 8]]);

  // 7. Parameterized oblique cut re-evaluation + Save/Open round-trip
  const paramDoc = wedgeDoc({ id: 'split', kind: 'split', target: 'stock', normal: [1, 0, 4], at: { parameter: 'Cut' } }, { Cut: 28 });
  const snap1 = evaluateCadPart(paramDoc);
  verifyConservedSplit('param X+4Z=28', baseBrep, snap1, [1, 0, 4], 28, [464, 576]);
  // Re-evaluate at Cut = 23: at z=0 x=23, at roof x=(4/5)(23-8)=12, z=2.75 → area = 0.5*(23*2.75 + 12*2) = 43.625 → V=349, 691
  const snap2 = reevaluate(snap1, { parameters: { Cut: 23 } });
  verifyConservedSplit('param reeval X+4Z=23', baseBrep, snap2, [1, 0, 4], 23, [349, 691]);
  const reopened = loadCadPart(saveCadPart(snap2));
  verifyConservedSplit('param reopened X+4Z=23', baseBrep, reopened, [1, 0, 4], 23, [349, 691]);
});

test('Refusals: out-of-bounds, non-crossing, tangent, grazing/sliver, zero-normal, and non-finite cuts refuse with typed codes and preserve valid input', () => {
  const baseDoc = wedgeDoc(null);
  const baseBefore = JSON.stringify(baseDoc);
  const baseSnap = evaluateCadPart(baseDoc);
  const snapBefore = JSON.stringify(baseSnap);

  const expectRefusal = (label, splitFeature, expectedCode) => {
    const doc = wedgeDoc(splitFeature);
    assert.throws(
      () => evaluateCadPart(doc),
      err => err && err.code === expectedCode,
      `${label}: expected typed refusal ${expectedCode}`,
    );
  };

  // Out-of-bounds cardinal cuts (boundary and exterior)
  for (const [axis, at] of [['y', 0], ['y', 8], ['y', -1], ['y', 9], ['x', 0], ['x', 40], ['x', -5], ['z', 0], ['z', 4.5], ['z', 5]]) {
    expectRefusal(`out-of-bounds ${axis}=${at}`, { id: 'split', kind: 'split', target: 'stock', axis, at }, 'SELECTION');
  }

  // Non-crossing & tangent oblique planes (including plane crossing AABB but missing the sloped wedge!)
  expectRefusal('tangent corner X+Y=0', { id: 'split', kind: 'split', target: 'stock', normal: [1, 1, 0], at: 0 }, 'SELECTION');
  expectRefusal('tangent opposite corner X+Y=48', { id: 'split', kind: 'split', target: 'stock', normal: [1, 1, 0], at: 48 }, 'SELECTION');
  expectRefusal('bbox-crossing wedge-miss X-16Z=-33', { id: 'split', kind: 'split', target: 'stock', normal: [1, 0, -16], at: -33 }, 'SELECTION');
  expectRefusal('coplanar roof -X+16Z=32', { id: 'split', kind: 'split', target: 'stock', normal: [-1, 0, 16], at: 32 }, 'SELECTION');

  // Grazing / sliver cuts that would otherwise emit non-strict B-Reps
  expectRefusal('sliver X=1e-9', { id: 'split', kind: 'split', target: 'stock', axis: 'x', at: 1e-9 }, 'SELECTION');
  expectRefusal('sliver Y=1e-9', { id: 'split', kind: 'split', target: 'stock', axis: 'y', at: 1e-9 }, 'SELECTION');
  expectRefusal('sliver Z=4.5-1e-9', { id: 'split', kind: 'split', target: 'stock', axis: 'z', at: 4.5 - 1e-9 }, 'SELECTION');
  expectRefusal('sliver oblique X+Y=1e-9', { id: 'split', kind: 'split', target: 'stock', normal: [1, 1, 0], at: 1e-9 }, 'SELECTION');
  expectRefusal('sliver roof -X+16Z=32-1e-9', { id: 'split', kind: 'split', target: 'stock', normal: [-1, 0, 16], at: 32 - 1e-9 }, 'SELECTION');

  // Degenerate / zero normals
  expectRefusal('zero normal', { id: 'split', kind: 'split', target: 'stock', normal: [0, 0, 0], at: 10 }, 'INPUT');
  expectRefusal('tiny normal 1e-13', { id: 'split', kind: 'split', target: 'stock', normal: [1e-13, 0, 0], at: 1e-12 }, 'INPUT');

  // Non-finite / out-of-range parameters
  expectRefusal('NaN at', { id: 'split', kind: 'split', target: 'stock', axis: 'x', at: NaN }, 'PARAMETER');
  expectRefusal('Infinity at', { id: 'split', kind: 'split', target: 'stock', axis: 'x', at: Infinity }, 'PARAMETER');
  expectRefusal('NaN normal', { id: 'split', kind: 'split', target: 'stock', normal: [NaN, 1, 0], at: 10 }, 'PARAMETER');
  expectRefusal('out-of-range at', { id: 'split', kind: 'split', target: 'stock', axis: 'x', at: 20000 }, 'PARAMETER');

  // Missing target reference
  expectRefusal('missing target', { id: 'split', kind: 'split', target: 'no_such_body', axis: 'x', at: 10 }, 'REFERENCE');

  // Original valid document and snapshot are completely preserved
  assert.equal(JSON.stringify(baseDoc), baseBefore);
  assert.equal(JSON.stringify(baseSnap), snapBefore);
  assert.equal(outputOf(baseSnap, 'stock').brep.faces.length, 6);
});
