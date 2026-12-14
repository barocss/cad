import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BrepError,
  analyticOfFace,
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  curveDomain,
  detectSeamCrossings,
  evaluateCadPart,
  evaluateCurve,
  evaluateFaceSingularitySafe,
  evaluateSurface,
  evaluateSurfaceSingularitySafe,
  filletEdgesResilient,
  inspectSurfacePeriodicity,
  normalizeBrepPeriodicSeams,
  prismaticFromProfile,
  projectCurvesOntoFaces,
  revolveProfile,
  splitAndNormalizePeriodicPcurve,
  splitFaceAlongCurve,
  surfaceDomain,
  transformBrep,
  unwrapPeriodicUVPath,
} from '../dist/index.js';

function makeBox(id, x0, y0, z0, x1, y1, z1) {
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [x0, y0] },
      { kind: 'line', start: [x1, y0] },
      { kind: 'line', start: [x1, y1] },
      { kind: 'line', start: [x0, y1] },
    ],
    from: z0,
    height: z1 - z0,
    tag: id,
  });
  return brepFromPrismatic(prism, { id });
}

function makeCylinder(id, radius, height) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'circle', center: [0, 0], radius },
      { id, kind: 'extrude', sketch: `${id}_sk`, height, from: 0 },
    ],
  }).outputs[0].brep;
}

function makePeriodicCylinder(id, radius, height) {
  return revolveProfile({
    id,
    profile: [
      { kind: 'line', start: [0, 0], end: [radius, 0] },
      { kind: 'line', start: [radius, 0], end: [radius, height] },
      { kind: 'line', start: [radius, height], end: [0, height] },
      { kind: 'line', start: [0, height], end: [0, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
}

function makeSphere(id, radius) {
  const raw = revolveProfile({
    id,
    profile: [
      { kind: 'line', start: [0, 0], end: [0, radius * 2] },
      { kind: 'arc', start: [0, radius * 2], end: [0, 0], center: [0, radius], direction: 'cw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const xs = raw.vertices.map((v) => v.point[0]);
  const ys = raw.vertices.map((v) => v.point[1]);
  const zs = raw.vertices.map((v) => v.point[2]);
  const cx = 0.5 * (Math.min(...xs) + Math.max(...xs));
  const cy = 0.5 * (Math.min(...ys) + Math.max(...ys));
  const cz = 0.5 * (Math.min(...zs) + Math.max(...zs));
  return transformBrep(raw, {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [-cx, -cy, -cz],
  });
}

function makeCone(id, radius, height) {
  return revolveProfile({
    id,
    profile: [
      { kind: 'line', start: [0, 0], end: [radius, 0] },
      { kind: 'line', start: [radius, 0], end: [0, height] },
      { kind: 'line', start: [0, height], end: [0, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
}

function makeTorus(id, majorR, minorR) {
  return revolveProfile({
    id,
    profile: [
      { kind: 'arc', start: [majorR + minorR, 0], end: [majorR - minorR, 0], center: [majorR, 0], direction: 'ccw' },
      { kind: 'arc', start: [majorR - minorR, 0], end: [majorR + minorR, 0], center: [majorR, 0], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
}

function makeDome(id, radius) {
  return revolveProfile({
    id,
    profile: [
      { kind: 'line', start: [0, 0], end: [radius, 0] },
      { kind: 'arc', start: [radius, 0], end: [0, radius], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, radius], end: [0, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
}

function makeCircleCurve(center, radius, id = 'circ') {
  const [cx, cy, cz] = center;
  const r = radius;
  const w = Math.SQRT1_2;
  return {
    kind: 'curve',
    id,
    degree: 2,
    knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    controlPoints: [
      [cx + r, cy, cz],
      [cx + r, cy + r, cz],
      [cx, cy + r, cz],
      [cx - r, cy + r, cz],
      [cx - r, cy, cz],
      [cx - r, cy - r, cz],
      [cx, cy - r, cz],
      [cx + r, cy - r, cz],
      [cx + r, cy, cz],
    ],
    weights: [1, w, 1, w, 1, w, 1, w, 1],
  };
}

function makeClosedNurbsBarrelSurface(r0 = 10, rMid = 13, r1 = 9, height = 24) {
  const w = Math.SQRT1_2;
  const uWeights = [1, w, 1, w, 1, w, 1, w, 1];
  const ring = (r, z) => [
    [r, 0, z],
    [r, r, z],
    [0, r, z],
    [-r, r, z],
    [-r, 0, z],
    [-r, -r, z],
    [0, -r, z],
    [r, -r, z],
    [r, 0, z],
  ];
  const p0 = ring(r0, 0);
  const p1 = ring(rMid, height * 0.5);
  const p2 = ring(r1, height);
  const controlPoints = [];
  const weights = [];
  for (let ui = 0; ui < 9; ui++) {
    controlPoints.push([p0[ui], p1[ui], p2[ui]]);
    weights.push([uWeights[ui], uWeights[ui], uWeights[ui]]);
  }
  return {
    kind: 'surface',
    id: 'closed_nurbs_barrel',
    degreeU: 2,
    degreeV: 2,
    knotsU: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints,
    weights,
  };
}

function makePolarNurbsDomeSurface(radius = 10, height = 8) {
  const w = Math.SQRT1_2;
  const ring0 = [
    [radius, 0, 0],
    [radius, radius, 0],
    [0, radius, 0],
    [-radius, radius, 0],
    [-radius, 0, 0],
    [-radius, -radius, 0],
    [0, -radius, 0],
    [radius, -radius, 0],
    [radius, 0, 0],
  ];
  const ring1 = [
    [radius, 0, height],
    [radius, radius, height],
    [0, radius, height],
    [-radius, radius, height],
    [-radius, 0, height],
    [-radius, -radius, height],
    [0, -radius, height],
    [radius, -radius, height],
    [radius, 0, height],
  ];
  const apex = [0, 0, height];
  const uWeights = [1, w, 1, w, 1, w, 1, w, 1];
  const vWeights = [1, w, 1];
  const controlPoints = [];
  const weights = [];
  for (let ui = 0; ui < 9; ui++) {
    controlPoints.push([ring0[ui], ring1[ui], apex]);
    weights.push([uWeights[ui] * vWeights[0], uWeights[ui] * vWeights[1], uWeights[ui] * vWeights[2]]);
  }
  return {
    kind: 'surface',
    id: 'nurbs_polar_dome',
    degreeU: 2,
    degreeV: 2,
    knotsU: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints,
    weights,
  };
}


function makeFull360CylinderSurface(radius = 10, height = 25) {
  const w = Math.SQRT1_2;
  const uW = [1, w, 1, w, 1, w, 1, w, 1];
  const ring = (z) => [
    [radius, 0, z], [radius, radius, z], [0, radius, z],
    [-radius, radius, z], [-radius, 0, z], [-radius, -radius, z],
    [0, -radius, z], [radius, -radius, z], [radius, 0, z],
  ];
  const r0 = ring(0), r1 = ring(height);
  return {
    kind: "surface", id: "full_360_cyl", degreeU: 2, degreeV: 1,
    knotsU: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: r0.map((p, i) => [p, r1[i]]),
    weights: uW.map((wu) => [wu, wu]),
  };
}

function makePeriodic360CylinderSheet(id = 'periodic_cyl_sheet', radius = 12, height = 24) {
  const surf = makeFull360CylinderSurface(radius, height);
  const v0 = `${id}_v0`;
  const v1 = `${id}_v1`;
  const eBot = `${id}_ebot`;
  const eTop = `${id}_etop`;
  const eSeam = `${id}_eseam`;
  const c0 = `${id}_c0`;
  const c1 = `${id}_c1`;
  const c2 = `${id}_c2`;
  const c3 = `${id}_c3`;
  const loopId = `${id}_l0`;
  const faceId = `${id}_f0`;
  const shellId = `${id}_s0`;
  const bodyId = `${id}_b0`;
  const line = (cid, p0, p1) => ({
    kind: 'curve',
    id: cid,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [p0, p1],
    weights: [1, 1],
  });
  return {
    format: 'barocss-brep',
    version: 0,
    lengthUnit: 'mm',
    source: { family: 'test', id },
    bodies: [{ id: bodyId, kind: 'sheet', shells: [shellId] }],
    shells: [{ id: shellId, body: bodyId, faces: [faceId], closed: false }],
    faces: [{
      id: faceId,
      shell: shellId,
      surface: surf,
      sense: 'forward',
      loops: [loopId],
      analytic: {
        kind: 'cylinder',
        origin: [0, 0, 0],
        axis: [0, 0, 1],
        radius,
        outward: 1,
      },
    }],
    loops: [{ id: loopId, face: faceId, kind: 'outer', coedges: [c0, c1, c2, c3] }],
    coedges: [
      { id: c0, edge: eBot, sense: 'forward', loop: loopId, next: c1, prev: c3, twin: null, pcurve: line(`${c0}_pc`, [0, 0, 0], [1, 0, 0]) },
      { id: c1, edge: eSeam, sense: 'forward', loop: loopId, next: c2, prev: c0, twin: c3, pcurve: line(`${c1}_pc`, [1, 0, 0], [1, 1, 0]) },
      { id: c2, edge: eTop, sense: 'reversed', loop: loopId, next: c3, prev: c1, twin: null, pcurve: line(`${c2}_pc`, [0, 1, 0], [1, 1, 0]) },
      { id: c3, edge: eSeam, sense: 'reversed', loop: loopId, next: c0, prev: c2, twin: c1, pcurve: line(`${c3}_pc`, [0, 0, 0], [0, 1, 0]) },
    ],
    edges: [
      { id: eBot, curve: makeCircleCurve([0, 0, 0], radius, `${eBot}_crv`), vertices: [v0, v0], tolerance: 1e-4 },
      { id: eSeam, curve: line(`${eSeam}_crv`, [radius, 0, 0], [radius, 0, height]), vertices: [v0, v1], tolerance: 1e-4 },
      { id: eTop, curve: makeCircleCurve([0, 0, height], radius, `${eTop}_crv`), vertices: [v1, v1], tolerance: 1e-4 },
    ],
    vertices: [
      { id: v0, point: [radius, 0, 0], tolerance: 1e-4 },
      { id: v1, point: [radius, 0, height], tolerance: 1e-4 },
    ],
  };
}

function makeFull360ConeSurface(radius = 10, height = 20) {
  const w = Math.SQRT1_2;
  const uW = [1, w, 1, w, 1, w, 1, w, 1];
  const r0 = [
    [radius, 0, 0], [radius, radius, 0], [0, radius, 0],
    [-radius, radius, 0], [-radius, 0, 0], [-radius, -radius, 0],
    [0, -radius, 0], [radius, -radius, 0], [radius, 0, 0],
  ];
  const apex = [0, 0, height];
  return {
    kind: "surface", id: "full_360_cone", degreeU: 2, degreeV: 1,
    knotsU: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: r0.map((p) => [p, apex]),
    weights: uW.map((wu) => [wu, wu]),
  };
}

function makeFull360SphereSurface(radius = 12) {
  const w = Math.SQRT1_2;
  const uW = [1, w, 1, w, 1, w, 1, w, 1];
  const vW = [1, w, 1, w, 1];
  const dir = [[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1],[1,0]];
  const south = [0, 0, -radius], north = [0, 0, radius];
  const controlPoints = [], weights = [];
  for (let i = 0; i < 9; i++) {
    const [dx, dy] = dir[i];
    controlPoints.push([
      south,
      [dx * radius, dy * radius, -radius],
      [dx * radius, dy * radius, 0],
      [dx * radius, dy * radius, radius],
      north,
    ]);
    weights.push(vW.map((wv) => uW[i] * wv));
  }
  return {
    kind: "surface", id: "full_360_sphere", degreeU: 2, degreeV: 2,
    knotsU: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    knotsV: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
    controlPoints, weights,
  };
}

function makeFull360TorusSurface(R = 20, r = 5) {
  const w = Math.SQRT1_2;
  const uW = [1, w, 1, w, 1, w, 1, w, 1];
  const vW = [1, w, 1, w, 1, w, 1, w, 1];
  const dir = [[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1],[1,0]];
  const prof = [[R+r,0],[R+r,r],[R,r],[R-r,r],[R-r,0],[R-r,-r],[R,-r],[R+r,-r],[R+r,0]];
  const controlPoints = [], weights = [];
  for (let i = 0; i < 9; i++) {
    const [dx, dy] = dir[i];
    controlPoints.push(prof.map(([rho, z]) => [dx * rho, dy * rho, z]));
    weights.push(vW.map((wv) => uW[i] * wv));
  }
  return {
    kind: "surface", id: "full_360_torus", degreeU: 2, degreeV: 2,
    knotsU: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    knotsV: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    controlPoints, weights,
  };
}

const unitPeriodU = {
  periodicU: true,
  periodicV: false,
  periodU: 1,
  periodV: 1,
  uRange: [0, 1],
  vRange: [0, 1],
  singularU0: false,
  singularU1: false,
  singularV0: false,
  singularV1: false,
  singularities: [],
};

const unitTorusPeriod = {
  periodicU: true,
  periodicV: true,
  periodU: 1,
  periodV: 1,
  uRange: [0, 1],
  vRange: [0, 1],
  singularU0: false,
  singularU1: false,
  singularV0: false,
  singularV1: false,
  singularities: [],
};

// 1-7: Periodicity & Polar Singularity Inspection
test('#3502 [1]: Full 360-degree Cylinder surface detected as periodic in U and non-singular', () => {
  const info = inspectSurfacePeriodicity(makeFull360CylinderSurface(10, 25));
  assert.equal(info.periodicU, true);
  assert.equal(info.periodicV, false);
  assert.equal(info.singularities.length, 0);
});

test('#3502 [2]: Planar box face detected as non-periodic and non-singular', () => {
  const box = makeBox('box1', 0, 0, 0, 20, 20, 10);
  const face = box.faces[0];
  const info = inspectSurfacePeriodicity(face.surface, analyticOfFace(face) ?? undefined);
  assert.equal(info.periodicU, false);
  assert.equal(info.periodicV, false);
  assert.equal(info.singularities.length, 0);
});

test('#3502 [3]: Full 360-degree Sphere surface detected as periodic with both north and south polar singularities', () => {
  const info = inspectSurfacePeriodicity(makeFull360SphereSurface(12));
  assert.equal(info.periodicU, true);
  assert.equal(info.singularities.length, 2, 'sphere must have 2 polar singularities');
});

test('#3502 [4]: Full 360-degree Cone surface detected as periodic with apex polar singularity', () => {
  const info = inspectSurfacePeriodicity(makeFull360ConeSurface(10, 20));
  assert.equal(info.periodicU, true);
  assert.equal(info.singularities.length, 1, 'cone must detect apex singularity');
});

test('#3502 [5]: Full 360-degree Torus surface detected as doubly-periodic (U and V) and non-singular', () => {
  const info = inspectSurfacePeriodicity(makeFull360TorusSurface(20, 5));
  assert.equal(info.periodicU, true);
  assert.equal(info.periodicV, true);
  assert.equal(info.singularities.length, 0);
});

test('#3502 [6]: Closed single-patch NURBS barrel detected as periodic without analytic descriptor', () => {
  const barrelSurf = makeClosedNurbsBarrelSurface(10, 13, 9, 24);
  const info = inspectSurfacePeriodicity(barrelSurf);
  assert.equal(info.periodicU, true);
  assert.equal(info.periodicV, false);
  assert.equal(info.singularities.length, 0);
});

test('#3502 [7]: NURBS polar dome detects exact apex collapse singularity', () => {
  const domeSurf = makePolarNurbsDomeSurface(10, 8);
  const info = inspectSurfacePeriodicity(domeSurf);
  assert.equal(info.periodicU, true);
  assert.equal(info.singularV1, true);
  assert.equal(info.singularities.length, 1);
  assert.ok(info.singularities[0].maxCollapseDeviationMM < 1e-6);
});

// 8-16: Seam Crossing Detection, UV Unwrapping & Split-Pcurve Canonicalization
test('#3502 [8]: Forward +1 seam jump crossing detection computes exact midpoint crossing', () => {
  const events = detectSeamCrossings([[0.9, 0.2], [0.1, 0.4]], unitPeriodU);
  assert.equal(events.length, 1);
  assert.equal(events[0].axis, 'u');
  assert.equal(events[0].direction, 1);
  assert.ok(Math.abs(events[0].fraction - 0.5) < 1e-9);
  assert.equal(events[0].exitUV[0], 1);
  assert.equal(events[0].entryUV[0], 0);
  assert.ok(Math.abs(events[0].exitUV[1] - 0.3) < 1e-9);
});

test('#3502 [9]: Backward -1 seam jump crossing detection computes reverse crossing', () => {
  const events = detectSeamCrossings([[0.1, 0.6], [0.9, 0.8]], unitPeriodU);
  assert.equal(events.length, 1);
  assert.equal(events[0].axis, 'u');
  assert.equal(events[0].direction, -1);
  assert.equal(events[0].exitUV[0], 0);
  assert.equal(events[0].entryUV[0], 1);
});

test('#3502 [10]: Doubly-periodic torus diagonal path detects simultaneous U and V seam crossings', () => {
  const events = detectSeamCrossings([[0.92, 0.94], [0.08, 0.06]], unitTorusPeriod);
  assert.equal(events.length, 2);
  const axes = events.map((e) => e.axis).sort();
  assert.deepEqual(axes, ['u', 'v']);
});

test('#3502 [11]: unwrapPeriodicUVPath handles +2 multi-turn U wrap continuously', () => {
  const path = [[0.2, 0.5], [0.7, 0.5], [0.1, 0.5], [0.6, 0.5], [0.05, 0.5]];
  const unwrapped = unwrapPeriodicUVPath(path, unitPeriodU);
  assert.equal(unwrapped.wrapCountU, 2);
  assert.equal(unwrapped.wrapCountV, 0);
  for (let i = 1; i < unwrapped.points.length; i++) {
    assert.ok(unwrapped.points[i][0] > unwrapped.points[i - 1][0], 'unwrapped U must be strictly increasing');
  }
});

test('#3502 [12]: unwrapPeriodicUVPath handles -2 reverse multi-turn U wrap continuously', () => {
  const path = [[0.8, 0.5], [0.35, 0.5], [0.9, 0.5], [0.4, 0.5], [0.95, 0.5]];
  const unwrapped = unwrapPeriodicUVPath(path, unitPeriodU);
  assert.equal(unwrapped.wrapCountU, -2);
  for (let i = 1; i < unwrapped.points.length; i++) {
    assert.ok(unwrapped.points[i][0] < unwrapped.points[i - 1][0], 'unwrapped U must be strictly decreasing');
  }
});

test('#3502 [13]: unwrapPeriodicUVPath handles torus (U, V) double wrap', () => {
  const path = [[0.85, 0.85], [0.15, 0.15], [0.45, 0.45]];
  const unwrapped = unwrapPeriodicUVPath(path, unitTorusPeriod);
  assert.equal(unwrapped.wrapCountU, 1);
  assert.equal(unwrapped.wrapCountV, 1);
  assert.ok(Math.abs(unwrapped.points[2][0] - 1.45) < 1e-9);
  assert.ok(Math.abs(unwrapped.points[2][1] - 1.45) < 1e-9);
});

test('#3502 [14]: splitAndNormalizePeriodicPcurve splits single seam jump into 2 canonical jump-free branches', () => {
  const res = splitAndNormalizePeriodicPcurve([[0.7, 0.2], [0.95, 0.4], [0.05, 0.6], [0.3, 0.8]], unitPeriodU);
  assert.equal(res.hadSeamJump, true);
  assert.equal(res.branches.length, 2);
  for (const br of res.branches) {
    assert.equal(detectSeamCrossings(br, unitPeriodU).length, 0, 'each split branch must have zero seam jumps');
  }
});

test('#3502 [15]: splitAndNormalizePeriodicPcurve splits double seam crossing into 3 canonical branches', () => {
  const res = splitAndNormalizePeriodicPcurve([[0.9, 0.1], [0.1, 0.3], [0.55, 0.45], [0.95, 0.6], [0.05, 0.8]], unitPeriodU);
  assert.equal(res.hadSeamJump, true);
  assert.equal(res.branches.length, 3);
  for (const br of res.branches) {
    assert.equal(detectSeamCrossings(br, unitPeriodU).length, 0);
  }
});

test('#3502 [16]: splitAndNormalizePeriodicPcurve keeps non-crossing interior path as 1 branch', () => {
  const res = splitAndNormalizePeriodicPcurve([[0.2, 0.2], [0.5, 0.5], [0.7, 0.8]], unitPeriodU);
  assert.equal(res.hadSeamJump, false);
  assert.equal(res.branches.length, 1);
});

// 17-21: Singularity-Safe Pole Evaluation (Zero NaN Guarantee)
test('#3502 [17]: Sphere north pole evaluates finite unit normal and exact analytic curvature (K=1/R^2)', () => {
  const sph = makeSphere('sph_pole_n', 10);
  const sFace = sph.faces.find((f) => analyticOfFace(f)?.kind === 'sphere') ?? sph.faces[0];
  const info = inspectSurfacePeriodicity(sFace.surface, analyticOfFace(sFace) ?? undefined);
  assert.equal(info.singularities.length, 2);
  const sing = info.singularities[0];
  const u = sing.boundary === 'u0' ? info.uRange[0] : sing.boundary === 'u1' ? info.uRange[1] : 0.5 * (info.uRange[0] + info.uRange[1]);
  const v = sing.boundary === 'v0' ? info.vRange[0] : sing.boundary === 'v1' ? info.vRange[1] : 0.5 * (info.vRange[0] + info.vRange[1]);
  const ev = evaluateFaceSingularitySafe(sFace, u, v);
  assert.equal(ev.isSingular, true);
  assert.equal(ev.strategy, 'analytic-pole');
  assert.ok(ev.normal.every(Number.isFinite), 'north pole normal must be finite');
  assert.ok(Math.abs(Math.hypot(...ev.normal) - 1) < 1e-6);
  assert.ok(Math.abs(ev.gaussianCurvature - 1 / 100) < 1e-4, `K=${ev.gaussianCurvature}`);
  // Exact signed curvature agreement between analytic pole limit and interior second fundamental form (H = -outward / R = -1/10, #3668).
  const evInterior = evaluateFaceSingularitySafe(sFace, 0.5 * (info.uRange[0] + info.uRange[1]), 0.5 * (info.vRange[0] + info.vRange[1]));
  assert.equal(evInterior.strategy, 'regular');
  assert.ok(Math.abs(ev.meanCurvature - evInterior.meanCurvature) < 1e-3, `pole H=${ev.meanCurvature} vs interior H=${evInterior.meanCurvature}`);
  assert.ok(Math.abs(ev.meanCurvature - (-1 / 10)) < 1e-4, `signed H=${ev.meanCurvature}`);
  assert.ok(Math.abs(ev.principalCurvatures[0] - (-1 / 10)) < 1e-4);
  assert.ok(Math.abs(ev.principalCurvatures[1] - (-1 / 10)) < 1e-4);
});

test('#3502 [18]: Sphere south pole evaluates finite unit normal opposite to north pole', () => {
  const sph = makeSphere('sph_pole_s', 10);
  const sFace = sph.faces.find((f) => analyticOfFace(f)?.kind === 'sphere') ?? sph.faces[0];
  const info = inspectSurfacePeriodicity(sFace.surface, analyticOfFace(sFace) ?? undefined);
  assert.equal(info.singularities.length, 2);
  const evalSing = (sing) => {
    const u = sing.boundary === 'u0' ? info.uRange[0] : sing.boundary === 'u1' ? info.uRange[1] : 0.5 * (info.uRange[0] + info.uRange[1]);
    const v = sing.boundary === 'v0' ? info.vRange[0] : sing.boundary === 'v1' ? info.vRange[1] : 0.5 * (info.vRange[0] + info.vRange[1]);
    return evaluateFaceSingularitySafe(sFace, u, v);
  };
  const poleA = evalSing(info.singularities[0]);
  const poleB = evalSing(info.singularities[1]);
  assert.equal(poleA.isSingular, true);
  assert.equal(poleB.isSingular, true);
  const dotAB = poleA.normal[0] * poleB.normal[0] + poleA.normal[1] * poleB.normal[1] + poleA.normal[2] * poleB.normal[2];
  assert.ok(dotAB < -0.99, `expected opposite pole normals, dot=${dotAB}`);
});

test('#3502 [19]: Cone exact apex evaluates finite unit axial normal with zero NaN', () => {
  const cone = makeCone('cone_apex', 10, 20);
  const cFace = cone.faces.find((f) => analyticOfFace(f)?.kind === 'cone') ?? cone.faces[0];
  const info = inspectSurfacePeriodicity(cFace.surface, analyticOfFace(cFace) ?? undefined);
  assert.ok(info.singularities.length >= 1);
  const sing = info.singularities[0];
  const u = sing.boundary === 'u0' ? info.uRange[0] : sing.boundary === 'u1' ? info.uRange[1] : 0.5 * (info.uRange[0] + info.uRange[1]);
  const v = sing.boundary === 'v0' ? info.vRange[0] : sing.boundary === 'v1' ? info.vRange[1] : 0.5 * (info.vRange[0] + info.vRange[1]);
  const ev = evaluateFaceSingularitySafe(cFace, u, v);
  assert.equal(ev.isSingular, true);
  assert.ok(ev.normal.every(Number.isFinite));
  assert.ok(Math.abs(Math.hypot(...ev.normal) - 1) < 1e-6);
  assert.ok(Number.isFinite(ev.meanCurvature) && Number.isFinite(ev.gaussianCurvature));
});

test('#3502 [20]: General NURBS dome apex at C0 knot (no analytic descriptor) uses L-Hopital / ring limit with zero NaN', () => {
  const domeSurf = makePolarNurbsDomeSurface(10, 8);
  const ev = evaluateSurfaceSingularitySafe(domeSurf, 0.25, 1.0);
  assert.equal(ev.isSingular, true);
  assert.ok(ev.strategy === 'lhopital-limit' || ev.strategy === 'interior-ring-limit');
  assert.ok(ev.normal.every(Number.isFinite));
  assert.ok(Math.abs(Math.hypot(...ev.normal) - 1) < 1e-6);
  assert.ok(Math.abs(Math.abs(ev.normal[2]) - 1) < 1e-3, `expected vertical dome apex normal, got ${ev.normal}`);
  assert.ok(Number.isFinite(ev.meanCurvature) && Number.isFinite(ev.gaussianCurvature));
});

test('#3502 [21]: Full (u,v) boundary & interior grid evaluation across Cylinder, Cone, Sphere, Torus, Dome emits 0 NaNs', () => {
  const solids = [
    makePeriodicCylinder('grid_cyl', 8, 20),
    makeCone('grid_cone', 8, 16),
    makeSphere('grid_sph', 9),
    makeTorus('grid_tor', 16, 4),
    makeDome('grid_dome', 10),
  ];
  for (const b of solids) {
    for (const f of b.faces) {
      const dom = surfaceDomain(f.surface);
      for (const fu of [0, 0.25, 0.5, 0.75, 1]) {
        for (const fv of [0, 0.25, 0.5, 0.75, 1]) {
          const u = dom.u[0] + (dom.u[1] - dom.u[0]) * fu;
          const v = dom.v[0] + (dom.v[1] - dom.v[0]) * fv;
          const ev = evaluateFaceSingularitySafe(f, u, v);
          assert.ok(ev.normal.every(Number.isFinite), `NaN normal on ${f.id} at (${fu},${fv})`);
          assert.ok(Math.abs(Math.hypot(...ev.normal) - 1) < 1e-4, `non-unit normal on ${f.id}`);
          assert.ok(Number.isFinite(ev.meanCurvature) && Number.isFinite(ev.gaussianCurvature));
        }
      }
    }
  }
});

// 22-26: Real B-Rep Seam-Crossing Cut / Split / Project / Fillet / Polar-Apex Torture Gate
test('#3502 [22]: Seam-crossing boolean cut on Cylinder passes normalizeBrepPeriodicSeams + strict checkBrep', () => {
  const cyl = makeCylinder('cut_cyl', 10, 30);
  const cutter = makeBox('seam_cutter', 5, -4, 8, 15, 4, 22);
  const cut = booleanAnalytic(cyl, cutter, 'difference', { id: 'cyl_seam_cut' });
  const norm = normalizeBrepPeriodicSeams(cut);
  assert.equal(norm.strictCheck.valid, true, `strict check failed: ${norm.strictCheck.issues.join('; ')}`);
  assert.ok(norm.faces.every((f) => f.poleNormalsFinite));
});

test('#3502 [23]: Seam-crossing boolean cut on Sphere passes normalizeBrepPeriodicSeams + strict checkBrep', () => {
  const sph = makeSphere('cut_sph', 12);
  const cutter = makeBox('sph_seam_cutter', 4, -5, -5, 16, 5, 5);
  const cut = booleanAnalytic(sph, cutter, 'difference', { id: 'sph_seam_cut' });
  const norm = normalizeBrepPeriodicSeams(cut);
  assert.equal(norm.strictCheck.valid, true, `strict check failed: ${norm.strictCheck.issues.join('; ')}`);
  assert.ok(norm.singularFaceCount >= 1);
  assert.ok(norm.faces.every((f) => f.poleNormalsFinite));
});

test('#3502 [24]: Seam-crossing face split on Cylinder passes normalizeBrepPeriodicSeams + strict checkBrep', () => {
  const cyl = makeCylinder('split_cyl', 10, 30);
  const wall = cyl.faces.find((f) => analyticOfFace(f)?.kind === 'cylinder');
  assert.ok(wall);
  const ring = makeCircleCurve([0, 0, 15], 10, 'equator');
  const split = splitFaceAlongCurve(cyl, wall.id, [ring], { id: 'cyl_seam_split' });
  const norm = normalizeBrepPeriodicSeams(split.brep);
  assert.equal(norm.strictCheck.valid, true, `strict check failed: ${norm.strictCheck.issues.join('; ')}`);
  assert.ok(split.pieces.length >= 2);
});

test('#3502 [25]: Seam-crossing curve projection on Cylinder wall + normalizeBrepPeriodicSeams', () => {
  const cyl = makeCylinder('proj_cyl', 10, 30);
  const wall = cyl.faces.find((f) => analyticOfFace(f)?.kind === 'cylinder');
  assert.ok(wall);
  const outerRing = makeCircleCurve([0, 0, 15], 15, 'outer_ring');
  const proj = projectCurvesOntoFaces({
    brep: cyl,
    faces: [wall.id],
    curves: [outerRing],
    mode: 'closest-point',
    tolerance: 1e-6,
  });
  assert.ok(proj.curves.length >= 1, 'projected seam-crossing curve must succeed');
  const norm = normalizeBrepPeriodicSeams(cyl);
  assert.equal(norm.strictCheck.valid, true);
});

test('#3502 [26]: Seam-crossing Cylinder fillet, Polar-apex Cone/Dome normalization, pcurve jump repair & [INVALID_INPUT]', () => {
  // 26a: Seam-crossing fillet on Cylinder top circular edge
  const cyl = makeCylinder('fillet_cyl', 12, 24);
  const topEdge = cyl.edges.find((e) => {
    const pts = e.curve.controlPoints;
    return pts.every((p) => Math.abs(p[2] - 24) < 1e-3);
  });
  assert.ok(topEdge, 'expected circular top edge crossing cylinder seam');
  const filleted = filletEdgesResilient(cyl, [topEdge.id], 2, { id: 'cyl_seam_fillet' }).brep;
  const normFillet = normalizeBrepPeriodicSeams(filleted);
  assert.equal(normFillet.strictCheck.valid, true, `fillet strict check failed: ${normFillet.strictCheck.issues.join('; ')}`);

  // 26b: Polar-apex Cone & Dome normalization
  const coneNorm = normalizeBrepPeriodicSeams(makeCone('norm_cone', 10, 20));
  assert.equal(coneNorm.strictCheck.valid, true);
  assert.ok(coneNorm.singularFaceCount >= 1);
  assert.ok(coneNorm.faces.every((f) => f.poleNormalsFinite));

  const domeNorm = normalizeBrepPeriodicSeams(makeDome('norm_dome', 10));
  assert.equal(domeNorm.strictCheck.valid, true);
  assert.ok(domeNorm.singularFaceCount >= 1);
  assert.ok(domeNorm.faces.every((f) => f.poleNormalsFinite));

  // 26c: Synthetic seam-jumping pcurve repair via normalizeBrepPeriodicSeams on a periodic 360-deg cylinder sheet with strictCheck: true (#3668)
  const pCyl = makePeriodic360CylinderSheet('rep_cyl', 12, 24);
  assert.equal(checkBrep(pCyl, { strict: true }).valid, true, 'baseline periodic 360 cylinder sheet must pass strict checkBrep');
  const wall = pCyl.faces[0];
  const dom = surfaceDomain(wall.surface);
  const info = inspectSurfacePeriodicity(wall.surface, analyticOfFace(wall) ?? undefined);
  assert.equal(info.periodicU, true);
  const u0 = dom.u[0];
  const u1 = dom.u[1];
  const v0 = dom.v[0];
  const v1 = dom.v[1];
  // Corrupt the u=0 seam coedge (c3: [0,0]->[0,1]) so its second endpoint wraps to u=1 ([0,0]->[1,1]),
  // injecting a full-period U seam jump while keeping the 3D seam edge geometry identical!
  const wallCoedgeIdx = pCyl.coedges.findIndex((c) => c.id === 'rep_cyl_c3');
  assert.ok(wallCoedgeIdx >= 0, 'expected seam coedge on periodic 360 cylinder');
  const origPcurve = pCyl.coedges[wallCoedgeIdx].pcurve;
  const injectedPts = [
    [u0, v0, 0],
    [u1, v1, 0],
  ];
  const injected = {
    ...pCyl,
    coedges: pCyl.coedges.map((c, idx) =>
      idx === wallCoedgeIdx
        ? { ...c, pcurve: { ...origPcurve, controlPoints: injectedPts } }
        : c,
    ),
  };
  assert.equal(checkBrep(injected, { strict: true }).valid, false, 'injected seam jump must fail strict checkBrep before repair');
  const repaired = normalizeBrepPeriodicSeams(injected, { strictCheck: true });
  assert.ok(repaired.seamCrossingCount >= 1, 'must detect injected seam jump');
  assert.ok(repaired.normalizedPcurveCount >= 1, 'must normalize injected seam-jumping pcurve');
  assert.equal(repaired.strictCheck.valid, true, `strictCheck failed: ${JSON.stringify(repaired.strictCheck.issues)}`);
  // Also verify every control point of the normalized pcurve stays strictly inside [u0, u1] x [v0, v1].
  const normPcurve = repaired.brep.coedges[wallCoedgeIdx].pcurve;
  for (const pt of normPcurve.controlPoints) {
    assert.ok(pt[0] >= u0 - 1e-9 && pt[0] <= u1 + 1e-9, `pcurve U=${pt[0]} escaped [${u0}, ${u1}]`);
    assert.ok(pt[1] >= v0 - 1e-9 && pt[1] <= v1 + 1e-9, `pcurve V=${pt[1]} escaped [${v0}, ${v1}]`);
  }

  // 26d: Structured [INVALID_INPUT] refusals
  assert.throws(
    () => detectSeamCrossings(null, unitPeriodU),
    (err) => err instanceof BrepError && err.message.includes('[INVALID_INPUT]'),
  );
  assert.throws(
    () => evaluateSurfaceSingularitySafe(makePolarNurbsDomeSurface(), Number.NaN, 0.5),
    (err) => err instanceof BrepError && err.message.includes('[INVALID_INPUT]'),
  );
  assert.throws(
    () => normalizeBrepPeriodicSeams(null),
    (err) => err instanceof BrepError && err.message.includes('[INVALID_INPUT]'),
  );
});

test('#3668-1: dual U+V torus seam crossing yields strictly in-domain exitUV/entryUV and jump-free branches', () => {
  const torusPeriodicity = {
    periodicU: true,
    periodicV: true,
    uRange: [0, 1],
    vRange: [0, 1],
    periodU: 1,
    periodV: 1,
    singularU0: false,
    singularU1: false,
    singularV0: false,
    singularV1: false,
    singularities: [],
  };
  // Segment crosses U seam at t=0.40 (u=1, v=0.93) and V seam at t=0.75 (u=0.035, v=1)
  const pts = [[0.96, 0.85], [0.06, 0.05]];
  const crossings = detectSeamCrossings(pts, torusPeriodicity);
  assert.equal(crossings.length, 2);
  assert.equal(crossings[0].axis, 'u');
  assert.ok(Math.abs(crossings[0].fraction - 0.4) < 1e-9);
  assert.ok(Math.abs(crossings[0].exitUV[0] - 1) < 1e-9 && Math.abs(crossings[0].exitUV[1] - 0.93) < 1e-9);
  assert.ok(Math.abs(crossings[0].entryUV[0] - 0) < 1e-9 && Math.abs(crossings[0].entryUV[1] - 0.93) < 1e-9);
  assert.equal(crossings[1].axis, 'v');
  assert.ok(Math.abs(crossings[1].fraction - 0.75) < 1e-9);
  assert.ok(Math.abs(crossings[1].exitUV[0] - 0.035) < 1e-9 && Math.abs(crossings[1].exitUV[1] - 1) < 1e-9);
  assert.ok(Math.abs(crossings[1].entryUV[0] - 0.035) < 1e-9 && Math.abs(crossings[1].entryUV[1] - 0) < 1e-9);

  const split = splitAndNormalizePeriodicPcurve(pts, torusPeriodicity);
  assert.equal(split.hadSeamJump, true);
  assert.equal(split.branches.length, 3);
  let totalDu = 0;
  let totalDv = 0;
  for (const br of split.branches) {
    assert.equal(detectSeamCrossings(br, torusPeriodicity).length, 0);
    for (const [u, v] of br) {
      assert.ok(u >= -1e-9 && u <= 1 + 1e-9 && v >= -1e-9 && v <= 1 + 1e-9, `branch point (${u}, ${v}) outside [0,1]^2`);
    }
    totalDu += br[br.length - 1][0] - br[0][0];
    totalDv += br[br.length - 1][1] - br[0][1];
  }
  assert.ok(Math.abs(totalDu - 0.1) < 1e-9, `expected total unwrapped dU=0.1, got ${totalDu}`);
  assert.ok(Math.abs(totalDv - 0.2) < 1e-9, `expected total unwrapped dV=0.2, got ${totalDv}`);
});

test('#3668-2: corner pole (u0, v0) ring normal avoids diagonal sampling and L-Hopital covers 1e-9..1e-6 derivatives', () => {
  // Polar dome where v=v1 is the collapsed apex (du = 0 along entire v=v1, including corner (u0, v1)!).
  const dome = makePolarNurbsDomeSurface();
  const dom = surfaceDomain(dome);
  const cornerEv = evaluateSurfaceSingularitySafe(dome, dom.u[0], dom.v[1]);
  assert.equal(cornerEv.isSingular, true);
  assert.equal(cornerEv.strategy, 'lhopital-limit');
  assert.ok(Math.abs(cornerEv.normal[2] - 1) < 1e-3, `corner apex normal should point +Z, got ${JSON.stringify(cornerEv.normal)}`);

  // Near-singular dome with tiny 1e-7 apex radius (duLen in (1e-9, 1e-6)) must STILL hit lhopital-limit (no dead-zone)!
  const tinyApexDome = {
    ...dome,
    controlPoints: dome.controlPoints.map((row, ui) => {
      const angle = (Math.PI * 2 * ui) / Math.max(1, dome.controlPoints.length - 1);
      return row.map((pt, vi) => (
        vi === row.length - 1
          ? [pt[0] + 1e-7 * Math.cos(angle), pt[1] + 1e-7 * Math.sin(angle), pt[2]]
          : pt
      ));
    }),
  };
  const nearSingEv = evaluateSurfaceSingularitySafe(tinyApexDome, dom.u[0], dom.v[1]);
  assert.equal(nearSingEv.isSingular, true);
  assert.equal(nearSingEv.strategy, 'lhopital-limit', '1e-7 apex derivative must trigger lhopital-limit without dead-zone');
  assert.ok(Math.abs(nearSingEv.normal[2] - 1) < 1e-3, `near-singular apex normal should point +Z, got ${JSON.stringify(nearSingEv.normal)}`);
});

test('#3668-3: normalizing an interior seam-crossing pcurve preserves ALL branches, syncs 3D-UV, and passes strictCheck: true (#3780)', () => {
  // Build a valid periodic 360-deg cylinder patch spanning u in [0.95 -> 1.0 -> 0.05] x v in [0.2, 0.5]
  // where the top boundary pcurve jumps across the U seam ([0.95, 0.5] -> [0.05, 0.5]) while its 3D edge
  // smoothly follows the cylinder along u = 0.95 -> 1.0 / 0.0 -> 0.05 at v = 0.5.
  const radius = 12;
  const height = 24;
  const surf = makeFull360CylinderSurface(radius, height);
  const dom = surfaceDomain(surf);
  const info = inspectSurfacePeriodicity(surf);
  assert.equal(info.periodicU, true);

  const line = (cid, p0, p1) => ({
    kind: 'curve',
    id: cid,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [p0, p1],
    weights: [1, 1],
  });
  const fitArcOnCyl = (cid, uStart, uEnd, vConst, segs = 16) => {
    // Fit exact piecewise-linear-free degree-3 B-spline curve through S(wrap(u), vConst) over t in [0, 1].
    const n = segs + 1;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const f = i / segs;
      const uRaw = uStart + (uEnd - uStart) * f;
      const uWrap = ((uRaw % 1) + 1) % 1;
      pts.push(evaluateSurface(surf, uWrap, vConst));
    }
    // Use exact Catmull-Rom-free global cubic interpolation via chord-free uniform knots on [0, 1].
    // Solve N_{j,3}(t_i) * P_j = pts[i] via Gaussian elimination.
    const p = 3;
    const params = Array.from({ length: n }, (_, i) => i / (n - 1));
    const knots = [0, 0, 0, 0];
    for (let j = 1; j <= n - p - 1; j++) {
      let sum = 0;
      for (let i = j; i < j + p; i++) sum += params[i];
      knots.push(sum / p);
    }
    knots.push(1, 1, 1, 1);
    const evalBasis = (t) => {
      const N = new Array(n).fill(0);
      if (t <= 0) { N[0] = 1; return N; }
      if (t >= 1) { N[n - 1] = 1; return N; }
      let span = p;
      for (let i = p; i < n; i++) {
        if (t >= knots[i] && t < knots[i + 1]) { span = i; break; }
      }
      const B = new Array(p + 1).fill(0);
      B[0] = 1;
      for (let d = 1; d <= p; d++) {
        const next = new Array(d + 1).fill(0);
        for (let r = 0; r < d; r++) {
          const left = knots[span - d + 1 + r];
          const right = knots[span + 1 + r];
          const saved = right > left ? B[r] / (right - left) : 0;
          next[r] += (right - t) * saved;
          next[r + 1] += (t - left) * saved;
        }
        for (let r = 0; r <= d; r++) B[r] = next[r];
      }
      for (let r = 0; r <= p; r++) N[span - p + r] = B[r];
      return N;
    };
    const A = params.map((t) => evalBasis(t));
    const rhs = pts.map((q) => [q[0], q[1], q[2]]);
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
      [A[col], A[piv]] = [A[piv], A[col]];
      [rhs[col], rhs[piv]] = [rhs[piv], rhs[col]];
      const d = A[col][col];
      for (let c = col; c < n; c++) A[col][c] /= d;
      for (let k = 0; k < 3; k++) rhs[col][k] /= d;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const f = A[r][col];
        if (f === 0) continue;
        for (let c = col; c < n; c++) A[r][c] -= f * A[col][c];
        for (let k = 0; k < 3; k++) rhs[r][k] -= f * rhs[col][k];
      }
    }
    return { kind: 'curve', id: cid, degree: 3, knots, controlPoints: rhs, weights: new Array(n).fill(1) };
  };

  const p00 = evaluateSurface(surf, 0.95, 0.2);
  const p10 = evaluateSurface(surf, 0.05, 0.2);
  const p11 = evaluateSurface(surf, 0.05, 0.5);
  const p01 = evaluateSurface(surf, 0.95, 0.5);

  const injected = {
    format: 'barocss-brep',
    version: 0,
    lengthUnit: 'mm',
    source: { family: 'test', id: 'rep_cyl_domain' },
    bodies: [{ id: 'b0', kind: 'sheet', shells: ['s0'] }],
    shells: [{ id: 's0', body: 'b0', faces: ['f0'], closed: false }],
    faces: [{
      id: 'f0',
      shell: 's0',
      surface: surf,
      sense: 'forward',
      loops: ['l0'],
      analytic: { kind: 'cylinder', origin: [0, 0, 0], axis: [0, 0, 1], radius, outward: 1 },
    }],
    loops: [{ id: 'l0', face: 'f0', kind: 'outer', coedges: ['c_top', 'c_right', 'c_bot', 'c_left'] }],
    coedges: [
      { id: 'c_top', edge: 'e_top', sense: 'forward', loop: 'l0', next: 'c_right', prev: 'c_left', twin: null, pcurve: line('pc_top', [0.95, 0.5, 0], [0.05, 0.5, 0]) },
      { id: 'c_right', edge: 'e_right', sense: 'forward', loop: 'l0', next: 'c_bot', prev: 'c_top', twin: null, pcurve: line('pc_right', [0.05, 0.5, 0], [0.05, 0.2, 0]) },
      { id: 'c_bot', edge: 'e_bot', sense: 'forward', loop: 'l0', next: 'c_left', prev: 'c_right', twin: null, pcurve: line('pc_bot', [0.05, 0.2, 0], [0.95, 0.2, 0]) },
      { id: 'c_left', edge: 'e_left', sense: 'forward', loop: 'l0', next: 'c_top', prev: 'c_bot', twin: null, pcurve: line('pc_left', [0.95, 0.2, 0], [0.95, 0.5, 0]) },
    ],
    edges: [
      { id: 'e_top', curve: fitArcOnCyl('crv_top', 0.95, 1.05, 0.5), vertices: ['v01', 'v11'], tolerance: 1e-3 },
      { id: 'e_right', curve: line('crv_right', p11, p10), vertices: ['v11', 'v10'], tolerance: 1e-3 },
      { id: 'e_bot', curve: fitArcOnCyl('crv_bot', 1.05, 0.95, 0.2), vertices: ['v10', 'v00'], tolerance: 1e-3 },
      { id: 'e_left', curve: line('crv_left', p00, p01), vertices: ['v00', 'v01'], tolerance: 1e-3 },
    ],
    vertices: [
      { id: 'v00', point: p00, tolerance: 1e-3 },
      { id: 'v10', point: p10, tolerance: 1e-3 },
      { id: 'v11', point: p11, tolerance: 1e-3 },
      { id: 'v01', point: p01, tolerance: 1e-3 },
    ],
  };

  // Before repair, seam-jumping pcurves fail strict checkBrep (pcurve midpoint is on opposite side of cylinder).
  assert.equal(checkBrep(injected, { strict: true }).valid, false);

  const repaired = normalizeBrepPeriodicSeams(injected, { strictCheck: true });
  assert.equal(repaired.normalizedPcurveCount, 2, 'both top & bottom seam-crossing pcurves normalized');
  assert.equal(repaired.strictCheck.valid, true, `strictCheck failed: ${JSON.stringify(repaired.strictCheck.issues)}`);
  // Both e_top and e_bot split into 2 branches each (4 -> 6 coedges & edges total, 4 -> 6 vertices).
  assert.equal(repaired.brep.coedges.length, 6);
  assert.equal(repaired.brep.edges.length, 6);
  assert.equal(repaired.brep.vertices.length, 6);

  // Verify BOTH branches of c_top ([0.95->1.0] and [0.0->0.05]) are preserved and match 3D edges within 1e-4 mm.
  const topSubs = repaired.brep.coedges.filter((c) => c.id.startsWith('c_top__seam'));
  assert.equal(topSubs.length, 2, 'must preserve BOTH seam-crossing branches of c_top');
  const edgeMap = new Map(repaired.brep.edges.map((e) => [e.id, e]));
  for (const co of topSubs) {
    const pc = co.pcurve;
    const e = edgeMap.get(co.edge);
    assert.ok(pc && e);
    for (const pt of pc.controlPoints) {
      assert.ok(pt[0] >= dom.u[0] - 1e-9 && pt[0] <= dom.u[1] + 1e-9, `U=${pt[0]} escaped [${dom.u[0]}, ${dom.u[1]}]`);
      assert.ok(pt[1] >= dom.v[0] - 1e-9 && pt[1] <= dom.v[1] + 1e-9, `V=${pt[1]} escaped [${dom.v[0]}, ${dom.v[1]}]`);
      assert.equal(pt[2], 0);
    }
    const [t0, t1] = curveDomain(pc);
    for (let k = 0; k <= 8; k++) {
      const t = t0 + ((t1 - t0) * k) / 8;
      const uv = evaluateCurve(pc, t);
      const sp = evaluateSurface(surf, uv[0], uv[1]);
      const ep = evaluateCurve(e.curve, t);
      const gap = Math.hypot(sp[0] - ep[0], sp[1] - ep[1], sp[2] - ep[2]);
      assert.ok(gap < 1e-4, `3D-UV sync gap ${gap} mm at t=${t}`);
    }
  }
  const uStart0 = topSubs[0].pcurve.controlPoints[0][0];
  const uEnd0 = topSubs[0].pcurve.controlPoints[topSubs[0].pcurve.controlPoints.length - 1][0];
  const uStart1 = topSubs[1].pcurve.controlPoints[0][0];
  const uEnd1 = topSubs[1].pcurve.controlPoints[topSubs[1].pcurve.controlPoints.length - 1][0];
  assert.ok(Math.abs(uStart0 - 0.95) < 1e-9 && Math.abs(uEnd0 - 1.0) < 1e-9, `branch 0 expected [0.95, 1.0], got [${uStart0}, ${uEnd0}]`);
  assert.ok(Math.abs(uStart1 - 0.0) < 1e-9 && Math.abs(uEnd1 - 0.05) < 1e-9, `branch 1 expected [0.0, 0.05], got [${uStart1}, ${uEnd1}]`);
});
