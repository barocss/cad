// Separate packed file-caller smoke. The input comes from the fresh complete original callback.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

// freshStepText must be the actual positive producer string from THIS freshly run complete original callback.
// The real packed MJS caller below performs a separate file-input smoke, not another conformance representative.
export async function exerciseFreshStepFileCaller(packedRoot, freshStepText) {
  assert.equal(typeof freshStepText, 'string');
  const directory = join(packedRoot, 'file-caller'), input = join(directory, 'fresh-original.step');
  await mkdir(directory);
  await writeFile(input, freshStepText, { encoding: 'utf8', flag: 'wx' });
  const preload = join(directory, 'no-gpu.mjs');
  await writeFile(preload, "import assert from 'node:assert/strict';assert.equal(typeof window,'undefined');assert.equal(typeof document,'undefined');assert.equal(typeof OffscreenCanvas,'undefined');Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw Error('File caller forbids GPU/browser access');}});\n", { flag: 'wx' });
  const example = join(packedRoot, 'node_modules/@barocss/cad-projection/examples/step-file.mjs');
  execFileSync(process.execPath, ['--import', preload, example, input, directory, '--fill', '#dbeafe'], {
    cwd: packedRoot, stdio: 'inherit', env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', COREPACK_ENABLE_NETWORK: '0', npm_config_offline: 'true' },
  });
  assert.deepEqual(await readFile(input), Buffer.from(freshStepText, 'utf8'));
  const svg = await readFile(join(directory, 'step-camera.svg'), 'utf8');
  assert.match(svg, /<svg[^>]*width="500"[^>]*height="500"/);
  assert.match(svg, /fill="#dbeafe"/);
  assert.doesNotMatch(svg, /stroke-dasharray|<text|<image|<foreignObject|<canvas/);
  const png = await readFile(join(directory, 'step-camera.png'));
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [500, 500]);
  return { workflow: 'separate-fresh-STEP-file-caller', input, directory, conformanceSubstitute: false };
}
