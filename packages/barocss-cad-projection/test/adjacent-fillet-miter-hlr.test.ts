import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { evaluateCadPart } from '@barocss/cad';
import { projectBreps, projectFourViews, renderPng, renderSvg, type ProjectionDocument } from '../src/index.js';

function adjacentFilletBox(filletExtra: Record<string, unknown> = {}) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'n1', kind: 'extrude', sketch: 'n0', height: 20 },
      { id: 'n2', kind: 'hole', target: 'n1', center: [30, 20], radius: 8 },
      {
        id: 'n3',
        kind: 'fillet',
        target: 'n2',
        edges: ['n1.side0|n1.top', 'n1.side1|n1.top'],
        radius: 3,
        ...filletExtra,
      },
    ],
  }).outputs[0].brep;
}

function occluderBox(minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [minX, minY], max: [maxX, maxY] },
      { id: 'b', kind: 'extrude', sketch: 's', from: minZ, height: maxZ - minZ },
    ],
  }).outputs[0].brep;
}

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
    hasDarkInkNear(cx: number, cy: number, radius = 2): boolean {
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const x = Math.round(cx) + dx, y = Math.round(cy) + dy;
          if (x < 0 || y < 0 || x >= width || y >= height) continue;
          const at = y * stride + 1 + 3 * x;
          if (rows[at] <= 120 && rows[at + 1] <= 120 && rows[at + 2] <= 120) return true;
        }
      }
      return false;
    },
  };
}

function projectedPixel(
  doc: ProjectionDocument,
  p3: readonly [number, number, number],
  render: { width: number; height: number; padding: number },
) {
  const p = doc.views[0].projection;
  const xy = [
    p3[0] * p.right[0] + p3[1] * p.right[1] + p3[2] * p.right[2],
    p3[0] * p.up[0] + p3[1] * p.up[1] + p3[2] * p.up[2],
  ] as const;
  const dx = p.max[0] - p.min[0], dy = p.max[1] - p.min[1];
  const scale = Math.min((render.width - 2 * render.padding) / dx, (render.height - 2 * render.padding) / dy);
  return [
    (render.width - dx * scale) / 2 - p.min[0] * scale + xy[0] * scale,
    (render.height + dy * scale) / 2 + p.min[1] * scale - xy[1] * scale,
  ] as const;
}

test('four-view projection of adjacent circular and conic top fillets renders continuous miter ink in Top and Iso SVG/PNG (#1172)', async () => {
  const render = { width: 800, height: 600, padding: 40, hiddenLines: true } as const;
  for (const [label, extra, prefix, expectedCount] of [
    ['circular', {}, 'n3.face#1|n3.face#2', 2],
    // Conic miter curve is packed into a single continuous G1 B-spline edge (coalesced from 7 fragments, #6004/#6039).
    ['conic', { section: { kind: 'conic', rho: 0.6 } }, 'n3.face#3|n3.face#4', 1],
  ] as const) {
    const brep = adjacentFilletBox(extra);
    const four = projectFourViews([brep], { segmentsPerQuarter: 12 });
    for (const viewId of ['top', 'iso'] as const) {
      const view = four.views.find(v => v.id === viewId)!;
      const miters = view.projection.edges.filter(e => e.name.startsWith(prefix));
      assert.equal(miters.length, expectedCount, `${label} ${viewId}: expected all ${expectedCount} miter edges`);
      for (const m of miters) {
        assert.ok(m.pieces.some(p => p.visible && p.ink !== false), `${label} ${viewId}: ${m.name} must be visible`);
      }

      const single = projectBreps([brep], { view: viewId, segmentsPerQuarter: 12 });
      const svg = renderSvg(single, { ...render, semanticMetadata: true });
      for (const m of miters) {
        assert.ok(
          svg.includes(`data-edge="${m.name}"`) && svg.includes('data-visible="true"'),
          `${label} ${viewId}: SVG must include visible stroke for ${m.name}`,
        );
      }

      const png = decodePng(await renderPng(single, render));
      // Check visible ink near the upper apex portion of the miter curve (57.3, 2.7, 19.98) and lower start (60, 0, 17).
      for (const sample3 of [[60, 0, 17], [58.5, 1.5, 19.6], [57.3, 2.7, 19.98]] as const) {
        const [px, py] = projectedPixel(single, sample3, render);
        assert.equal(png.hasDarkInkNear(px, py, 3), true, `${label} ${viewId}: PNG must contain dark ink near ${sample3.join(',')}`);
      }
    }
  }
});

test('adjacent-fillet projection preserves positive foreground occluder coverage in Top and Iso SVG (#1172)', () => {
  const brep = adjacentFilletBox({ section: { kind: 'conic', rho: 0.6 } });
  const frontTop = occluderBox(55, 62, -2, 5, 24, 28);
  const frontIso = occluderBox(65, 73, -13, -5, 25, 33);

  for (const [viewId, occ] of [['top', frontTop], ['iso', frontIso]] as const) {
    const doc = projectBreps([brep, occ], { view: viewId, prefixes: ['part/', 'occ/'], segmentsPerQuarter: 12 });
    const miters = doc.views[0].projection.edges.filter(e => e.name.startsWith('part/n3.face#3|n3.face#4'));
    assert.equal(miters.length, 1);
    assert.equal(
      miters.some(e => e.pieces.some(p => p.visible && p.ink !== false)),
      false,
      `${viewId}: foreground occluder must hide the corner miter curve`,
    );
    const svg = renderSvg(doc, { width: 800, height: 600, hiddenLines: true, semanticMetadata: true });
    assert.match(svg, /data-edge="part\/n3\.face#3\|n3\.face#4(?:#1)?"[^>]*data-visible="false"/);
  }
});
