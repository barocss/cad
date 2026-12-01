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
  outputOf,
  reevaluate,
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
