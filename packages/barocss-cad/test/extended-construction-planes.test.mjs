import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CadPartError,
  ConstructionPlaneError,
  checkBrep,
  evaluateCadPart,
  evaluateMidplane,
  evaluatePlaneAtAngle,
  evaluateTangentPlane,
  evaluateThreePointPlane,
  extractAxisLineFromEdge,
  extractCurvedSurfaceCarrier,
  extractPlanarSupport,
  faceGeometry,
  loadCadPart,
  outputOf,
  reevaluate,
  saveCadPart,
} from '../dist/index.js';

const deg = d => (d * Math.PI) / 180;
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len3 = a => Math.hypot(a[0], a[1], a[2]);
const distToPlane = (pt, plane) => Math.abs(dot3(sub3(pt, plane.origin), plane.normal));

function assertOrthonormalPlane(plane, tol = 1e-12) {
  assert.ok(Math.abs(len3(plane.normal) - 1) <= tol, `normal not unit: ${len3(plane.normal)}`);
  assert.ok(Math.abs(len3(plane.xAxis) - 1) <= tol, `xAxis not unit: ${len3(plane.xAxis)}`);
  assert.ok(Math.abs(dot3(plane.normal, plane.xAxis)) <= tol, 'normal not orthogonal to xAxis');
}

function solidBrep(snapshot, id) {
  return outputOf(snapshot, id).brep;
}

const XZ = { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };

test('tangent-plane on cylinder, cone, and sphere: angle, referencePoint, parallelPlane, and flip accuracy <= 1e-6 mm', () => {
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'cSk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
      { id: 'cyl', kind: 'extrude', sketch: 'cSk', height: 40 },
      {
        id: 'coneSk',
        kind: 'sketch',
        profile: 'polygon',
        plane: XZ,
        points: [[0, 0], [20, 0], [10, 30], [0, 30]],
      },
      { id: 'cone', kind: 'revolve', sketch: 'coneSk', axis: { origin: [0, 0], direction: 'y' } },
      {
        id: 'sphSk',
        kind: 'sketch',
        profile: 'loop',
        plane: XZ,
        segments: [
          { kind: 'line', start: [0, 15] },
          { kind: 'arc', start: [0, -15], center: [0, 0], direction: 'ccw' },
        ],
      },
      { id: 'sph', kind: 'revolve', sketch: 'sphSk', axis: { origin: [0, 0], direction: 'y' } },
    ],
  };

  const snap = evaluateCadPart(doc);
  const cylBrep = solidBrep(snap, 'cyl');
  const coneBrep = solidBrep(snap, 'cone');
  const sphBrep = solidBrep(snap, 'sph');

  // Cylinder tangent at 35 deg
  const cylFace = cylBrep.faces.find(f => f.name?.startsWith('cyl.side0'))?.name;
  assert.ok(cylFace);
  const cylCarrier = extractCurvedSurfaceCarrier(cylBrep, [cylFace]);
  assert.equal(cylCarrier.kind, 'cylinder');

  const cylAngle = evaluateTangentPlane(cylCarrier, { angle: deg(35) });
  assertOrthonormalPlane(cylAngle.plane);
  const cylRadial = Math.hypot(cylAngle.contactPoint[0], cylAngle.contactPoint[1]);
  assert.ok(Math.abs(cylRadial - 20) <= 1e-12);
  assert.ok(Math.abs(dot3(cylAngle.plane.normal, cylCarrier.axis)) <= 1e-12);

  // Cylinder tangent through outside point Q = [40, 0, 15]
  const refPt = [40, 0, 15];
  const cylRef1 = evaluateTangentPlane(cylCarrier, { referencePoint: refPt });
  const cylRef2 = evaluateTangentPlane(cylCarrier, { referencePoint: refPt, flip: true });
  assertOrthonormalPlane(cylRef1.plane);
  assertOrthonormalPlane(cylRef2.plane);
  assert.ok(distToPlane(refPt, cylRef1.plane) <= 1e-11);
  assert.ok(distToPlane(refPt, cylRef2.plane) <= 1e-11);
  assert.ok(Math.abs(Math.hypot(cylRef1.contactPoint[0], cylRef1.contactPoint[1]) - 20) <= 1e-12);
  assert.ok(Math.abs(Math.hypot(cylRef2.contactPoint[0], cylRef2.contactPoint[1]) - 20) <= 1e-12);
  assert.ok(dot3(cylRef1.plane.normal, cylRef2.plane.normal) < 0.9);

  // Cylinder tangent parallel to +Y plane
  const cylPar = evaluateTangentPlane(cylCarrier, { parallelPlane: { origin: [0, 50, 0], normal: [0, 1, 0] } });
  const cylParFlip = evaluateTangentPlane(cylCarrier, { parallelPlane: { origin: [0, 50, 0], normal: [0, 1, 0] }, flip: true });
  assert.ok(Math.abs(dot3(cylPar.plane.normal, [0, 1, 0]) - 1) <= 1e-12);
  assert.ok(Math.abs(cylPar.contactPoint[1] - 20) <= 1e-12);
  assert.ok(Math.abs(dot3(cylParFlip.plane.normal, [0, -1, 0]) - 1) <= 1e-12);
  assert.ok(Math.abs(cylParFlip.contactPoint[1] + 20) <= 1e-12);

  // Cone tangent on slant face
  const coneFace = coneBrep.faces.find(f => f.analytic?.kind === 'cone')?.name;
  assert.ok(coneFace, 'expected revolved cone face');
  const coneCarrier = extractCurvedSurfaceCarrier(coneBrep, [coneFace]);
  assert.equal(coneCarrier.kind, 'cone');

  const conePt = [0, 50, 15];
  const coneRef = evaluateTangentPlane(coneCarrier, { referencePoint: conePt });
  assertOrthonormalPlane(coneRef.plane);
  assert.ok(distToPlane(conePt, coneRef.plane) <= 1e-11);
  const zc = coneRef.contactPoint[2];
  const rExpected = 20 - zc / 3;
  assert.ok(Math.abs(Math.hypot(coneRef.contactPoint[0], coneRef.contactPoint[1]) - rExpected) <= 1e-6);

  // Cone parallelPlane matching its slope angle
  const coneAngle = evaluateTangentPlane(coneCarrier, { angle: deg(60) });
  const conePar = evaluateTangentPlane(coneCarrier, { parallelPlane: coneAngle.plane });
  assert.ok(Math.abs(Math.abs(dot3(conePar.plane.normal, coneAngle.plane.normal)) - 1) <= 1e-12);

  // Sphere tangent at azimuth 45 deg, elevation 30 deg & parallelPlane & point on sphere
  const sphFace = sphBrep.faces.find(f => f.analytic?.kind === 'sphere')?.name;
  assert.ok(sphFace, 'expected revolved sphere face');
  const sphCarrier = extractCurvedSurfaceCarrier(sphBrep, [sphFace]);
  assert.equal(sphCarrier.kind, 'sphere');

  const sphAng = evaluateTangentPlane(sphCarrier, { angle: deg(45), elevation: deg(30) });
  assertOrthonormalPlane(sphAng.plane);
  assert.ok(Math.abs(len3(sub3(sphAng.contactPoint, sphCarrier.center)) - 15) <= 1e-12);
  assert.ok(Math.abs(dot3(sphAng.plane.normal, sub3(sphAng.contactPoint, sphCarrier.center)) / 15 - 1) <= 1e-12);

  const sphPtOn = [0, 0, 15];
  const sphRef = evaluateTangentPlane(sphCarrier, { referencePoint: sphPtOn });
  assert.ok(distToPlane(sphPtOn, sphRef.plane) <= 1e-12);
  assert.ok(Math.abs(dot3(sphRef.plane.normal, [0, 0, 1]) - 1) <= 1e-12);

  const sphPar = evaluateTangentPlane(sphCarrier, { parallelPlane: { origin: [0, 0, 0], normal: [1, 1, 1] } });
  assert.ok(Math.abs(dot3(sphPar.plane.normal, [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)]) - 1) <= 1e-12);
});

test('plane-at-angle, three-point-plane, and midplane geometric accuracy <= 1e-6 mm', () => {
  const axis = { origin: [10, 5, 0], direction: [1, 1, 0] };
  const refPlane = { origin: [10, 5, 0], normal: [0, 0, 1] };
  const angled = evaluatePlaneAtAngle({ axis, angle: deg(37.5), referencePlane: refPlane });
  assertOrthonormalPlane(angled.plane);
  const k = [1 / Math.SQRT2, 1 / Math.SQRT2, 0];
  assert.ok(Math.abs(dot3(angled.plane.normal, k)) <= 1e-12, 'hinge axis must lie on plane');
  assert.ok(distToPlane([10, 5, 0], angled.plane) <= 1e-12);
  assert.ok(distToPlane([20, 15, 0], angled.plane) <= 1e-12);
  const dihedral = Math.acos(Math.min(1, Math.max(-1, dot3(angled.plane.normal, [0, 0, 1]))));
  assert.ok(Math.abs(dihedral - deg(37.5)) <= 1e-12);

  const p0 = [3, -4, 5];
  const p1 = [23, 12, 9];
  const p2 = [-7, 18, 31];
  const tpp = evaluateThreePointPlane({ points: [p0, p1, p2] });
  assertOrthonormalPlane(tpp.plane);
  assert.ok(distToPlane(p0, tpp.plane) <= 1e-12);
  assert.ok(distToPlane(p1, tpp.plane) <= 1e-12);
  assert.ok(distToPlane(p2, tpp.plane) <= 1e-12);

  const midPar = evaluateMidplane({
    a: { origin: [0, 0, 10], normal: [0, 0, -1] },
    b: { origin: [12, -8, 34], normal: [0, 0, 1] },
  });
  assert.equal(midPar.parallel, true);
  assertOrthonormalPlane(midPar.plane);
  assert.ok(Math.abs(midPar.plane.origin[2] - 22) <= 1e-12);
  assert.ok(Math.abs(Math.abs(midPar.plane.normal[2]) - 1) <= 1e-12);

  const pPlaneA = { origin: [10, 5, 0], normal: [0, 0, -1] };
  const pPlaneB = { origin: [5, 0, 5], normal: [Math.SQRT1_2, 0, Math.SQRT1_2] };
  const midAng = evaluateMidplane({ a: pPlaneA, b: pPlaneB });
  assert.equal(midAng.parallel, false);
  assertOrthonormalPlane(midAng.plane);
  const dToA = distToPlane(midAng.plane.origin, pPlaneA);
  const dToB = distToPlane(midAng.plane.origin, pPlaneB);
  assert.ok(Math.abs(dToA - dToB) <= 1e-12, `midplane origin not equidistant: ${dToA} vs ${dToB}`);
  const midAlt = evaluateMidplane({ a: pPlaneA, b: pPlaneB, alternate: true });
  assert.ok(Math.abs(dot3(midAng.plane.normal, midAlt.plane.normal)) <= 1e-12);
});

test('typed degenerate refusals across all 4 construction plane modes', () => {
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'boxSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] },
      { id: 'box', kind: 'extrude', sketch: 'boxSk', height: 15 },
      { id: 'cylSk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
      { id: 'cyl', kind: 'extrude', sketch: 'cylSk', height: 30 },
    ],
  };
  const snap = evaluateCadPart(doc);
  const boxBrep = solidBrep(snap, 'box');
  const cylBrep = solidBrep(snap, 'cyl');
  const boxTop = boxBrep.faces.find(f => f.name === 'box.top')?.name;
  const cylSide = cylBrep.faces.find(f => f.name?.startsWith('cyl.side0'))?.name;
  const cylArcEdge = cylBrep.edges.find(e => e.name?.includes('top'))?.name;
  assert.ok(boxTop && cylSide && cylArcEdge);

  const expectCode = (fn, code) => {
    assert.throws(fn, err => {
      assert.ok(err instanceof CadPartError || err instanceof ConstructionPlaneError);
      assert.equal(err.code, code);
      return true;
    });
  };

  expectCode(() => evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [{ id: 'p', kind: 'three-point-plane', points: [[0, 0, 0], [10, 5, 0], [20, 10, 0]] }],
  }), 'THREE_POINT_PLANE_COLLINEAR');

  expectCode(() => evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [{ id: 'p', kind: 'three-point-plane', points: [[5, 5, 5], [5, 5, 5], [10, 0, 0]] }],
  }), 'THREE_POINT_PLANE_COINCIDENT');

  expectCode(() => evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      ...doc.features.slice(0, 2),
      { id: 'm', kind: 'midplane', a: { target: 'box', faces: [boxTop] }, b: { plane: { origin: [5, 5, 15], normal: [0, 0, 1], xAxis: [1, 0, 0] } } },
    ],
  }), 'MIDPLANE_COINCIDENT');

  expectCode(() => evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      ...doc.features,
      { id: 'm', kind: 'midplane', a: { target: 'box', faces: [boxTop] }, b: { target: 'cyl', faces: [cylSide] } },
    ],
  }), 'MIDPLANE_NOT_PLANAR');

  expectCode(() => evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      ...doc.features,
      { id: 'tp', kind: 'tangent-plane', source: { target: 'box', faces: [boxTop] }, angle: 0 },
    ],
  }), 'TANGENT_PLANE_SURFACE');

  expectCode(() => evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      ...doc.features,
      { id: 'tp', kind: 'tangent-plane', source: { target: 'cyl', faces: [cylSide] }, referencePoint: [3, 4, 10] },
    ],
  }), 'TANGENT_PLANE_NO_SOLUTION');

  expectCode(() => evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      ...doc.features,
      { id: 'tp', kind: 'tangent-plane', source: { target: 'cyl', faces: [cylSide] }, parallelPlane: { plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } } },
    ],
  }), 'TANGENT_PLANE_NOT_PARALLEL');

  expectCode(() => evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      ...doc.features,
      { id: 'pa', kind: 'plane-at-angle', axis: { target: 'cyl', edge: cylArcEdge }, angle: deg(30) },
    ],
  }), 'PLANE_AT_ANGLE_AXIS');

  expectCode(() => evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'pa', kind: 'plane-at-angle', axis: 'z', angle: deg(45), referencePlane: { plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } } },
    ],
  }), 'PLANE_AT_ANGLE_PERPENDICULAR');

  const arcEdgeObj = cylBrep.edges.find(e => e.name === cylArcEdge);
  assert.throws(() => extractAxisLineFromEdge(arcEdgeObj), err => err instanceof ConstructionPlaneError && err.code === 'PLANE_AT_ANGLE_AXIS');
});

test('downstream sketch -> extrude -> hole on cylinder tangent-plane and associativity across all 4 modes', () => {
  const initialDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { CylR: 20, BoxW: 40, TiltRad: deg(30) },
    features: [
      { id: 'cylSk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'CylR' } },
      { id: 'cyl', kind: 'extrude', sketch: 'cylSk', height: 50 },
      { id: 'tp', kind: 'tangent-plane', source: { target: 'cyl', faces: ['cyl.side0'] }, angle: 0 },
      { id: 'bossSk', kind: 'sketch', profile: 'rectangle', planeRef: 'tp', min: [-5, -5], max: [5, 5] },
      { id: 'boss', kind: 'extrude', sketch: 'bossSk', height: 12 },
      { id: 'bossHole', kind: 'hole', target: 'boss', planeRef: 'tp', center: [0, 0], radius: 2, depth: 12 },

      { id: 'boxSk', kind: 'sketch', profile: 'rectangle', min: [50, 0], max: [{ parameter: 'BoxW', offset: 50 }, 20] },
      { id: 'box', kind: 'extrude', sketch: 'boxSk', height: 30 },
      { id: 'mid', kind: 'midplane', a: { target: 'box', faces: ['box.side3'] }, b: { target: 'box', faces: ['box.side1'] } },
      { id: 'midSk', kind: 'sketch', profile: 'rectangle', planeRef: 'mid', min: [-4, -4], max: [4, 4] },
      { id: 'midPlate', kind: 'extrude', sketch: 'midSk', height: 2 },

      { id: 'ang', kind: 'plane-at-angle', axis: 'y', angle: { parameter: 'TiltRad' } },
      { id: 'angSk', kind: 'sketch', profile: 'rectangle', planeRef: 'ang', min: [-4, -4], max: [4, 4] },
      { id: 'angPlate', kind: 'extrude', sketch: 'angSk', height: 2 },

      { id: 'tpp', kind: 'three-point-plane', points: [[50, 0, 30], [{ parameter: 'BoxW', offset: 50 }, 0, 30], [50, 20, 0]] },
      { id: 'tppSk', kind: 'sketch', profile: 'rectangle', planeRef: 'tpp', min: [-4, -4], max: [4, 4] },
      { id: 'tppPlate', kind: 'extrude', sketch: 'tppSk', height: 2 },
    ],
  };

  const snap1 = evaluateCadPart(initialDoc);
  const bossHoleOut1 = outputOf(snap1, 'bossHole');
  assert.equal(checkBrep(bossHoleOut1.brep, { strict: true }).valid, true);
  // Upstream cylinder and box are preserved (non-consuming ref) + extruded plates
  assert.ok(snap1.outputs.some(o => o.id === 'cyl'));
  assert.ok(snap1.outputs.some(o => o.id === 'box'));

  const maxX1 = Math.max(...bossHoleOut1.brep.vertices.map(v => v.point[0]));
  assert.ok(Math.abs(maxX1 - 32) <= 1e-6, `expected boss extent at X=32, got ${maxX1}`);

  const midBase1 = faceGeometry(outputOf(snap1, 'midPlate').brep.faces.find(f => f.name === 'midPlate.bottom'));
  assert.equal(midBase1.kind, 'plane');
  assert.ok(Math.abs(midBase1.o[0] - 70) <= 1e-6, `expected midplane X=70, got ${midBase1.o[0]}`);

  const angTop1 = faceGeometry(outputOf(snap1, 'angPlate').brep.faces.find(f => f.name === 'angPlate.top'));
  assert.equal(angTop1.kind, 'plane');
  assert.ok(Math.abs(Math.abs(angTop1.n[2]) - Math.cos(deg(30))) <= 1e-6);

  const tppBase1 = faceGeometry(outputOf(snap1, 'tppPlate').brep.faces.find(f => f.name === 'tppPlate.bottom'));
  assert.equal(tppBase1.kind, 'plane');
  assert.ok(distToPlane([50, 20, 0], { origin: tppBase1.o, normal: tppBase1.n }) <= 1e-6);

  // Associative re-evaluation: expand CylR=28, BoxW=60, TiltRad=45 deg
  const snap2 = reevaluate(snap1, { parameters: { CylR: 28, BoxW: 60, TiltRad: deg(45) } });
  const maxX2 = Math.max(...outputOf(snap2, 'bossHole').brep.vertices.map(v => v.point[0]));
  assert.ok(Math.abs(maxX2 - 40) <= 1e-6, `expected boss extent updated to X=40, got ${maxX2}`);

  const midBase2 = faceGeometry(outputOf(snap2, 'midPlate').brep.faces.find(f => f.name === 'midPlate.bottom'));
  assert.equal(midBase2.kind, 'plane');
  assert.ok(Math.abs(midBase2.o[0] - 80) <= 1e-6, `expected midplane updated to X=80, got ${midBase2.o[0]}`);

  const angTop2 = faceGeometry(outputOf(snap2, 'angPlate').brep.faces.find(f => f.name === 'angPlate.top'));
  assert.equal(angTop2.kind, 'plane');
  assert.ok(Math.abs(Math.abs(angTop2.n[2]) - Math.cos(deg(45))) <= 1e-6);

  const boxPlanar = extractPlanarSupport(solidBrep(snap1, 'box'), ['box.top']);
  assert.ok(Math.abs(boxPlanar.normal[2] - 1) <= 1e-12);
});

function pointOnPlaneAtXY(plane, x, y) {
  const n = plane.normal;
  const d = dot3(plane.origin, n);
  const z = (d - n[0] * x - n[1] * y) / n[2];
  return [x, y, z];
}

function pointOnPlaneAtYZ(plane, y, z) {
  const n = plane.normal;
  const d = dot3(plane.origin, n);
  const x = (d - n[1] * y - n[2] * z) / n[0];
  return [x, y, z];
}

test('#1272: evaluateMidplane preserves shallow nonparallel tilts (0.0005 deg, 0.001 deg, 0.03 deg, 1e-9 rad) without flattening or cancellation', () => {
  // 1. Exact #1272 reproduction: 6000x3000 plates, A at Z=0, B at [0,0,10] tilted 0.0005 deg around Y
  for (const sign of [-1, 1]) {
    const theta = sign * deg(0.0005);
    const planeA = { origin: [0, 0, 0], normal: [0, 0, 1] };
    const planeB = { origin: [0, 0, 10], normal: [Math.sin(theta), 0, Math.cos(theta)] };
    const mid = evaluateMidplane({ a: planeA, b: planeB });
    assert.equal(mid.parallel, false);
    assertOrthonormalPlane(mid.plane);

    const expectedSlope = -Math.tan(theta / 2);
    const actualSlope = -mid.plane.normal[0] / mid.plane.normal[2];
    assert.ok(Math.abs(actualSlope - expectedSlope) <= 1e-12, `slope mismatch: ${actualSlope} vs ${expectedSlope}`);

    for (const x of [-3000, 0, 3000]) {
      for (const y of [-1500, 0, 1500]) {
        const pt = pointOnPlaneAtXY(mid.plane, x, y);
        const dA = distToPlane(pt, planeA);
        const dB = distToPlane(pt, planeB);
        assert.ok(Math.abs(dA - dB) <= 1e-10, `sign=${sign} x=${x} y=${y}: dA=${dA} != dB=${dB}`);
      }
    }

    const ptLeft = pointOnPlaneAtXY(mid.plane, -3000, 0);
    const ptRight = pointOnPlaneAtXY(mid.plane, 3000, 0);
    // Must not flatten to Z=5: half-angle rise/drop across +-3000 mm is ~0.013090 mm
    assert.ok(Math.abs(ptLeft[2] - 5) > 0.01, `midplane must not flatten at X=-3000 (z=${ptLeft[2]})`);
    assert.ok(Math.abs(ptRight[2] - 5) > 0.01, `midplane must not flatten at X=+3000 (z=${ptRight[2]})`);
    assert.ok(Math.abs(distToPlane(ptLeft, planeA) - distToPlane(ptLeft, planeB)) <= 1e-10);
    assert.ok(Math.abs(distToPlane(ptRight, planeA) - distToPlane(ptRight, planeB)) <= 1e-10);
  }

  // 2. Shared origin Z=0 with 0.0005 deg tilt: intersects along Y axis, MUST NOT throw MIDPLANE_COINCIDENT
  {
    const theta = deg(0.0005);
    const planeA = { origin: [0, 0, 0], normal: [0, 0, 1] };
    const planeB = { origin: [0, 0, 0], normal: [-Math.sin(theta), 0, Math.cos(theta)] };
    const mid = evaluateMidplane({ a: planeA, b: planeB });
    assert.equal(mid.parallel, false);
    assertOrthonormalPlane(mid.plane);
    assert.ok(distToPlane(mid.plane.origin, planeA) <= 1e-12);
    assert.ok(distToPlane(mid.plane.origin, planeB) <= 1e-12);
    for (const x of [-3000, 3000]) {
      const pt = pointOnPlaneAtXY(mid.plane, x, 0);
      assert.ok(Math.abs(distToPlane(pt, planeA) - distToPlane(pt, planeB)) <= 1e-10);
      assert.ok(Math.abs(pt[2] - x * Math.tan(theta / 2)) <= 1e-9);
    }
  }

  // 3. Angular precision controls (0.001 deg, 0.03 deg, 1e-9 rad) with zero 1 - k*k cancellation
  for (const theta of [deg(0.001), deg(0.03), 1e-9]) {
    for (const zSep of [0, 10]) {
      const planeA = { origin: [0, 0, 0], normal: [0, 0, 1] };
      const planeB = { origin: [0, 0, zSep], normal: [Math.sin(theta), 0, Math.cos(theta)] };
      const mid = evaluateMidplane({ a: planeA, b: planeB });
      assert.equal(mid.parallel, false);
      assertOrthonormalPlane(mid.plane, 1e-12);
      assert.ok(
        Math.abs(distToPlane(mid.plane.origin, planeA) - distToPlane(mid.plane.origin, planeB)) <= 1e-11,
        `origin residual too high at theta=${theta}, zSep=${zSep}`,
      );
      for (const x of [-3000, 3000]) {
        const pt = pointOnPlaneAtXY(mid.plane, x, 0);
        assert.ok(
          Math.abs(distToPlane(pt, planeA) - distToPlane(pt, planeB)) <= 1e-10,
          `plate residual too high at theta=${theta}, zSep=${zSep}, x=${x}`,
        );
      }
      // Verify exact normal sin(theta/2) accuracy even at 1e-9 rad
      assert.ok(Math.abs(mid.plane.normal[0] - Math.sin(theta / 2)) <= 1e-14);
    }
  }

  // 4. Reversed normals (n2 = -n1) at shallow angles produce the same bisector plane
  {
    const theta = deg(0.0005);
    const planeA = { origin: [0, 0, 0], normal: [0, 0, 1] };
    const planeB = { origin: [0, 0, 10], normal: [-Math.sin(theta), 0, -Math.cos(theta)] };
    const mid = evaluateMidplane({ a: planeA, b: planeB });
    assert.equal(mid.parallel, false);
    assertOrthonormalPlane(mid.plane);
    for (const x of [-3000, 3000]) {
      const pt = pointOnPlaneAtXY(mid.plane, x, 0);
      assert.ok(Math.abs(distToPlane(pt, planeA) - distToPlane(pt, planeB)) <= 1e-10);
    }
    assert.ok(Math.abs(Math.abs(mid.plane.normal[0]) - Math.sin(theta / 2)) <= 1e-12);
  }

  // 5. Parallel 0 deg / 10 mm control and truly coincident 0 deg / 0 mm refusal
  {
    const parallelMid = evaluateMidplane({
      a: { origin: [0, 0, 0], normal: [0, 0, 1] },
      b: { origin: [120, -45, 10], normal: [0, 0, 1] },
    });
    assert.equal(parallelMid.parallel, true);
    assertOrthonormalPlane(parallelMid.plane);
    assert.ok(Math.abs(parallelMid.plane.origin[2] - 5) <= 1e-12);
    assert.ok(Math.abs(Math.abs(parallelMid.plane.normal[2]) - 1) <= 1e-12);

    assert.throws(() => evaluateMidplane({
      a: { origin: [0, 0, 0], normal: [0, 0, 1] },
      b: { origin: [3000, -1500, 0], normal: [0, 0, -1] },
    }), err => err instanceof ConstructionPlaneError && err.code === 'MIDPLANE_COINCIDENT');

    assert.throws(() => evaluateMidplane({
      a: { origin: [0, 0, 0], normal: [0, 0, 1] },
      b: { origin: [0, 0, 0], normal: [5e-13, 0, 1] },
    }), err => err instanceof ConstructionPlaneError && err.code === 'MIDPLANE_COINCIDENT');
  }

  // 6. Alternate bisector behavior: orthogonal plane for shallow non-parallel, clean refusal for parallel
  {
    const theta = deg(0.0005);
    const planeA = { origin: [0, 0, 0], normal: [0, 0, 1] };
    const planeB = { origin: [0, 0, 0], normal: [Math.sin(theta), 0, Math.cos(theta)] };
    const prim = evaluateMidplane({ a: planeA, b: planeB });
    const alt = evaluateMidplane({ a: planeA, b: planeB, alternate: true });
    assert.equal(alt.parallel, false);
    assertOrthonormalPlane(alt.plane);
    assert.ok(Math.abs(dot3(prim.plane.normal, alt.plane.normal)) <= 1e-12);
    assert.ok(Math.abs(alt.plane.normal[2] - (-Math.sin(theta / 2)) * Math.sign(alt.plane.normal[0])) <= 1e-12
      || Math.abs(Math.abs(alt.plane.normal[2]) - Math.sin(theta / 2)) <= 1e-12);
    const ptZ = pointOnPlaneAtYZ(alt.plane, 0, 1000);
    assert.ok(Math.abs(distToPlane(ptZ, planeA) - distToPlane(ptZ, planeB)) <= 1e-10);

    // Non-zero separation alternate bisector still places origin equidistantly on the intersection plane
    const planeB10 = { origin: [0, 0, 10], normal: [Math.sin(deg(0.001)), 0, Math.cos(deg(0.001))] };
    const prim10 = evaluateMidplane({ a: planeA, b: planeB10 });
    const alt10 = evaluateMidplane({ a: planeA, b: planeB10, alternate: true });
    assert.ok(Math.abs(dot3(prim10.plane.normal, alt10.plane.normal)) <= 1e-12);
    assert.ok(Math.abs(distToPlane(alt10.plane.origin, planeA) - distToPlane(alt10.plane.origin, planeB10)) <= 1e-9);

    // Parallel non-coincident planes have no alternate orthogonal bisector -> clean refusal
    assert.throws(() => evaluateMidplane({
      a: { origin: [0, 0, 0], normal: [0, 0, 1] },
      b: { origin: [0, 0, 10], normal: [0, 0, 1] },
      alternate: true,
    }), err => err instanceof ConstructionPlaneError && err.code === 'INVALID_INPUT');
  }

  // 7. Adjacent box corner faces select the internal separating bisector cleanly
  {
    const side1 = { origin: [90, 10, 15], normal: [1, 0, 0] };
    const top = { origin: [70, 10, 30], normal: [0, 0, 1] };
    const cornerMid = evaluateMidplane({ a: side1, b: top });
    assert.equal(cornerMid.parallel, false);
    assertOrthonormalPlane(cornerMid.plane);
    // Internal bisector x - z = 60 passes through the edge (90, 10, 30) and separates side1 & top
    assert.ok(distToPlane([90, 10, 30], cornerMid.plane) <= 1e-12);
    assert.ok(distToPlane([70, 10, 10], cornerMid.plane) <= 1e-12);
    assert.ok(Math.abs(distToPlane(cornerMid.plane.origin, side1) - distToPlane(cornerMid.plane.origin, top)) <= 1e-12);
  }
});

test('#1272: named-face -> Midplane -> sketch -> extrude preserves 0.0005 deg tilt and re-evaluates upstream angle edits', () => {
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { TiltRad: deg(0.0005), SepZ: 10 },
    features: [
      { id: 'skA', kind: 'sketch', profile: 'rectangle', min: [-3000, -1500], max: [3000, 1500] },
      { id: 'plateA', kind: 'extrude', sketch: 'skA', from: -10, height: 10 },
      {
        id: 'planeB',
        kind: 'plane-at-angle',
        axis: { origin: [0, 0, { parameter: 'SepZ' }], direction: [0, -1, 0] },
        angle: { parameter: 'TiltRad' },
      },
      { id: 'skB', kind: 'sketch', profile: 'rectangle', planeRef: 'planeB', min: [-1500, -3000], max: [1500, 3000] },
      { id: 'plateB', kind: 'extrude', sketch: 'skB', height: 10 },
      { id: 'mid', kind: 'midplane', a: { target: 'plateA', faces: ['plateA.top'] }, b: { target: 'plateB', faces: ['plateB.bottom'] } },
      { id: 'midSk', kind: 'sketch', profile: 'rectangle', planeRef: 'mid', min: [-1500, -3000], max: [1500, 3000] },
      { id: 'midPlate', kind: 'extrude', sketch: 'midSk', height: 2 },
    ],
  };

  const verifyEquidistant = (snap, thetaRad, zSep, faceBName = 'plateB.bottom', faceAName = 'plateA.top') => {
    const outA = outputOf(snap, 'plateA');
    const outB = outputOf(snap, 'plateB');
    const outMid = outputOf(snap, 'midPlate');
    assert.equal(checkBrep(outMid.brep, { strict: true }).valid, true);

    const gA = faceGeometry(outA.brep.faces.find(f => f.name === faceAName));
    const gB = faceGeometry(outB.brep.faces.find(f => f.name === faceBName));
    const gMid = faceGeometry(outMid.brep.faces.find(f => f.name === 'midPlate.bottom'));
    assert.equal(gA.kind, 'plane');
    assert.equal(gB.kind, 'plane');
    assert.equal(gMid.kind, 'plane');

    const plA = { origin: gA.o, normal: gA.n };
    const plB = { origin: gB.o, normal: gB.n };
    const bottomFace = outMid.brep.faces.find(f => f.name === 'midPlate.bottom');
    const bottomLoopIds = new Set(bottomFace.loops);
    const coedgeEdgeIds = new Set(
      outMid.brep.coedges.filter(c => bottomLoopIds.has(c.loop)).map(c => c.edge),
    );
    const vertIds = new Set(
      outMid.brep.edges.filter(e => coedgeEdgeIds.has(e.id)).flatMap(e => e.vertices),
    );
    const corners = outMid.brep.vertices.filter(v => vertIds.has(v.id)).map(v => v.point);
    assert.equal(corners.length, 4);
    for (const pt of corners) {
      if (Math.abs(thetaRad) > 0) {
        assert.ok(Math.abs(pt[0]) > 2900, `expected corner near X=+-3000, got ${pt[0]}`);
      } else {
        assert.ok(Math.abs(pt[0]) > 1400 && Math.abs(pt[1]) > 2900);
      }
      const dA = distToPlane(pt, plA);
      const dB = distToPlane(pt, plB);
      assert.ok(Math.abs(dA - dB) <= 1e-7, `corner ${JSON.stringify(pt)}: dA=${dA} vs dB=${dB}`);
    }
    if (Math.abs(thetaRad) > 0) {
      assert.ok(Math.abs(Math.abs(gMid.n[0]) - Math.sin(Math.abs(thetaRad) / 2)) <= 1e-11);
    } else {
      assert.ok(Math.abs(gMid.o[2] - zSep / 2) <= 1e-10);
    }
  };

  // Initial 0.0005 deg / 10 mm separation (also verify native barocss-cad-part save/load JSON roundtrip)
  const snap0005 = evaluateCadPart(doc);
  verifyEquidistant(snap0005, deg(0.0005), 10);
  const reloaded0005 = loadCadPart(saveCadPart(snap0005));
  verifyEquidistant(reloaded0005, deg(0.0005), 10);

  // Exact #1272 literal reproduction: two 6000x3000x1 mm plates with explicit plane B, named bottom faces, ±3000 mm sketch
  const theta1272 = deg(0.0005);
  const exactReproDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'skA', kind: 'sketch', profile: 'rectangle', min: [-3000, -1500], max: [3000, 1500] },
      { id: 'plateA', kind: 'extrude', sketch: 'skA', height: 1 },
      {
        id: 'skB',
        kind: 'sketch',
        profile: 'rectangle',
        plane: {
          origin: [0, 0, 10],
          normal: [-Math.sin(theta1272), 0, Math.cos(theta1272)],
          xAxis: [Math.cos(theta1272), 0, Math.sin(theta1272)],
        },
        min: [-3000, -1500],
        max: [3000, 1500],
      },
      { id: 'plateB', kind: 'extrude', sketch: 'skB', height: 1 },
      { id: 'mid', kind: 'midplane', a: { target: 'plateA', faces: ['plateA.bottom'] }, b: { target: 'plateB', faces: ['plateB.bottom'] } },
      { id: 'midSk', kind: 'sketch', profile: 'rectangle', planeRef: 'mid', min: [-3000, -3000], max: [3000, 3000] },
      { id: 'midPlate', kind: 'extrude', sketch: 'midSk', height: 1 },
    ],
  };
  const reproSnap = loadCadPart(saveCadPart(evaluateCadPart(exactReproDoc)));
  verifyEquidistant(reproSnap, theta1272, 10, 'plateB.bottom', 'plateA.bottom');

  // Upstream edit -> 0.03 deg / 10 mm
  const snap03 = reevaluate(snap0005, { parameters: { TiltRad: deg(0.03), SepZ: 10 } });
  verifyEquidistant(snap03, deg(0.03), 10);

  // Upstream edit -> 0 deg / 10 mm (parallel control)
  const snap0 = reevaluate(snap03, { parameters: { TiltRad: 0, SepZ: 10 } });
  verifyEquidistant(snap0, 0, 10);

  // Shared origin Z=0 with 0.0005 deg tilt succeeds and bisects cleanly
  const snapShared = reevaluate(snap0, { parameters: { TiltRad: deg(0.0005), SepZ: 0 } });
  verifyEquidistant(snapShared, deg(0.0005), 0);

  // Also verify via rotate feature on a 6000x3000 solid at 0.0005 deg
  const rotDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'skA', kind: 'sketch', profile: 'rectangle', min: [-3000, -1500], max: [3000, 1500] },
      { id: 'plateA', kind: 'extrude', sketch: 'skA', from: -10, height: 10 },
      { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [-3000, -1500], max: [3000, 1500] },
      { id: 'plateBRaw', kind: 'extrude', sketch: 'skB', height: 10 },
      { id: 'plateBRot', kind: 'rotate', target: 'plateBRaw', axis: 'y', angle: 0.0005, pivot: [0, 0, 0] },
      { id: 'plateB', kind: 'translate', target: 'plateBRot', offset: [0, 0, 10] },
      { id: 'mid', kind: 'midplane', a: { target: 'plateA', faces: ['plateA.top'] }, b: { target: 'plateB', faces: ['plateBRaw.bottom'] } },
      { id: 'midSk', kind: 'sketch', profile: 'rectangle', planeRef: 'mid', min: [-1500, -3000], max: [1500, 3000] },
      { id: 'midPlate', kind: 'extrude', sketch: 'midSk', height: 2 },
    ],
  };
  verifyEquidistant(evaluateCadPart(rotDoc), deg(0.0005), 10, 'plateBRaw.bottom');
});
