import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  checkBrep,
  massPropertiesOf,
  surfaceAreaOf,
  tessellateBrep,
  traceEntityLineage,
  saveCadPart,
  loadCadPart,
  faceGeometry,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

const pi = Math.PI;
const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const rect = (id, x0, y0, x1, y1) => ({ id, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] });
const ext = (id, sketch, height, from = 0) => ({ id, kind: 'extrude', sketch, height, ...(from ? { from } : {}) });
const near = (a, b, rel = 1e-9) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(b));

const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len3 = a => Math.hypot(a[0], a[1], a[2]);
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function isWatertight(brep) {
  const m = tessellateBrep(brep, { segmentsPerQuarter: 16 });
  const p = m.positions, ix = m.indices, he = new Map();
  const key = i => `${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]}`;
  for (let t = 0; t < ix.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const s = `${key(ix[t + e])}>${key(ix[t + (e + 1) % 3])}`;
      he.set(s, (he.get(s) ?? 0) + 1);
    }
  }
  return [...he].every(([s, n]) => {
    const [x, y] = s.split('>');
    return he.get(`${y}>${x}`) === n;
  });
}

/**
 * Independently measure a planar chamfer face from native B-Rep vertices and adjacent face planes:
 * returns exact leg1 (into faceA), leg2 (into faceB), bevel width, bevel angle from faceA (deg), and bevel face area.
 */
function measurePlanarChamferSection(brep, chamferFacePrefix, faceAName, faceBName) {
  const chFace = brep.faces.find(f => f.name === chamferFacePrefix || f.name?.startsWith(chamferFacePrefix));
  assert.ok(chFace, `chamfer face ${chamferFacePrefix} missing`);
  const fA = brep.faces.find(f => f.name === faceAName);
  const fB = brep.faces.find(f => f.name === faceBName);
  assert.ok(fA && fB, `adjacent faces ${faceAName} / ${faceBName} missing`);

  const gC = faceGeometry(chFace), gA = faceGeometry(fA), gB = faceGeometry(fB);
  assert.equal(gC.kind, 'plane');
  assert.equal(gA.kind, 'plane');
  assert.equal(gB.kind, 'plane');

  // Gather ordered outer loop vertices of the chamfer face.
  const loop = brep.loops.find(l => l.id === chFace.loops[0]);
  const coById = new Map(brep.coedges.map(c => [c.id, c]));
  const eById = new Map(brep.edges.map(e => [e.id, e]));
  const vById = new Map(brep.vertices.map(v => [v.id, v.point]));
  const pts = loop.coedges.map(cid => {
    const co = coById.get(cid);
    const edge = eById.get(co.edge);
    return vById.get(edge.vertices[co.sense === 'forward' ? 0 : 1]);
  });

  // Compute exact planar polygon area via Newell/cross sum.
  let areaVec = [0, 0, 0];
  for (let i = 1; i + 1 < pts.length; i++) {
    const c = cross3(sub3(pts[i], pts[0]), sub3(pts[i + 1], pts[0]));
    areaVec = [areaVec[0] + c[0], areaVec[1] + c[1], areaVec[2] + c[2]];
  }
  const area = 0.5 * len3(areaVec);

  // Measure signed distances of bevel vertices to the original planes of faceA and faceB.
  // Vertices on faceA have distA = 0 and |distB| = legA * sin(alpha);
  // Vertices on faceB have distB = 0 and |distA| = legB * sin(alpha).
  const sinAlpha = len3(cross3(gA.n, gB.n));
  assert.ok(sinAlpha > 1e-6, 'adjacent faces must not be parallel');
  const onA = pts.filter(p => Math.abs(dot3(sub3(p, gA.o), gA.n)) < 1e-7);
  const onB = pts.filter(p => Math.abs(dot3(sub3(p, gB.o), gB.n)) < 1e-7);
  assert.ok(onA.length >= 2 && onB.length >= 2, `expected seam vertices on both ${faceAName} and ${faceBName}`);

  const legA = Math.abs(dot3(sub3(onA[0], gB.o), gB.n)) / sinAlpha;
  const legB = Math.abs(dot3(sub3(onB[0], gA.o), gA.n)) / sinAlpha;

  // Bevel angle measured from faceA (angle between bevel plane and faceA = angle between outward normals for convex corner).
  // Specifically, for a convex corner the interior angle between faceA and bevel at contact A is the angle between
  // the inward vector of faceA and the bevel tangent, which equals acos(dot(gA.n, gC.n))!
  const angleFromADeg = Math.acos(Math.max(-1, Math.min(1, Math.abs(dot3(gA.n, gC.n))))) * 180 / pi;
  const angleFromBDeg = Math.acos(Math.max(-1, Math.min(1, Math.abs(dot3(gB.n, gC.n))))) * 180 / pi;

  // Bevel width across the section: distance between seam line onA and seam line onB.
  const dir = sub3(onA[1], onA[0]);
  const uDir = len3(dir) > 0 ? dir.map(x => x / len3(dir)) : [1, 0, 0];
  const diff = sub3(onB[0], onA[0]);
  const proj = dot3(diff, uDir);
  const perp = [diff[0] - proj * uDir[0], diff[1] - proj * uDir[1], diff[2] - proj * uDir[2]];
  const bevelWidth = len3(perp);

  return { legA, legB, bevelWidth, angleFromADeg, angleFromBDeg, area };
}

test('Controls: native constant 45° Chamfer and bounded Through Hole dependency edit retain exact volume, centroid, section, and lineage', () => {
  // Control 1: 40×30×20 box with constant 3 mm chamfer on e.side0|e.top
  const base = [rect('s', 0, 0, 40, 30), ext('e', 's', 20)];
  const c1 = evaluateCadPart(D([...base, { id: 'c', kind: 'chamfer', target: 'e', edges: ['e.side0|e.top'], distance: 3 }])).outputs[0];
  assert.equal(checkBrep(c1.brep, { strict: true }).valid, true);
  assert.equal(isWatertight(c1.brep), true);
  assert.deepEqual([...c1.chamferTargets], ['e.side0|e.top']);
  const sec1 = measurePlanarChamferSection(c1.brep, 'c.face', 'e.side0', 'e.top');
  assert.ok(near(sec1.legA, 3, 1e-12));
  assert.ok(near(sec1.legB, 3, 1e-12));
  assert.ok(near(sec1.bevelWidth, 3 * Math.SQRT2, 1e-12));
  assert.ok(near(sec1.angleFromADeg, 45, 1e-12));
  assert.ok(near(sec1.angleFromBDeg, 45, 1e-12));
  assert.ok(near(sec1.area, 40 * 3 * Math.SQRT2, 1e-12));
  assert.ok(near(massPropertiesOf(c1).volume, 24000 - 0.5 * 9 * 40, 1e-12));
  assert.equal(traceEntityLineage(c1.lineage, 'e.side0|e.top', 'edge').status, 'deleted');
  assert.ok(c1.lineage.entries.some(e => e.opId === 'c' && e.relation === 'generated' && e.sourceEntityIds.includes('e.side0|e.top')));

  // Control 2: Bounded Through Hole + upstream Chamfer dependency edit (Chamfer 3->2, Hole Ø4->Ø6)
  for (const [d, holeDia] of [[3, 4], [2, 4], [2, 6]]) {
    const r = holeDia / 2;
    const out = evaluateCadPart(D([
      ...base,
      { id: 'c', kind: 'chamfer', target: 'e', edges: ['e.side0|e.top'], distance: d },
      { id: 'h', kind: 'hole', target: 'c', center: [20, 15], radius: r, face: 'e.top' },
    ])).outputs[0];
    const report = checkBrep(out.brep, { strict: true });
    assert.equal(report.valid, true, `d=${d}, dia=${holeDia}: ${report.issues}`);
    assert.equal(report.topology[0].genus, 1);
    assert.equal(isWatertight(out.brep), true);

    // Exact box - wedge - cylinder volume and centroid
    const vBox = 40 * 30 * 20;
    const vWedge = 0.5 * d * d * 40;
    const vHole = pi * r * r * 20;
    const vExpected = vBox - vWedge - vHole;
    const mp = massPropertiesOf(out);
    assert.ok(near(mp.volume, vExpected, 1e-11), `vol ${mp.volume} vs ${vExpected}`);

    // Centroid: wedge centroid is at (20, d/3, 20 - d/3); box & hole centroids are at (20, 15, 10)
    const cy = (vBox * 15 - vWedge * (d / 3) - vHole * 15) / vExpected;
    const cz = (vBox * 10 - vWedge * (20 - d / 3) - vHole * 10) / vExpected;
    assert.ok(Math.abs(mp.centroid[0] - 20) < 1e-10);
    assert.ok(Math.abs(mp.centroid[1] - cy) < 1e-10);
    assert.ok(Math.abs(mp.centroid[2] - cz) < 1e-10);
  }
});

test('Profile A: Two-distance asymmetric chamfer on horizontal, vertical, mitered loop, concave step, circular rim, and slot loop', () => {
  const base = [rect('s', 0, 0, 40, 30), ext('e', 's', 20)];

  // 1. Horizontal single edge: d1=2 on e.side0, d2=5 on e.top; then flipped: d1=5 on e.side0, d2=2 on e.top
  for (const flip of [false, true]) {
    const out = evaluateCadPart(D([
      ...base,
      { id: 'c', kind: 'chamfer', target: 'e', edges: ['e.side0|e.top'], distance: 2, distance2: 5, ...(flip ? { flip: true } : {}) },
    ])).outputs[0];
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(isWatertight(out.brep), true);
    assert.deepEqual([...out.chamferTargets], ['e.side0|e.top']);

    const sec = measurePlanarChamferSection(out.brep, 'c.face', 'e.side0', 'e.top');
    const expSide0 = flip ? 5 : 2;
    const expTop = flip ? 2 : 5;
    assert.ok(near(sec.legA, expSide0, 1e-12), `flip=${flip} legA=${sec.legA} vs ${expSide0}`);
    assert.ok(near(sec.legB, expTop, 1e-12), `flip=${flip} legB=${sec.legB} vs ${expTop}`);
    assert.ok(near(sec.bevelWidth, Math.hypot(2, 5), 1e-12));
    assert.ok(near(sec.angleFromADeg, Math.atan2(expTop, expSide0) * 180 / pi, 1e-11));
    assert.ok(near(sec.angleFromBDeg, Math.atan2(expSide0, expTop) * 180 / pi, 1e-11));
    assert.ok(near(sec.area, 40 * Math.hypot(2, 5), 1e-12));
    assert.ok(near(massPropertiesOf(out).volume, 24000 - 0.5 * 2 * 5 * 40, 1e-12));
    assert.equal(traceEntityLineage(out.lineage, 'e.side0|e.top', 'edge').status, 'deleted');
  }

  // 2. Vertical upright edge: d1=2 on e.side0, d2=6 on e.side1 (stays upright representation)
  const vert = evaluateCadPart(D([
    ...base,
    { id: 'c', kind: 'chamfer', target: 'e', edges: ['e.side0|e.side1'], distance: 2, distance2: 6 },
  ])).outputs[0];
  assert.equal(vert.representation, 'upright');
  assert.equal(checkBrep(vert.brep, { strict: true }).valid, true);
  assert.equal(isWatertight(vert.brep), true);
  const secV = measurePlanarChamferSection(vert.brep, 'c.face', 'e.side0', 'e.side1');
  assert.ok(near(secV.legA, 2, 1e-12));
  assert.ok(near(secV.legB, 6, 1e-12));
  assert.ok(near(secV.angleFromADeg, Math.atan2(6, 2) * 180 / pi, 1e-11));
  assert.ok(near(massPropertiesOf(vert).volume, 24000 - 0.5 * 2 * 6 * 20, 1e-12));

  // 3. Closed 4-edge rectangular top loop (exact 4-corner asymmetric miter, both orientations)
  const topEdges = ['e.side0|e.top', 'e.side1|e.top', 'e.side2|e.top', 'e.side3|e.top'];
  for (const flip of [false, true]) {
    const out = evaluateCadPart(D([
      ...base,
      { id: 'c', kind: 'chamfer', target: 'e', edges: topEdges, distance: 2, distance2: 5, ...(flip ? { flip: true } : {}) },
    ])).outputs[0];
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(isWatertight(out.brep), true);
    assert.equal(out.chamferTargets.length, 4);
    const dSide = flip ? 5 : 2;
    const dTop = flip ? 2 : 5;
    const expectedVol = 24000 - (0.5 * dSide * dTop * 2 * (40 + 30) - 4 * (dTop * dTop * dSide / 3));
    const expectedArea = 2 * (40 * 30 + 40 * 20 + 30 * 20)
      - 2 * (40 + 30) * dSide
      - (40 * 30 - (40 - 2 * dTop) * (30 - 2 * dTop))
      + (2 * (40 + 30) - 4 * dTop) * Math.hypot(dSide, dTop);
    assert.ok(near(massPropertiesOf(out).volume, expectedVol, 1e-12), `loop vol flip=${flip}`);
    assert.ok(near(surfaceAreaOf(out), expectedArea, 1e-11), `loop area flip=${flip}`);
  }

  // 4. Circular Through Hole bore rim (exact conical frustum bevel + Pappus volume)
  const holeRim = evaluateCadPart(D([
    ...base,
    { id: 'h', kind: 'hole', target: 'e', center: [20, 15], radius: 5 },
    { id: 'c', kind: 'chamfer', target: 'h', edges: ['e.top|h.side0#1'], distance: 1.5, distance2: 3 },
  ])).outputs[0];
  assert.equal(checkBrep(holeRim.brep, { strict: true }).valid, true);
  assert.equal(isWatertight(holeRim.brep), true);
  assert.equal(holeRim.chamferTargets.length, 2);
  // Canonical order: 'e.top' < 'h.side0' -> d_top = 1.5, d_bore = 3
  const expectedHoleVol = 24000 - pi * 25 * 20 - pi * 1.5 * 3 * (5 + 1.5 / 3);
  assert.ok(near(massPropertiesOf(holeRim).volume, expectedHoleVol, 1e-11));

  // 5. Cylinder outer top rim (face-pick both half-arcs, exact Pappus volume)
  const cyl = [{ id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 }, ext('e', 's', 20)];
  const cylRim = evaluateCadPart(D([
    ...cyl,
    { id: 'c', kind: 'chamfer', target: 'e', edges: ['e.side0#1|e.top', 'e.side0#2|e.top'], distance: 2, distance2: 4 },
  ])).outputs[0];
  assert.equal(checkBrep(cylRim.brep, { strict: true }).valid, true);
  assert.equal(isWatertight(cylRim.brep), true);
  assert.equal(cylRim.chamferTargets.length, 2);
  // Canonical order: 'e.side0' < 'e.top' -> d_wall = 2, d_top = 4
  const expectedCylVol = pi * 225 * 20 - pi * 2 * 4 * (15 - 4 / 3);
  assert.ok(near(massPropertiesOf(cylRim).volume, expectedCylVol, 1e-11));

  // 6. Closed tangent line+arc slot top loop (face-pick all 4 edges!)
  const slot = [
    {
      id: 's', kind: 'sketch', profile: 'loop', segments: [
        { kind: 'line', start: [0, -6] },
        { kind: 'arc', start: [20, -6], center: [20, 0], direction: 'ccw' },
        { kind: 'line', start: [20, 6] },
        { kind: 'arc', start: [0, 6], center: [0, 0], direction: 'ccw' },
      ],
    },
    ext('e', 's', 10),
  ];
  const slotRim = evaluateCadPart(D([
    ...slot,
    { id: 'c', kind: 'chamfer', target: 'e', edges: ['e.side0|e.top', 'e.side1|e.top', 'e.side2|e.top', 'e.side3|e.top'], distance: 1.5, distance2: 3 },
  ])).outputs[0];
  assert.equal(checkBrep(slotRim.brep, { strict: true }).valid, true);
  assert.equal(isWatertight(slotRim.brep), true);
  assert.equal(slotRim.chamferTargets.length, 4);
  const expectedSlotVol = (20 * 12 + pi * 36) * 10 - (1.5 * 3) * (20 + pi * (6 - 3 / 3));
  assert.ok(near(massPropertiesOf(slotRim).volume, expectedSlotVol, 1e-11));

  // 7. Concave L-step inner edge (adds exact asymmetric triangular prism)
  const stepBase = [
    rect('s0', 0, 0, 40, 30), ext('b0', 's0', 10),
    rect('s1', 0, 0, 40, 15), ext('b1', 's1', 10, 10),
    { id: 'u', kind: 'union', target: 'b0', tool: 'b1' },
  ];
  const uOut = evaluateCadPart(D(stepBase)).outputs[0];
  const innerEdge = uOut.brep.edges.find(e => e.curve.degree === 1 && e.curve.controlPoints.every(p => Math.abs(p[1] - 15) < 1e-9 && Math.abs(p[2] - 10) < 1e-9)).name;
  const concave = evaluateCadPart(D([
    ...stepBase,
    { id: 'c', kind: 'chamfer', target: 'u', edges: [innerEdge], distance: 2, distance2: 5 },
  ])).outputs[0];
  assert.equal(checkBrep(concave.brep, { strict: true }).valid, true);
  assert.equal(isWatertight(concave.brep), true);
  assert.ok(near(massPropertiesOf(concave).volume - massPropertiesOf(uOut).volume, 0.5 * 2 * 5 * 40, 1e-12));
});

test('Profile B: Distance-angle chamfer on 90° box, non-90° oblique prism (Law of Sines), closed loop, and cylinder rim', () => {
  const base = [rect('s', 0, 0, 40, 30), ext('e', 's', 20)];

  // 1. 90° box edge at 30° and 60° (default & flipped)
  for (const [deg, flip] of [[30, false], [60, false], [30, true]]) {
    const out = evaluateCadPart(D([
      ...base,
      { id: 'c', kind: 'chamfer', target: 'e', edges: ['e.side0|e.top'], distance: 3, angle: deg, ...(flip ? { flip: true } : {}) },
    ])).outputs[0];
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(isWatertight(out.brep), true);
    const sec = measurePlanarChamferSection(out.brep, 'c.face', 'e.side0', 'e.top');
    const legSecondary = 3 * Math.tan(deg * pi / 180);
    const expSide0 = flip ? legSecondary : 3;
    const expTop = flip ? 3 : legSecondary;
    assert.ok(near(sec.legA, expSide0, 1e-11), `deg=${deg} flip=${flip} legA=${sec.legA} vs ${expSide0}`);
    assert.ok(near(sec.legB, expTop, 1e-11), `deg=${deg} flip=${flip} legB=${sec.legB} vs ${expTop}`);
    assert.ok(near(flip ? sec.angleFromBDeg : sec.angleFromADeg, deg, 1e-10));
    assert.ok(near(massPropertiesOf(out).volume, 24000 - 0.5 * 3 * legSecondary * 40, 1e-12));
  }

  // 2. Non-90° oblique prism: 60° acute corner (0,0) of a parallelogram [(0,0),(30,0),(45,15√3),(15,15√3)]
  // Law of Sines: alpha = 60°, theta = 30°, d1 = 4 => d2 = 4 * sin(30°) / sin(90°) = 2.0 exactly!
  const h = 15 * Math.sqrt(3);
  const oblique = [
    { id: 's', kind: 'sketch', profile: 'polygon', points: [[0, 0], [30, 0], [45, h], [15, h]] },
    ext('e', 's', 12),
  ];
  const obBase = evaluateCadPart(D(oblique)).outputs[0];
  const acuteEdge = obBase.brep.edges.find(e => e.curve.degree === 1 && e.curve.controlPoints.every(p => Math.abs(p[0]) < 1e-9 && Math.abs(p[1]) < 1e-9)).name;
  const obCh = evaluateCadPart(D([
    ...oblique,
    { id: 'c', kind: 'chamfer', target: 'e', edges: [acuteEdge], distance: 4, angle: 30 },
  ])).outputs[0];
  assert.equal(checkBrep(obCh.brep, { strict: true }).valid, true);
  assert.equal(isWatertight(obCh.brep), true);
  const [f0, f1] = acuteEdge.split('|').sort();
  const secOb = measurePlanarChamferSection(obCh.brep, 'c.face', f0, f1);
  assert.ok(near(secOb.legA, 4, 1e-11));
  assert.ok(near(secOb.legB, 2, 1e-11));
  assert.ok(near(secOb.angleFromADeg, 30, 1e-10));
  // Triangle area = 0.5 * d1 * d2 * sin(60°) = 0.5 * 4 * 2 * (√3/2) = 2√3; prism height = 12 => V_removed = 24√3
  assert.ok(near(massPropertiesOf(obBase).volume - massPropertiesOf(obCh).volume, 24 * Math.sqrt(3), 1e-11));

  // 3. Cylinder top rim with distance-angle (d1=2 on cyl wall, 60° => d2=2√3 on top)
  const cyl = [{ id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 }, ext('e', 's', 20)];
  const cylAng = evaluateCadPart(D([
    ...cyl,
    { id: 'c', kind: 'chamfer', target: 'e', edges: ['e.side0#1|e.top', 'e.side0#2|e.top'], distance: 2, angle: 60 },
  ])).outputs[0];
  assert.equal(checkBrep(cylAng.brep, { strict: true }).valid, true);
  const d2 = 2 * Math.sqrt(3);
  assert.ok(near(massPropertiesOf(cylAng).volume, pi * 225 * 20 - pi * 2 * d2 * (15 - d2 / 3), 1e-11));
});

test('Profile C: Multi-edge 3-edge box corner and all-12-edge box chamfer preserve strict validity, exact volume, chamferTargets, and lineage', () => {
  const base = [rect('s', 0, 0, 40, 30), ext('e', 's', 20)];
  const d = 3;

  const corner3 = evaluateCadPart(D([
    ...base,
    { id: 'c', kind: 'chamfer', target: 'e', edges: ['e.side0|e.top', 'e.side1|e.top', 'e.side0|e.side1'], distance: d },
  ])).outputs[0];
  assert.equal(checkBrep(corner3.brep, { strict: true }).valid, true);
  assert.equal(isWatertight(corner3.brep), true);
  assert.deepEqual([...corner3.chamferTargets].sort(), ['e.side0|e.side1', 'e.side0|e.top', 'e.side1|e.top']);
  // Inclusion-exclusion at 1 trihedral corner: 0.5*d^2*(40+30+20) - 3*(d^3/3) + d^3/4
  assert.ok(near(massPropertiesOf(corner3).volume, 24000 - (0.5 * d * d * 90 - d ** 3 + d ** 3 / 4), 1e-12));

  const all12 = [
    'e.bottom|e.side0', 'e.side0|e.side1', 'e.side0|e.top', 'e.side0|e.side3',
    'e.bottom|e.side1', 'e.side1|e.side2', 'e.side1|e.top',
    'e.bottom|e.side2', 'e.side2|e.side3', 'e.side2|e.top',
    'e.bottom|e.side3', 'e.side3|e.top',
  ];
  const box12 = evaluateCadPart(D([
    ...base,
    { id: 'c', kind: 'chamfer', target: 'e', edges: all12, distance: d },
  ])).outputs[0];
  assert.equal(checkBrep(box12.brep, { strict: true }).valid, true);
  assert.equal(isWatertight(box12.brep), true);
  assert.equal(box12.chamferTargets.length, 12);
  // 8 trihedral corners: 4*0.5*d^2*(40+30+20) - 8*(3/4 * d^3)
  assert.ok(near(massPropertiesOf(box12).volume, 24000 - (2 * d * d * 90 - 6 * d ** 3), 1e-12));
});

test('Typed refusals for oversized legs, invalid angles, mutually exclusive inputs, obtuse-corner overflow, and stale edges; plus fluent API & save/load round-trip', () => {
  const base = [rect('s', 0, 0, 40, 30), ext('e', 's', 20)];
  const run = extra => evaluateCadPart(D([...base, { id: 'c', kind: 'chamfer', target: 'e', edges: ['e.side0|e.top'], ...extra }]));

  // Oversized distance (exceeds 20 mm side wall)
  assert.throws(() => run({ distance: 25 }), e => (e.details?.category ?? e.code) === 'PARAMETER' && /RADIUS_EXCEEDS_FACE/.test(e.message));
  // Oversized distance2 (exceeds 30 mm top wall while distance1=2 fits 20 mm wall)
  assert.throws(() => run({ distance: 2, distance2: 35 }), e => (e.details?.category ?? e.code) === 'PARAMETER' && /RADIUS_EXCEEDS_FACE/.test(e.message));
  // Oversized angle pushing leg2 > 30 mm top wall (distance=10, angle=80° => leg2 = 56.71 mm > 30 mm)
  assert.throws(() => run({ distance: 10, angle: 80 }), e => (e.details?.category ?? e.code) === 'PARAMETER' && /RADIUS_EXCEEDS_FACE/.test(e.message));
  // Mutually exclusive distance2 + angle
  assert.throws(() => run({ distance: 2, distance2: 4, angle: 30 }), e => (e.details?.category ?? e.code) === 'INPUT' && /not both/.test(e.message));
  // Invalid angle values
  for (const badAngle of [0, -10, 90, 120, NaN, Infinity]) {
    assert.throws(() => run({ distance: 2, angle: badAngle }), e => (e.details?.category ?? e.code) === 'INPUT' && /between 0 and 90/.test(e.message));
  }
  // Invalid distance2 values
  for (const badD2 of [0, -2, NaN]) {
    assert.throws(() => run({ distance: 2, distance2: badD2 }), e => ['INPUT', 'PARAMETER'].includes(e.details?.category ?? e.code));
  }
  // Stale / nonexistent edge name
  assert.throws(() => evaluateCadPart(D([...base, { id: 'c', kind: 'chamfer', target: 'e', edges: ['e.stale|e.top'], distance: 2, distance2: 4 }])),
    e => (e.details?.category ?? e.code) === 'SELECTION' && /no edge named e\.stale\|e\.top/.test(e.message));

  // Obtuse corner (120°): angle = 65° => alpha + theta = 185° >= 180° => CHAMFER_ANGLE_EXCEEDS_CORNER
  const h = 15 * Math.sqrt(3);
  const obtuse = [
    { id: 's', kind: 'sketch', profile: 'polygon', points: [[0, 0], [30, 0], [45, h], [15, h]] },
    ext('e', 's', 12),
  ];
  const obOut = evaluateCadPart(D(obtuse)).outputs[0];
  const obtuseEdge = obOut.brep.edges.find(e => e.curve.degree === 1 && e.curve.controlPoints.every(p => Math.abs(p[0] - 30) < 1e-9 && Math.abs(p[1]) < 1e-9)).name;
  assert.throws(() => evaluateCadPart(D([...obtuse, { id: 'c', kind: 'chamfer', target: 'e', edges: [obtuseEdge], distance: 3, angle: 65 }])),
    e => (e.details?.category ?? e.code) === 'PARAMETER' && /CHAMFER_ANGLE_EXCEEDS_CORNER/.test(e.message));

  // Fluent part().chamfer API + saveCadPart / loadCadPart round-trip
  const built = part().box({ w: 40, d: 30, h: 20 })
    .chamfer(b => b.faces().facing('+z').edges(), { distance: 2, distance2: 5 });
  const volBuilt = built.mass({ density: 1 }).volume;
  const expectedLoop = 24000 - (0.5 * 2 * 5 * 2 * (40 + 30) - 4 * (5 * 5 * 2 / 3));
  assert.ok(near(volBuilt, expectedLoop, 1e-11));

  const doc = D([...base, { id: 'c', kind: 'chamfer', target: 'e', edges: ['e.side0|e.top'], distance: 2, angle: 30, flip: true }]);
  const snap = evaluateCadPart(doc);
  const saved = saveCadPart(snap);
  const reloaded = loadCadPart(saved);
  assert.deepEqual(reloaded.document.features[2], doc.features[2]);
  const vOrig = massPropertiesOf(snap.outputs[0]).volume;
  const vReloaded = massPropertiesOf(reloaded.outputs[0]).volume;
  assert.equal(vOrig, vReloaded);
});
