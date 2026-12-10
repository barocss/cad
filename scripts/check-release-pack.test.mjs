import test from 'node:test';
import assert from 'node:assert/strict';
import { auditSdkManifests, PUBLIC_BROWSER_SDKS } from './check-release-pack.mjs';

test('#2918 auditSdkManifests verifies all 4 public browser SDK packages are publish-ready and browser-safe', () => {
  const report = auditSdkManifests();
  assert.equal(report.results.length, PUBLIC_BROWSER_SDKS.length);
  assert.equal(report.ok, true, `Expected all public SDK manifests to pass, got: ${report.errors.join('; ')}`);
  for (const item of report.results) {
    assert.equal(item.ok, true, `${item.name} failed release manifest checks: ${item.errors.join(', ')}`);
  }
});
