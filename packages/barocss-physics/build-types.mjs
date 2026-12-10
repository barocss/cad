/** Emit declarations and JS using emitted workspace .d.ts boundaries when available. */
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = dirname(fileURLToPath(import.meta.url));
const helper = resolve(pkgDir, '../../scripts/build-workspace-tsc.mjs');
const result = spawnSync(process.execPath, [helper], {
  cwd: pkgDir,
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
