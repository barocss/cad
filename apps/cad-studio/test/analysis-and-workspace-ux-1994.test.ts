import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');

test('AnalysisPanel Class-A Check G2 & Comb uses Button with nowrap instead of fixed-width icon class .tool.tiny (#1994)', () => {
  const src = readFileSync(resolve(root, 'src/viewport/AnalysisPanel.tsx'), 'utf8');
  assert.doesNotMatch(src, /className="tool tiny"[\s\S]{0,160}Check G2 & Comb/);
  assert.match(src, /<Button[\s\S]{0,240}whiteSpace:\s*'nowrap'[\s\S]{0,160}Check G2 & Comb/);
});

test('ManufactureWorkspacePanel renders 6 discipline tabs in a balanced 3-column grid (#1994)', () => {
  const src = readFileSync(resolve(root, 'src/ui/ManufactureWorkspacePanel.tsx'), 'utf8');
  assert.match(src, /className="mfg-tabs"[\s\S]{0,160}gridTemplateColumns:\s*'repeat\(3, minmax\(0, 1fr\)\)'/);
});

test('RenderShotsStrip empty-state hint stays concise so it does not clip mid-word (#1994)', () => {
  const src = readFileSync(resolve(root, 'src/ui/RenderShotsStrip.tsx'), 'utf8');
  assert.match(src, /Capture shots to compare side by side/);
  assert.doesNotMatch(src, /Capture renders to compare against live view or another shot/);
});
