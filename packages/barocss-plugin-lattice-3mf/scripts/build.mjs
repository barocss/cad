import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const config = JSON.parse(readFileSync(resolve(root, 'tsconfig.json'), 'utf8'));
config.compilerOptions.rootDir = './src';
config.compilerOptions.paths = {
  '@barocss/cad': ['../barocss-cad/dist/index.d.ts'],
  '@barocss/cad/plugin': ['../barocss-cad/dist/plugin/index.d.ts'],
    '@barocss/cad/spi': ['../barocss-cad/dist/spi/index.d.ts'],
};

rmSync(resolve(root, 'dist'), { recursive: true, force: true });
const file = resolve(root, '.build-tsconfig.json');
writeFileSync(file, JSON.stringify(config));
try {
  const result = spawnSync(
    process.execPath,
    [resolve(root, '../../node_modules/typescript/bin/tsc'), '-p', file],
    { cwd: root, stdio: 'inherit' },
  );
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(file, { force: true });
}
