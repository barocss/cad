import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, emptyCadPart, evaluateCadPart, massPropertiesOf } from '../dist/index.js';

function evalPart(features) {
  return evaluateCadPart({ ...emptyCadPart(), features }).outputs;
}

test('surface-loft builds strict sheet B-reps for square-to-circle, 3-section smooth open ribbon, closed 4-section ring, and thicken (#2379)', () => {
  // 1. Mixed topology: square at z=0 to circle at z=35 (classic HVAC duct transition)
  const [ductOut] = evalPart([
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] },
    { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12, plane: { origin: [0, 0, 35], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'duct', kind: 'surface-loft', sections: ['s0', 's1'] },
  ]);
  assert.equal(checkBrep(ductOut.brep, { strict: true }).valid, true);
  assert.equal(ductOut.brep.bodies[0].kind, 'sheet');
  assert.equal(ductOut.brep.faces.length, 4);
  assert.equal(ductOut.surfaceLoft?.closedSections, true);

  // 2. 3-section smooth open airfoil/hull ribbon (open arcs at z=0, 20, 40)
  const [wingOut] = evalPart([
    { id: 's0', kind: 'sketch', profile: 'polygon', closed: false, points: [[-20, 0], [0, 6], [20, 0]] },
    { id: 's1', kind: 'sketch', profile: 'polygon', closed: false, points: [[-16, 2], [0, 10], [16, 2]], plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 's2', kind: 'sketch', profile: 'polygon', closed: false, points: [[-10, 1], [0, 5], [10, 1]], plane: { origin: [0, 0, 40], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'wing', kind: 'surface-loft', sections: ['s0', 's1', 's2'], smooth: true },
  ]);
  assert.equal(checkBrep(wingOut.brep, { strict: true }).valid, true);
  assert.equal(wingOut.brep.bodies[0].kind, 'sheet');
  assert.equal(wingOut.brep.faces.length, 1);
  assert.equal(wingOut.surfaceLoft?.closedSections, false);
  assert.equal(wingOut.surfaceLoft?.smooth, true);

  // 3. Closed periodic loft through 4 open circles arranged around a torus loop (radius 30, tube radius 8)
  const ringPlanes = [0, 90, 180, 270].map((deg, idx) => {
    const th = (deg * Math.PI) / 180;
    const c = Math.cos(th), s = Math.sin(th);
    return {
      id: `r${idx}`,
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 8,
      plane: { origin: [30 * c, 30 * s, 0], normal: [-s, c, 0], xAxis: [c, s, 0] },
    };
  });
  const [ringOut] = evalPart([
    ...ringPlanes,
    { id: 'ring', kind: 'surface-loft', sections: ['r0', 'r1', 'r2', 'r3'], smooth: true, closed: true },
  ]);
  assert.equal(checkBrep(ringOut.brep, { strict: true }).valid, true);
  assert.equal(ringOut.surfaceLoft?.closedLoft, true);

  // 4. Square-to-circle loft composes cleanly with Thicken into a watertight solid duct
  const [thickOut] = evalPart([
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [-18, -18], max: [18, 18] },
    { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12, plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'duct', kind: 'surface-loft', sections: ['s0', 's1'] },
    { id: 'th', kind: 'thicken', target: 'duct', thickness: 2 },
  ]);
  assert.equal(checkBrep(thickOut.brep, { strict: true }).valid, true);
  assert.equal(thickOut.brep.bodies[0].kind, 'solid');
});

test('surface-loft thicken (#5628): smooth rect->circle->rect loft avoids boundary sliver cascade on normal/reverse/both and keeps curvature refusal', () => {
  const rect = (id, w, h, z) => ({ id, kind: 'sketch', plane: { origin: [0, 0, z], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [-w / 2, -h / 2], max: [w / 2, h / 2] });
  const circle = (id, r, z) => ({ id, kind: 'sketch', plane: { origin: [0, 0, z], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: r });
  const vols = {};
  for (const side of ['normal', 'reverse', 'both']) {
    const [out] = evalPart([
      rect('r1', 40, 24, 0),
      circle('c1', 18, 20),
      rect('r2', 40, 24, 40),
      { id: 'loft', kind: 'surface-loft', sections: ['r1', 'c1', 'r2'], smooth: true },
      { id: 'th', kind: 'thicken', target: 'loft', thickness: 1.5, side },
    ]);
    assert.deepEqual(checkBrep(out.brep, { strict: true }).issues, [], `side=${side}`);
    vols[side] = massPropertiesOf(out).volume;
  }
  assert.ok(vols.normal > vols.both && vols.both > vols.reverse, `expected normal > both > reverse: ${JSON.stringify(vols)}`);
  const [thinOut] = evalPart([
    rect('r1', 40, 24, 0),
    circle('c1', 18, 20),
    rect('r2', 40, 24, 40),
    { id: 'loft', kind: 'surface-loft', sections: ['r1', 'c1', 'r2'], smooth: true },
    { id: 'th', kind: 'thicken', target: 'loft', thickness: 0.01, side: 'normal' },
  ]);
  assert.deepEqual(checkBrep(thinOut.brep, { strict: true }).issues, []);
  assert.throws(
    () => evalPart([
      rect('r1', 40, 20, 0),
      circle('c1', 14, 20),
      rect('r2', 40, 20, 40),
      { id: 'loft', kind: 'surface-loft', sections: ['r1', 'c1', 'r2'], smooth: true },
      { id: 'th', kind: 'thicken', target: 'loft', thickness: 1.5, side: 'normal' },
    ]),
    /OFFSET_FOLDS/,
  );
});

test('#6581: closed=true loft and surface-loft refuse tangent-plane, coplanar, and spindle-torus self-intersections with [SELF_INTERSECTION] while preserving valid closed rings', async () => {
  const { tessellateBrep } = await import('../dist/index.js');
  const { weldPositions27 } = await import('../dist/core/spatial-vertex-welder.js');
  const { makeLShapePolygon2D } = await import('./helpers/adversarial-fixtures.mjs');

  const xz = (origin) => ({ origin, normal: [0, 1, 0], xAxis: [1, 0, 0] });
  const yz = (origin) => ({ origin, normal: [1, 0, 0], xAxis: [0, 1, 0] });

  // 1. Exact #6581 tangent-plane repro: both solid loft & surface-loft, smooth & ruled -> [SELF_INTERSECTION]
  const tangentSections = [
    { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 7, plane: xz([0, -45, 22]) },
    { id: 'c1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 9, plane: yz([45, 0, 22]) },
    { id: 'c2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 7, plane: xz([0, 45, 22]) },
    { id: 'c3', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 9, plane: yz([-45, 0, 22]) },
  ];
  const loftRefs = (ids) => ids.map(sketch => ({ sketch }));
  for (const kind of ['loft', 'surface-loft']) {
    for (const smooth of [true, false]) {
      const secs = kind === 'loft' ? loftRefs(['c0', 'c1', 'c2', 'c3']) : ['c0', 'c1', 'c2', 'c3'];
      assert.throws(
        () => evalPart([...tangentSections, { id: 'bad', kind, sections: secs, smooth, closed: true }]),
        /\[SELF_INTERSECTION\]/,
        `expected [SELF_INTERSECTION] for ${kind} smooth=${smooth}`,
      );
    }
  }

  // 2. Coplanar XY sections arranged in a circle -> [SELF_INTERSECTION] on surface-loft & coplanar refusal on loft
  const xyPlane = (origin) => ({ origin, normal: [0, 0, 1], xAxis: [1, 0, 0] });
  const coplanarSketches = [
    { id: 'p0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8, plane: xyPlane([20, 0, 0]) },
    { id: 'p1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8, plane: xyPlane([0, 20, 0]) },
    { id: 'p2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8, plane: xyPlane([-20, 0, 0]) },
    { id: 'p3', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8, plane: xyPlane([0, -20, 0]) },
  ];
  assert.throws(
    () => evalPart([...coplanarSketches, { id: 'coplanar_s', kind: 'surface-loft', sections: ['p0', 'p1', 'p2', 'p3'], smooth: true, closed: true }]),
    /\[SELF_INTERSECTION\]/,
  );
  assert.throws(
    () => evalPart([...coplanarSketches, { id: 'coplanar', kind: 'loft', sections: loftRefs(['p0', 'p1', 'p2', 'p3']), smooth: true, closed: true }]),
    /coplanar|\[SELF_INTERSECTION\]/i,
  );

  // 3. Spindle torus (r=25 > R=20, transverse radial planes -> inner pinch across adjacent section planes) -> refused
  const spindle = [0, 90, 180, 270].map((deg, idx) => {
    const th = (deg * Math.PI) / 180;
    const c = Math.cos(th), s = Math.sin(th);
    return {
      id: `sp${idx}`, kind: 'sketch', profile: 'circle', center: [0, 0], radius: 25,
      plane: { origin: [20 * c, 20 * s, 0], normal: [-s, c, 0], xAxis: [c, s, 0] },
    };
  });
  assert.throws(
    () => evalPart([...spindle, { id: 'spindle_s', kind: 'surface-loft', sections: ['sp0', 'sp1', 'sp2', 'sp3'], smooth: true, closed: true }]),
    /\[SELF_INTERSECTION\]/,
  );
  assert.throws(
    () => evalPart([...spindle, { id: 'spindle_ring', kind: 'loft', sections: loftRefs(['sp0', 'sp1', 'sp2', 'sp3']), smooth: true, closed: true }]),
    /cross or fold|\[SELF_INTERSECTION\]/i,
  );

  // 4. Valid transverse #6581 torus (yz/xz/yz/xz) -> strict watertight manifold solid (~49,762.8 mm3)
  const [validRing] = evalPart([
    { id: 'v0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 7, plane: yz([0, -45, 22]) },
    { id: 'v1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 9, plane: xz([45, 0, 22]) },
    { id: 'v2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 7, plane: yz([0, 45, 22]) },
    { id: 'v3', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 9, plane: xz([-45, 0, 22]) },
    { id: 'ring_ok', kind: 'loft', sections: loftRefs(['v0', 'v1', 'v2', 'v3']), smooth: true, closed: true },
  ]);
  assert.equal(checkBrep(validRing.brep, { strict: true }).valid, true);
  assert.ok(massPropertiesOf(validRing).volume > 45000 && massPropertiesOf(validRing).volume < 55000);
  const mesh = tessellateBrep(validRing.brep);
  const { remap } = weldPositions27(mesh.positions, 1e-4);
  const edgeCounts = new Map();
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const tri = [remap[mesh.indices[t]], remap[mesh.indices[t + 1]], remap[mesh.indices[t + 2]]];
    for (let e = 0; e < 3; e++) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const k = a < b ? `${a}|${b}` : `${b}|${a}`;
      edgeCounts.set(k, (edgeCounts.get(k) ?? 0) + 1);
    }
  }
  assert.equal([...edgeCounts.values()].filter(c => c !== 2).length, 0, 'valid closed ring must be 2-manifold');

  // 5. Valid 3-section non-convex L-section closed loft around ring (R=30, L-section scaled to 10x10)
  const lPts = makeLShapePolygon2D().map(([x, y]) => [x * 0.25 - 5, y * 0.25 - 5]);
  const triRing = [0, 120, 240].map((deg, idx) => {
    const th = (deg * Math.PI) / 180;
    const c = Math.cos(th), s = Math.sin(th);
    return {
      id: `l${idx}`, kind: 'sketch', profile: 'polygon', points: lPts,
      plane: { origin: [30 * c, 30 * s, 0], normal: [-s, c, 0], xAxis: [c, s, 0] },
    };
  });
  const [lRing] = evalPart([...triRing, { id: 'l_ring', kind: 'loft', sections: loftRefs(['l0', 'l1', 'l2']), smooth: true, closed: true }]);
  assert.equal(checkBrep(lRing.brep, { strict: true }).valid, true);
  const lVol = massPropertiesOf(lRing).volume;
  assert.ok(lVol > 3500 && lVol < 6000, `expected 3-section L-ring volume in (3500, 6000), got ${lVol}`);

  // 6. True degenerate 180° fold-back closed surface-loft (coaxial identical-radius sections collapsing to zero volume) -> [SELF_INTERSECTION]
  const degenerateFoldback = [
    { id: 'hp0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, plane: yz([0, 0, 0]) },
    { id: 'hp1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, plane: yz([20, 0, 0]) },
    { id: 'hp2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, plane: yz([40, 0, 0]) },
  ];
  for (const smooth of [true, false]) {
    assert.throws(
      () => evalPart([...degenerateFoldback, { id: 'hp_s', kind: 'surface-loft', sections: ['hp0', 'hp1', 'hp2'], smooth, closed: true }]),
      /\[SELF_INTERSECTION\]/,
      `expected [SELF_INTERSECTION] for zero-volume coaxial fold-back surface-loft smooth=${smooth}`,
    );
  }

  // 7. Non-degenerate coaxial hollow-barrel closed surface-loft (AnTT surface_loft_closed_implies_open_valid) -> valid
  const [hollowBarrel] = evalPart([
    { id: 'hb0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: xyPlane([0, 0, 0]) },
    { id: 'hb1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 14, plane: xyPlane([0, 0, 15]) },
    { id: 'hb2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: xyPlane([0, 0, 30]) },
    { id: 'hb_s', kind: 'surface-loft', sections: ['hb0', 'hb1', 'hb2'], smooth: true, closed: true },
  ]);
  assert.equal(checkBrep(hollowBarrel.brep, { strict: true }).valid, true);

  // 8. Shifted non-collinear parallel-plane closed surface-loft (barocad ring_s: centroids form
  //    a non-degenerate triangle whose Cavalieri signed volume cancels to ~0) -> valid strict sheet
  const { brepSurfaceArea } = await import('../dist/index.js');
  const [ringS] = evalPart([
    { id: 'rs0', kind: 'sketch', profile: 'rectangle', min: [-10, -5], max: [10, 5], plane: xyPlane([0, 0, 0]) },
    { id: 'rs1', kind: 'sketch', profile: 'rectangle', min: [-10, -5], max: [10, 5], plane: xyPlane([0, 15, 15]) },
    { id: 'rs2', kind: 'sketch', profile: 'rectangle', min: [-10, -5], max: [10, 5], plane: xyPlane([0, 0, 30]) },
    { id: 'ring_s', kind: 'surface-loft', sections: ['rs0', 'rs1', 'rs2'], smooth: true, closed: true },
  ]);
  assert.equal(checkBrep(ringS.brep, { strict: true }).valid, true);
  assert.equal(ringS.brep.faces.length, 8);
  const ringSArea = brepSurfaceArea(ringS.brep);
  assert.ok(ringSArea > 3500 && ringSArea < 5000, `expected ring_s surface area in (3500, 5000), got ${ringSArea}`);

  // 9. Tilted off-origin 180° collinear fold-back -> [SELF_INTERSECTION]
  const tiltedPlane = (t) => ({
    origin: [10 + 0.6 * t, -20 + 0.8 * t, 30],
    normal: [0.6, 0.8, 0],
    xAxis: [-0.8, 0.6, 0],
  });
  assert.throws(
    () => evalPart([
      { id: 'tf0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, plane: tiltedPlane(0) },
      { id: 'tf1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, plane: tiltedPlane(20) },
      { id: 'tf2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, plane: tiltedPlane(40) },
      { id: 'tf_s', kind: 'surface-loft', sections: ['tf0', 'tf1', 'tf2'], smooth: true, closed: true },
    ]),
    /\[SELF_INTERSECTION\]/,
  );

  // 10. 4-section V-hairpin out-and-back fold-back (zero 3D centroid loop area + zero volume) -> [SELF_INTERSECTION]
  assert.throws(
    () => evalPart([
      { id: 'vh0', kind: 'sketch', profile: 'rectangle', min: [-10, -5], max: [10, 5], plane: xyPlane([0, 0, 0]) },
      { id: 'vh1', kind: 'sketch', profile: 'rectangle', min: [-10, -5], max: [10, 5], plane: xyPlane([0, 15, 15]) },
      { id: 'vh2', kind: 'sketch', profile: 'rectangle', min: [-10, -5], max: [10, 5], plane: xyPlane([0, 0, 30]) },
      { id: 'vh3', kind: 'sketch', profile: 'rectangle', min: [-10, -5], max: [10, 5], plane: xyPlane([0, 15, 15]) },
      { id: 'vh_s', kind: 'surface-loft', sections: ['vh0', 'vh1', 'vh2', 'vh3'], smooth: true, closed: true },
    ]),
    /\[SELF_INTERSECTION\]/,
  );
});


