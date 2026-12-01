import test from 'node:test';
import assert from 'node:assert/strict';
import {
  blindDrillPointHeight, brepMassProperties, CadPartError, checkBrep, curveDomain,
  evaluateCadPart, evaluateCurve, faceGeometry, loadCadPart, massPropertiesOf,
  reevaluate, saveCadPart, surfaceDomain,
} from '../dist/index.js';
import { evaluateSurfaceD1 } from '../dist/core/derivatives.js';

const D = (features, parameters = {}) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features });
const near = (a, b, tol = 1e-7, label = '') => assert.ok(
  Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol,
  `${label ? `${label}: ` : ''}${a} vs ${b} (tol ${tol})`,
);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const faceNormalAt = (face, d1) => {
  const n = cross(d1.du, d1.dv), l = Math.hypot(...n), s = face.sense === 'forward' ? 1 : -1;
  return n.map(v => s * v / l);
};

function assertStrictSolid(output, expectedGenus) {
  const brep = output.brep;
  const check = checkBrep(brep, { strict: true });
  assert.ok(check.valid, `strict checkBrep failed: ${check.issues.join('; ')}`);
  assert.equal(check.topology.length, 1);
  assert.equal(check.topology[0].shells, 1);
  assert.equal(check.topology[0].genus, expectedGenus, `expected genus ${expectedGenus}`);
  assert.equal(brep.bodies.length, 1);
  assert.equal(brep.bodies[0].kind, 'solid');
  return brep;
}

/** Measure circular edges at a given axial coordinate along axis k ('x'=0, 'y'=1, 'z'=2). */
function measureCircularRim(brep, axisIdx, level, center2, radius, tol = 1e-6) {
  const keep = [0, 1, 2].filter(i => i !== axisIdx);
  const matchingEdges = [];
  for (const edge of brep.edges) {
    if (edge.curve.degree === 1) continue;
    const [u0, u1] = curveDomain(edge.curve);
    const pts = [0, 0.25, 0.5, 0.75, 1].map(f => evaluateCurve(edge.curve, u0 + f * (u1 - u0)));
    const onLevel = pts.every(p => Math.abs(p[axisIdx] - level) <= tol);
    const onRadius = pts.every(p => Math.abs(Math.hypot(p[keep[0]] - center2[0], p[keep[1]] - center2[1]) - radius) <= tol);
    if (onLevel && onRadius) matchingEdges.push(edge);
  }
  assert.ok(matchingEdges.length >= 1, `expected circular rim at axis[${axisIdx}]=${level}, r=${radius}`);
  return matchingEdges;
}

function plateStock(w = 40, d = 40, h = 16) {
  return [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
    { id: 'b', kind: 'extrude', sketch: 's', height: h },
  ];
}

// ============================================================================
// 1. Controls: Ordinary circular Hole & Through Hole with upstream Chamfer
// ============================================================================
test('DETAIL-03 controls: ordinary circular Through Hole and Through Hole with upstream Chamfer', () => {
  const W = 40, L = 40, H = 12, r = 3, cx = 20, cy = 20;
  // Control A: ordinary circular Through Hole
  const thruSnap = evaluateCadPart(D([
    ...plateStock(W, L, H),
    { id: 'h', kind: 'hole', target: 'b', center: [cx, cy], radius: r, face: 'b.top' },
  ]));
  const thruOut = thruSnap.outputs[0];
  const thruBrep = assertStrictSolid(thruOut, 1);
  const thruVol = W * L * H - Math.PI * r * r * H;
  for (const mp of [massPropertiesOf(thruOut), brepMassProperties(thruBrep, 1)]) {
    near(mp.volume, thruVol, 1e-9 * thruVol, 'control through volume');
    near(mp.centroid[0], 20, 1e-7); near(mp.centroid[1], 20, 1e-7); near(mp.centroid[2], H / 2, 1e-7);
  }
  const thruCyls = thruBrep.faces.filter(f => f.analytic?.kind === 'cylinder');
  assert.ok(thruCyls.length >= 1);
  for (const f of thruCyls) {
    assert.equal(f.analytic.outward, -1);
    near(f.analytic.radius, r, 1e-9, 'control bore radius');
  }
  measureCircularRim(thruBrep, 2, H, [cx, cy], r);
  measureCircularRim(thruBrep, 2, 0, [cx, cy], r);

  // Control B: Through Hole with upstream Chamfer on b.side0|b.top
  const chDist = 2;
  const chSnap = evaluateCadPart(D([
    ...plateStock(W, L, H),
    { id: 'ch', kind: 'chamfer', target: 'b', edges: ['b.side0|b.top'], distance: chDist },
    { id: 'h', kind: 'hole', target: 'ch', center: [cx, cy], radius: r, face: 'b.top' },
  ]));
  const chOut = chSnap.outputs[0];
  const chBrep = assertStrictSolid(chOut, 1);
  const wedgeVol = 0.5 * chDist * chDist * W;
  const expectedChVol = W * L * H - wedgeVol - Math.PI * r * r * H;
  for (const mp of [massPropertiesOf(chOut), brepMassProperties(chBrep, 1)]) {
    near(mp.volume, expectedChVol, 1e-9 * expectedChVol, 'control chamfer+hole volume');
  }
  assert.ok(chBrep.faces.some(f => f.name?.startsWith('ch.')), 'upstream chamfer face preserved');
  assert.ok(chBrep.faces.some(f => f.name === 'b.top'), 'target face b.top preserved');
  measureCircularRim(chBrep, 2, H, [cx, cy], r);
  measureCircularRim(chBrep, 2, 0, [cx, cy], r);
});

// ============================================================================
// 2. Countersink Profiles: Through (all 6 cardinal faces), Blind, Upstream Chamfer
// ============================================================================
test('DETAIL-03 countersink: Through 90° countersink across all 6 cardinal faces with independent cone/seam/diameter checks', () => {
  const S = 40, r = 2.5, csk = 10, R = csk / 2, t = R - r;
  const frustum = (Math.PI * t / 3) * (R * R + R * r + r * r);
  const cylVol = Math.PI * r * r;
  const expectedVol = S ** 3 - cylVol * S - (frustum - cylVol * t);

  const cases = [
    { label: '+Z top', axis: 'z', axisIdx: 2, side: 'max', face: 'b.top', entry: S, seam: S - t, exit: 0, center: [20, 20], axisVec: [0, 0, 1] },
    { label: '-Z bottom', axis: 'z', axisIdx: 2, side: 'min', face: 'b.bottom', entry: 0, seam: t, exit: S, center: [20, 20], axisVec: [0, 0, -1] },
    { label: '+X side1', axis: 'x', axisIdx: 0, side: 'max', face: 'b.side1', entry: S, seam: S - t, exit: 0, center: [20, 20], axisVec: [1, 0, 0] },
    { label: '-X side3', axis: 'x', axisIdx: 0, side: 'min', face: 'b.side3', entry: 0, seam: t, exit: S, center: [20, 20], axisVec: [-1, 0, 0] },
    { label: '+Y side2', axis: 'y', axisIdx: 1, side: 'max', face: 'b.side2', entry: S, seam: S - t, exit: 0, center: [20, 20], axisVec: [0, 1, 0] },
    { label: '-Y side0', axis: 'y', axisIdx: 1, side: 'min', face: 'b.side0', entry: 0, seam: t, exit: S, center: [20, 20], axisVec: [0, -1, 0] },
  ];

  for (const c of cases) {
    const snap = evaluateCadPart(D([
      ...plateStock(S, S, S),
      { id: 'h', kind: 'hole', target: 'b', center: c.center, radius: r, countersink: csk, axis: c.axis, face: c.face },
    ]));
    const out = snap.outputs[0];
    const brep = assertStrictSolid(out, 1);

    for (const mp of [massPropertiesOf(out), brepMassProperties(brep, 1)]) {
      near(mp.volume, expectedVol, 1e-8 * expectedVol, `${c.label} volume`);
    }

    // Target face ownership preserved
    assert.ok(brep.faces.some(f => f.name === c.face), `${c.label}: target face ${c.face} preserved`);

    // Analytic cone descriptors: 90° included angle (45° half-angle), inward (-1), exact seam radius r
    const cones = brep.faces.filter(f => f.analytic?.kind === 'cone');
    assert.equal(cones.length, 2, `${c.label}: two half-cone faces`);
    for (const cf of cones) {
      assert.match(cf.name ?? '', /^h\.countersink-/);
      assert.equal(cf.analytic.outward, -1);
      near(cf.analytic.halfAngle, Math.PI / 4, 1e-12, `${c.label} 45° half-angle`);
      near(cf.analytic.radius, r, 1e-9, `${c.label} cone min radius`);
      // Verify axis points in direction of increasing radius (toward entry face)
      c.axisVec.forEach((v, idx) => near(cf.analytic.axis[idx], v, 1e-9, `${c.label} cone axis[${idx}]`));
    }

    // Analytic pilot cylinders
    const cyls = brep.faces.filter(f => f.analytic?.kind === 'cylinder');
    assert.equal(cyls.length, 2, `${c.label}: two pilot cylinder halves`);
    for (const cyl of cyls) {
      assert.equal(cyl.analytic.outward, -1);
      near(cyl.analytic.radius, r, 1e-9, `${c.label} pilot radius`);
    }

    // Independent rim measurements: entry rim (R), cone-to-bore seam (r), exit rim (r)
    measureCircularRim(brep, c.axisIdx, c.entry, c.center, R);
    measureCircularRim(brep, c.axisIdx, c.seam, c.center, r);
    measureCircularRim(brep, c.axisIdx, c.exit, c.center, r);
  }
});

test('DETAIL-03 countersink: Blind 90° countersink verifies cone angle, virtual apex, seam depth, bore floor and overhang protection', () => {
  const W = 40, L = 40, H = 16, r = 3, csk = 12, R = 6, t = R - r, depth = 9;
  const snap = evaluateCadPart(D([
    ...plateStock(W, L, H),
    { id: 'h', kind: 'hole', target: 'b', center: [20, 20], radius: r, depth, countersink: csk, face: 'b.top' },
  ]));
  const out = snap.outputs[0];
  const brep = assertStrictSolid(out, 0);

  // Exact closed-form volume and Z-centroid
  const boreBelow = Math.PI * r * r * (depth - t);
  const coneVol = (Math.PI * t / 3) * (R * R + R * r + r * r);
  const expectedVol = W * L * H - boreBelow - coneVol;
  // Cone frustum Z-centroid from top face H down to H - t:
  // Integrate pi*(r + (z - (H - t)))^2 * z dz from z0 = H - t to H
  const z0 = H - t;
  const coneMz = Math.PI * (
    r * r * (H ** 2 - z0 ** 2) / 2
    + 2 * r * ((H - z0) ** 3 / 3 + z0 * (H - z0) ** 2 / 2)
    + ((H - z0) ** 4 / 4 + z0 * (H - z0) ** 3 / 3)
  );
  const boreMz = boreBelow * (H - (t + depth) / 2);
  const expectedCz = (W * L * H * (H / 2) - coneMz - boreMz) / expectedVol;

  for (const mp of [massPropertiesOf(out), brepMassProperties(brep, 1)]) {
    near(mp.volume, expectedVol, 1e-8 * expectedVol, 'blind csk volume');
    near(mp.centroid[0], 20, 1e-7); near(mp.centroid[1], 20, 1e-7); near(mp.centroid[2], expectedCz, 1e-7, 'blind csk centroid Z');
  }

  // Independent surface evaluation on the cone: check radius(z) = z - virtualApex and 45° outward normal
  const virtualApexZ = H - R;
  const cones = brep.faces.filter(f => f.analytic?.kind === 'cone');
  assert.equal(cones.length, 2);
  for (const face of cones) {
    near(face.analytic.halfAngle, Math.PI / 4, 1e-12);
    near(face.analytic.origin[2], H - t, 1e-9);
    const { u, v } = surfaceDomain(face.surface);
    for (const a of [0.19, 0.43, 0.79]) for (const b of [0.23, 0.67]) {
      const d1 = evaluateSurfaceD1(face.surface, u[0] + a * (u[1] - u[0]), v[0] + b * (v[1] - v[0]));
      const dx = d1.point[0] - 20, dy = d1.point[1] - 20, rho = Math.hypot(dx, dy);
      near(rho, d1.point[2] - virtualApexZ, 1e-7, 'cone virtual apex equation');
      const n = faceNormalAt(face, d1);
      const invSqrt2 = 1 / Math.SQRT2;
      near(n[0], (-dx / rho) * invSqrt2, 1e-7);
      near(n[1], (-dy / rho) * invSqrt2, 1e-7);
      near(n[2], invSqrt2, 1e-7);
    }
  }

  // Blind planar floor at H - depth
  const floor = brep.faces.find(f => f.name === 'h.bottom');
  assert.ok(floor, 'blind countersink floor face exists');
  const floorG = faceGeometry(floor);
  assert.equal(floorG.kind, 'plane');
  near(floorG.o[2], H - depth, 1e-9, 'blind floor Z');
  near(floorG.n[2], 1, 1e-9, 'blind floor upward normal');

  // Rims at entry (H, R), seam (H - t, r), and floor (H - depth, r)
  measureCircularRim(brep, 2, H, [20, 20], R);
  measureCircularRim(brep, 2, H - t, [20, 20], r);
  measureCircularRim(brep, 2, H - depth, [20, 20], r);

  // D148b overhang protection for blind countersink (gap = 0.2 mm < default cone overshoot 0.5 mm)
  const overhung = (gap, lipMinX) => [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 60 },
    { id: 'ps', kind: 'sketch', profile: 'rectangle', min: [lipMinX === 0 ? 0 : 21, 0], max: [lipMinX === 0 ? 4 : 25, 4] },
    { id: 'post', kind: 'extrude', sketch: 'ps', height: gap, from: 60 },
    { id: 'qs', kind: 'sketch', profile: 'rectangle', min: [lipMinX, 0], max: [25, 25] },
    { id: 'lip', kind: 'extrude', sketch: 'qs', height: 1.5, from: 60 + gap },
    { id: 'u1', kind: 'union', target: 'b', tool: 'post' },
    { id: 'u', kind: 'union', target: 'u1', tool: 'lip' },
  ];
  for (const lipMinX of [0, 15.5]) {
    const baseVol = massPropertiesOf(evaluateCadPart(D(overhung(0.2, lipMinX))).outputs.at(-1)).volume;
    const cskOver = evaluateCadPart(D([
      ...overhung(0.2, lipMinX),
      { id: 'h', kind: 'hole', target: 'u', center: [12, 12], radius: 3, depth: 20, face: 'b.top', countersink: 10 },
    ])).outputs.at(-1);
    assertStrictSolid(cskOver, 0);
    const expectedRemoved = Math.PI * 9 * (20 - 2) + (Math.PI * 2 / 3) * (25 + 15 + 9);
    near(baseVol - massPropertiesOf(cskOver).volume, expectedRemoved, 1e-6 * baseVol, `overhang lipMinX=${lipMinX} untouched`);
  }
  assert.throws(
    () => evaluateCadPart(D([
      ...overhung(0.0005, 15.5),
      { id: 'h', kind: 'hole', target: 'u', center: [12, 12], radius: 3, depth: 20, face: 'b.top', countersink: 10 },
    ])),
    e => e instanceof CadPartError && e.code === 'OBSTRUCTED_ABOVE',
  );
});

// ============================================================================
// 3. Counterbore Profiles: Through, Blind, Blind-Drill (118° tip) + Counterbore, Upstream Chamfer
// ============================================================================
test('DETAIL-03 counterbore: Through, Blind, and Blind-Drill (118° tip) counterbores with independent shoulder/tip/depth/diameter checks', () => {
  const W = 40, L = 40, H = 20, r = 3, R = 6, ch = 4, depth = 11;

  // 3A. Through Counterbore (+Z top and +X side)
  for (const cfg of [
    { label: '+Z through cbore', axis: 'z', axisIdx: 2, face: 'b.top', center: [20, 20], span: H, entry: H, shoulder: H - ch, exit: 0, normalSign: 1 },
    { label: '+X through cbore', axis: 'x', axisIdx: 0, face: 'b.side1', center: [20, 10], span: W, entry: W, shoulder: W - ch, exit: 0, normalSign: 1 },
  ]) {
    const snap = evaluateCadPart(D([
      ...plateStock(W, L, H),
      { id: 'h', kind: 'hole', target: 'b', center: cfg.center, radius: r, axis: cfg.axis, face: cfg.face },
      { id: 'cb', kind: 'hole', target: 'h', center: cfg.center, radius: R, depth: ch, axis: cfg.axis, face: cfg.face },
    ]));
    const out = snap.outputs[0];
    const brep = assertStrictSolid(out, 1);
    const expectedVol = W * L * H - Math.PI * r * r * cfg.span - Math.PI * (R * R - r * r) * ch;
    for (const mp of [massPropertiesOf(out), brepMassProperties(brep, 1)]) {
      near(mp.volume, expectedVol, 1e-8 * expectedVol, `${cfg.label} volume`);
    }
    const shoulder = brep.faces.find(f => f.name === 'cb.bottom');
    assert.ok(shoulder, `${cfg.label}: shoulder plane cb.bottom exists`);
    const sg = faceGeometry(shoulder);
    assert.equal(sg.kind, 'plane');
    near(sg.o[cfg.axisIdx], cfg.shoulder, 1e-9, `${cfg.label} shoulder coordinate`);
    near(sg.n[cfg.axisIdx], cfg.normalSign, 1e-9, `${cfg.label} shoulder normal`);

    measureCircularRim(brep, cfg.axisIdx, cfg.entry, cfg.center, R);
    measureCircularRim(brep, cfg.axisIdx, cfg.shoulder, cfg.center, R);
    measureCircularRim(brep, cfg.axisIdx, cfg.shoulder, cfg.center, r);
    measureCircularRim(brep, cfg.axisIdx, cfg.exit, cfg.center, r);
  }

  // 3B. Blind Counterbore (blind pilot depth = 11, recess depth = 4, genus = 0)
  const blindCbSnap = evaluateCadPart(D([
    ...plateStock(W, L, H),
    { id: 'h', kind: 'hole', target: 'b', center: [20, 20], radius: r, depth, face: 'b.top' },
    { id: 'cb', kind: 'hole', target: 'h', center: [20, 20], radius: R, depth: ch, face: 'b.top' },
  ]));
  const blindCbOut = blindCbSnap.outputs[0];
  const blindCbBrep = assertStrictSolid(blindCbOut, 0);
  const blindCbVol = W * L * H - Math.PI * R * R * ch - Math.PI * r * r * (depth - ch);
  for (const mp of [massPropertiesOf(blindCbOut), brepMassProperties(blindCbBrep, 1)]) {
    near(mp.volume, blindCbVol, 1e-8 * blindCbVol, 'blind counterbore volume');
  }
  const cbShoulder = faceGeometry(blindCbBrep.faces.find(f => f.name === 'cb.bottom'));
  const pilotFloor = faceGeometry(blindCbBrep.faces.find(f => f.name === 'h.bottom'));
  assert.equal(cbShoulder.kind, 'plane'); near(cbShoulder.o[2], H - ch, 1e-9, 'blind cbore shoulder Z');
  assert.equal(pilotFloor.kind, 'plane'); near(pilotFloor.o[2], H - depth, 1e-9, 'blind cbore pilot floor Z');
  measureCircularRim(blindCbBrep, 2, H, [20, 20], R);
  measureCircularRim(blindCbBrep, 2, H - ch, [20, 20], R);
  measureCircularRim(blindCbBrep, 2, H - ch, [20, 20], r);
  measureCircularRim(blindCbBrep, 2, H - depth, [20, 20], r);

  // 3C. Blind-Drill (118° conical tip) + Counterbore shoulder (genus = 0)
  const tipH = blindDrillPointHeight(r);
  const drillCbSnap = evaluateCadPart(D([
    ...plateStock(W, L, H),
    { id: 'h', kind: 'blind-drill-hole', target: 'b', center: [20, 20], radius: r, depth, face: 'b.top' },
    { id: 'cb', kind: 'hole', target: 'h', center: [20, 20], radius: R, depth: ch, face: 'b.top' },
  ]));
  const drillCbOut = drillCbSnap.outputs[0];
  const drillCbBrep = assertStrictSolid(drillCbOut, 0);
  const drillCbVol = W * L * H - Math.PI * R * R * ch - Math.PI * r * r * (depth - ch) - (Math.PI * r * r * tipH) / 3;
  for (const mp of [massPropertiesOf(drillCbOut), brepMassProperties(drillCbBrep, 1)]) {
    near(mp.volume, drillCbVol, 1e-7 * drillCbVol, 'blind-drill + counterbore volume');
  }
  // Independent tip apex, 118° cone descriptor, shoulder plane, and all circular seams
  const tipCones = drillCbBrep.faces.filter(f => f.analytic?.kind === 'cone');
  assert.equal(tipCones.length, 2, '118° drill tip has 2 analytic cone faces');
  for (const tf of tipCones) {
    assert.equal(tf.analytic.outward, -1);
    near(tf.analytic.halfAngle, 59 * Math.PI / 180, 1e-12, '118° included / 59° half-angle');
    near(tf.analytic.radius, 0, 1e-9, 'cone apex radius 0');
    near(tf.analytic.origin[2], H - depth - tipH, 1e-7, 'drill tip apex Z');
  }
  const apexVertices = drillCbBrep.vertices.filter(v => Math.hypot(v.point[0] - 20, v.point[1] - 20, v.point[2] - (H - depth - tipH)) < 1e-6);
  assert.equal(apexVertices.length, 1, 'single shared conical tip apex vertex');
  measureCircularRim(drillCbBrep, 2, H, [20, 20], R);
  measureCircularRim(drillCbBrep, 2, H - ch, [20, 20], R);
  measureCircularRim(drillCbBrep, 2, H - ch, [20, 20], r);
  measureCircularRim(drillCbBrep, 2, H - depth, [20, 20], r);
});

// ============================================================================
// 4. Upstream Chamfer + Editable Parameters + Refused Edits + Save/Open Round-Trip
// ============================================================================
test('DETAIL-03 lifecycle: upstream Chamfer, parameter edits, immutable out-of-range refusals, and save/load round-trip', () => {
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { height: 16, chamfer: 2, rCsk: 3, cskDia: 12, cskDepth: 9, rCb: 2.5, cbRad: 5, cbDepth: 4 },
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'b', kind: 'extrude', sketch: 's', height: { parameter: 'height' } },
      { id: 'ch', kind: 'chamfer', target: 'b', edges: ['b.side0|b.top'], distance: { parameter: 'chamfer' } },
      { id: 'h1', kind: 'hole', target: 'ch', center: [18, 20], radius: { parameter: 'rCsk' }, depth: { parameter: 'cskDepth' }, countersink: { parameter: 'cskDia' }, face: 'b.top' },
      { id: 'h2', kind: 'hole', target: 'h1', center: [42, 20], radius: { parameter: 'rCb' }, face: 'b.top' },
      { id: 'cb2', kind: 'hole', target: 'h2', center: [42, 20], radius: { parameter: 'cbRad' }, depth: { parameter: 'cbDepth' }, face: 'b.top' },
    ],
  };

  const initial = evaluateCadPart(doc);
  const initialSaved = saveCadPart(initial);
  const out0 = initial.outputs[0];
  const brep0 = assertStrictSolid(out0, 1);
  assert.ok(brep0.faces.some(f => f.name === 'b.top'), 'target face b.top preserved');
  assert.ok(brep0.faces.some(f => f.name?.startsWith('ch.')), 'upstream chamfer preserved');

  const expectedVolumeOf = (p) => {
    const t = p.cskDia / 2 - p.rCsk, R = p.cskDia / 2;
    const cskFrustum = (Math.PI * t / 3) * (R * R + R * p.rCsk + p.rCsk * p.rCsk);
    const blindCskVol = cskFrustum + Math.PI * p.rCsk * p.rCsk * (p.cskDepth - t);
    const thruCbVol = Math.PI * p.rCb * p.rCb * p.height + Math.PI * (p.cbRad * p.cbRad - p.rCb * p.rCb) * p.cbDepth;
    const chamferVol = 0.5 * p.chamfer * p.chamfer * 60;
    return 60 * 40 * p.height - chamferVol - blindCskVol - thruCbVol;
  };
  near(massPropertiesOf(out0).volume, expectedVolumeOf(doc.parameters), 1e-8 * expectedVolumeOf(doc.parameters), 'combined initial volume');

  // Out-of-range refusals leave accepted snapshot byte-identical
  const refusals = [
    [{ cskDia: 6 }, 'INPUT', 'h1'],          // cskDia == 2*rCsk
    [{ cskDia: 4 }, 'INPUT', 'h1'],          // cskDia < 2*rCsk
    [{ cskDepth: 3 }, 'PARAMETER', 'h1'],    // blind depth == 90° csk depth (3 mm)
    [{ cskDepth: 2 }, 'PARAMETER', 'h1'],    // blind depth < 90° csk depth (3 mm)
    [{ cskDepth: 0 }, 'PARAMETER', 'h1'],    // zero depth
    [{ cbRad: 2.5 }, 'SELECTION', 'cb2'],    // cbore radius == pilot radius (misses)
    [{ cbRad: 2 }, 'SELECTION', 'cb2'],      // cbore radius < pilot radius (misses)
    [{ cbDepth: 0 }, 'PARAMETER', 'cb2'],    // zero cbore depth
  ];
  for (const [params, expectedCode, expectedFeature] of refusals) {
    assert.throws(
      () => reevaluate(initial, { parameters: params }),
      e => e instanceof CadPartError && e.code === expectedCode && e.feature === expectedFeature,
      `expected refusal ${expectedCode} on ${expectedFeature} for ${JSON.stringify(params)}`,
    );
    assert.equal(saveCadPart(initial), initialSaved, 'accepted snapshot stays byte-identical after refusal');
  }

  // Valid parameter edits update shoulder, cone, and chamfer measurements cleanly
  const editedParams = { ...doc.parameters, height: 14, chamfer: 1.5, cskDia: 10, cskDepth: 8, cbRad: 6, cbDepth: 3 };
  const edited = reevaluate(initial, { parameters: editedParams });
  const editedBrep = assertStrictSolid(edited.outputs[0], 1);
  near(massPropertiesOf(edited.outputs[0]).volume, expectedVolumeOf(editedParams), 1e-8 * expectedVolumeOf(editedParams), 'edited combined volume');
  measureCircularRim(editedBrep, 2, 14, [18, 20], 5);     // new csk entry R=5
  measureCircularRim(editedBrep, 2, 12, [18, 20], 3);     // new csk seam Z=14-2=12
  measureCircularRim(editedBrep, 2, 6, [18, 20], 3);      // new blind floor Z=14-8=6
  measureCircularRim(editedBrep, 2, 14, [42, 20], 6);     // new cbore entry R=6
  measureCircularRim(editedBrep, 2, 11, [42, 20], 6);     // new cbore shoulder outer Z=14-3=11
  measureCircularRim(editedBrep, 2, 11, [42, 20], 2.5);   // new cbore shoulder inner Z=11

  // Save + fresh Load round-trip
  const reopened = loadCadPart(saveCadPart(edited));
  assert.deepEqual(reopened.document, edited.document);
  assert.deepEqual(reopened.outputs[0].brep, editedBrep);
  near(massPropertiesOf(reopened.outputs[0]).volume, expectedVolumeOf(editedParams), 1e-8 * expectedVolumeOf(editedParams), 'reopened volume');
});
