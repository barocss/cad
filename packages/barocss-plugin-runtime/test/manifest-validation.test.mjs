import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertValidPluginManifest,
  isValidPluginId,
  isValidSemver,
  validatePluginManifest,
} from '../src/manifest-validation.ts';

test('isValidPluginId and isValidSemver accept valid forms and reject malformed strings', () => {
  assert.equal(isValidPluginId('my-plugin'), true);
  assert.equal(isValidPluginId('@barocss/plugin-example'), true);
  assert.equal(isValidPluginId('UPPERCASE'), false);
  assert.equal(isValidPluginId(''), false);

  assert.equal(isValidSemver('1.2.3'), true);
  assert.equal(isValidSemver('0.5.47-alpha.1+build.9'), true);
  assert.equal(isValidSemver('01.2.3'), false);
  assert.equal(isValidSemver('1.2'), false);
});

test('validatePluginManifest and assertValidPluginManifest report all errors', () => {
  assert.deepEqual(
    validatePluginManifest({
      id: '@barocss/sample-plugin',
      name: 'Sample Plugin',
      version: '1.0.0',
      capabilities: ['geometry.read', 'mesh:export'],
    }),
    { ok: true },
  );

  assert.doesNotThrow(() =>
    assertValidPluginManifest({
      id: 'sample',
      name: 'Sample',
      version: '0.1.0',
    }),
  );

  const bad = validatePluginManifest({
    id: 'Bad ID',
    name: '   ',
    version: 'v1.0',
    capabilities: ['geometry.read', 'geometry.read', '123bad'],
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 5);

  assert.throws(
    () =>
      assertValidPluginManifest({
        id: 'Bad ID',
        name: 'Sample',
        version: '1.0.0',
      }),
    RangeError,
  );
});
