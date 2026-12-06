import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCapHatchCoverage,
  selectPartIsoHatch,
} from '../dist/material/technical-shading-wgsl.js';
import { surfaceWGSL } from '../dist/viewer/shaders/surface.js';
import { hatchOf } from '../dist/viewer/scene.js';

test('#1667: selectPartIsoHatch assigns distinct ISO 128 patterns, angles, and spacing scales across 51+ parts', () => {
  const styles = Array.from({ length: 51 }, (_, i) => selectPartIsoHatch(i, 2.0));
  const patterns = new Set(styles.map(s => s.pattern));
  const angles = new Set(styles.map(s => s.angle));
  assert.deepEqual([...patterns].sort(), ['cross', 'double', 'single']);
  assert.equal(angles.size, 6, 'expected 6 distinct ISO hatch angles');

  // Any two adjacent parts must differ in both angle and pattern.
  for (let i = 0; i < 50; i++) {
    assert.notEqual(styles[i].angle, styles[i + 1].angle, `parts ${i} and ${i + 1} share angle`);
    assert.notEqual(styles[i].pattern, styles[i + 1].pattern, `parts ${i} and ${i + 1} share pattern`);
    assert.ok(Number.isFinite(styles[i].spacing) && styles[i].spacing > 0);
  }

  // hatchOf preserves pattern and rejects non-positive spacing.
  assert.deepEqual(hatchOf({ angle: 45, spacing: 2, pattern: 'cross' }), { angle: 45, spacing: 2, pattern: 'cross' });
  assert.deepEqual(hatchOf({ angle: 135, spacing: 1.7, pattern: 'double' }), { angle: 135, spacing: 1.7, pattern: 'double' });
  assert.equal(hatchOf({ angle: 45, spacing: 0, pattern: 'single' }), null);
});

test('#1667: Nyquist anti-moiré cap hatch coverage stays crisp at near zoom and moiré-free at far zoom across all ISO 128 patterns', () => {
  // Near zoom (hw = 0.04 cycles/px): crisp lines on line centers, clear gaps between lines.
  const nearOnSingle = evaluateCapHatchCoverage(0.0, 0.04, 'single', 1.0);
  const nearOffSingle = evaluateCapHatchCoverage(0.5, 0.04, 'single', 1.0);
  assert.ok(nearOnSingle > 0.9, `expected crisp single line peak > 0.9, got ${nearOnSingle}`);
  assert.ok(nearOffSingle < 0.02, `expected clean single gap < 0.02, got ${nearOffSingle}`);

  // Double-line has secondary peak at h = 0.72 (since fract(0.72 + 0.78) = 0.5 -> dPair = 0).
  const nearDoublePair = evaluateCapHatchCoverage(0.72, 0.04, 'double', 1.0);
  const nearSingleAtPair = evaluateCapHatchCoverage(0.72, 0.04, 'single', 1.0);
  assert.ok(nearDoublePair > 0.9, `expected double-line secondary peak > 0.9, got ${nearDoublePair}`);
  assert.ok(nearSingleAtPair < 0.02, `single line must not peak at double offset, got ${nearSingleAtPair}`);

  // Cross-hatch activates along orthogonal h2 = 0 even when primary h = 0.5 is in the gap.
  const nearCrossOrtho = evaluateCapHatchCoverage(0.5, 0.04, 'cross', 1.0, 0.0, 0.04);
  assert.ok(nearCrossOrtho > 0.9, `expected cross-hatch orthogonal peak > 0.9, got ${nearCrossOrtho}`);

  // Far zoom (hw = 0.80 cycles/px, past Nyquist 0.5): zero phase oscillation (zero moiré!).
  for (const pattern of ['single', 'double', 'cross']) {
    const samples = [];
    for (let k = 0; k < 20; k++) {
      samples.push(evaluateCapHatchCoverage(k / 20, 0.8, pattern, 1.0, (k * 0.37) % 1, 0.8));
    }
    const min = Math.min(...samples);
    const max = Math.max(...samples);
    assert.ok(
      max - min < 1e-12,
      `far zoom (${pattern}) must have zero phase moiré oscillation, got spread ${(max - min).toExponential(3)}`,
    );
    assert.ok(min > 0.2 && max <= 0.85, `far zoom (${pattern}) analytical mean tint out of range: ${min}`);
  }
});

test('#1667: surfaceWGSL capShade computes derivatives before discard and includes ISO 128 + Nyquist anti-moiré branches', () => {
  const wgsl = surfaceWGSL({ capSamples: false });
  const capFnStart = wgsl.indexOf('fn capShade(');
  assert.ok(capFnStart > 0, 'capShade function missing');
  const capBody = wgsl.slice(capFnStart, wgsl.indexOf('@fragment fn fsCap(', capFnStart));
  const firstDiscard = capBody.indexOf('discard;');
  assert.ok(firstDiscard > 0);
  assert.ok(capBody.indexOf('dpdx(h)') < firstDiscard && capBody.indexOf('dpdx(h2)') < firstDiscard, 'all dpdx/dpdy must precede discard for uniform control flow');
  assert.match(capBody, /smoothstep\(0\.28,\s*0\.55,\s*hw\)/);
  assert.match(capBody, /object\.hatch\.w\s*>\s*2\.5/);
  assert.match(capBody, /object\.hatch\.w\s*>\s*1\.5/);
});
