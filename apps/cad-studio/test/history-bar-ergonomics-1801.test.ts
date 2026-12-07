import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/doc';
import { FeatureHistoryBar } from '../src/ui/FeatureHistoryBar.tsx';
import { buildHistoryChipSummary } from '../src/ui/historyChipSummary.ts';

function sampleDoc(): StudioDoc {
  const doc = emptyDoc();
  doc.parameters = { hub_height: 26, bolt_r: 3.3 };
  doc.nodes = [
    { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 42 },
    { kind: 'extrude', sketch: 0, height: { parameter: 'hub_height' } },
    { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [24, 0], radius: { parameter: 'bolt_r' }, suppressed: true },
    { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [-24, 0], radius: { parameter: 'bolt_r' } },
  ];
  return doc;
}

test('#1801 buildHistoryChipSummary includes step index, parameter binding, and status tags', () => {
  const doc = sampleDoc();
  const extrude = buildHistoryChipSummary(doc, 1, 3);
  assert.equal(extrude.stepTag, 'Step 2 / 4');
  assert.match(extrude.dims ?? '', /hub_height \(26 mm\)/);
  assert.equal(extrude.status, null);

  const suppressed = buildHistoryChipSummary(doc, 2, 3);
  assert.equal(suppressed.status, 'suppressed');
  assert.match(suppressed.tooltip, /\[suppressed\]/);

  const rolled = buildHistoryChipSummary(doc, 3, 3);
  assert.equal(rolled.status, 'rolled back');
  assert.match(rolled.tooltip, /\[rolled back\]/);
});

test('#1801 FeatureHistoryBar renders rollback banner with Restore End CTA and suppressed badge', () => {
  const doc = sampleDoc();
  const noop = () => {};
  const html = renderToStaticMarkup(
    createElement(FeatureHistoryBar, {
      doc,
      selection: { faces: [], edges: [], bodies: [] },
      editNode: null,
      marker: 3,
      source: { innerSteps: new Set(), freeSketches: [] },
      layout: {
        historyBar: { current: null },
        historyRows: false,
        setHistoryRows: noop,
        historyLabels: false,
        setHistoryLabels: noop,
        historyHidden: 0,
      },
      actions: {
        pickProfile: noop,
        openHistorySketch: noop,
        setMarker: noop,
        setHistoryMenu: noop,
        openHistoryFeature: noop,
        rememberFocus: noop,
        takeFocus: () => null,
        onHoverNode: noop,
      },
    }),
  );

  assert.match(html, /Rolled back to step 3 \/ 4/);
  assert.match(html, />Restore End</);
  assert.match(html, /hs-suppressed-mark/);
  assert.match(html, /hub_height \(26 mm\)/);
});
