import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSemver,
  bumpSemver,
  readPublishableManifests,
  validateReleaseManifests,
  groupConventionalCommits,
  buildReleaseNotes,
} from './release-notes.mjs';

const EXPECTED_PUBLIC_SDK_NAMES = Object.freeze([
  '@barocss/cad',
  '@barocss/cad-solver',
  '@barocss/plugin-plm-streaming',
  '@barocss/plugin-ai-diff',
  '@barocss/plugin-mold-plastics',
  '@barocss/plugin-convergent-mesh',
  '@barocss/plugin-lattice-3mf',
  '@barocss/plugin-vcarve-text',
  '@barocss/cad-frames',
  '@barocss/cad-sheet',
  '@barocss/cad-parts',
  '@barocss/cad-cae',
  '@barocss/cad-interop',
  '@barocss/cad-projection',
  '@barocss/physics',
  '@barocss/gpu',
  '@barocss/viewer',
  '@barocss/cad-react',
  '@barocss/cad-model',
  '@barocss/cad-drawing',
  '@barocss/cad-agent',
  '@barocss/barocad',
  '@barocss/plugin-runtime',
  '@barocss/cad-cli',
]);

test('#1535 parseSemver and bumpSemver validate and increment semantic versions', () => {
  assert.deepEqual(parseSemver('v1.2.3'), { major: 1, minor: 2, patch: 3 });
  assert.equal(parseSemver('not-semver'), null);
  assert.equal(bumpSemver('0.4.2', 'patch'), '0.4.3');
  assert.equal(bumpSemver('0.4.2', 'minor'), '0.5.0');
  assert.equal(bumpSemver('0.4.2', 'major'), '1.0.0');
});

test('#1535 #3229 readPublishableManifests and validateReleaseManifests enforce lockstep non-0.0.0 SemVer across all 23 MIT SDK & plugin packages', () => {
  const manifests = readPublishableManifests();
  assert.equal(manifests.length, EXPECTED_PUBLIC_SDK_NAMES.length);
  for (const name of EXPECTED_PUBLIC_SDK_NAMES) {
    assert.ok(manifests.some(m => m.name === name), `expected ${name} in PUBLISHABLE_PACKAGES`);
  }

  const check = validateReleaseManifests(manifests);
  assert.equal(check.ok, true, `expected valid lockstep manifests, got: ${check.errors.join('; ')}`);
  assert.notEqual(check.version, '0.0.0');

  const tagMatch = validateReleaseManifests(manifests, { expectedTag: `v${check.version}` });
  assert.equal(tagMatch.ok, true);

  const tagMismatch = validateReleaseManifests(manifests, { expectedTag: 'v9.9.9' });
  assert.equal(tagMismatch.ok, false);
  assert.match(tagMismatch.errors[0], /does not match package lockstep version/);

  const zeroRejected = validateReleaseManifests([{ name: '@barocss/cad', version: '0.0.0' }]);
  assert.equal(zeroRejected.ok, false);
  assert.match(zeroRejected.errors[0], /must not be 0\.0\.0/);

  const driftRejected = validateReleaseManifests([
    { name: '@barocss/cad', version: '0.1.0' },
    { name: '@barocss/gpu', version: '0.2.0' },
  ]);
  assert.equal(driftRejected.ok, false);
  assert.match(driftRejected.errors[0], /Lockstep version mismatch/);
});

test('#1535 buildReleaseNotes groups conventional commits cleanly', () => {
  const groups = groupConventionalCommits([
    'feat(subd): add symmetry plane lock (#1587)',
    'fix(cad-viewer): surface-identity pin occlusion (#1539)',
    'perf(gpu): half-res GTAO bilateral pass',
    'chore(repo): prune merged branches',
  ]);
  assert.equal(groups.feat.length, 1);
  assert.equal(groups.fix.length, 1);
  assert.equal(groups.perf.length, 1);
  assert.equal(groups.other.length, 1);

  const md = buildReleaseNotes({
    tag: 'v0.2.0',
    manifests: readPublishableManifests(),
    commitLines: ['feat(cad): add release notes', 'fix(cad): patch edge case'],
  });
  assert.match(md, /# barocss\/cad v0\.2\.0/);
  assert.match(md, /## Features/);
  assert.match(md, /## Bug Fixes/);
});
