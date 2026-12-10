import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, outputOf } from '@barocss/cad';
import { projectBreps, projectFourViews, renderPng, renderSvg } from '../src/index.js';

const doc = (features: readonly Record<string, unknown>[]) =>
  ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features }) as Parameters<typeof evaluateCadPart>[0];

const pngDimensions = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return [view.getUint32(16), view.getUint32(20)] as const;
};

const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { kind: 'line', start: [x0, y0] },
  { kind: 'line', start: [x1, y0] },
  { kind: 'line', start: [x1, y1] },
  { kind: 'line', start: [x0, y1] },
];

test('transform-face: single/four-view projection, SVG and PNG render cleanly', async () => {
  const snap = evaluateCadPart(doc([
    { id: 's', kind: 'sketch', profile: 'loop', segments: rect(0, 0, 20, 20) },
    { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
    { id: 'h', kind: 'hole', target: 'b', center: [10, 10], radius: 3 },
    { id: 'tf', kind: 'transform-face', target: 'h', faces: ['b.top'], mode: 'rotate', pivot: [10, 10, 10], axis: 'y', angle: 15 },
  ]));
  const brep = outputOf(snap, 'tf').brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);

  const single = projectBreps([brep], { view: 'iso' });
  const four = projectFourViews([brep]);
  assert.deepEqual(four.views.map(v => v.id), ['front', 'top', 'right', 'iso']);
  for (const projected of [single, four]) {
    const svg = renderSvg(projected, { width: 640, height: 480, padding: 24 });
    assert.ok(svg.includes('<svg') && svg.includes('<path'));
    assert.deepEqual(pngDimensions(await renderPng(projected, { width: 640, height: 480, padding: 24 })), [640, 480]);
  }
});

test('fillet rollOver & keepTopEdge + 90 deg custom thread projection and PNG render', async () => {
  const stepSnap = evaluateCadPart(doc([
    {
      id: 's', kind: 'sketch', profile: 'loop',
      plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      segments: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [20, 0] },
        { kind: 'line', start: [20, 6] },
        { kind: 'line', start: [6, 6] },
        { kind: 'line', start: [6, 9] },
        { kind: 'line', start: [0, 9] },
      ],
    },
    { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
    { id: 'f', kind: 'fillet', target: 'b', edges: ['b.side2|b.side3'], radius: 5, rollOver: true },
  ]));
  const stepBrep = outputOf(stepSnap, 'f').brep;
  assert.equal(checkBrep(stepBrep, { strict: true }).valid, true);
  assert.deepEqual(pngDimensions(await renderPng(projectBreps([stepBrep], { view: 'iso' }), { width: 480, height: 360, padding: 20 })), [480, 360]);

  const threadSnap = evaluateCadPart(doc([
    { id: 't', kind: 'thread', diameter: 8, pitch: 1.25, seat: 10, length: 10, flankAngle: 90, toleranceClass: 'M8-6g', startOffset: 2, form: 'helical' },
  ]));
  const threadBrep = outputOf(threadSnap, 't').brep;
  assert.equal(checkBrep(threadBrep, { strict: true }).valid, true);
  const fourThread = projectFourViews([threadBrep]);
  assert.ok(renderSvg(fourThread, { width: 640, height: 640, padding: 24 }).includes('<path'));
});
