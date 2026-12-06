import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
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
