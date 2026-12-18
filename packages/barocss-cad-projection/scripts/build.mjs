import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
const root = resolve(import.meta.dirname, '..');
const cadDts = resolve(root, '../barocss-cad/dist/index.d.ts');
if (!existsSync(cadDts)) {
  console.error('Missing @barocss/cad declarations at packages/barocss-cad/dist/index.d.ts.\nRun `pnpm --filter @barocss/cad build:library` first.');
  process.exit(1);
}
const config = JSON.parse(readFileSync(resolve(root, 'tsconfig.json'), 'utf8'));
config.compilerOptions.rootDir = './src';
config.compilerOptions.paths = {
  '@barocss/cad': ['../barocss-cad/dist/index.d.ts'],
  '@barocss/cad/api': ['../barocss-cad/dist/api/index.d.ts'],
  '@barocss/cad/assembly': ['../barocss-cad/dist/assembly/index.d.ts'],
  '@barocss/cad/brep': ['../barocss-cad/dist/brep/index.d.ts'],
  '@barocss/cad/io': ['../barocss-cad/dist/io/index.d.ts'],
  '@barocss/cad/mesh': ['../barocss-cad/dist/mesh/index.d.ts'],
  '@barocss/cad/plugin': ['../barocss-cad/dist/plugin/index.d.ts'],
    '@barocss/cad/spi': ['../barocss-cad/dist/spi/index.d.ts'],
};
const file = resolve(root, '.build-tsconfig.json');
writeFileSync(file, JSON.stringify(config));
try {
  const result = spawnSync(process.execPath, [resolve(root, '../../node_modules/typescript/bin/tsc'), '-p', file], { cwd: root, stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
} finally { rmSync(file, { force: true }); }
