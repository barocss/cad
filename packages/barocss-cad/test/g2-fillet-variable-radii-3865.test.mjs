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
