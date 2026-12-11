import test from 'node:test';
import assert from 'node:assert/strict';
import {
  importGeneralIGES,
  isIGESGeneralError,
  evaluateCurve,
  evaluateSurface,
  curveDomain,
  surfaceDomain,
  fairSurface,
  evaluateCadPart,
  checkBrep,
  tessellateBrep,
  massPropertiesOf,
} from '../dist/index.js';
import { fitSetbackG1Patch } from '../dist/blend/setback-fit.js';

function pad8(n) {
  return String(n).padStart(8, ' ');
}

function buildIgesFile({ unitFlag = 2, product = 'EXTERNAL_CAD', entities }) {
  const lines = [];
  const rec = (body, sec, seq) => body.padEnd(72, ' ') + sec + String(seq).padStart(7, ' ');
  lines.push(rec('External CAD IGES 5.3 Conformance Fixture', 'S', 1));
  const gText = `1H,,1H;,${product.length}H${product},10Hsample.igs,9HExternal,4H2026,32,38,6,308,15,${product.length}H${product},1.0,${unitFlag},2HMM,1,0.001,15H20261211.000000,0.0001,1000.0,6HAuthor,3HOrg,11,0,15H20261211.000000;`;
  const gLines = [];
  for (let i = 0; i < gText.length; i += 72) {
    gLines.push(rec(gText.slice(i, i + 72), 'G', gLines.length + 1));
  }
  lines.push(...gLines);

  const dLines = [];
  const pLines = [];
  let pSeq = 1;
  for (let idx = 0; idx < entities.length; idx++) {
    const e = entities[idx];
    const dePtr = idx * 2 + 1;
    const pStart = pSeq;
    const paramStr = `${e.type},${e.params.join(',')};`;
    const chunks = [];
    for (let c = 0; c < paramStr.length; c += 64) chunks.push(paramStr.slice(c, c + 64));
    for (const chunk of chunks) {
      pLines.push(chunk.padEnd(64, ' ') + pad8(dePtr) + 'P' + String(pSeq).padStart(7, ' '));
      pSeq++;
    }
    const status = String(e.status ?? '00000000').padStart(8, '0');
    const transform = e.transform ?? 0;
    const form = e.form ?? 0;
    const label = String(e.label ?? '').slice(0, 8).padStart(8, ' ');
    const d1 = pad8(e.type) + pad8(pStart) + pad8(0) + pad8(0) + pad8(0) + pad8(0) + pad8(transform) + pad8(0) + status;
    const d2 = pad8(e.type) + pad8(0) + pad8(0) + pad8(chunks.length) + pad8(form) + pad8(0) + pad8(0) + label + pad8(0);
    dLines.push(rec(d1, 'D', dePtr));
    dLines.push(rec(d2, 'D', dePtr + 1));
  }
  lines.push(...dLines, ...pLines);
  const tBody = `S${String(1).padStart(7, '0')}G${String(gLines.length).padStart(7, '0')}D${String(dLines.length).padStart(7, '0')}P${String(pLines.length).padStart(7, '0')}`;
  lines.push(rec(tBody, 'T', 1));
  return lines.join('\n') + '\n';
}

/** Independent Cox-de Boor rational B-spline evaluator supporting unclamped knot vectors. */
function evalRawRationalBspline1D(knots, poles, weights, degree, u) {
  const n = poles.length;
  const uStart = knots[degree];
  const uEnd = knots[n];
  let span = degree;
  if (u >= uEnd) {
    span = n - 1;
    while (span > degree && knots[span] === knots[span + 1]) span--;
  } else {
    for (let i = degree; i < n; i++) {
      if (u >= knots[i] && u < knots[i + 1]) {
        span = i;
        break;
      }
    }
  }
  // Basis functions N_{span-degree..span, degree}(u)
  const N = new Array(degree + 1).fill(0);
  N[0] = 1;
  for (let p = 1; p <= degree; p++) {
    const next = new Array(p + 1).fill(0);
    for (let r = 0; r < p; r++) {
      const left = knots[span + 1 - p + r];
      const right = knots[span + 1 + r];
      const denom = right - left;
      const saved = denom > 0 ? N[r] / denom : 0;
      next[r] += (right - u) * saved;
      next[r + 1] += (u - left) * saved;
    }
    for (let r = 0; r <= p; r++) N[r] = next[r];
  }
  let wx = 0, wy = 0, wz = 0, wSum = 0;
  for (let r = 0; r <= degree; r++) {
    const idx = span - degree + r;
    const b = N[r] * weights[idx];
    wx += b * poles[idx][0];
    wy += b * poles[idx][1];
    wz += b * poles[idx][2];
    wSum += b;
  }
  return [wx / wSum, wy / wSum, wz / wSum];
}

function evalRawRationalSurface(knotsU, knotsV, poles, weights, degU, degV, u, v) {
  const nu = poles.length;
  const nv = poles[0].length;
  // First evaluate along V for each u row
  const colPts = [];
  const colW = [];
  for (let i = 0; i < nu; i++) {
    const row = poles[i];
    const rw = weights[i];
    const hPoles = row.map((p, j) => [p[0] * rw[j], p[1] * rw[j], p[2] * rw[j]]);
    const pV = evalRawRationalBspline1D(knotsV, row, rw, degV, v);
    // Compute homogeneous weight along V
    const wCurve = evalRawRationalBspline1D(knotsV, rw.map(w => [w, 0, 0]), new Array(nv).fill(1), degV, v)[0];
    colPts.push(pV);
    colW.push(wCurve);
    void hPoles;
  }
  return evalRawRationalBspline1D(knotsU, colPts, colW, degU, u);
}

test('Issue #3361 / SolidCraft #30442: IGES Type 126 unclamped rational cubic curve uses exact Boehm clamping', () => {
  const degree = 3;
  const poles = [
    [0, 0, 0],
    [10, 25, 5],
    [25, 30, -4],
    [45, 10, 8],
    [60, 0, 2],
    [75, 20, 0],
  ];
  const weights = [1, 1.4, 0.8, 1.2, 0.9, 1];
  // Strictly uniform unclamped knot vector: active domain is [U[3], U[6]] = [3, 6]
  const rawKnots = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const k = poles.length - 1;
  const params = [
    k, degree, 0, 0, 0, 0,
    ...rawKnots,
    ...weights,
    ...poles.flat(),
    3, 6, 0, 0, 1,
  ];
  const iges = buildIgesFile({
    entities: [{ type: 126, params, label: 'UNCLMP_C' }],
  });

  const res = importGeneralIGES(iges, { idPrefix: 'boehm' });
  assert.equal(res.curves.length, 1);
  const curve = res.curves[0];
  assert.equal(res.curveLabels[curve.id], 'UNCLMP_C');

  const [u0, u1] = curveDomain(curve);
  assert.ok(Math.abs(u0 - 3) < 1e-12);
  assert.ok(Math.abs(u1 - 6) < 1e-12);
  // Clamped ends must hold multiplicity degree + 1
  for (let i = 0; i <= degree; i++) assert.ok(Math.abs(curve.knots[i] - 3) < 1e-12);
  for (let i = curve.controlPoints.length; i < curve.knots.length; i++) assert.ok(Math.abs(curve.knots[i] - 6) < 1e-12);

  // Compare imported clamped curve against independent Cox-de Boor evaluator on raw unclamped knots
  let maxErr = 0;
  for (let s = 0; s <= 24; s++) {
    const u = u0 + ((u1 - u0) * s) / 24;
    const actual = evaluateCurve(curve, u);
    const expected = evalRawRationalBspline1D(rawKnots, poles, weights, degree, u);
    const err = Math.hypot(actual[0] - expected[0], actual[1] - expected[1], actual[2] - expected[2]);
    if (err > maxErr) maxErr = err;
  }
  assert.ok(maxErr < 1e-10, `Boehm-clamped IGES 126 curve drifted by ${maxErr} mm`);
});

test('Issue #3361 / SolidCraft #30442 & #30428: IGES Type 128 unclamped rational surface preserves exact geometry and DE label', () => {
  const degU = 2;
  const degV = 2;
  const nu = 4;
  const nv = 4;
  // Unclamped uniform knots: active domain U in [2, 4], V in [2, 4]
  const rawKnotsU = [0, 1, 2, 3, 4, 5, 6];
  const rawKnotsV = [0, 1, 2, 3, 4, 5, 6];
  const poles = Array.from({ length: nu }, (_, i) =>
    Array.from({ length: nv }, (_, j) => [i * 15, j * 12, Math.sin(i * 0.9) * 6 + Math.cos(j * 0.8) * 4]),
  );
  const weights = Array.from({ length: nu }, (_, i) =>
    Array.from({ length: nv }, (_, j) => 1 + 0.15 * ((i + j) % 3)),
  );
  // IGES Type 128 stores weights & poles with U varying fastest inside each V
  const flatW = [];
  const flatP = [];
  for (let v = 0; v < nv; v++) {
    for (let u = 0; u < nu; u++) {
      flatW.push(weights[u][v]);
      flatP.push(...poles[u][v]);
    }
  }
  const params = [
    nu - 1, nv - 1, degU, degV, 0, 0, 0, 0, 0,
    ...rawKnotsU,
    ...rawKnotsV,
    ...flatW,
    ...flatP,
    2, 4, 2, 4,
  ];
  const iges = buildIgesFile({
    entities: [{ type: 128, params, label: 'HOOD_TOP' }],
  });

  const res = importGeneralIGES(iges, { idPrefix: 'surf' });
  assert.equal(res.surfaces.length, 1);
  const surf = res.surfaces[0];
  assert.equal(res.surfaceLabels[surf.id], 'HOOD_TOP');
  const dom = surfaceDomain(surf);
  assert.ok(Math.abs(dom.u[0] - 2) < 1e-12 && Math.abs(dom.u[1] - 4) < 1e-12);
  assert.ok(Math.abs(dom.v[0] - 2) < 1e-12 && Math.abs(dom.v[1] - 4) < 1e-12);

  let maxErr = 0;
  for (let iu = 0; iu <= 8; iu++) {
    const u = dom.u[0] + ((dom.u[1] - dom.u[0]) * iu) / 8;
    for (let iv = 0; iv <= 8; iv++) {
      const v = dom.v[0] + ((dom.v[1] - dom.v[0]) * iv) / 8;
      const actual = evaluateSurface(surf, u, v);
      const expected = evalRawRationalSurface(rawKnotsU, rawKnotsV, poles, weights, degU, degV, u, v);
      const err = Math.hypot(actual[0] - expected[0], actual[1] - expected[1], actual[2] - expected[2]);
      if (err > maxErr) maxErr = err;
    }
  }
  assert.ok(maxErr < 1e-10, `Boehm-clamped IGES 128 surface drifted by ${maxErr} mm`);
});

test('Issue #3361 / SolidCraft #29788: IGES 126 interior over-multiplicity knots (> degree) are pruned and entityBudget is enforced', () => {
  // Degree-2 curve with C0 interior knot at u=1 repeated 3 times (> degree 2) and matching duplicated pole
  const degree = 2;
  const poles = [
    [0, 0, 0],
    [10, 15, 0],
    [20, 0, 0],
    [20, 0, 0], // redundant duplicate pole at mult-3 knot
    [30, -15, 0],
    [40, 0, 0],
  ];
  const weights = [1, 1, 1, 1, 1, 1];
  const knots = [0, 0, 0, 1, 1, 1, 2, 2, 2];
  const iges = buildIgesFile({
    entities: [
      { type: 126, params: [poles.length - 1, degree, 0, 0, 1, 1, ...knots, ...weights, ...poles.flat(), 0, 2, 0, 0, 1], label: 'OVERMULT' },
      { type: 406, params: [1, 0], label: 'PROP_SKIP' }, // unsupported entity -> reported in skippedEntities
    ],
  });

  const res = importGeneralIGES(iges, { entityBudget: 10 });
  assert.equal(res.curves.length, 1);
  assert.equal(res.skippedEntities['406'], 1);
  assert.ok(res.warnings.some(w => w.code === 'UNSUPPORTED_ENTITY' && w.entityType === 406));
  const c = res.curves[0];
  // Interior knot 1 must now have multiplicity <= degree (2)
  const multAtOne = c.knots.filter(t => Math.abs(t - 1) < 1e-12).length;
  assert.equal(multAtOne, 2);
  // Curve evaluates cleanly across both spans
  const pMid1 = evaluateCurve(c, 0.5);
  const pCorner = evaluateCurve(c, 1.0);
  const pMid2 = evaluateCurve(c, 1.5);
  assert.ok(Math.abs(pMid1[1] - 7.5) < 1e-9);
  assert.ok(Math.abs(pCorner[0] - 20) < 1e-9 && Math.abs(pCorner[1]) < 1e-9);
  assert.ok(Math.abs(pMid2[1] - (-7.5)) < 1e-9);

  // entityBudget refusal
  assert.throws(
    () => importGeneralIGES(iges, { entityBudget: 1 }),
    err => isIGESGeneralError(err) && err.code === 'BUDGET',
  );
});

test('Issue #3361 / SolidCraft #30233: fairSurface and fitSetbackG1Patch are invariant far from origin (100000, -50000, 25000)', () => {
  const OFFSET = [100_000, -50_000, 25_000];

  // 1) fairSurface invariance
  const baseControlPoints = Array.from({ length: 7 }, (_, i) =>
    Array.from({ length: 7 }, (_, j) => {
      const bump = i >= 2 && i <= 4 && j >= 2 && j <= 4 ? ((i + j) % 2 === 0 ? 1.8 : -1.5) : 0;
      return [i * 10, j * 10, bump];
    }),
  );
  const shiftedControlPoints = baseControlPoints.map(row =>
    row.map(p => [p[0] + OFFSET[0], p[1] + OFFSET[1], p[2] + OFFSET[2]]),
  );
  const knots = [0, 0, 0, 0, 0.25, 0.5, 0.75, 1, 1, 1, 1];
  const weights = Array.from({ length: 7 }, () => new Array(7).fill(1));
  const baseSurf = { kind: 'surface', id: 's0', degreeU: 3, degreeV: 3, knotsU: knots, knotsV: knots, controlPoints: baseControlPoints, weights };
  const shiftedSurf = { kind: 'surface', id: 's1', degreeU: 3, degreeV: 3, knotsU: knots, knotsV: knots, controlPoints: shiftedControlPoints, weights };

  const f0 = fairSurface(baseSurf, { iterations: 25, preserveContinuity: 'G1' });
  const f1 = fairSurface(shiftedSurf, { iterations: 25, preserveContinuity: 'G1' });

  assert.ok(Math.abs(f0.energyBefore - f1.energyBefore) < 1e-9);
  assert.ok(Math.abs(f0.energyAfter - f1.energyAfter) < 1e-9);
  assert.ok(Math.abs(f0.maxDisplacementMM - f1.maxDisplacementMM) < 1e-9);
  let maxFairDrift = 0;
  for (let i = 0; i < 7; i++) {
    for (let j = 0; j < 7; j++) {
      const a = f0.surface.controlPoints[i][j];
      const b = f1.surface.controlPoints[i][j];
      const d = Math.hypot((b[0] - OFFSET[0]) - a[0], (b[1] - OFFSET[1]) - a[1], (b[2] - OFFSET[2]) - a[2]);
      if (d > maxFairDrift) maxFairDrift = d;
    }
  }
  assert.ok(maxFairDrift < 1e-6, `fairSurface far-from-origin drift ${maxFairDrift} mm exceeds 1e-6`);

  // 2) fitSetbackG1Patch invariance on a 3-sided / 4-sided setback boundary loop
  const makeSegs = origin => {
    const [ox, oy, oz] = origin;
    const pts = [
      [ox, oy, oz],
      [ox + 10, oy, oz + 1],
      [ox + 10, oy + 10, oz + 0.5],
      [ox, oy + 10, oz + 1.2],
    ];
    return pts.map((a, i) => {
      const b = pts[(i + 1) % pts.length];
      return {
        curve: {
          kind: 'curve',
          id: `seg_${i}`,
          degree: 1,
          knots: [0, 0, 1, 1],
          controlPoints: [a, b],
          weights: [1, 1],
        },
        adjFaceNormal: () => [0, 0, 1],
      };
    });
  };
  const p0 = fitSetbackG1Patch('patch_origin', makeSegs([0, 0, 0]), [0, 0, 1]);
  const p1 = fitSetbackG1Patch('patch_far', makeSegs(OFFSET), [0, 0, 1]);
  let maxPatchDrift = 0;
  for (let iu = 0; iu <= 6; iu++) {
    for (let iv = 0; iv <= 6; iv++) {
      const a = evaluateSurface(p0, iu / 6, iv / 6);
      const b = evaluateSurface(p1, iu / 6, iv / 6);
      const d = Math.hypot((b[0] - OFFSET[0]) - a[0], (b[1] - OFFSET[1]) - a[1], (b[2] - OFFSET[2]) - a[2]);
      if (d > maxPatchDrift) maxPatchDrift = d;
    }
  }
  assert.ok(maxPatchDrift < 1e-6, `fitSetbackG1Patch far-from-origin drift ${maxPatchDrift} mm exceeds 1e-6`);
});

test('Issue #3361 / SolidCraft #30079 & #30380: tangent fillet meeting taller wall and directional UV tessellation stay strictly valid', () => {
  // L-stepped solid: 40x30x10 base unioned with 15x30x25 taller wall on X in [0, 15].
  const lPart = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'base_sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'base', kind: 'extrude', sketch: 'base_sk', height: 10 },
      { id: 'wall_sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [15, 30] },
      { id: 'wall', kind: 'extrude', sketch: 'wall_sk', height: 25 },
      { id: 'joined', kind: 'union', target: 'base', tool: 'wall' },
    ],
  });
  const joinedBrep = lPart.outputs[0].brep;
  const joinedCheck = checkBrep(joinedBrep, { strict: true });
  assert.equal(joinedCheck.valid, true);
  assert.deepEqual(joinedCheck.issues, []);
  const stepRootEdge = joinedBrep.edges.find(e => e.name.includes('base.top') && e.name.includes('wall.side1'));
  const underWallEdge = joinedBrep.edges.find(e => e.name.includes('base.top') && e.name.includes('base.side0'));
  const outerLedgeEdge = joinedBrep.edges.find(e => e.name.includes('base.top') && e.name.includes('base.side1'));
  assert.ok(stepRootEdge, `expected concave step root edge, saw: ${joinedBrep.edges.map(e => e.name).join(', ')}`);
  assert.ok(underWallEdge, `expected lower ledge edge running into taller wall, saw: ${joinedBrep.edges.map(e => e.name).join(', ')}`);
  assert.ok(outerLedgeEdge, `expected outer lower ledge edge, saw: ${joinedBrep.edges.map(e => e.name).join(', ')}`);

  // Case A: concave step root fillet + outer ledge fillet
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'base_sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'base', kind: 'extrude', sketch: 'base_sk', height: 10 },
      { id: 'wall_sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [15, 30] },
      { id: 'wall', kind: 'extrude', sketch: 'wall_sk', height: 25 },
      { id: 'joined', kind: 'union', target: 'base', tool: 'wall' },
      { id: 'step_fillet', kind: 'fillet', target: 'joined', edges: [stepRootEdge.name], radius: 3 },
      { id: 'ledge_fillet', kind: 'fillet', target: 'step_fillet', edges: [outerLedgeEdge.name], radius: 2 },
    ],
  });
  const solid = part.outputs[0].brep;
  const solidCheck = checkBrep(solid, { strict: true });
  assert.equal(solidCheck.valid, true);
  assert.deepEqual(solidCheck.issues, []);

  // Case B (SolidCraft #30079): ledge fillet running directly into a taller wall on the coplanar side face
  const partUnderWall = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'base_sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'base', kind: 'extrude', sketch: 'base_sk', height: 10 },
      { id: 'wall_sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [15, 30] },
      { id: 'wall', kind: 'extrude', sketch: 'wall_sk', height: 25 },
      { id: 'joined', kind: 'union', target: 'base', tool: 'wall' },
      { id: 'under_wall_fillet', kind: 'fillet', target: 'joined', edges: [underWallEdge.name], radius: 2 },
    ],
  });
  const underWallCheck = checkBrep(partUnderWall.outputs[0].brep, { strict: true });
  assert.equal(underWallCheck.valid, true);
  assert.deepEqual(underWallCheck.issues, []);

  // Verify directional UV seed tessellation produces a clean closed mesh with accurate volume
  const mesh = tessellateBrep(solid, { step: 2 });
  assert.ok(mesh.indices.length / 3 > 40);
  const mass = massPropertiesOf(part.outputs[0], 2.7);
  // Base 40*30*10 = 12000 + riser 15*30*15 = 6750 -> 18750 mm^3; concave fillet adds ~58 mm^3, convex removes ~26 mm^3
  assert.ok(mass.volume > 18650 && mass.volume < 18950, `unexpected L-bracket volume ${mass.volume}`);
});
