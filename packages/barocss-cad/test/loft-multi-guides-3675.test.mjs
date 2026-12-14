import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BrepError,
  checkBrep,
  evaluateSurface,
  loftSolid,
} from '../dist/index.js';

function circleProfile(r, cx = 0, cy = 0) {
  return [
    { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
    { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: 'ccw' },
  ];
}

/** Exact 90° rational quadratic NURBS circular arc in the radial-Z plane at azimuth `theta`. */
function rational90DegArcGuide(theta, rBase, rArc) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  // Arc centered at radial distance rBase, z = rArc, sweeping from z=0 (r = rBase + rArc) to z=rArc (r = rBase)
  // No: to rise monotonically in z from z=0 to z=rArc with radius shrinking from (rBase + rArc) -> rBase:
  // Center at (rBase, z=0)? Let's place center at radial distance rBase, z=0:
  //   angle phi in [0, pi/2]: r(phi) = rBase + rArc * cos(phi), z(phi) = rArc * sin(phi)
  //   P0 (phi=0):   r = rBase + rArc, z = 0
  //   P1 (tangent): r = rBase + rArc, z = rArc   (weight = SQRT1_2)
  //   P2 (phi=pi/2):r = rBase,        z = rArc
  // Exact midpoint (phi=pi/4): r = rBase + rArc * cos(pi/4), z = rArc * sin(pi/4)!
  const r0 = rBase + rArc;
  const r2 = rBase;
  return {
    kind: 'nurbs',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [
      [r0 * c, r0 * s, 0],
      [r0 * c, r0 * s, rArc],
      [r2 * c, r2 * s, rArc],
    ],
    weights: [1, Math.SQRT1_2, 1],
  };
}

test('#3675 (1): rational 90-deg NURBS circular-arc 3-guide loft preserves weights and passes exact mid-section', () => {
  const rBase = 10;
  const rArc = 20;
  const zMid = rArc * Math.SQRT1_2;
  const rMidExact = rBase + rArc * Math.SQRT1_2; // 24.1421 mm (polynomial weight=1 parabola would give 25.0 mm -> 0.86mm error!)

  const angles = [0, (2 * Math.PI) / 3, (4 * Math.PI) / 3];
  const guides = angles.map(th => rational90DegArcGuide(th, rBase, rArc));

  const res = loftSolid({
    id: 'rational_3guide_loft',
    name: 'rational_3guide_loft',
    sections: [
      { profile: circleProfile(rBase + rArc), z: 0 },
      { profile: circleProfile(rMidExact), z: zMid },
      { profile: circleProfile(rBase), z: rArc },
    ],
    guides,
  });

  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `strict check failed: ${chk.issues.join('; ')}`);
  assert.ok(res.mass(1).volume > 0);

  // Sample the side wall surface at v corresponding to zMid and verify radius matches exact circular arc (not parabola!)
  const wall = res.brep.faces.find(f => f.id.endsWith('_side0'));
  assert.ok(wall);
  const vMid = zMid / rArc;
  const pSample = evaluateSurface(wall.surface, 0, vMid);
  const rMeasured = Math.hypot(pSample[0], pSample[1]);
  assert.ok(
    Math.abs(rMeasured - rMidExact) < 0.08,
    `expected rational arc radius ~${rMidExact.toFixed(3)} mm at z=${zMid.toFixed(2)}, got ${rMeasured.toFixed(3)} mm`,
  );

  // Invalid weights (non-positive or mismatched length) must be refused with BrepError('INPUT')
  assert.throws(
    () =>
      loftSolid({
        id: 'bad_weights',
        name: 'bad_weights',
        sections: [
          { profile: circleProfile(rBase + rArc), z: 0 },
          { profile: circleProfile(rBase), z: rArc },
        ],
        guides: [
          { ...guides[0], weights: [1, 0, 1] },
          guides[1],
          guides[2],
        ],
      }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
});

test('#3675 (2): twisted/phase-drifting 3-guide loft tracks per-section rail phase with zero top distortion & strict manifold B-Rep', () => {
  const r0 = 20;
  const r1 = 14;
  const H = 30;
  const twistRad = Math.PI / 4; // 45-deg twist between bottom & top sections

  // 3 helical cubic-bezier guide rails sweeping by +45 deg from z=0 to z=H
  const baseAngles = [0, (2 * Math.PI) / 3, (4 * Math.PI) / 3];
  const guides = baseAngles.map(th0 => {
    const ptAt = frac => {
      const th = th0 + twistRad * frac;
      const r = r0 + (r1 - r0) * frac;
      return [r * Math.cos(th), r * Math.sin(th), H * frac];
    };
    return {
      kind: 'cubic-bezier',
      controlPoints: [ptAt(0), ptAt(1 / 3), ptAt(2 / 3), ptAt(1)],
    };
  });

  const res = loftSolid({
    id: 'twisted_3guide_loft',
    name: 'twisted_3guide_loft',
    sections: [
      { profile: circleProfile(r0), z: 0 },
      { profile: circleProfile(r1), z: H },
    ],
    guides,
  });

  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `twisted 3-guide loft failed strict check: ${chk.issues.join('; ')}`);

  // Top boundary iso-curve (v=1) must stay strictly circular at radius r1 = 14 mm (zero Δ distortion!)
  const wall = res.brep.faces.find(f => f.id.endsWith('_side0'));
  assert.ok(wall);
  let maxTopRadialErr = 0;
  for (let i = 0; i < 36; i++) {
    const p = evaluateSurface(wall.surface, i / 36, 1);
    const err = Math.abs(Math.hypot(p[0], p[1]) - r1);
    if (err > maxTopRadialErr) maxTopRadialErr = err;
  }
  assert.ok(
    maxTopRadialErr < 0.05,
    `top section radial distortion too large under 45-deg rail twist: maxErr=${maxTopRadialErr.toFixed(4)} mm`,
  );

  // Volume of a 45-deg helical-guided loft lies strictly between the pinched ruled hyperboloid
  // (pi*H/3*(r0^2 + r1^2 + r0*r1*cos(twist))) and the untwisted circular frustum (cos=1).
  const hyperboloidVol = (Math.PI * H * (r0 * r0 + r1 * r1 + r0 * r1 * Math.cos(twistRad))) / 3;
  const exactFrustumVol = (Math.PI * H * (r0 * r0 + r0 * r1 + r1 * r1)) / 3;
  const vol = res.mass(1).volume;
  assert.ok(
    vol > hyperboloidVol * 0.99 && vol < exactFrustumVol * 1.01,
    `expected volume between hyperboloid (${hyperboloidVol.toFixed(1)}) and frustum (${exactFrustumVol.toFixed(1)}), got ${vol.toFixed(1)}`,
  );

  // Also verify mid-height (v=0.5) matches rail 0's exact cubic Bézier point at t=0.5 (all 3 coordinates!)
  const pMid0 = evaluateSurface(wall.surface, 0, 0.5);
  const cp0 = guides[0].controlPoints;
  const rail0Mid = [0, 1, 2].map(
    axis => 0.125 * cp0[0][axis] + 0.375 * cp0[1][axis] + 0.375 * cp0[2][axis] + 0.125 * cp0[3][axis],
  );
  const rail0MidErr = Math.hypot(
    pMid0[0] - rail0Mid[0],
    pMid0[1] - rail0Mid[1],
    pMid0[2] - rail0Mid[2],
  );
  assert.ok(
    rail0MidErr < 0.05,
    `expected wall(0, 0.5) to match rail 0 midpoint within 0.05 mm, got ${rail0MidErr.toFixed(4)} mm`,
  );
});

test('#3675 (3): concave far-from-origin offset section computes accurate positive-volume CCW winding', () => {
  // L-shaped concave section translated far from origin (+5000, +5000) to expose un-anchored & partial-pole ccw bugs
  const ox = 5000;
  const oy = 5000;
  const makeL = (s) => [
    { kind: 'line', start: [ox + 0, oy + 0] },
    { kind: 'line', start: [ox + 20 * s, oy + 0] },
    { kind: 'line', start: [ox + 20 * s, oy + 6 * s] },
    { kind: 'line', start: [ox + 6 * s, oy + 6 * s] },
    { kind: 'line', start: [ox + 6 * s, oy + 20 * s] },
    { kind: 'line', start: [ox + 0, oy + 20 * s] },
  ];

  const H = 20;
  const guides = [
    { kind: 'quadratic-bezier', controlPoints: [[ox + 0, oy + 0, 0], [ox + 0, oy + 0, H / 2], [ox + 0, oy + 0, H]] },
    { kind: 'quadratic-bezier', controlPoints: [[ox + 20, oy + 0, 0], [ox + 18, oy + 0, H / 2], [ox + 16, oy + 0, H]] },
    { kind: 'quadratic-bezier', controlPoints: [[ox + 0, oy + 20, 0], [ox + 0, oy + 18, H / 2], [ox + 0, oy + 16, H]] },
  ];

  const res = loftSolid({
    id: 'concave_far_origin_loft',
    name: 'concave_far_origin_loft',
    sections: [
      { profile: makeL(1.0), z: 0 },
      { profile: makeL(0.8), z: H },
    ],
    guides,
  });

  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `concave far-origin loft failed strict check: ${chk.issues.join('; ')}`);
  const vol = res.mass(1).volume;
  assert.ok(vol > 2000, `expected positive outward solid volume > 2000 mm^3, got ${vol}`);
});

test('#3675 (4): 5-section multi-guide loft with hoisted base V-curves stays fast and passes strict B-Rep check', () => {
  const H = 40;
  const angles = [0, (2 * Math.PI) / 3, (4 * Math.PI) / 3];
  const linearGuides = angles.map(th => {
    const c = Math.cos(th);
    const s = Math.sin(th);
    return {
      kind: 'cubic-bezier',
      controlPoints: [
        [15 * c, 15 * s, 0],
        [19 * c, 19 * s, H / 3],
        [19 * c, 19 * s, (2 * H) / 3],
        [15 * c, 15 * s, H],
      ],
    };
  });
  const rAtCubic = (t) => {
    const u = 1 - t;
    return u * u * u * 15 + 3 * u * u * t * 19 + 3 * u * t * t * 19 + t * t * t * 15;
  };
  const matchedSections = [0, 0.25, 0.5, 0.75, 1].map(t => ({
    profile: circleProfile(rAtCubic(t)),
    z: H * t,
  }));

  const t0 = performance.now();
  const res = loftSolid({
    id: 'multi_section_5_hoisted',
    name: 'multi_section_5_hoisted',
    sections: matchedSections,
    guides: linearGuides,
  });
  const elapsedMs = performance.now() - t0;

  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `5-section loft failed strict check: ${chk.issues.join('; ')}`);
  assert.ok(res.mass(1).volume > 30000);
  assert.ok(elapsedMs < 2000, `5-section hoisted loft took too long: ${elapsedMs.toFixed(1)}ms`);
});
