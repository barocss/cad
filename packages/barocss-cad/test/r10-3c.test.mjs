import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  checkOutput,
  diagnoseMesh,
  evaluateCadPart,
  finishBrepEdges,
  massPropertiesOf,
  tessellateBrep,
} from '../dist/index.js';
import { Location, part } from '../dist/api/index.js';
import { curveDomain, evaluateCurve } from '../dist/core/math.js';

// R10.3c (D94): R10.1's closed-form tools ending at a cylinder across the edge — a rod's feet on a round plate, ending at
// its rim — run past and are cut by that cylinder, near that end only (they stopped square before: 1.7–6.5 % too much on
// the cases tried). Where the tool's end would lie across a seam between the body's faces on that cylinder, or the Boolean
// fails with the cut, the end stops square as before.
const D = f => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: f });
const out = f => evaluateCadPart(D(f)).outputs.at(-1);
const yz = { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] };
const rod = (from = -10) => [{ id: 'cs', kind: 'sketch', profile: 'circle', center: [0, 10], radius: 4, plane: yz }, { id: 'c0', kind: 'extrude', sketch: 'cs', height: 60, from }];
// The fillet's section between the plate's top (z = 10) and the rod (radius 4, its axis at the top), radius r: at y its
// height h(y) — above the top or the rod, below the fillet's arc.
const X16 = [0.0950125098376374, 0.2816035507792589, 0.4580167776572274, 0.6178762444026438, 0.7554044083550030, 0.8656312023878318, 0.9445750230732326, 0.9894009349916499], W16 = [0.1894506104550685, 0.1826034150449236, 0.1691565193950025, 0.1495959888165767, 0.1246289712555339, 0.0951585116824928, 0.0622535239386479, 0.0271524594117541];
const gl = (f, a, b, n = 400) => { let s = 0; const hh = (b - a) / n; for (let i = 0; i < n; i++) { const m = a + (i + 0.5) * hh; for (let k = 0; k < 8; k++) { const d = hh / 2 * X16[k]; s += hh / 2 * W16[k] * (f(m - d) + f(m + d)); } } return s; };
/** The two feet's fillets of the rod across a round plate of radius R: ∫ over each section of the chord 2 √(R² − y²) at y. */
function onDisc(R, r) {
  const yc = Math.sqrt((4 + r) ** 2 - r ** 2), yt = 4 * yc / (4 + r);
  const h = y => Math.max(0, 10 + r - Math.sqrt(Math.max(0, r * r - (y - yc) ** 2)) - (y < 4 ? 10 + Math.sqrt(16 - y * y) : 10)), g = y => h(y) * 2 * Math.sqrt(R * R - y * y);
  // (Across [yt, 4] in t with y = 4 − t²: the rod's √(16 − y²) has an infinite slope at 4.)
  return 2 * (gl(t => g(4 - t * t) * 2 * t, 0, Math.sqrt(4 - yt)) + gl(g, 4, yc));
}

test('R10.3c a rod across a round plate, its feet filleted (R10.1\'s translational tools): cut by the plate\'s rim — the two feet\'s ∫ of the section across the disc\'s chord, to 1e-6 (the tools\' cuts by the rim are fitted curves); near a seam of the rim, the ends stop square as before (valid, over)', () => {
  const R = 20, disc = [{ id: 'p', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R }, { id: 'pe', kind: 'extrude', sketch: 'p', height: 10 }];
  const across = deg => [...disc, ...rod(-30), ...(deg ? [{ id: 'c', kind: 'rotate', target: 'c0', axis: 'z', angle: deg, pivot: [0, 0, 10] }] : []), { id: 'g', kind: 'union', target: 'pe', tool: deg ? 'c' : 'c0' }];
  for (const [deg, r] of [[0, 1], [45, 1], [60, 1.5], [90, 2], [25, 2]]) {
    const body = across(deg), o0 = out(body), feet = o0.brep.edges.filter(e => /c0\.side0/.test(e.name) && /pe\.top/.test(e.name)).map(e => e.name);
    const o = out([...body, { id: 'f', kind: 'fillet', target: 'g', edges: feet, radius: r }]);
    assert.equal(checkOutput(o).valid, true, `${deg}° r ${r}`);
    const got = massPropertiesOf(o).volume - massPropertiesOf(o0).volume, exact = onDisc(R, r);
    assert.ok(Math.abs(got / exact - 1) < 1e-6, `${deg}° r ${r}: ${got} vs ${exact} (${got / exact - 1})`);
  }
  // At 10° one foot's ends lie across the rim's seams (x = ±20): those stop square at their vertices, as before.
  const body = across(10), o0 = out(body), feet = o0.brep.edges.filter(e => /c0\.side0/.test(e.name) && /pe\.top/.test(e.name)).map(e => e.name);
  const o = out([...body, { id: 'f', kind: 'fillet', target: 'g', edges: feet, radius: 1 }]);
  assert.equal(checkOutput(o).valid, true);
  const got = massPropertiesOf(o).volume - massPropertiesOf(o0).volume, exact = onDisc(R, 1);
  assert.ok(got > exact && got < 1.02 * exact, `${got} vs ${exact}`);
});

test('R10.3c general fillet and chamfer ending at a curved cylinder rim (tilted rod foot on a round plate) succeed with strict manifold validity', () => {
  const disc = [{ id: 'p', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 }, { id: 'pe', kind: 'extrude', sketch: 'p', height: 10 }];
  const body = [...disc, ...rod(-30), { id: 'c', kind: 'rotate', target: 'c0', axis: 'y', angle: 5, pivot: [0, 0, 10] }, { id: 'g', kind: 'union', target: 'pe', tool: 'c' }];
  const o0 = out(body);
  const foot = o0.brep.edges.find(e => /c0\.side0/.test(e.name) && /pe\.top/.test(e.name)).name;
  const v0 = massPropertiesOf(o0).volume;

  const filleted = out([...body, { id: 'f', kind: 'fillet', target: 'g', edges: [foot], radius: 1 }]);
  assert.equal(checkOutput(filleted).valid, true);
  const dvFillet = massPropertiesOf(filleted).volume - v0;
  assert.ok(dvFillet > 5 && dvFillet < 9, `unexpected fillet volume delta ${dvFillet}`);

  const chamfered = out([...body, { id: 'ch', kind: 'chamfer', target: 'g', edges: [foot], distance: 1 }]);
  assert.equal(checkOutput(chamfered).valid, true);
  const dvChamfer = massPropertiesOf(chamfered).volume - v0;
  assert.ok(dvChamfer > dvFillet, `concave chamfer delta (${dvChamfer}) should exceed fillet delta (${dvFillet})`);
});

// Helper: extract ordered edge names around a face's outer loop.
function outerEdgeNames(brep, face) {
  const loopMap = new Map(brep.loops.map(l => [l.id, l]));
  const ceMap = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeMap = new Map(brep.edges.map(e => [e.id, e]));
  return loopMap.get(face.loops[0]).coedges.map(cid => edgeMap.get(ceMap.get(cid).edge).name);
}

// Helper: signed outward normal from a face's analytic descriptor (`analytic.outward` already encodes `face.sense`).
function analyticOutwardNormal(face, p) {
  const a = face.analytic;
  if (!a) return null;
  const norm = v => { const l = Math.hypot(v[0], v[1], v[2]); return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : null; };
  if (a.kind === 'plane') return norm(a.normal);
  const ax = norm(a.axis);
  if (!ax) return null;
  const c = a.origin ?? a.center;
  const d = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
  const proj = d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2];
  const rad = [d[0] - ax[0] * proj, d[1] - ax[1] * proj, d[2] - ax[2] * proj];
  const out = a.outward ?? 1;
  if (a.kind === 'cylinder') return norm([rad[0] * out, rad[1] * out, rad[2] * out]);
  if (a.kind === 'torus') {
    const rl = Math.hypot(rad[0], rad[1], rad[2]);
    if (rl < 1e-12) return null;
    const ring = [c[0] + (rad[0] / rl) * a.majorRadius, c[1] + (rad[1] / rl) * a.majorRadius, c[2] + (rad[2] / rl) * a.majorRadius];
    return norm([(p[0] - ring[0]) * out, (p[1] - ring[1]) * out, (p[2] - ring[2]) * out]);
  }
  return null;
}

function assertWatertightNoFlippedNormals(brep, label) {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 12 });
  const diag = diagnoseMesh(mesh.positions, mesh.indices);
  assert.equal(diag.closed, true, `${label}: mesh must be closed`);
  assert.equal(diag.nonManifoldEdges, 0, `${label}: nonManifoldEdges=${diag.nonManifoldEdges}`);
  assert.equal(diag.inconsistentEdges, 0, `${label}: inconsistentEdges=${diag.inconsistentEdges}`);
  assert.equal(diag.duplicates, 0, `${label}: duplicates=${diag.duplicates}`);
  assert.equal(diag.pieces, 1, `${label}: pieces=${diag.pieces}`);
  let flipped = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const i0 = mesh.indices[t], i1 = mesh.indices[t + 1], i2 = mesh.indices[t + 2];
    const ax = mesh.positions[i1 * 3] - mesh.positions[i0 * 3];
    const ay = mesh.positions[i1 * 3 + 1] - mesh.positions[i0 * 3 + 1];
    const az = mesh.positions[i1 * 3 + 2] - mesh.positions[i0 * 3 + 2];
    const bx = mesh.positions[i2 * 3] - mesh.positions[i0 * 3];
    const by = mesh.positions[i2 * 3 + 1] - mesh.positions[i0 * 3 + 1];
    const bz = mesh.positions[i2 * 3 + 2] - mesh.positions[i0 * 3 + 2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-12) continue;
    for (const vi of [i0, i1, i2]) {
      const vx = mesh.normals[vi * 3], vy = mesh.normals[vi * 3 + 1], vz = mesh.normals[vi * 3 + 2];
      const vl = Math.hypot(vx, vy, vz);
      assert.ok(vl > 1e-9, `${label}: zero vertex normal at ${vi}`);
      if ((nx * vx + ny * vy + nz * vz) / (nl * vl) < 0) flipped++;
    }
  }
  assert.equal(flipped, 0, `${label}: expected 0 inverted triangle-vs-vertex normals, got ${flipped}`);
}

test('R10.3c (#5268): split rect+cylinder union exterior cylinder-clip keeps smooth torus blends (no spurious square-cap fallback across R1.5..R4.0)', () => {
  const buildBase = () => part('split-rect-cyl-5268')
    .box({ w: 38.1, d: 13.8, h: 12 })
    .moved(Location.at([-4.4, -6.9, 0]))
    .union(t => t.cylinder({ r: 12.9, h: 12 }).moved(Location.at([2.4, 0, 0])))
    .hole(b => b.faces().facing('+z'), { d: 8, x: 8, y: 0 })
    .split({ axis: 'x', at: 8 });
  const splitPart = buildBase();
  const [neg, pos] = evaluateCadPart(splitPart.doc).outputs;
  const negVol = brepMassProperties(neg.brep, 1).volume;
  const frontEdges = outerEdgeNames(pos.brep, pos.brep.faces.find(f => f.name === 'extrude1.side0'));
  const backEdges = outerEdgeNames(pos.brep, pos.brep.faces.find(f => f.name === 'extrude1.side2'));

  // Radius sweep crosses the old bogus 2.725 mm threshold (2*12.9 / (8*1.1835)) cleanly with 0 tool slabs and 4 tori.
  let prevVol = Infinity;
  let volR3 = 0;
  for (const r of [1.5, 2.7, 2.75, 3.0, 4.0]) {
    const fil = finishBrepEdges(pos.brep, frontEdges, r, 'fillet', 'fillet1');
    const chk = checkBrep(fil, { strict: true });
    assert.equal(chk.valid, true, `split R=${r}: strict check failed: ${chk.issues.join('; ')}`);
    const toolFaces = fil.faces.filter(f => (f.name ?? '').includes('.tool')).length;
    const torusFaces = fil.faces.filter(f => f.analytic?.kind === 'torus').length;
    assert.equal(toolFaces, 0, `split R=${r}: expected 0 flat tool-cap slabs, got ${toolFaces}`);
    assert.equal(torusFaces, 4, `split R=${r}: expected 4 analytic torus corner/rim blends, got ${torusFaces}`);
    assert.equal(fil.bodies.length, 1, `split R=${r}: must remain 1 body`);
    const vol = brepMassProperties(fil, 1).volume;
    assert.ok(vol < prevVol, `split R=${r}: volume must decrease monotonically (${vol} vs prev ${prevVol})`);
    prevVol = vol;
    if (r === 3.0) {
      volR3 = vol;
      // Signed G1 continuity check (no Math.abs!) on all 4 shared edges of the concave vertical rect-cylinder fillet.
      const loopMap = new Map(fil.loops.map(l => [l.id, l]));
      const faceMap = new Map(fil.faces.map(f => [f.id, f]));
      const eUses = new Map();
      for (const ce of fil.coedges) {
        const f = faceMap.get(loopMap.get(ce.loop).face);
        const list = eUses.get(ce.edge) ?? [];
        list.push(f);
        eUses.set(ce.edge, list);
      }
      const concaveCyl = fil.faces.find(f => f.name?.startsWith('fillet1.face') && f.analytic?.kind === 'cylinder' && f.sense === 'reversed');
      assert.ok(concaveCyl, 'split R=3.0: expected concave vertical rect-cylinder fillet face');
      let seamCount = 0;
      for (const e of fil.edges) {
        const fs = eUses.get(e.id) ?? [];
        if (fs.length !== 2 || !fs.includes(concaveCyl)) continue;
        const [t0, t1] = curveDomain(e.curve);
        const pMid = evaluateCurve(e.curve, (t0 + t1) / 2);
        const n0 = analyticOutwardNormal(fs[0], pMid);
        const n1 = analyticOutwardNormal(fs[1], pMid);
        assert.ok(n0 && n1, `split R=3.0: expected analytic normals along ${fs[0].name}<->${fs[1].name}`);
        const d = n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2];
        assert.ok(d >= 1 - 1e-6, `split R=3.0: signed G1 mismatch ${d} along ${fs[0].name}<->${fs[1].name}`);
        seamCount++;
      }
      assert.equal(seamCount, 4, 'split R=3.0: expected 4 tangent seams around concave vertical fillet');
      assertWatertightNoFlippedNormals(fil, 'split R=3.0 front');
    }
  }
  assert.ok(Math.abs(negVol + volR3 - 8704.5) < 2.0, `split R=3.0 combined volume expected ~8704.5 mm^3, got ${negVol + volR3}`);

  // Mirror symmetry (back face) and arbitrary off-origin tilted affine frame match volume to 1e-4 mm^3.
  const filBack = finishBrepEdges(pos.brep, backEdges, 3.0, 'fillet', 'fillet1');
  assert.equal(checkBrep(filBack, { strict: true }).valid, true);
  assert.equal(filBack.faces.filter(f => (f.name ?? '').includes('.tool')).length, 0);
  assert.ok(Math.abs(brepMassProperties(filBack, 1).volume - volR3) < 1e-4);

  const tiltedDoc = splitPart.body('split1/1').moved(Location.of({ position: [15, -20, 7], rotation: [25, -35, 15] }));
  const tiltedBody = evaluateCadPart(tiltedDoc.doc).outputs.find(o => o.brep.faces.some(f => f.name === 'extrude1.side0'));
  const filTilted = finishBrepEdges(tiltedBody.brep, outerEdgeNames(tiltedBody.brep, tiltedBody.brep.faces.find(f => f.name === 'extrude1.side0')), 3.0, 'fillet', 'fillet1');
  assert.equal(checkBrep(filTilted, { strict: true }).valid, true);
  assert.equal(filTilted.faces.filter(f => (f.name ?? '').includes('.tool')).length, 0);
  assert.equal(filTilted.faces.filter(f => f.analytic?.kind === 'torus').length, 4);
  assert.ok(Math.abs(brepMassProperties(filTilted, 1).volume - volR3) < 1e-3);

  // Unsplit body must likewise stay continuous across R=2.7 -> 2.75 -> 3.0 -> 4.0 (no +191.5 mm^3 jump).
  const unsplitOut = evaluateCadPart(
    part('unsplit-rect-cyl-5268')
      .box({ w: 38.1, d: 13.8, h: 12 })
      .moved(Location.at([-4.4, -6.9, 0]))
      .union(t => t.cylinder({ r: 12.9, h: 12 }).moved(Location.at([2.4, 0, 0])))
      .hole(b => b.faces().facing('+z'), { d: 8, x: 8, y: 0 }).doc,
  ).outputs[0];
  const unsplitEdges = outerEdgeNames(unsplitOut.brep, unsplitOut.brep.faces.find(f => f.name === 'extrude1.side0'));
  let prevUnsplitVol = Infinity;
  for (const r of [2.7, 2.75, 3.0, 4.0]) {
    const fu = finishBrepEdges(unsplitOut.brep, unsplitEdges, r, 'fillet', 'fillet1');
    assert.equal(checkBrep(fu, { strict: true }).valid, true, `unsplit R=${r}`);
    assert.equal(fu.faces.filter(f => f.analytic?.kind === 'torus').length, 6, `unsplit R=${r}: expected 6 torus blends`);
    const v = brepMassProperties(fu, 1).volume;
    assert.ok(v < prevUnsplitVol, `unsplit R=${r}: expected monotonic decrease (${v} vs ${prevUnsplitVol})`);
    prevUnsplitVol = v;
  }

  // Fallback path (Pillar 4): genuinely narrow cylinder (2*4 = 8 < run at R=2.0) falls back to square caps cleanly as 1 valid closed solid.
  const tinyOut = evaluateCadPart(
    part('tiny-cyl-fallback')
      .box({ w: 12, d: 4, h: 10 })
      .moved(Location.at([0, -2, 0]))
      .union(t => t.cylinder({ r: 4, h: 10 }).moved(Location.at([0, 0, 0]))).doc,
  ).outputs[0];
  const tinyEdges = outerEdgeNames(tinyOut.brep, tinyOut.brep.faces.find(f => f.analytic?.kind === 'plane' && f.analytic.normal[1] < -0.9));
  const fTiny = finishBrepEdges(tinyOut.brep, tinyEdges, 2.0, 'fillet', 'fillet1');
  assert.equal(checkBrep(fTiny, { strict: true }).valid, true);
  assert.equal(fTiny.bodies.length, 1);
  assert.ok(fTiny.faces.filter(f => (f.name ?? '').includes('.tool')).length > 0, 'narrow cylinder should trigger square-cap fallback');
  assertWatertightNoFlippedNormals(fTiny, 'tiny cylinder fallback');

  // Oblique concave ledge ending at exterior cylinder (w ~ 0.453, run > chord at R=2.5) stays strictly valid single body with monotonic volume gain.
  const oblOut = evaluateCadPart(
    part('oblique-concave-cyl')
      .box({ w: 30, d: 26, h: 6 }).moved(Location.at([0, -14, 0]))
      .union(t => t.box({ w: 30, d: 20, h: 12 }).moved(Location.at([0, -11.5, 0])))
      .union(t => t.cylinder({ r: 12.9, h: 12 }).moved(Location.at([0, 0, 0]))).doc,
  ).outputs[0];
  const oblEdge = oblOut.brep.edges.find(e => {
    const cps = e.curve.controlPoints;
    return cps.length === 2 && Math.abs(cps[0][2] - 6) < 0.01 && Math.abs(cps[1][2] - 6) < 0.01 && Math.abs(cps[0][1] + 11.5) < 0.01 && Math.abs(cps[1][1] + 11.5) < 0.01;
  }).name;
  let prevOblVol = brepMassProperties(oblOut.brep, 1).volume;
  for (const r of [1.0, 1.5, 2.0, 2.5]) {
    const fo = finishBrepEdges(oblOut.brep, [oblEdge], r, 'fillet', 'fillet1');
    assert.equal(checkBrep(fo, { strict: true }).valid, true, `oblique concave R=${r}`);
    assert.equal(fo.bodies.length, 1, `oblique concave R=${r}`);
    const vo = brepMassProperties(fo, 1).volume;
    assert.ok(vo > prevOblVol, `oblique concave R=${r}: volume must grow monotonically (${vo} vs ${prevOblVol})`);
    prevOblVol = vo;
  }

  // Oblique far-side punch-through guard (`dual-cx`, y0 = 0.88 * 12.9 = 11.352 mm, chord = 12.254 mm < 2 * r = 25.8 mm):
  // The unselected left rib (x <= -5) must never be gouged by a protruding tool across R=1.0..3.1 (including R=1.50).
  const y0 = 0.88 * 12.9;
  const xEntry = Math.sqrt(12.9 * 12.9 - y0 * y0);
  const dualCxOut = evaluateCadPart(
    part('dual-convex-punch-guard')
      .box({ w: 50, d: 18, h: 2 }).moved(Location.at([-25, -9, 0]))
      .union(t => t.cylinder({ r: 12.9, h: 14 }).moved(Location.at([0, 0, 0])))
      .union(t => t.box({ w: 20, d: 5, h: 14 }).moved(Location.at([5, -y0, 0])))
      .union(t => t.box({ w: 20, d: 5, h: 14 }).moved(Location.at([-25, -y0, 0]))).doc,
  ).outputs[0];
  const dualCxEdge = dualCxOut.brep.edges.find(e => {
    const cps = e.curve.controlPoints;
    return cps.length === 2 && Math.abs(cps[0][2] - 14) < 0.05 && Math.abs(cps[1][2] - 14) < 0.05
      && Math.abs(cps[0][1] + y0) < 0.05 && Math.min(cps[0][0], cps[1][0]) > 4;
  }).name;
  const dualCxBaseVol = brepMassProperties(dualCxOut.brep, 1).volume;
  const dualCxEdgeLen = 25 - xEntry;
  for (const r of [1.0, 1.5, 2.0, 2.5, 3.0, 3.1]) {
    const fc = finishBrepEdges(dualCxOut.brep, [dualCxEdge], r, 'fillet', 'fillet1');
    assert.equal(checkBrep(fc, { strict: true }).valid, true, `dual-cx R=${r}`);
    assert.equal(fc.bodies.length, 1, `dual-cx R=${r}`);
    const filFaces = fc.faces.filter(f => (f.name ?? '').includes('fillet1'));
    const loopMap = new Map(fc.loops.map(l => [l.id, l]));
    const ceMap = new Map(fc.coedges.map(c => [c.id, c]));
    const edgeMap = new Map(fc.edges.map(e => [e.id, e]));
    let filMinX = Infinity;
    for (const ff of filFaces) {
      for (const lid of ff.loops) {
        for (const cid of loopMap.get(lid).coedges) {
          for (const cp of edgeMap.get(ceMap.get(cid).edge).curve.controlPoints) {
            if (cp[0] < filMinX) filMinX = cp[0];
          }
        }
      }
    }
    assert.ok(filMinX >= xEntry - 1e-3, `dual-cx R=${r}: fillet punched past entry (${filMinX} < ${xEntry})`);
    const removed = dualCxBaseVol - brepMassProperties(fc, 1).volume;
    const expected = (1 - Math.PI / 4) * r * r * dualCxEdgeLen;
    assert.ok(removed <= expected + 0.05, `dual-cx R=${r}: excess removal ${removed} vs ${expected}`);
  }

  // Oblique concave flank overhang guard (`dual-conc`, y0 = 0.88 * 12.9 = 11.352 mm):
  // Unclipped concave tool must never leave a lateral phantom fin or punch out the far wall across R=1.0..3.1.
  const dualConcOut = evaluateCadPart(
    part('dual-concave-flank-guard')
      .box({ w: 50, d: 28, h: 6 }).moved(Location.at([-25, -16, 0]))
      .union(t => t.box({ w: 20, d: 16 - y0, h: 12 }).moved(Location.at([5, -16, 0])))
      .union(t => t.box({ w: 20, d: 16 - y0, h: 12 }).moved(Location.at([-25, -16, 0])))
      .union(t => t.cylinder({ r: 12.9, h: 12 }).moved(Location.at([0, 0, 0]))).doc,
  ).outputs[0];
  const dualConcEdge = dualConcOut.brep.edges.find(e => {
    const cps = e.curve.controlPoints;
    return cps.length === 2 && Math.abs(cps[0][2] - 6) < 0.05 && Math.abs(cps[1][2] - 6) < 0.05
      && Math.abs(cps[0][1] + y0) < 0.05 && Math.abs(cps[1][1] + y0) < 0.05
      && Math.min(cps[0][0], cps[1][0]) > 4;
  }).name;
  const dualConcBaseVol = brepMassProperties(dualConcOut.brep, 1).volume;
  for (const r of [1.0, 1.5, 2.0, 2.5, 2.8, 3.0, 3.1]) {
    const fk = finishBrepEdges(dualConcOut.brep, [dualConcEdge], r, 'fillet', 'fillet1');
    assert.equal(checkBrep(fk, { strict: true }).valid, true, `dual-conc R=${r}`);
    assert.equal(fk.bodies.length, 1, `dual-conc R=${r}`);
    const filFaces = fk.faces.filter(f => (f.name ?? '').includes('fillet1'));
    const loopMap = new Map(fk.loops.map(l => [l.id, l]));
    const ceMap = new Map(fk.coedges.map(c => [c.id, c]));
    const edgeMap = new Map(fk.edges.map(e => [e.id, e]));
    let filMinX = Infinity;
    for (const ff of filFaces) {
      for (const lid of ff.loops) {
        for (const cid of loopMap.get(lid).coedges) {
          for (const cp of edgeMap.get(ceMap.get(cid).edge).curve.controlPoints) {
            if (cp[0] < filMinX) filMinX = cp[0];
          }
        }
      }
    }
    assert.ok(filMinX >= -xEntry + 1e-3, `dual-conc R=${r}: concave tool punched through far wall (${filMinX})`);
    const added = brepMassProperties(fk, 1).volume - dualConcBaseVol;
    const expected = (1 - Math.PI / 4) * r * r * dualCxEdgeLen;
    assert.ok(added > 0 && added <= expected + 0.05, `dual-conc R=${r}: phantom fin excess added=${added} vs ${expected}`);
  }
});
