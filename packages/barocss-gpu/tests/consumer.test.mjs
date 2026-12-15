import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { packedConsumer } from './packed.mjs';

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(root, '../..');

test('packed ESM and declarations work in an independent consumer without source', async () => {
  const { scratch } = await packedConsumer('barocss-gpu-consumer-');
  try {
    await writeFile(path.join(scratch, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
    await writeFile(path.join(scratch, 'consumer.mjs'), `
import assert from 'node:assert/strict';
import { createViewer, buildTechnicalShadingWGSL } from '@barocss/gpu';
assert.equal(typeof createViewer, 'function');
const wgsl = buildTechnicalShadingWGSL({ mode: 'gooch' });
assert.equal(typeof wgsl.wgsl, 'string');
// (One copy of each class across the entries: a refusal from one is an instance of another's class.)
const main = await import('@barocss/gpu'), viewerEntry = await import('@barocss/gpu/viewer'), apiEntry = await import('@barocss/gpu/api');
assert.equal(viewerEntry.ViewerError, main.ViewerError);
assert.equal(viewerEntry.Viewer, main.Viewer);
assert.equal(apiEntry.BarocssError, main.BarocssError);
assert.ok(new viewerEntry.ViewerError('DISPOSED', 'gone') instanceof main.BarocssError);
console.log('Packed ESM consumer passed');
`);
    const run = await exec(process.execPath, ['consumer.mjs'], { cwd: scratch, timeout: 30_000 });
    assert.match(run.stdout, /Packed ESM consumer passed/);
    await writeFile(path.join(scratch, 'consumer.ts'), `
import { createViewer } from '@barocss/gpu';
import { scene, show } from '@barocss/gpu/api';
declare const canvas: HTMLCanvasElement;
const viewer = await createViewer(canvas, { background: '#102030' });
show(viewer, scene());
const shot: { width: number; height: number; data: Uint8Array } = await viewer.capture();
const bytes: Uint8Array = shot.data;
viewer.setSize(320, 240);
// @ts-expect-error canvas is required
createViewer('canvas');
viewer.dispose();
void bytes;
`);
    await writeFile(path.join(scratch, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
      strict: true, noEmit: true, target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext',
      lib: ['ES2022', 'DOM'], types: [], skipLibCheck: false,
    }, include: ['consumer.ts'] }));
    const require = createRequire(path.join(process.env.REPO_DEPS_ROOT ?? repo, 'package.json'));
    await exec(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', path.join(scratch, 'tsconfig.json')], { timeout: 30_000 });
  } finally { await rm(scratch, { recursive: true, force: true }); }
});
