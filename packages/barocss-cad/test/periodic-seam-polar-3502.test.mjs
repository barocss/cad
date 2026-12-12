import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BrepError,
  analyticOfFace,
  booleanAnalytic,
  brepFromPrismatic,
  detectSeamCrossings,
  evaluateCadPart,
  evaluateFaceSingularitySafe,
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
  assert.ok(Math.abs(Math.abs(ev.meanCurvature) - 1 / 10) < 1e-4, `H=${ev.meanCurvature}`);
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

  // 26c: Synthetic seam-jumping pcurve repair via normalizeBrepPeriodicSeams on periodic revolved cylinder
  const pCyl = makePeriodicCylinder('rep_cyl', 12, 24);
  const wall = pCyl.faces.find((f) => analyticOfFace(f)?.kind === 'cylinder');
  assert.ok(wall);
  const wallLoopIds = new Set(wall.loops);
  const wallCoedgeIdx = pCyl.coedges.findIndex((c) => wallLoopIds.has(c.loop) && c.pcurve);
  if (wallCoedgeIdx >= 0) {
    const dom = surfaceDomain(wall.surface);
    const info = inspectSurfacePeriodicity(wall.surface, analyticOfFace(wall) ?? undefined);
    const u0 = dom.u[0];
    const u1 = dom.u[1];
    const v0 = dom.v[0];
    const v1 = dom.v[1];
    const ctrlPts = info.periodicU
      ? [
          [u0 + 0.95 * (u1 - u0), 0.5 * (v0 + v1), 0],
          [u0 + 0.05 * (u1 - u0), 0.5 * (v0 + v1), 0],
        ]
      : [
          [0.5 * (u0 + u1), v0 + 0.95 * (v1 - v0), 0],
          [0.5 * (u0 + u1), v0 + 0.05 * (v1 - v0), 0],
        ];
    const injected = {
      ...pCyl,
      coedges: pCyl.coedges.map((c, idx) =>
        idx === wallCoedgeIdx
          ? {
              ...c,
              pcurve: {
                kind: 'curve',
                id: 'seam_jump_pcurve',
                degree: 1,
                knots: [0, 0, 1, 1],
                controlPoints: ctrlPts,
                weights: [1, 1],
              },
            }
          : c,
      ),
    };
    const repaired = normalizeBrepPeriodicSeams(injected, { strictCheck: false });
    assert.ok(repaired.seamCrossingCount >= 1, 'must detect injected seam jump');
    assert.ok(repaired.normalizedPcurveCount >= 1, 'must normalize injected seam-jumping pcurve');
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
