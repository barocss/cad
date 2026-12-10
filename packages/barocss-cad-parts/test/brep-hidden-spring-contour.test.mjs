import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  checkBrep, evaluateCadPart, projectBrepHiddenLines, surfaceD1Evaluator, surfaceEvaluator,
} from '@barocss/cad';
import { registerCadPartsOperations } from '../src/registry.ts';

registerCadPartsOperations();

const SPRING_DOC = JSON.parse(
  readFileSync(resolve(process.cwd(), 'conformance/r12c/spring-open.json'), 'utf8'),
).input.partDocument;

// Issue #768 saved query 2: ISO view (1, -1, 1)/sqrt(3), source face s/s_shell/s_f2_24 (s.wire#99),
// false-covering tessellated face s/s_shell/s_f3_24 (s.wire#100), triangle 129468.
const INV_SQRT3 = 1 / Math.sqrt(3);
const ISO_VIEW = { toward: [INV_SQRT3, -INV_SQRT3, INV_SQRT3], up: [0, 0, 1] };
const QUERY2_POINT = [-9.254266321346618, -0.8470369751819704, 22.85980173524277];
const QUERY2_XY = [-7.1427000597973915, 22.09718696562076];

function unit3(v) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}
function cross3(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function buildNativeContourCurveOnF2(brep, vStart = 3.01, vEnd = 3.2984586835417002, steps = 60) {
  const f2 = brep.faces.find(f => f.id === 's/s_shell/s_f2_24');
  assert.ok(f2 && f2.surface.kind === 'surface', 'expected native NURBS face s/s_shell/s_f2_24');
  const d1 = surfaceD1Evaluator(f2.surface);
  const toward = ISO_VIEW.toward;
  const sign = f2.sense === 'forward' ? 1 : -1;
  const nDot = (u, v) => {
    const ev = d1(u, v);
    const n = cross3(ev.du, ev.dv);
    return (sign * dot3(n, toward)) / Math.hypot(n[0], n[1], n[2]);
  };
  const points = [];
  for (let i = 0; i <= steps; i++) {
    const v = i === steps ? vEnd : vStart + ((vEnd - vStart) * i) / steps;
    if (i === steps) {
      points.push(d1(1.0, v).point);
      continue;
    }
    let a = 0.0, b = 1.0;
    let fa = nDot(a, v), fb = nDot(b, v);
    assert.ok(fa * fb <= 0, `contour bracket expected at v=${v} (fa=${fa}, fb=${fb})`);
    for (let it = 0; it < 52; it++) {
      const m = 0.5 * (a + b), fm = nDot(m, v);
      if (fa * fm <= 0) { b = m; fb = fm; } else { a = m; fa = fm; }
    }
    points.push(d1(0.5 * (a + b), v).point);
  }
  const n = points.length;
  const knots = [0, 0, ...Array.from({ length: n - 2 }, (_, i) => (i + 1) / (n - 1)), 1, 1];
  return {
    id: 'spring-native-contour-f2',
    kind: 'curve',
    degree: 1,
    controlPoints: points,
    knots,
    weights: points.map(() => 1),
  };
}

function boxAt(cx, cy, cz, half) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [cx - half, cy - half], max: [cx + half, cy + half] },
      { id: 'b', kind: 'extrude', sketch: 's', from: cz - half, height: 2 * half },
    ],
  }).outputs[0].brep;
}

function closestPieceAtXY(edge, xy) {
  let best = null;
  for (const piece of edge.pieces) {
    if (piece.ink === false || piece.curve.kind !== 'polyline') continue;
    for (const pt of piece.curve.points) {
      const d = Math.hypot(pt[0] - xy[0], pt[1] - xy[1]);
      if (!best || d < best.dist) best = { dist: d, visible: piece.visible, pt };
    }
  }
  return best;
}

test('native Spring contour at saved query 2 rejects false tessellated cover from s_f3_24 (#768)', () => {
  const brep = evaluateCadPart(SPRING_DOC).outputs[0].brep;
  assert.ok(checkBrep(brep, { strict: true }).valid);
  const before = JSON.stringify(brep);

  // 1. Exact native contour of s/s_shell/s_f2_24 running directly into saved query 2
  //    (where triangle 129468 of s/s_shell/s_f3_24 projects +0.229 mm in front of tau).
  const contourCurve = buildNativeContourCurveOnF2(brep);
  const lastPt = contourCurve.controlPoints.at(-1);
  assert.ok(
    Math.hypot(lastPt[0] - QUERY2_POINT[0], lastPt[1] - QUERY2_POINT[1], lastPt[2] - QUERY2_POINT[2]) < 1e-10,
    'contour endpoint must match saved query 2 point',
  );

  const withCurve = projectBrepHiddenLines([brep], ISO_VIEW, {
    segmentsPerQuarter: 12,
    curves: [{ name: 'native-contour-f2', curve: contourCurve }],
  });
  const nativeEdge = withCurve.edges.find(e => e.name === 'native-contour-f2');
  assert.ok(nativeEdge, 'expected independent native contour curve');
  const hiddenNative = nativeEdge.pieces.filter(p => !p.visible && p.ink !== false);
  const visibleNative = nativeEdge.pieces.filter(p => p.visible && p.ink !== false);
  assert.equal(hiddenNative.length, 0, 'native contour through query 2 must have zero false-hidden pieces');
  assert.equal(visibleNative.length, 1, 'native contour through query 2 must stay one continuous visible run');
  const atQ2 = closestPieceAtXY(nativeEdge, QUERY2_XY);
  assert.ok(atQ2 && atQ2.dist < 1e-3 && atQ2.visible, 'saved query 2 must be strictly visible');

  // 2. Full unchanged Spring silhouettes: all 6 coils including coil 5 (s.wire#99 / s.wire#100)
  //    must refine cleanly onto the native contour and meet at query 2 without false breaks.
  const full = projectBrepHiddenLines([brep], ISO_VIEW, { segmentsPerQuarter: 12 });
  const f99 = full.edges.find(e => e.name === 's.wire#99~sil0');
  const f100 = full.edges.find(e => e.name === 's.wire#100~sil0');
  assert.ok(f99 && f100, 'expected silhouettes on s.wire#99 and s.wire#100');
  assert.equal(f99.pieces.filter(p => p.visible && p.ink !== false).length, 1, 's.wire#99~sil0 stays one unbroken visible contour');
  assert.equal(f99.pieces.filter(p => !p.visible && p.ink !== false).length, 0, 's.wire#99~sil0 has no false hidden segments');
  const f99AtQ2 = closestPieceAtXY(f99, QUERY2_XY);
  const f100AtQ2 = closestPieceAtXY(f100, QUERY2_XY);
  assert.ok(f99AtQ2 && f99AtQ2.dist < 1e-3 && f99AtQ2.visible, `s.wire#99~sil0 must reach query 2 visibly (got dist=${f99AtQ2?.dist})`);
  assert.ok(f100AtQ2 && f100AtQ2.dist < 1e-3 && f100AtQ2.visible, `s.wire#100~sil0 must meet query 2 visibly (got dist=${f100AtQ2?.dist})`);
  assert.ok(
    f100.pieces.some(p => !p.visible && p.ink !== false),
    's.wire#100~sil0 must preserve real inter-coil occlusion behind coil 6',
  );
  assert.equal(JSON.stringify(brep), before, 'input Spring B-rep must remain immutable');
});

test('positive occluder control: real foreground solid hides query 2 while rear solid does not (#768)', () => {
  const brep = evaluateCadPart(SPRING_DOC).outputs[0].brep;
  const contourCurve = buildNativeContourCurveOnF2(brep);
  const t = ISO_VIEW.toward;

  // Foreground box centered 4 mm in front of query 2 along +toward, offset slightly off the cube diagonal
  // so no visible box corner edge coincides with query 2 in ISO projection.
  const frontBox = boxAt(
    QUERY2_POINT[0] + 4 * t[0] + 0.6,
    QUERY2_POINT[1] + 4 * t[1] + 0.6,
    QUERY2_POINT[2] + 4 * t[2],
    2.0,
  );
  assert.ok(checkBrep(frontBox, { strict: true }).valid);
  const occluded = projectBrepHiddenLines([brep, frontBox], ISO_VIEW, {
    segmentsPerQuarter: 12,
    prefixes: ['sp.', 'occ.'],
    curves: [{ name: 'native-contour-f2', curve: contourCurve }],
  });
  const occNative = occluded.edges.find(e => e.name === 'native-contour-f2');
  const occSil99 = occluded.edges.find(e => e.name === 'sp.s.wire#99~sil0');
  assert.ok(occNative && occSil99);
  const occQ2 = closestPieceAtXY(occNative, QUERY2_XY);
  assert.ok(occQ2 && occQ2.dist < 1e-3 && !occQ2.visible, 'foreground solid must hide native contour at query 2');
  assert.ok(occSil99.pieces.some(p => !p.visible && p.ink !== false), 'foreground solid must hide s.wire#99~sil0');

  // Rear box centered 6 mm behind query 2 along -toward must NOT hide query 2.
  const rearBox = boxAt(
    QUERY2_POINT[0] - 6 * t[0],
    QUERY2_POINT[1] - 6 * t[1],
    QUERY2_POINT[2] - 6 * t[2],
    1.5,
  );
  const unoccluded = projectBrepHiddenLines([brep, rearBox], ISO_VIEW, {
    segmentsPerQuarter: 12,
    prefixes: ['sp.', 'rear.'],
    curves: [{ name: 'native-contour-f2', curve: contourCurve }],
  });
  const rearNative = unoccluded.edges.find(e => e.name === 'native-contour-f2');
  assert.ok(rearNative);
  assert.equal(rearNative.pieces.filter(p => !p.visible && p.ink !== false).length, 0, 'rear box must not occlude query 2');
});

test('certified native miss preserves genuine native NURBS hits on s_f3_24 (#768)', () => {
  const brep = evaluateCadPart(SPRING_DOC).outputs[0].brep;
  const f3 = brep.faces.find(f => f.id === 's/s_shell/s_f3_24');
  assert.ok(f3 && f3.surface.kind === 'surface');
  const eval3 = surfaceEvaluator(f3.surface);
  const hitCenter = eval3(0.5, 2.5);
  const t = ISO_VIEW.toward;
  const right = unit3(cross3(ISO_VIEW.up, t));

  const seg = (id, shiftToward) => {
    const c = [hitCenter[0] + shiftToward * t[0], hitCenter[1] + shiftToward * t[1], hitCenter[2] + shiftToward * t[2]];
    const a = [c[0] - 0.05 * right[0], c[1] - 0.05 * right[1], c[2] - 0.05 * right[2]];
    const b = [c[0] + 0.05 * right[0], c[1] + 0.05 * right[1], c[2] + 0.05 * right[2]];
    return { id, kind: 'curve', degree: 1, controlPoints: [a, b], knots: [0, 0, 1, 1], weights: [1, 1] };
  };

  const proj = projectBrepHiddenLines([brep], ISO_VIEW, {
    segmentsPerQuarter: 12,
    curves: [
      { name: 'behind-f3', curve: seg('behind', -0.2) },
      { name: 'infront-f3', curve: seg('infront', 0.2) },
    ],
  });
  const behind = proj.edges.find(e => e.name === 'behind-f3');
  const infront = proj.edges.find(e => e.name === 'infront-f3');
  assert.ok(behind && infront);
  assert.ok(behind.pieces.every(p => !p.visible), 'segment genuinely behind s_f3_24 must remain completely hidden');
  assert.ok(infront.pieces.every(p => p.visible), 'segment strictly in front of s_f3_24 must remain completely visible');
});
