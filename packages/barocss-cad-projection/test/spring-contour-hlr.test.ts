import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import test from 'node:test';
import { evaluateCadPart, type CadPartDocument } from '@barocss/cad';
import { projectBreps, renderPng, renderSvg, type ProjectionDocument } from '../src/index.js';

const SPRING_DOC = JSON.parse(
  readFileSync(resolve('../barocss-cad-parts/conformance/r12c/spring-open.json'), 'utf8'),
).input.partDocument as CadPartDocument;

const QUERY2_POINT = [-9.254266321346618, -0.8470369751819704, 22.85980173524277] as const;
const QUERY2_XY = [-7.1427000597973915, 22.09718696562076] as const;
const INV_SQRT3 = 1 / Math.sqrt(3);

function decodePng(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) {
    const length = view.getUint32(at);
    if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IDAT') {
      chunks.push(bytes.subarray(at + 8, at + 8 + length));
    }
    at += length + 12;
  }
  const width = view.getUint32(16), height = view.getUint32(20);
  const rows = inflateSync(Buffer.concat(chunks));
  const stride = width * 3 + 1;
  return {
    width,
    height,
    pixel(x: number, y: number): readonly [number, number, number] | undefined {
      if (x < 0 || y < 0 || x >= width || y >= height) return undefined;
      const at = y * stride + 1 + 3 * x;
      return [rows[at], rows[at + 1], rows[at + 2]];
    },
  };
}

function projectedPixel(
  doc: ProjectionDocument,
  xy: readonly [number, number],
  render: { width: number; height: number; padding: number },
) {
  const p = doc.views[0].projection;
  const dx = p.max[0] - p.min[0], dy = p.max[1] - p.min[1];
  const scale = Math.min((render.width - 2 * render.padding) / dx, (render.height - 2 * render.padding) / dy);
  return [
    (render.width - dx * scale) / 2 - p.min[0] * scale + xy[0] * scale,
    (render.height + dy * scale) / 2 + p.min[1] * scale - xy[1] * scale,
  ] as const;
}

function boxAt(cx: number, cy: number, cz: number, half: number) {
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

test('Spring ISO projection renders continuous native contour through query 2 with crisp self-occlusion (#768)', async () => {
  const brep = evaluateCadPart(SPRING_DOC).outputs[0].brep;
  const doc = projectBreps([brep], { view: 'iso', segmentsPerQuarter: 12 });
  const proj = doc.views[0].projection;

  const f99 = proj.edges.find(e => e.name === 's.wire#99~sil0');
  const f100 = proj.edges.find(e => e.name === 's.wire#100~sil0');
  assert.ok(f99 && f100, 'expected silhouettes for s.wire#99 and s.wire#100');
  assert.equal(f99.pieces.filter(p => p.visible && p.ink !== false).length, 1);
  assert.equal(f99.pieces.filter(p => !p.visible && p.ink !== false).length, 0);
  assert.ok(f100.pieces.some(p => p.visible && p.ink !== false));
  assert.ok(f100.pieces.some(p => !p.visible && p.ink !== false), 'real coil-6 occlusion on s.wire#100 must remain dashed');

  const render = { width: 1000, height: 1000, padding: 40, hiddenLines: false } as const;
  const svg = renderSvg(doc, { ...render, hiddenLines: true, semanticMetadata: true });
  assert.match(svg, /data-edge="s\.wire#99~sil0"[^>]*data-visible="true"/);
  assert.doesNotMatch(svg, /data-edge="s\.wire#99~sil0"[^>]*data-visible="false"/);
  assert.match(svg, /data-edge="s\.wire#100~sil0"[^>]*data-visible="false"/);

  const png = decodePng(await renderPng(doc, render));
  const [px, py] = projectedPixel(doc, QUERY2_XY, render);
  let hasInk = false;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const pixel = png.pixel(Math.floor(px) + dx, Math.floor(py) + dy);
      if (pixel && pixel.every(c => c <= 120)) hasInk = true;
    }
  }
  assert.equal(hasInk, true, 'rendered PNG must contain visible black contour ink at saved query 2');
});

test('Spring ISO projection preserves positive foreground occluder coverage over query 2 (#768)', () => {
  const brep = evaluateCadPart(SPRING_DOC).outputs[0].brep;
  const frontBox = boxAt(
    QUERY2_POINT[0] + 4 * INV_SQRT3,
    QUERY2_POINT[1] - 4 * INV_SQRT3,
    QUERY2_POINT[2] + 4 * INV_SQRT3,
    1.5,
  );
  const doc = projectBreps([brep, frontBox], { view: 'iso', segmentsPerQuarter: 12 });
  const svg = renderSvg(doc, { width: 1000, height: 1000, padding: 40, hiddenLines: true, semanticMetadata: true });
  assert.match(svg, /data-edge="[^"]*s\.wire#99~sil0"[^>]*data-visible="false"/, 'foreground box must hide covered portion of s.wire#99~sil0');
});
