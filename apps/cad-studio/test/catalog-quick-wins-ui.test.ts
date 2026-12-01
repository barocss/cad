import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ModelNode } from '@barocss/cad-model/doc';
import { collectNodeEditorNotes } from '../src/ui/nodeEditorNotes';

test('collectNodeEditorNotes surfaces overlapping copies warning when circular-pattern angle is a 360° multiple', () => {
  const overlapping: ModelNode = {
    kind: 'circular-pattern',
    parent: { node: 1, side: 'solid' },
    axis: 'z',
    angle: 360,
    count: 8,
  };
  const notes = collectNodeEditorNotes(overlapping, new Set(['angle', 'count']), 2, 3);
  const warning = notes.find(n => n.id === 'circular-step-overlap');
  assert.ok(warning, 'expected circular-step-overlap note');
  assert.match(warning.detail, /45°/);

  const even: ModelNode = { ...overlapping, angle: 45 };
  const cleanNotes = collectNodeEditorNotes(even, new Set(['angle', 'count']), 2, 3);
  assert.equal(cleanNotes.some(n => n.id === 'circular-step-overlap'), false);
});

test('Studio status bar and Bodies tree labels use block ellipsis rules instead of 172px flex hard-clipping', () => {
  const root = resolve(import.meta.dirname, '..');
  const iaCss = readFileSync(resolve(root, 'src/ui/workspace-ia.css'), 'utf8');
  const mainCss = readFileSync(resolve(root, 'src/styles.css'), 'utf8');
  assert.doesNotMatch(iaCss, /\.studio\.ia-3panel\s+\.corner-left\s*\{[^}]*max-width:\s*172px/);
  assert.match(iaCss, /\.studio\.ia-3panel\s+\.corner-left\s*>\s*\.mono\s*\{[^}]*text-overflow:\s*ellipsis/s);
  assert.match(mainCss, /\.ol-label\s*\{[^}]*text-overflow:\s*ellipsis/s);
});
