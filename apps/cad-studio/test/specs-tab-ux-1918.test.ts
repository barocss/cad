import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc } from '@barocss/cad-model/doc';
import { StudioBrowserPanels } from '../src/ui/StudioBrowserPanels.tsx';

test('#1918 Specs tab prioritizes Requirements, cleans up AI assumptions prose, and hides redundant hard·stated tags', () => {
  const noop = () => {};
  const doc = {
    ...emptyDoc(),
    brief: {
      version: 1 as const,
      purpose: { value: 'Scale model', basis: 'stated' as const, source: '스케일 모델' },
      process: { value: 'fdm' as const, basis: 'assumed' as const, why: '공정 미지정; 기본 FDM' },
      material: { value: 'PLA', basis: 'assumed' as const, why: '일반 재료; features.material로 색상 구분' },
    },
    requirements: [
      {
        id: 'R1-length',
        source: '전장 252mm',
        hard: true,
        basis: 'stated' as const,
        check: { metric: 'extent_x' as const, value: 252, tol: 5 },
      },
    ],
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
        local: new Map(),
        verdicts: null,
        onAddFile: noop,
        onPlace: noop,
        onDatum: noop,
        onEnvelope: noop,
        onRemove: noop,
      },
      requirements: {
        spec: {
          summary: { pass: 1, fail: 0, unknown: 0 },
          outcomes: { 'R1-length': { status: 'pass', measured: 252 } },
        },
        specRunning: false,
        specStale: false,
        failingOnly: false,
        setFailingOnly: noop,
        setSelection: noop,
        setRequirement: noop,
      },
      history: { onRevert: noop, onInspect: noop } as never,
      decisions: null,
    }),
  );

  // Requirements appears before Specify/AI assumptions and Drafts
  const reqIdx = html.indexOf('Requirements');
  const specIdx = html.indexOf('AI assumptions');
  const draftsIdx = html.indexOf('Drafts');
  assert.ok(reqIdx >= 0 && specIdx > reqIdx && draftsIdx > specIdx, 'expected Requirements -> AI assumptions -> Drafts order');

  // Verbose developer prose removed; concise count and clean rows shown
  assert.doesNotMatch(html, /Worth a check/);
  assert.doesNotMatch(html, /Nothing is blocked/);
  assert.doesNotMatch(html, /0 to answer/);
  assert.doesNotMatch(html, /optional · confirm per field/i);
  assert.match(html, /2 to check/);
  assert.match(html, /Accept 2 as they are/);
  assert.match(html, /Design brief/);

  // Confirmed/stated hard requirement omits inline "· hard · stated" noise (kept in title tooltip)
  assert.match(html, /1 ✓/);
  assert.doesNotMatch(html, /0 ✗/);
  assert.doesNotMatch(html, /> · hard · stated</);
  assert.match(html, /title="[^"]*hard · stated/);

  // #1924 Drafts and Reference bodies headers use crisp 16px vector add Icons (not tiny raw '＋')
  assert.doesNotMatch(html, /＋/);
  const addIcons = html.match(/data-ui-icon="add"/g) ?? [];
  assert.equal(addIcons.length, 2, 'expected vector add icon on both Drafts and Reference bodies headers');
});
