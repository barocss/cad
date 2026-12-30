import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  brepSurfaceArea,
  checkBrep,
  evaluateCadPart,
  evaluateSurfaceD1,
  exportStep,
  importStep,
  isFacetFace,
  loadCadPart,
  massPropertiesOf,
  rayHit,
  regionShellWithReport,
  saveCadPart,
  surfaceDomain,
  surfaceEvaluator,
  tessellateBrep,
  triangleBvh,
} from '../dist/index.js';
import { makeNonFiniteValues } from './helpers/adversarial-fixtures.mjs';
import { alignG1DerivativePair } from '../dist/blend/offset-cavity.js';

const BOTTLE_FEATURES = [
  { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 22 },
  { id: 's2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 26 },
  { id: 's3', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 14 },
  { id: 's4', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
  {
    id: 'bottle',
    kind: 'loft',
    smooth: true,
    sections: [
      { sketch: 's1', z: 0 },
      { sketch: 's2', z: 28 },
      { sketch: 's3', z: 58 },
      { sketch: 's4', z: 80 },
    ],
  },
];

function evaluatePart(features) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
}

function buildOuterSampler(brep) {
  return brep.faces
    .filter(f => /^bottle\.side\d+$/.test(f.name ?? ''))
    .map(f => {
      const dom = surfaceDomain(f.surface);
      const evalS = surfaceEvaluator(f.surface);
      const nu = 16;
      const nv = 24;
      const grid = [];
      for (let i = 0; i <= nu; i++) {
        const u = dom.u[0] + ((dom.u[1] - dom.u[0]) * i) / nu;
        for (let j = 0; j <= nv; j++) {
          const v = dom.v[0] + ((dom.v[1] - dom.v[0]) * j) / nv;
          grid.push({ u, v, p: evalS(u, v) });
        }
      }
      return { name: f.name, dom, evalS, grid };
    });
}

function minDistanceToOuterSides(outerSides, p) {
  let globalBest = Infinity;
  for (const o of outerSides) {
    let bestD2 = Infinity;
    let bestU = 0;
    let bestV = 0;
    for (const g of o.grid) {
      const dx = g.p[0] - p[0];
      const dy = g.p[1] - p[1];
      const dz = g.p[2] - p[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestU = g.u;
        bestV = g.v;
      }
    }
    const { dom, evalS } = o;
    const duSpan = dom.u[1] - dom.u[0];
    const dvSpan = dom.v[1] - dom.v[0];
    const epsU = 1e-6 * duSpan;
    const epsV = 1e-6 * dvSpan;
    let u = bestU;
    let v = bestV;
    for (let iter = 0; iter < 15; iter++) {
      const uLo = Math.max(dom.u[0], u - epsU);
      const uHi = Math.min(dom.u[1], u + epsU);
      const vLo = Math.max(dom.v[0], v - epsV);
      const vHi = Math.min(dom.v[1], v + epsV);
      const Q = evalS(u, v);
      const QuHi = evalS(uHi, v);
      const QuLo = evalS(uLo, v);
      const QvHi = evalS(u, vHi);
      const QvLo = evalS(u, vLo);
      const Su0 = (QuHi[0] - QuLo[0]) / (uHi - uLo);
      const Su1 = (QuHi[1] - QuLo[1]) / (uHi - uLo);
      const Su2 = (QuHi[2] - QuLo[2]) / (uHi - uLo);
      const Sv0 = (QvHi[0] - QvLo[0]) / (vHi - vLo);
      const Sv1 = (QvHi[1] - QvLo[1]) / (vHi - vLo);
      const Sv2 = (QvHi[2] - QvLo[2]) / (vHi - vLo);
      const rx = Q[0] - p[0];
      const ry = Q[1] - p[1];
      const rz = Q[2] - p[2];
      const a11 = Su0 * Su0 + Su1 * Su1 + Su2 * Su2;
      const a12 = Su0 * Sv0 + Su1 * Sv1 + Su2 * Sv2;
      const a22 = Sv0 * Sv0 + Sv1 * Sv1 + Sv2 * Sv2;
      const b1 = -(Su0 * rx + Su1 * ry + Su2 * rz);
      const b2 = -(Sv0 * rx + Sv1 * ry + Sv2 * rz);
      const det = a11 * a22 - a12 * a12;
      if (!(Math.abs(det) > 1e-24)) break;
      const du = (b1 * a22 - b2 * a12) / det;
      const dv = (a11 * b2 - a12 * b1) / det;
      u = Math.max(dom.u[0], Math.min(dom.u[1], u + du));
      v = Math.max(dom.v[0], Math.min(dom.v[1], v + dv));
      if (Math.abs(du) < 1e-12 * duSpan && Math.abs(dv) < 1e-12 * dvSpan) break;
    }
    const Q = evalS(u, v);
    const d = Math.hypot(Q[0] - p[0], Q[1] - p[1], Q[2] - p[2]);
    if (d < globalBest) globalBest = d;
  }
  return globalBest;
}

/**
 * Evaluate a frozen, unchanged set of independently measured offset residuals against a requested threshold.
 * Never alters or caps measured residuals based on the threshold, and rejects empty/unavailable measurements.
 */
function judgeFrozenResiduals(residuals, thresholdMM) {
  if (!Array.isArray(residuals) || residuals.length === 0) {
    return { pass: false, reason: 'EMPTY_MEASUREMENTS', sampleCount: 0, maxResidualMM: NaN, exceedingCount: 0 };
  }
  if (!Number.isFinite(thresholdMM) || thresholdMM < 0) {
    return { pass: false, reason: 'INVALID_THRESHOLD', sampleCount: residuals.length, maxResidualMM: NaN, exceedingCount: 0 };
  }
  let maxResidualMM = 0;
  let exceedingCount = 0;
  for (const r of residuals) {
    if (!Number.isFinite(r) || r < 0) {
      return { pass: false, reason: 'NON_FINITE_MEASUREMENT', sampleCount: residuals.length, maxResidualMM: NaN, exceedingCount: 0 };
    }
    if (r > maxResidualMM) maxResidualMM = r;
    if (r > thresholdMM) exceedingCount++;
  }
  return {
    pass: exceedingCount === 0,
    reason: exceedingCount === 0 ? 'WITHIN_BOUND' : 'EXCEEDS_THRESHOLD',
    sampleCount: residuals.length,
    maxResidualMM,
    exceedingCount,
  };
}

test('exact analytic controls: capsule (closed & one-end-opened) and planar box shell', () => {
  // 1. Revolved capsule: cylinder r=10, h=40 + two hemispherical ends (r=10), wall = 1 mm
  const capsuleSketch = {
    id: 'n0',
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'arc', start: [0, -10], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [10, 0] },
      { kind: 'arc', start: [10, 40], center: [0, 40], direction: 'ccw' },
      { kind: 'line', start: [0, 50] },
    ],
  };
  const revolve = { id: 'n1', kind: 'revolve', sketch: 'n0', axis: { origin: [0, 0], direction: 'y' }, angle: 360 };
  const openCap = evaluatePart([capsuleSketch, revolve, { id: 'sh', kind: 'shell', target: 'n1', thickness: 1, open: ['n1.side2'] }]).outputs[0];
  const openCheck = checkBrep(openCap.brep, { strict: true, pcurveSamples: 7 });
  assert.equal(openCheck.valid, true, JSON.stringify(openCheck.issues));
  // Closed-form exact volume: cylinder shell (10^2 - 9^2)*pi*40 + bottom hemisphere shell (2/3)*pi*(10^3 - 9^3)
  const expectedOpenCapsuleVol = Math.PI * (100 - 81) * 40 + (2 / 3) * Math.PI * (1000 - 729);
  const actualOpenCapsuleVol = massPropertiesOf(openCap).volume;
  assert.ok(
    Math.abs(actualOpenCapsuleVol - expectedOpenCapsuleVol) / expectedOpenCapsuleVol < 1e-9,
    `capsule open volume mismatch: ${actualOpenCapsuleVol} vs ${expectedOpenCapsuleVol}`,
  );

  // 2. Planar box control: 60x40x30 mm, open top, wall = 1.5 mm
  const box = evaluatePart([
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { id: 'b0', kind: 'extrude', sketch: 's0', height: 30 },
    { id: 'sh', kind: 'shell', target: 'b0', thickness: 1.5, open: ['b0.top'] },
  ]).outputs[0];
  const boxCheck = checkBrep(box.brep, { strict: true, pcurveSamples: 7 });
  assert.equal(boxCheck.valid, true, JSON.stringify(boxCheck.issues));
  const expectedBoxVol = 60 * 40 * 30 - 57 * 37 * 28.5;
  const actualBoxVol = massPropertiesOf(box).volume;
  assert.ok(Math.abs(actualBoxVol - expectedBoxVol) / expectedBoxVol < 1e-9);
});

test('mixed-face smooth NURBS lofted bottle (1.5 mm wall): 10,000+ independent residuals, ray-cast volume, strict validity, trimmed opening, and native save/open', () => {
  const bottleOnly = evaluatePart(BOTTLE_FEATURES).outputs[0];
  assert.equal(checkBrep(bottleOnly.brep, { strict: true }).valid, true);
  // Confirm mixed NURBS (degree 2x3) + planar (degree 1x1) face composition
  const nurbsSides = bottleOnly.brep.faces.filter(f => f.surface.degreeV === 3);
  const planarCaps = bottleOnly.brep.faces.filter(f => f.surface.degreeU === 1 && f.surface.degreeV === 1);
  assert.equal(nurbsSides.length, 4);
  assert.equal(planarCaps.length, 2);

  // Freeze one actual Shell output with 1.5 mm wall and open planar top
  const shellFeatures = [
    ...BOTTLE_FEATURES,
    { id: 'sh', kind: 'shell', target: 'bottle', thickness: 1.5, open: ['bottle.top'] },
  ];
  const snap = evaluatePart(shellFeatures);
  const shOut = snap.outputs[0];
  const brep = shOut.brep;

  // 1. Strict topological & geometric validity
  const report = checkBrep(brep, { strict: true, pcurveSamples: 7 });
  assert.equal(report.valid, true, JSON.stringify(report.issues));
  assert.equal(brep.bodies.length, 1);
  assert.equal(brep.bodies[0].kind, 'solid');
  assert.equal(brep.shells.length, 1);
  assert.equal(brep.shells[0].closed, true);
  assert.equal(report.topology[0].genus, 0);
  assert.equal(report.maximumVertexGap, 0);
  assert.equal(report.maximumPcurveGap, 0);

  // 2. Reported real offset deviation bound (never fabricated from tolerance)
  assert.ok(shOut.shellOffset, 'shellOffset report must be surfaced on mixed-face NURBS shell output');
  assert.ok(Number.isFinite(shOut.shellOffset.deviationMM) && shOut.shellOffset.deviationMM > 0);
  assert.ok(shOut.shellOffset.deviationMM <= shOut.shellOffset.targetMM);
  assert.ok(shOut.shellOffset.minRadiusMM > 1.5);

  // Direct regionShellWithReport API matches the evaluated part output bound
  const direct = regionShellWithReport(bottleOnly.brep, 1.5, new Set(['bottle.top']), 'sh');
  assert.equal(checkBrep(direct.brep, { strict: true }).valid, true);
  assert.equal(direct.report.deviationMM, shOut.shellOffset.deviationMM);

  // 3. Trimmed opening & exact planar floor offset
  const topFace = brep.faces.find(f => f.name === 'bottle.top');
  assert.ok(topFace, 'trimmed annular opening face bottle.top must remain');
  assert.equal(topFace.loops.length, 2, 'trimmed opening face must have outer + inner loop');
  const loops = new Map(brep.loops.map(l => [l.id, l]));
  const coedges = new Map(brep.coedges.map(c => [c.id, c]));
  const edges = new Map(brep.edges.map(e => [e.id, e]));
  const verts = new Map(brep.vertices.map(v => [v.id, v]));
  for (const lid of topFace.loops) {
    for (const cid of loops.get(lid).coedges) {
      for (const vid of edges.get(coedges.get(cid).edge).vertices) {
        assert.ok(Math.abs(verts.get(vid).point[2] - 80) < 1e-6, 'opening rim must lie on z=80');
      }
    }
  }
  const innerFloor = brep.faces.find(f => f.name === 'sh_p0.bottom');
  assert.ok(innerFloor, 'inner planar floor must exist');
  for (const lid of innerFloor.loops) {
    for (const cid of loops.get(lid).coedges) {
      for (const vid of edges.get(coedges.get(cid).edge).vertices) {
        assert.ok(Math.abs(verts.get(vid).point[2] - 1.5) < 1e-6, 'inner floor must be offset 1.5 mm above z=0');
      }
    }
  }

  // 4. Freeze ONE independent 10,000+ sample residual measurement across all inner NURBS faces
  const outerSides = buildOuterSampler(brep);
  const innerSides = brep.faces.filter(f => (f.name ?? '').startsWith('sh.in.bottle.side'));
  assert.ok(innerSides.length >= 16);
  const frozenResiduals = [];
  for (const f of innerSides) {
    const dom = surfaceDomain(f.surface);
    const evalS = surfaceEvaluator(f.surface);
    let zMin = Infinity;
    let zMax = -Infinity;
    for (const lid of f.loops) {
      for (const cid of loops.get(lid).coedges) {
        for (const vid of edges.get(coedges.get(cid).edge).vertices) {
          const z = verts.get(vid).point[2];
          if (z < zMin) zMin = z;
          if (z > zMax) zMax = z;
        }
      }
    }
    const n = 13;
    for (let i = 0; i < n; i++) {
      const u = dom.u[0] + ((dom.u[1] - dom.u[0]) * (i + 0.5)) / n;
      for (let j = 0; j < n; j++) {
        const v = dom.v[0] + ((dom.v[1] - dom.v[0]) * (j + 0.5)) / n;
        const p = evalS(u, v);
        if (p[2] < zMin + 0.05 || p[2] > zMax - 0.05) continue;
        const d = minDistanceToOuterSides(outerSides, p);
        frozenResiduals.push(Math.abs(d - 1.5));
      }
    }
  }
  Object.freeze(frozenResiduals);
  assert.ok(frozenResiduals.length >= 10_000, `expected >= 10,000 samples, got ${frozenResiduals.length}`);

  // Compare the EXACT SAME unchanged measurements against thresholds on each side of the measured maximum
  const passAtReported = judgeFrozenResiduals(frozenResiduals, shOut.shellOffset.deviationMM);
  assert.equal(passAtReported.pass, true, `measured max ${passAtReported.maxResidualMM} exceeded reported ${shOut.shellOffset.deviationMM}`);
  assert.ok(passAtReported.maxResidualMM > 0, 'non-trivial NURBS offset must have nonzero measured max residual');

  const passAbove = judgeFrozenResiduals(frozenResiduals, passAtReported.maxResidualMM * 1.5);
  assert.equal(passAbove.pass, true);
  assert.equal(passAbove.maxResidualMM, passAtReported.maxResidualMM);

  const failBelow = judgeFrozenResiduals(frozenResiduals, passAtReported.maxResidualMM * 0.5);
  assert.equal(failBelow.pass, false, 'threshold tighter than measured max MUST fail without altering measurements');
  assert.equal(failBelow.reason, 'EXCEEDS_THRESHOLD');
  assert.equal(failBelow.maxResidualMM, passAtReported.maxResidualMM);
  assert.ok(failBelow.exceedingCount > 0);

  const failTiny = judgeFrozenResiduals(frozenResiduals, 1e-9);
  assert.equal(failTiny.pass, false);
  assert.equal(failTiny.maxResidualMM, passAtReported.maxResidualMM);

  const failEmpty = judgeFrozenResiduals([], 0.05);
  assert.equal(failEmpty.pass, false);
  assert.equal(failEmpty.reason, 'EMPTY_MEASUREMENTS');

  // 5. Independent ray-cast volume integration oracle
  const kernelVol = massPropertiesOf(shOut).volume;
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 24 });
  const tree = triangleBvh(mesh.positions, mesh.indices);
  const N = 100;
  const lo = -28;
  const hi = 28;
  const cell = (hi - lo) / N;
  let rayVol = 0;
  for (let ix = 0; ix < N; ix++) {
    const x = lo + (ix + 0.5) * cell;
    for (let iy = 0; iy < N; iy++) {
      const y = lo + (iy + 0.5) * cell;
      let z = -5;
      const hits = [];
      for (let k = 0; k < 16; k++) {
        const t = rayHit(tree, [x, y, z], [0, 0, 1], 1e-6);
        if (!Number.isFinite(t)) break;
        z += t;
        hits.push(z);
        z += 1e-4;
      }
      if (hits.length % 2 === 0) {
        for (let k = 0; k < hits.length; k += 2) rayVol += (hits[k + 1] - hits[k]) * cell * cell;
      }
    }
  }
  const relVolErr = Math.abs(rayVol - kernelVol) / kernelVol;
  assert.ok(relVolErr < 0.0025, `ray-cast volume ${rayVol} diverged from kernel volume ${kernelVol} (relErr=${relVolErr})`);

  // 6. Native Save / Fresh Open round-trip via saveCadPart / loadCadPart
  const saved = saveCadPart(snap);
  const loadedSnap = loadCadPart(saved);
  const loadedOut = loadedSnap.outputs[0];
  assert.equal(checkBrep(loadedOut.brep, { strict: true, pcurveSamples: 7 }).valid, true);
  assert.equal(loadedOut.brep.faces.length, brep.faces.length);
  assert.ok(Math.abs(brepMassProperties(loadedOut.brep, 1, { segmentsPerQuarter: 32 }).volume - kernelVol) < 1e-6);
  assert.equal(loadedOut.shellOffset?.deviationMM, shOut.shellOffset.deviationMM);
});

test('mixed-face smooth NURBS shell supports narrowing necks and non-circular stadium/pill profiles', () => {
  // Narrowing neck (normal tilts upward into opening plane)
  const narrow = evaluatePart([
    { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 22 },
    { id: 's2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 26 },
    { id: 's3', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 16 },
    { id: 's4', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
    {
      id: 'bottle',
      kind: 'loft',
      smooth: true,
      sections: [
        { sketch: 's1', z: 0 },
        { sketch: 's2', z: 28 },
        { sketch: 's3', z: 58 },
        { sketch: 's4', z: 80 },
      ],
    },
    { id: 'sh', kind: 'shell', target: 'bottle', thickness: 1.5, open: ['bottle.top'] },
  ]).outputs[0];
  assert.equal(checkBrep(narrow.brep, { strict: true }).valid, true);
  assert.ok(narrow.shellOffset && narrow.shellOffset.deviationMM <= narrow.shellOffset.targetMM);

  // Non-circular stadium/pill smooth lofted bottle
  const pill = (rx, ry) => {
    const s = rx - ry;
    return [
      { kind: 'line', start: [-s, -ry] },
      { kind: 'arc', start: [s, -ry], center: [s, 0], direction: 'ccw' },
      { kind: 'line', start: [s, ry] },
      { kind: 'arc', start: [-s, ry], center: [-s, 0], direction: 'ccw' },
    ];
  };
  const pillBottle = evaluatePart([
    { id: 's1', kind: 'sketch', profile: 'loop', segments: pill(26, 16) },
    { id: 's2', kind: 'sketch', profile: 'loop', segments: pill(30, 19) },
    { id: 's3', kind: 'sketch', profile: 'loop', segments: pill(18, 12) },
    { id: 's4', kind: 'sketch', profile: 'loop', segments: pill(19, 13) },
    {
      id: 'bottle',
      kind: 'loft',
      smooth: true,
      sections: [
        { sketch: 's1', z: 0 },
        { sketch: 's2', z: 28 },
        { sketch: 's3', z: 58 },
        { sketch: 's4', z: 80 },
      ],
    },
    { id: 'sh', kind: 'shell', target: 'bottle', thickness: 1.5, open: ['bottle.top'] },
  ]).outputs[0];
  assert.equal(checkBrep(pillBottle.brep, { strict: true }).valid, true);
  assert.ok(pillBottle.shellOffset && pillBottle.shellOffset.deviationMM <= pillBottle.shellOffset.targetMM);
});

test('mixed-face NURBS shell clearly refuses folded, self-intersecting, and unsupported non-planar openings', () => {
  // Folded offset: thickness 14 mm > bottle minRadiusMM (~13.45 mm)
  assert.throws(
    () => evaluatePart([...BOTTLE_FEATURES, { id: 'sh', kind: 'shell', target: 'bottle', thickness: 14, open: ['bottle.top'] }]),
    err => err?.code === 'OFFSET_FOLDS' && /curves more tightly than the wall/i.test(err.message),
  );

  // Self-intersecting / wall too thick: thickness 25 mm > bottle neck radius (14 mm)
  assert.throws(
    () => evaluatePart([...BOTTLE_FEATURES, { id: 'sh', kind: 'shell', target: 'bottle', thickness: 25, open: ['bottle.top'] }]),
    err => err?.code === 'OFFSET_FOLDS' || err?.code === 'WALL_TOO_THIN' || err?.code === 'SHELL_NO_HOLLOW',
  );

  // Unsupported non-planar opening beside smooth region
  assert.throws(
    () => evaluatePart([...BOTTLE_FEATURES, { id: 'sh', kind: 'shell', target: 'bottle', thickness: 1.5, open: ['bottle.side0'] }]),
    err => err?.code === 'SHELL_OPENING_NOT_PLANAR' || err?.code === 'SHELL_REGIONS_SHARP' || err?.code === 'CAPABILITY',
  );
});

test('#5870: filleted elliptical extrusion shells via exact iso-box UV sub-patch clipping (open, closed, SE(3)-invariant, and excessive-wall refusal)', () => {
  const makeEllipseSegs = (rx, ry) => {
    const w = Math.SQRT1_2;
    const pts = [[rx, 0], [0, ry], [-rx, 0], [0, -ry]];
    const corners = [[rx, ry], [-rx, ry], [-rx, -ry], [rx, -ry]];
    return pts.map((start, k) => ({
      kind: 'nurbs',
      start,
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [start, corners[k], pts[(k + 1) % 4]],
      weights: [1, w, 1],
    }));
  };
  const baseFeatures = (plane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }) => [
    { id: 'ell', kind: 'sketch', plane, profile: 'loop', segments: makeEllipseSegs(36, 22) },
    { id: 'tray', kind: 'extrude', sketch: 'ell', height: 24 },
  ];
  const baseTray = evaluatePart(baseFeatures()).outputs[0].brep;
  const bottomEdges = baseTray.edges.filter(e => e.name?.includes('bottom')).map(e => e.name);
  assert.equal(bottomEdges.length, 4);

  // 1. Open-top shell on bottom-filleted ellipse tray (offsetShell path after exact iso-box UV clipping)
  const openSnap = evaluatePart([
    ...baseFeatures(),
    { id: 'fil', kind: 'fillet', target: 'tray', edges: bottomEdges, radius: 3.0 },
    { id: 'sh', kind: 'shell', target: 'fil', thickness: 2.5, open: ['tray.top'] },
  ]);
  const openOut = openSnap.outputs[0];
  assert.equal(checkBrep(openOut.brep, { strict: true }).valid, true);
  assert.ok(openOut.shellOffset && openOut.shellOffset.deviationMM <= openOut.shellOffset.targetMM);
  const openVol = brepMassProperties(openOut.brep, 1).volume;
  assert.ok(openVol > 15200 && openVol < 15600, `open-top elliptical shell vol=${openVol}`);
  const openBottom = openOut.brep.faces.find(f => f.name === 'tray.bottom');
  assert.ok(openBottom, 'expected surviving tray.bottom face');
  assert.equal(openBottom.surface.degreeU, 1);
  assert.equal(openBottom.surface.degreeV, 1);
  // Signed outward normal of tray.bottom must point strictly along [0, 0, -1] (never inverted)
  const faceOutwardNormal = (face) => {
    const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(face.surface);
    const ev = surfaceEvaluator(face.surface);
    const um = 0.5 * (u0 + u1), vm = 0.5 * (v0 + v1), du = 1e-4 * (u1 - u0), dv = 1e-4 * (v1 - v0);
    const p = ev(um, vm), pu = ev(um + du, vm), pv = ev(um, vm + dv);
    const su = [pu[0] - p[0], pu[1] - p[1], pu[2] - p[2]], sv = [pv[0] - p[0], pv[1] - p[1], pv[2] - p[2]];
    const cx = su[1] * sv[2] - su[2] * sv[1], cy = su[2] * sv[0] - su[0] * sv[2], cz = su[0] * sv[1] - su[1] * sv[0];
    const l = Math.hypot(cx, cy, cz), sgn = face.sense === 'reversed' ? -1 : 1;
    return [(cx / l) * sgn, (cy / l) * sgn, (cz / l) * sgn];
  };
  const bN = faceOutwardNormal(openBottom);
  assert.ok(bN[2] < -1 + 1e-6, `expected downward bottom normal [0,0,-1], got ${JSON.stringify(bN)}`);

  // 2. Closed hollow shell on bottom-filleted ellipse tray (regionShell + regionSlab path)
  const closedOut = evaluatePart([
    ...baseFeatures(),
    { id: 'fil', kind: 'fillet', target: 'tray', edges: bottomEdges, radius: 3.0 },
    { id: 'sh', kind: 'shell', target: 'fil', thickness: 2.5, open: [] },
  ]).outputs[0];
  assert.equal(checkBrep(closedOut.brep, { strict: true }).valid, true);
  const closedVol = brepMassProperties(closedOut.brep, 1).volume;
  // Adding the 2.5 mm top elliptical cap adds ~pi * 33.5 * 19.5 * 2.5 ≈ 5131 mm³
  assert.ok(Math.abs((closedVol - openVol) - 5114) < 60, `closed-open delta=${closedVol - openVol}`);

  // 3. Tilted off-origin SE(3) invariance: identical enclosed volume and rotated outward normal
  const tiltNormal = [0, -0.6, 0.8];
  const tiltX = [1, 0, 0];
  const tiltOpenOut = evaluatePart([
    ...baseFeatures({ origin: [15, -20, 30], normal: tiltNormal, xAxis: tiltX }),
    { id: 'fil', kind: 'fillet', target: 'tray', edges: bottomEdges, radius: 3.0 },
    { id: 'sh', kind: 'shell', target: 'fil', thickness: 2.5, open: ['tray.top'] },
  ]).outputs[0];
  assert.equal(checkBrep(tiltOpenOut.brep, { strict: true }).valid, true);
  const tiltVol = brepMassProperties(tiltOpenOut.brep, 1).volume;
  assert.ok(Math.abs(tiltVol - openVol) / openVol < 1e-5, `SE(3) drift: tiltVol=${tiltVol} vs openVol=${openVol}`);

  // 4. Excessive thickness (>= minor radius ry=22 & depth=24) refuses cleanly
  assert.throws(
    () => evaluatePart([
      ...baseFeatures(),
      { id: 'fil', kind: 'fillet', target: 'tray', edges: bottomEdges, radius: 3.0 },
      { id: 'sh', kind: 'shell', target: 'fil', thickness: 25.0, open: ['tray.top'] },
    ]),
    err => err?.code === 'OFFSET_FOLDS' || err?.code === 'WALL_TOO_THIN' || err?.code === 'SHELL_NO_HOLLOW' || /WALL_TOO_THIN|OFFSET_FOLDS|no hollow/i.test(String(err?.message)),
  );
});

test('#6210: mixed-count closed-spline loft smooth=true + shell preserves smooth NURBS B-Rep across open/closed/non-convex/holed/SE(3) regimes', () => {
  const closedSplineLoop = (pts) => {
    const n = pts.length, segs = [];
    for (let i = 0; i < n; i++) {
      const prev = pts[(i - 1 + n) % n], cur = pts[i], next = pts[(i + 1) % n];
      const p0 = [(prev[0] + cur[0]) / 2, (prev[1] + cur[1]) / 2];
      const p2 = [(cur[0] + next[0]) / 2, (cur[1] + next[1]) / 2];
      segs.push({ kind: 'nurbs', start: p0, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [p0, cur, p2], weights: [1, 1, 1] });
    }
    return segs;
  };
  const faceSignedNormal = (face) => {
    const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(face.surface);
    const ev = surfaceEvaluator(face.surface);
    const um = 0.5 * (u0 + u1), vm = 0.5 * (v0 + v1), du = 1e-4 * (u1 - u0), dv = 1e-4 * (v1 - v0);
    const p = ev(um, vm), pu = ev(um + du, vm), pv = ev(um, vm + dv);
    const su = [pu[0] - p[0], pu[1] - p[1], pu[2] - p[2]], sv = [pv[0] - p[0], pv[1] - p[1], pv[2] - p[2]];
    const cx = su[1] * sv[2] - su[2] * sv[1], cy = su[2] * sv[0] - su[0] * sv[2], cz = su[0] * sv[1] - su[1] * sv[0];
    const l = Math.hypot(cx, cy, cz), sgn = face.sense === 'reversed' ? -1 : 1;
    return [(cx / l) * sgn, (cy / l) * sgn, (cz / l) * sgn];
  };
  // 6 -> 12 -> 8 mixed-count closed splines
  const p6 = [[20, 0], [10, 17], [-10, 17], [-20, 0], [-10, -17], [10, -17]];
  const p12 = [[28, 0], [24, 14], [14, 24], [0, 28], [-14, 24], [-24, 14], [-28, 0], [-24, -14], [-14, -24], [0, -28], [14, -24], [24, -14]];
  const p8 = [[18, 0], [13, 13], [0, 18], [-13, 13], [-18, 0], [-13, -13], [0, -18], [13, -13]];
  const mixedLoftBase = () => [
    { id: 's0', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(p6) },
    { id: 's1', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(p12) },
    { id: 's2', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(p8) },
    { id: 'v', kind: 'loft', smooth: true, sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 40 }, { sketch: 's2', z: 80 }] },
  ];
  const solidVol = brepMassProperties(evaluatePart(mixedLoftBase()).outputs[0].brep, 1).volume;

  // 1. Open top, open bottom, open both, and closed cavity all remain smooth NURBS (zero mesh/facet fallback!)
  const vols = {};
  for (const [label, open, maxFaces, expShells] of [
    ['open-top', ['v.top'], 80, 1],
    ['open-bottom', ['v.bottom'], 80, 1],
    ['open-both', ['v.top', 'v.bottom'], 260, 1],
    ['closed', [], 80, 2],
  ]) {
    const out = evaluatePart([
      ...mixedLoftBase(),
      { id: 'sh', kind: 'shell', target: 'v', thickness: 3, open },
    ]).outputs[0].brep;
    assert.equal(out.source.family, 'shell', `${label}: expected family=shell, got ${out.source.family}`);
    assert.equal(out.faces.filter(isFacetFace).length, 0, `${label}: zero facet faces`);
    assert.ok(out.faces.length <= maxFaces, `${label}: expected <= ${maxFaces} smooth NURBS faces, got ${out.faces.length}`);
    assert.equal(out.shells.length, expShells, `${label}: shell count`);
    assert.equal(checkBrep(out, { strict: true }).valid, true, `${label}: strict B-Rep`);
    const vol = brepMassProperties(out, 1).volume;
    assert.ok(vol > 0.15 * solidVol && vol < 0.75 * solidVol, `${label}: vol=${vol} vs solid=${solidVol}`);
    vols[label] = vol;
    // Signed outward normals on kept outer caps
    if (!open.includes('v.bottom')) {
      const bot = out.faces.find(f => f.name === 'v.bottom');
      assert.ok(bot && faceSignedNormal(bot)[2] < -1 + 1e-6, `${label}: bottom normal must point -Z`);
    }
    if (!open.includes('v.top')) {
      const top = out.faces.find(f => f.name === 'v.top');
      assert.ok(top && faceSignedNormal(top)[2] > 1 - 1e-6, `${label}: top normal must point +Z`);
    }
    const rt = importStep(exportStep(out, { name: `mixed_${label}` }));
    const rtVol = brepMassProperties(rt, 1).volume;
    assert.ok(Math.abs(rtVol - vol) / vol <= 1e-6, `${label}: STEP RT relErr=${Math.abs(rtVol - vol) / vol}`);
  }
  assert.ok(vols['closed'] > vols['open-top'] && vols['open-top'] > vols['open-both'], 'closed > open-top > open-both volume ordering');

  // 2. Non-convex mixed-count closed spline (indented waist 6 -> 12 -> 8) + shell
  const p12Star = p12.map(([x, y], i) => (i % 2 === 1 ? [x * 0.78, y * 0.78] : [x, y]));
  const nonConvex = evaluatePart([
    { id: 's0', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(p6) },
    { id: 's1', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(p12Star) },
    { id: 's2', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(p8) },
    { id: 'v', kind: 'loft', smooth: true, sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 40 }, { sketch: 's2', z: 80 }] },
    { id: 'sh', kind: 'shell', target: 'v', thickness: 2.5, open: ['v.top'] },
  ]).outputs[0].brep;
  assert.equal(nonConvex.source.family, 'shell');
  assert.ok(nonConvex.faces.length <= 80);
  assert.equal(checkBrep(nonConvex, { strict: true }).valid, true);

  // 3. SE(3) tilted + translated invariance (off-origin tilted loft)
  const nTilt = [0, -0.4694715628, 0.8829475929];
  const tilted = evaluatePart([
    { id: 's0', kind: 'sketch', profile: 'loop', plane: { origin: [30, -20, 15], normal: nTilt, xAxis: [1, 0, 0] }, segments: closedSplineLoop(p6) },
    { id: 's1', kind: 'sketch', profile: 'loop', plane: { origin: [30, -20 + 40 * nTilt[1], 15 + 40 * nTilt[2]], normal: nTilt, xAxis: [1, 0, 0] }, segments: closedSplineLoop(p12) },
    { id: 's2', kind: 'sketch', profile: 'loop', plane: { origin: [30, -20 + 80 * nTilt[1], 15 + 80 * nTilt[2]], normal: nTilt, xAxis: [1, 0, 0] }, segments: closedSplineLoop(p8) },
    { id: 'v', kind: 'loft', smooth: true, sections: [{ sketch: 's0' }, { sketch: 's1' }, { sketch: 's2' }] },
    { id: 'sh', kind: 'shell', target: 'v', thickness: 3, open: ['v.cap1'] },
  ]).outputs[0].brep;
  assert.equal(tilted.source.family, 'shell');
  assert.equal(tilted.faces.filter(isFacetFace).length, 0);
  assert.equal(checkBrep(tilted, { strict: true }).valid, true);

  // 4. Non-finite, zero, negative, and over-thick wall thickness refusals
  for (const badT of [0, -3, ...makeNonFiniteValues()]) {
    assert.throws(
      () => evaluatePart([...mixedLoftBase(), { id: 'sh', kind: 'shell', target: 'v', thickness: badT, open: ['v.top'] }]),
      err => /PARAMETER|INPUT|positive|finite/i.test(String(err?.code) + ' ' + String(err?.message)),
    );
  }
  assert.throws(
    () => evaluatePart([...mixedLoftBase(), { id: 'sh', kind: 'shell', target: 'v', thickness: 25, open: ['v.top'] }]),
    err => /WALL_TOO_THIN|OFFSET_FOLDS|SHELL_NO_HOLLOW/i.test(String(err?.code) + ' ' + String(err?.message)),
  );

  // 5. Low-segment-count mixed-count smooth lofts (6->8->6 M=8, 4->6->4 M=6) rescue cleanly to smooth NURBS (no mesh fallback)
  const regPoly = (n, r) => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)]);
  for (const [label, counts, open] of [
    ['6->8->6 open-top', [6, 8, 6], ['v.top']],
    ['6->8->6 open-bottom', [6, 8, 6], ['v.bottom']],
    ['6->8->6 closed', [6, 8, 6], []],
    ['4->6->4 open-top', [4, 6, 4], ['v.top']],
  ]) {
    const out = evaluatePart([
      { id: 's0', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(regPoly(counts[0], 20)) },
      { id: 's1', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(regPoly(counts[1], 26)) },
      { id: 's2', kind: 'sketch', profile: 'loop', segments: closedSplineLoop(regPoly(counts[2], 18)) },
      { id: 'v', kind: 'loft', smooth: true, sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 40 }, { sketch: 's2', z: 80 }] },
      { id: 'sh', kind: 'shell', target: 'v', thickness: 3, open },
    ]).outputs[0].brep;
    assert.equal(out.source.family, 'shell', `${label}: expected family=shell, got ${out.source.family}`);
    assert.equal(out.faces.filter(isFacetFace).length, 0, `${label}: zero facet faces`);
    assert.ok(out.faces.length <= 60, `${label}: expected <= 60 smooth NURBS faces, got ${out.faces.length}`);
    assert.equal(checkBrep(out, { strict: true }).valid, true, `${label}: strict B-Rep`);
    const vol = brepMassProperties(out, 1).volume;
    const rtVol = brepMassProperties(importStep(exportStep(out, { name: label.replace(/\W+/g, '_') })), 1).volume;
    assert.ok(Math.abs(rtVol - vol) / vol <= 1e-6, `${label}: STEP RT relErr=${Math.abs(rtVol - vol) / vol}`);
  }

  // 6. alignG1DerivativePair refuses non-finite coordinates and non-positive / non-finite derivative scales
  const pA = [0, 0, 0], pM = [1, 0, 0], pB = [2, 0, 0], qA = [0, 1, 0], qM = [1, 1, 0], qB = [2, 1.1, 0];
  const aligned = alignG1DerivativePair(pA, pM, pB, qA, qM, qB, 1, 1);
  assert.ok(aligned && aligned[0].every(Number.isFinite) && aligned[1].every(Number.isFinite));
  for (const bad of [0, -1, ...makeNonFiniteValues()]) {
    assert.equal(alignG1DerivativePair(pA, pM, pB, qA, qM, qB, bad, 1), null, `kA=${bad} must return null`);
    assert.equal(alignG1DerivativePair(pA, pM, pB, qA, qM, qB, 1, bad), null, `kB=${bad} must return null`);
  }
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.equal(alignG1DerivativePair(pA, pM, pB, [bad, 1, 0], qM, qB, 1, 1), null, `qA=${bad} must return null`);
    assert.equal(alignG1DerivativePair(pA, pM, pB, qA, [1, bad, 0], qB, 1, 1), null, `qM=${bad} must return null`);
    assert.equal(alignG1DerivativePair(pA, pM, pB, qA, qM, [2, bad, 0], 1, 1), null, `qB=${bad} must return null`);
  }
});

test('#4942 Phase 4: smooth spline loft -> rolling-ball fillet -> shell preserves watertight NURBS B-Rep across open/closed/SE(3) and refuses t >= r with OFFSET_FOLDS', () => {
  const closedSpline = (pts) => {
    const n = pts.length;
    return Array.from({ length: n }, (_, i) => {
      const a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n];
      const p0 = [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])];
      const p2 = [0.5 * (b[0] + c[0]), 0.5 * (b[1] + c[1])];
      return { kind: 'nurbs', start: p0, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [p0, b, p2], weights: [1, 1, 1] };
    });
  };
  const s0 = closedSpline([[-14, 0], [0, 0], [14, 0], [12, 18], [-12, 18]]);
  const s1 = closedSpline([[-20, 0], [-8, 0], [8, 0], [20, 0], [18, 24], [0, 28], [-18, 24]]);
  const s2 = closedSpline([[-12, 0], [0, 0], [12, 0], [10, 16], [-10, 16]]);
  const baseFeats = (plane) => [
    { id: 'k0', kind: 'sketch', profile: 'loop', ...(plane ? { plane } : {}), segments: s0 },
    { id: 'k1', kind: 'sketch', profile: 'loop', ...(plane ? { plane } : {}), segments: s1 },
    { id: 'k2', kind: 'sketch', profile: 'loop', ...(plane ? { plane } : {}), segments: s2 },
    { id: 'lf', kind: 'loft', smooth: true, sections: [{ sketch: 'k0', z: -30 }, { sketch: 'k1', z: 0 }, { sketch: 'k2', z: 30 }] },
  ];

  const lfBrep = evaluatePart(baseFeats()).outputs[0].brep;
  const faceOfLoop = new Map(lfBrep.loops.map(lp => [lp.id, lp.face]));
  const edgeById = new Map(lfBrep.edges.map(e => [e.id, e]));
  const capEdges = (capName) => {
    const fid = lfBrep.faces.find(f => f.name === capName).id;
    return [...new Set(lfBrep.coedges.filter(c => faceOfLoop.get(c.loop) === fid).map(c => c.edge))].map(id => edgeById.get(id).name);
  };
  const topEdges = capEdges('lf.top');
  const botEdges = capEdges('lf.bottom');

  const flTop = evaluatePart([...baseFeats(), { id: 'fl', kind: 'fillet', target: 'lf', edges: topEdges, radius: 1.5 }]).outputs[0].brep;
  const flTopArea = brepSurfaceArea(flTop);

  // 1. 1-cap filleted loft -> open=bottom, open=top, and closed shell (t = 1.0 < r = 1.5)
  let volOpenBottom = 0;
  for (const [label, open, expectedShells] of [
    ['1-cap open=bottom', ['lf.bottom'], 1],
    ['1-cap open=top', ['lf.top'], 1],
    ['1-cap closed', [], 2],
  ]) {
    const sh = evaluatePart([
      ...baseFeats(),
      { id: 'fl', kind: 'fillet', target: 'lf', edges: topEdges, radius: 1.5 },
      { id: 'sh', kind: 'shell', target: 'fl', thickness: 1.0, open },
    ]).outputs[0].brep;
    assert.equal(checkBrep(sh, { strict: true }).valid, true, `${label}: strict B-Rep failed`);
    assert.equal(sh.faces.filter(isFacetFace).length, 0, `${label}: must stay smooth NURBS (0 facets)`);
    assert.equal(sh.shells.length, expectedShells, `${label}: shell count mismatch`);
    const vol = brepMassProperties(sh, 1).volume;
    if (label === '1-cap open=bottom') volOpenBottom = vol;
    assert.ok(vol > 0.75 * flTopArea * 1.0 && vol < 1.05 * flTopArea * 1.0, `${label}: volume ${vol} outside thin-wall parity band`);
    const rtBrep = importStep(exportStep(sh, { name: label.replace(/\W+/g, '_') }));
    assert.equal(checkBrep(rtBrep, { strict: true }).valid, true, `${label}: STEP RT strict failed`);
    const rtVol = brepMassProperties(rtBrep, 1).volume;
    assert.ok(Math.abs(rtVol - vol) / vol <= 1e-6, `${label}: STEP RT volRelErr=${Math.abs(rtVol - vol) / vol}`);
  }

  // 2. 2-cap filleted loft -> open=top shell (t = 1.0 < r = 1.5) with zero Booleans & exact STEP RT
  const flBothOpenTop = evaluatePart([
    ...baseFeats(),
    { id: 'fl', kind: 'fillet', target: 'lf', edges: [...botEdges, ...topEdges], radius: 1.5 },
    { id: 'sh', kind: 'shell', target: 'fl', thickness: 1.0, open: ['lf.top'] },
  ]).outputs[0].brep;
  assert.equal(flBothOpenTop.source.family, 'shell');
  assert.equal(flBothOpenTop.shells.length, 1);
  assert.equal(flBothOpenTop.faces.filter(isFacetFace).length, 0);
  assert.equal(checkBrep(flBothOpenTop, { strict: true }).valid, true);
  const volBoth = brepMassProperties(flBothOpenTop, 1).volume;
  const rtBoth = brepMassProperties(importStep(exportStep(flBothOpenTop, { name: 'fl_both_open_top' })), 1).volume;
  assert.ok(Math.abs(rtBoth - volBoth) / volBoth <= 1e-6);

  // Verify signed outward normal on outer bottom cap and signed inward-pointing cavity normal on inner bottom cap
  const outerBot = flBothOpenTop.faces.find(f => f.name === 'lf.bottom');
  const innerBot = flBothOpenTop.faces.find(f => f.name?.endsWith('.in.lf.bottom'));
  assert.ok(outerBot && innerBot);
  const signedNz = (face) => {
    const dom = surfaceDomain(face.surface);
    const { du, dv } = evaluateSurfaceD1(face.surface, 0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1]));
    const nx = du[1] * dv[2] - du[2] * dv[1], ny = du[2] * dv[0] - du[0] * dv[2], nz = du[0] * dv[1] - du[1] * dv[0];
    return (face.sense === 'reversed' ? -1 : 1) * nz / Math.hypot(nx, ny, nz);
  };
  assert.ok(signedNz(outerBot) <= -(1 - 1e-6), `expected outer bottom normal [0,0,-1], got nz=${signedNz(outerBot)}`);
  assert.ok(signedNz(innerBot) >= 1 - 1e-6, `expected inner bottom cavity normal [0,0,+1], got nz=${signedNz(innerBot)}`);

  // 3. SE(3) off-origin tilted frame invariance on 1-cap loft -> fillet -> shell
  const se3Plane = { origin: [32, -18, 21], normal: [-0.6, 0.48, 0.64], xAxis: [0.8, 0.36, 0.48] };
  const shTilted = evaluatePart([
    ...baseFeats(se3Plane),
    { id: 'fl', kind: 'fillet', target: 'lf', edges: topEdges, radius: 1.5 },
    { id: 'sh', kind: 'shell', target: 'fl', thickness: 1.0, open: ['lf.bottom'] },
  ]).outputs[0].brep;
  assert.equal(checkBrep(shTilted, { strict: true }).valid, true);
  const volTilted = brepMassProperties(shTilted, 1).volume;
  assert.ok(Math.abs(volTilted - volOpenBottom) / volOpenBottom <= 1e-5, `SE(3) volume invariance drift ${Math.abs(volTilted - volOpenBottom) / volOpenBottom}`);

  // 4. t >= r (e.g. t = 2.0 >= r = 1.5) refuses cleanly with [OFFSET_FOLDS], never [SHELL_FACE_KIND] or mesh corruption
  for (const [edges, open] of [[topEdges, ['lf.bottom']], [[...botEdges, ...topEdges], ['lf.top']]]) {
    assert.throws(
      () => evaluatePart([
        ...baseFeats(),
        { id: 'fl', kind: 'fillet', target: 'lf', edges, radius: 1.5 },
        { id: 'sh', kind: 'shell', target: 'fl', thickness: 2.0, open },
      ]),
      err => /OFFSET_FOLDS/.test(String(err?.code) + ' ' + String(err?.message)),
    );
  }
});

test('#6231: tapered rounded-rect loft smooth=true + bottom fillet converges without 4096-station stall and shells watertight with compact cells', () => {
  const roundedRectSegs = (w, h, r) => {
    const hw = w / 2, hh = h / 2;
    return [
      { kind: 'line', start: [-(hw - r), -hh] },
      { kind: 'arc', start: [hw - r, -hh], center: [hw - r, -(hh - r)], direction: 'ccw' },
      { kind: 'line', start: [hw, -(hh - r)] },
      { kind: 'arc', start: [hw, hh - r], center: [hw - r, hh - r], direction: 'ccw' },
      { kind: 'line', start: [hw - r, hh] },
      { kind: 'arc', start: [-(hw - r), hh], center: [-(hw - r), hh - r], direction: 'ccw' },
      { kind: 'line', start: [-hw, hh - r] },
      { kind: 'arc', start: [-hw, -(hh - r)], center: [-(hw - r), -(hh - r)], direction: 'ccw' },
    ];
  };
  const loftFeats = (plane) => [
    { id: 's0', kind: 'sketch', profile: 'loop', ...(plane ? { plane } : {}), segments: roundedRectSegs(50, 30, 4) },
    { id: 's1', kind: 'sketch', profile: 'loop', ...(plane ? { plane } : {}), segments: roundedRectSegs(36, 22, 6) },
    { id: 'lf', kind: 'loft', sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 35 }], smooth: true },
  ];

  const base = evaluatePart(loftFeats()).outputs[0].brep;
  const faceOfLoop = new Map(base.loops.map(lp => [lp.id, lp.face]));
  const edgeById = new Map(base.edges.map(e => [e.id, e]));
  const botFid = base.faces.find(f => f.name === 'lf.bottom').id;
  const botEdges = [...new Set(base.coedges.filter(c => faceOfLoop.get(c.loop) === botFid).map(c => c.edge))].map(id => edgeById.get(id).name);
  assert.equal(botEdges.length, 8);

  // 1. Bottom fillet r=3 + open-top shell t=2.5 (t < r): watertight smooth NURBS, compact face count, exact STEP RT
  const sh = evaluatePart([
    ...loftFeats(),
    { id: 'fl', kind: 'fillet', target: 'lf', edges: botEdges, radius: 3 },
    { id: 'sh', kind: 'shell', target: 'fl', thickness: 2.5, open: ['lf.top'] },
  ]).outputs[0].brep;
  assert.equal(checkBrep(sh, { strict: true }).valid, true, 'tapered rounded-rect bottom-fillet shell strict B-Rep failed');
  assert.equal(sh.faces.filter(isFacetFace).length, 0);
  assert.ok(sh.faces.length < 150, `expected compact offset cell count (< 150), got ${sh.faces.length}`);
  const vol = brepMassProperties(sh, 1).volume;
  const rtBrep = importStep(exportStep(sh, { name: 'tapered_rrect_fillet_shell' }));
  assert.equal(checkBrep(rtBrep, { strict: true }).valid, true);
  const rtVol = brepMassProperties(rtBrep, 1).volume;
  assert.ok(Math.abs(rtVol - vol) / vol <= 1e-6, `STEP RT drift ${Math.abs(rtVol - vol) / vol}`);

  // 2. SE(3) off-origin tilted frame invariance
  const tiltedPlane = { origin: [-24, 38, 17], normal: [0.6, -0.48, 0.64], xAxis: [0.8, 0.36, -0.48] };
  const shTilted = evaluatePart([
    ...loftFeats(tiltedPlane),
    { id: 'fl', kind: 'fillet', target: 'lf', edges: botEdges, radius: 3 },
    { id: 'sh', kind: 'shell', target: 'fl', thickness: 2.5, open: ['lf.top'] },
  ]).outputs[0].brep;
  assert.equal(checkBrep(shTilted, { strict: true }).valid, true);
  const volTilted = brepMassProperties(shTilted, 1).volume;
  assert.ok(Math.abs(volTilted - vol) / vol <= 1e-5, `SE(3) drift ${Math.abs(volTilted - vol) / vol}`);

  // 3. t >= r (t=3.5 >= r=3) refuses cleanly with [OFFSET_FOLDS]
  assert.throws(
    () => evaluatePart([
      ...loftFeats(),
      { id: 'fl', kind: 'fillet', target: 'lf', edges: botEdges, radius: 3 },
      { id: 'sh', kind: 'shell', target: 'fl', thickness: 3.5, open: ['lf.top'] },
    ]),
    err => /OFFSET_FOLDS/.test(String(err?.code) + ' ' + String(err?.message)),
  );
});

test('#6267: tapered rounded-polygon loft(corner_r) shells cleanly without side0<->side7 false [WALL_TOO_THIN] across open/steep/L/U/barrelled/SE(3) regimes', () => {
  // Helper to build a G1-tangent closed polygon with corner_r fillet arcs (line + rational arc loop).
  const roundedPolygonLoop = (pts, r) => {
    const n = pts.length;
    const segs = [];
    const corners = pts.map((p, i) => {
      const prev = pts[(i - 1 + n) % n];
      const next = pts[(i + 1) % n];
      const uInX = p[0] - prev[0], uInY = p[1] - prev[1];
      const lIn = Math.hypot(uInX, uInY);
      const uOutX = next[0] - p[0], uOutY = next[1] - p[1];
      const lOut = Math.hypot(uOutX, uOutY);
      const inX = uInX / lIn, inY = uInY / lIn;
      const outX = uOutX / lOut, outY = uOutY / lOut;
      const crossZ = inX * outY - inY * outX;
      const dir = crossZ >= 0 ? 'ccw' : 'cw';
      const cosT = Math.max(-1, Math.min(1, inX * outX + inY * outY));
      const theta = Math.acos(cosT);
      const sb = r * Math.tan(theta / 2);
      const start = [p[0] - sb * inX, p[1] - sb * inY];
      const end = [p[0] + sb * outX, p[1] + sb * outY];
      const sgn = dir === 'ccw' ? 1 : -1;
      const center = [start[0] - sgn * r * inY, start[1] + sgn * r * inX];
      return { start, end, center, dir };
    });
    for (let i = 0; i < n; i++) {
      const cur = corners[i], next = corners[(i + 1) % n];
      segs.push({ kind: 'arc', start: cur.start, end: cur.end, center: cur.center, direction: cur.dir });
      segs.push({ kind: 'line', start: cur.end, end: next.start });
    }
    return segs;
  };

  const rectPts = (hx, hy) => [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]];
  const baseLoft = (plane) => [
    { id: 's0', kind: 'sketch', ...(plane ? { plane } : {}), profile: 'loop', segments: roundedPolygonLoop(rectPts(20, 15), 4) },
    { id: 's1', kind: 'sketch', ...(plane ? { plane } : {}), profile: 'loop', segments: roundedPolygonLoop(rectPts(14, 11), 3) },
    { id: 'lf', kind: 'loft', smooth: true, sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 25 }] },
  ];

  const outerVol = brepMassProperties(evaluatePart(baseLoft()).outputs[0].brep, 1).volume;
  assert.ok(outerVol > 21900 && outerVol < 22200, `expected outer volume ~22035 mm^3, got ${outerVol}`);

  // 1. Exact #6267 repro: t=1.0 and t=2.0 with open=top and open=bottom
  const vols = {};
  for (const openFace of ['lf.top', 'lf.bottom']) {
    for (const t of [1.0, 2.0]) {
      const sh = evaluatePart([
        ...baseLoft(),
        { id: 'sh', kind: 'shell', target: 'lf', thickness: t, open: [openFace] },
      ]).outputs[0].brep;
      assert.equal(checkBrep(sh, { strict: true }).valid, true, `open=${openFace} t=${t} strict B-Rep failed`);
      assert.equal(sh.shells.length, 1, `open=${openFace} t=${t} must have 1 closed shell`);
      assert.equal(sh.faces.filter(isFacetFace).length, 0, `open=${openFace} t=${t} must stay smooth NURBS`);
      const vol = brepMassProperties(sh, 1).volume;
      assert.ok(vol > 0 && vol < outerVol, `open=${openFace} t=${t} volume ${vol} out of bounds`);
      vols[`${openFace}:${t}`] = vol;
      const rt = importStep(exportStep(sh, { name: `loft6267_${openFace.replace('.', '_')}_t${t}` }));
      assert.equal(checkBrep(rt, { strict: true }).valid, true);
      const rtVol = brepMassProperties(rt, 1).volume;
      assert.ok(Math.abs(rtVol - vol) / vol < 1e-6, `STEP RT relErr=${Math.abs(rtVol - vol) / vol}`);
    }
  }
  // Quantitative parity: open=top keeps larger bottom floor (~1186 mm^2) vs open=bottom smaller top floor (~608 mm^2)
  assert.ok(vols['lf.top:1'] > vols['lf.bottom:1'] + 450 && vols['lf.top:1'] < vols['lf.bottom:1'] + 580);
  assert.ok(vols['lf.top:2'] > vols['lf.top:1'] * 1.7 && vols['lf.top:2'] < vols['lf.top:1'] * 2.0);
  assert.ok(vols['lf.bottom:2'] > vols['lf.bottom:1'] * 1.7 && vols['lf.bottom:2'] < vols['lf.bottom:1'] * 2.0);

  // 2. Steep taper (40x30 r=4 -> 18x14 r=3) exercises iso-ruling continuation without elliptical arc pinch
  const steepSh = evaluatePart([
    { id: 's0', kind: 'sketch', profile: 'loop', segments: roundedPolygonLoop(rectPts(20, 15), 4) },
    { id: 's1', kind: 'sketch', profile: 'loop', segments: roundedPolygonLoop(rectPts(9, 7), 3) },
    { id: 'lf', kind: 'loft', smooth: true, sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 25 }] },
    { id: 'sh', kind: 'shell', target: 'lf', thickness: 1.5, open: ['lf.top'] },
  ]).outputs[0].brep;
  assert.equal(checkBrep(steepSh, { strict: true }).valid, true);
  assert.equal(steepSh.shells.length, 1);
  assert.equal(steepSh.faces.filter(isFacetFace).length, 0);

  // 3. Non-convex L-shape and U-shape (empty star kernel) corner_r lofts shell cleanly
  const lPts0 = [[0, 0], [30, 0], [30, 12], [12, 12], [12, 30], [0, 30]];
  const lPts1 = [[2, 2], [28, 2], [28, 11], [11, 11], [11, 28], [2, 28]];
  const uPts0 = [[0, 0], [36, 0], [36, 24], [26, 24], [26, 10], [10, 10], [10, 24], [0, 24]];
  const uPts1 = [[1, 1], [35, 1], [35, 23], [27, 23], [27, 11], [9, 11], [9, 23], [1, 23]];
  for (const [label, p0, r0, p1, r1, t] of [
    ['nonconvex-L', lPts0, 3.0, lPts1, 2.5, 1.2],
    ['nonconvex-U', uPts0, 2.5, uPts1, 2.0, 1.0],
  ]) {
    const sh = evaluatePart([
      { id: 's0', kind: 'sketch', profile: 'loop', segments: roundedPolygonLoop(p0, r0) },
      { id: 's1', kind: 'sketch', profile: 'loop', segments: roundedPolygonLoop(p1, r1) },
      { id: 'lf', kind: 'loft', smooth: true, sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 20 }] },
      { id: 'sh', kind: 'shell', target: 'lf', thickness: t, open: ['lf.top'] },
    ]).outputs[0].brep;
    assert.equal(checkBrep(sh, { strict: true }).valid, true, `${label} strict B-Rep failed`);
    assert.equal(sh.shells.length, 1);
    assert.equal(sh.faces.filter(isFacetFace).length, 0);
  }

  // 4. 3-station curved/barrelled corner_r loft (degreeV >= 2) exercises non-ruled line-to-curve G1 alignment
  const barrelSh = evaluatePart([
    { id: 's0', kind: 'sketch', profile: 'loop', segments: roundedPolygonLoop(rectPts(18, 14), 4) },
    { id: 's1', kind: 'sketch', profile: 'loop', segments: roundedPolygonLoop(rectPts(22, 17), 4.5) },
    { id: 's2', kind: 'sketch', profile: 'loop', segments: roundedPolygonLoop(rectPts(15, 12), 3.5) },
    { id: 'lf', kind: 'loft', smooth: true, sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 14 }, { sketch: 's2', z: 28 }] },
    { id: 'sh', kind: 'shell', target: 'lf', thickness: 1.2, open: ['lf.top'] },
  ]).outputs[0].brep;
  assert.equal(checkBrep(barrelSh, { strict: true }).valid, true, '3-station barrelled corner_r loft strict B-Rep failed');
  assert.equal(barrelSh.shells.length, 1);
  assert.equal(barrelSh.faces.filter(isFacetFace).length, 0);

  // 5. SE(3) tilted off-origin frame invariance
  const tiltedPlane = { origin: [-18, 25, 11], normal: [0.6, -0.48, 0.64], xAxis: [0.8, 0.36, -0.48] };
  const shAxis = evaluatePart([...baseLoft(), { id: 'sh', kind: 'shell', target: 'lf', thickness: 1.5, open: ['lf.top'] }]).outputs[0].brep;
  const shTilt = evaluatePart([...baseLoft(tiltedPlane), { id: 'sh', kind: 'shell', target: 'lf', thickness: 1.5, open: ['lf.top'] }]).outputs[0].brep;
  assert.equal(checkBrep(shTilt, { strict: true }).valid, true);
  const vAxis = brepMassProperties(shAxis, 1).volume;
  const vTilt = brepMassProperties(shTilt, 1).volume;
  assert.ok(Math.abs(vTilt - vAxis) / vAxis <= 1e-5, `SE(3) drift ${Math.abs(vTilt - vAxis) / vAxis}`);

  // 6. Genuine refusals remain strictly enforced ([OFFSET_FOLDS], [WALL_TOO_THIN], non-finite/non-positive)
  for (const badT of [4.0, 12.0]) {
    assert.throws(
      () => evaluatePart([...baseLoft(), { id: 'sh', kind: 'shell', target: 'lf', thickness: badT, open: ['lf.top'] }]),
      err => /OFFSET_FOLDS|WALL_TOO_THIN/.test(String(err?.code) + ' ' + String(err?.message)),
      `t=${badT} must refuse`,
    );
  }
  for (const [h, open] of [[3.5, []], [1.5, ['lf.top']]]) {
    assert.throws(
      () => evaluatePart([
        { id: 's0', kind: 'sketch', profile: 'loop', segments: roundedPolygonLoop(rectPts(20, 15), 4) },
        { id: 's1', kind: 'sketch', profile: 'loop', segments: roundedPolygonLoop(rectPts(18, 13), 4) },
        { id: 'lf', kind: 'loft', smooth: true, sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: h }] },
        { id: 'sh', kind: 'shell', target: 'lf', thickness: 2.0, open },
      ]),
      err => /WALL_TOO_THIN/.test(String(err?.code) + ' ' + String(err?.message)),
      `thin loft h=${h} open=${open.join(',')} must refuse WALL_TOO_THIN`,
    );
  }
  for (const badT of [0, -1, ...makeNonFiniteValues()]) {
    assert.throws(
      () => evaluatePart([...baseLoft(), { id: 'sh', kind: 'shell', target: 'lf', thickness: badT, open: ['lf.top'] }]),
      err => /PARAMETER|INPUT|positive|finite/i.test(String(err?.code) + ' ' + String(err?.message)),
    );
  }
});
