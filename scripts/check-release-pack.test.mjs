import test from 'node:test';
import assert from 'node:assert/strict';
import { auditSdkManifests, PUBLIC_BROWSER_SDKS, PUBLIC_SDKS } from './check-release-pack.mjs';

test('#2918 #3229 auditSdkManifests verifies all 11 public MIT SDK packages are publish-ready, lockstep non-0.0.0 SemVer, dependency-clean, and browser-safe', () => {
  const report = auditSdkManifests();
  assert.equal(report.results.length, PUBLIC_SDKS.length);
  assert.equal(PUBLIC_SDKS.length, 11);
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
