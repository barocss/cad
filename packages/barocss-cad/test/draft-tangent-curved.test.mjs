import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  loadCadPart,
  saveCadPart,
  checkBrep,
  evaluateCurve,
  evaluateSurface,
  massPropertiesOf,
  tessellateBrep,
  draftedExtrusion,
  measureDraftNativeErrorBounds,
  kernelDiagnosticOf,
} from '../dist/index.js';

const DEG = Math.PI / 180;

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm3 = (v) => {
  const m = Math.hypot(v[0], v[1], v[2]);
  return m > 1e-15 ? [v[0] / m, v[1] / m, v[2] / m] : [0, 0, 0];
};
const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const diagCode = (err) => kernelDiagnosticOf(err?.details)?.diagnosticCode ?? err?.details?.diagnosticCode;

/**
 * Independent rational Cox-de Boor evaluator (zero dependency on kernel NURBS helpers).
 */
function independentDeBoor1D(degree, knots, poles, weights, u) {
  const n = poles.length - 1;
  const uMin = knots[degree];
  const uMax = knots[n + 1];
  const t = Math.min(Math.max(u, uMin), uMax);
  let span = degree;
  if (t >= uMax) {
    span = n;
  } else {
    while (span < n && !(knots[span] <= t && t < knots[span + 1])) span++;
  }
  const dim = poles[0].length;
  const hx = new Array(degree + 1);
  for (let j = 0; j <= degree; j++) {
    const idx = span - degree + j;
    const w = weights ? weights[idx] : 1;
    hx[j] = [...poles[idx].map((c) => c * w), w];
  }
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = span - degree + j;
      const denom = knots[i + degree + 1 - r] - knots[i];
      const alpha = denom > 1e-15 ? (t - knots[i]) / denom : 0;
      for (let k = 0; k <= dim; k++) {
        hx[j][k] = (1 - alpha) * hx[j - 1][k] + alpha * hx[j][k];
      }
    }
  }
  const wSum = hx[degree][dim];
  const acc = new Array(dim);
  for (let k = 0; k < dim; k++) acc[k] = hx[degree][k] / wSum;
  return acc;
}

function independentDeBoorHomog1D(degree, knots, poles4D, u) {
  const n = poles4D.length - 1;
  const uMin = knots[degree];
  const uMax = knots[n + 1];
  const t = Math.min(Math.max(u, uMin), uMax);
  let span = degree;
  if (t >= uMax) {
    span = n;
  } else {
    while (span < n && !(knots[span] <= t && t < knots[span + 1])) span++;
  }
  const hx = new Array(degree + 1);
  for (let j = 0; j <= degree; j++) {
    const idx = span - degree + j;
    hx[j] = [...poles4D[idx]];
  }
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = span - degree + j;
      const denom = knots[i + degree + 1 - r] - knots[i];
      const alpha = denom > 1e-15 ? (t - knots[i]) / denom : 0;
      for (let k = 0; k < 4; k++) {
        hx[j][k] = (1 - alpha) * hx[j - 1][k] + alpha * hx[j][k];
      }
    }
  }
  return hx[degree];
}

function independentEvalSurface(surface, u, v) {
  assert.equal(surface.kind, 'surface', `expected B-rep NURBS surface, got ${surface.kind}`);
  const uCount = surface.controlPoints.length;
  const vCount = surface.controlPoints[0].length;
  const uCurveHomog = [];
  for (let i = 0; i < uCount; i++) {
    const row = surface.controlPoints[i];
    const rowW = surface.weights ? surface.weights[i] : new Array(vCount).fill(1);
    const poles4D = row.map((p, j) => {
      const w = rowW[j];
      return [p[0] * w, p[1] * w, p[2] * w, w];
    });
    uCurveHomog.push(independentDeBoorHomog1D(surface.degreeV, surface.knotsV, poles4D, v));
  }
  const h = independentDeBoorHomog1D(surface.degreeU, surface.knotsU, uCurveHomog, u);
  return [h[0] / h[3], h[1] / h[3], h[2] / h[3]];
}

function independentSurfaceNormalFD(surface, u, v, sense) {
  const [u0, u1] = [surface.knotsU[surface.degreeU], surface.knotsU[surface.controlPoints.length]];
  const [v0, v1] = [surface.knotsV[surface.degreeV], surface.knotsV[surface.controlPoints[0].length]];
  const du = (u1 - u0) * 1e-5;
  const dv = (v1 - v0) * 1e-5;
  const uc = Math.min(Math.max(u, u0 + du), u1 - du);
  const vc = Math.min(Math.max(v, v0 + dv), v1 - dv);
  const puPlus = independentEvalSurface(surface, uc + du, vc);
  const puMinus = independentEvalSurface(surface, uc - du, vc);
  const pvPlus = independentEvalSurface(surface, uc, vc + dv);
  const pvMinus = independentEvalSurface(surface, uc, vc - dv);
  const Su = [(puPlus[0] - puMinus[0]) / (2 * du), (puPlus[1] - puMinus[1]) / (2 * du), (puPlus[2] - puMinus[2]) / (2 * du)];
  const Sv = [(pvPlus[0] - pvMinus[0]) / (2 * dv), (pvPlus[1] - pvMinus[1]) / (2 * dv), (pvPlus[2] - pvMinus[2]) / (2 * dv)];
  const raw = norm3(cross3(Su, Sv));
  return sense === 'reversed' ? [-raw[0], -raw[1], -raw[2]] : raw;
}

/**
 * Construct a smooth closed G1/C1 NURBS oval as 2 open C1 multi-span cubic halves
 * (satisfying `buildProfileLoop` requiring >= 2 segments and <= 16 poles/segment),
 * with exact C1 derivative matching at both phi=0 and phi=pi joints.
 */
function makeClosedSmoothCubicNurbs(rx, ry, wobble = 0, spanPerHalf = 3, harmonic = 3) {
  const curvePt = (phi) => {
    const rScale = 1 + wobble * Math.cos(harmonic * phi);
    return [rx * rScale * Math.cos(phi), ry * rScale * Math.sin(phi)];
  };
  const curveDeriv = (phi) => {
    const rScale = 1 + wobble * Math.cos(harmonic * phi);
    const dr = -harmonic * wobble * Math.sin(harmonic * phi);
    return [
      rx * (dr * Math.cos(phi) - rScale * Math.sin(phi)),
      ry * (dr * Math.sin(phi) + rScale * Math.cos(phi)),
    ];
  };

  const makeHalf = (phi0, phi1) => {
    const knots = [0, 0, 0, 0];
    for (let i = 1; i < spanPerHalf; i++) knots.push(i, i);
    knots.push(spanPerHalf, spanPerHalf, spanPerHalf, spanPerHalf);
    const poleCount = knots.length - 4; // 2 * spanPerHalf + 2
    assert.ok(poleCount <= 16, `expected <= 16 poles/segment, got ${poleCount}`);

    const dPhi = phi1 - phi0;
    const cps = [];
    for (let i = 0; i < poleCount; i++) {
      const g = (knots[i + 1] + knots[i + 2] + knots[i + 3]) / 3;
      const phi = phi0 + (dPhi * g) / spanPerHalf;
      cps.push(curvePt(phi));
    }
    const pStart = curvePt(phi0), dStart = curveDeriv(phi0);
    const pEnd = curvePt(phi1), dEnd = curveDeriv(phi1);
    const tStep = dPhi / (3 * spanPerHalf);
    cps[0] = pStart;
    cps[poleCount - 1] = pEnd;
    cps[1] = [pStart[0] + tStep * dStart[0], pStart[1] + tStep * dStart[1]];
    cps[poleCount - 2] = [pEnd[0] - tStep * dEnd[0], pEnd[1] - tStep * dEnd[1]];
    return {
      kind: 'nurbs',
      start: pStart,
      end: pEnd,
      degree: 3,
      knots,
      controlPoints: cps,
    };
  };

  return [makeHalf(0, Math.PI), makeHalf(Math.PI, 2 * Math.PI)];
}

/** Construct a 4-segment closed G1 cubic NURBS loop (4 poles per segment <= 16). */
function makeClosedFourSpanG1Segments(rx, ry, wobble = 0.08) {
  const segs = [];
  const k = 4;
  const pt = (phi) => {
    const r = 1 + wobble * Math.cos(2 * phi);
    return [rx * r * Math.cos(phi), ry * r * Math.sin(phi)];
  };
  const deriv = (phi) => {
    const r = 1 + wobble * Math.cos(2 * phi);
    const dr = -2 * wobble * Math.sin(2 * phi);
    return [rx * (dr * Math.cos(phi) - r * Math.sin(phi)), ry * (dr * Math.sin(phi) + r * Math.cos(phi))];
  };
  const h = (2 * Math.PI) / (3 * k);
  for (let i = 0; i < k; i++) {
    const a0 = (2 * Math.PI * i) / k;
    const a1 = (2 * Math.PI * ((i + 1) % k)) / k;
    const p0 = pt(a0), d0 = deriv(a0);
    const p3 = pt(a1), d3 = deriv(a1);
    segs.push({
      kind: 'nurbs',
      start: p0,
      end: p3,
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: [
        p0,
        [p0[0] + h * d0[0], p0[1] + h * d0[1]],
        [p3[0] - h * d3[0], p3[1] - h * d3[1]],
        p3,
      ],
    });
  }
  return segs;
}

/** Check #19 native NURBS bounds across all faces of a B-rep. */
function assertIssue19Bounds(brep, label) {
  for (const face of brep.faces) {
    if (face.surface.kind === 'surface') {
      const s = face.surface;
      assert.ok(s.degreeU >= 1 && s.degreeU <= 5, `${label} degreeU=${s.degreeU} out of #19 bounds`);
      assert.ok(s.degreeV >= 1 && s.degreeV <= 5, `${label} degreeV=${s.degreeV} out of #19 bounds`);
      const pU = s.controlPoints.length;
      const pV = s.controlPoints[0].length;
      assert.ok(pU <= 16, `${label} face ${face.name}: polesU=${pU} > 16 (#19 limit)`);
      assert.ok(pV <= 16, `${label} face ${face.name}: polesV=${pV} > 16 (#19 limit)`);
      assert.ok(pU * pV <= 256, `${label} face ${face.name}: totalPoles=${pU * pV} > 256 (#19 limit)`);
      if (s.weights) {
        for (const row of s.weights) {
          for (const w of row) {
            assert.ok(Number.isFinite(w) && w >= 1e-6 && w <= 1e6, `${label} weight=${w} out of #19 bounds`);
          }
        }
      }
    }
  }
}

function assertStrictValidAndWatertight(brep, label) {
  const report = checkBrep(brep, { strict: true, pcurveSamples: 7 });
  assert.ok(report.valid, `${label} checkBrep failed:\n${report.issues.join('\n')}`);
  assert.equal(report.topology[0].genus >= 0, true, `${label} invalid genus`);
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 16 });
  const P = mesh.positions;
  const I = mesh.indices;
  const directed = new Map();
  const key = (idx) => `${P[3 * idx]},${P[3 * idx + 1]},${P[3 * idx + 2]}`;
  for (let i = 0; i < I.length; i += 3) {
    for (let j = 0; j < 3; j++) {
      const e = `${key(I[i + j])}>${key(I[i + ((j + 1) % 3)])}`;
      directed.set(e, (directed.get(e) ?? 0) + 1);
    }
  }
  for (const [e, count] of directed) {
    const [a, b] = e.split('>');
    assert.equal(directed.get(`${b}>${a}`), count, `${label} non-watertight edge ${e}`);
  }
}

function assertIndependentSurfaceBounds(brep, pullDir, angleDeg, draftedFaceNames, label) {
  const metrics = measureDraftNativeErrorBounds(brep, pullDir, angleDeg, draftedFaceNames);
  assert.ok(metrics.maxEdgeSurfaceGapMM <= 5e-5, `${label} edge gap=${metrics.maxEdgeSurfaceGapMM}`);
  assert.ok(metrics.maxDraftAngleErrorDeg <= 0.15, `${label} kernel normal err=${metrics.maxDraftAngleErrorDeg}`);

  const pull = norm3(pullDir);
  const sinTheta = Math.sin(angleDeg * DEG);
  const targets = brep.faces.filter((f) => draftedFaceNames.includes(f.name) && f.surface.kind === 'surface');
  assert.ok(targets.length > 0, `${label}: expected at least one NURBS drafted face`);

  let maxIndepAngleErrDeg = 0;
  let maxIndepEvalDiff = 0;
  for (const face of targets) {
    const s = face.surface;
    const [u0, u1] = [s.knotsU[s.degreeU], s.knotsU[s.controlPoints.length]];
    const [v0, v1] = [s.knotsV[s.degreeV], s.knotsV[s.controlPoints[0].length]];
    for (const uFrac of [0.11, 0.37, 0.63, 0.89]) {
      for (const vFrac of [0.15, 0.5, 0.85]) {
        const u = u0 + uFrac * (u1 - u0);
        const v = v0 + vFrac * (v1 - v0);
        const pIndep = independentEvalSurface(s, u, v);
        const pKernel = evaluateSurface(s, u, v);
        maxIndepEvalDiff = Math.max(maxIndepEvalDiff, dist3(pIndep, pKernel));

        const nIndep = independentSurfaceNormalFD(s, u, v, face.sense);
        const expectedAbsSin = Math.abs(sinTheta);
        const measuredAbsSin = Math.abs(dot3(nIndep, pull));
        const errDeg = Math.abs(Math.asin(Math.min(1, measuredAbsSin)) / DEG - Math.abs(angleDeg));
        maxIndepAngleErrDeg = Math.max(maxIndepAngleErrDeg, errDeg);
        assert.ok(
          Math.abs(measuredAbsSin - expectedAbsSin) <= 2.5e-3,
          `${label} ${face.name}: |normal.pull|=${measuredAbsSin} expected |sin|=${expectedAbsSin} (err ${errDeg}°)`,
        );
      }
    }
  }
  assert.ok(maxIndepEvalDiff <= 1e-8, `${label} independent Cox-de Boor eval mismatch=${maxIndepEvalDiff}`);
  assert.ok(maxIndepAngleErrDeg <= 0.15, `${label} independent FD angle error=${maxIndepAngleErrDeg}`);
}

// ============================================================================
// FAMILY 1: Extrusion Draft on smooth NURBS & mixed tangent-chain profiles
// ============================================================================

test('extrude draft on pure closed smooth NURBS oval (+7° and -7°) meets #19 bounds, strict B-rep, and independent FD normal bounds', () => {
  const nurbsProfile = makeClosedSmoothCubicNurbs(18, 12, 0.06, 3, 3);
  for (const angle of [7, -7]) {
    const brep = draftedExtrusion({
      profile: nurbsProfile,
      z0: 2,
      z1: 14,
      draft: angle,
      sideTags: ['ovalTop', 'ovalBot'],
    });
    assertIssue19Bounds(brep, `pure-oval-${angle}`);
    assertStrictValidAndWatertight(brep, `pure-oval-${angle}`);
    const sideFaces = brep.faces.filter((f) => f.name.includes('side[oval'));
    assert.ok(sideFaces.length >= 2, 'preserves side[ovalTop/Bot] patch ownership');
    assert.ok(brep.faces.some((f) => f.name === 'bottom' || f.name.endsWith('.bottom')), 'bottom cap preserved');
    assert.ok(brep.faces.some((f) => f.name === 'top' || f.name.endsWith('.top')), 'top cap preserved');
    assertIndependentSurfaceBounds(
      brep,
      [0, 0, 1],
      angle,
      sideFaces.map((f) => f.name),
      `pure-oval-${angle}`,
    );
  }
});

test('extrude draft on 14-pole high-curvature spline halves forces <=16 pole sub-patch splitting (#19) cleanly', () => {
  // 6 spans/half => 14 input poles/seg (<= 16), whose drafted offset needs > 16 poles and triggers recursive midpoint splitting
  const highCurv = makeClosedSmoothCubicNurbs(22, 15, 0.14, 6, 4);
  const brep = draftedExtrusion({
    profile: highCurv,
    z0: 0,
    z1: 10,
    draft: 5,
    sideTags: ['camTop', 'camBot'],
  });
  assertIssue19Bounds(brep, 'high-curv-split');
  assertStrictValidAndWatertight(brep, 'high-curv-split');
  const sideFaces = brep.faces.filter((f) => f.name.includes('side[cam'));
  assert.ok(sideFaces.length >= 3, `expected sub-patch splitting >= 3 faces total across halves, got ${sideFaces.length}`);
  assertIndependentSurfaceBounds(brep, [0, 0, 1], 5, sideFaces.map((f) => f.name), 'high-curv-split');
});

test('extrude draft on mixed G1 tangent chain (line + arc + rational NURBS + arc) with circular hole & save/load roundtrip', () => {
  const g1TopNurbs = {
    kind: 'nurbs',
    start: [10, 8],
    degree: 3,
    knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
    controlPoints: [[10, 8], [4, 8], [0, 13], [-4, 8], [-10, 8]],
    weights: [1, 1.2, 0.9, 1.2, 1],
  };
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        plane: { origin: [5, -3, 1], normal: norm3([0.2, -0.3, 1]), xAxis: norm3([1, 0, -0.2]) },
        segments: [
          { kind: 'line', start: [-10, -8], end: [10, -8] },
          { kind: 'arc', start: [10, -8], end: [10, 8], center: [10, 0], direction: 'ccw' },
          g1TopNurbs,
          { kind: 'arc', start: [-10, 8], end: [-10, -8], center: [-10, 0], direction: 'ccw' },
        ],
        closed: true,
        sideTags: { outer: ['bot', 'rArc', 'topSpline', 'lArc'], holes: [['bore1', 'bore2']] },
        holes: [
          [
            { kind: 'arc', start: [-4, 0], end: [4, 0], center: [0, 0], direction: 'ccw' },
            { kind: 'arc', start: [4, 0], end: [-4, 0], center: [0, 0], direction: 'ccw' },
          ],
        ],
      },
      { id: 'ext', kind: 'extrude', sketch: 'sk', from: 1, height: 12, draft: 6 },
    ],
  };
  const snapshot = evaluateCadPart(doc);
  const brep = snapshot.outputs[0].brep;
  assertIssue19Bounds(brep, 'mixed-chain-tilted');
  assertStrictValidAndWatertight(brep, 'mixed-chain-tilted');
  const pullDir = norm3([0.2, -0.3, 1]);
  const splineFaces = brep.faces.filter((f) => f.name.includes('side[topSpline]'));
  assert.ok(splineFaces.length >= 1, 'preserves outer sideTags on tilted NURBS draft');
  assert.ok(brep.faces.some((f) => f.name.includes('side[bore1]')));
  assertIndependentSurfaceBounds(brep, pullDir, 6, splineFaces.map((f) => f.name), 'mixed-chain-tilted');

  const reloaded = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reloaded.outputs[0].brep, brep);
});

// ============================================================================
// FAMILY 2: Face-Finish Draft on curved walls & smooth tangent chains
// ============================================================================

test('face-finish draft on closed obround tangent chain & filleted box preserves native ownership, volume & tilted plane', () => {
  const obroundDoc = (angle = 8, neutral = 7) => ({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [-12, -8], end: [12, -8] },
          { kind: 'arc', start: [12, -8], end: [12, 8], center: [12, 0], direction: 'ccw' },
          { kind: 'line', start: [12, 8], end: [-12, 8] },
          { kind: 'arc', start: [-12, 8], end: [-12, -8], center: [-12, 0], direction: 'ccw' },
        ],
        closed: true,
        sideTags: { outer: ['front', 'rightArc', 'back', 'leftArc'] },
      },
      { id: 'ext', kind: 'extrude', sketch: 'sk', from: 2, height: 14 },
      {
        id: 'd',
        kind: 'draft',
        target: 'ext',
        faces: ['ext.side[front]', 'ext.side[rightArc]', 'ext.side[back]', 'ext.side[leftArc]'],
        angle,
        pull: 'z',
        neutral,
      },
    ],
  });

  for (const angle of [8, -8]) {
    const neutral = 7;
    const snap = evaluateCadPart(obroundDoc(angle, neutral));
    const brep = snap.outputs[0].brep;
    assertStrictValidAndWatertight(brep, `obround-draft-${angle}`);
    assertIssue19Bounds(brep, `obround-draft-${angle}`);
    for (const tag of ['front', 'rightArc', 'back', 'leftArc']) {
      assert.ok(brep.faces.some((f) => f.name.startsWith(`ext.side[${tag}]`)), `missing tag ${tag}`);
    }
    const k = Math.tan(angle * DEG);
    const z0 = 2, z1 = 16, N = 200, h = (z1 - z0) / N;
    let symSum = 0;
    for (let i = 0; i <= N; i++) {
      const z = z0 + i * h;
      const r = 8 - k * (z - neutral);
      const area = 2 * 24 * r + Math.PI * r * r;
      symSum += area * (i === 0 || i === N ? 1 : i % 2 === 1 ? 4 : 2);
    }
    const expectedVol = (h / 3) * symSum;
    const mass = massPropertiesOf(snap.outputs[0]);
    assert.ok(Math.abs(mass.volume - expectedVol) <= 1e-4, `obround volume ${mass.volume} vs ${expectedVol}`);

    const m = measureDraftNativeErrorBounds(
      brep,
      [0, 0, 1],
      angle,
      ['ext.side[rightArc]', 'ext.side[leftArc]'],
    );
    assert.ok(m.maxEdgeSurfaceGapMM <= 5e-5, `obround edge gap=${m.maxEdgeSurfaceGapMM}`);
  }

  // Arbitrary tilted sketch plane + arbitrary unit pull vector on closed filleted box [4 lines + 4 arcs]
  const n = norm3([0.3, -0.4, 0.8660254]);
  const x = norm3([1, 0, -0.3 / 0.8660254]);
  const tiltOrigin = [10, 5, -2];
  const r = 4, hx = 14, hy = 10;
  const filletedDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        plane: { origin: tiltOrigin, normal: n, xAxis: x },
        segments: [
          { kind: 'line', start: [-(hx - r), -hy], end: [hx - r, -hy] },
          { kind: 'arc', start: [hx - r, -hy], end: [hx, -(hy - r)], center: [hx - r, -(hy - r)], direction: 'ccw' },
          { kind: 'line', start: [hx, -(hy - r)], end: [hx, hy - r] },
          { kind: 'arc', start: [hx, hy - r], end: [hx - r, hy], center: [hx - r, hy - r], direction: 'ccw' },
          { kind: 'line', start: [hx - r, hy], end: [-(hx - r), hy] },
          { kind: 'arc', start: [-(hx - r), hy], end: [-hx, hy - r], center: [-(hx - r), hy - r], direction: 'ccw' },
          { kind: 'line', start: [-hx, hy - r], end: [-hx, -(hy - r)] },
          { kind: 'arc', start: [-hx, -(hy - r)], end: [-(hx - r), -hy], center: [-(hx - r), -(hy - r)], direction: 'ccw' },
        ],
        closed: true,
        sideTags: { outer: ['s0', 'c0', 's1', 'c1', 's2', 'c2', 's3', 'c3'] },
      },
      { id: 'ext', kind: 'extrude', sketch: 'sk', from: 0, height: 12 },
      {
        id: 'd',
        kind: 'draft',
        target: 'ext',
        faces: [
          'ext.side[s0]', 'ext.side[c0]', 'ext.side[s1]', 'ext.side[c1]',
          'ext.side[s2]', 'ext.side[c2]', 'ext.side[s3]', 'ext.side[c3]',
        ],
        angle: 6,
        pull: n,
        neutral: dot3(tiltOrigin, n) + 4,
      },
    ],
  };
  const filletedSnap = evaluateCadPart(filletedDoc);
  const fBrep = filletedSnap.outputs[0].brep;
  assertStrictValidAndWatertight(fBrep, 'tilted-filleted-box');
  assert.deepEqual(loadCadPart(saveCadPart(filletedSnap)).outputs[0].brep, fBrep);
  const fm = measureDraftNativeErrorBounds(
    fBrep,
    n,
    6,
    ['ext.side[s0]', 'ext.side[c0]', 'ext.side[s1]', 'ext.side[c1]'],
  );
  assert.ok(fm.maxDraftAngleErrorDeg <= 0.15, `tilted filleted normal err=${fm.maxDraftAngleErrorDeg}`);
});

test('face-finish draft on closed extruded NURBS cam wall (2-seg & 4-seg G1) preserves NURBS patches & independent normals', () => {
  const cam2Seg = makeClosedSmoothCubicNurbs(16, 11, 0.08, 3, 3);
  for (const angle of [6, -6]) {
    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'loop', segments: cam2Seg, closed: true, sideTags: { outer: ['camTop', 'camBot'] } },
        { id: 'ext', kind: 'extrude', sketch: 'sk', from: 2, height: 14 },
        { id: 'd', kind: 'draft', target: 'ext', faces: ['ext.side[camTop]', 'ext.side[camBot]'], angle, pull: 'z', neutral: 2 },
      ],
    });
    const brep = snap.outputs[0].brep;
    assertIssue19Bounds(brep, `face-finish-cam2-${angle}`);
    assertStrictValidAndWatertight(brep, `face-finish-cam2-${angle}`);
    const wallNames = brep.faces.filter((f) => f.name.startsWith('ext.side[cam')).map((f) => f.name);
    assert.ok(wallNames.length >= 2, 'preserves camTop/camBot names');
    assertIndependentSurfaceBounds(brep, [0, 0, 1], angle, wallNames, `face-finish-cam2-${angle}`);
  }

  // Also test 4-segment G1 NURBS tangent chain extruded and drafted via face-finish
  const cam4Seg = makeClosedFourSpanG1Segments(15, 10, 0.08);
  const snap4 = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'loop', segments: cam4Seg, closed: true, sideTags: { outer: ['q0', 'q1', 'q2', 'q3'] } },
      { id: 'ext', kind: 'extrude', sketch: 'sk', from: 0, height: 12 },
      { id: 'd', kind: 'draft', target: 'ext', faces: ['ext.side[q0]', 'ext.side[q1]', 'ext.side[q2]', 'ext.side[q3]'], angle: 5, pull: 'z', neutral: 0 },
    ],
  });
  const b4 = snap4.outputs[0].brep;
  assertIssue19Bounds(b4, 'face-finish-cam4');
  assertStrictValidAndWatertight(b4, 'face-finish-cam4');
  const qNames = b4.faces.filter((f) => f.name.startsWith('ext.side[q')).map((f) => f.name);
  assert.ok(qNames.length >= 4, 'preserves q0..q3 names across any sub-patch splits');
  assertIndependentSurfaceBounds(b4, [0, 0, 1], 5, qNames, 'face-finish-cam4');
});

test('face-finish open curved arc wall ONLY (D-profile with flat wall fixed) drafts via #6 SSI seams and keeps unselected chord verbatim', () => {
  const baseDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 10], end: [0, -10] },
          { kind: 'arc', start: [0, -10], end: [0, 10], center: [0, 0], direction: 'ccw' },
        ],
        closed: true,
        sideTags: { outer: ['chord', 'arch'] },
      },
      { id: 'ext', kind: 'extrude', sketch: 'sk', from: 0, height: 15 },
    ],
  };
  const sourceBrep = evaluateCadPart(baseDoc).outputs[0].brep;
  const origChord = sourceBrep.faces.find((f) => f.name === 'ext.side[chord]');
  assert.ok(origChord);

  for (const angle of [7, -7]) {
    const draftedDoc = {
      ...baseDoc,
      features: [
        ...baseDoc.features,
        { id: 'd', kind: 'draft', target: 'ext', faces: ['ext.side[arch]'], angle, pull: 'z', neutral: 5 },
      ],
    };
    const brep = evaluateCadPart(draftedDoc).outputs[0].brep;
    assertStrictValidAndWatertight(brep, `d-profile-arc-only-${angle}`);
    assertIssue19Bounds(brep, `d-profile-arc-only-${angle}`);
    const chord = brep.faces.find((f) => f.name === 'ext.side[chord]');
    assert.ok(chord && chord.analytic?.kind === 'plane', 'chord wall stays planar');
    assert.equal(chord.analytic.origin[0], 0);
    assert.deepEqual(chord.analytic.normal, origChord.analytic.normal);
    const k = Math.tan(angle * DEG);
    const arch = brep.faces.find((f) => f.name === 'ext.side[arch]');
    assert.ok(arch && arch.surface.kind === 'surface', 'arch face preserved');
    const [u0, u1] = [arch.surface.knotsU[arch.surface.degreeU], arch.surface.knotsU[arch.surface.controlPoints.length]];
    const [v0, v1] = [arch.surface.knotsV[arch.surface.degreeV], arch.surface.knotsV[arch.surface.controlPoints[0].length]];
    for (const uFrac of [0.2, 0.5, 0.8]) {
      for (const vFrac of [0.2, 0.5, 0.8]) {
        const p = evaluateSurface(arch.surface, u0 + uFrac * (u1 - u0), v0 + vFrac * (v1 - v0));
        const r = Math.hypot(p[0], p[1]);
        const expectedR = 10 - k * (p[2] - 5);
        assert.ok(Math.abs(r - expectedR) <= 1e-4, `D-profile arch cone r=${r} vs ${expectedR}`);
      }
    }
  }
});

test('face-finish open single NURBS curve wall surrounded by sharp flat walls drafts cleanly via #6 SSI seams', () => {
  const doc = (angle) => ({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [-10, -4], end: [10, -4] },
          { kind: 'line', start: [10, -4], end: [10, 8] },
          {
            kind: 'nurbs',
            start: [10, 8],
            degree: 3,
            knots: [0, 0, 0, 0, 1, 1, 1, 1],
            controlPoints: [[10, 8], [4, 15], [-4, 14], [-10, 8]],
          },
          { kind: 'line', start: [-10, 8], end: [-10, -4] },
        ],
        closed: true,
        sideTags: { outer: ['bot', 'right', 'topWave', 'left'] },
      },
      { id: 'ext', kind: 'extrude', sketch: 'sk', from: 0, height: 12 },
      { id: 'd', kind: 'draft', target: 'ext', faces: ['ext.side[topWave]'], angle, pull: 'z', neutral: 0 },
    ],
  });
  for (const angle of [6, -6]) {
    const brep = evaluateCadPart(doc(angle)).outputs[0].brep;
    assertIssue19Bounds(brep, `open-nurbs-${angle}`);
    assertStrictValidAndWatertight(brep, `open-nurbs-${angle}`);
    const waveFaces = brep.faces.filter((f) => f.name.startsWith('ext.side[topWave]'));
    assert.ok(waveFaces.length >= 1, 'preserves topWave name');
    assertIndependentSurfaceBounds(brep, [0, 0, 1], angle, waveFaces.map((f) => f.name), `open-nurbs-${angle}`);
    const right = brep.faces.find((f) => f.name === 'ext.side[right]');
    assert.ok(right && right.analytic?.kind === 'plane');
    assert.ok(Math.abs(dot3(right.analytic.normal, [0, 0, 1])) <= 1e-10);
  }
});

// ============================================================================
// INVALID CHAIN TRANSITIONS, VERTEX CONFLICTS & RETRY RECOVERY
// ============================================================================

test('invalid transitions, C0 knot kinks, cusps, partial tangent selections, folds & vertex conflicts refuse cleanly with typed codes and recover on retry', () => {
  // 1) Extrude G0 non-tangent transition involving NURBS -> DRAFT_INVALID_CHAIN_TRANSITION
  assert.throws(
    () => draftedExtrusion({
      profile: [
        { kind: 'line', start: [-10, 0], end: [10, 0] },
        {
          kind: 'nurbs',
          start: [10, 0],
          end: [-10, 0],
          degree: 3,
          knots: [0, 0, 0, 0, 1, 1, 1, 1],
          controlPoints: [[10, 0], [5, 10], [-5, 10], [-10, 0]],
        },
      ],
      z0: 0,
      z1: 10,
      draft: 5,
    }),
    (err) => diagCode(err) === 'DRAFT_INVALID_CHAIN_TRANSITION' && /not tangent/i.test(err.message),
  );

  // 2) Extrude C0 interior knot kink (open NURBS top edge + tangent arc bottom closing the loop) -> DRAFT_INVALID_CHAIN_TRANSITION
  assert.throws(
    () => draftedExtrusion({
      profile: [
        {
          kind: 'nurbs',
          start: [10, 0],
          end: [-10, 0],
          degree: 2,
          knots: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
          // Sharp C0 kink at apex [0, 12]: tangent changes direction abruptly at t=0.5!
          controlPoints: [
            [10, 0], [10, 6], [0, 12], [-10, 6], [-10, 0],
          ],
        },
        { kind: 'arc', start: [-10, 0], end: [10, 0], center: [0, 0], direction: 'ccw' },
      ],
      z0: 0,
      z1: 10,
      draft: 5,
    }),
    (err) => diagCode(err) === 'DRAFT_INVALID_CHAIN_TRANSITION' && /C0 kink/i.test(err.message),
  );

  // 3) Extrude vanishing-derivative cusp (open NURBS with P0 === P1 + arc closing) -> DRAFT_INVALID_CHAIN_TRANSITION
  assert.throws(
    () => draftedExtrusion({
      profile: [
        {
          kind: 'nurbs',
          start: [10, 0],
          end: [-10, 0],
          degree: 3,
          knots: [0, 0, 0, 0, 1, 1, 1, 1],
          controlPoints: [[10, 0], [10, 0], [-10, 10], [-10, 0]],
        },
        { kind: 'arc', start: [-10, 0], end: [10, 0], center: [0, 0], direction: 'ccw' },
      ],
      z0: 0,
      z1: 10,
      draft: 4,
    }),
    (err) => diagCode(err) === 'DRAFT_INVALID_CHAIN_TRANSITION',
  );

  // 4) Extrude curvature fold (tight radius vs large positive draft) -> OFFSET_FOLDS
  const tightOval = makeClosedSmoothCubicNurbs(10, 5, 0.2, 3, 3);
  assert.throws(
    () => draftedExtrusion({ profile: tightOval, z0: 0, z1: 20, draft: 18 }),
    (err) => diagCode(err) === 'OFFSET_FOLDS' || /OFFSET_FOLDS/.test(err.message),
  );

  // 5) Face-finish incomplete partial tangent chain -> DRAFT_INVALID_CHAIN_TRANSITION + retry recovery
  const obroundBase = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [-12, -8], end: [12, -8] },
          { kind: 'arc', start: [12, -8], end: [12, 8], center: [12, 0], direction: 'ccw' },
          { kind: 'line', start: [12, 8], end: [-12, 8] },
          { kind: 'arc', start: [-12, 8], end: [-12, -8], center: [-12, 0], direction: 'ccw' },
        ],
        closed: true,
        sideTags: { outer: ['front', 'rightArc', 'back', 'leftArc'] },
      },
      { id: 'ext', kind: 'extrude', sketch: 'sk', from: 0, height: 15 },
    ],
  };
  assert.throws(
    () => evaluateCadPart({
      ...obroundBase,
      features: [
        ...obroundBase.features,
        { id: 'd', kind: 'draft', target: 'ext', faces: ['ext.side[rightArc]'], angle: 8, pull: 'z' },
      ],
    }),
    (err) => diagCode(err) === 'DRAFT_INVALID_CHAIN_TRANSITION' && /partial tangent-chain/i.test(err.message),
  );
  const recoveredObround = evaluateCadPart({
    ...obroundBase,
    features: [
      ...obroundBase.features,
      {
        id: 'd',
        kind: 'draft',
        target: 'ext',
        faces: ['ext.side[front]', 'ext.side[rightArc]', 'ext.side[back]', 'ext.side[leftArc]'],
        angle: 8,
        pull: 'z',
      },
    ],
  }).outputs[0].brep;
  assertStrictValidAndWatertight(recoveredObround, 'obround-retry-recovery');

  // 6) Face-finish vertex conflict / fold (steep inward draft on narrow D-profile) + retry recovery
  const dProfileNarrow = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 5], end: [0, -5] },
          { kind: 'arc', start: [0, -5], end: [0, 5], center: [0, 0], direction: 'ccw' },
        ],
        closed: true,
        sideTags: { outer: ['chord', 'arch'] },
      },
      { id: 'ext', kind: 'extrude', sketch: 'sk', from: 0, height: 25 },
    ],
  };
  assert.throws(
    () => evaluateCadPart({
      ...dProfileNarrow,
      features: [
        ...dProfileNarrow.features,
        { id: 'd', kind: 'draft', target: 'ext', faces: ['ext.side[arch]'], angle: 25, pull: 'z', neutral: 0 },
      ],
    }),
    (err) => ['OFFSET_FOLDS', 'DRAFT_TOPOLOGY_CHANGE'].includes(diagCode(err)),
  );
  const recoveredD = evaluateCadPart({
    ...dProfileNarrow,
    features: [
      ...dProfileNarrow.features,
      { id: 'd', kind: 'draft', target: 'ext', faces: ['ext.side[arch]'], angle: 6, pull: 'z', neutral: 0 },
    ],
  }).outputs[0].brep;
  assertStrictValidAndWatertight(recoveredD, 'd-profile-retry-recovery');
});

test('#6070: 360-degree full revolve (solid, hollow, rotated, translated) drafts cleanly without periodic seam self-touch', () => {
  const solidRev = [
    {
      id: 'p', kind: 'sketch', profile: 'loop',
      plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      segments: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [25, 0] },
        { kind: 'line', start: [25, 40] },
        { kind: 'line', start: [0, 40] },
      ],
    },
    { id: 'cyl', kind: 'revolve', sketch: 'p', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ];

  // 1. Solid 360° revolve across +5°, -5°, -z pull, and interior neutral plane z=20
  for (const [angle, pull, neutral] of [[5, 'z', undefined], [-5, 'z', undefined], [5, '-z', undefined], [5, 'z', 20]]) {
    const out = evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [
        ...solidRev,
        { id: 'd', kind: 'draft', target: 'cyl', faces: ['cyl.side1#1', 'cyl.side1#2'], angle, pull, ...(neutral !== undefined ? { neutral } : {}) },
      ],
    }).outputs[0];
    assertStrictValidAndWatertight(out.brep, `rev360-${angle}-${pull}-${neutral ?? 'default'}`);
    const zN = neutral ?? (pull === 'z' ? 0 : 40);
    const k = (pull === 'z' ? 1 : -1) * Math.tan(angle * DEG);
    const R0 = 25 - k * (0 - zN), R1 = 25 - k * (40 - zN);
    const expectedVol = (Math.PI * 40 / 3) * (R0 * R0 + R0 * R1 + R1 * R1);
    const actualVol = massPropertiesOf(out).volume;
    assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 1e-10, `rev360 vol ${actualVol} vs ${expectedVol}`);
  }

  // 2. Hollow 360° revolved tube (multi-loop split coplanar caps: outer only, inner only, and both walls)
  const hollowRev = [
    {
      id: 'p', kind: 'sketch', profile: 'loop',
      plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      segments: [
        { kind: 'line', start: [10, 0] },
        { kind: 'line', start: [25, 0] },
        { kind: 'line', start: [25, 40] },
        { kind: 'line', start: [10, 40] },
      ],
    },
    { id: 'tube', kind: 'revolve', sketch: 'p', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ];
  const t5 = 40 * Math.tan(5 * DEG);
  for (const [label, faces, Ro1, Ri1] of [
    ['outer', ['tube.side1#1', 'tube.side1#2'], 25 - t5, 10],
    ['inner', ['tube.side3#1', 'tube.side3#2'], 25, 10 + t5],
    ['both', ['tube.side1#1', 'tube.side1#2', 'tube.side3#1', 'tube.side3#2'], 25 - t5, 10 + t5],
  ]) {
    const out = evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [...hollowRev, { id: 'd', kind: 'draft', target: 'tube', faces, angle: 5, pull: 'z' }],
    }).outputs[0];
    assertStrictValidAndWatertight(out.brep, `rev360-hollow-${label}`);
    const expectedVol = (Math.PI * 40 / 3) * ((25 * 25 + 25 * Ro1 + Ro1 * Ro1) - (10 * 10 + 10 * Ri1 + Ri1 * Ri1));
    const actualVol = massPropertiesOf(out).volume;
    assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 1e-10, `hollow ${label} vol ${actualVol} vs ${expectedVol}`);
  }

  // 3. Rotated 90° Y (pull='x'), rotated 37° Y (skew vectorPull), and translated off-origin with base face name
  const refVol5 = (Math.PI * 40 / 3) * (25 * 25 + 25 * (25 - t5) + (25 - t5) * (25 - t5));
  const rot90 = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      ...solidRev,
      { id: 'r', kind: 'rotate', target: 'cyl', axis: 'y', angle: 90 },
      { id: 'd', kind: 'draft', target: 'r', faces: ['cyl.side1#1', 'cyl.side1#2'], angle: 5, pull: 'x' },
    ],
  }).outputs[0];
  assertStrictValidAndWatertight(rot90.brep, 'rev360-rot90-x');
  assert.ok(Math.abs(massPropertiesOf(rot90).volume - refVol5) / refVol5 < 1e-10);

  const skewRad = 37 * DEG;
  const rot37 = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      ...solidRev,
      { id: 'r', kind: 'rotate', target: 'cyl', axis: 'y', angle: 37 },
      { id: 'd', kind: 'draft', target: 'r', faces: ['cyl.side1#1', 'cyl.side1#2'], angle: 5, pull: [Math.sin(skewRad), 0, Math.cos(skewRad)] },
    ],
  }).outputs[0];
  assertStrictValidAndWatertight(rot37.brep, 'rev360-rot37-vector');
  assert.ok(Math.abs(massPropertiesOf(rot37).volume - refVol5) / refVol5 < 1e-10);

  const translated = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      ...solidRev,
      { id: 'tr', kind: 'translate', target: 'cyl', offset: [17, -23, 41] },
      { id: 'd', kind: 'draft', target: 'tr', faces: ['cyl.side1'], angle: 5, pull: 'z' },
    ],
  }).outputs[0];
  assertStrictValidAndWatertight(translated.brep, 'rev360-translated-base-name');
  assert.ok(Math.abs(massPropertiesOf(translated).volume - refVol5) / refVol5 < 1e-10);

  // 4. Clean typed refusals (partial single half, over-angle collapse) without self-touch crashes
  assert.throws(
    () => evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [...solidRev, { id: 'd', kind: 'draft', target: 'cyl', faces: ['cyl.side1#1'], angle: 5, pull: 'z' }],
    }),
    (err) => diagCode(err) === 'DRAFT_INVALID_CHAIN_TRANSITION',
  );
  assert.throws(
    () => evaluateCadPart({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [...solidRev, { id: 'd', kind: 'draft', target: 'cyl', faces: ['cyl.side1#1', 'cyl.side1#2'], angle: 40, pull: 'z' }],
    }),
    (err) => diagCode(err) === 'OFFSET_FOLDS',
  );
});
