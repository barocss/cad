import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { KERNEL_THROUGHPUT_TARGETS } from '../dist/index.js';

const PKG_DIR = resolve(import.meta.dirname, '..');

test('#3228 BENCHMARKS.md documents empirical throughput targets, RB trend, oracle accuracy, and OCCT comparison', () => {
  const md = readFileSync(resolve(PKG_DIR, 'BENCHMARKS.md'), 'utf8');
  const trendLines = readFileSync(resolve(PKG_DIR, 'robustness/trend.jsonl'), 'utf8').trim().split('\n').filter(Boolean);
  const latestTrend = JSON.parse(trendLines[trendLines.length - 1]);

  assert.match(md, /boolean-100face-pair/);
  assert.match(md, /patterned-plate-holes-2000/);
  assert.match(md, /box-fillet-12-edges/);
  assert.ok(md.includes(`≤ ${KERNEL_THROUGHPUT_TARGETS.hundredFaceBooleanMaxMs} ms`), 'must include 100-face boolean target');
  assert.ok(md.includes(`≤ ${KERNEL_THROUGHPUT_TARGETS.plate2000HolesMaxMs} ms`), 'must include 2000-hole plate target');
  assert.ok(md.includes(`≤ ${KERNEL_THROUGHPUT_TARGETS.boxFillet12MaxMs} ms`), 'must include 12-edge box fillet target');
  assert.ok(md.includes(latestTrend.commit), 'must reference latest robustness/trend.jsonl commit');
  assert.match(md, /conformance\/rb4-oracle/);
  assert.match(md, /cadquery-ocp 8\.0\.1\.1\.0/);
  assert.match(md, /STEP AP214 Roundtrip Verification/);
});
