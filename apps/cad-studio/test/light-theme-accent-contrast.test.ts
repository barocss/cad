import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function srgbChannel(hex: string, offset: number): number {
  const c = parseInt(hex.slice(offset, offset + 2), 16) / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  return 0.2126 * srgbChannel(clean, 0) + 0.7152 * srgbChannel(clean, 2) + 0.0722 * srgbChannel(clean, 4);
}

function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a), lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test('Light theme --accent-ink meets WCAG AA contrast (>= 4.5:1) against --accent', () => {
  const css = readFileSync(resolve('src/styles.css'), 'utf8');
  const block = css.match(/:root\[data-theme='light'\]\s*\{([^}]+)\}/);
  assert.ok(block, 'light theme token block should exist');
  const accent = block[1].match(/--accent:\s*(#[0-9a-fA-F]{6})/)?.[1];
  const ink = block[1].match(/--accent-ink:\s*(#[0-9a-fA-F]{6})/)?.[1];
  assert.ok(accent && ink, 'light theme should define hex --accent and --accent-ink');
  const ratio = contrastRatio(accent, ink);
  assert.ok(ratio >= 4.5, `expected WCAG AA contrast >= 4.5:1 for ${ink} on ${accent}, got ${ratio.toFixed(2)}:1`);
});
