import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  TRANSLATED_STRIP_PLANE_SPLIT_LIMITS,
  BaroCadTranslatedStripPlaneSplitReadError,
  parseTranslatedStripPlaneSplitJson,
  copyTranslatedStripPlaneSplitOwnData,
  translatedStripPlaneSplitUtf8Bytes,
} from '../dist/translated-strip-plane-split-result-json.js';

const FIXTURE_GZ = resolve(
  import.meta.dirname,
  '../examples/translated-strip-plane-split-result-data/main-cut-y3-result.json.gz',
);

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

test('shared interop conserved Solid Split envelope codec enforces 12 MiB UTF-16, 12 MiB UTF-8-only, and 4M ownValues while preserving saved fixture and prior reads', () => {
  assert.deepEqual(TRANSLATED_STRIP_PLANE_SPLIT_LIMITS, {
    utf8Bytes: 12_582_912,
    utf16Units: 12_582_912,
    values: 4_194_304,
    depth: 64,
    recordFields: 64,
    arrayElements: 8_192,
    stringUnits: 262_144,
    keyUnits: 128,
  });

  // Positive baseline read from pinned saved result fixture
  const rawGzBefore = readFileSync(FIXTURE_GZ);
  const rawGzHashBefore = sha256(rawGzBefore);
  const fixtureBytes = gunzipSync(rawGzBefore);
  assert.equal(fixtureBytes.length, 2_137_460);
  const fixtureText = new TextDecoder('utf-8', { fatal: true }).decode(fixtureBytes);
  const decoded = parseTranslatedStripPlaneSplitJson(fixtureText);
  const copied = copyTranslatedStripPlaneSplitOwnData(decoded.value);
  const copiedSnapshot = structuredClone(copied.value);
  assert.equal(decoded.metrics.rawUtf8Bytes, 2_137_460);
  assert.ok(decoded.metrics.rawUtf16Units < decoded.metrics.rawUtf8Bytes, 'fixture contains multi-byte Unicode');
  assert.equal(copied.metrics.canonicalUtf8Bytes, 2_137_460);
  assert.equal(copied.metrics.negativeZeroNumbers, 122);

  // 1. Exact 12 MiB UTF-8 boundary ACCEPT vs +1 UTF-8-only REFUSE (while utf16 <= 12 MiB)
  const exactUtf8Pad = fixtureText + ' '.repeat(12_582_912 - decoded.metrics.rawUtf8Bytes);
  assert.ok(exactUtf8Pad.length < 12_582_912);
  assert.equal(translatedStripPlaneSplitUtf8Bytes(exactUtf8Pad), 12_582_912);
  const exactDecoded = parseTranslatedStripPlaneSplitJson(exactUtf8Pad);
  assert.equal(exactDecoded.metrics.rawUtf8Bytes, 12_582_912);
  assert.deepEqual(exactDecoded.value, copiedSnapshot);

  const overUtf8Only = fixtureText + ' '.repeat(12_582_913 - decoded.metrics.rawUtf8Bytes);
  assert.ok(overUtf8Only.length <= 12_582_912, 'UTF-16 units remain within 12 MiB');
  assert.equal(translatedStripPlaneSplitUtf8Bytes(overUtf8Only), 12_582_913);
  assert.throws(
    () => parseTranslatedStripPlaneSplitJson(overUtf8Only),
    err => err instanceof BaroCadTranslatedStripPlaneSplitReadError
      && err.code === 'BUDGET'
      && err.message.includes('UTF8'),
  );

  // 2. Exact 12 MiB + 1 UTF-16 refusal
  assert.throws(
    () => parseTranslatedStripPlaneSplitJson(' '.repeat(12_582_913)),
    err => err instanceof BaroCadTranslatedStripPlaneSplitReadError
      && err.code === 'BUDGET'
      && err.message.includes('UTF16'),
  );

  // 3. Owned canonical JSON + LF 12 MiB UTF-16 and UTF-8-only refusals
  assert.throws(
    () => copyTranslatedStripPlaneSplitOwnData({ pad: Array(48).fill('x'.repeat(262_144)) }),
    err => err instanceof BaroCadTranslatedStripPlaneSplitReadError
      && err.code === 'BUDGET'
      && err.message.includes('canonical JSON'),
  );
  // 25 * 180,000 = 4,500,000 UTF-16 <= 12,582,912, but 13,500,000 UTF-8 > 12,582,912
  assert.throws(
    () => copyTranslatedStripPlaneSplitOwnData({ pad: Array(25).fill('가'.repeat(180_000)) }),
    err => err instanceof BaroCadTranslatedStripPlaneSplitReadError
      && err.code === 'BUDGET'
      && err.message.includes('canonical JSON'),
  );

  // 4. Owned 4,194,304 value occurrence cap refusal
  assert.throws(
    () => copyTranslatedStripPlaneSplitOwnData({ pad: Array(4_096).fill(Array(1_025).fill(0)) }),
    err => err instanceof BaroCadTranslatedStripPlaneSplitReadError
      && err.code === 'BUDGET'
      && err.message.includes('occurrence'),
  );

  // 5. Prior accepted copy and saved fixture on disk remain untouched, and fresh positive parse succeeds
  assert.deepEqual(copied.value, copiedSnapshot);
  assert.equal(sha256(readFileSync(FIXTURE_GZ)), rawGzHashBefore);
  const freshDecoded = parseTranslatedStripPlaneSplitJson(fixtureText);
  assert.deepEqual(freshDecoded.value, copiedSnapshot);
  assert.equal(freshDecoded.metrics.negativeZeroNumbers, 122);
});
