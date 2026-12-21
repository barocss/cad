import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  checkOutput,
  evaluateCadPart,
  kernelDiagnosticOf,
  tessellateBrep,
  validateCurve,
} from '../dist/index.js';
import {
  evaluateNurbs2,
  restrictNurbs2Interval,
  splitNurbs2At,
} from '../dist/nurbs/curves/nurbs-subcurve-2d.js';

const makeDoc = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

function assertStrictWatertight(snapshot, label) {
  assert.equal(snapshot.outputs.length, 1, `${label}: expected 1 solid output`);
  const out = snapshot.outputs[0];
  assert.equal(checkOutput(out).valid, true, `${label}: checkOutput valid`);
  const rep = checkBrep(out.brep, { strict: true, pcurveSamples: 7 });
  assert.equal(rep.valid, true, `${label}: strict checkBrep failed: ${rep.issues.join('; ')}`);
  const mesh = tessellateBrep(out.brep, { segmentsPerQuarter: 16 });
  const P = mesh.positions;
  const I = mesh.indices;
  assert.ok(I.length >= 12, `${label}: non-empty mesh`);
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
    assert.equal(directed.get(`${b}>${a}`), count, `${label}: non-watertight edge ${e}`);
  }
}

test('#4942 Wave 9.1: co-oriented G1 convex fillet seam grazing a transverse hole rim passes strict pinch check while knife-edge wall tangency still refuses', () => {
  // Top planar cap (z = 6, normal +Z) meets convex top fillet (R = 0.25, upper seam at y = 0.25, normal +Z)
  // with dot(nf, ng) = +1 (180 deg solid dihedral) right where the vertical through-hole rim (center = [10, 0.5], r = 0.25)
  // meets z = 6 transversely (90 deg solid wedge). Must evaluate as a strictly valid 2-manifold solid.
  const grazingSeamDoc = makeDoc([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [20, 10],
    },
    { id: 'ext', kind: 'extrude', sketch: 'sk', from: 0, height: 6 },
    {
      id: 'hole1',
      kind: 'hole',
      target: 'ext',
      face: 'ext.top',
      center: [10, 0.5],
      radius: 0.25,
      through: true,
    },
    {
      id: 'fil1',
      kind: 'fillet',
      target: 'hole1',
      edges: ['ext.side0|ext.top'],
      radius: 0.25,
    },
  ]);

  const snap = evaluateCadPart(grazingSeamDoc);
  assertStrictWatertight(snap, 'g1-fillet-seam-grazing-hole-rim');

  // Contrast: genuine zero-thickness wall tangency (hole rim at y = 0 tangent to outer wall y = 0) MUST still refuse.
  const zeroWallHoleDoc = makeDoc([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [20, 10],
    },
    { id: 'ext', kind: 'extrude', sketch: 'sk', from: 0, height: 6 },
    {
      id: 'holeZero',
      kind: 'hole',
      target: 'ext',
      face: 'ext.top',
      center: [10, 0.5],
      radius: 0.5,
      through: true,
    },
  ]);

  assert.throws(
    () => evaluateCadPart(zeroWallHoleDoc),
    (err) => {
      const code = kernelDiagnosticOf(err)?.diagnosticCode ?? kernelDiagnosticOf(err?.details)?.diagnosticCode ?? err?.details?.diagnosticCode;
      assert.equal(code, 'NON_MANIFOLD_TANGENT_CONTACT');
      return true;
    },
  );
});

test('#4942 Wave 9.2: single planar wall Draft adjacent to G1 tangent corner fillets succeeds via planar wedge fallback while partial curved chain Draft refuses', () => {
  // Rounded rectangle prism: bot/right/top/left planar walls joined by 4 tangent R = 2 corner arcs.
  const roundedRectSegments = [
    { kind: 'line', start: [2, 0], end: [18, 0] },
    { kind: 'arc', center: [18, 2], start: [18, 0], end: [20, 2], direction: 'ccw' },
    { kind: 'line', start: [20, 2], end: [20, 8] },
    { kind: 'arc', center: [18, 8], start: [20, 8], end: [18, 10], direction: 'ccw' },
    { kind: 'line', start: [18, 10], end: [2, 10] },
    { kind: 'arc', center: [2, 8], start: [2, 10], end: [0, 8], direction: 'ccw' },
    { kind: 'line', start: [0, 8], end: [0, 2] },
    { kind: 'arc', center: [2, 2], start: [0, 2], end: [2, 0], direction: 'ccw' },
  ];
  const sideTags = { outer: ['bot', 'cBR', 'right', 'cTR', 'top', 'cTL', 'left', 'cBL'] };

  for (const angle of [5, -5]) {
    const planarWallDraftDoc = makeDoc([
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: roundedRectSegments,
        closed: true,
        sideTags,
      },
      { id: 'ext', kind: 'extrude', sketch: 'sk', from: 0, height: 6 },
      { id: 'dPlanar', kind: 'draft', target: 'ext', faces: ['ext.side[bot]'], angle, pull: 'z', neutral: 0 },
    ]);
    const snap = evaluateCadPart(planarWallDraftDoc);
    assertStrictWatertight(snap, `planar-wall-adjacent-to-fillets-${angle}`);
    const expectedNz = Math.sin((Math.abs(angle) * Math.PI) / 180);
    const botFace = snap.outputs[0].brep.faces.find(
      (f) => f.analytic?.kind === 'plane' && Math.abs(f.analytic.normal[1]) > 0.9 && Math.abs(Math.abs(f.analytic.normal[2]) - expectedNz) <= 1e-4,
    );
    assert.ok(botFace, `drafted planar wall tilted by ${angle} deg stays analytic plane`);
  }

  // Partial curved wall selection on the same G1 tangent chain (!allPlanar) must still refuse with DRAFT_INVALID_CHAIN_TRANSITION.
  const partialCurvedDraftDoc = makeDoc([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      segments: roundedRectSegments,
      closed: true,
      sideTags,
    },
    { id: 'ext', kind: 'extrude', sketch: 'sk', from: 0, height: 6 },
    { id: 'dCurvedPartial', kind: 'draft', target: 'ext', faces: ['ext.side[cBR]'], angle: 5, pull: 'z', neutral: 0 },
  ]);

  assert.throws(
    () => evaluateCadPart(partialCurvedDraftDoc),
    (err) => {
      const code = kernelDiagnosticOf(err)?.diagnosticCode ?? kernelDiagnosticOf(err?.details)?.diagnosticCode ?? err?.details?.diagnosticCode;
      assert.equal(code, 'DRAFT_INVALID_CHAIN_TRANSITION');
      return true;
    },
  );
});

test('#4942 Wave 9.3: sub-ULP NURBS splitting near degree-multiplicity interior knots and open NURBS wall Draft preserve clamped endpoint multiplicity', () => {
  const tL = 0.02 / 1.04;
  const tR = 1.02 / 1.04;
  const c = {
    degree: 3,
    knots: [0, 0, 0, 0, tL, tL, tL, 0.5, tR, tR, tR, 1, 1, 1, 1],
    controlPoints: Array.from({ length: 11 }, (_, i) => [i * 1.8 - 9, 8 + 3 * Math.sin(i * 0.45)]),
    weights: [1, 1.05, 0.95, 1, 1.1, 0.92, 1.04, 1, 0.97, 1.03, 1],
  };

  for (const eps of [-1e-16, -1e-15, -1e-13, 0, 1e-16, 1e-15, 1e-13]) {
    const uA = tL + eps;
    const uB = tR - eps;
    const [leftHalf, rightHalf] = splitNurbs2At(c, uA);
    for (const [idx, half] of [leftHalf, rightHalf].entries()) {
      assert.doesNotThrow(() =>
        validateCurve({
          kind: 'curve',
          id: `half_${idx}`,
          degree: half.degree,
          knots: half.knots,
          controlPoints: half.controlPoints.map((p) => [p[0], p[1], 0]),
          weights: half.weights,
        }),
      );
    }

    const chunks = restrictNurbs2Interval(c, uA, uB, 16);
    assert.equal(chunks.length, 1);
    const sub = chunks[0];
    assert.doesNotThrow(() =>
      validateCurve({
        kind: 'curve',
        id: 'restricted',
        degree: sub.degree,
        knots: sub.knots,
        controlPoints: sub.controlPoints.map((p) => [p[0], p[1], 0]),
        weights: sub.weights,
      }),
    );
    for (const f of [0, 0.25, 0.5, 0.75, 1]) {
      const pOrig = evaluateNurbs2(c, uA + f * (uB - uA));
      const pSub = evaluateNurbs2(sub, f);
      assert.ok(Math.hypot(pOrig[0] - pSub[0], pOrig[1] - pSub[1]) <= 1e-10, `eps=${eps} f=${f} point fidelity`);
    }
  }

  for (const [angle, neutral] of [[6, 0], [-6, 0], [8, 4], [-8, 4]]) {
    const openNurbsDraftDoc = makeDoc([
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
      { id: 'd', kind: 'draft', target: 'ext', faces: ['ext.side[topWave]'], angle, pull: 'z', neutral },
    ]);
    const snap = evaluateCadPart(openNurbsDraftDoc);
    assertStrictWatertight(snap, `open-nurbs-draft-${angle}-n${neutral}`);
  }
});
