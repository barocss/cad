import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import { emptyDoc } from '@barocss/cad-model/doc';
import { LocalParametricCopilotPane } from '../src/ui/LocalParametricCopilotPane.tsx';
import { StudioBrowserPanels } from '../src/ui/StudioBrowserPanels.tsx';

test('#1853 LocalParametricCopilotPane renders unified Claude Code composer card with bottom bar', () => {
  const html = renderToStaticMarkup(createElement(LocalParametricCopilotPane, { onCommit: () => {} }));
  assert.match(html, /chat-composer-card/);
  assert.match(html, /chat-composer-bar/);
  assert.match(html, /chat-send-btn/);
  assert.match(html, /Enter ↵/);
});

test('#1853 StudioBrowserPanels collapses redundant Brief Confirm block when SpecifyPanel already lists AI assumptions', () => {
  const noop = () => {};
  const doc = {
    ...emptyDoc(),
    brief: {
      version: 1 as const,
      purpose: { value: 'Car engine display model', basis: 'stated' as const, source: '자동차 엔진 모델링 해줘' },
      process: { value: 'fdm' as const, basis: 'assumed' as const, why: 'desktop model' },
      material: { value: 'pla', basis: 'assumed' as const, why: 'standard filament' },
    },
  };
  const html = renderToStaticMarkup(
    createElement(StudioBrowserPanels, {
      section: 'specs',
      doc,
      bodies: [],
      specification: {
        onAnswer: noop,
        onAcceptAll: noop,
        confirmBrief: noop,
      },
      drafts: { commit: noop, addDrawing: noop, notice: noop },
      references: {
        onAdd: noop,
        onRemove: noop,
        onToggleVisible: noop,
        onOpacity: noop,
        onAlign: noop,
        onClearAlign: noop,
      },
      requirements: {
        onConfirm: noop,
        onRemove: noop,
        onFocus: noop,
        onEvidence: noop,
      },
      history: {
        onRevert: noop,
        onInspect: noop,
      },
      decisions: null,
    }),
  );
  assert.match(html, /Accept 2 as they are/);
  assert.match(html, /specs-brief-details/);
  assert.doesNotMatch(html, /<details class="specs-brief-details" open/);
});
