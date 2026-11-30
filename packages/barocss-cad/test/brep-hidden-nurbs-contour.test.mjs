import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, importStep, outputOf, projectBrepHiddenLines } from '../dist/index.js';
import { revolvedProfileStep } from './step-fixtures.mjs';

const CAMERA_DIR = [65 - 340, 0 + 420, 65 - 300];
const CAMERA_LEN = Math.hypot(...CAMERA_DIR);
const TOWARD = [-CAMERA_DIR[0] / CAMERA_LEN, -CAMERA_DIR[1] / CAMERA_LEN, -CAMERA_DIR[2] / CAMERA_LEN];
const VIEW = { toward: TOWARD, up: [0, 0, 1] };

function maxTurnDegrees(points) {
  let worst = 0;
  for (let i = 1; i + 1 < points.length; i++) {
    const ax = points[i][0] - points[i - 1][0], ay = points[i][1] - points[i - 1][1];
    const bx = points[i + 1][0] - points[i][0], by = points[i + 1][1] - points[i][1];
    const al = Math.hypot(ax, ay), bl = Math.hypot(bx, by);
    if (al < 1e-9 || bl < 1e-9) continue;
    const cos = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (al * bl)));
    worst = Math.max(worst, Math.acos(cos) * 180 / Math.PI);
  }
  return worst;
}

test('STEP B-spline vase produces smooth trim-safe native surface silhouettes at q=12 (#820)', () => {
  const vase = importStep(revolvedProfileStep());
  const proj = projectBrepHiddenLines([vase], VIEW, { segmentsPerQuarter: 12 });
  for (const name of ['wall#1~sil0', 'wall#2~sil0']) {
    const edge = proj.edges.find(e => e.name === name);
    assert.ok(edge, `expected silhouette ${name}`);
    const visible = edge.pieces.filter(p => p.visible && p.ink !== false);
    const hidden = edge.pieces.filter(p => !p.visible && p.ink !== false);
    assert.equal(visible.length, 1, `${name} should stay one continuous visible contour`);
    assert.equal(hidden.length, 0, `${name} should have no self-occluded fragments`);
    assert.equal(visible[0].curve.kind, 'polyline');
    assert.ok(visible[0].curve.points.length >= 40, `${name} should refine beyond coarse q12 chords, got ${visible[0].curve.points.length} pts`);
    const maxTurn = maxTurnDegrees(visible[0].curve.points);
    assert.ok(maxTurn < 6, `${name} max consecutive segment turn should be < 6 deg, got ${maxTurn.toFixed(2)} deg`);
  }
});

test('a genuine foreground solid still hides the covered interval of a refined NURBS vase silhouette (#820)', () => {
  const vase = importStep(revolvedProfileStep());
  const blocker = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [-30, -40], max: [30, -15], plane: { origin: [0, 0, 2], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
    ],
  });
  const proj = projectBrepHiddenLines([vase, outputOf(blocker, 'b').brep], VIEW, { segmentsPerQuarter: 12 });
  const hiddenSils = proj.edges
    .filter(e => e.name.startsWith('wall#') && e.name.includes('~sil'))
    .flatMap(e => e.pieces.filter(p => !p.visible && p.ink !== false));
  assert.ok(hiddenSils.length > 0, 'foreground solid must occlude covered portion of refined vase silhouette');
});

test('full-round R15 transverse rib joins cylinder silhouette cleanly to split back rim arc (#820)', () => {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'ps', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'p', kind: 'extrude', sketch: 'ps', height: 4 },
      { id: 'rs', kind: 'sketch', profile: 'rectangle', min: [5, 12], max: [35, 18], plane: { origin: [0, 0, 3], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'r', kind: 'extrude', sketch: 'rs', height: 17 },
      { id: 'u', kind: 'union', target: 'p', tool: 'r' },
      { id: 'fr', kind: 'full-round', target: 'u', faces: ['r.top'], along: 'y' },
    ],
  });
  const brep = outputOf(snap, 'fr').brep;
  const proj = projectBrepHiddenLines([brep], VIEW, { segmentsPerQuarter: 12 });
  const sil = proj.edges.find(e => e.name === 'fr.round0~sil0');
  const arc = proj.edges.find(e => e.name === 'fr.round0|r.side2#1');
  assert.ok(sil && arc, 'expected cylinder silhouette and back rim arc');
  assert.equal(sil.pieces[0].curve.kind, 'line');
  const visArc = arc.pieces.find(p => p.visible && p.ink !== false);
  assert.ok(visArc && visArc.curve.kind === 'arc');
  const c = visArc.curve;
  const arcStart = [c.center[0] + c.u[0] * Math.cos(c.t0) + c.v[0] * Math.sin(c.t0), c.center[1] + c.u[1] * Math.cos(c.t0) + c.v[1] * Math.sin(c.t0)];
  const gap = Math.hypot(sil.pieces[0].curve.a[0] - arcStart[0], sil.pieces[0].curve.a[1] - arcStart[1]);
  assert.ok(gap < 1e-6, `expected silhouette to meet split rim arc within 1e-6, got ${gap}`);

  // Verify a real foreground solid still occludes the split convex rim arc.
  const cover = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'cs', kind: 'sketch', profile: 'rectangle', min: [12, 0], max: [28, 10], plane: { origin: [0, 0, 14], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'cb', kind: 'extrude', sketch: 'cs', height: 16 },
    ],
  });
  const covered = projectBrepHiddenLines([brep, outputOf(cover, 'cb').brep], VIEW, { segmentsPerQuarter: 12 });
  const covArc = covered.edges.find(e => e.name === 'fr.round0|r.side2#1');
  assert.ok(covArc);
  const visSpanUncovered = visArc.curve.t1 - visArc.curve.t0;
  const visSpanCovered = covArc.pieces.filter(p => p.visible && p.ink !== false).reduce((s, p) => s + (p.curve.t1 - p.curve.t0), 0);
  assert.ok(visSpanCovered < visSpanUncovered - 0.1, 'foreground cover must hide covered interval of split convex rim');
});
