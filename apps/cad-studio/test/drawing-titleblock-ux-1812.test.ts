import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { applyInlineTitleBlockField, DrawingMetadata, INLINE_TITLE_FIELD_KEYS } from '../src/ui/drawing/DrawingMetadata';
import { DrawingAiCopilotBar } from '../src/ui/drawing/DrawingAiCopilotBar';

test('applyInlineTitleBlockField upgrades basic template to extended when a title block field is filled', () => {
  assert.deepEqual([...INLINE_TITLE_FIELD_KEYS], ['number', 'material', 'drawnBy']);
  const next = applyInlineTitleBlockField({ template: 'basic' }, 'material', ' 6061-T6 Al ');
  assert.equal(next.template, 'extended');
  assert.equal(next.material, '6061-T6 Al');

  const cleared = applyInlineTitleBlockField(next, 'material', '   ');
  assert.equal(cleared.material, undefined);
});

test('DrawingMetadata renders inline Drawing number, Material, and Drawn by fields even in basic template', () => {
  const html = renderToStaticMarkup(
    createElement(DrawingMetadata, {
      settings: { sheet: 'A3', projection: 'third', standard: 'iso' } as any,
      onChange: () => {},
      onRefused: () => {},
    }),
  );
  assert.match(html, /data-title-block-inline-fields/);
  assert.match(html, /aria-label="Drawing number"/);
  assert.match(html, /aria-label="Material"/);
  assert.match(html, /aria-label="Drawn by"/);
});

test('DrawingAiCopilotBar preserves data-ai-action attributes and marks primary vs secondary visual tiers', () => {
  const html = renderToStaticMarkup(
    createElement(DrawingAiCopilotBar, {
      context: { sheetName: 'Sheet 1', dimensionCount: 4, issueCodes: ['OVERLAP'] },
      canAutoDimension: true,
      canFixIssues: true,
      issueCount: 2,
      onAutoDimension: () => {},
      onFixIssues: () => {},
      onAskDrawingAi: () => {},
    }),
  );
  assert.match(html, /data-ai-action="auto-dim"[^>]*data-ai-tier="primary"/);
  assert.match(html, /data-ai-action="fix-issues"[^>]*data-ai-tier="primary"/);
  assert.match(html, /data-ai-action="auto-dim-ai"[^>]*data-ai-tier="secondary"/);
  assert.match(html, /data-ai-action="ask-ai-fix"[^>]*data-ai-tier="secondary"/);
  assert.match(html, /data-ai-action="gdt-review"[^>]*data-ai-tier="secondary"/);
});
