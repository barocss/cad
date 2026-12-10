import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateCadPart } from '@barocss/cad';
import { projectBreps, renderPng, renderSvg } from '../src/index.js';

function rail({ length = 36, radius = 10 } = {}) {
  const a = length / 2, r = radius, w = Math.SQRT1_2;
  const spans = [
    [[-a, -r, 0], [0, -r, 0], [a, -r, 0], 1],
    [[a, -r, 0], [a + r, -r, 0], [a + r, 0, 0], w],
    [[a + r, 0, 0], [a + r, r, 0], [a, r, 0], w],
    [[a, r, 0], [0, r, 0], [-a, r, 0], 1],
    [[-a, r, 0], [-a - r, r, 0], [-a - r, 0, 0], w],
    [[-a - r, 0, 0], [-a - r, -r, 0], [-a, -r, 0], w],
  ];
  return {
    degree: 2,
    knots: [-2, -2, -2, -1, -1, .2, .2, .7, .7, 2, 2, 4, 4, 7, 7, 7],
    controlPoints: [...spans.flatMap(span => span.slice(0, 2)), spans.at(-1)[2]],
    weights: [...spans.flatMap(span => [1, span[3]]), 1],
  };
}

function sweepDoc(length: number, boreRadius?: number) {
  const section = boreRadius === undefined
    ? {}
    : { holes: [[{ kind: 'arc' as const, center: [0, 0] as [number, number], start: [0, boreRadius] as [number, number], direction: 'cw' as const }]] };
  return {
    format: 'barocss-cad-part' as const,
    version: 1 as const,
    units: 'mm' as const,
    parameters: {},
    features: [
      { id: 'disk', kind: 'sketch' as const, profile: 'circle' as const, center: [0, 0] as [number, number], radius: 2, ...section },
      { id: 'w', kind: 'sweep-curve' as const, sketch: 'disk', path: rail({ length }), mode: 'exact' as const },
    ],
  };
}

function box(minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number) {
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

test('racetrack sweep Top projection renders exact SVG arcs and crisp PNG without duplicate polylines (#784)', async () => {
  for (const [label, bore, expectedArcs, expectedHiddenArcs] of [
    ['solid', undefined, 4, 0],
    ['R1 bore', 1, 8, 4],
    ['R1.5 bore', 1.5, 8, 4],
  ] as const) {
    const brep = evaluateCadPart(sweepDoc(36, bore)).outputs[0].brep;
    for (const q of [8, 12, 24]) {
      const doc = projectBreps([brep], { view: 'top', segmentsPerQuarter: q });
      assert.equal(doc.diagnostics.length, 0, `${label} q=${q}: expected zero POLYLINE_APPROXIMATION diagnostics`);

      const svg = renderSvg(doc, { hiddenLines: true, width: 800, height: 400, semanticMetadata: true });
      const paths = [...svg.matchAll(/<path[^>]*>/g)].map(m => m[0]);
      const arcPaths = paths.filter(p => p.includes(' A 1 1 '));
      const polyPaths = paths.filter(p => (p.match(/ L /g) || []).length > 1);
      assert.equal(arcPaths.length, expectedArcs, `${label} q=${q}: exact SVG arc count`);
      assert.equal(polyPaths.length, 0, `${label} q=${q}: zero duplicate polyline paths in SVG`);

      const hiddenArcs = [...svg.matchAll(/<g[^>]*data-visible="false"[^>]*>([\s\S]*?)<\/g>/g)]
        .flatMap(m => [...m[1].matchAll(/<path[^>]*>/g)].map(p => p[0]))
        .filter(p => p.includes(' A 1 1 '));
      assert.equal(hiddenArcs.length, expectedHiddenArcs, `${label} q=${q}: hidden SVG arc count`);

      if (q === 12) {
        const png = await renderPng(doc, { hiddenLines: true, width: 800, height: 400 });
        assert.ok(png.byteLength > 2000, `${label}: rendered PNG should be non-trivial`);
        assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${label}: valid PNG signature`);
      }
    }
  }
});

test('racetrack sweep Top SVG preserves genuine foreground box occlusion and ignores rear box (#784)', () => {
  const brep = evaluateCadPart(sweepDoc(36)).outputs[0].brep;
  const frontBox = box(27.5, 29.5, 5, 6, 3, 4);
  const rearBox = box(27.5, 29.5, 5, 6, -4, -3);

  const frontDoc = projectBreps([brep, frontBox], { view: 'top', segmentsPerQuarter: 12 });
  assert.equal(frontDoc.diagnostics.length, 0);
  const frontSvg = renderSvg(frontDoc, { hiddenLines: true, width: 800, height: 400, semanticMetadata: true });
  const frontHiddenArcs = [...frontSvg.matchAll(/<g[^>]*data-visible="false"[^>]*>([\s\S]*?)<\/g>/g)]
    .flatMap(m => [...m[1].matchAll(/<path[^>]*>/g)].map(p => p[0]))
    .filter(p => p.includes(' A 1 1 '));
  assert.equal(frontHiddenArcs.length, 1, 'front box hides exactly one exact arc interval');

  const rearDoc = projectBreps([brep, rearBox], { view: 'top', segmentsPerQuarter: 12 });
  assert.equal(rearDoc.diagnostics.length, 0);
  const rearSvg = renderSvg(rearDoc, { hiddenLines: true, width: 800, height: 400, semanticMetadata: true });
  const rearHiddenArcs = [...rearSvg.matchAll(/<g[^>]*data-visible="false"[^>]*>([\s\S]*?)<\/g>/g)]
    .flatMap(m => [...m[1].matchAll(/<path[^>]*>/g)].map(p => p[0]))
    .filter(p => p.includes(' A 1 1 '));
  assert.equal(rearHiddenArcs.length, 0, 'rear box produces zero hidden arcs');
});
