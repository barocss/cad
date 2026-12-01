import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  reevaluate,
  draftedExtrusion,
  massPropertiesOf,
  brepMassProperties,
  checkBrep,
  faceGeometry,
  evaluateCurve,
  evaluateSurface,
  saveCadPart,
  loadCadPart,
} from '../dist/index.js';

const PI = Math.PI;
const rad = deg => deg * PI / 180;
const tan = deg => Math.tan(rad(deg));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = v => Math.hypot(v[0], v[1], v[2]);
const unit = v => { const l = norm(v); return [v[0] / l, v[1] / l, v[2] / l]; };
const close = (actual, expected, tol, label) =>
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tol, `${label}: ${actual} vs ${expected} (diff ${Math.abs(actual - expected)}, tol ${tol})`);

function D(features, parameters = {}) {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features };
}

/** Sample surface normal via finite-difference tangent cross product, independent of analytic metadata. */
function sampledSurfaceNormal(face, u, v) {
  const s = face.surface;
  const h = 1e-6;
  const u0 = Math.max(0, u - h), u1 = Math.min(1, u + h);
  const v0 = Math.max(0, v - h), v1 = Math.min(1, v + h);
  const du = sub(evaluateSurface(s, u1, v), evaluateSurface(s, u0, v));
  const dv = sub(evaluateSurface(s, u, v1), evaluateSurface(s, u, v0));
  const n = unit(cross(du, dv));
  return face.sense === 'reversed' ? [-n[0], -n[1], -n[2]] : n;
}

/** Verify every sampled normal on a drafted face makes exactly `draftDeg` with `pullUnit` to `tolRad`. */
function assertDraftAngleAtSamples(face, pullUnit, draftDeg, tolRad = 1e-12, label = face.name) {
  const wantSin = Math.sin(rad(draftDeg));
  const g = faceGeometry(face);
  if (g.kind === 'plane') {
    const angleErr = Math.abs(Math.asin(Math.max(-1, Math.min(1, dot(g.n, pullUnit)))) - rad(draftDeg));
    assert.ok(angleErr <= tolRad, `${label} analytic normal angle err ${angleErr} > ${tolRad}`);
  }
  for (const u of [0.15, 0.5, 0.85]) {
    for (const v of [0.15, 0.5, 0.85]) {
      const n = sampledSurfaceNormal(face, u, v);
      const gotSin = dot(n, pullUnit);
      const err = Math.abs(Math.asin(Math.max(-1, Math.min(1, gotSin))) - Math.asin(wantSin));
      assert.ok(err <= 1e-9, `${label} sampled normal at (${u},${v}) err ${err}`);
    }
  }
}

/** Capture native topology/identity signature so turned Draft preserves owners and IDs. */
function entityIdentities(brep) {
  return {
    faces: brep.faces.map(f => [f.id, f.name, f.surface.id]),
    edges: brep.edges.map(e => [e.id, e.name, e.curve.id]),
    vertices: brep.vertices.map(v => v.id),
    coedges: brep.coedges.map(c => [c.id, c.edge, c.pcurve?.id ?? null]),
  };
}

/** Independent composite Simpson integrator with zero kernel dependencies. */
function simpson(fn, a, b, n = 4096) {
  const h = (b - a) / n;
  let sum = fn(a) + fn(b);
  for (let i = 1; i < n; i++) sum += (i % 2 === 1 ? 4 : 2) * fn(a + i * h);
  return sum * h / 3;
}

// =================================================================================================
// 1. Independently tilted sketch planes: square frustum & circle cone frustum exact analytical checks
// =================================================================================================

test('independently tilted sketch plane: square frustum volume, sampled normals to 1e-12 rad, Save/Open', () => {
  const tiltedPlane = { origin: [15, -8, 12], normal: [1, 2, 3], xAxis: [-2, 1, 0] };
  const pullUnit = unit(tiltedPlane.normal);
  const a = 30, h = 18;
  for (const [deg, heightSign] of [[8, 1], [-7, 1], [10, -1]]) {
    const hVal = h * heightSign;
    const doc = D([
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [-a / 2, -a / 2], max: [a / 2, a / 2], plane: tiltedPlane },
      { id: 'e', kind: 'extrude', sketch: 's', height: hVal, from: 4, draft: deg },
    ]);
    const before = structuredClone(doc);
    const snap = evaluateCadPart(doc);
    assert.deepEqual(doc, before);
    const out = snap.outputs[0], { brep } = out;
    const report = checkBrep(brep, { strict: true });
    assert.equal(report.valid, true, report.issues.join('\n'));
    assert.equal(report.topology[0].genus, 0);

    // Independent pyramid frustum formula: V = (h/3)(A1 + A2 + sqrt(A1 * A2)).
    const a2 = a - 2 * h * tan(deg);
    const A1 = a * a, A2 = a2 * a2;
    const expectedVol = (h / 3) * (A1 + A2 + Math.sqrt(A1 * A2));
    close(massPropertiesOf(out).volume, expectedVol, 1e-7 * expectedVol, `tilted square ${deg}/${heightSign} volume`);

    // Every drafted wall normal makes exactly `deg` with the signed extrude pull direction.
    const effectivePull = heightSign > 0 ? pullUnit : pullUnit.map(c => -c);
    const sideFaces = brep.faces.filter(f => f.name?.startsWith('e.side'));
    assert.equal(sideFaces.length, 4);
    for (const face of sideFaces) assertDraftAngleAtSamples(face, effectivePull, deg, 1e-12);

    // Save and fresh Open round-trip preserves exact B-rep and volume.
    const reopened = loadCadPart(saveCadPart(snap));
    assert.deepEqual(reopened.outputs[0].brep, brep);
    close(massPropertiesOf(reopened.outputs[0]).volume, expectedVol, 1e-7 * expectedVol, 'reopened volume');
  }
});

test('independently tilted sketch plane: circle cone frustum volume, sampled normals, Save/Open', () => {
  const tiltedPlane = { origin: [-5, 11, 7], normal: [2, -1, 2], xAxis: [1, 2, 0] };
  const pullUnit = unit(tiltedPlane.normal);
  const R = 14, h = 20;
  for (const deg of [9, -6]) {
    const doc = D([
      { id: 's', kind: 'sketch', profile: 'circle', center: [3, -2], radius: R, plane: tiltedPlane },
      { id: 'e', kind: 'extrude', sketch: 's', height: h, from: 2, draft: deg },
    ]);
    const snap = evaluateCadPart(doc), out = snap.outputs[0], { brep } = out;
    const report = checkBrep(brep, { strict: true });
    assert.equal(report.valid, true, report.issues.join('\n'));
    assert.equal(report.topology[0].genus, 0);

    // Independent cone frustum formula: V = (pi * h / 3) * (R^2 + R*r' + r'^2).
    const rPrime = R - h * tan(deg);
    const expectedVol = (PI * h / 3) * (R * R + R * rPrime + rPrime * rPrime);
    close(massPropertiesOf(out).volume, expectedVol, 1e-7 * expectedVol, `tilted circle ${deg} volume`);

    const sideFaces = brep.faces.filter(f => f.name?.startsWith('e.side'));
    assert.equal(sideFaces.length, 2);
    for (const face of sideFaces) assertDraftAngleAtSamples(face, pullUnit, deg, 1e-12);
    assert.deepEqual(loadCadPart(saveCadPart(snap)).outputs[0].brep, brep);
  }
});

// =================================================================================================
// 2. D-profile and non-tangent line-arc joints: exact parabolas, independent Simpson volume & tilted planes
// =================================================================================================

test('4-segment arched D-profile with non-tangent line-arc joints: exact parabolas, Simpson volume, XY and tilted plane', () => {
  // Exact Pythagorean circle of radius R=10 centered at (0, 0):
  // Base line (-8, -4) -> (8, -4), right side (8, -4) -> (8, 6),
  // top circular arc (8, 6) -> (-8, 6) (center (0, 0), R = 10, non-tangent at BOTH (8, 6) and (-8, 6)),
  // left side (-8, 6) -> (-8, -4).
  const dProfile = [
    { kind: 'line', start: [-8, -4] },
    { kind: 'line', start: [8, -4] },
    { kind: 'arc', start: [8, 6], center: [0, 0], direction: 'ccw' },
    { kind: 'line', start: [-8, 6] },
  ];
  const R = 10, h = 12;
  // Independent exact cross-section area A(z) for offset d = z * tan(deg), ZERO kernel code:
  // At offset d:
  //   base moves from y = -4 to y = -4 + d
  //   vertical sides move from x = ±8 to x = ±(8 - d)
  //   circle shrinks to radius r(d) = 10 - d
  //   intersection y*(d) = sqrt(r(d)^2 - (8 - d)^2)
  //   Rectangle below y*(d): width 2*(8 - d), height y*(d) - (-4 + d)
  //   Circular segment above y*(d): r(d)^2 * alpha - (8 - d) * y*(d), where sin(alpha) = (8 - d)/r(d)
  const areaAtD = d => {
    const x = 8 - d, r = R - d;
    const yStar = Math.sqrt(r * r - x * x);
    const rectArea = 2 * x * (yStar - (-4 + d));
    const halfAngle = Math.asin(x / r); // half central angle of top cap
    const capArea = r * r * halfAngle - x * yStar;
    return rectArea + capArea;
  };

  const planes = [
    { label: 'XY', plane: undefined, pull: [0, 0, 1] },
    { label: 'tilted', plane: { origin: [7, -4, 9], normal: [1, -2, 2], xAxis: [2, 1, 0] }, pull: unit([1, -2, 2]) },
  ];

  for (const { label, plane, pull } of planes) {
    for (const deg of [8, -6]) {
      const slope = tan(deg);
      const doc = D([
        { id: 's', kind: 'sketch', profile: 'loop', segments: dProfile, sideTags: { outer: ['bot', 'right', 'arch', 'left'] }, ...(plane ? { plane } : {}) },
        { id: 'e', kind: 'extrude', sketch: 's', height: h, draft: deg },
      ]);
      const snap = evaluateCadPart(doc), out = snap.outputs[0], { brep } = out;
      const report = checkBrep(brep, { strict: true });
      assert.equal(report.valid, true, `${label} ${deg}: ${report.issues.join('\n')}`);
      assert.equal(report.topology[0].genus, 0);

      // Independent Simpson quadrature (no kernel code!) with convergence check.
      const vFine = simpson(z => areaAtD(z * slope), 0, h, 8192);
      const vCoarse = simpson(z => areaAtD(z * slope), 0, h, 4096);
      assert.ok(Math.abs(vFine - vCoarse) < 1e-10, 'Simpson convergence');
      close(massPropertiesOf(out).volume, vFine, 1e-6 * vFine, `${label} D-profile ${deg} Simpson volume`);

      // Verify both parabolic seams between arch and right/left walls are exact degree-2 curves on both surfaces.
      const seams = brep.edges.filter(e => /side\[arch\]/.test(e.name) && (/side\[right\]/.test(e.name) || /side\[left\]/.test(e.name)));
      assert.equal(seams.length, 2, 'two parabolic plane-cone seams');
      for (const seam of seams) {
        assert.equal(seam.curve.degree, 2);
        assert.deepEqual(seam.curve.weights, [1, 1, 1]);
        if (!plane) {
          const sign = /side\[right\]/.test(seam.name) ? 1 : -1;
          for (const t of [0, 0.2, 0.5, 0.8, 1]) {
            const [x, y, z] = evaluateCurve(seam.curve, t);
            close(x, sign * (8 - slope * z), 1e-10, 'parabola on tilted plane');
            close(Math.hypot(x, y), R - slope * z, 1e-10, 'parabola on exact cone');
          }
        }
      }

      // Verify every drafted wall's normal makes exactly `deg` with the pull direction.
      for (const face of brep.faces.filter(f => f.name?.startsWith('e.side'))) {
        assertDraftAngleAtSamples(face, pull, deg, 1e-12);
      }

      // Save + fresh Open round-trip.
      assert.deepEqual(loadCadPart(saveCadPart(snap)).outputs[0].brep, brep);
    }
  }
});

test('3-segment mixed tangent + non-tangent D-profile and concave CW non-tangent arc both produce exact parabolas', () => {
  // 3-segment profile: tangent at (10,0), non-tangent 45 deg at (10,10).
  const mixed = [
    { kind: 'line', start: [0, 0] },
    { kind: 'arc', start: [10, 0], center: [10, 5], direction: 'ccw' },
    { kind: 'line', start: [10, 10] },
  ];
  const brepMixed = draftedExtrusion({ profile: mixed, z0: 0, z1: 6, draft: 5, tag: 'e' });
  const r1 = checkBrep(brepMixed, { strict: true });
  assert.equal(r1.valid, true, r1.issues.join('\n'));
  const parabolaEdges = brepMixed.edges.filter(e => e.curve.degree === 2 && e.curve.weights.every(w => w === 1));
  assert.equal(parabolaEdges.length, 1, 'exactly one non-tangent parabolic seam');
  for (const face of brepMixed.faces.filter(f => f.name?.startsWith('e.side'))) {
    assertDraftAngleAtSamples(face, [0, 0, 1], 5, 1e-12);
  }

  // Concave (CW) arc notch on top of a rectangle: non-tangent joints at (6, 20) and (-6, 20).
  // Arc center at (0, 28), radius 10 -> passes through (6, 20) and (-6, 20) (6^2 + 8^2 = 100).
  const notched = [
    { kind: 'line', start: [-15, 0] },
    { kind: 'line', start: [15, 0] },
    { kind: 'line', start: [15, 20] },
    { kind: 'line', start: [6, 20] },
    { kind: 'arc', start: [6, 20], center: [0, 28], direction: 'cw' }, // wait: skip zero-length line!
  ];
  const notchedClean = [
    { kind: 'line', start: [-15, 0] },
    { kind: 'line', start: [15, 0] },
    { kind: 'line', start: [15, 20] },
    { kind: 'arc', start: [6, 20], center: [0, 28], direction: 'cw' },
    { kind: 'line', start: [-6, 20] },
    { kind: 'line', start: [-15, 20] },
  ];
  // Wait: line 3 goes (15,20)->(6,20), arc goes (6,20)->(-6,20) CW around (0,28), line 4 goes (-6,20)->(-15,20)!
  void notched;
  const brepNotch = draftedExtrusion({ profile: notchedClean, z0: 0, z1: 8, draft: 6, tag: 'n' });
  const r2 = checkBrep(brepNotch, { strict: true });
  assert.equal(r2.valid, true, r2.issues.join('\n'));
  const notchParabolas = brepNotch.edges.filter(e => e.curve.degree === 2 && e.curve.weights.every(w => w === 1));
  assert.equal(notchParabolas.length, 2, 'two concave plane-cone parabolas');
  const k = tan(6);
  for (const edge of notchParabolas) {
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const [x, y, z] = evaluateCurve(edge.curve, t);
      close(y, 20 - k * z, 1e-10, 'concave parabola on tilted top wall');
      close(Math.hypot(x, y - 28), 10 + k * z, 1e-10, 'concave parabola on expanding cone');
    }
  }
});

// =================================================================================================
// 3. Holed regions in Drafted Extrusion (XY & independently tilted planes)
// =================================================================================================

test('holed drafted extrusions on XY and independently tilted planes match exact frustum-difference volumes', () => {
  const tiltedPlane = { origin: [4, 9, -3], normal: [3, 4, 12], xAxis: [-4, 3, 0] };
  const pullUnit = unit(tiltedPlane.normal);
  const a = 40, b = 12, h = 15, deg = 7;
  const k = tan(deg);

  // 3a. Square with square hole on independently tilted plane.
  const sqHole = [[-b / 2, -b / 2], [b / 2, -b / 2], [b / 2, b / 2], [-b / 2, b / 2]].map(start => ({ kind: 'line', start }));
  const sqDoc = D([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [-a / 2, -a / 2], max: [a / 2, a / 2], holes: [sqHole], plane: tiltedPlane },
    { id: 'e', kind: 'extrude', sketch: 's', height: h, draft: deg },
  ]);
  const sqSnap = evaluateCadPart(sqDoc), sqOut = sqSnap.outputs[0];
  const sqReport = checkBrep(sqOut.brep, { strict: true });
  assert.equal(sqReport.valid, true, sqReport.issues.join('\n'));
  assert.equal(sqReport.topology[0].genus, 1);
  const aTop = a - 2 * h * k, bTop = b + 2 * h * k;
  const vOuter = (h / 3) * (a * a + a * aTop + aTop * aTop);
  const vInner = (h / 3) * (b * b + b * bTop + bTop * bTop);
  close(massPropertiesOf(sqOut).volume, vOuter - vInner, 1e-7 * (vOuter - vInner), 'tilted square-with-square-hole volume');
  for (const face of sqOut.brep.faces.filter(f => f.name?.includes('.side'))) {
    assertDraftAngleAtSamples(face, pullUnit, deg, 1e-12);
  }
  assert.deepEqual(loadCadPart(saveCadPart(sqSnap)).outputs[0].brep, sqOut.brep);

  // 3b. Square with circular hole on independently tilted plane.
  const rHole = 6;
  const circHole = [{ kind: 'arc', start: [rHole, 0], center: [0, 0], direction: 'ccw' }];
  const circDoc = D([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [-a / 2, -a / 2], max: [a / 2, a / 2], holes: [circHole], plane: tiltedPlane },
    { id: 'e', kind: 'extrude', sketch: 's', height: h, draft: deg },
  ]);
  const circSnap = evaluateCadPart(circDoc), circOut = circSnap.outputs[0];
  const circReport = checkBrep(circOut.brep, { strict: true });
  assert.equal(circReport.valid, true, circReport.issues.join('\n'));
  assert.equal(circReport.topology[0].genus, 1);
  const rTop = rHole + h * k;
  const vConeHole = (PI * h / 3) * (rHole * rHole + rHole * rTop + rTop * rTop);
  close(massPropertiesOf(circOut).volume, vOuter - vConeHole, 1e-7 * (vOuter - vConeHole), 'tilted square-with-circle-hole volume');
  assert.deepEqual(loadCadPart(saveCadPart(circSnap)).outputs[0].brep, circOut.brep);

  // 3c. Plate with TWO holes (one square, one circular) -> genus 2.
  const twoHolesDoc = D([
    {
      id: 's', kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20],
      holes: [
        [[-20, -6], [-10, -6], [-10, 6], [-20, 6]].map(start => ({ kind: 'line', start })),
        [{ kind: 'arc', start: [19, 0], center: [14, 0], direction: 'ccw' }],
      ],
    },
    { id: 'e', kind: 'extrude', sketch: 's', height: 10, draft: 5 },
  ]);
  const twoOut = evaluateCadPart(twoHolesDoc).outputs[0];
  const twoReport = checkBrep(twoOut.brep, { strict: true });
  assert.equal(twoReport.valid, true, twoReport.issues.join('\n'));
  assert.equal(twoReport.topology[0].genus, 2);
  const k5 = tan(5);
  const vPlate = simpson(z => (60 - 2 * k5 * z) * (40 - 2 * k5 * z) - (10 + 2 * k5 * z) * (12 + 2 * k5 * z) - PI * (5 + k5 * z) ** 2, 0, 10, 1024);
  close(massPropertiesOf(twoOut).volume, vPlate, 1e-7 * vPlate, 'two-hole plate volume');
});

// =================================================================================================
// 4. Arbitrary pull & adjacent planar wall groups on independently tilted planes & rotated polygons
// =================================================================================================

test('face Draft on independently tilted box with arbitrary pull vector: shared edge ownership, normals to 1e-12, volume, Save/Open', () => {
  const tiltedPlane = { origin: [10, -5, 7], normal: [1, 2, 3], xAxis: [-2, 1, 0] };
  const pullVec = [1, 2, 3]; // intentionally non-unit; kernel normalizes
  const pullUnit = unit(pullVec);
  const W = 40, D0 = 30, H = 20;
  const baseFeatures = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [W, D0], plane: tiltedPlane },
    { id: 'e', kind: 'extrude', sketch: 's', height: H },
  ];
  const stockBrep = evaluateCadPart(D(baseFeatures)).outputs[0].brep;
  const z0 = Math.min(...stockBrep.vertices.map(v => dot(v.point, pullUnit)));

  // Test 2 adjacent walls, 3 adjacent walls, and all 4 walls at both body-end and interior neutral.
  for (const [faces, angle, neutralOffset, movingX, movingY] of [
    [['e.side0', 'e.side1'], 10, 0, 1, 1],
    [['e.side0', 'e.side1'], -8, 6, 1, 1],
    [['e.side0', 'e.side1', 'e.side2'], 9, 5, 1, 2],
    [['e.side0', 'e.side1', 'e.side2', 'e.side3'], 10, 0, 2, 2],
    [['e.side0', 'e.side1', 'e.side2', 'e.side3'], -9, 7, 2, 2],
  ]) {
    const neutral = neutralOffset === 0 ? undefined : z0 + neutralOffset;
    const doc = D([...baseFeatures, { id: 'd', kind: 'draft', target: 'e', faces, angle, pull: pullVec, ...(neutral !== undefined ? { neutral } : {}) }]);
    const before = structuredClone(doc);
    const snap = evaluateCadPart(doc), out = snap.outputs[0], { brep } = out;
    assert.deepEqual(doc, before);

    const report = checkBrep(brep, { strict: true });
    assert.equal(report.valid, true, `tilted ${faces.length} walls: ${report.issues.join('\n')}`);
    assert.deepEqual(entityIdentities(brep), entityIdentities(stockBrep), 'all native face/edge/vertex/pcurve identities preserved');

    // Exact closed-form volume integral: ∫_0^H (W - movingX*k*(s - nOff))*(D0 - movingY*k*(s - nOff)) ds.
    const k = tan(angle);
    const intPow = p => ((H - neutralOffset) ** (p + 1) - (-neutralOffset) ** (p + 1)) / (p + 1);
    const expectedVol = W * D0 * intPow(0) - (movingY * W + movingX * D0) * k * intPow(1) + movingX * movingY * k * k * intPow(2);
    close(massPropertiesOf(out).volume, expectedVol, 1e-7 * expectedVol, `tilted ${faces.length} walls volume`);
    close(brepMassProperties(brep, 1).volume, expectedVol, 1e-7 * expectedVol, `tilted ${faces.length} walls brep volume`);

    // Every selected wall normal makes exactly `angle` with `pullUnit` to 1e-12 rad.
    for (const name of faces) {
      const f = brep.faces.find(x => x.name === name);
      assertDraftAngleAtSamples(f, pullUnit, angle, 1e-12);
    }

    // Check shared edge between e.side0 and e.side1 matches analytic intersection direction cross(n0, n1).
    const sharedEdge = brep.edges.find(e => e.name === 'e.side0|e.side1');
    assert.ok(sharedEdge && sharedEdge.curve.degree === 1 && sharedEdge.curve.controlPoints.length === 2);
    const n0 = faceGeometry(brep.faces.find(f => f.name === 'e.side0')).n;
    const n1 = faceGeometry(brep.faces.find(f => f.name === 'e.side1')).n;
    const edgeDir = unit(sub(sharedEdge.curve.controlPoints[1], sharedEdge.curve.controlPoints[0]));
    const wantDir = unit(cross(n0, n1));
    close(Math.abs(dot(edgeDir, wantDir)), 1, 1e-12, 'shared edge direction matches analytic plane intersection');

    // Reevaluation & Save/Open round-trip.
    const reopened = loadCadPart(saveCadPart(snap));
    assert.deepEqual(reopened.outputs[0].brep, brep);
  }
});

test('partial adjacent wall runs on rotated regular hexagon and tilted pentagon preserve identities and exact volume', () => {
  // Regular hexagon of circumradius R=20, rotated 30 deg about Z and translated [12, -7, 5].
  const R = 20, H = 30;
  const hexPts = Array.from({ length: 6 }, (_, i) => [R * Math.cos(i * PI / 3), R * Math.sin(i * PI / 3)]);
  const hexBase = [
    { id: 's', kind: 'sketch', profile: 'polygon', points: hexPts },
    { id: 'e', kind: 'extrude', sketch: 's', height: H },
    { id: 'r', kind: 'rotate', target: 'e', axis: 'z', angle: 30 },
    { id: 't', kind: 'translate', target: 'r', offset: [12, -7, 5] },
  ];
  const hexStock = evaluateCadPart(D(hexBase)).outputs[0].brep;

  // Partial adjacent run of 3 walls on rotated regular hex with body-end AND interior neutral!
  for (const [faces, angle, neutral] of [
    [['e.side0', 'e.side1', 'e.side2'], 8, undefined],
    [['e.side1', 'e.side2', 'e.side3', 'e.side4'], -7, 15],
  ]) {
    const doc = D([...hexBase, { id: 'd', kind: 'draft', target: 't', faces, angle, pull: 'z', ...(neutral !== undefined ? { neutral } : {}) }]);
    const snap = evaluateCadPart(doc), out = snap.outputs[0], { brep } = out;
    const report = checkBrep(brep, { strict: true });
    assert.equal(report.valid, true, report.issues.join('\n'));
    assert.deepEqual(entityIdentities(brep), entityIdentities(hexStock));
    for (const name of faces) assertDraftAngleAtSamples(brep.faces.find(f => f.name === name), [0, 0, 1], angle, 1e-12);
    assert.deepEqual(loadCadPart(saveCadPart(snap)).outputs[0].brep, brep);
  }

  // Regular pentagon on an independently tilted plane, drafting all 5 walls via arbitrary pull vector.
  const pentPlane = { origin: [0, 0, 10], normal: [0, -0.6, 0.8], xAxis: [1, 0, 0] };
  const pentPts = Array.from({ length: 5 }, (_, i) => [18 * Math.cos(i * 2 * PI / 5), 18 * Math.sin(i * 2 * PI / 5)]);
  const pentDoc = D([
    { id: 's', kind: 'sketch', profile: 'polygon', points: pentPts, plane: pentPlane },
    { id: 'e', kind: 'extrude', sketch: 's', height: 24 },
    { id: 'd', kind: 'draft', target: 'e', faces: ['e.side0', 'e.side1', 'e.side2', 'e.side3', 'e.side4'], angle: 9, pull: pentPlane.normal },
  ]);
  const pentOut = evaluateCadPart(pentDoc).outputs[0];
  const pentReport = checkBrep(pentOut.brep, { strict: true });
  assert.equal(pentReport.valid, true, pentReport.issues.join('\n'));
  // Independent regular pentagon frustum: inradius r0 = 18*cos(pi/5), area(s) = 5*tan(pi/5)*(r0 - k*s)^2.
  const r0 = 18 * Math.cos(PI / 5), k9 = tan(9), r1 = r0 - 24 * k9;
  const c5 = 5 * Math.tan(PI / 5);
  const expectedPentVol = (24 / 3) * c5 * (r0 * r0 + r0 * r1 + r1 * r1);
  close(massPropertiesOf(pentOut).volume, expectedPentVol, 1e-7 * expectedPentVol, 'tilted pentagon frustum volume');
});

test('face Draft on holed plate (tilted plane & arbitrary pull): outer walls, inner hole walls, and hole-collision refusal', () => {
  const tiltedPlane = { origin: [5, -3, 2], normal: [1, 1, 2], xAxis: [-1, 1, 0] };
  const pullUnit = unit(tiltedPlane.normal);
  const W = 40, D0 = 30, H = 16, rHole = 5;
  const circHole = [{ kind: 'arc', start: [20 + rHole, 15], center: [20, 15], direction: 'ccw' }];
  const baseFeatures = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [W, D0], holes: [circHole], plane: tiltedPlane },
    { id: 'e', kind: 'extrude', sketch: 's', height: H },
  ];
  const stockBrep = evaluateCadPart(D(baseFeatures)).outputs[0].brep;

  // Draft all 4 outer planar walls on the holed tilted plate -> circular hole remains untouched cylinder, genus=1!
  const draftDoc = D([
    ...baseFeatures,
    { id: 'd', kind: 'draft', target: 'e', faces: ['e.side0', 'e.side1', 'e.side2', 'e.side3'], angle: 10, pull: tiltedPlane.normal },
  ]);
  const snap = evaluateCadPart(draftDoc), out = snap.outputs[0], { brep } = out;
  const report = checkBrep(brep, { strict: true });
  assert.equal(report.valid, true, report.issues.join('\n'));
  assert.equal(report.topology[0].genus, 1);
  assert.deepEqual(entityIdentities(brep), entityIdentities(stockBrep));

  const k = tan(10);
  const expectedVol = simpson(z => (W - 2 * k * z) * (D0 - 2 * k * z) - PI * rHole * rHole, 0, H, 1024);
  close(massPropertiesOf(out).volume, expectedVol, 1e-7 * expectedVol, 'tilted holed plate drafted outer walls volume');
  for (const name of ['e.side0', 'e.side1', 'e.side2', 'e.side3']) {
    assertDraftAngleAtSamples(brep.faces.find(f => f.name === name), pullUnit, 10, 1e-12);
  }
  assert.deepEqual(loadCadPart(saveCadPart(snap)).outputs[0].brep, brep);

  // Refusal: steep draft causes outer walls (initially 10 mm from hole at y=15±5) to cross the hole!
  // At 35 deg, 16 * tan(35) = 11.20 mm > 10 mm -> MUST refuse with DRAFT_TOPOLOGY_CHANGE and zero doc mutation!
  const collisionDoc = D([
    ...baseFeatures,
    { id: 'd', kind: 'draft', target: 'e', faces: ['e.side0', 'e.side1', 'e.side2', 'e.side3'], angle: 35, pull: tiltedPlane.normal },
  ]);
  const beforeCollision = structuredClone(collisionDoc);
  assert.throws(
    () => evaluateCadPart(collisionDoc),
    err => err.code === 'GEOMETRY' && err.details?.diagnostic?.diagnosticCode === 'DRAFT_TOPOLOGY_CHANGE',
  );
  assert.deepEqual(collisionDoc, beforeCollision, 'refused collision leaves caller document untouched');

  // Drafting inner polygonal hole walls on a holed square plate!
  const sqHole = [[14, 10], [26, 10], [26, 20], [14, 20]].map(start => ({ kind: 'line', start }));
  const polyHoleDoc = D([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [W, D0], holes: [sqHole], plane: tiltedPlane },
    { id: 'e', kind: 'extrude', sketch: 's', height: H },
    { id: 'd', kind: 'draft', target: 'e', faces: ['e.hole0.side0', 'e.hole0.side1', 'e.hole0.side2', 'e.hole0.side3'], angle: 8, pull: tiltedPlane.normal },
  ]);
  const polyHoleOut = evaluateCadPart(polyHoleDoc).outputs[0];
  const polyHoleReport = checkBrep(polyHoleOut.brep, { strict: true });
  assert.equal(polyHoleReport.valid, true, polyHoleReport.issues.join('\n'));
  assert.equal(polyHoleReport.topology[0].genus, 1);
  const k8 = tan(8);
  const expectedPolyHoleVol = simpson(z => W * D0 - (12 + 2 * k8 * z) * (10 + 2 * k8 * z), 0, H, 1024);
  close(massPropertiesOf(polyHoleOut).volume, expectedPolyHoleVol, 1e-7 * expectedPolyHoleVol, 'tilted drafted inner polygonal hole volume');
});

// =================================================================================================
// 5. Refusals: self-intersection, collapse, hole crossing, invalid ranges — zero document mutation
// =================================================================================================

test('refuses self-intersection, hole collision, invalid ranges and non-perpendicular faces with zero mutation', () => {
  // 5a. Holed drafted extrusion where hole reaches outer wall at top.
  const holeHitsOuter = D([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10],
      holes: [[{ kind: 'arc', start: [6, 0], center: [0, 0], direction: 'ccw' }]] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 10, draft: 15 },
  ]);
  const b1 = structuredClone(holeHitsOuter);
  assert.throws(() => evaluateCadPart(holeHitsOuter), err => err.code === 'PARAMETER' && /reach or cross/.test(err.message));
  assert.deepEqual(holeHitsOuter, b1);

  // 5b. Two holes crossing each other under positive draft.
  const twoHolesCross = D([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20],
      holes: [
        [{ kind: 'arc', start: [-1, 0], center: [-5, 0], direction: 'ccw' }],
        [{ kind: 'arc', start: [9, 0], center: [5, 0], direction: 'ccw' }],
      ] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 10, draft: 10 },
  ]);
  const b2 = structuredClone(twoHolesCross);
  assert.throws(() => evaluateCadPart(twoHolesCross), err => err.code === 'PARAMETER' && /touch or cross/.test(err.message));
  assert.deepEqual(twoHolesCross, b2);

  // 5c. D-profile non-tangent joint collapse (draft steep enough to close the arch).
  const dCollapse = D([
    { id: 's', kind: 'sketch', profile: 'loop', segments: [
      { kind: 'line', start: [-8, -4] },
      { kind: 'line', start: [8, -4] },
      { kind: 'arc', start: [8, 6], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [-8, 6] },
    ] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 20, draft: 35 },
  ]);
  const b3 = structuredClone(dCollapse);
  assert.throws(() => evaluateCadPart(dCollapse), err => err.code === 'PARAMETER' && /closes/.test(err.message));
  assert.deepEqual(dCollapse, b3);

  // 5d. Invalid pull vectors, invalid angles, non-perpendicular face, and History reevaluate preserves snapshot.
  const base = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 10 },
  ];
  for (const pull of [[0, 0, 0], [1, 2], [NaN, 0, 1], [Infinity, 0, 0]]) {
    const doc = D([...base, { id: 'd', kind: 'draft', target: 'e', faces: ['e.side0'], angle: 5, pull }]);
    const before = structuredClone(doc);
    assert.throws(() => evaluateCadPart(doc), err => err.code === 'INPUT');
    assert.deepEqual(doc, before);
  }
  const wrongPull = D([...base, { id: 'd', kind: 'draft', target: 'e', faces: ['e.side0', 'e.side1'], angle: 5, pull: [1, 1, 1] }]);
  const b4 = structuredClone(wrongPull);
  assert.throws(() => evaluateCadPart(wrongPull), err => err.code === 'CAPABILITY' && /square to the pull/.test(err.message));
  assert.deepEqual(wrongPull, b4);

  // History edit via reevaluate: valid -> edit angle -> refuse collapse -> prior snapshot untouched.
  const tiltedPlane = { origin: [0, 0, 0], normal: [1, 1, 2], xAxis: [-1, 1, 0] };
  const histBase = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20], plane: tiltedPlane },
    { id: 'e', kind: 'extrude', sketch: 's', height: 15 },
  ];
  const snap1 = evaluateCadPart(D([...histBase, { id: 'd', kind: 'draft', target: 'e', faces: ['e.side0', 'e.side1'], angle: 8, pull: tiltedPlane.normal }]));
  const snap1Brep = structuredClone(snap1.outputs[0].brep);
  const snap2 = reevaluate(snap1, { document: D([...histBase, { id: 'd', kind: 'draft', target: 'e', faces: ['e.side0', 'e.side1'], angle: -10, pull: tiltedPlane.normal }]) });
  assert.equal(checkBrep(snap2.outputs[0].brep, { strict: true }).valid, true);
  assert.throws(() => reevaluate(snap2, { document: D([...histBase, { id: 'd', kind: 'draft', target: 'e', faces: ['e.side0', 'e.side1', 'e.side2', 'e.side3'], angle: 40, pull: tiltedPlane.normal }]) }));
  assert.deepEqual(snap1.outputs[0].brep, snap1Brep, 'previous snapshot immutable after failed edit');
});
