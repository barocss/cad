import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { checkBrep, evaluateCadPart, type CadPartDocument } from '@barocss/cad';
import { projectGeometry, projectGeometryFourViews, renderPng, renderSvg, type ProjectionItem } from '../src/index.js';

const CAMERA = { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] } as const;
const SIZES = [
  { name: 'single', width: 900, height: 700, padding: 40 },
  { name: 'small', width: 320, height: 240, padding: 16 },
] as const;
const FOUR_SIZE = { width: 1000, height: 1000, padding: 40, hiddenLines: false } as const;
const XZ = { origin: [0, 0, 0] as [number, number, number], normal: [0, -1, 0] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };

function loadConformance(relativePath: string): CadPartDocument {
  const raw = JSON.parse(readFileSync(resolve(process.cwd(), '../..', relativePath), 'utf8'));
  return (raw.input?.partDocument ?? raw) as CadPartDocument;
}

function decodePng(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) {
    const size = view.getUint32(at);
    if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  assert.equal(view.getUint8(24), 8);
  assert.equal(view.getUint8(25), 2);
  assert.equal(view.getUint8(28), 0);
  const width = view.getUint32(16), height = view.getUint32(20);
  const rows = inflateSync(Buffer.concat(chunks));
  const stride = width * 3 + 1;
  assert.equal(rows.length, stride * height);
  let dark = 0, tinted = 0;
  for (let y = 0; y < height; y++) {
    assert.equal(rows[y * stride], 0);
    for (let x = 0; x < width; x++) {
      const i = y * stride + 1 + 3 * x, r = rows[i], g = rows[i + 1], b = rows[i + 2];
      if (r < 128 && g < 128 && b < 128) dark++;
      else if (r === 219 && g === 234 && b === 254) tinted++;
    }
  }
  return { width, height, dark, tinted };
}

interface ModelingCase {
  readonly id: string;
  readonly authoredKinds: readonly string[];
  readonly document: () => CadPartDocument;
  readonly expectOutputs: number;
  readonly expectArcs?: boolean;
  readonly expectApproxDiagnostic?: boolean;
}

const CASES: readonly ModelingCase[] = [
  {
    id: 'cylindrical-wrap-pad',
    authoredKinds: ['cylindrical-wrap'],
    expectOutputs: 1,
    expectArcs: true,
    expectApproxDiagnostic: true,
    document: () => ({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: { Height: 10 },
      features: [
        { id: 'circle', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
        { id: 'post', kind: 'extrude', sketch: 'circle', height: 30, from: -7 },
        { id: 'wrap', kind: 'cylindrical-wrap', target: 'post', faces: ['post.side0#2'], rectangle: { u: [0.1, 0.4], v: [0.2, 0.7] }, height: { parameter: 'Height' } },
      ],
    }),
  },
  {
    id: 'face-fillet-inside-l',
    authoredKinds: ['face-fillet'],
    expectOutputs: 1,
    expectArcs: true,
    document: () => ({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [
        { id: 's', kind: 'sketch', profile: 'polygon', plane: XZ, points: [[0, 0], [30, 0], [30, 5], [8, 5], [5, 8], [5, 30], [0, 30]] },
        { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
        { id: 'ff', kind: 'face-fillet', target: 'b', faces: ['b.side2', 'b.side4'], radius: 6 },
      ],
    }),
  },
  {
    id: 'face-fillet-revolved-boss',
    authoredKinds: ['face-fillet'],
    expectOutputs: 1,
    expectArcs: true,
    expectApproxDiagnostic: true,
    document: () => ({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [
        { id: 's', kind: 'sketch', profile: 'polygon', plane: XZ, points: [[0, 0], [30, 0], [30, 5], [13, 5], [10, 8], [10, 25], [0, 25]] },
        { id: 'b', kind: 'revolve', sketch: 's', axis: { origin: [0, 0], direction: 'y' } },
        { id: 'ff', kind: 'face-fillet', target: 'b', faces: ['b.side2', 'b.side4'], radius: 6 },
      ],
    }),
  },
  {
    id: 'translate-shell-inside-corner-225',
    authoredKinds: ['translate'],
    expectOutputs: 1,
    document: () => loadConformance('packages/barocss-cad/conformance/r11/shell-inside-corner-225.json'),
  },
  {
    id: 'fill-feature-pattern-l-mask',
    authoredKinds: ['fill-feature-pattern', 'translate'],
    expectOutputs: 1,
    document: () => ({
      format: 'barocss-cad-part', version: 1, units: 'mm',
      parameters: { seedX: 7, width: 3, spacing: 12, spacing2: 10, copies: 4 },
      features: [
        { id: 'baseSketch', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
        { id: 'base', kind: 'extrude', sketch: 'baseSketch', height: 10 },
        { id: 'toolSketch', kind: 'sketch', profile: 'rectangle', min: [0, 6], max: [{ parameter: 'width' }, 11] },
        { id: 'tool', kind: 'extrude', sketch: 'toolSketch', height: 10 },
        { id: 'seedPosition', kind: 'translate', target: 'tool', offset: [{ parameter: 'seedX' }, 0, 0] },
        { id: 'seed', kind: 'difference', target: 'base', tool: 'seedPosition' },
        {
          id: 'repeat', kind: 'fill-feature-pattern', target: 'seed',
          region: { points: [[4, 4], [52, 4], [52, 20], [28, 20], [28, 36], [4, 36]] },
          anchor: [8.5, 8.5], spacing: { parameter: 'spacing' }, count: 4, spacing2: { parameter: 'spacing2' }, count2: 3,
        },
      ],
    }),
  },
  {
    id: 'curve-feature-pattern-l-path',
    authoredKinds: ['curve-feature-pattern', 'translate'],
    expectOutputs: 1,
    document: () => ({
      format: 'barocss-cad-part', version: 1, units: 'mm',
      parameters: { seedX: 8, width: 4, spacing: 8, count: 5 },
      features: [
        { id: 'baseSketch', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
        { id: 'base', kind: 'extrude', sketch: 'baseSketch', height: 10 },
        { id: 'toolSketch', kind: 'sketch', profile: 'rectangle', min: [0, 8], max: [{ parameter: 'width' }, 10] },
        { id: 'tool', kind: 'extrude', sketch: 'toolSketch', height: 10 },
        { id: 'seedPosition', kind: 'translate', target: 'tool', offset: [{ parameter: 'seedX' }, 0, 0] },
        { id: 'seed', kind: 'difference', target: 'base', tool: 'seedPosition' },
        {
          id: 'repeat', kind: 'curve-feature-pattern', target: 'seed',
          path: { degree: 1, knots: [0, 0, 1, 2, 2], controlPoints: [[0, 0, 0], [16, 0, 0], [16, 16, 0]], weights: [1, 1, 1] },
          spacing: { parameter: 'spacing' }, count: 5,
        },
      ],
    }),
  },
  {
    id: 'circular-pattern-six-bosses',
    authoredKinds: ['circular-pattern'],
    expectOutputs: 1,
    expectArcs: true,
    document: () => ({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [
        { id: 'c', kind: 'sketch', profile: 'circle', center: [20, 0], radius: 3 },
        { id: 'p', kind: 'extrude', sketch: 'c', height: 4 },
        { id: 'cp', kind: 'circular-pattern', target: 'p', axis: 'z', angle: 60, count: 6 },
      ],
    }),
  },
  {
    id: 'separate-cut-plate-and-hole',
    authoredKinds: ['separate'],
    expectOutputs: 2,
    expectArcs: true,
    document: () => ({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [
        { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 10] },
        { id: 'a', kind: 'extrude', sketch: 's', height: 5 },
        { id: 'c', kind: 'sketch', profile: 'rectangle', min: [10, -2], max: [20, 12] },
        { id: 'b', kind: 'extrude', sketch: 'c', height: 9, from: -2 },
        { id: 'd', kind: 'difference', target: 'a', tool: 'b' },
        { id: 'p', kind: 'separate', target: 'd' },
        { id: 'h', kind: 'hole', target: 'p/1', center: [25, 5], radius: 1 },
      ],
    }),
  },
  {
    id: 'split-mesh-y',
    authoredKinds: ['split'],
    expectOutputs: 2,
    document: () => loadConformance('packages/barocss-cad/conformance/r2/mesh-split-y.json'),
  },
  {
    id: 'split-facet-cube-z',
    authoredKinds: ['split'],
    expectOutputs: 2,
    expectApproxDiagnostic: true,
    document: () => loadConformance('packages/barocss-cad/conformance/r4/facet-cube-split-z.json'),
  },
  {
    id: 'plane-along-path-extrude',
    authoredKinds: ['plane-along-path'],
    expectOutputs: 1,
    document: () => ({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [
        {
          id: 'p0',
          kind: 'plane-along-path',
          path: {
            degree: 3,
            knots: [0, 0, 0, 0, 1, 1, 1, 1],
            controlPoints: [[0, 0, 0], [20, 25, 10], [50, -25, 25], [70, 0, 35]],
            weights: [1, 1, 1, 1],
          },
          t: 0.5,
        },
        { id: 's0', kind: 'sketch', profile: 'rectangle', min: [-10, -8], max: [10, 8], planeRef: 'p0' },
        { id: 'e0', kind: 'extrude', sketch: 's0', height: 12 },
      ],
    }),
  },
  {
    id: 'convert-mesh-to-cad-prism',
    authoredKinds: ['convert-mesh-to-cad'],
    expectOutputs: 1,
    document: () => ({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [
        {
          id: 'c0',
          kind: 'convert-mesh-to-cad',
          positions: [
            0, 0, 0, 20, 0, 0, 20, 15, 0, 0, 15, 0,
            0, 0, 10, 20, 0, 10, 20, 15, 10, 0, 15, 10,
          ],
          indices: [
            0, 2, 1, 0, 3, 2,
            4, 5, 6, 4, 6, 7,
            0, 1, 5, 0, 5, 4,
            1, 2, 6, 1, 6, 5,
            2, 3, 7, 2, 7, 6,
            3, 0, 4, 3, 4, 7,
          ],
        },
      ],
    }),
  },
  {
    id: 'fit-mesh-section-extrude',
    authoredKinds: ['fit-mesh-section'],
    expectOutputs: 1,
    document: () => ({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [
        {
          id: 's0',
          kind: 'fit-mesh-section',
          positions: [
            0, 0, 0, 24, 0, 0, 24, 16, 0, 0, 16, 0,
            0, 0, 12, 24, 0, 12, 24, 16, 12, 0, 16, 12,
          ],
          indices: [
            0, 2, 1, 0, 3, 2,
            4, 5, 6, 4, 6, 7,
            0, 1, 5, 0, 5, 4,
            1, 2, 6, 1, 6, 5,
            2, 3, 7, 2, 7, 6,
            3, 0, 4, 3, 4, 7,
          ],
          plane: 'xy',
          offset: 6,
        },
        { id: 'e0', kind: 'extrude', sketch: 's0', height: 10 },
      ],
    }),
  },
  {
    id: 'extended-construction-planes-extrude',
    authoredKinds: ['tangent-plane', 'plane-at-angle', 'three-point-plane', 'midplane', 'offset-plane'],
    expectOutputs: 7,
    document: () => ({
      format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
      features: [
        { id: 'cSk', kind: 'sketch', profile: 'circle', center: [15, 0], radius: 14 },
        { id: 'cyl', kind: 'extrude', sketch: 'cSk', height: 32 },
        { id: 'tp', kind: 'tangent-plane', source: { target: 'cyl', faces: ['cyl.side0'] }, angle: 0 },
        { id: 'tpSk', kind: 'sketch', profile: 'rectangle', min: [-5, -5], max: [5, 5], planeRef: 'tp' },
        { id: 'tpBoss', kind: 'extrude', sketch: 'tpSk', height: 8 },
        { id: 'boxSk', kind: 'sketch', profile: 'rectangle', min: [45, -12], max: [75, 12] },
        { id: 'box', kind: 'extrude', sketch: 'boxSk', height: 24 },
        { id: 'mid', kind: 'midplane', a: { target: 'box', faces: ['box.side3'] }, b: { target: 'box', faces: ['box.side1'] } },
        { id: 'midSk', kind: 'sketch', profile: 'rectangle', min: [-6, -6], max: [6, 6], planeRef: 'mid' },
        { id: 'midPlate', kind: 'extrude', sketch: 'midSk', height: 4 },
        { id: 'ang', kind: 'plane-at-angle', axis: 'y', angle: Math.PI / 6 },
        { id: 'angSk', kind: 'sketch', profile: 'rectangle', min: [-6, -6], max: [6, 6], planeRef: 'ang' },
        { id: 'angPlate', kind: 'extrude', sketch: 'angSk', height: 4 },
        { id: 'tpp', kind: 'three-point-plane', points: [[45, -12, 24], [75, -12, 24], [45, 12, 4]] },
        { id: 'tppSk', kind: 'sketch', profile: 'rectangle', min: [-6, -6], max: [6, 6], planeRef: 'tpp' },
        { id: 'tppPlate', kind: 'extrude', sketch: 'tppSk', height: 4 },
        { id: 'off', kind: 'offset-plane', source: { target: 'box', faces: ['box.top'] }, offset: 12 },
        { id: 'offSk', kind: 'sketch', profile: 'rectangle', min: [-6, -6], max: [6, 6], planeRef: 'off' },
        { id: 'offPlate', kind: 'extrude', sketch: 'offSk', height: 4 },
      ],
    }),
  },
];

for (const entry of CASES) {
  test(`${entry.id}: native evaluateCadPart reaches one/small/four CPU SVG+PNG without DOM`, async () => {
    for (const globalKey of ['document', 'window', 'OffscreenCanvas']) assert.equal(globalKey in globalThis, false);
    const input = entry.document();
    const inputBefore = JSON.stringify(input);
    for (const kind of entry.authoredKinds) {
      assert.ok(input.features.some(feature => feature.kind === kind), `input must exercise authored kind ${kind}`);
    }
    const snapshot = evaluateCadPart(input);
    assert.equal(snapshot.outputs.length, entry.expectOutputs);
    const brepsBefore = JSON.stringify(snapshot.outputs.map(output => output.brep));
    for (const output of snapshot.outputs) {
      const report = checkBrep(output.brep, { strict: true });
      assert.equal(report.valid, true, report.issues.join('; '));
    }
    const items: ProjectionItem[] = snapshot.outputs.map((output, index) => ({
      id: output.id ?? `${entry.id}-${index}`,
      kind: 'brep',
      brep: output.brep,
    }));
    const fills = items.map(item => ({ item: item.id, color: '#dbeafe' }));

    const single = projectGeometry(items, { camera: CAMERA, segmentsPerQuarter: 12, fills });
    assert.equal(single.complete, true);
    assert.equal(single.views.length, 1);
    assert.ok(single.coverage.every(c => c.status === 'projected'));
    if (entry.expectApproxDiagnostic) {
      assert.ok(single.diagnostics.some(d => d.code === 'POLYLINE_APPROXIMATION'));
    }

    for (const size of SIZES) {
      const renderOptions = { width: size.width, height: size.height, padding: size.padding, hiddenLines: false };
      const svg = renderSvg(single, renderOptions);
      const png = decodePng(await renderPng(single, renderOptions));
      assert.deepEqual([png.width, png.height], [size.width, size.height]);
      assert.ok(png.dark > 0, `${entry.id} ${size.name} must contain visible outline ink`);
      assert.ok(png.tinted > 0, `${entry.id} ${size.name} must contain #dbeafe fill pixels`);
      assert.doesNotMatch(svg, /stroke-dasharray|<text|<image|data:image/);
      if (entry.expectArcs && size.name === 'single') {
        assert.match(svg, / A 1 1 /, `${entry.id} must preserve native circular SVG arcs`);
      }
    }

    const svgHidden = renderSvg(single, { width: 900, height: 700, padding: 40, hiddenLines: true });
    assert.match(svgHidden, /stroke-dasharray="4 4"/, `${entry.id} must emit dashed hidden lines when enabled`);

    const four = projectGeometryFourViews(items, { segmentsPerQuarter: 12, fills });
    assert.equal(four.complete, true);
    assert.deepEqual(four.views.map(v => v.id), ['front', 'top', 'right', 'iso']);
    const svgFour = renderSvg(four, FOUR_SIZE);
    const pngFour = decodePng(await renderPng(four, FOUR_SIZE));
    assert.deepEqual([pngFour.width, pngFour.height], [1000, 1000]);
    assert.ok(pngFour.dark > 0 && pngFour.tinted > 0);
    assert.doesNotMatch(svgFour, /stroke-dasharray|<text|<image|data:image/);

    assert.equal(JSON.stringify(input), inputBefore);
    assert.equal(JSON.stringify(snapshot.outputs.map(output => output.brep)), brepsBefore);
  });
}
