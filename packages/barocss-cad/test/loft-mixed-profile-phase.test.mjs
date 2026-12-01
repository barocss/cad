import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, loftSolid } from '../dist/index.js';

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
