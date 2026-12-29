import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBoxBrep,
  createCylinderBrep,
  createExtrudedBrep,
} from '../dist/api/index.js';
import {
  BrepError,
  evaluateCadPart,
  exactDistance as rootExactDistance,
  analyzeBrepTopology as rootAnalyzeBrepTopology,
  filletEdgesResilient,
  transformBrep,
} from '../dist/index.js';
import {
  exactDistance,
  analyzeBrepTopology,
} from '../dist/analysis/index.js';
import { booleanAnalytic } from '../dist/brep/analytic-boolean.js';
import { withCavities } from '../dist/brep/brep-glue.js';
import { brepFromTriangles } from '../dist/mesh/mesh-brep.js';
import {
  makeCwPolygon2D,
  makeHollowTubeSheet,
  makeLShapePolygon2D,
  makeNonFiniteValues,
  makeThroughHolePlate,
  makeTwoDisjointOpenCups,
  makeUShapePolygon2D,
} from './helpers/adversarial-fixtures.mjs';

const move = (brep, x, y, z) => transformBrep(brep, {
  matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  offset: [x, y, z],
});

const polyToLoop = pts => pts.map((p, i) => ({
  kind: 'line',
  start: p,
  end: pts[(i + 1) % pts.length],
}));

function makeRigidTransform(rzRad, rxRad, offset) {
  const ca = Math.cos(rzRad), sa = Math.sin(rzRad);
  const cb = Math.cos(rxRad), sb = Math.sin(rxRad);
  const matrix = [
    ca, -sa * cb, sa * sb,
    sa, ca * cb, -ca * sb,
    0, sb, cb,
  ];
  const mapPoint = p => [
    matrix[0] * p[0] + matrix[1] * p[1] + matrix[2] * p[2] + offset[0],
    matrix[3] * p[0] + matrix[4] * p[1] + matrix[5] * p[2] + offset[1],
    matrix[6] * p[0] + matrix[7] * p[1] + matrix[8] * p[2] + offset[2],
  ];
  return { matrix, offset, mapPoint };
}

test('subpath @barocss/cad/analysis exports match root exports', () => {
  assert.equal(exactDistance, rootExactDistance);
  assert.equal(analyzeBrepTopology, rootAnalyzeBrepTopology);
});

test('exactDistance respects trimmed through-hole boundaries, curved rims, and SE(3) invariance', () => {
  const plate = makeThroughHolePlate();
  const topo = analyzeBrepTopology(plate);
  assert.equal(topo.holes.throughCount, 1);
  const hole = topo.holes.items[0];
  const [hx, hy] = hole.origin;
  const r = hole.radius; // 6 mm, plate z in [0, 8]

  // Point directly above the hole center at z = 13 (5 mm above top face z = 8):
  // Must hit the circular rim edge at hypot(r, 5), NEVER the missing hole plane at z = 8 (5 mm).
  const expectedRimDist = Math.hypot(r, 5);
  const aboveHole = exactDistance(plate, [hx, hy, 13]);
  assert.equal(aboveHole.status, 'complete');
  assert.ok(Math.abs(aboveHole.nearestDistance - expectedRimDist) < 1e-11, `got ${aboveHole.nearestDistance}, expected ${expectedRimDist}`);
  assert.ok(aboveHole.candidates[0].distance > 7.5, 'must not project onto missing hole disk');

  // Point inside the hole axis at z = 4: exact radial distance to bore wall = r, tied across seam halves
  const insideHole = exactDistance(plate, [hx, hy, 4], { targets: 'faces' });
  assert.equal(insideHole.status, 'complete');
  assert.ok(Math.abs(insideHole.nearestDistance - r) < 1e-11);
  assert.equal(insideHole.tieDetected, true);
  assert.ok(insideHole.tiedCandidateIds.length >= 2);

  // Point directly above solid material at [5, 5, 13]: exact perpendicular distance to top face = 5.0 mm
  const overSolid = exactDistance(plate, [5, 5, 13], { targets: 'faces' });
  assert.equal(overSolid.status, 'complete');
  assert.ok(Math.abs(overSolid.nearestDistance - 5) < 1e-12);
  assert.equal(overSolid.tieDetected, false);
  assert.equal(overSolid.candidates[0].closestPoint[2], 8);

  // Non-axis-aligned SE(3) rigid transform must preserve exact distances and topology
  const xf = makeRigidTransform(0.63, -0.41, [13.5, -7.25, 4.1]);
  const tilted = transformBrep(plate, { matrix: xf.matrix, offset: xf.offset });
  const tiltedAbove = exactDistance(tilted, xf.mapPoint([hx, hy, 13]));
  assert.equal(tiltedAbove.status, 'complete');
  assert.ok(Math.abs(tiltedAbove.nearestDistance - expectedRimDist) < 1e-11);
  const tiltedOverSolid = exactDistance(tilted, xf.mapPoint([5, 5, 13]), { targets: 'faces' });
  assert.ok(Math.abs(tiltedOverSolid.nearestDistance - 5) < 1e-11);
});

test('exactDistance respects cylindrical inner-loop cross-holes on both mirror sides and across the periodic seam', () => {
  // Cylinder r=20, h=40 with radial cross-hole r=6 along Y at z=20.
  // Outer cylinder wall is at radius 20; at y = ±25, z = 20 the wall is removed by the cross-hole.
  // Nearest point on the saddle intersection rim is at y = ±sqrt(20^2 - 6^2) = ±sqrt(364) ≈ ±19.078784,
  // with radial offset 6 from Y-axis -> distance from (0, ±25, 20) to rim is:
  // sqrt((25 - sqrt(364))^2 + 6^2) = sqrt(625 - 50*sqrt(364) + 364 + 36) = sqrt(1025 - 50*sqrt(364)) ≈ 8.429346...
  // Note: the bore cylinder itself starts at |y| = sqrt(364) at x=±6 and |y| = 20 at z=20±6,
  // so at z=20±6, x=0, y=±20 the distance from (0, ±25, 20) is exact hypot(5, 6) = sqrt(61) ≈ 7.810249676 mm!
  const cyl = createCylinderBrep(20, 40);
  // Rotate Z-axis cylinder into Y-axis bore: (x, y, z) -> (x, z - 25, 20 - y)
  const yBore = transformBrep(createCylinderBrep(6, 50), {
    matrix: [1, 0, 0, 0, 0, 1, 0, -1, 0],
    offset: [0, -25, 20],
  });
  const crossHoledY = booleanAnalytic(cyl, yBore, 'difference', { id: 'cyl_crosshole_y' });
  const expectedCross = Math.sqrt(61);

  const posY = exactDistance(crossHoledY, [0, 25, 20], { targets: 'faces' });
  const negY = exactDistance(crossHoledY, [0, -25, 20], { targets: 'faces' });
  assert.equal(posY.status, 'complete');
  assert.equal(negY.status, 'complete');
  assert.ok(Math.abs(posY.nearestDistance - expectedCross) < 1e-6, `+Y side got ${posY.nearestDistance}, expected ${expectedCross}`);
  assert.ok(Math.abs(negY.nearestDistance - expectedCross) < 1e-6, `-Y side got ${negY.nearestDistance}, expected ${expectedCross}`);
  assert.ok(Math.abs(posY.nearestDistance - negY.nearestDistance) < 1e-9, 'mirror sides must match symmetrically');

  // Also test X-axis cross-hole straddling the periodic theta=0/pi cylinder seams at [+25, 0, 20] and [-25, 0, 20]
  const xBore = transformBrep(createCylinderBrep(6, 50), {
    matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
    offset: [-25, 0, 20],
  });
  const crossHoledX = booleanAnalytic(cyl, xBore, 'difference', { id: 'cyl_crosshole_x' });
  const posX = exactDistance(crossHoledX, [25, 0, 20], { targets: 'faces' });
  const negX = exactDistance(crossHoledX, [-25, 0, 20], { targets: 'faces' });
  assert.equal(posX.status, 'complete');
  assert.equal(negX.status, 'complete');
  assert.ok(Math.abs(posX.nearestDistance - expectedCross) < 1e-6, `+X seam side got ${posX.nearestDistance}, expected ${expectedCross}`);
  assert.ok(Math.abs(negX.nearestDistance - expectedCross) < 1e-6, `-X seam side got ${negX.nearestDistance}, expected ${expectedCross}`);
});

test('exactDistance does not wrap UV trim on open/non-periodic NURBS surfaces (truncated cone V-wrap & half-cut 180 deg revolve U-wrap)', () => {
  // 1. 360-deg conical frustum revolved around Y (radius 20 at y=0 tapering to radius 10 at y=40),
  //    then truncated to y in [0, 20] by boolean difference with a box covering y in [20, 45].
  //    The conical NURBS surface retains its full v-domain [0, 1] (y in [0, 40]) while its trim covers y in [0, 20].
  //    At [10, 40, 0] (the removed top rim of the original cone, directly above the truncated y=20 cap of radius 15),
  //    the true nearest distance is 20.0 mm (straight down to [10, 20, 0] on the y=20 cap), NOT 0.0 mm via V-wrap!
  const coneFull = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'prof', kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0], [10, 40], [0, 40]] },
      { id: 'rev', kind: 'revolve', sketch: 'prof', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    ],
  }).outputs[0].brep;
  const topCut = move(createBoxBrep(60, 30, 60), -30, 20, -30);
  const coneTrunc = booleanAnalytic(coneFull, topCut, 'difference', { id: 'cone_trunc' });
  const dCone = exactDistance(coneTrunc, [10, 40, 0], { targets: 'faces' });
  assert.equal(dCone.status, 'complete');
  assert.ok(Math.abs(dCone.nearestDistance - 20) < 1e-6, `truncated cone [10,40,0] got ${dCone.nearestDistance}, expected 20.0`);

  // 2. Open 180-deg conical frustum revolved around Y (theta in [0, pi], z <= 0 half-space: x in [-20, 20], z in [-20, 0]),
  //    then cut in half along x = 0 so only one quarter remains (x >= 0) while the NURBS surface retains its full open U-domain!
  //    A point on the removed far U-edge [-15, 20, 0] must report distance 15.0 mm (to the x=0 cut plane at [0, 20, 0]),
  //    NOT ~0 mm via false U-wrap on the open 180-deg revolve!
  const cone180 = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'prof', kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0], [10, 40], [0, 40]] },
      { id: 'rev', kind: 'revolve', sketch: 'prof', axis: { origin: [0, 0], direction: 'y' }, angle: 180 },
    ],
  }).outputs[0].brep;
  const negXCut = move(createBoxBrep(30, 50, 50), -30, -5, -25);
  const coneQuarter = booleanAnalytic(cone180, negXCut, 'difference', { id: 'cone_quarter' });
  const dQuarter = exactDistance(coneQuarter, [-15, 20, 0], { targets: 'faces' });
  assert.equal(dQuarter.status, 'complete');
  assert.ok(Math.abs(dQuarter.nearestDistance - 15) < 1e-6, `quarter 180-deg revolve [-15,20,0] got ${dQuarter.nearestDistance}, expected 15.0`);
});

test('exactDistance handles non-convex U-shape / L-shape notches, CW winding, filleted blends, and facet meshes', () => {
  // U-shape: [0..60] x [0..50] with concave notch x in [10, 50], y in [10, 50], z in [0, 10]
  const uBrep = createExtrudedBrep({ outer: polyToLoop(makeUShapePolygon2D()), height: 10 });
  const uAboveNotch = exactDistance(uBrep, [30, 48, 15], { targets: 'faces' });
  assert.equal(uAboveNotch.status, 'complete');
  const expectedNotchDist = Math.hypot(20, 5);
  assert.ok(Math.abs(uAboveNotch.nearestDistance - expectedNotchDist) < 1e-11);
  assert.equal(uAboveNotch.tieDetected, true, 'equidistant left/right notch walls must tie');

  // L-shape & CW-wound polygon (extruder normalizes winding; exactDistance parity is winding-invariant)
  const lPoly = makeLShapePolygon2D();
  const lBrep = createExtrudedBrep({ outer: polyToLoop(lPoly), height: 10 });
  // L-shape is [0..40]x[0..40] minus cutout x in (10,40], y in (10,40]; point [25, 30, 14] is over empty cutout
  // -> nearest is x=10 wall top edge at [10, 30, 10] with distance hypot(15, 4), NOT missing plane at z=10 (4 mm).
  const lAboveCutout = exactDistance(lBrep, [25, 30, 14], { targets: 'faces' });
  assert.equal(lAboveCutout.status, 'complete');
  const expectedCutoutDist = Math.hypot(15, 4);
  assert.ok(Math.abs(lAboveCutout.nearestDistance - expectedCutoutDist) < 1e-11, `got ${lAboveCutout.nearestDistance}, expected ${expectedCutoutDist}`);

  const cwPoly = makeCwPolygon2D([[0, 0], [20, 0], [20, 20], [0, 20]]);
  const cwBrep = createExtrudedBrep({ outer: polyToLoop(cwPoly), height: 10 });
  const cwTop = exactDistance(cwBrep, [10, 10, 13], { targets: 'faces' });
  assert.equal(cwTop.status, 'complete');
  assert.ok(Math.abs(cwTop.nearestDistance - 3) < 1e-12);

  // Filleted box (30 x 20 x 15, R = 3): distance from corner [30, 20, 15] to R=3 corner sphere = 3*(sqrt(3)-1)
  const box30 = createBoxBrep(30, 20, 15);
  const filleted = filletEdgesResilient(box30, box30.edges.map(e => e.id), 3, { id: 'filleted' }).brep;
  const cornerRes = exactDistance(filleted, [30, 20, 15], { targets: 'faces' });
  assert.equal(cornerRes.status, 'complete');
  const expectedCorner = 3 * (Math.sqrt(3) - 1);
  assert.ok(Math.abs(cornerRes.nearestDistance - expectedCorner) < 1e-10, `got ${cornerRes.nearestDistance}, expected ${expectedCorner}`);

  // Faceted triangle mesh B-rep: unit tetrahedron / box from triangles
  const pos = [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10];
  const idx = [
    0, 2, 1, 0, 3, 2, // z=0
    4, 5, 6, 4, 6, 7, // z=10
    0, 1, 5, 0, 5, 4, // y=0
    2, 3, 7, 2, 7, 6, // y=10
    0, 4, 7, 0, 7, 3, // x=0
    1, 2, 6, 1, 6, 5, // x=10
  ];
  const facetBox = brepFromTriangles(pos, idx, { id: 'facet_box' });
  const facetRes = exactDistance(facetBox, [5, 5, 13], { targets: 'faces' });
  assert.equal(facetRes.status, 'complete');
  assert.ok(Math.abs(facetRes.nearestDistance - 3) < 1e-12);
});

test('exactDistance tie detection, radius/maxCandidates/targets filtering, non-finite guards, and indeterminate reporting', () => {
  const box = createBoxBrep(10, 10, 10);

  // Equidistant center of cube: 6 faces at d = 5, 12 edges at d = sqrt(50)
  const centerFaces = exactDistance(box, [5, 5, 5], { targets: 'faces' });
  assert.equal(centerFaces.status, 'complete');
  assert.ok(Math.abs(centerFaces.nearestDistance - 5) < 1e-12);
  assert.equal(centerFaces.tieDetected, true);
  assert.equal(centerFaces.tiedCandidateIds.length, 6);

  const centerEdges = exactDistance(box, [5, 5, 5], { targets: 'edges' });
  assert.equal(centerEdges.status, 'complete');
  assert.ok(Math.abs(centerEdges.nearestDistance - Math.hypot(5, 5)) < 1e-12);
  assert.equal(centerEdges.tieDetected, true);
  assert.equal(centerEdges.tiedCandidateIds.length, 12);

  // Radius cutoff & maxCandidates
  const emptyWithinRadius = exactDistance(box, [5, 5, 20], { radius: 5 });
  assert.equal(emptyWithinRadius.status, 'complete');
  assert.equal(emptyWithinRadius.nearestDistance, null);
  assert.equal(emptyWithinRadius.candidates.length, 0);
  assert.equal(emptyWithinRadius.tieDetected, false);

  const capped = exactDistance(box, [5, 5, 5], { targets: 'edges', maxCandidates: 3 });
  assert.equal(capped.candidates.length, 3);
  assert.equal(capped.tieDetected, true);

  // Non-finite & invalid inputs must throw typed BrepError('INPUT')
  const nonFiniteOnly = makeNonFiniteValues().filter(v => !Number.isFinite(v));
  const invalidNonNeg = makeNonFiniteValues().filter(v => !Number.isFinite(v) || v < 0);
  for (const bad of nonFiniteOnly) {
    assert.throws(() => exactDistance(box, [bad, 0, 0]), err => err instanceof BrepError && err.code === 'INPUT');
  }
  for (const bad of invalidNonNeg) {
    assert.throws(() => exactDistance(box, [0, 0, 0], { radius: bad }), err => err instanceof BrepError && err.code === 'INPUT');
    assert.throws(() => exactDistance(box, [0, 0, 0], { tieTolerance: bad }), err => err instanceof BrepError && err.code === 'INPUT');
  }
  assert.throws(() => exactDistance(box, [0, 0, 0], { radius: -1 }), err => err instanceof BrepError && err.code === 'INPUT');
  assert.throws(() => exactDistance(box, [0, 0, 0], { maxCandidates: 0 }), err => err instanceof BrepError && err.code === 'INPUT');
  assert.throws(() => exactDistance(box, [0, 0, 0], { targets: 'vertices' }), err => err instanceof BrepError && err.code === 'INPUT');

  // Degenerate / corrupted B-rep geometry must report status: 'indeterminate' cleanly (never silently wrong)
  const corrupted = {
    ...box,
    vertices: box.vertices.map((v, i) => (i === 0 ? { ...v, point: [Number.NaN, 0, 0] } : v)),
  };
  const indet = exactDistance(corrupted, [5, 5, 5]);
  assert.equal(indet.status, 'indeterminate');
  assert.ok(indet.indeterminateReasons.length > 0);
});

test('analyzeBrepTopology computes Euler-Poincare genus, voids, holes, coaxialStacks, blendChains, and cavityPairings', () => {
  // 1. Plain solid box (genus 0, 0 holes, 0 voids, 0 cavities)
  const box = createBoxBrep(10, 10, 10);
  const topoBox = analyzeBrepTopology(box);
  assert.equal(topoBox.solids, 1);
  assert.equal(topoBox.sheets, 0);
  assert.equal(topoBox.shells, 1);
  assert.equal(topoBox.voids, 0);
  assert.equal(topoBox.faces, 6);
  assert.equal(topoBox.edges, 12);
  assert.equal(topoBox.vertices, 8);
  assert.equal(topoBox.innerLoops, 0);
  assert.equal(topoBox.genus, 0);
  assert.equal(topoBox.perSolid.length, 1);
  assert.equal(topoBox.perSolid[0].eulerCharacteristic, 2);
  assert.equal(topoBox.holes.throughCount, 0);
  assert.equal(topoBox.holes.blindCount, 0);
  assert.equal(topoBox.cavityPairings.length, 0);

  // 2. Through-hole plate (genus 1, 1 through hole) + SE(3) invariance
  const plate = makeThroughHolePlate();
  const topoPlate = analyzeBrepTopology(plate);
  assert.equal(topoPlate.solids, 1);
  assert.equal(topoPlate.shells, 1);
  assert.equal(topoPlate.voids, 0);
  assert.equal(topoPlate.genus, 1);
  assert.equal(topoPlate.holes.throughCount, 1);
  assert.equal(topoPlate.holes.blindCount, 0);
  assert.equal(topoPlate.holes.unknownCount, 0);
  assert.ok(Math.abs(topoPlate.holes.items[0].radius - 6) < 1e-6);
  assert.ok(Math.abs(topoPlate.holes.items[0].depth - 8) < 1e-6);

  const xf = makeRigidTransform(0.77, 0.52, [-12, 8, 25]);
  const tiltedPlate = transformBrep(plate, { matrix: xf.matrix, offset: xf.offset });
  const topoTilted = analyzeBrepTopology(tiltedPlate);
  assert.equal(topoTilted.genus, 1);
  assert.equal(topoTilted.holes.throughCount, 1);
  assert.ok(Math.abs(topoTilted.holes.items[0].radius - 6) < 1e-6);

  // 3. Blind-hole block (genus 0, 1 blind hole of radius 5, depth 8)
  const blindBlock = booleanAnalytic(
    createBoxBrep(40, 40, 20),
    move(createCylinderBrep(5, 12), 20, 20, 12),
    'difference',
    { id: 'blind_block' },
  );
  const topoBlind = analyzeBrepTopology(blindBlock);
  assert.equal(topoBlind.genus, 0);
  assert.equal(topoBlind.holes.throughCount, 0);
  assert.equal(topoBlind.holes.blindCount, 1);
  assert.equal(topoBlind.holes.unknownCount, 0);
  assert.ok(Math.abs(topoBlind.holes.items[0].radius - 5) < 1e-6);
  assert.ok(Math.abs(topoBlind.holes.items[0].depth - 8) < 1e-6);

  // 4. Hollow box with internal void (shells=2, voids=1, genus=0, 6 wall_thickness=2, 3 cavity_span=16)
  const hollow = withCavities(
    createBoxBrep(20, 20, 20),
    move(createBoxBrep(16, 16, 16), 2, 2, 2),
    { family: 'shell', id: 'hollow_box' },
  );
  const topoHollow = analyzeBrepTopology(hollow);
  assert.equal(topoHollow.solids, 1);
  assert.equal(topoHollow.shells, 2);
  assert.equal(topoHollow.voids, 1);
  assert.equal(topoHollow.genus, 0);
  const wallPairs = topoHollow.cavityPairings.filter(p => p.kind === 'wall_thickness');
  const spanPairs = topoHollow.cavityPairings.filter(p => p.kind === 'cavity_span');
  assert.equal(wallPairs.length, 6);
  assert.ok(wallPairs.every(p => Math.abs(p.separationMM - 2) < 1e-6));
  assert.equal(spanPairs.length, 3);
  assert.ok(spanPairs.every(p => Math.abs(p.separationMM - 16) < 1e-6));

  // 5. Stepped coaxial shaft (3 coaxial cylinders: r=15, 10, 6 over z=[0, 55]) + SE(3) invariance
  const s1 = createCylinderBrep(15, 20);
  const s2 = move(createCylinderBrep(10, 20), 0, 0, 20);
  const s3 = move(createCylinderBrep(6, 15), 0, 0, 40);
  const shaft = booleanAnalytic(booleanAnalytic(s1, s2, 'union', { id: 's12' }), s3, 'union', { id: 'shaft' });
  const topoShaft = analyzeBrepTopology(shaft);
  assert.equal(topoShaft.genus, 0);
  assert.equal(topoShaft.coaxialStacks.length, 1);
  assert.equal(topoShaft.coaxialStacks[0].featureCount, 3);
  assert.ok(Math.abs(topoShaft.coaxialStacks[0].minRadius - 6) < 1e-6);
  assert.ok(Math.abs(topoShaft.coaxialStacks[0].maxRadius - 15) < 1e-6);
  assert.ok(Math.abs((topoShaft.coaxialStacks[0].axialSpan[1] - topoShaft.coaxialStacks[0].axialSpan[0]) - 55) < 1e-6);

  const tiltedShaft = transformBrep(shaft, { matrix: xf.matrix, offset: xf.offset });
  const topoTiltedShaft = analyzeBrepTopology(tiltedShaft);
  assert.equal(topoTiltedShaft.coaxialStacks.length, 1);
  assert.equal(topoTiltedShaft.coaxialStacks[0].featureCount, 3);

  // 6. Filleted box (closed G1 blend chain with R = 3)
  const box30 = createBoxBrep(30, 20, 15);
  const filleted = filletEdgesResilient(box30, box30.edges.map(e => e.id), 3, { id: 'filleted' }).brep;
  const topoFilleted = analyzeBrepTopology(filleted);
  assert.equal(topoFilleted.genus, 0);
  assert.equal(topoFilleted.blendChains.length, 1);
  assert.equal(topoFilleted.blendChains[0].closedLoop, true);
  assert.ok(Math.abs(topoFilleted.blendChains[0].minRadius - 3) < 1e-6);
  assert.ok(Math.abs(topoFilleted.blendChains[0].maxRadius - 3) < 1e-6);
  assert.ok(topoFilleted.blendChains[0].kinds.includes('cylinder'));

  // 7. Hollow tube sheet (concentric_wall pairing + coaxial stack, sheet genus=null)
  const tube = makeHollowTubeSheet();
  const topoTube = analyzeBrepTopology(tube);
  assert.equal(topoTube.sheets, 1);
  assert.equal(topoTube.shells, 2);
  assert.equal(topoTube.genus, null);
  assert.equal(topoTube.coaxialStacks.length, 1);
  const concPairs = topoTube.cavityPairings.filter(p => p.kind === 'concentric_wall');
  assert.ok(concPairs.length >= 2);
  assert.ok(concPairs.every(p => Math.abs(p.separationMM - 10) < 1e-6));

  // 8. Disjoint open cups & U-shape open cavity span
  const topoCups = analyzeBrepTopology(makeTwoDisjointOpenCups());
  assert.equal(topoCups.solids, 0);
  assert.equal(topoCups.sheets, 1);
  assert.equal(topoCups.shells, 2);
  assert.equal(topoCups.genus, null);

  const uBrep = createExtrudedBrep({ outer: polyToLoop(makeUShapePolygon2D()), height: 10 });
  const topoU = analyzeBrepTopology(uBrep);
  assert.equal(topoU.genus, 0);
  assert.equal(topoU.cavityPairings.length, 1);
  assert.equal(topoU.cavityPairings[0].kind, 'cavity_span');
  assert.ok(Math.abs(topoU.cavityPairings[0].separationMM - 40) < 1e-6);

  // 9. Invalid input guard
  assert.throws(() => analyzeBrepTopology(null), err => err instanceof BrepError && err.code === 'INPUT');
});
