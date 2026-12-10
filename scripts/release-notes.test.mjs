import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSemver,
  bumpSemver,
  readPublishableManifests,
  groupConventionalCommits,
  buildReleaseNotes,
} from './release-notes.mjs';

test('#1535 parseSemver and bumpSemver validate and increment semantic versions', () => {
  assert.deepEqual(parseSemver('v1.2.3'), { major: 1, minor: 2, patch: 3 });
  assert.equal(parseSemver('not-semver'), null);
  assert.equal(bumpSemver('0.4.2', 'patch'), '0.4.3');
  assert.equal(bumpSemver('0.4.2', 'minor'), '0.5.0');
  assert.equal(bumpSemver('0.4.2', 'major'), '1.0.0');
});

test('#1535 readPublishableManifests verifies all core @barocss/* workspace packages', () => {
  const manifests = readPublishableManifests();
  assert.equal(manifests.length, 6);
  assert.ok(manifests.some(m => m.name === '@barocss/cad'));
  assert.ok(manifests.some(m => m.name === '@barocss/cad-model'));
  assert.ok(manifests.some(m => m.name === '@barocss/cad-projection'));
  assert.ok(manifests.some(m => m.name === '@barocss/gpu'));
  assert.ok(manifests.some(m => m.name === '@barocss/viewer'));
  assert.ok(manifests.some(m => m.name === '@barocss/cad-react'));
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
