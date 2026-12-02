import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BrepError,
  CadNurbsLimits,
  CadNumericPolicy,
  brepMassProperties,
  brepSurfaceArea,
  checkBrep,
  compareValidationProperties,
  curveDomain,
  curveEvaluator,
  evaluateCadPart,
  evaluateCurve,
  evaluateCurveD1,
  evaluateCurveD2,
  evaluateSurface,
  evaluateSurfaceD1,
  evaluateSurfaceD2,
  exportStep,
  importStep,
  importStepWithReport,
  sewSolid,
  stepValidationProperties,
  surfaceDomain,
  surfaceEvaluator,
  validateCurve,
  validateSurface,
} from '../dist/index.js';
import { surfaceEvaluatorInto } from '../dist/core/math.js';
import { surfaceSnapshot } from '../dist/api/surface-snapshot.js';
import {
  splitCurveAtParameterExact,
  splitSurfaceAtParameterExact,
  surfaceIsoCurveExact,
} from '../dist/io/step-nurbs-split.js';
import { exactRationalEvaluateCurve, exactRationalEvaluateSurface } from './nurbs-rational-oracle.mjs';

function lcg(seed) {
  let s = BigInt(seed);
  return () => {
    s = (s * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n);
    return Number((s >> 11n) & ((1n << 53n) - 1n)) / (2 ** 53);
  };
}

function makeRandomClampedKnots(degree, count, rand, allowMultiplicity = true) {
  const domainStart = (rand() - 0.5) * 40;
  const domainSpan = 1 + rand() * 50;
  const left = domainStart;
  const right = domainStart + domainSpan;
  const interiorTarget = count - degree - 1;
  const interior = [];
  let t = left;
  while (interior.length < interiorTarget) {
    const remaining = interiorTarget - interior.length;
    const step = (right - t) * (0.05 + 0.75 * rand()) / Math.max(1, remaining);
    t = Math.min(right - 1e-6 * domainSpan, t + Math.max(1e-5 * domainSpan, step));
    if (!(t > left && t < right)) break;
    const mult = allowMultiplicity && rand() < 0.25 ? Math.min(degree, 1 + Math.floor(rand() * Math.min(3, remaining))) : 1;
    for (let m = 0; m < mult && interior.length < interiorTarget; m++) interior.push(t);
  }
  while (interior.length < interiorTarget) {
    const prev = interior.length ? interior[interior.length - 1] : left;
    interior.push(prev + (right - prev) * 0.5);
  }
  return [...Array(degree + 1).fill(left), ...interior, ...Array(degree + 1).fill(right)];
}

function makeRandomCurve(degree, count, rational, seed) {
  const rand = lcg(seed);
  const knots = makeRandomClampedKnots(degree, count, rand, true);
  const controlPoints = Array.from({ length: count }, (_, i) => [
    i * 2.5 + (rand() - 0.5) * 8,
    Math.sin(i * 0.37) * 10 + (rand() - 0.5) * 6,
    Math.cos(i * 0.29) * 5 + (rand() - 0.5) * 4,
  ]);
  const weights = Array.from({ length: count }, () => (rational ? 0.25 + rand() * 3.75 : 1));
  return { kind: 'curve', id: `c_${degree}_${count}`, degree, knots, controlPoints, weights };
}

function makeRandomSurface(degreeU, degreeV, nu, nv, rational, seed) {
  const rand = lcg(seed);
  const knotsU = makeRandomClampedKnots(degreeU, nu, rand, true);
  const knotsV = makeRandomClampedKnots(degreeV, nv, rand, true);
  const controlPoints = Array.from({ length: nu }, (_, i) =>
    Array.from({ length: nv }, (_, j) => [
      i * 3.1 + (rand() - 0.5) * 2.4,
      j * 2.7 + (rand() - 0.5) * 2.4,
      4 * Math.sin(i * 0.31) * Math.cos(j * 0.23) + (rand() - 0.5) * 3,
    ]));
  const weights = Array.from({ length: nu }, () =>
    Array.from({ length: nv }, () => (rational ? 0.3 + rand() * 3.5 : 1)));
  return { kind: 'surface', id: `s_${degreeU}x${degreeV}_${nu}x${nv}`, degreeU, degreeV, knotsU, knotsV, controlPoints, weights };
}

function maxRelativeError(actual, oracle) {
  let err = 0;
  for (let k = 0; k < 3; k++) {
    const scale = Math.max(1, Math.abs(oracle[0]), Math.abs(oracle[1]), Math.abs(oracle[2]));
    err = Math.max(err, Math.abs(actual[k] - oracle[k]) / scale);
  }
  return err;
}

function makePlanarBoundaryBumpSurface(width, height, baseZ, nu, nv, degreeU, degreeV, amplitude, id = 'bump_top') {
  const clamp = (n, p, span) => [
    ...Array(p + 1).fill(0),
    ...Array.from({ length: n - p - 1 }, (_, i) => ((i + 1) * span) / (n - p)),
    ...Array(p + 1).fill(span),
  ];
  const greville = (knots, n, p) =>
    Array.from({ length: n }, (_, i) => {
      let s = 0;
      for (let r = 1; r <= p; r++) s += knots[i + r];
      return s / p;
    });
  const knotsU = clamp(nu, degreeU, width);
  const knotsV = clamp(nv, degreeV, height);
  const gu = greville(knotsU, nu, degreeU);
  const gv = greville(knotsV, nv, degreeV);
  const controlPoints = gu.map((x, i) =>
    gv.map((y, j) => {
      // Zero height offset on boundary ring (i <= 0 or i >= nu-1 or j <= 0 or j >= nv-1)
      // keeps all 4 boundary isoparametric curves strictly planar at z = baseZ!
      const sx = i === 0 || i === nu - 1 ? 0 : Math.sin((Math.PI * x) / width);
      const sy = j === 0 || j === nv - 1 ? 0 : Math.sin((Math.PI * y) / height);
      const wave = 1 + 0.35 * Math.sin((3 * Math.PI * x) / width) * Math.cos((2 * Math.PI * y) / height);
      return [x, y, baseZ + amplitude * sx * sx * sy * sy * wave];
    }));
  const weights = Array.from({ length: nu }, () => Array(nv).fill(1));
  return { kind: 'surface', id, degreeU, degreeV, knotsU, knotsV, controlPoints, weights };
}

function formatStepBsplineSurface(idNum, surface, pointIds, cartesianLines) {
  const rows = surface.controlPoints.map(row =>
    '(' + row.map(pt => {
      const pid = pointIds.next++;
      cartesianLines.push(`#${pid}=CARTESIAN_POINT('',(${pt.join(',')}));`);
      return `#${pid}`;
    }).join(',') + ')'
  ).join(',');
  const multsAndVals = knots => {
    const mults = [];
    const vals = [];
    for (const k of knots) {
      if (vals.length && vals[vals.length - 1] === k) mults[mults.length - 1]++;
      else { vals.push(k); mults.push(1); }
    }
    return { mults: `(${mults.join(',')})`, vals: `(${vals.join(',')})` };
  };
  const uK = multsAndVals(surface.knotsU);
  const vK = multsAndVals(surface.knotsV);
  return `#${idNum}=B_SPLINE_SURFACE_WITH_KNOTS('',${surface.degreeU},${surface.degreeV},(${rows}),.UNSPECIFIED.,.F.,.F.,.F.,${uK.mults},${vK.mults},${uK.vals},${vK.vals},.UNSPECIFIED.);`;
}

// Gauss-Legendre numerical volume integral directly over S(u, v) by divergence/height quadrature:
// V = integral_0^width integral_0^height z(u, v) * (x_u y_v - x_v y_u) du dv
function independentSurfaceVolume(surface, width, height, stepsPerSpan = 8) {
  const uDistinct = [...new Set(surface.knotsU)];
  const vDistinct = [...new Set(surface.knotsV)];
  // 8-point Gauss-Legendre on [0, 1]
  const glx = [0.019855071751231884, 0.10166676129318663, 0.2372337950418355, 0.40828267875217505, 0.5917173212478249, 0.7627662049581645, 0.8983332387068134, 0.9801449282487681];
  const glw = [0.05061426814518813, 0.11119051722668723, 0.15685332293894364, 0.181341891689181, 0.181341891689181, 0.15685332293894364, 0.11119051722668723, 0.05061426814518813];
  void stepsPerSpan;
  let vol = 0;
  for (let ui = 0; ui + 1 < uDistinct.length; ui++) {
    const ua = uDistinct[ui], ub = uDistinct[ui + 1], duLen = ub - ua;
    for (let vi = 0; vi + 1 < vDistinct.length; vi++) {
      const va = vDistinct[vi], vb = vDistinct[vi + 1], dvLen = vb - va;
      for (let gx = 0; gx < glx.length; gx++) {
        const u = ua + duLen * glx[gx];
        for (let gy = 0; gy < glx.length; gy++) {
          const v = va + dvLen * glx[gy];
          const d = evaluateSurfaceD1(surface, u, v);
          const nz = d.du[0] * d.dv[1] - d.du[1] * d.dv[0];
          vol += d.point[2] * nz * duLen * dvLen * glw[gx] * glw[gy];
        }
      }
    }
  }
  assert.ok(width > 0 && height > 0);
  return vol;
}

test('Issue #19 policy limits live in CadNumericPolicy / CadNurbsLimits with exact bounds', () => {
  assert.equal(CadNurbsLimits.minDegree, 1);
  assert.equal(CadNurbsLimits.maxDegree, 9);
  assert.equal(CadNurbsLimits.minPoles, 2);
  assert.equal(CadNurbsLimits.maxCurvePoles, 1024);
  assert.equal(CadNurbsLimits.maxAxisPoles, 1024);
  assert.equal(CadNurbsLimits.maxSurfacePoles, 65536);
  assert.equal(CadNumericPolicy.limits, CadNurbsLimits);
  assert.ok(Object.isFrozen(CadNurbsLimits));
  assert.ok(Object.isFrozen(CadNumericPolicy));
});

test('Issue #19 evaluation oracle: random degree 6-9 curves & surfaces up to 200 poles match independent exact-rational de Boor to 1e-12 relative', () => {
  let maxCurveErr = 0;
  let maxSurfaceErr = 0;
  for (const [deg, count, rational, seed] of [
    [6, 20, false, 101],
    [7, 45, true, 102],
    [8, 120, false, 103],
    [9, 200, true, 104],
    [9, 200, false, 105],
  ]) {
    const curve = makeRandomCurve(deg, count, rational, seed);
    validateCurve(curve);
    const [t0, t1] = curveDomain(curve);
    const ev = curveEvaluator(curve);
    const rand = lcg(seed + 1000);
    const params = [t0, t1, ...Array.from({ length: 10 }, () => t0 + (t1 - t0) * rand())];
    for (const t of params) {
      const actual = ev(t);
      const direct = evaluateCurve(curve, t);
      assert.deepEqual(actual, direct);
      const oracle = exactRationalEvaluateCurve(curve, t);
      const rel = maxRelativeError(actual, oracle);
      maxCurveErr = Math.max(maxCurveErr, rel);
      assert.ok(rel < 1e-12, `curve deg=${deg} count=${count} rel=${rel}`);
    }
    const d1 = evaluateCurveD1(curve, (t0 + t1) / 2);
    assert.ok(d1.derivative.every(Number.isFinite));
    const d2 = evaluateCurveD2(curve, (t0 + t1) / 2);
    assert.ok(d2.secondDerivative.every(Number.isFinite));
  }

  for (const [du, dv, nu, nv, rational, seed] of [
    [6, 6, 18, 22, false, 201],
    [7, 7, 24, 40, true, 202],
    [8, 9, 30, 35, true, 203],
    [9, 6, 200, 12, false, 204],
    [7, 9, 12, 200, true, 205],
  ]) {
    const surf = makeRandomSurface(du, dv, nu, nv, rational, seed);
    validateSurface(surf);
    const dom = surfaceDomain(surf);
    const evInto = surfaceEvaluatorInto(surf);
    const ev = surfaceEvaluator(surf);
    const out = new Float64Array(3);
    const rand = lcg(seed + 2000);
    const pairs = [
      [dom.u[0], dom.v[0]],
      [dom.u[1], dom.v[1]],
      ...Array.from({ length: 6 }, () => [
        dom.u[0] + (dom.u[1] - dom.u[0]) * rand(),
        dom.v[0] + (dom.v[1] - dom.v[0]) * rand(),
      ]),
    ];
    for (const [u, v] of pairs) {
      evInto(u, v, out);
      const direct = evaluateSurface(surf, u, v);
      assert.deepEqual([...out], direct);
      assert.deepEqual(ev(u, v), direct);
      const oracle = exactRationalEvaluateSurface(surf, u, v);
      const rel = maxRelativeError(direct, oracle);
      maxSurfaceErr = Math.max(maxSurfaceErr, rel);
      assert.ok(rel < 1e-12, `surface ${du}x${dv} (${nu}x${nv}) rel=${rel}`);
    }
    const mu = (dom.u[0] + dom.u[1]) / 2;
    const mv = (dom.v[0] + dom.v[1]) / 2;
    const sd1 = evaluateSurfaceD1(surf, mu, mv);
    assert.ok(sd1.du.every(Number.isFinite) && sd1.dv.every(Number.isFinite));
    const sd2 = evaluateSurfaceD2(surf, mu, mv);
    assert.ok(sd2.duu.every(Number.isFinite) && sd2.duv.every(Number.isFinite) && sd2.dvv.every(Number.isFinite));
  }
  console.log(JSON.stringify({ issue19Oracle: { maxCurveRelError: maxCurveErr, maxSurfaceRelError: maxSurfaceErr } }));
});

test('Issue #19 STEP fixture with 24x40 degree-7 surface (exported then edited) imports and matches VALIDATION_PROPERTY', () => {
  const width = 40, height = 30, baseZ = 10, amplitude = 3.5;
  const baseBox = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [width, height] },
      { id: 'e', kind: 'extrude', sketch: 's', height: baseZ },
    ],
  }).outputs[0];
  const baseStep = exportStep(baseBox.brep);
  const surf24x40 = makePlanarBoundaryBumpSurface(width, height, baseZ, 24, 40, 7, 7, amplitude, 's_24x40_deg7');
  validateSurface(surf24x40);
  const expectedVolume = independentSurfaceVolume(surf24x40, width, height);

  // Locate the top face ('e.top') and its PLANE(#p) reference, plus the volume validation measure in exported STEP.
  const topMatch = /^#(\d+)=ADVANCED_FACE\('e\.top',[^;]*,#(\d+),\.T\.\);$/m.exec(baseStep);
  assert.ok(topMatch, 'expected e.top ADVANCED_FACE in exported STEP');
  const planeId = Number(topMatch[2]);
  const maxId = Math.max(...[...baseStep.matchAll(/^#(\d+)=/gm)].map(m => Number(m[1])));
  const idCounter = { next: maxId + 100 };
  const extraPoints = [];
  const splineLine = formatStepBsplineSurface(planeId, surf24x40, idCounter, extraPoints);
  let editedStep = baseStep
    .replace(new RegExp(`^#${planeId}=PLANE\\([^;]+\\);$`, 'm'), splineLine)
    .replace(
      /(MEASURE_REPRESENTATION_ITEM\('volume measure',VOLUME_MEASURE\()([^)]+)(\))/,
      `$1${expectedVolume.toPrecision(17)}$3`,
    )
    .replace('ENDSEC;\nEND-ISO-10303-21;', `${extraPoints.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`);
  assert.ok(editedStep.includes('B_SPLINE_SURFACE_WITH_KNOTS'));

  const imported = importStep(editedStep);
  const strictCheck = checkBrep(imported, { strict: true });
  assert.ok(strictCheck.valid, JSON.stringify(strictCheck.issues));
  const top = imported.faces.find(f => f.name === 'e.top');
  assert.ok(top && top.surface.kind === 'surface');
  assert.equal(top.surface.degreeU, 7);
  assert.equal(top.surface.degreeV, 7);
  assert.equal(top.surface.controlPoints.length, 24);
  assert.equal(top.surface.controlPoints[0].length, 40);

  const gvp = stepValidationProperties(editedStep);
  const mass = brepMassProperties(imported, 1);
  assert.equal(mass.method, 'quadrature');
  const relVolDiff = Math.abs(mass.volume - expectedVolume) / expectedVolume;
  assert.ok(relVolDiff < 1e-10, `volume ${mass.volume} vs expected ${expectedVolume} (rel=${relVolDiff})`);
  const gvpCheck = compareValidationProperties(
    { volume: gvp.volume },
    { volume: mass.volume, area: brepSurfaceArea(imported), centroid: mass.centroid, box: { min: [0, 0, 0], max: [width, height, baseZ + amplitude] } },
  );
  assert.equal(gvpCheck.ok, true);
  assert.ok(gvpCheck.volume.difference < 1e-10);
});

test('Issue #19 Increment 2: STEP import knot-insertion split option produces valid small patches and reports every split', () => {
  const width = 40, height = 30, baseZ = 10, amplitude = 2.5;
  const baseBox = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [width, height] },
      { id: 'e', kind: 'extrude', sketch: 's', height: baseZ },
    ],
  }).outputs[0];
  const baseStep = exportStep(baseBox.brep);
  const surf24x40 = makePlanarBoundaryBumpSurface(width, height, baseZ, 24, 40, 7, 7, amplitude, 's_split');
  const expectedVolume = independentSurfaceVolume(surf24x40, width, height);
  const topMatch = /^#(\d+)=ADVANCED_FACE\('e\.top',[^;]*,#(\d+),\.T\.\);$/m.exec(baseStep);
  const planeId = Number(topMatch[2]);
  const maxId = Math.max(...[...baseStep.matchAll(/^#(\d+)=/gm)].map(m => Number(m[1])));
  const idCounter = { next: maxId + 100 };
  const extraPoints = [];
  const splineLine = formatStepBsplineSurface(planeId, surf24x40, idCounter, extraPoints);
  const deg7Step = baseStep
    .replace(new RegExp(`^#${planeId}=PLANE\\([^;]+\\);$`, 'm'), splineLine)
    .replace('ENDSEC;\nEND-ISO-10303-21;', `${extraPoints.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`);

  // Viewer profile: degree <= 9, max 16 per axis, max 256 per surface.
  const streamed = [];
  const { brep: splitBrep, splitReport } = importStepWithReport(deg7Step, {
    splitPatches: 'viewer',
    onPatchSplit: entry => streamed.push(entry),
  });
  assert.ok(splitReport);
  assert.equal(splitReport.profile, 'viewer');
  assert.ok(splitReport.splits.length > 0);
  assert.deepEqual(streamed, splitReport.splits);
  assert.ok(splitReport.splits.every(s => s.kind === 'surface' && (s.axis === 'u' || s.axis === 'v') && s.resultIds.length === 2));

  const strict = checkBrep(splitBrep, { strict: true });
  assert.ok(strict.valid, JSON.stringify(strict.issues));
  for (const face of splitBrep.faces) {
    assert.equal(face.surface.kind, 'surface');
    assert.ok(face.surface.controlPoints.length <= 16, `face ${face.id} nu=${face.surface.controlPoints.length}`);
    assert.ok(face.surface.controlPoints[0].length <= 16, `face ${face.id} nv=${face.surface.controlPoints[0].length}`);
    assert.ok(face.surface.controlPoints.length * face.surface.controlPoints[0].length <= 256);
  }
  const splitMass = brepMassProperties(splitBrep, 1);
  assert.ok(Math.abs(splitMass.volume - expectedVolume) / expectedVolume < 1e-10,
    `split volume ${splitMass.volume} vs expected ${expectedVolume}`);

  // GPU profile rejects degree > 5 with typed INPUT refusal naming maxDegree 5.
  assert.throws(() => importStep(deg7Step, { splitPatches: 'gpu' }), err =>
    err instanceof BrepError && err.code === 'INPUT' && /maxDegree 5/.test(err.message));

  // GPU profile succeeds on degree-3 20x24 STEP solid and also splits edges when maxCurvePoles is tight.
  const surf20x24 = makePlanarBoundaryBumpSurface(width, height, baseZ, 20, 24, 3, 3, amplitude, 's_gpu');
  const expectedGpuVol = independentSurfaceVolume(surf20x24, width, height);
  const extraGpu = [];
  const idCounterGpu = { next: maxId + 5000 };
  const gpuStep = baseStep
    .replace(new RegExp(`^#${planeId}=PLANE\\([^;]+\\);$`, 'm'), formatStepBsplineSurface(planeId, surf20x24, idCounterGpu, extraGpu))
    .replace('ENDSEC;\nEND-ISO-10303-21;', `${extraGpu.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`);
  const { brep: gpuBrep, splitReport: gpuReport } = importStepWithReport(gpuStep, { splitPatches: 'gpu' });
  assert.equal(gpuReport.profile, 'gpu');
  assert.ok(gpuReport.splits.length >= 2);
  assert.ok(checkBrep(gpuBrep, { strict: true }).valid);
  for (const face of gpuBrep.faces) {
    assert.equal(face.surface.kind, 'surface');
    assert.ok(face.surface.degreeU <= 5 && face.surface.degreeV <= 5);
    assert.ok(face.surface.controlPoints.length <= 16 && face.surface.controlPoints[0].length <= 16);
  }
  assert.ok(Math.abs(brepMassProperties(gpuBrep, 1).volume - expectedGpuVol) / expectedGpuVol < 1e-10);

  // Tight curve cap (maxCurvePoles: 10 < maxPolesPerDirection: 16) splits boundary/isoparametric B-spline edges
  // cleanly while reporting both surface and curve splits.
  const customRes = importStepWithReport(gpuStep, {
    splitPatches: { maxPolesPerDirection: 16, maxCurvePoles: 10, maxSurfacePoles: 256 },
  });
  assert.ok(customRes.splitReport.splits.some(s => s.kind === 'surface'));
  assert.ok(customRes.splitReport.splits.some(s => s.kind === 'curve'));
  assert.ok(checkBrep(customRes.brep, { strict: true }).valid);
  for (const edge of customRes.brep.edges) assert.ok(edge.curve.controlPoints.length <= 10);
  assert.ok(Math.abs(brepMassProperties(customRes.brep, 1).volume - expectedGpuVol) / expectedGpuVol < 1e-10);

  // Trimmed surface face whose outer boundary covers only half of the oversized B-spline surface domain
  // reduces pole counts via knot-insertion without creating unnecessary interior topology splits.
  const subHalfSurface = makePlanarBoundaryBumpSurface(width, height, baseZ, 24, 24, 5, 5, 0, 's_trimmed_24');
  // Replace top surface with oversized 24x24 flat B-spline over [-width, width] x [0, height] so face [0, width] lies in u >= 0!
  const clampWide = (n, p, lo, hi) => [
    ...Array(p + 1).fill(lo),
    ...Array.from({ length: n - p - 1 }, (_, i) => lo + ((i + 1) * (hi - lo)) / (n - p)),
    ...Array(p + 1).fill(hi),
  ];
  const kuWide = clampWide(24, 5, -width, width);
  const kvWide = clampWide(24, 5, 0, height);
  const grevilleOf = (knots, n, p) => Array.from({ length: n }, (_, i) => { let s = 0; for (let r = 1; r <= p; r++) s += knots[i + r]; return s / p; });
  const guWide = grevilleOf(kuWide, 24, 5), gvWide = grevilleOf(kvWide, 24, 5);
  const wideFlat = {
    ...subHalfSurface,
    knotsU: kuWide,
    knotsV: kvWide,
    controlPoints: guWide.map(x => gvWide.map(y => [x, y, baseZ])),
  };
  const wideExtra = [];
  const wideIdCounter = { next: maxId + 9000 };
  const trimmedStep = baseStep
    .replace(new RegExp(`^#${planeId}=PLANE\\([^;]+\\);$`, 'm'), formatStepBsplineSurface(planeId, wideFlat, wideIdCounter, wideExtra))
    .replace('ENDSEC;\nEND-ISO-10303-21;', `${wideExtra.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`);
  const { brep: trimmedBrep, splitReport: trimmedReport } = importStepWithReport(trimmedStep, { splitPatches: 'gpu' });
  assert.ok(trimmedReport.splits.some(s => s.kind === 'surface' && s.resultIds[0] === s.resultIds[1]));
  assert.ok(checkBrep(trimmedBrep, { strict: true }).valid);
  for (const face of trimmedBrep.faces) {
    assert.ok(face.surface.controlPoints.length <= 16 && face.surface.controlPoints[0].length <= 16);
  }
  assert.ok(Math.abs(brepMassProperties(trimmedBrep, 1).volume - width * height * baseZ) < 1e-6);
});

test('Issue #19 direct homogeneous knot-insertion splitting preserves degree 6-9 rational geometry to 1e-12', () => {
  const curve = makeRandomCurve(9, 45, true, 555);
  const [t0, t1] = curveDomain(curve);
  const cut = t0 + (t1 - t0) * 0.43;
  const [cL, cR] = splitCurveAtParameterExact(curve, cut, 'cl', 'cr');
  validateCurve(cL);
  validateCurve(cR);
  for (let i = 0; i <= 16; i++) {
    const t = t0 + (cut - t0) * (i / 16);
    assert.ok(maxRelativeError(evaluateCurve(cL, t), evaluateCurve(curve, t)) < 1e-12);
  }
  for (let i = 0; i <= 16; i++) {
    const t = cut + (t1 - cut) * (i / 16);
    assert.ok(maxRelativeError(evaluateCurve(cR, t), evaluateCurve(curve, t)) < 1e-12);
  }

  const surf = makeRandomSurface(7, 8, 22, 26, true, 777);
  const dom = surfaceDomain(surf);
  const cutU = (dom.u[0] + dom.u[1]) / 2;
  const [sL, sR] = splitSurfaceAtParameterExact(surf, 'u', cutU, 'sl', 'sr');
  validateSurface(sL);
  validateSurface(sR);
  const iso = surfaceIsoCurveExact(surf, 'u', cutU, 'iso');
  validateCurve(iso);
  for (let j = 0; j <= 10; j++) {
    const v = dom.v[0] + (dom.v[1] - dom.v[0]) * (j / 10);
    assert.ok(maxRelativeError(evaluateCurve(iso, v), evaluateSurface(surf, cutU, v)) < 1e-12);
    assert.ok(maxRelativeError(evaluateSurface(sL, cutU, v), evaluateSurface(surf, cutU, v)) < 1e-12);
    assert.ok(maxRelativeError(evaluateSurface(sR, cutU, v), evaluateSurface(surf, cutU, v)) < 1e-12);
  }
});

test('Issue #19 above-limit refusals stay typed INPUT with the violated limit named across math, D2, snapshot, and STEP', () => {
  const knots = (n, p) => [...Array(p + 1).fill(0), ...Array.from({ length: n - p - 1 }, (_, i) => i + 1), ...Array(p + 1).fill(n - p)];
  const deg10Curve = { kind: 'curve', id: 'c10', degree: 10, knots: knots(12, 10), controlPoints: Array(12).fill([0, 0, 0]), weights: Array(12).fill(1) };
  assert.throws(() => validateCurve(deg10Curve), e => e.code === 'INPUT' && /9/.test(e.message));
  assert.throws(() => evaluateCurveD2(deg10Curve, 0), e => e.code === 'INPUT' && /9/.test(e.message));

  const over1024Curve = { kind: 'curve', id: 'c1025', degree: 9, knots: knots(1025, 9), controlPoints: Array(1025).fill([0, 0, 0]), weights: Array(1025).fill(1) };
  assert.throws(() => validateCurve(over1024Curve), e => e.code === 'INPUT' && /1024/.test(e.message));
  assert.throws(() => evaluateCurveD2(over1024Curve, 0), e => e.code === 'INPUT' && /1024/.test(e.message));

  const row2 = [[0, 0, 0], [1, 0, 0]];
  const overAxisSurf = { kind: 'surface', id: 's1025', degreeU: 1, degreeV: 1, knotsU: knots(1025, 1), knotsV: [0, 0, 1, 1], controlPoints: Array(1025).fill(row2), weights: Array(1025).fill([1, 1]) };
  assert.throws(() => validateSurface(overAxisSurf), e => e.code === 'INPUT' && /1024/.test(e.message));
  assert.throws(() => evaluateSurfaceD2(overAxisSurf, 0, 0), e => e.code === 'INPUT' && /1024/.test(e.message));
  assert.throws(() => surfaceSnapshot({
    degreeU: 1, degreeV: 1, knotsU: knots(1025, 1), knotsV: [0, 0, 1, 1],
    controlPoints: Array(1025).fill(row2), weights: Array(1025).fill([1, 1]),
  }), e => /1024|too many elements/.test(e.message));

  const row513 = Array.from({ length: 513 }, (_, j) => [j, 0, 0]);
  const w513 = Array(513).fill(1);
  const overTotalSurf = { kind: 'surface', id: 's65664', degreeU: 1, degreeV: 1, knotsU: knots(128, 1), knotsV: knots(513, 1), controlPoints: Array(128).fill(row513), weights: Array(128).fill(w513) };
  assert.throws(() => validateSurface(overTotalSurf), e => e.code === 'INPUT' && /65536/.test(e.message));
  assert.throws(() => evaluateSurfaceD2(overTotalSurf, 0, 0), e => e.code === 'INPUT' && /65536/.test(e.message));

  // STEP fixture with degree-10 surface fails with typed BrepError('INPUT') naming 1..9!
  const baseBox = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'e', kind: 'extrude', sketch: 's', height: 5 },
    ],
  }).outputs[0];
  const baseStep = exportStep(baseBox.brep);
  const topMatch = /^#(\d+)=ADVANCED_FACE\('e\.top',[^;]*,#(\d+),\.T\.\);$/m.exec(baseStep);
  const planeId = Number(topMatch[2]);
  const maxId = Math.max(...[...baseStep.matchAll(/^#(\d+)=/gm)].map(m => Number(m[1])));
  const idCounter = { next: maxId + 100 };
  const extra = [];
  const deg10Surf = makePlanarBoundaryBumpSurface(10, 10, 5, 12, 12, 10, 2, 0.5, 'deg10');
  const badStep = baseStep
    .replace(new RegExp(`^#${planeId}=PLANE\\([^;]+\\);$`, 'm'), formatStepBsplineSurface(planeId, deg10Surf, idCounter, extra))
    .replace('ENDSEC;\nEND-ISO-10303-21;', `${extra.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`);
  assert.throws(() => importStep(badStep), e => e instanceof BrepError && e.code === 'INPUT' && /1\.\.9/.test(e.message));
});
