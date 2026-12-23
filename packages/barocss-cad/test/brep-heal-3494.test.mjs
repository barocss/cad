import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  revolveProfile,
  buildBrep,
  checkBrep,
  lineCurve,
  exportStep,
  importStepWithReport,
  makeExactSphereCapSurface,
  makeExactTorusPatchSurface,
  classifyNurbsAnalyticSurface,
  simplifyAnalyticFaces,
  inspectBrepHealth,
  healBrep,
  brepMassProperties,
  mergeBreps,
  reverseSurfaceSheet,
  transformBrep,
  unstitchSurfaceSheet,
} from '../dist/index.js';
import { makeThroughHolePlate } from './helpers/adversarial-fixtures.mjs';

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
      const rest = { ...f };
      delete rest.analytic;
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

/** Build an exact 360-degree closed rational quadratic NURBS circle curve on z = zVal centered at (cx, cy). */
function closedCircleCurve(id, cx, cy, zVal, r) {
  const w = Math.SQRT1_2;
  return {
    kind: 'curve',
    id,
    degree: 2,
    knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    controlPoints: [
      [cx + r, cy, zVal],
      [cx + r, cy + r, zVal],
      [cx, cy + r, zVal],
      [cx - r, cy + r, zVal],
      [cx - r, cy, zVal],
      [cx - r, cy - r, zVal],
      [cx, cy - r, zVal],
      [cx + r, cy - r, zVal],
      [cx + r, cy, zVal],
    ],
    weights: [1, w, 1, w, 1, w, 1, w, 1],
  };
}

test('#3662-1: healBrep preserves valid 1-edge closed circular disk cap and inner-loop-first faces', () => {
  // 1a) Single 360-degree circular disk cap (R = 10 mm, area = 314.16 mm^2, 1-edge outer loop).
  const disk = buildBrep({
    id: 'disk_cap',
    source: { family: 'step', id: 'disk_cap' },
    vertices: [{ id: 'v0', point: [10, 0, 0], tolerance: 1e-4 }],
    edges: [{ id: 'e_circ', curve: closedCircleCurve('c_circ', 0, 0, 0, 10), vertices: ['v0', 'v0'], tolerance: 1e-4 }],
    bodies: [{
      id: 'b0',
      kind: 'sheet',
      shells: [{
        id: 'sh0',
        closed: false,
        faces: [{
          id: 'f_disk',
          surface: planeSurfaceFromRect('s_disk', [-12, -12, 0], [24, 0, 0], [0, 24, 0]),
          sense: 'forward',
          loops: [{ kind: 'outer', uses: [{ edge: 'e_circ', sense: 'forward' }] }],
        }],
      }],
    }],
  });

  const diskHealthBefore = inspectBrepHealth(disk);
  assert.equal(diskHealthBefore.microSliverFaceCount, 0, '1-edge circular disk cap must not be flagged as micro-sliver');
  const healedDisk = healBrep(disk, { sliverThresholdMM: 0.01 });
  assert.deepEqual(healedDisk.removedSliverFaces, [], '1-edge circular disk cap must never be deleted as sliver');
  assert.equal(healedDisk.brep.faces.length, 1);
  assert.equal(healedDisk.after.microSliverFaceCount, 0);

  // 1b) Planar plate whose inner 1-edge circular hole loop appears at face.loops[0] BEFORE the outer rectangle loop.
  const innerFirstPlate = buildBrep({
    id: 'inner_first',
    source: { family: 'step', id: 'inner_first' },
    vertices: [
      { id: 'v0', point: [0, 0, 0], tolerance: 1e-4 },
      { id: 'v1', point: [40, 0, 0], tolerance: 1e-4 },
      { id: 'v2', point: [40, 40, 0], tolerance: 1e-4 },
      { id: 'v3', point: [0, 40, 0], tolerance: 1e-4 },
      { id: 'vh', point: [25, 20, 0], tolerance: 1e-4 },
    ],
    edges: [
      { id: 'e0', curve: lineCurve('c0', [0, 0, 0], [40, 0, 0]), vertices: ['v0', 'v1'], tolerance: 1e-4 },
      { id: 'e1', curve: lineCurve('c1', [40, 0, 0], [40, 40, 0]), vertices: ['v1', 'v2'], tolerance: 1e-4 },
      { id: 'e2', curve: lineCurve('c2', [40, 40, 0], [0, 40, 0]), vertices: ['v2', 'v3'], tolerance: 1e-4 },
      { id: 'e3', curve: lineCurve('c3', [0, 40, 0], [0, 0, 0]), vertices: ['v3', 'v0'], tolerance: 1e-4 },
      { id: 'eh', curve: closedCircleCurve('ch', 20, 20, 0, 5), vertices: ['vh', 'vh'], tolerance: 1e-4 },
    ],
    bodies: [{
      id: 'b0',
      kind: 'sheet',
      shells: [{
        id: 'sh0',
        closed: false,
        faces: [{
          id: 'f_plate',
          surface: planeSurfaceFromRect('s_plate', [0, 0, 0], [40, 0, 0], [0, 40, 0]),
          sense: 'forward',
          loops: [
            { kind: 'inner', uses: [{ edge: 'eh', sense: 'reversed' }] },
            {
              kind: 'outer',
              uses: [
                { edge: 'e0', sense: 'forward' },
                { edge: 'e1', sense: 'forward' },
                { edge: 'e2', sense: 'forward' },
                { edge: 'e3', sense: 'forward' },
              ],
            },
          ],
        }],
      }],
    }],
  });

  const healedPlate = healBrep(innerFirstPlate, { sliverThresholdMM: 0.01 });
  assert.deepEqual(healedPlate.removedSliverFaces, [], 'face with inner loop at index 0 must not be deleted');
  assert.equal(healedPlate.brep.faces.length, 1);
  assert.equal(healedPlate.after.microSliverFaceCount, 0);
});

test('#3662-2: stitchOpenBoundaryGapsPass aggregates transitive 3-face corner gaps onto the final vertex root', () => {
  // Three orthogonal open corner faces meeting near origin (0,0,0) with disjoint corner copies:
  //   F_xy at z=0 with corner vA=(0, 0, 0)
  //   F_xz at y=0 with corner vB=(0, 0.015, 0) -> stitches to F_xy (gap 0.015) AND F_yz
  //   F_yz at x=0 with corner vC=(0.018, 0.015, 0) -> transitive merge so vA, vB, vC collapse to one final root!
  // Edge order puts F_yz<->F_xz first (vB merged into vC, gap 0.018) and then F_xy<->F_xz (vC merged into vA)
  // so vC's recorded gap MUST propagate onto final root vA!
  const d1 = 0.018;
  const d2 = 0.015;
  const cornerSheet = buildBrep({
    id: 'corner3',
    source: { family: 'step', id: 'corner3' },
    vertices: [
      // F_yz (x = d1, y in [d2..10], z in [0..10])
      { id: 'vc0', point: [d1, d2, 0], tolerance: 1e-4 },
      { id: 'vc1', point: [d1, 10, 0], tolerance: 1e-4 },
      { id: 'vc2', point: [d1, 10, 10], tolerance: 1e-4 },
      { id: 'vc3', point: [d1, d2, 10], tolerance: 1e-4 },
      // F_xz (y = d2, x in [0..10], z in [0..10])
      { id: 'vb0', point: [0, d2, 0], tolerance: 1e-4 },
      { id: 'vb1', point: [10, d2, 0], tolerance: 1e-4 },
      { id: 'vb2', point: [10, d2, 10], tolerance: 1e-4 },
      { id: 'vb3', point: [0, d2, 10], tolerance: 1e-4 },
      // F_xy (z = 0, x in [0..10], y in [0..10])
      { id: 'va0', point: [0, 0, 0], tolerance: 1e-4 },
      { id: 'va1', point: [10, 0, 0], tolerance: 1e-4 },
      { id: 'va2', point: [10, 10, 0], tolerance: 1e-4 },
      { id: 'va3', point: [0, 10, 0], tolerance: 1e-4 },
    ],
    edges: [
      // Put F_yz-F_xz vertical seam first (vc0->vc3 vs vb0->vb3, gap = d1 = 0.018)
      { id: 'ec3', curve: lineCurve('cc3', [d1, d2, 10], [d1, d2, 0]), vertices: ['vc3', 'vc0'], tolerance: 1e-4 },
      { id: 'ec0', curve: lineCurve('cc0', [d1, d2, 0], [d1, 10, 0]), vertices: ['vc0', 'vc1'], tolerance: 1e-4 },
      { id: 'ec1', curve: lineCurve('cc1', [d1, 10, 0], [d1, 10, 10]), vertices: ['vc1', 'vc2'], tolerance: 1e-4 },
      { id: 'ec2', curve: lineCurve('cc2', [d1, 10, 10], [d1, d2, 10]), vertices: ['vc2', 'vc3'], tolerance: 1e-4 },
      // F_xz edges
      { id: 'eb3', curve: lineCurve('cb3', [0, d2, 10], [0, d2, 0]), vertices: ['vb3', 'vb0'], tolerance: 1e-4 },
      { id: 'eb0', curve: lineCurve('cb0', [0, d2, 0], [10, d2, 0]), vertices: ['vb0', 'vb1'], tolerance: 1e-4 },
      { id: 'eb1', curve: lineCurve('cb1', [10, d2, 0], [10, d2, 10]), vertices: ['vb1', 'vb2'], tolerance: 1e-4 },
      { id: 'eb2', curve: lineCurve('cb2', [10, d2, 10], [0, d2, 10]), vertices: ['vb2', 'vb3'], tolerance: 1e-4 },
      // F_xy edges (va0->va1 stitches to eb0 with gap d2 = 0.015, reparenting vc0 under va0!)
      { id: 'ea0', curve: lineCurve('ca0', [0, 0, 0], [10, 0, 0]), vertices: ['va0', 'va1'], tolerance: 1e-4 },
      { id: 'ea1', curve: lineCurve('ca1', [10, 0, 0], [10, 10, 0]), vertices: ['va1', 'va2'], tolerance: 1e-4 },
      { id: 'ea2', curve: lineCurve('ca2', [10, 10, 0], [0, 10, 0]), vertices: ['va2', 'va3'], tolerance: 1e-4 },
      { id: 'ea3', curve: lineCurve('ca3', [0, 10, 0], [0, 0, 0]), vertices: ['va3', 'va0'], tolerance: 1e-4 },
    ],
    bodies: [{
      id: 'b0',
      kind: 'sheet',
      shells: [{
        id: 'sh0',
        closed: false,
        faces: [
          {
            id: 'f_yz',
            surface: planeSurfaceFromRect('s_yz', [d1, d2, 0], [0, 10 - d2, 0], [0, 0, 10]),
            sense: 'forward',
            loops: [{ kind: 'outer', uses: [
              { edge: 'ec0', sense: 'forward' },
              { edge: 'ec1', sense: 'forward' },
              { edge: 'ec2', sense: 'forward' },
              { edge: 'ec3', sense: 'forward' },
            ] }],
          },
          {
            id: 'f_xz',
            surface: planeSurfaceFromRect('s_xz', [0, d2, 0], [0, 0, 10], [10, 0, 0]),
            sense: 'forward',
            loops: [{ kind: 'outer', uses: [
              { edge: 'eb3', sense: 'reversed' },
              { edge: 'eb2', sense: 'reversed' },
              { edge: 'eb1', sense: 'reversed' },
              { edge: 'eb0', sense: 'reversed' },
            ] }],
          },
          {
            id: 'f_xy',
            surface: planeSurfaceFromRect('s_xy', [0, 0, 0], [10, 0, 0], [0, 10, 0]),
            sense: 'forward',
            loops: [{ kind: 'outer', uses: [
              { edge: 'ea0', sense: 'forward' },
              { edge: 'ea1', sense: 'forward' },
              { edge: 'ea2', sense: 'forward' },
              { edge: 'ea3', sense: 'forward' },
            ] }],
          },
        ],
      }],
    }],
  });

  const healed = healBrep(cornerSheet, { stitchToleranceMM: 0.05 });
  assert.equal(healed.stitchedEdgePairs.length, 3, `expected all 3 corner seams stitched, got ${healed.stitchedEdgePairs.length}`);
  assert.equal(checkBrep(healed.brep).valid, true, `transitive corner stitch failed checkBrep: ${JSON.stringify(healed.checkReport.issues)}`);
  // The single surviving corner vertex near origin must have tolerance covering the full transitive diagonal distance!
  const originVert = healed.brep.vertices.find(v => Math.hypot(v.point[0], v.point[1], v.point[2]) < 0.1);
  assert.ok(originVert, 'expected merged origin corner vertex');
  const fullDiagGap = Math.hypot(d1, d2, 0);
  assert.ok(
    originVert.tolerance >= Math.max(d1, fullDiagGap) * 1.1,
    `merged corner vertex tolerance ${originVert.tolerance} must cover transitive gap ${fullDiagGap}`,
  );
});

test('#3662-3: stitchOpenBoundaryGapsPass flips opposing-orientation face coherently without breaking loop connectivity', () => {
  // Two adjacent coplanar/hinged faces meeting along x = 10 across a 0.015 mm gap,
  // where faceB is wound with OPPOSING orientation (+Z vs -Z) so its shared edge traverses in the SAME direction as faceA!
  const gap = 0.015;
  const opposingSheet = buildBrep({
    id: 'opposing_stitch',
    source: { family: 'step', id: 'opposing_stitch' },
    vertices: [
      { id: 'a0', point: [0, 0, 0], tolerance: 1e-4 },
      { id: 'a1', point: [10, 0, 0], tolerance: 1e-4 },
      { id: 'a2', point: [10, 10, 0], tolerance: 1e-4 },
      { id: 'a3', point: [0, 10, 0], tolerance: 1e-4 },
      { id: 'b0', point: [10 + gap, 0, 0], tolerance: 1e-4 },
      { id: 'b1', point: [20 + gap, 0, 0], tolerance: 1e-4 },
      { id: 'b2', point: [20 + gap, 10, 0], tolerance: 1e-4 },
      { id: 'b3', point: [10 + gap, 10, 0], tolerance: 1e-4 },
    ],
    edges: [
      { id: 'ea0', curve: lineCurve('ca0', [0, 0, 0], [10, 0, 0]), vertices: ['a0', 'a1'], tolerance: 1e-4 },
      { id: 'ea1', curve: lineCurve('ca1', [10, 0, 0], [10, 10, 0]), vertices: ['a1', 'a2'], tolerance: 1e-4 },
      { id: 'ea2', curve: lineCurve('ca2', [10, 10, 0], [0, 10, 0]), vertices: ['a2', 'a3'], tolerance: 1e-4 },
      { id: 'ea3', curve: lineCurve('ca3', [0, 10, 0], [0, 0, 0]), vertices: ['a3', 'a0'], tolerance: 1e-4 },
      // faceB wound CW (normal -Z): edge eb3 goes b0 -> b3 (SAME direction as ea1 a1 -> a2!)
      { id: 'eb3', curve: lineCurve('cb3', [10 + gap, 0, 0], [10 + gap, 10, 0]), vertices: ['b0', 'b3'], tolerance: 1e-4 },
      { id: 'eb2', curve: lineCurve('cb2', [10 + gap, 10, 0], [20 + gap, 10, 0]), vertices: ['b3', 'b2'], tolerance: 1e-4 },
      { id: 'eb1', curve: lineCurve('cb1', [20 + gap, 10, 0], [20 + gap, 0, 0]), vertices: ['b2', 'b1'], tolerance: 1e-4 },
      { id: 'eb0', curve: lineCurve('cb0', [20 + gap, 0, 0], [10 + gap, 0, 0]), vertices: ['b1', 'b0'], tolerance: 1e-4 },
    ],
    bodies: [{
      id: 'b0',
      kind: 'sheet',
      shells: [{
        id: 'sh0',
        closed: false,
        faces: [
          {
            id: 'fA',
            surface: planeSurfaceFromRect('sA', [0, 0, 0], [10, 0, 0], [0, 10, 0]),
            sense: 'forward',
            loops: [{ kind: 'outer', uses: [
              { edge: 'ea0', sense: 'forward' },
              { edge: 'ea1', sense: 'forward' },
              { edge: 'ea2', sense: 'forward' },
              { edge: 'ea3', sense: 'forward' },
            ] }],
          },
          {
            id: 'fB',
            surface: planeSurfaceFromRect('sB', [10 + gap, 0, 0], [10, 0, 0], [0, 10, 0]),
            sense: 'reversed',
            loops: [{ kind: 'outer', uses: [
              { edge: 'eb3', sense: 'forward' },
              { edge: 'eb2', sense: 'forward' },
              { edge: 'eb1', sense: 'forward' },
              { edge: 'eb0', sense: 'forward' },
            ] }],
          },
        ],
      }],
    }],
  });

  const healed = healBrep(opposingSheet, { stitchToleranceMM: 0.05 });
  assert.equal(healed.stitchedEdgePairs.length, 1);
  assert.equal(healed.checkReport.valid, true, `opposing stitch broke loop/checkBrep: ${JSON.stringify(healed.checkReport.issues)}`);
  assert.equal(checkBrep(healed.brep, { strict: true }).valid, true);
  // Shared stitched edge must have 1 forward and 1 reversed coedge!
  const sharedUses = healed.brep.coedges.filter(c => c.edge === healed.stitchedEdgePairs[0].keptEdgeId);
  assert.equal(sharedUses.length, 2);
  assert.notEqual(sharedUses[0].sense, sharedUses[1].sense);
});

test('#5125-1: healBrep coalesces multi-shell/multi-body open quilts (box, cylinder, holed plate, disjoint boxes) into closed solids', () => {
  // 1. 6-face box unstitched -> merged -> stitched
  const box = makeBox(40, 30, 20);
  const unBox = unstitchSurfaceSheet({ brep: box });
  assert.equal(unBox.breps.length, 6);
  const quiltBox = mergeBreps(unBox.breps, 'quilt');
  assert.equal(quiltBox.bodies.length, 6);
  assert.equal(quiltBox.shells.length, 6);
  const healedBox = healBrep(quiltBox, { stitchGaps: true });
  assert.equal(healedBox.after.bodyCount, 1);
  assert.equal(healedBox.after.closedShellCount, 1);
  assert.equal(healedBox.after.openBoundaryEdgeCount, 0);
  assert.equal(healedBox.after.valid, true);
  assert.equal(checkBrep(healedBox.brep, { strict: true }).valid, true, JSON.stringify(checkBrep(healedBox.brep, { strict: true }).issues));
  assert.ok(Math.abs(brepMassProperties(healedBox.brep, 1).volume - 24000) < 1e-3);

  // 2. 4-face cylinder unstitched -> merged -> stitched
  const cyl = makeCylinder(12, 30);
  const unCyl = unstitchSurfaceSheet({ brep: cyl });
  const healedCyl = healBrep(mergeBreps(unCyl.breps, 'cyl_quilt'), { stitchGaps: true });
  assert.equal(healedCyl.after.bodyCount, 1);
  assert.equal(healedCyl.after.closedShellCount, 1);
  assert.equal(healedCyl.after.openBoundaryEdgeCount, 0);
  assert.equal(checkBrep(healedCyl.brep, { strict: true }).valid, true, JSON.stringify(checkBrep(healedCyl.brep, { strict: true }).issues));
  const expectedCylVol = Math.PI * 12 * 12 * 30;
  assert.ok(Math.abs(brepMassProperties(healedCyl.brep, 1).volume - expectedCylVol) / expectedCylVol < 1e-3);

  // 3. Through-hole plate (genus 1, inner loops) unstitched -> merged -> stitched
  const plateBrep = makeThroughHolePlate(60, 40, 10, 8);
  const expectedPlateVol = (60 * 40 - Math.PI * 8 * 8) * 10;
  const unPlate = unstitchSurfaceSheet({ brep: plateBrep });
  const healedPlate = healBrep(mergeBreps(unPlate.breps, 'plate_quilt'), { stitchGaps: true });
  assert.equal(healedPlate.after.bodyCount, 1);
  assert.equal(healedPlate.after.closedShellCount, 1);
  assert.equal(healedPlate.after.openBoundaryEdgeCount, 0);
  assert.equal(checkBrep(healedPlate.brep, { strict: true }).valid, true, JSON.stringify(checkBrep(healedPlate.brep, { strict: true }).issues));
  assert.ok(Math.abs(brepMassProperties(healedPlate.brep, 1).volume - expectedPlateVol) / expectedPlateVol < 1e-3);

  // 4. Two disjoint unstitched boxes MUST coalesce into 2 separate closed shells/bodies (never 1)
  const box2Raw = evaluateCadPart(D([
    rectSketch('box2_sk', 0, 0, 20, 20),
    extrude('box2_ex', 'box2_sk', 20),
  ])).outputs[0].brep;
  const box2 = transformBrep(box2Raw, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [100, 0, 0] });
  const unBox2 = unstitchSurfaceSheet({ brep: box2 });
  const twoQuilts = mergeBreps([...unBox.breps, ...unBox2.breps], 'two_quilts');
  const healedTwo = healBrep(twoQuilts, { stitchGaps: true });
  assert.equal(healedTwo.after.bodyCount, 2);
  assert.equal(healedTwo.after.closedShellCount, 2);
  assert.equal(healedTwo.after.openBoundaryEdgeCount, 0);
  assert.equal(checkBrep(healedTwo.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(healedTwo.brep, 1).volume - (24000 + 8000)) < 1e-2);
});

test('#5125-2: healBrep normalizes inward (-V) newly closed solids to outward (+V) after stitching reversed sheets', () => {
  const box = makeBox(40, 30, 20);
  const un = unstitchSurfaceSheet({ brep: box });
  // Reverse odd-indexed faces (including testing both odd-reversed and all-reversed!)
  const oddReversed = un.breps.map((b, i) => (i % 2 === 1 ? reverseSurfaceSheet({ id: `rev_${i}`, brep: b }).brep : b));
  const mergedOdd = mergeBreps(oddReversed, 'odd_quilt');

  // Case A: Single open shell containing all 6 faces (with odd faces reversed)
  const singleOpen = {
    ...mergedOdd,
    bodies: [{ id: 'single_b', kind: 'sheet', shells: ['single_sh'] }],
    shells: [{ id: 'single_sh', body: 'single_b', faces: mergedOdd.faces.map(f => f.id), closed: false }],
    faces: mergedOdd.faces.map(f => ({ ...f, shell: 'single_sh' })),
  };
  const healedSingle = healBrep(singleOpen, { stitchGaps: true });
  assert.equal(healedSingle.after.bodyCount, 1);
  assert.equal(healedSingle.after.closedShellCount, 1);
  assert.equal(healedSingle.after.openBoundaryEdgeCount, 0);
  assert.equal(checkBrep(healedSingle.brep, { strict: true }).valid, true, JSON.stringify(checkBrep(healedSingle.brep, { strict: true }).issues));
  assert.ok(Math.abs(brepMassProperties(healedSingle.brep, 1).volume - 24000) < 1e-3);

  // Case B: ALL 6 faces reversed -> guarantees stitched orientation is -24000 before sign normalization!
  const allReversed = un.breps.map((b, i) => reverseSurfaceSheet({ id: `allrev_${i}`, brep: b }).brep);
  const healedAllRev = healBrep(mergeBreps(allReversed, 'allrev_quilt'), { stitchGaps: true });
  assert.equal(healedAllRev.after.bodyCount, 1);
  assert.equal(healedAllRev.after.closedShellCount, 1);
  assert.equal(healedAllRev.after.openBoundaryEdgeCount, 0);
  assert.equal(checkBrep(healedAllRev.brep, { strict: true }).valid, true, JSON.stringify(checkBrep(healedAllRev.brep, { strict: true }).issues));
  assert.ok(Math.abs(brepMassProperties(healedAllRev.brep, 1).volume - 24000) < 1e-3);
});
