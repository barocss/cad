import test from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluateCadPart,
  finishBrepEdges,
  g2PlanarFilletSection,
  checkBrep,
  faceGeometry,
  evaluateSurface,
  surfaceDomain,
  kernelDiagnosticOf,
  brepMassProperties,
  transformBrep,
} from '../dist/index.js';

function evalSingleBrep(features, parameters = {}) {
  const out = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features });
  const last = out.outputs[out.outputs.length - 1];
  assert.ok(last && last.brep, 'expected evaluated B-Rep output');
  return last.brep;
}

function makeBox(w = 30, d = 30, h = 20) {
  return evalSingleBrep([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
    { id: 'b', kind: 'extrude', sketch: 's', height: h },
  ]);
}

function makeCylinder(r = 15, h = 20) {
  return evalSingleBrep([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: r },
    { id: 'c', kind: 'extrude', sketch: 's', height: h },
  ]);
}

/** Exact analytical boundary curvature of a quartic Bézier [P0, P1, P2, P3, P4] at t = 0 and t = 1. */
function quarticEndCurvatures2D(cp) {
  const curv = (p0, p1, p2) => {
    const d1x = 4 * (p1[0] - p0[0]);
    const d1y = 4 * (p1[1] - p0[1]);
    const d2x = 12 * (p2[0] - 2 * p1[0] + p0[0]);
    const d2y = 12 * (p2[1] - 2 * p1[1] + p0[1]);
    const cross = Math.abs(d1x * d2y - d1y * d2x);
    const speed = Math.hypot(d1x, d1y);
    return cross / (speed ** 3);
  };
  return {
    k0: curv(cp[0], cp[1], cp[2]),
    k1: curv(cp[4], cp[3], cp[2]),
  };
}

/** Exact analytical cross-section curvature at u = u0 (or u1) of a degree-4 Bézier-section B-spline surface. */
function surfaceRailEndCurvatures(surface) {
  const dom = surfaceDomain(surface);
  const vMid = 0.5 * (dom.v[0] + dom.v[1]);
  // 4th-order one-sided stencil (exact for polynomials up to degree 4 — zero truncation error on quartic G2!).
  const h = 1e-3 * (dom.u[1] - dom.u[0]);
  const oneSided = (u0, dir) => {
    const p0 = evaluateSurface(surface, u0, vMid);
    const p1 = evaluateSurface(surface, u0 + dir * h, vMid);
    const p2 = evaluateSurface(surface, u0 + 2 * dir * h, vMid);
    const p3 = evaluateSurface(surface, u0 + 3 * dir * h, vMid);
    const p4 = evaluateSurface(surface, u0 + 4 * dir * h, vMid);
    const d1 = p0.map((_, i) => (-25 * p0[i] + 48 * p1[i] - 36 * p2[i] + 16 * p3[i] - 3 * p4[i]) / (12 * h));
    const d2 = p0.map((_, i) => (35 * p0[i] - 104 * p1[i] + 114 * p2[i] - 56 * p3[i] + 11 * p4[i]) / (12 * h * h));
    const cx = d1[1] * d2[2] - d1[2] * d2[1];
    const cy = d1[2] * d2[0] - d1[0] * d2[2];
    const cz = d1[0] * d2[1] - d1[1] * d2[0];
    const spd = Math.hypot(d1[0], d1[1], d1[2]);
    return Math.hypot(cx, cy, cz) / (spd ** 3);
  };
  return {
    k0: oneSided(dom.u[0], 1),
    k1: oneSided(dom.u[1], -1),
  };
}

test('#3865 g2PlanarFilletSection produces exact κ(0)=κ(1)=0 quartic section with equivalent-radius contacts and refuses curved sides', () => {
  const X = [10, 10];
  const s1 = { curve: { kind: 'line', p: [10, 10], d: [-1, 0] }, w: [-1, 0], n: [0, 1] };
  const s2 = { curve: { kind: 'line', p: [10, 10], d: [0, -1] }, w: [0, -1], n: [1, 0] };
  const sec = g2PlanarFilletSection(X, s1, s2, 3, 0.5, 'e0', 30, 0.5);

  // Equivalent-radius contacts on 90° corner match G1 setback = r = 3 mm
  assert.ok(Math.hypot(sec.contacts[0][0] - 7, sec.contacts[0][1] - 10) < 1e-9);
  assert.ok(Math.hypot(sec.contacts[1][0] - 10, sec.contacts[1][1] - 7) < 1e-9);

  const nurbsSeg = sec.profile[4];
  assert.equal(nurbsSeg.kind, 'nurbs');
  assert.equal(nurbsSeg.degree, 4);
  const { k0, k1 } = quarticEndCurvatures2D(nurbsSeg.controlPoints);
  assert.ok(k0 < 1e-12, `expected exact zero curvature at rail 0, got ${k0}`);
  assert.ok(k1 < 1e-12, `expected exact zero curvature at rail 1, got ${k1}`);

  // Curved side explicitly refused with G2_FILLET_UNSUPPORTED_TOPOLOGY (no G1 fallback)
  const curvedSide = { curve: { kind: 'circle', c: [0, 0], r: 10 }, w: [-1, 0], n: [0, 1] };
  assert.throws(
    () => g2PlanarFilletSection(X, curvedSide, s2, 3, 0.5, 'ec', 30),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'G2_FILLET_UNSUPPORTED_TOPOLOGY',
  );
});

test('#3865 finishBrepEdges continuity: "g2" / "curvature" achieves zero boundary curvature and strict B-Rep validity on planar edges', () => {
  const box = makeBox(30, 30, 20);
  for (const mode of ['g2', 'curvature']) {
    const res = finishBrepEdges(box, ['b.side0|b.top'], 3, 'fillet', `fg2_${mode}`, { continuity: mode });
    assert.equal(checkBrep(res, { strict: true }).valid, true);
    const filletFaces = res.faces.filter(f => f.name?.startsWith(`fg2_${mode}`));
    assert.ok(filletFaces.length >= 1, 'expected G2 fillet face(s)');
    for (const f of filletFaces) {
      assert.equal(f.surface.degreeU, 4, 'G2 section should be degree-4 quartic along cross-section');
      const { k0, k1 } = surfaceRailEndCurvatures(f.surface);
      assert.ok(k0 < 1e-6, `expected rail-0 curvature < 1e-6, got ${k0}`);
      assert.ok(k1 < 1e-6, `expected rail-1 curvature < 1e-6, got ${k1}`);
    }
  }
});

test('#3865 continuity: "g2" refuses curved edges, multi-face terminations, and 3-edge blends explicitly with zero G1 fallback', () => {
  // 1. Curved cylinder rim -> G2_FILLET_UNSUPPORTED_TOPOLOGY (never silently falls back to G1!)
  const cyl = makeCylinder(15, 20);
  const rimEdges = cyl.edges.filter(e => e.name?.includes('top')).map(e => e.name);
  assert.ok(rimEdges.length >= 1);
  assert.throws(
    () => finishBrepEdges(cyl, rimEdges, 2, 'fillet', 'fg2_cyl', { continuity: 'g2' }),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'G2_FILLET_UNSUPPORTED_TOPOLOGY',
  );

  // 2. 3-edge intersecting corner with continuity: 'g2' -> G2_FILLET_UNSUPPORTED_TOPOLOGY
  const box = makeBox(30, 30, 20);
  assert.throws(
    () => finishBrepEdges(box, ['b.side0|b.top', 'b.side1|b.top', 'b.side0|b.side1'], 3, 'fillet', 'fg2_c3', { continuity: 'g2' }),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'G2_FILLET_UNSUPPORTED_TOPOLOGY',
  );

  // 3. Multi-face termination (stepped block where an edge ends at a vertex with > 1 blocking end face)
  const stepped = evalSingleBrep([
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
    { id: 'b1', kind: 'extrude', sketch: 's1', height: 20 },
    { id: 's2', kind: 'sketch', profile: 'rectangle', min: [15, 0], max: [30, 15] },
    { id: 'b2', kind: 'extrude', sketch: 's2', from: 10, height: 15 },
    { id: 'cut', kind: 'difference', target: 'b1', tool: 'b2' },
  ]);
  // Find a straight planar edge on the stepped block whose endpoint vertex touches >= 4 faces (> 1 blocking end face)
  const loopFace = new Map(stepped.loops.map(l => [l.id, l.face]));
  const edgeFaces = new Map();
  for (const co of stepped.coedges) {
    const fid = loopFace.get(co.loop);
    let set = edgeFaces.get(co.edge);
    if (!set) { set = new Set(); edgeFaces.set(co.edge, set); }
    set.add(fid);
  }
  const vertFaces = new Map();
  for (const e of stepped.edges) {
    const fs = edgeFaces.get(e.id) ?? new Set();
    for (const v of e.vertices) {
      let s = vertFaces.get(v);
      if (!s) { s = new Set(); vertFaces.set(v, s); }
      for (const f of fs) s.add(f);
    }
  }
  const faceById = new Map(stepped.faces.map(f => [f.id, f]));
  const multiFaceEdge = stepped.edges.find(e => {
    const fs = [...(edgeFaces.get(e.id) ?? [])];
    if (fs.length !== 2) return false;
    const g0 = faceGeometry(faceById.get(fs[0]));
    const g1 = faceGeometry(faceById.get(fs[1]));
    if (g0.kind !== 'plane' || g1.kind !== 'plane') return false;
    const nDot = g0.n[0] * g1.n[0] + g0.n[1] * g1.n[1] + g0.n[2] * g1.n[2];
    if (Math.abs(nDot) > 0.99) return false; // skip coplanar seam edges
    const fSet = new Set(fs);
    return e.vertices.some(v => {
      let others = 0;
      for (const f of vertFaces.get(v) ?? []) if (!fSet.has(f)) others++;
      return others > 1;
    });
  });
  assert.ok(multiFaceEdge?.name, 'expected a stepped-block edge with multi-face termination');
  assert.throws(
    () => finishBrepEdges(stepped, [multiFaceEdge.name], 2, 'fillet', 'fg2_mf', { continuity: 'curvature' }),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'G2_FILLET_UNSUPPORTED_TOPOLOGY',
  );
});

test('#3865 edgeRadii array supports 2-edge & 3-edge distinct-radius corners in one feature and validates mismatched/invalid arrays', () => {
  const box = makeBox(40, 40, 25);

  // 1. 2 adjacent edges sharing a corner with unequal radii [3, 6]
  const twoEdge = finishBrepEdges(box, ['b.side0|b.top', 'b.side1|b.top'], 6, 'fillet', 'fe2', {
    edgeRadii: [3, 6],
  });
  assert.equal(checkBrep(twoEdge, { strict: true }).valid, true);
  const twoCylRadii = twoEdge.faces
    .map(f => faceGeometry(f))
    .filter(g => g.kind === 'cylinder')
    .map(g => g.r);
  assert.ok(twoCylRadii.some(r => Math.abs(r - 3) < 1e-4), `expected R=3 cylinder in ${twoCylRadii}`);
  assert.ok(twoCylRadii.some(r => Math.abs(r - 6) < 1e-4), `expected R=6 cylinder in ${twoCylRadii}`);

  // 2. 3 edges meeting at a shared 3-edge corner with distinct radii [3, 6, 4]
  const threeCorner = finishBrepEdges(box, ['b.side0|b.top', 'b.side1|b.top', 'b.side0|b.side1'], 6, 'fillet', 'fe3', {
    edgeRadii: [3, 6, 4],
  });
  assert.equal(checkBrep(threeCorner, { strict: true }).valid, true);
  const threeCylRadii = threeCorner.faces
    .map(f => faceGeometry(f))
    .filter(g => g.kind === 'cylinder')
    .map(g => g.r);
  assert.ok(threeCylRadii.some(r => Math.abs(r - 3) < 1e-4));
  assert.ok(threeCylRadii.some(r => Math.abs(r - 6) < 1e-4));
  assert.ok(threeCylRadii.some(r => Math.abs(r - 4) < 1e-4));

  // 3. Length mismatch -> EDGE_RADII_LENGTH_MISMATCH
  assert.throws(
    () => finishBrepEdges(box, ['b.side0|b.top', 'b.side1|b.top'], 3, 'fillet', 'fbad_len', { edgeRadii: [3] }),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'EDGE_RADII_LENGTH_MISMATCH',
  );

  // 4. Non-finite / non-positive entries -> EDGE_RADII_INVALID
  for (const bad of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => finishBrepEdges(box, ['b.side0|b.top', 'b.side1|b.top'], 3, 'fillet', 'fbad_val', { edgeRadii: [3, bad] }),
      err => kernelDiagnosticOf(err)?.diagnosticCode === 'EDGE_RADII_INVALID',
    );
  }
});

test('#3865 3-edge corner: "g2" smooth setback patch (default 1.5*radius & custom setback + unequal edgeRadii) passes strict B-Rep', () => {
  const box = makeBox(40, 40, 25);
  const cornerEdges = ['b.side0|b.top', 'b.side1|b.top', 'b.side0|b.side1'];

  // 1. Equal-radius 3-edge corner with corner: 'g2' (default setback = 1.5 * 3 = 4.5 mm)
  const reports = [];
  const g2Corner = finishBrepEdges(box, cornerEdges, 3, 'fillet', 'fcg2', {
    corner: 'g2',
    reports,
  });
  assert.equal(checkBrep(g2Corner, { strict: true }).valid, true);
  const patchFace = g2Corner.faces.find(f => f.name?.includes('fcg2.corner'));
  assert.ok(patchFace, 'expected G2 smooth setback corner face (not spherical ball)');
  assert.ok(reports.length >= 1 && reports[0].corners?.length === 1);
  assert.ok(reports[0].corners[0].maxNormalDevDeg <= 2.0, `expected smooth G1/G2 boundary <= 2°, got ${reports[0].corners[0].maxNormalDevDeg}`);

  // Verify the corner patch vertices are pulled back by >= 4.5 mm (1.5 * R) along incident edges from vertex (40, 0, 25) or shared corner
  // Find original shared vertex of cornerEdges on box
  const sharedV = box.vertices.find(v => {
    const inc = box.edges.filter(e => e.vertices.includes(v.id)).map(e => e.name);
    return cornerEdges.every(cn => inc.includes(cn));
  });
  assert.ok(sharedV, 'expected shared 3-edge vertex');
  const patchLoop = g2Corner.loops.find(l => l.id === patchFace.loops[0]);
  const patchEdgeIds = new Set(patchLoop.coedges.map(cid => g2Corner.coedges.find(c => c.id === cid).edge));
  const patchVerts = new Set();
  for (const e of g2Corner.edges) {
    if (patchEdgeIds.has(e.id)) {
      for (const vid of e.vertices) patchVerts.add(g2Corner.vertices.find(v => v.id === vid).point);
    }
  }
  const maxDistFromCorner = Math.max(...[...patchVerts].map(p => Math.hypot(p[0] - sharedV.point[0], p[1] - sharedV.point[1], p[2] - sharedV.point[2])));
  assert.ok(maxDistFromCorner >= 4.5 - 1e-3, `expected setback reach >= 4.5 mm (1.5*R), got ${maxDistFromCorner}`);

  // 2. Unequal 3-edge radii [3, 5, 4] + corner: 'g2' + explicit setback: 8 mm
  const g2Unequal = finishBrepEdges(box, cornerEdges, 5, 'fillet', 'fcg2u', {
    edgeRadii: [3, 5, 4],
    corner: 'g2',
    setback: 8,
  });
  assert.equal(checkBrep(g2Unequal, { strict: true }).valid, true);
  assert.ok(g2Unequal.faces.some(f => f.name?.includes('fcg2u.corner')));

  // 3. corner: 'g2' on a single edge (no 3-edge corner) refuses cleanly
  assert.throws(
    () => finishBrepEdges(box, [cornerEdges[0]], 3, 'fillet', 'fcg2_1', { corner: 'g2' }),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'VERTEX_BLEND_UNSUPPORTED',
  );
});

test('#3865 evaluateCadPart fillet feature wires continuity, edgeRadii, corner, and setback end-to-end', () => {
  const g2Part = evalSingleBrep([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 25 },
    { id: 'f', kind: 'fillet', target: 'b', edges: ['b.side0|b.top'], radius: 3, continuity: 'g2' },
  ]);
  assert.equal(checkBrep(g2Part, { strict: true }).valid, true);

  const varPart = evalSingleBrep([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 25 },
    {
      id: 'f',
      kind: 'fillet',
      target: 'b',
      edges: ['b.side0|b.top', 'b.side1|b.top', 'b.side0|b.side1'],
      edgeRadii: [3, 5, 4],
      corner: 'g2',
      setback: 7.5,
    },
  ]);
  assert.equal(checkBrep(varPart, { strict: true }).valid, true);
  assert.ok(varPart.faces.some(f => f.name?.includes('f.corner')));
});

test('#4004 edgeRadii descending fallback refuses consumed target edges, isolates split #1/#2 siblings, and propagates seed radius along tangent chains', () => {
  // 1. Target edge consumed by preceding large-radius fillet step -> structured BrepError (never silently skipped!)
  // Build a 40x30x20 block with a notch cut at x in [5..40], y in [-1..10], leaving a 5 mm edge along y=0 (x in [0..5])
  // adjacent to the x=0 edge (b.side3|b.top). An R=8 fillet on x=0 completely consumes the 5 mm edge!
  const notched = evalSingleBrep([
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 's1', height: 20 },
    { id: 's2', kind: 'sketch', profile: 'rectangle', min: [5, -1], max: [41, 10] },
    { id: 'c', kind: 'extrude', sketch: 's2', from: -1, height: 22 },
    { id: 'n', kind: 'difference', target: 'b', tool: 'c' },
  ]);
  const topEdgesNotched = notched.edges.filter(e => e.name?.includes('b.top'));
  const shortFrontEdge = topEdgesNotched.find(e => {
    const pts = e.curve.controlPoints;
    const ys = pts.map(p => p[1]);
    const xs = pts.map(p => p[0]);
    return ys.every(y => Math.abs(y) < 1e-4) && Math.max(...xs) <= 5.1;
  });
  const leftEdgeNotched = topEdgesNotched.find(e => {
    const pts = e.curve.controlPoints;
    const xs = pts.map(p => p[0]);
    return xs.every(x => Math.abs(x) < 1e-4);
  });
  assert.ok(shortFrontEdge?.name && leftEdgeNotched?.name, 'expected short 5 mm edge adjacent to x=0 edge');
  assert.throws(
    () => finishBrepEdges(notched, [shortFrontEdge.name, leftEdgeNotched.name], 8, 'fillet', 'f4004_consumed', {
      edgeRadii: [1.5, 8],
    }),
    err => err.name === 'BrepError' && kernelDiagnosticOf(err)?.diagnosticCode === 'RADIUS_EXCEEDS_FACE',
    'consumed target edge must refuse with structured BrepError instead of silently continuing',
  );

  // 2. Split-edge (#1 / #2) isolation: cut a central notch at x in [15..25] along y=0 so b.side0|b.top splits into #1 and #2.
  // Select ONLY #1 (x in [0..15]) + adjacent x=0 edge with edgeRadii [2, 5]; unselected #2 (x in [25..40]) must stay sharp!
  const slotted = evalSingleBrep([
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 's1', height: 20 },
    { id: 's2', kind: 'sketch', profile: 'rectangle', min: [15, -1], max: [25, 10] },
    { id: 'c', kind: 'extrude', sketch: 's2', from: -1, height: 22 },
    { id: 'n', kind: 'difference', target: 'b', tool: 'c' },
  ]);
  const frontSplitEdges = slotted.edges.filter(e => {
    if (!e.name?.includes('b.top')) return false;
    const pts = e.curve.controlPoints;
    return pts.every(p => Math.abs(p[1]) < 1e-4 && Math.abs(p[2] - 20) < 1e-4);
  });
  assert.equal(frontSplitEdges.length, 2, `expected 2 split front top edges (#1 and #2), got ${frontSplitEdges.map(e => e.name).join(', ')}`);
  const leftSplit = frontSplitEdges.find(e => Math.min(...e.curve.controlPoints.map(p => p[0])) < 1);
  const rightSplit = frontSplitEdges.find(e => Math.min(...e.curve.controlPoints.map(p => p[0])) > 20);
  const leftTopEdge = slotted.edges.find(e =>
    e.name?.includes('b.top') && e.curve.controlPoints.every(p => Math.abs(p[0]) < 1e-4 && Math.abs(p[2] - 20) < 1e-4),
  );
  assert.ok(leftSplit?.name && rightSplit?.name && leftTopEdge?.name);
  assert.equal(leftSplit.name.split('#')[0], rightSplit.name.split('#')[0], 'both split siblings share the same base name');

  const isolated = finishBrepEdges(slotted, [leftSplit.name, leftTopEdge.name], 5, 'fillet', 'f4004_iso', {
    edgeRadii: [2, 5],
  });
  assert.equal(checkBrep(isolated, { strict: true }).valid, true);
  // Both R=2 and R=5 cylindrical fillets must be present on the selected edges
  const isoCylRadii = isolated.faces.map(f => faceGeometry(f)).filter(g => g.kind === 'cylinder').map(g => g.r);
  assert.ok(isoCylRadii.some(r => Math.abs(r - 2) < 1e-4), `expected R=2 fillet on selected #1, got ${isoCylRadii}`);
  assert.ok(isoCylRadii.some(r => Math.abs(r - 5) < 1e-4), `expected R=5 fillet on adjacent edge, got ${isoCylRadii}`);
  // Unselected sibling #2 (x in [25..40], y=0, z=20) must remain an untouched sharp edge!
  const preservedRightEdge = isolated.edges.find(e => {
    const pts = e.curve.controlPoints;
    const xs = pts.map(p => p[0]);
    const ys = pts.map(p => p[1]);
    const zs = pts.map(p => p[2]);
    return ys.every(y => Math.abs(y) < 1e-4)
      && zs.every(z => Math.abs(z - 20) < 1e-4)
      && Math.abs(Math.min(...xs) - 25) < 1e-3
      && Math.abs(Math.max(...xs) - 40) < 1e-3;
  });
  assert.ok(preservedRightEdge, 'unselected split sibling #2 (x in [25..40], y=0, z=20) must remain sharp and unfilleted');

  // 3. Tangent-chain seed radius propagation & conflicting seed radii refusal:
  // Start with a 50x40x20 box whose vertical edge at (50, 0) is already filleted with R=8, so the top loop
  // has tangent-continuous edges (y=0 straight -> R=8 arc -> x=50 straight) while the opposite edge x=0 is non-tangent!
  const preRounded = evalSingleBrep([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
    { id: 'v', kind: 'fillet', target: 'b', edges: ['b.side0|b.side1'], radius: 8 },
  ]);
  const topEdgesPre = preRounded.edges.filter(e =>
    e.curve.controlPoints.every(p => Math.abs(p[2] - 20) < 1e-4),
  );
  const tanSeedStraight = topEdgesPre.find(e =>
    e.curve.degree === 1 && e.curve.controlPoints.every(p => Math.abs(p[1]) < 1e-4),
  );
  const tanArc = topEdgesPre.find(e => e.curve.degree > 1);
  const tanContStraight = topEdgesPre.find(e =>
    e.curve.degree === 1 && e.curve.controlPoints.every(p => Math.abs(p[0] - 50) < 1e-4),
  );
  const oppStraight = topEdgesPre.find(e =>
    e.curve.degree === 1 && e.curve.controlPoints.every(p => Math.abs(p[0]) < 1e-4),
  );
  assert.ok(tanSeedStraight?.name && tanArc?.name && tanContStraight?.name && oppStraight?.name);

  // 3a. edgeRadii: [2, 6] on [tanSeedStraight, oppStraight] must propagate R=2 (NOT maxR=6!) along tanArc & tanContStraight
  const tanProp = finishBrepEdges(preRounded, [tanSeedStraight.name, oppStraight.name], 6, 'fillet', 'f4004_tan', {
    edgeRadii: [2, 6],
  });
  assert.equal(checkBrep(tanProp, { strict: true }).valid, true);
  // Check that the torus/fillet created along the R=8 curved corner has minor radius 2 (not 6!)
  const newFilletFaces = tanProp.faces.filter(f => f.name?.startsWith('f4004_tan'));
  assert.ok(newFilletFaces.length >= 4, 'expected fillets on oppStraight (R=6) plus tangent chain (R=2)');
  const r1Faces = newFilletFaces.filter(f => f.name?.startsWith('f4004_tan_r1'));
  const r0Faces = newFilletFaces.filter(f => f.name?.startsWith('f4004_tan_r0'));
  // Step 0 (R=6) must ONLY fillet oppStraight (1 cylinder of R=6); Step 1 (R=2) must fillet the entire 3-edge tangent chain!
  assert.equal(r0Faces.length, 1, `expected only 1 face in R=6 step (oppStraight), got ${r0Faces.map(f => f.name).join(', ')}`);
  assert.ok(Math.abs(faceGeometry(r0Faces[0]).r - 6) < 1e-4);
  assert.ok(r1Faces.length >= 3, `expected >= 3 faces in R=2 tangent chain step, got ${r1Faces.length}`);
  const r1Cyls = r1Faces.map(f => faceGeometry(f)).filter(g => g.kind === 'cylinder');
  assert.ok(r1Cyls.length >= 2 && r1Cyls.every(g => Math.abs(g.r - 2) < 1e-4), `all tangent-chain cylinders must have R=2, got ${r1Cyls.map(g => g.r)}`);

  // 3b. Conflicting seed radii on two edges of the same tangent chain -> EDGE_RADII_INVALID
  assert.throws(
    () => finishBrepEdges(preRounded, [tanSeedStraight.name, tanContStraight.name], 5, 'fillet', 'f4004_conflict', {
      edgeRadii: [2, 5],
    }),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'EDGE_RADII_INVALID',
    'conflicting seed radii in one tangent chain must refuse with EDGE_RADII_INVALID',
  );
});

test('#5971: continuity=g2 combined with corner=g2 never emits self-contradicting "use corner: \\"g2\\"" or TS syntax', () => {
  const box = makeBox(40, 30, 20);
  const allEdges = box.edges.map(e => e.name).filter(Boolean);

  // 1. continuity: 'g2' + corner: 'g2' on box all edges -> refuses without contradicting corner=g2 or leaking TS syntax
  assert.throws(
    () => finishBrepEdges(box, allEdges, 2, 'fillet', 'fg2_c2', { continuity: 'g2', corner: 'g2' }),
    err => {
      const diag = kernelDiagnosticOf(err);
      const msg = String(err?.message ?? '');
      return (
        diag?.diagnosticCode === 'G2_FILLET_UNSUPPORTED_TOPOLOGY' &&
        !msg.includes('corner: "g2"') &&
        /continuity=g1 with corner=g2/.test(msg)
      );
    },
  );

  // 2. continuity: 'g2' without corner: 'g2' on 3-edge box corner -> refuses with clean barocad-aligned hint
  assert.throws(
    () => finishBrepEdges(box, allEdges, 2, 'fillet', 'fg2_only', { continuity: 'g2' }),
    err => {
      const diag = kernelDiagnosticOf(err);
      const msg = String(err?.message ?? '');
      return (
        diag?.diagnosticCode === 'G2_FILLET_UNSUPPORTED_TOPOLOGY' &&
        !msg.includes('corner: "g2"') &&
        /continuity=g1 with corner=g2/.test(msg)
      );
    },
  );

  // 3. Suggested remediation continuity: 'g1' + corner: 'g2' succeeds with strict B-Rep
  const okRes = finishBrepEdges(box, allEdges, 2, 'fillet', 'fg1_c2', { continuity: 'g1', corner: 'g2' });
  assert.equal(checkBrep(okRes, { strict: true }).valid, true);
});

test('#5966 & #5945: G2 continuity on closed tangent line+arc rims (exact quartic zero curvature + SE(3) invariance) and 3-face full-round [sideA, center, sideB]', () => {
  // 1. Rounded-rect (60x40x30, r=8) closed top rim with continuity: 'g2' -> strict B-Rep + exact degree-4 quartics (k0,k1 < 1e-5)
  const rrLoop = [
    { kind: 'line', start: [-22, -20] },
    { kind: 'arc', start: [22, -20], center: [22, -12], direction: 'ccw' },
    { kind: 'line', start: [30, -12] },
    { kind: 'arc', start: [30, 12], center: [22, 12], direction: 'ccw' },
    { kind: 'line', start: [22, 20] },
    { kind: 'arc', start: [-22, 20], center: [-22, 12], direction: 'ccw' },
    { kind: 'line', start: [-30, 12] },
    { kind: 'arc', start: [-30, -12], center: [-22, -12], direction: 'ccw' },
  ];
  const rrBrep = evalSingleBrep([
    { id: 'sk', kind: 'sketch', profile: 'loop', segments: rrLoop },
    { id: 'cap', kind: 'extrude', sketch: 'sk', height: 30 },
  ]);
  const topEdges = rrBrep.edges.filter(e => e.name?.includes('top')).map(e => e.name);
  assert.equal(topEdges.length, 8);
  const g2Res = finishBrepEdges(rrBrep, topEdges, 5, 'fillet', 'fg2_rr', { continuity: 'g2' });
  assert.equal(checkBrep(g2Res, { strict: true }).valid, true);
  const g2Faces = g2Res.faces.filter(f => f.name?.startsWith('fg2_rr'));
  assert.ok(g2Faces.length >= 8, `expected >= 8 G2 fillet faces, got ${g2Faces.length}`);
  for (const f of g2Faces) {
    assert.equal(f.surface.degreeU, 4, `G2 face ${f.name} must be degree-4 quartic`);
    const { k0, k1 } = surfaceRailEndCurvatures(f.surface);
    assert.ok(k0 < 1e-5, `G2 face ${f.name} rail-0 curvature ${k0} must be < 1e-5`);
    assert.ok(k1 < 1e-5, `G2 face ${f.name} rail-1 curvature ${k1} must be < 1e-5`);
  }
  const unfilletedVol = (60 * 40 - (4 - Math.PI) * 64) * 30;
  const g2Vol = brepMassProperties(g2Res, 1).volume;
  assert.ok(g2Vol > unfilletedVol - 700 && g2Vol < unfilletedVol - 250, `unexpected G2 rounded-rect volume ${g2Vol}`);

  // 1b. SE(3) rotation invariance: tilted rounded-rect produces identical G2 volume
  const c = Math.cos(0.42), s = Math.sin(0.42);
  const tiltedRr = transformBrep(rrBrep, {
    matrix: [1, 0, 0, 0, c, -s, 0, s, c],
    translation: [12, -7, 5],
  });
  const tiltedTopEdges = tiltedRr.edges.filter(e => e.name?.includes('top')).map(e => e.name);
  const tiltedG2 = finishBrepEdges(tiltedRr, tiltedTopEdges, 5, 'fillet', 'fg2_rr_tilt', { continuity: 'g2' });
  assert.equal(checkBrep(tiltedG2, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(tiltedG2, 1).volume - g2Vol) < 1e-2, 'G2 volume must be SE(3) invariant');

  // 1c. Drafted (conical non-orthogonal) rounded-rect rim MUST still refuse continuity: 'g2' (never falls back to G1!)
  const draftedRr = evalSingleBrep([
    { id: 'sk', kind: 'sketch', profile: 'loop', segments: rrLoop },
    { id: 'cap', kind: 'extrude', sketch: 'sk', height: 30 },
    { id: 'd1', kind: 'draft', target: 'cap', faces: ['cap.side0', 'cap.side1', 'cap.side2', 'cap.side3', 'cap.side4', 'cap.side5', 'cap.side6', 'cap.side7'], angle: 3, pull: 'z' },
  ]);
  const draftedTopEdges = draftedRr.edges.filter(e => e.name?.includes('top')).map(e => e.name);
  assert.throws(
    () => finishBrepEdges(draftedRr, draftedTopEdges, 3, 'fillet', 'fg2_draft_refuse', { continuity: 'g2' }),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'G2_FILLET_UNSUPPORTED_TOPOLOGY',
  );

  // 2. #5945: 3-face full-round [sideA, center, sideB] in any order matches exact analytical volumes & refuses conflicting along
  const tabBase = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [-20, -6], max: [20, 6] },
    { id: 'tab', kind: 'extrude', sketch: 's', height: 24 },
  ];
  const expectedAcrossY = 40 * 12 * 24 - (12 * 6 - (Math.PI * 36) / 2) * 40;
  const expectedAcrossX = 40 * 12 * 24 - (40 * 20 - (Math.PI * 400) / 2) * 12;
  for (const triplet of [
    ['tab.side0', 'tab.top', 'tab.side2'],
    ['tab.side2', 'tab.top', 'tab.side0'],
    ['tab.top', 'tab.side0', 'tab.side2'],
  ]) {
    const fr = evalSingleBrep([...tabBase, { id: 'fr', kind: 'full-round', target: 'tab', faces: triplet }]);
    assert.equal(checkBrep(fr, { strict: true }).valid, true);
    const v = brepMassProperties(fr, 1).volume;
    assert.ok(Math.abs(v - expectedAcrossY) < 1e-2, `triplet ${triplet.join(',')} vol=${v}, expected=${expectedAcrossY}`);
  }
  const frAcrossX = evalSingleBrep([...tabBase, { id: 'fr', kind: 'full-round', target: 'tab', faces: ['tab.side1', 'tab.top', 'tab.side3'] }]);
  assert.equal(checkBrep(frAcrossX, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(frAcrossX, 1).volume - expectedAcrossX) < 1e-2);

  assert.throws(
    () => evalSingleBrep([...tabBase, { id: 'fr', kind: 'full-round', target: 'tab', faces: ['tab.side0', 'tab.top', 'tab.side2'], along: 'y' }]),
    /\[FULL_ROUND_FACE\]/,
  );
});
