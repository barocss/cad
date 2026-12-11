import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { exportDocsRepo } from './export-docs-repo.mjs';

const REQUIRED_STANDALONE_FILES = Object.freeze([
  'package.json',
  'README.md',
  '.gitignore',
  'BENCHMARKS.md',
  'VERSIONING.md',
  'CHANGELOG.md',
  'LICENSE',
  '.github/workflows/docs-ci.yml',
  'docs/.vitepress/config.mts',
  'scripts/check-docs.mjs',
  'starters/README.md',
  'starters/react-product-configurator/ConfiguratorApp.tsx',
  'starters/dxf-cnc-quoter/quoter.ts',
  'starters/ai-code-to-step-loop/agent-loop.ts',
]);

test('Stage B exportDocsRepo materializes a standalone npm-consuming barocss/cad-docs repo that passes check-docs --standalone', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'barocss-cad-docs-export-'));
  try {
    const receipt = exportDocsRepo({ outDir });
    assert.notEqual(receipt.sdkVersion, '0.0.0');

    for (const rel of REQUIRED_STANDALONE_FILES) {
      assert.equal(existsSync(join(outDir, rel)), true, `Missing exported standalone file: ${rel}`);
    }

    const pkgRaw = readFileSync(join(outDir, 'package.json'), 'utf8');
    assert.doesNotMatch(pkgRaw, /workspace:/, 'Standalone docs package.json must never contain workspace:* specifiers');
    const pkg = JSON.parse(pkgRaw);
    assert.equal(pkg.dependencies['@barocss/cad'], `^${receipt.sdkVersion}`);
    assert.equal(pkg.dependencies['@barocss/cad-projection'], `^${receipt.sdkVersion}`);
    assert.equal(pkg.dependencies['@barocss/cad-react'], `^${receipt.sdkVersion}`);

    // Link installed @lezer/markdown + transitive deps offline without exposing any sibling monorepo source tree.
    const docsReq = createRequire(resolve(import.meta.dirname, '../apps/library-docs/package.json'));
    const lezerReal = realpathSync(resolve(dirname(docsReq.resolve('@lezer/markdown')), '..'));
    mkdirSync(join(outDir, 'node_modules/@lezer'), { recursive: true });
    symlinkSync(lezerReal, join(outDir, 'node_modules/@lezer/markdown'));
    // pnpm stores sibling peer/transitive deps under the parent `.pnpm/<pkg>/node_modules` directory.
    const pnpmParentModules = resolve(lezerReal, '../..');
    for (const dep of ['@lezer/common', '@lezer/highlight']) {
      const candidate = join(pnpmParentModules, dep);
      if (existsSync(candidate)) {
        symlinkSync(realpathSync(candidate), join(outDir, 'node_modules', dep));
      }
    }

    // Run check-docs.mjs directly inside the isolated exported repo (zero monorepo sibling paths!).
    const checkOut = execFileSync(process.execPath, [join(outDir, 'scripts/check-docs.mjs')], {
      cwd: outDir,
      encoding: 'utf8',
    }).trim();
    const summary = JSON.parse(checkOut);
    assert.equal(summary.mode, 'standalone');
    assert.ok(summary.pages > 20, `Expected standalone docs to verify >20 pages, got ${summary.pages}`);

    // Verify llms-links unit test also passes inside the exported standalone repo.
    execFileSync(process.execPath, ['--test', join(outDir, 'scripts/llms-links.test.mjs')], {
      cwd: outDir,
      encoding: 'utf8',
    });
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
