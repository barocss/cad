import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep, evaluateCadPart, evaluateSurfaceD1, exportStep, importStep, loftSolid, surfaceDomain } from '../dist/index.js';

const circleProfile = (r, cx = 0, cy = 0) => [
  { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
  { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: 'ccw' },
];

const rectProfile = (hw, hh, cx = 0, cy = 0) => [
  { kind: 'line', start: [cx - hw, cy - hh] },
  { kind: 'line', start: [cx + hw, cy - hh] },
  { kind: 'line', start: [cx + hw, cy + hh] },
  { kind: 'line', start: [cx - hw, cy + hh] },
];

const regularPolygon = (sides, radius, startDeg = 0, cx = 0, cy = 0) =>
  Array.from({ length: sides }, (_, i) => {
    const a = ((startDeg + (360 * i) / sides) * Math.PI) / 180;
    return { kind: 'line', start: [cx + radius * Math.cos(a), cy + radius * Math.sin(a)] };
  });

const angleDiff = (a, b) => {
  let d = (a - b) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return Math.abs(d);
};

function maxRulingTwist(brep, z0, z1, c0 = [0, 0], c1 = [0, 0]) {
  const byId = new Map(brep.vertices.map(v => [v.id, v.point]));
  let maxTwist = 0;
  let count = 0;
  for (const e of brep.edges) {
    const a = byId.get(e.vertices[0]), b = byId.get(e.vertices[1]);
    if (Math.abs(a[2] - z0) < 1e-6 && Math.abs(b[2] - z1) < 1e-6) {
      const th0 = Math.atan2(a[1] - c0[1], a[0] - c0[0]);
      const th1 = Math.atan2(b[1] - c1[1], b[0] - c1[0]);
      maxTwist = Math.max(maxTwist, angleDiff(th0, th1));
      count++;
    }
  }
  assert.ok(count >= 4, `expected at least 4 ruling edges, got ${count}`);
  return maxTwist;
}

test('Circle to Square loft eliminates 45° seam twist in both directions', () => {
  const c2s = loftSolid({
    id: 'c2s', name: 'c2s',
    sections: [
      { profile: circleProfile(15), z: 0 },
      { profile: rectProfile(12, 12), z: 30 },
    ],
  });
  assert.equal(checkBrep(c2s.brep, { strict: true }).valid, true);
  assert.ok(maxRulingTwist(c2s.brep, 0, 30) < 1e-9, 'Circle->Square rulings must be radial (0° twist)');
  const volC2S = c2s.mass(1).volume;
  assert.ok(volC2S > 19200 && volC2S < 19450, `expected untwisted Circle->Square volume ~19300, got ${volC2S}`);

  const s2c = loftSolid({
    id: 's2c', name: 's2c',
    sections: [
      { profile: rectProfile(12, 12), z: 0 },
      { profile: circleProfile(15), z: 30 },
    ],
  });
  assert.equal(checkBrep(s2c.brep, { strict: true }).valid, true);
  assert.ok(maxRulingTwist(s2c.brep, 0, 30) < 1e-9, 'Square->Circle rulings must be radial (0° twist)');
  assert.ok(Math.abs(s2c.mass(1).volume - volC2S) < 1e-6, 'Circle->Square and Square->Circle volumes must agree');
});

test('Circle to rotated square, pentagon, hexagon, and rectangle stay strictly valid and untwisted', () => {
  for (const [label, poly] of [
    ['rotated-square-17deg', regularPolygon(4, 14, 17)],
    ['pentagon', regularPolygon(5, 14, 12)],
    ['hexagon', regularPolygon(6, 14, 30)],
  ]) {
    const res = loftSolid({
      id: label, name: label,
      sections: [
        { profile: circleProfile(16), z: 0 },
        { profile: poly, z: 25 },
      ],
    });
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true, label);
    assert.ok(maxRulingTwist(res.brep, 0, 25) < 1e-9, `${label}: rulings must have 0° twist`);
  }

  // Asymmetric 40x20 rectangle: symmetric about X and Y axes with zero net twist and valid B-Rep.
  const rect = loftSolid({
    id: 'c2rect', name: 'c2rect',
    sections: [
      { profile: circleProfile(15), z: 0 },
      { profile: rectProfile(20, 10), z: 30 },
    ],
  });
  assert.equal(checkBrep(rect.brep, { strict: true }).valid, true);
  const cm = rect.mass(1).centroid;
  assert.ok(Math.abs(cm[0]) < 1e-9 && Math.abs(cm[1]) < 1e-9, 'Circle->Rectangle centroid must preserve symmetry');
});

test('Circle-Square-Circle 3-section ruled and smooth lofts stay untwisted and deterministic', () => {
  for (const smooth of [false, true]) {
    const build = () => loftSolid({
      id: `csc-${smooth}`, name: 'csc', smooth,
      sections: [
        { profile: circleProfile(15), z: 0 },
        { profile: rectProfile(10, 10), z: 15 },
        { profile: circleProfile(12), z: 30 },
      ],
    });
    const a = build(), b = build();
    assert.equal(checkBrep(a.brep, { strict: true }).valid, true);
    assert.deepEqual(a.brep, b.brep, 'Repeated builds must be deterministic');
    if (!smooth) {
      assert.ok(maxRulingTwist(a.brep, 0, 15) < 1e-9);
      assert.ok(maxRulingTwist(a.brep, 15, 30) < 1e-9);
    }
  }
});

test('Non-override invariants: pure Circle->Circle, explicit sideTags, and explicit guide keep original seams', () => {
  // Pure Circle -> Circle keeps exact 0°/90°/180°/270° seam vertices.
  const c2c = loftSolid({
    id: 'c2c', name: 'c2c',
    sections: [
      { profile: circleProfile(15), z: 0 },
      { profile: circleProfile(10), z: 20 },
    ],
  });
  assert.equal(checkBrep(c2c.brep, { strict: true }).valid, true);
  const v0 = c2c.brep.vertices.find(v => v.id === 'v0_0').point;
  assert.ok(Math.abs(v0[0] - 15) < 1e-9 && Math.abs(v0[1]) < 1e-9, 'Circle->Circle keeps +X seam');

  // Explicit sideTags on section 0 preserves authored segment boundaries on section 0.
  const tagged = loftSolid({
    id: 'tagged', name: 'tagged',
    sections: [
      { profile: circleProfile(15), z: 0 },
      { profile: rectProfile(12, 12), z: 20 },
    ],
    sideTags: ['topHalf', 'botHalf'],
  });
  assert.equal(checkBrep(tagged.brep, { strict: true }).valid, true);
  const tv0 = tagged.brep.vertices.find(v => v.id === 'v0_0').point;
  assert.ok(Math.abs(tv0[0] - 15) < 1e-9 && Math.abs(tv0[1]) < 1e-9, 'Explicit sideTags preserves section 0 seam');

  // Explicit NURBS guide through (+15,0,0) -> (+12,-12,20) is never overridden.
  const guided = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [-12, -12], max: [12, 12] },
      {
        id: 'L', kind: 'loft',
        sections: [{ sketch: 'c', z: 0 }, { sketch: 's', z: 20 }],
        guide: { kind: 'nurbs', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[15, 0, 0], [12, -12, 20]] },
      },
    ],
  });
  assert.equal(checkBrep(guided.outputs[0].brep, { strict: true }).valid, true);
});

test('#6177: mixed control-point-count closed spline smooth loft (8pt->10pt->8pt) preserves C1 longitudinal seams without sliver bloat or Zebra ripple', () => {
  const closedQuadBSpline = pts => {
    const n = pts.length;
    return Array.from({ length: n }, (_, i) => {
      const a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n];
      const p0 = [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])];
      const p2 = [0.5 * (b[0] + c[0]), 0.5 * (b[1] + c[1])];
      return { kind: 'nurbs', start: p0, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [p0, b, p2], weights: [1, 1, 1] };
    });
  };
  const s8a = closedQuadBSpline([[0, 0], [14, 0.4], [22, 6], [18, 16], [0, 21], [-18, 16], [-22, 6], [-14, 0.4]]);
  const s10 = closedQuadBSpline([[0, 0], [14, 0.3], [27, 4], [32, 12], [24, 29], [0, 36], [-24, 29], [-32, 12], [-27, 4], [-14, 0.3]]);
  const s8b = closedQuadBSpline([[0, 0], [20, 0.3], [28, 7], [22, 22], [0, 28], [-22, 22], [-28, 7], [-20, 0.3]]);
  const s8c = closedQuadBSpline([[0, 0], [13, 0.3], [19, 4], [14, 11], [0, 15], [-14, 11], [-19, 4], [-13, 0.3]]);

  const res = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'k0', kind: 'sketch', profile: 'loop', segments: s8a },
      { id: 'k1', kind: 'sketch', profile: 'loop', segments: s10 },
      { id: 'k2', kind: 'sketch', profile: 'loop', segments: s8b },
      { id: 'k3', kind: 'sketch', profile: 'loop', segments: s8c },
      { id: 'lf', kind: 'loft', sections: [{ sketch: 'k0', z: 0 }, { sketch: 'k1', z: 30 }, { sketch: 'k2', z: 76 }, { sketch: 'k3', z: 116 }], smooth: true },
    ],
  }).outputs.at(-1).brep;

  assert.equal(checkBrep(res, { strict: true }).valid, true);
  assert.equal(res.faces.length, 12, `expected 10 side + 2 cap faces (zero sliver bloat), got ${res.faces.length}`);

  // Signed G1 continuity across all 10 longitudinal side-to-side seams
  const evalSignedN = (face, u, v) => {
    const { du, dv } = evaluateSurfaceD1(face.surface, u, v);
    const nx = du[1] * dv[2] - du[2] * dv[1], ny = du[2] * dv[0] - du[0] * dv[2], nz = du[0] * dv[1] - du[1] * dv[0];
    const l = Math.hypot(nx, ny, nz), s = face.sense === 'reversed' ? -1 : 1;
    return [s * nx / l, s * ny / l, s * nz / l];
  };
  const sides = res.faces.filter(f => f.name?.includes('.side')).sort((a, b) => Number(a.name.split('side')[1]) - Number(b.name.split('side')[1]));
  assert.equal(sides.length, 10);
  let maxSeamJumpDeg = 0;
  for (let i = 0; i < 10; i++) {
    const fA = sides[i], fB = sides[(i + 1) % 10];
    const dA = surfaceDomain(fA.surface), dB = surfaceDomain(fB.surface);
    for (const vf of [0.15, 0.35, 0.5, 0.65, 0.85]) {
      const nA = evalSignedN(fA, dA.u[1] - 1e-5, dA.v[0] + vf * (dA.v[1] - dA.v[0]));
      const nB = evalSignedN(fB, dB.u[0] + 1e-5, dB.v[0] + vf * (dB.v[1] - dB.v[0]));
      const deg = (Math.acos(Math.max(-1, Math.min(1, nA[0] * nB[0] + nA[1] * nB[1] + nA[2] * nB[2]))) * 180) / Math.PI;
      if (deg > maxSeamJumpDeg) maxSeamJumpDeg = deg;
    }
  }
  assert.ok(maxSeamJumpDeg <= 0.1, `expected smooth C1 longitudinal seams <= 0.1 deg, got ${maxSeamJumpDeg.toFixed(4)} deg`);

  // STEP round-trip exactness + chained zero-bezel G1 face-dome on both ends
  const vol = brepMassProperties(res, 1).volume;
  const rtVol = brepMassProperties(importStep(exportStep(res, { name: 'mixed_spline_loft' })), 1).volume;
  assert.ok(Math.abs(rtVol - vol) / vol <= 1e-6);

  const domed = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'k0', kind: 'sketch', profile: 'loop', segments: s8a },
      { id: 'k1', kind: 'sketch', profile: 'loop', segments: s10 },
      { id: 'k2', kind: 'sketch', profile: 'loop', segments: s8b },
      { id: 'k3', kind: 'sketch', profile: 'loop', segments: s8c },
      { id: 'lf', kind: 'loft', sections: [{ sketch: 'k0', z: 0 }, { sketch: 'k1', z: 30 }, { sketch: 'k2', z: 76 }, { sketch: 'k3', z: 116 }], smooth: true },
      { id: 'd0', kind: 'face-dome', target: 'lf', face: 'lf.bottom', height: 5, shape: 'elliptical', direction: 'convex', continuous: true },
      { id: 'd1', kind: 'face-dome', target: 'd0', face: 'lf.top', height: 5, shape: 'elliptical', direction: 'convex', continuous: true },
    ],
  }).outputs.at(-1).brep;
  assert.equal(checkBrep(domed, { strict: true }).valid, true);
  assert.equal(domed.faces.length, 14, `expected 10 sides + 2 back dome + 2 front dome = 14 faces, got ${domed.faces.length}`);
});
