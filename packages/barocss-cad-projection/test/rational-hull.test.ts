import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { type Curve } from '@barocss/cad';
import { projectGeometry, renderSvg, renderPng } from '../src/index.js';
function distance(q: readonly number[], a: readonly number[], b: readonly number[]) {
  const d = b.map((x, i) => x - a[i]), length = d.reduce((s, x) => s + x * x, 0);
  const t = length ? Math.max(0, Math.min(1, q.reduce((s, x, i) => s + (x - a[i]) * d[i], 0) / length)) : 0;
  return Math.hypot(...q.map((x, i) => x - a[i] - t * d[i]));
}
function pixelReader(bytes: Uint8Array) {
  const b = Buffer.from(bytes), chunks: Uint8Array[] = [];
  assert.deepEqual([b.readUInt32BE(16), b.readUInt32BE(20), b[24], b[25], b[28]], [1000, 1000, 8, 2, 0]);
  for (let at = 8; at < b.length;) { const n = b.readUInt32BE(at); assert.ok(at + n + 12 <= b.length); if (b.toString('ascii', at + 4, at + 8) === 'IDAT') chunks.push(b.subarray(at + 8, at + 8 + n)); at += n + 12; }
  const raw = inflateSync(Buffer.concat(chunks)); assert.equal(raw.length, 3001 * 1000);
  for (let y = 0; y < 1000; y++) assert.equal(raw[y * 3001], 0);
  return (x: number, y: number) => raw.subarray(y * 3001 + 1 + 3 * x, y * 3001 + 4 + 3 * x);
}

test('original compressed rational feature reaches named raw, serialized SVG and CPU PNG without marker injection', async () => {
  for (const [id, weights, t] of [
    ['ordinary', [1, 1, 1], .5],
    ['compressed', [1e-6, 1, 1e6], 1 / (1 + 1e6)],
    ['reflected', [1e6, 1, 1e-6], 1 - 1 / (1 + 1e6)],
  ] as const) {
    const curve: Curve = { kind: 'curve', id, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, 0, 0], [.5, .01, 0], [1, 0, 0]], weights: [...weights] };
    const before = JSON.stringify(curve), terms = [(1 - t) ** 2 * weights[0], 2 * t * (1 - t) * weights[1], t * t * weights[2]], denominator = terms.reduce((s, x) => s + x, 0);
    const peak = [0, 1].map(k => terms.reduce((s, x, i) => s + x * curve.controlPoints[i][k], 0) / denominator);
    const document = projectGeometry([{ id, kind: 'curve', curve }], { view: 'top', segmentsPerQuarter: 12 });
    const owner = id + '/curve', matches = document.views[0].projection.edges.filter(e => e.name === owner);
    assert.equal(matches.length, 1); assert.equal(matches[0].pieces.length, 1);
    const piece = matches[0].pieces[0]; assert.equal(piece.visible, true); assert.notEqual(piece.ink, false); assert.equal(piece.curve.kind, 'polyline');
    assert.ok(piece.curve.kind === 'polyline'); const points = piece.curve.points;
    assert.ok(Math.max(...points.map(p => p[1])) > .0049);
    const criterion = Math.hypot(1, .01) / 10000;
    assert.ok(Math.min(...points.slice(1).map((p, i) => distance(peak, points[i], p))) <= criterion);
    assert.ok(document.diagnostics.some(d => d.code === 'POLYLINE_APPROXIMATION' && d.edge === owner));
    const options = { width: 1000, height: 1000, padding: 40, hiddenLines: false };
    const svg = renderSvg(document, options), bytes = await renderPng(document, options);
    // Parse only the fixed no-occluder owner's M/L path; do not call the renderer's curve sampler.
    const group = new RegExp(`<g data-edge="${owner}">([\\s\\S]*?)<\\/g>`).exec(svg); assert.ok(group);
    const path = /<path d="([^"]+)"/.exec(group[1]); assert.ok(path);
    const tokens = path[1].match(/[ML]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g); assert.ok(tokens);
    assert.equal(tokens.length, points.length * 3);
    const serialized = points.map((_p, i) => { assert.equal(tokens[3 * i], i ? 'L' : 'M'); return [Number(tokens[3 * i + 1]), Number(tokens[3 * i + 2])]; });
    assert.deepEqual(serialized, points);
    assert.ok(Math.min(...serialized.slice(1).map((p, i) => distance(peak, serialized[i], p))) <= criterion);
    const transform = /<g data-view="top" transform="translate\(([^)]+)\) scale\(([^)]+)\)">/.exec(svg); assert.ok(transform);
    const [ox, oy] = transform[1].split(' ').map(Number), [scale, scaleY] = transform[2].split(' ').map(Number); assert.equal(scaleY, -scale);
    const target = [ox + scale * peak[0], oy - scale * peak[1]], pixel = pixelReader(bytes); let dark = false;
    for (let y = Math.floor(target[1]) - 2; y <= Math.floor(target[1]) + 2; y++) for (let x = Math.floor(target[0]) - 2; x <= Math.floor(target[0]) + 2; x++) {
      if (x >= 0 && y >= 0 && x < 1000 && y < 1000 && Math.hypot(x + .5 - target[0], y + .5 - target[1]) <= 2 && pixel(x, y).every(v => v <= 128)) dark = true;
    }
    assert.equal(dark, true, 'CPU corroboration is required after the original-weight raw/SVG source witness.');
    assert.equal(JSON.stringify(curve), before);
  }
});
