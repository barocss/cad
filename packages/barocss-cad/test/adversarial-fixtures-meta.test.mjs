import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  capSurfaceSheet,
  checkBrep,
} from '../dist/index.js';
import {
  SpatialVertexIndex27,
  weldPoints27,
} from '../dist/core/spatial-vertex-welder.js';
import {
  makeCwPolygon2D,
  makeHalfCellShift,
  makeHollowTubeSheet,
  makeLShapePolygon2D,
  makeNonFiniteValues,
  makeSlenderRect2D,
  makeThroughHolePlate,
  makeTwoDisjointOpenCups,
  makeUShapePolygon2D,
  polygonAreaCentroid2D,
  signedPolygonArea2D,
} from './helpers/adversarial-fixtures.mjs';

/** Strict 2D ray-casting point-in-polygon check (returns false for strictly exterior points). */
function pointStrictlyInsidePolygon2D(pt, poly) {
  let inside = false;
  const [px, py] = pt;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersects = (yi > py) !== (yj > py)
      && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Proper 2D open segment intersection check (excluding shared endpoints). */
function properSegmentsCross2D(a, b, c, d) {
  const orient = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return (o1 * o2 < -1e-9) && (o3 * o4 < -1e-9);
}

/** Returns true iff `pt` is strictly inside `poly` and sees every polygon vertex without crossing an edge. */
function pointInStarKernel2D(pt, poly) {
  if (!pointStrictlyInsidePolygon2D(pt, poly)) return false;
  for (let vIdx = 0; vIdx < poly.length; vIdx++) {
    const target = poly[vIdx];
    const mid = [(pt[0] + target[0]) * 0.5, (pt[1] + target[1]) * 0.5];
    if (!pointStrictlyInsidePolygon2D(mid, poly)) return false;
    for (let eIdx = 0; eIdx < poly.length; eIdx++) {
      const nextIdx = (eIdx + 1) % poly.length;
      if (eIdx === vIdx || nextIdx === vIdx) continue;
      if (properSegmentsCross2D(pt, target, poly[eIdx], poly[nextIdx])) {
        return false;
      }
    }
  }
  return true;
}

test('makeLShapePolygon2D produces a non-convex CCW L-polygon whose area centroid lies strictly outside', () => {
  const lPoly = makeLShapePolygon2D();
  assert.equal(lPoly.length, 6);
  assert.equal(signedPolygonArea2D(lPoly), 700);

  const centroid = polygonAreaCentroid2D(lPoly);
  assert.ok(Math.abs(centroid[0] - 95 / 7) < 1e-12, `got cx=${centroid[0]}`);
  assert.ok(Math.abs(centroid[1] - 95 / 7) < 1e-12, `got cy=${centroid[1]}`);
  assert.ok(centroid[0] > 10 && centroid[1] > 10, 'centroid must fall in the [10, 40]^2 cutout quadrant');
  assert.equal(
    pointStrictlyInsidePolygon2D(centroid, lPoly),
    false,
    `L-shape centroid [${centroid}] must lie outside the L-polygon`,
  );
  assert.equal(pointStrictlyInsidePolygon2D([5, 5], lPoly), true);
});

test('makeUShapePolygon2D produces a non-star-shaped CCW U-channel with an empty star kernel', () => {
  const uPoly = makeUShapePolygon2D();
  assert.equal(uPoly.length, 8);
  assert.equal(signedPolygonArea2D(uPoly), 1400);

  // Exhaustively sample interior grid points across [0, 60] x [0, 50]; zero points may lie in the star kernel.
  let interiorSampleCount = 0;
  for (let x = 1; x < 60; x += 2) {
    for (let y = 1; y < 50; y += 2) {
      const pt = [x, y];
      if (pointStrictlyInsidePolygon2D(pt, uPoly)) {
        interiorSampleCount++;
        assert.equal(
          pointInStarKernel2D(pt, uPoly),
          false,
          `U-shape must have empty star kernel, but [${pt}] saw all vertices`,
        );
      }
    }
  }
  assert.ok(interiorSampleCount > 100, `expected > 100 interior U-shape samples, got ${interiorSampleCount}`);
});

test('makeSlenderRect2D and makeCwPolygon2D enforce >= 10:1 aspect ratio and exact CW signed area reversal', () => {
  const ccw = makeSlenderRect2D(100, 10);
  assert.equal(ccw.length, 4);
  assert.equal(signedPolygonArea2D(ccw), 1000);

  const xs = ccw.map(p => p[0]);
  const ys = ccw.map(p => p[1]);
  const aspect = (Math.max(...xs) - Math.min(...xs)) / (Math.max(...ys) - Math.min(...ys));
  assert.equal(aspect, 10);

  const cw = makeSlenderRect2D(100, 10, { winding: 'cw' });
  assert.equal(signedPolygonArea2D(cw), -1000);

  const lPoly = makeLShapePolygon2D();
  const lSnapshot = structuredClone(lPoly);
  const lCw = makeCwPolygon2D(lPoly);
  assert.deepEqual(lPoly, lSnapshot, 'makeCwPolygon2D must not mutate input');
  assert.equal(signedPolygonArea2D(lCw), -700);
  // Idempotent on already-CW input
  assert.equal(signedPolygonArea2D(makeCwPolygon2D(lCw)), -700);
});

test('makeHollowTubeSheet builds a strict open concentric cylinder sheet that caps to exact pi*(R^2-r^2)*H volume', () => {
  const R = 20;
  const r = 10;
  const H = 50;
  const sheet = makeHollowTubeSheet(R, r, H);
  const check = checkBrep(sheet, { strict: true });
  assert.equal(check.valid, true, `checkBrep failed: ${check.issues.join('; ')}`);
  assert.equal(sheet.bodies[0].kind, 'sheet');
  assert.ok(sheet.shells.every(sh => sh.closed === false));

  // Verify open boundary edges exist (1 coedge per open rim edge)
  const coedgeCountByEdge = new Map();
  for (const ce of sheet.coedges) {
    coedgeCountByEdge.set(ce.edge, (coedgeCountByEdge.get(ce.edge) ?? 0) + 1);
  }
  const openEdgeCount = [...coedgeCountByEdge.values()].filter(c => c === 1).length;
  assert.ok(openEdgeCount >= 4, `expected concentric top/bottom open boundary edges, got ${openEdgeCount}`);

  const capped = capSurfaceSheet({ id: 'meta_tube_cap', brep: sheet, mode: 'solid' });
  assert.equal(checkBrep(capped.brep, { strict: true }).valid, true);
  const expectedVol = Math.PI * (R * R - r * r) * H;
  const actualVol = brepMassProperties(capped.brep, 1).volume;
  assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 1e-3);
});

test('makeThroughHolePlate builds a strict closed solid with 2 non-adjacent inner-hole faces and exact volume', () => {
  const w = 60;
  const d = 40;
  const h = 8;
  const holeR = 6;
  const plate = makeThroughHolePlate(w, d, h, holeR);
  const check = checkBrep(plate, { strict: true });
  assert.equal(check.valid, true, `checkBrep failed: ${check.issues.join('; ')}`);
  assert.equal(plate.bodies[0].kind, 'solid');
  assert.equal(plate.shells.length, 1);
  assert.equal(plate.shells[0].closed, true);

  const innerLoops = plate.loops.filter(l => l.kind === 'inner');
  assert.equal(innerLoops.length, 2, 'top and bottom planar faces must each have 1 inner hole loop');

  const holedFaces = plate.faces.filter(f => f.loops.length === 2);
  assert.equal(holedFaces.length, 2);
  // Verify top and bottom holed faces do not share any edge (non-adjacent)
  const edgesOfFace = face => {
    const out = new Set();
    for (const lid of face.loops) {
      const lp = plate.loops.find(l => l.id === lid);
      for (const cid of lp.coedges) {
        const ce = plate.coedges.find(c => c.id === cid);
        out.add(ce.edge);
      }
    }
    return out;
  };
  const e0 = edgesOfFace(holedFaces[0]);
  const e1 = edgesOfFace(holedFaces[1]);
  for (const eid of e0) {
    assert.equal(e1.has(eid), false, `top and bottom holed faces must be non-adjacent (shared edge ${eid})`);
  }

  const expectedVol = (w * d - Math.PI * holeR * holeR) * h;
  const actualVol = brepMassProperties(plate, 1).volume;
  assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 1e-5);
});

test('makeTwoDisjointOpenCups builds a single B-Rep with 2 disjoint open shells and 10 total faces', () => {
  const cups = makeTwoDisjointOpenCups();
  const check = checkBrep(cups, { strict: true });
  assert.equal(check.valid, true, `checkBrep failed: ${check.issues.join('; ')}`);
  assert.equal(cups.bodies.length, 1);
  assert.equal(cups.bodies[0].kind, 'sheet');
  assert.equal(cups.shells.length, 2);
  assert.ok(cups.shells.every(sh => sh.closed === false && sh.faces.length === 5));
  assert.equal(cups.faces.length, 10);

  const capped = capSurfaceSheet({ id: 'meta_cups_cap', brep: cups, mode: 'solid' });
  assert.equal(checkBrep(capped.brep, { strict: true }).valid, true);
  assert.equal(capped.brep.shells.length, 2);
  assert.ok(Math.abs(brepMassProperties(capped.brep, 1).volume - 2400) < 1e-4);
});

test('makeHalfCellShift exposes single-cell Math.round/Math.floor splitting while SpatialVertexIndex27 welds cleanly', () => {
  const tol = 1e-4;
  const shift = makeHalfCellShift(tol);
  assert.ok(shift.euclideanDistance < tol * 1e-3, `expected distance << tol, got ${shift.euclideanDistance}`);

  // Naive single-cell Math.round key splits roundBoundaryPair into distinct cells (10 vs 11)
  const naiveRoundKey = p => `${Math.round(p[0] / tol)},${Math.round(p[1] / tol)},${Math.round(p[2] / tol)}`;
  assert.notEqual(
    naiveRoundKey(shift.roundBoundaryPair[0]),
    naiveRoundKey(shift.roundBoundaryPair[1]),
    'fixture must straddle the Math.round half-cell boundary',
  );

  // Naive single-cell Math.floor key splits floorBoundaryPair into distinct cells (9 vs 10)
  const naiveFloorKey = p => `${Math.floor(p[0] / tol)},${Math.floor(p[1] / tol)},${Math.floor(p[2] / tol)}`;
  assert.notEqual(
    naiveFloorKey(shift.floorBoundaryPair[0]),
    naiveFloorKey(shift.floorBoundaryPair[1]),
    'fixture must straddle the Math.floor integer-cell boundary',
  );

  // 27-neighbor spatial welder welds both pairs deterministically into 1 vertex each
  const weldedRound = weldPoints27(shift.roundBoundaryPair, tol);
  assert.equal(weldedRound.points.length, 1);
  assert.deepEqual([...weldedRound.remap], [0, 0]);

  const idx27 = new SpatialVertexIndex27(tol);
  assert.equal(idx27.getOrInsertPoint(shift.floorBoundaryPair[0]), 0);
  assert.equal(idx27.getOrInsertPoint(shift.floorBoundaryPair[1]), 0);
  assert.equal(idx27.size, 1);
});

test('makeNonFiniteValues returns frozen sentinel list [NaN, Infinity, -Infinity, 0, -1]', () => {
  const vals = makeNonFiniteValues();
  assert.equal(Object.isFrozen(vals), true);
  assert.equal(vals.length, 5);
  assert.equal(Number.isNaN(vals[0]), true);
  assert.equal(vals[1], Number.POSITIVE_INFINITY);
  assert.equal(vals[2], Number.NEGATIVE_INFINITY);
  assert.equal(vals[3], 0);
  assert.equal(vals[4], -1);
});
