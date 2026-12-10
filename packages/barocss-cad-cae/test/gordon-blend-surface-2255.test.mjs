import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGordonSurface, buildBlendSurface } from '../src/index.ts';
import { analyzeSurfaceContinuity, evaluateSurface, validateSurface } from '@barocss/cad';

/** Build an exact degree-3 Bezier curve sampling a smooth function z(x, y). */
function makeQuadraticBezierCurve(id, p0, p1, p2) {
  return {
    kind: 'curve',
    id,
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [p0, p1, p2],
    weights: [1, 1, 1],
  };
}

/** Build an exact quadratic Bezier patch z = a*(x - x0)^2 + b*(y - y0)^2 + c*x + d. */
function makeParabolicPatch(id, x0, x1, y0, y1, zFn) {
  // Exact representation of any degree-<=2 polynomial in (x,y) on [x0,x1]x[y0,y1]:
  // For quadratic f(t) on [0,1]: Bezier coeffs are [f(0), 2*f(0.5) - 0.5*(f(0)+f(1)), f(1)].
  const xs = [x0, 0.5 * (x0 + x1), x1];
  const ys = [y0, 0.5 * (y0 + y1), y1];
  const grid = xs.map((x) => ys.map((y) => zFn(x, y)));

  const rowToBezier = (vals) => [vals[0], 2 * vals[1] - 0.5 * (vals[0] + vals[2]), vals[2]];
  // First convert along y (columns), then along x (rows)
  const yBez = grid.map(rowToBezier);
  const cpZ = [0, 1, 2].map((j) => {
    const col = rowToBezier([yBez[0][j], yBez[1][j], yBez[2][j]]);
    return col;
  });

  const controlPoints = [];
  const weights = [];
  for (let i = 0; i < 3; i++) {
    const row = [];
    const wRow = [];
    for (let j = 0; j < 3; j++) {
      row.push([xs[i], ys[j], cpZ[j][i]]);
      wRow.push(1);
    }
    controlPoints.push(row);
    weights.push(wRow);
  }
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 2,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints,
    weights,
  };
}

test('Gordon Transfinite Interpolation Surface (NetworkSrf): exact interpolation of 3x3 curved analytic grid & compatibility guard', () => {
  // Exact quadratic dome+saddle field z(x,y) = -0.01*(x-20)^2 + 0.008*(y-20)^2 + 8 on [0,40]^2
  const zFn = (x, y) => -0.01 * (x - 20) * (x - 20) + 0.008 * (y - 20) * (y - 20) + 8;
  const makeUCurve = (id, yVal) => {
    const z0 = zFn(0, yVal);
    const zm = zFn(20, yVal);
    const z1 = zFn(40, yVal);
    return makeQuadraticBezierCurve(id, [0, yVal, z0], [20, yVal, 2 * zm - 0.5 * (z0 + z1)], [40, yVal, z1]);
  };
  const makeVCurve = (id, xVal) => {
    const z0 = zFn(xVal, 0);
    const zm = zFn(xVal, 20);
    const z1 = zFn(xVal, 40);
    return makeQuadraticBezierCurve(id, [xVal, 0, z0], [xVal, 20, 2 * zm - 0.5 * (z0 + z1)], [xVal, 40, z1]);
  };

  const uCurves = [makeUCurve('u0', 0), makeUCurve('u1', 20), makeUCurve('u2', 40)];
  const vCurves = [makeVCurve('v0', 0), makeVCurve('v1', 20), makeVCurve('v2', 40)];

  const res = buildGordonSurface(uCurves, vCurves, { surfaceId: 'gordon_3x3' });
  assert.doesNotThrow(() => validateSurface(res.surface));
  assert.ok(res.maxIntersectionGapMM < 1e-6, `intersection gap too large: ${res.maxIntersectionGapMM}`);
  assert.ok(res.maxUCurveErrorMM < 1e-4, `U-curve error too large: ${res.maxUCurveErrorMM}`);
  assert.ok(res.maxVCurveErrorMM < 1e-4, `V-curve error too large: ${res.maxVCurveErrorMM}`);

  // Because z(x,y) is quadratic and our Gordon basis is cubic, interior points also match the exact analytic field!
  for (const [u, v] of [[0.25, 0.25], [0.5, 0.5], [0.75, 0.3], [0.2, 0.8]]) {
    const pt = evaluateSurface(res.surface, u, v);
    const expectedZ = zFn(pt[0], pt[1]);
    assert.ok(Math.abs(pt[2] - expectedZ) < 1e-3, `interior point (${u},${v}) z error: got ${pt[2]}, expected ${expectedZ}`);
  }

  // Incompatible curve network (lifted by 5 mm) must throw cleanly
  const badU = makeQuadraticBezierCurve('u_bad', [0, 20, 25], [20, 20, 25], [40, 20, 25]);
  assert.throws(
    () => buildGordonSurface([uCurves[0], badU, uCurves[2]], vCurves, { compatibilityTolMM: 0.2 }),
    /compatibility tolerance/,
  );
});

test('Blend Surface (BlendSrf): G0/G1/G2 continuity between two curved patches verified by Class-A continuity analyzer', () => {
  // Two curved parabolic panels separated by a 20 mm gap in Y:
  // Patch A: x in [0, 40], y in [0, 20], z = 0.015 * (y - 10)^2 + 0.005 * (x - 20)^2
  // Patch B: x in [0, 40], y in [40, 60], z = -0.012 * (y - 50)^2 + 0.005 * (x - 20)^2 + 4
  // Notice both patches have NON-ZERO curvature in both U and V at their seam edges!
  const patchA = makeParabolicPatch(
    'panel_A',
    0, 40, 0, 20,
    (x, y) => 0.015 * (y - 10) * (y - 10) + 0.005 * (x - 20) * (x - 20),
  );
  const patchB = makeParabolicPatch(
    'panel_B',
    0, 40, 40, 60,
    (x, y) => -0.012 * (y - 50) * (y - 50) + 0.005 * (x - 20) * (x - 20) + 4,
  );

  // 1. G0 ruled blend
  const g0 = buildBlendSurface(patchA, 'v1', patchB, 'v0', {
    continuityA: 'G0',
    continuityB: 'G0',
  });
  assert.doesNotThrow(() => validateSurface(g0.surface));
  assert.equal(g0.degreeV, 1);
  assert.ok(g0.maxGapAMM < 1e-4 && g0.maxGapBMM < 1e-4);
  assert.ok(g0.maxAngleADeg > 5, 'G0 blend should have a sharp tangent crease');

  // 2. G1 cubic Hermite blend
  const g1 = buildBlendSurface(patchA, 'v1', patchB, 'v0', {
    continuityA: 'G1',
    continuityB: 'G1',
  });
  assert.doesNotThrow(() => validateSurface(g1.surface));
  assert.equal(g1.degreeV, 3);
  assert.ok(g1.maxGapAMM < 1e-4 && g1.maxGapBMM < 1e-4);
  assert.ok(g1.maxAngleADeg < 0.05, `G1 angle A too large: ${g1.maxAngleADeg}`);
  assert.ok(g1.maxAngleBDeg < 0.05, `G1 angle B too large: ${g1.maxAngleBDeg}`);
  const checkG1A = analyzeSurfaceContinuity(patchA, g1.surface, { edgeA: 'v1', edgeB: 'v0', samples: 9 });
  const checkG1B = analyzeSurfaceContinuity(patchB, g1.surface, { edgeA: 'v0', edgeB: 'v1', samples: 9 });
  assert.ok(checkG1A.achievedOrder === 'G1' || checkG1A.achievedOrder === 'G2' || checkG1A.achievedOrder === 'G3');
  assert.ok(checkG1B.achievedOrder === 'G1' || checkG1B.achievedOrder === 'G2' || checkG1B.achievedOrder === 'G3');

  // 3. G2 quintic Class-A blend (exact tangent + exact cross-boundary normal curvature at BOTH seams!)
  const g2 = buildBlendSurface(patchA, 'v1', patchB, 'v0', {
    continuityA: 'G2',
    continuityB: 'G2',
    bulgeA: 1.0,
    bulgeB: 1.0,
  });
  assert.doesNotThrow(() => validateSurface(g2.surface));
  assert.equal(g2.degreeV, 5);
  assert.ok(g2.maxGapAMM < 1e-4 && g2.maxGapBMM < 1e-4);
  assert.ok(g2.maxAngleADeg < 0.05, `G2 angle A too large: ${g2.maxAngleADeg}`);
  assert.ok(g2.maxAngleBDeg < 0.05, `G2 angle B too large: ${g2.maxAngleBDeg}`);
  assert.ok(g2.maxKappaJumpA < 2e-3, `G2 curvature jump A too large: ${g2.maxKappaJumpA}`);
  assert.ok(g2.maxKappaJumpB < 2e-3, `G2 curvature jump B too large: ${g2.maxKappaJumpB}`);

  // Cross-verify using the kernel's independent Class-A surface continuity analyzer!
  const checkG2A = analyzeSurfaceContinuity(patchA, g2.surface, { edgeA: 'v1', edgeB: 'v0', samples: 9 });
  const checkG2B = analyzeSurfaceContinuity(patchB, g2.surface, { edgeA: 'v0', edgeB: 'v1', samples: 9 });
  assert.ok(
    checkG2A.achievedOrder === 'G2' || checkG2A.achievedOrder === 'G3',
    `expected G2+ on seam A, got ${checkG2A.achievedOrder} (g2=${checkG2A.maxCurvatureDiff})`,
  );
  assert.ok(
    checkG2B.achievedOrder === 'G2' || checkG2B.achievedOrder === 'G3',
    `expected G2+ on seam B, got ${checkG2B.achievedOrder} (g2=${checkG2B.maxCurvatureDiff})`,
  );

  // 4. Bulge factor control preserves exact G2 continuity while sculpting the interior arch!
  const g2Sculpted = buildBlendSurface(patchA, 'v1', patchB, 'v0', {
    continuityA: 'G2',
    continuityB: 'G2',
    bulgeA: 1.5,
    bulgeB: 0.6,
  });
  const ptDefault = evaluateSurface(g2.surface, 0.5, 0.35);
  const ptSculpted = evaluateSurface(g2Sculpted.surface, 0.5, 0.35);
  const shift3D = Math.hypot(
    ptSculpted[0] - ptDefault[0],
    ptSculpted[1] - ptDefault[1],
    ptSculpted[2] - ptDefault[2],
  );
  assert.ok(shift3D > 0.5, `bulge factor must sculpt blend interior (shift=${shift3D})`);
  assert.ok(g2Sculpted.maxAngleADeg < 0.05 && g2Sculpted.maxKappaJumpA < 2e-3);
  assert.ok(g2Sculpted.maxAngleBDeg < 0.05 && g2Sculpted.maxKappaJumpB < 2e-3);
});
