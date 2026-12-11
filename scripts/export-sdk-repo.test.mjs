import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditSdkManifests, PUBLIC_SDKS } from './check-release-pack.mjs';
import { readPublishableManifests, validateReleaseManifests } from './release-notes.mjs';
import { exportSdkRepo } from './export-sdk-repo.mjs';

const FORBIDDEN_PRIVATE_DIRS = Object.freeze([
  'packages/barocss-cad-model',
  'packages/barocss-cad-worker',
  'packages/barocss-cad-cli',
  'packages/barocss-studio-ui',
  'apps',
]);

test('Stage B exportSdkRepo materializes an isolated 11-MIT-SDK workspace with zero Studio packages and passing release audits', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'barocss-cad-sdk-export-'));
  try {
    const receipt = exportSdkRepo({ outDir });
    assert.equal(receipt.packageCount, 11);
    assert.notEqual(receipt.sdkVersion, '0.0.0');

    // Strictly 11 MIT SDK directories under packages/ and zero private Studio directories or apps/.
    const exportedPkgs = readdirSync(join(outDir, 'packages')).sort();
    assert.equal(exportedPkgs.length, PUBLIC_SDKS.length);
    for (const forbidden of FORBIDDEN_PRIVATE_DIRS) {
      assert.equal(existsSync(join(outDir, forbidden)), false, `Exported SDK repo must exclude ${forbidden}`);
    }

    // No package.json in the exported SDK repo references private Studio packages.
    for (const relPath of PUBLIC_SDKS) {
      const raw = readFileSync(join(outDir, relPath, 'package.json'), 'utf8');
      assert.doesNotMatch(
        raw,
        /@barocss\/(?:cad-model|cad-worker|cad-cli|studio-ui)/,
        `${relPath}/package.json leaked private Studio dependency`,
      );
    }

    // Both release manifest audits pass directly against the isolated exported repo.
    const audit = auditSdkManifests(outDir);
    assert.equal(audit.ok, true, `Isolated SDK audit failed: ${audit.errors.join('; ')}`);
    assert.equal(audit.version, receipt.sdkVersion);

    const manifests = readPublishableManifests(outDir);
    const validation = validateReleaseManifests(manifests, { expectedTag: `v${receipt.sdkVersion}` });
    assert.equal(validation.ok, true, `Isolated SemVer validation failed: ${validation.errors.join('; ')}`);

    assert.equal(existsSync(join(outDir, '.github/workflows/sdk-ci.yml')), true);
    assert.equal(existsSync(join(outDir, 'examples/starters/verify-starters.mjs')), true);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
