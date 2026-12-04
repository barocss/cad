import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { BOX_PRESETS_KEY, boxDimensions, readBoxPresets, writeBoxPresets } from '../src/app/boxPresets';

test('Box presets store only finite millimetre dimensions, not position or model identity', () => {
  const storage = new Map<string, string>();
  const store = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, raw: string) => { storage.set(key, raw); } };
  const dimensions = boxDimensions({ w: 20, d: 12, h: 8, x: 40, y: 12, z: 1, id: 'n3' });
  assert.deepEqual(dimensions, { w: 20, d: 12, h: 8 });
  assert.ok(dimensions);
  const saved = [{ name: 'Test box', dimensions }];
  assert.deepEqual(writeBoxPresets(store, [], saved), { ok: true, presets: saved });
  assert.deepEqual(readBoxPresets(store), { ok: true, presets: saved });
  const before = storage.get(BOX_PRESETS_KEY);
  assert.equal(writeBoxPresets(store, [], []).ok, false, 'stale writes must not replace a newer list');
  assert.equal(writeBoxPresets(store, saved, [...saved, { name: 'TEST BOX', dimensions }]).ok, false);
  assert.equal(storage.get(BOX_PRESETS_KEY), before);
  assert.deepEqual(writeBoxPresets(store, saved, []), { ok: true, presets: [] });
});

test('Box preset decoding rejects malformed, oversized or position-bearing rows and leaves raw data intact', () => {
  for (const value of [NaN, Infinity, 0, 0.9, '4']) assert.equal(boxDimensions({ w: value, d: 10, h: 10 }), null);
  for (const raw of ['{', ' '.repeat(16385), JSON.stringify({ version: 2, presets: [] }),
    JSON.stringify({ version: 1, presets: [{ name: 'Box', dimensions: { w: 20, d: 12, h: 8, x: 4 } }] })]) {
    const store = { getItem: () => raw, setItem: () => assert.fail('refused storage must not be overwritten') };
    assert.equal(readBoxPresets(store).ok, false);
    assert.equal(writeBoxPresets(store, [], []).ok, false);
  }
});
