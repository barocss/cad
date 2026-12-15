import test from 'node:test';
import assert from 'node:assert/strict';
import { auditSdkManifests, NODE_ONLY_SDKS, PUBLIC_BROWSER_SDKS, PUBLIC_SDKS } from './check-release-pack.mjs';

test('#2918 #3229 auditSdkManifests verifies all 21 public MIT SDK & plugin packages are publish-ready, lockstep non-0.0.0 SemVer, dependency-clean, and layer-safe', () => {
  const report = auditSdkManifests();
  assert.equal(report.results.length, PUBLIC_SDKS.length);
  assert.equal(PUBLIC_SDKS.length, 21);
  assert.ok(PUBLIC_SDKS.includes('packages/barocss-cad-lang'));
  assert.ok(PUBLIC_SDKS.includes('packages/barocss-plugin-runtime'));
  assert.deepEqual(NODE_ONLY_SDKS, ['packages/barocss-cad-cli']);
  assert.equal(report.ok, true, `Expected all public SDK manifests to pass, got: ${report.errors.join('; ')}`);
  assert.ok(report.version && report.version !== '0.0.0', `Expected non-0.0.0 lockstep version, got ${report.version}`);
  for (const item of report.results) {
    assert.equal(item.ok, true, `${item.name} failed release manifest checks: ${item.errors.join(', ')}`);
    assert.equal(item.version, report.version, `${item.name} drifted from lockstep version ${report.version}`);
  }
  // Browser SDK subset remains audited cleanly as well.
  const browserReport = auditSdkManifests(undefined, PUBLIC_BROWSER_SDKS);
  assert.equal(browserReport.results.length, PUBLIC_BROWSER_SDKS.length);
  assert.equal(browserReport.ok, true);
  assert.equal(browserReport.version, report.version);
});
