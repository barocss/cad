import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, importStep } from '@barocss/cad';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluateDoc, exportStudioStep } from '../src/engine/evaluate';
import { loftSections, twoGuideLoftSections } from '../src/app/profiles';
import type { DisplayMesh } from '../src/engine/mesh';
import type { LoopSegment, SketchNode } from '../src/doc/types';

function signedVolume(mesh: DisplayMesh): number {
  let v = 0;
  const p = mesh.positions, i = mesh.indices;
  for (let t = 0; t < i.length; t += 3) {
    const a = i[t] * 3, b = i[t + 1] * 3, c = i[t + 2] * 3;
    v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
      - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
      + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
  }
  return v;
}

const circleSegs = (cx: number, cy: number, r: number): LoopSegment[] => [
  { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
  { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: 'ccw' },
];

const rectSegs = (x0: number, y0: number, x1: number, y1: number): LoopSegment[] => [
  { kind: 'line', start: [x0, y0] },
  { kind: 'line', start: [x1, y0] },
  { kind: 'line', start: [x1, y1] },
  { kind: 'line', start: [x0, y1] },
];

test('cad-model: evaluateDoc reproduces Issue #1173 hollow pipe elbow sweep with outward display mesh & STEP roundtrip', () => {
  const sketch: SketchNode = {
    kind: 'sketch',
    profile: 'loop',
    segments: circleSegs(0, 0, 12),
    holes: [circleSegs(0, 0, 8)],
  };
  let doc = emptyDoc();
  doc = withNode(doc, sketch);
  doc = withNode(doc, {
    kind: 'sweep',
    sketch: 0,
    path: [
      { kind: 'straight', length: 25 },
      { kind: 'bend', radius: 30, angle: 90, toward: 'x' },
      { kind: 'straight', length: 25 },
    ],
  });

  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, JSON.stringify(!res.ok && res.error));
  assert.equal(res.bodies.length, 1);

  const expectedVol = Math.PI * (12 * 12 - 8 * 8) * (25 + 30 * (Math.PI / 2) + 25);
  assert.ok(res.bodies[0].volume !== null && Math.abs(res.bodies[0].volume - expectedVol) < 1e-2, `hollow pipe volume ${res.bodies[0].volume} vs ${expectedVol}`);
  const meshVol = signedVolume(res.bodies[0].mesh);
  assert.ok(meshVol > 0 && Math.abs(meshVol - expectedVol) / expectedVol < 0.03, `display mesh volume ${meshVol} vs ${expectedVol}`);

  const step = exportStudioStep(doc, { name: 'pipe-elbow' });
  const imported = importStep(step.text);
  assert.equal(checkBrep(imported, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(imported, 1, { segmentsPerQuarter: 24 }).volume - expectedVol) < 1);
});

test('cad-model: evaluateDoc holed loft reducer (linear and smooth) & loftSections preservation/refusals', () => {
  const s0: SketchNode = {
    kind: 'sketch',
    profile: 'loop',
    segments: rectSegs(-20, -15, 20, 15),
    holes: [rectSegs(-14, -9, 14, 9)],
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  };
  const s1: SketchNode = {
    kind: 'sketch',
    profile: 'loop',
    segments: rectSegs(-12, -8, 12, 8),
    holes: [rectSegs(-7, -4, 7, 4)],
    plane: { origin: [0, 0, 50], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  };
  const sMismatched: SketchNode = {
    kind: 'sketch',
    profile: 'loop',
    segments: rectSegs(-10, -10, 10, 10),
    plane: { origin: [0, 0, 80], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  };

  // loftSections projects holes cleanly across parallel planes and rejects mismatched hole counts
  const projected = loftSections([s0, s1], [0, 1], {});
  assert.ok('sections' in projected, 'error' in projected ? projected.error : '');
  assert.equal(projected.sections.length, 2);
  assert.equal(projected.sections[0].node.holes?.length, 1);
  assert.equal(projected.sections[1].node.holes?.length, 1);
  assert.equal(projected.sections[1].z, 50);

  const mismatched = loftSections([s0, sMismatched], [0, 1], {});
  assert.ok('error' in mismatched);
  assert.match(mismatched.error, /hole/);

  // twoGuideLoftSections still refuses holes
  const twoGuideRejected = twoGuideLoftSections([s0, s1], [0, 1], {});
  assert.ok('error' in twoGuideRejected);
  assert.match(twoGuideRejected.error, /hole/);

  // Evaluate projected holed loft reducer in cad-model
  let doc = emptyDoc();
  doc = withNode(doc, projected.sections[0].node);
  doc = withNode(doc, projected.sections[1].node);
  doc = withNode(doc, {
    kind: 'loft',
    sections: [
      { sketch: 0, z: projected.sections[0].z },
      { sketch: 1, z: projected.sections[1].z },
    ],
  });

  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, JSON.stringify(!res.ok && res.error));
  assert.ok(res.bodies[0].volume !== null && Math.abs(res.bodies[0].volume - 23500) < 1e-4, `loft reducer volume ${res.bodies[0].volume}`);
  const meshVol = signedVolume(res.bodies[0].mesh);
  assert.ok(Math.abs(meshVol - 23500) < 1e-2);

  // Smooth multi-section hollow pipe loft
  const pipe0: SketchNode = { kind: 'sketch', profile: 'loop', segments: circleSegs(0, 0, 22), holes: [circleSegs(0, 0, 14)] };
  const pipe1: SketchNode = { kind: 'sketch', profile: 'loop', segments: circleSegs(0, 0, 16), holes: [circleSegs(0, 0, 10)] };
  const pipe2: SketchNode = { kind: 'sketch', profile: 'loop', segments: circleSegs(0, 0, 12), holes: [circleSegs(0, 0, 6)] };
  let smoothDoc = emptyDoc();
  smoothDoc = withNode(smoothDoc, pipe0);
  smoothDoc = withNode(smoothDoc, pipe1);
  smoothDoc = withNode(smoothDoc, pipe2);
  smoothDoc = withNode(smoothDoc, {
    kind: 'loft',
    smooth: true,
    sections: [
      { sketch: 0, z: 0 },
      { sketch: 1, z: 25 },
      { sketch: 2, z: 50 },
    ],
  });
  const smoothRes = evaluateDoc(smoothDoc, 1);
  assert.ok(smoothRes.ok, JSON.stringify(!smoothRes.ok && smoothRes.error));
  assert.ok(signedVolume(smoothRes.bodies[0].mesh) > 0);
});
