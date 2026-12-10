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

interface AssemblyCase {
  readonly id: string;
  readonly source: string;
  readonly authoredKinds: readonly string[];
  readonly expectOutputs: number;
  readonly expectArcs?: boolean;
  readonly expectApproxDiagnostic?: boolean;
  /** Very dense multi-helicoid assemblies (worm + worm-wheel) fill single/small views and keep 4-view fast outline-only in unit runs. */
  readonly fourViewFills?: boolean;
}

const CASES: readonly AssemblyCase[] = [
  {
    id: 'r12b-accept-planetary',
    source: 'packages/barocss-cad-parts/conformance/r12b/accept-planetary.json',
    authoredKinds: ['internal-gear', 'spur-gear'],
    expectOutputs: 5,
    expectArcs: true,
    expectApproxDiagnostic: true,
    fourViewFills: true,
  },
  {
    id: 'r12b-accept-worm-reducer',
    source: 'packages/barocss-cad-parts/conformance/r12b/accept-worm-reducer.json',
    authoredKinds: ['worm-wheel', 'worm'],
    expectOutputs: 2,
    expectArcs: true,
    expectApproxDiagnostic: true,
    fourViewFills: false,
  },
  {
    id: 'r12c-oring-piston-gland',
    source: 'packages/barocss-cad-parts/conformance/r12c/oring-piston-gland.json',
    authoredKinds: ['oring-gland', 'oring'],
    expectOutputs: 2,
    expectArcs: true,
    expectApproxDiagnostic: true,
    fourViewFills: true,
  },
  {
    id: 'r12c-shaft-key-hub-ring-pin',
    source: 'packages/barocss-cad-parts/conformance/r12c/shaft-key-hub-ring-pin.json',
    authoredKinds: ['shaft', 'keyway', 'key', 'retaining-ring', 'pin'],
    expectOutputs: 5,
    expectArcs: true,
    expectApproxDiagnostic: true,
    fourViewFills: true,
  },
  {
    id: 'r12c-accept-gearbox-shaft',
    source: 'packages/barocss-cad-parts/conformance/r12c/accept-gearbox-shaft.json',
    authoredKinds: ['shaft', 'spur-gear', 'keyway', 'key', 'bearing', 'retaining-ring', 'oring-gland', 'oring'],
    expectOutputs: 8,
    expectArcs: true,
    expectApproxDiagnostic: true,
    fourViewFills: true,
  },
  {
    id: 'rb1-thread-helical',
    source: 'packages/barocss-cad/conformance/rb1/thread-helical.json',
    authoredKinds: ['thread'],
    expectOutputs: 1,
    expectApproxDiagnostic: true,
    fourViewFills: true,
  },
  {
    id: 'r2-thread-bolt-m8',
    source: 'packages/barocss-cad/conformance/r2/thread-bolt-m8.json',
    authoredKinds: ['thread'],
    expectOutputs: 1,
    fourViewFills: true,
  },
];

for (const entry of CASES) {
  test(`${entry.id}: literal conformance assembly projects one/small/four CPU SVG+PNG without DOM`, async () => {
    for (const globalKey of ['document', 'window', 'OffscreenCanvas']) assert.equal(globalKey in globalThis, false);
    const input = loadConformance(entry.source);
    const inputBefore = JSON.stringify(input);
    for (const kind of entry.authoredKinds) {
      assert.ok(input.features.some(feature => feature.kind === kind), `conformance input must include ${kind}`);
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

    const four = projectGeometryFourViews(items, {
      segmentsPerQuarter: 12,
      ...(entry.fourViewFills ? { fills } : {}),
    });
    assert.equal(four.complete, true);
    assert.deepEqual(four.views.map(v => v.id), ['front', 'top', 'right', 'iso']);
    const svgFour = renderSvg(four, FOUR_SIZE);
    const pngFour = decodePng(await renderPng(four, FOUR_SIZE));
    assert.deepEqual([pngFour.width, pngFour.height], [1000, 1000]);
    assert.ok(pngFour.dark > 0);
    if (entry.fourViewFills) assert.ok(pngFour.tinted > 0);
    assert.doesNotMatch(svgFour, /stroke-dasharray|<text|<image|data:image/);

    assert.equal(JSON.stringify(input), inputBefore);
    assert.equal(JSON.stringify(snapshot.outputs.map(output => output.brep)), brepsBefore);
  });
}
