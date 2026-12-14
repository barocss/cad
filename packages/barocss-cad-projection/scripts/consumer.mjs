// Verify packed JavaScript and TypeScript declarations from an external Node process (no DOM, no GPU).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../..');
const require = createRequire(join(process.env.REPO_DEPS_ROOT ?? root, 'package.json'));
const temp = mkdtempSync(join(tmpdir(), 'cad-projection-consumer-'));

try {
  for (const name of ['cad', 'plugin-vcarve-text', 'cad-projection']) {
    const source = join(root, `packages/barocss-${name}`);
    const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    execFileSync('pnpm', ['pack', '--pack-destination', temp], { cwd: source, stdio: 'pipe', encoding: 'utf8' });
    const destination = join(temp, `node_modules/@barocss/${name}`);
    mkdirSync(destination, { recursive: true });
    execFileSync('tar', ['-xzf', join(temp, `barocss-${name}-${manifest.version}.tgz`), '-C', destination, '--strip-components=1']);
    const packed = JSON.parse(readFileSync(join(destination, 'package.json'), 'utf8'));
    assert.equal(packed.exports['.'].import, './dist/index.js');
    assert.equal(packed.exports['.'].types, './dist/index.d.ts');
    rmSync(join(destination, 'src'), { recursive: true, force: true });
  }

  const smoke = `
import assert from 'node:assert/strict';
import { evaluateCadPart, lineCurve } from '@barocss/cad';
import {
  projectBreps, projectFourViews, projectGeometry, projectGeometryFourViews,
  renderSvg, renderPng,
} from '@barocss/cad-projection';
import { crc32, deflateZlib } from '@barocss/cad-projection/compression';
import { renderPdf } from '@barocss/cad-projection/pdf';
import { exportDrawingDxf, DRAWING_DXF_LAYER_NAMES } from '@barocss/cad-projection/dxf';
import { parseDxf } from '@barocss/cad';

assert.equal(typeof document, 'undefined');
assert.equal(typeof window, 'undefined');
assert.equal(typeof OffscreenCanvas, 'undefined');
Object.defineProperty(globalThis, 'navigator', { configurable: true, get() { throw new Error('No navigator or GPU allowed'); } });

const part = evaluateCadPart({
  format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
  features: [
    { id: 'outline', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 48] },
    { id: 'plate', kind: 'extrude', sketch: 'outline', height: 6 },
    { id: 'bore-a', kind: 'hole', target: 'plate', center: [20, 24], radius: 4 },
    { id: 'bore-b', kind: 'hole', target: 'bore-a', center: [56, 24], radius: 6 },
  ],
});
assert.equal(part.outputs.length, 1);
const breps = part.outputs.map(o => o.brep);

const cam = projectBreps(breps, { camera: { position: [320, -440, 280], target: [40, 24, 3], up: [0, 0, 1] } });
assert.equal(cam.views.length, 1);
const png = await renderPng(cam);
const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
assert.deepEqual([dv.getUint32(16), dv.getUint32(20)], [500, 500]);

const four = projectFourViews(breps);
assert.deepEqual(four.views.map(v => v.id), ['front', 'top', 'right', 'iso']);
const svg = renderSvg(four, { hiddenLines: true });
assert.match(svg, /stroke-dasharray="4 4"/);
assert.match(svg, / A 1 1 /);

const mixed = projectGeometry([
  { id: 'plate', kind: 'brep', brep: breps[0] },
  { id: 'wire', kind: 'curve', curve: lineCurve('a', [0, 0, 12], [80, 48, 12]) },
]);
assert.equal(mixed.complete, true);
assert.equal(mixed.views.length, 1);
assert.equal(typeof crc32(new Uint8Array([1, 2, 3])), 'number');
assert.ok((await deflateZlib(new Uint8Array([1, 2, 3]))).length > 0);
const pdf = renderPdf(four, { sheet: 'A3', titleBlock: { title: 'Consumer Plate', partNumber: 'PLT-001' } });
assert.ok(pdf.text.startsWith('%PDF-1.4\\n'));
assert.ok(pdf.text.includes('%%EOF'));
assert.equal(pdf.viewCount, 4);
const dxf = exportDrawingDxf(four, { sheet: 'A3', titleBlock: { title: 'Consumer Plate' } });
assert.deepEqual([...DRAWING_DXF_LAYER_NAMES], ['VISIBLE', 'HIDDEN', 'CENTER', 'DIM', 'SECTION_HATCH', 'BORDER']);
const parsedDxf = parseDxf(dxf.text);
assert.ok(parsedDxf.document.entities.length > 0);
console.log('Packed consumer smoke check passed.');
`;

  writeFileSync(join(temp, 'package.json'), JSON.stringify({ type: 'module' }));
  writeFileSync(join(temp, 'smoke.mjs'), smoke);
  writeFileSync(join(temp, 'check.ts'), `
import type { Brep } from '@barocss/cad';
import { projectBreps, projectGeometry, renderSvg, renderPng, type ProjectionItem } from '@barocss/cad-projection';
import { crc32 } from '@barocss/cad-projection/compression';
import { renderPdf, type PdfRenderResult } from '@barocss/cad-projection/pdf';
import { exportDrawingDxf, type DxfDrawingExportResult } from '@barocss/cad-projection/dxf';
export async function check(brep: Brep): Promise<[string, Uint8Array, number, PdfRenderResult, DxfDrawingExportResult]> {
  const items: ProjectionItem[] = [{ id: 'b', kind: 'brep', brep }];
  const doc = projectGeometry(items, { fills: [{ item: 'b', color: '#dbeafe' }] });
  const single = projectBreps([brep]);
  return [renderSvg(doc, { compactFills: true }), await renderPng(single), crc32(new Uint8Array(1)), renderPdf(single), exportDrawingDxf(single)];
}
`);
  writeFileSync(join(temp, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext',
      strict: true, noEmit: true, skipLibCheck: false, lib: ['ES2022'],
    },
    include: ['check.ts'],
  }));

  // Check the public cancellation option both with and without ambient host declarations.
  writeFileSync(join(temp, 'cancel.mts'), `
import type { CadPartEvaluationOptions } from '@barocss/cad';
export const cancelled: CadPartEvaluationOptions = { signal: { aborted: true, reason: 'stop' } };
`);

  execFileSync(process.execPath, ['smoke.mjs'], { cwd: temp, stdio: 'inherit' });
  const tsc = require.resolve('typescript/bin/tsc');
  execFileSync(process.execPath, [tsc, '-p', 'tsconfig.json'], { cwd: temp, stdio: 'inherit' });
  const checkSignal = lib => execFileSync(process.execPath, [tsc, '--noEmit', '--strict', '--module', 'NodeNext',
    '--target', 'ES2022', '--lib', lib, 'cancel.mts'], { cwd: temp, stdio: 'inherit' });
  checkSignal('ES2022');
  writeFileSync(join(temp, 'cancel.mts'), `
import type { CadPartEvaluationOptions } from '@barocss/cad';
const options: CadPartEvaluationOptions = { signal: new AbortController().signal };
export const signal: AbortSignal | undefined = options.signal;
`);
  checkSignal('ES2022,DOM');
  console.log('Packed declarations passed with ES2022 alone and with the host AbortSignal.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
