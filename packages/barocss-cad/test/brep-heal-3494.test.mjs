import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  revolveProfile,
  buildBrep,
  lineCurve,
  exportStep,
  importStepWithReport,
  makeExactSphereCapSurface,
  makeExactTorusPatchSurface,
  classifyNurbsAnalyticSurface,
  simplifyAnalyticFaces,
  inspectBrepHealth,
  healBrep,
} from '../dist/index.js';

const D = (features, parameters = {}) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features });
const rectSketch = (id, x0, y0, x1, y1) => ({ id, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] });
const circleSketch = (id, cx, cy, r) => ({ id, kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r });
const extrude = (id, sketch, height, extra = {}) => ({ id, kind: 'extrude', sketch, height, ...extra });

const makeBox = (w, d, h) => evaluateCadPart(D([
  rectSketch('box_sk', 0, 0, w, d),
  extrude('box_ex', 'box_sk', h),
])).outputs[0].brep;

const makeCylinder = (r, h) => evaluateCadPart(D([
  circleSketch('cyl_sk', 0, 0, r),
  extrude('cyl_ex', 'cyl_sk', h),
])).outputs[0].brep;

const makeConeFrustum = (r0, r1, h) => revolveProfile({
  id: 'cone_rev',
  angle: 360,
  axis: { origin: [0, 0], direction: [0, 1] },
  profile: [
    { kind: 'line', start: [0.5, 0], end: [r0, 0] },
    { kind: 'line', start: [r0, 0], end: [r1, h] },
    { kind: 'line', start: [r1, h], end: [0.5, h] },
    { kind: 'line', start: [0.5, h], end: [0.5, 0] },
  ],
});

function stripAnalytics(brep) {
  return {
    ...brep,
    faces: brep.faces.map(f => {
      const { analytic: _dropped, ...rest } = f;
      return rest;
    }),
  };
}

function planeSurfaceFromRect(id, origin, uVec, vVec) {
  const p00 = origin;
  const p10 = [origin[0] + uVec[0], origin[1] + uVec[1], origin[2] + uVec[2]];
  const p01 = [origin[0] + vVec[0], origin[1] + vVec[1], origin[2] + vVec[2]];
  const p11 = [p10[0] + vVec[0], p10[1] + vVec[1], p10[2] + vVec[2]];
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [p00, p01],
      [p10, p11],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

test('#3494: simplifyAnalyticFaces recovers exact plane, cylinder, cone, sphere, and torus descriptors from NURBS', () => {
  // 1. Box (6 planes)
  const rawBox = stripAnalytics(makeBox(20, 10, 5));
  const simBox = simplifyAnalyticFaces(rawBox);
  assert.equal(simBox.simplifiedCount, 6);
  assert.equal(simBox.byKind.plane, 6);
  assert.equal(simBox.remainingNurbsCount, 0);

  // 2. Cylinder (side cylinder face(s) + 2 planar caps + split cylinder detection if split)
  const rawCyl = stripAnalytics(makeCylinder(8, 25));
  const simCyl = simplifyAnalyticFaces(rawCyl);
  assert.ok(simCyl.byKind.cylinder >= 1, `expected >= 1 cylinder face, got ${simCyl.byKind.cylinder}`);
  assert.equal(simCyl.byKind.plane, 2);
  const cylFace = simCyl.brep.faces.find(f => f.analytic?.kind === 'cylinder');
  assert.ok(cylFace && cylFace.analytic.kind === 'cylinder');
  assert.ok(Math.abs(cylFace.analytic.radius - 8) < 1e-3);
  if (simCyl.byKind.cylinder >= 2) {
    assert.ok(simCyl.splitCylinderPairs.length >= 1, 'expected split cylinder pair detection');
  }

  // 3. Cone (revolved frustum)
  const rawCone = stripAnalytics(makeConeFrustum(10, 4, 20));
  const simCone = simplifyAnalyticFaces(rawCone);
  assert.ok(simCone.byKind.cone >= 1, `expected >= 1 cone face, got ${simCone.byKind.cone}`);
  assert.ok(simCone.byKind.plane >= 2);

  // 4. Sphere NURBS surface classification
  const sphereSurface = makeExactSphereCapSurface('sph_s', 12, 15, 75, 90);
  const sphereFit = classifyNurbsAnalyticSurface(sphereSurface, 'forward');
  assert.ok(sphereFit && sphereFit.descriptor.kind === 'sphere', 'expected sphere classification');
  assert.ok(Math.abs(sphereFit.descriptor.radius - 12) < 1e-3);
  assert.ok(sphereFit.maxErrorMM < 1e-4);

  // 5. Torus NURBS surface classification
  const torusSurface = makeExactTorusPatchSurface('tor_s', 15, 4, 90, -45, 45);
  const torusFit = classifyNurbsAnalyticSurface(torusSurface, 'forward');
  assert.ok(torusFit && torusFit.descriptor.kind === 'torus', 'expected torus classification');
  assert.ok(Math.abs(torusFit.descriptor.majorRadius - 15) < 1e-2);
  assert.ok(Math.abs(torusFit.descriptor.minorRadius - 4) < 1e-2);
  assert.ok(torusFit.maxErrorMM < 1e-4);
});

test('#3494: healBrep collapses zero-length edges and removes micro-sliver faces (< 0.01 mm)', () => {
  const brep = buildBrep({
    id: 'sliver_test',
    source: { family: 'step', id: 'sliver_test' },
    vertices: [
      { id: 'v0', point: [0, 0, 0], tolerance: 1e-4 },
      { id: 'v1', point: [10, 0, 0], tolerance: 1e-4 },
      { id: 'v2', point: [10, 10, 0], tolerance: 1e-4 },
      { id: 'v3', point: [0, 10, 0], tolerance: 1e-4 },
      { id: 'v3_dup', point: [0, 10, 1e-7], tolerance: 1e-4 },
      { id: 'v4', point: [10, 10.004, 0], tolerance: 1e-4 },
      { id: 'v5', point: [0, 10.004, 0], tolerance: 1e-4 },
    ],
    edges: [
      { id: 'e0', curve: lineCurve('c0', [0, 0, 0], [10, 0, 0]), vertices: ['v0', 'v1'], tolerance: 1e-4 },
      { id: 'e1', curve: lineCurve('c1', [10, 0, 0], [10, 10, 0]), vertices: ['v1', 'v2'], tolerance: 1e-4 },
      { id: 'e2', curve: lineCurve('c2', [10, 10, 0], [0, 10, 0]), vertices: ['v2', 'v3'], tolerance: 1e-4 },
      { id: 'e_zero', curve: lineCurve('c_zero', [0, 10, 0], [0, 10, 1e-7]), vertices: ['v3', 'v3_dup'], tolerance: 1e-4 },
      { id: 'e3', curve: lineCurve('c3', [0, 10, 1e-7], [0, 0, 0]), vertices: ['v3_dup', 'v0'], tolerance: 1e-4 },
      { id: 'es1', curve: lineCurve('cs1', [10, 10, 0], [10, 10.004, 0]), vertices: ['v2', 'v4'], tolerance: 1e-4 },
      { id: 'es2', curve: lineCurve('cs2', [10, 10.004, 0], [0, 10.004, 0]), vertices: ['v4', 'v5'], tolerance: 1e-4 },
      { id: 'es3', curve: lineCurve('cs3', [0, 10.004, 0], [0, 10, 0]), vertices: ['v5', 'v3'], tolerance: 1e-4 },
    ],
    bodies: [
      {
        id: 'b0',
        kind: 'sheet',
        shells: [
          {
            id: 'sh0',
            closed: false,
            faces: [
              {
                id: 'f_main',
                surface: planeSurfaceFromRect('s_main', [0, 0, 0], [10, 0, 0], [0, 10, 0]),
                sense: 'forward',
                loops: [
                  {
                    kind: 'outer',
                    uses: [
                      { edge: 'e0', sense: 'forward' },
                      { edge: 'e1', sense: 'forward' },
                      { edge: 'e2', sense: 'forward' },
                      { edge: 'e_zero', sense: 'forward' },
                      { edge: 'e3', sense: 'forward' },
                    ],
                  },
                ],
              },
              {
                id: 'f_sliver',
                surface: planeSurfaceFromRect('s_sliver', [0, 10, 0], [10, 0, 0], [0, 0.004, 0]),
                sense: 'forward',
                loops: [
                  {
                    kind: 'outer',
                    uses: [
                      { edge: 'e2', sense: 'reversed' },
                      { edge: 'es1', sense: 'forward' },
                      { edge: 'es2', sense: 'forward' },
                      { edge: 'es3', sense: 'forward' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });

  const before = inspectBrepHealth(brep);
  assert.equal(before.zeroLengthEdgeCount, 1);
  assert.equal(before.microSliverFaceCount, 1);

  const healed = healBrep(brep, { sliverThresholdMM: 0.01, zeroEdgeToleranceMM: 1e-5 });
  assert.deepEqual(healed.collapsedZeroLengthEdges, ['e_zero']);
  assert.deepEqual(healed.removedSliverFaces, ['b0/sh0/f_sliver']);
  assert.equal(healed.after.faceCount, 1);
  assert.equal(healed.after.zeroLengthEdgeCount, 0);
  assert.equal(healed.after.microSliverFaceCount, 0);
  assert.equal(healed.after.analyticFaceCount, 1);
});

test('#3494: healBrep stitches a 0.02 mm open boundary gap into a closed solid with tolerance growth', () => {
  const base = stripAnalytics(makeBox(10, 10, 10));
  const targetEdge = base.edges[0];
  const usesOfEdge = base.coedges.filter(c => c.edge === targetEdge.id);
  assert.equal(usesOfEdge.length, 2);
  const splitCoedge = usesOfEdge[1];

  const v0 = base.vertices.find(v => v.id === targetEdge.vertices[0]);
  const v1 = base.vertices.find(v => v.id === targetEdge.vertices[1]);
  const gapOffset = 0.02;
  const v0Clone = { id: `${v0.id}_gap`, point: [v0.point[0], v0.point[1], v0.point[2] + gapOffset], tolerance: v0.tolerance };
  const v1Clone = { id: `${v1.id}_gap`, point: [v1.point[0], v1.point[1], v1.point[2] + gapOffset], tolerance: v1.tolerance };
  const eClone = {
    id: `${targetEdge.id}_gap`,
    curve: lineCurve(`${targetEdge.id}_gap_c`, v0Clone.point, v1Clone.point),
    vertices: [v0Clone.id, v1Clone.id],
    tolerance: targetEdge.tolerance,
  };

  const brokenBox = {
    ...base,
    bodies: base.bodies.map(b => ({ ...b, kind: 'sheet' })),
    shells: base.shells.map(s => ({ ...s, closed: false })),
    vertices: [...base.vertices, v0Clone, v1Clone],
    edges: [...base.edges, eClone],
    coedges: base.coedges.map(c => (c.id === splitCoedge.id ? { ...c, edge: eClone.id } : c)),
  };

  const healed = healBrep(brokenBox, { stitchToleranceMM: 0.05 });
  assert.equal(healed.before.openBoundaryEdgeCount, 2);
  assert.equal(healed.before.openShellCount, 1);
  assert.equal(healed.stitchedEdgePairs.length, 1);
  assert.ok(healed.stitchedEdgePairs[0].gapMM <= 0.025);
  assert.ok(healed.stitchedEdgePairs[0].newToleranceMM >= 0.02);
  assert.equal(healed.after.openBoundaryEdgeCount, 0);
  assert.equal(healed.after.closedShellCount, 1);
  assert.equal(healed.brep.bodies[0].kind, 'solid');
  const healedEdge = healed.brep.edges.find(e => e.id === healed.stitchedEdgePairs[0].keptEdgeId);
  assert.ok(healedEdge && healedEdge.toleranceGrowth && healedEdge.toleranceGrowth.length >= 1);
});

test('#3494: STEP import with autoHeal: true runs healBrep and returns a valid healReport', () => {
  const solid = makeCylinder(6, 15);
  const stepText = exportStep(solid);
  const imported = importStepWithReport(stepText, { autoHeal: true });
  assert.ok(imported.healReport !== null);
  assert.equal(imported.validation.valid, true);
  assert.equal(imported.healReport.after.valid, true);
  assert.ok(imported.healReport.after.analyticFaceCount >= 2);
});
