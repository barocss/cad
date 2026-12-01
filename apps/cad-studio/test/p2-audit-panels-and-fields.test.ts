import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc, type ModelNode } from '@barocss/cad-model/engine/doc';
import { splitFieldLabel } from '../src/ui/fieldLabel';
import { NodeEditor } from '../src/ui/NodeEditor';
import { MeshCircleInspector } from '../src/ui/MeshCircleInspector';
import { RowsEmpty } from '../src/ui/RowsEmpty';
import { VariantsPanel } from '../src/ui/VariantsPanel';
import { ParametersPanel } from '../src/ui/ParametersPanel';

test('splitFieldLabel separates magic-zero meanings and non-unit hints while keeping units intact', () => {
  assert.deepEqual(splitFieldLabel('Bore Ø (0: none)'), { displayLabel: 'Bore Ø', zeroMeaning: 'none' });
  assert.deepEqual(splitFieldLabel('Length (0: whole face)'), { displayLabel: 'Length', zeroMeaning: 'whole face' });
  assert.deepEqual(splitFieldLabel('Pitch (0: close-wound)'), { displayLabel: 'Pitch', zeroMeaning: 'close-wound' });
  assert.deepEqual(splitFieldLabel('Guide (copied)'), { displayLabel: 'Guide', hint: 'copied' });
  assert.deepEqual(splitFieldLabel('Links (a chain)'), { displayLabel: 'Links', hint: 'a chain' });
  assert.deepEqual(splitFieldLabel('Position (%)'), { displayLabel: 'Position (%)' });
  assert.deepEqual(splitFieldLabel('Radius'), { displayLabel: 'Radius' });
});

test('NodeEditor renders concise visible label + InfoTip + Auto/None reset while keeping canonical aria-label', () => {
  const springNode = {
    kind: 'spring',
    id: 'sp1',
    type: 'extension',
    wireDiameter: 1,
    outerDiameter: 10,
    coils: 6,
    pitch: 2,
    hand: 'right',
    hooks: 'machine',
  } as unknown as ModelNode;

  const html = renderToStaticMarkup(
    createElement(NodeEditor, {
      nodes: [springNode],
      index: 0,
      onApply: () => {},
      onClose: () => {},
      parameters: {},
      onRefuse: () => {},
    }),
  );
  // Input keeps canonical aria-label for existing test compatibility.
  assert.match(html, /aria-label="Pitch \(0: close-wound\)"/);
  // Visible row label is clean "Pitch" with InfoTip and explicit Auto reset button (since pitch = 2 > 0).
  assert.match(html, /<span>Pitch<\/span>/);
  assert.match(html, /data-cad-audit-id="field-hint-p"/);
  assert.match(html, /data-cad-zero-mode="explicit"/);
  assert.match(html, /aria-label="Reset Pitch to close-wound"/);
});

test('MeshCircleInspector quarantines admission limits and file-corner disclaimers inside AuditDisclosure', () => {
  const html = renderToStaticMarkup(
    createElement(MeshCircleInspector, {
      state: { points: [], result: null, reason: null },
      ready: true,
      requireStl: false,
      onRequireStl: () => {},
      onReset: () => {},
      onBack: () => {},
      onClose: () => {},
    }),
  );
  assert.match(html, /Hole diameter and circularity are unmeasured/);
  assert.match(html, /data-cad-audit-id="mesh-circle-limits"/);
  assert.doesNotMatch(html, /<details[^>]*\sopen(?:=|\s|>)/);
  const beforeDisclosure = html.slice(0, html.indexOf('<details'));
  assert.doesNotMatch(beforeDisclosure, /Admission limits:/);
  assert.doesNotMatch(beforeDisclosure, /Not original file vertex indices/);
});

test('RowsEmpty, VariantsPanel, and ParametersPanel render concise empty states with InfoTip / AuditDisclosure', () => {
  const rowsHtml = renderToStaticMarkup(
    createElement(RowsEmpty, { none: 'No bearings', holds: createElement('div', null, 'JSON schema') }),
  );
  assert.match(rowsHtml, /No bearings — load a file\./);
  assert.match(rowsHtml, /data-cad-audit-id="rows-empty-format"/);
  assert.match(rowsHtml, /data-cad-audit-id="rows-empty-note"/);

  const variantsHtml = renderToStaticMarkup(
    createElement(VariantsPanel, {
      doc: emptyDoc(),
      variants: { base: {}, working: {}, setWorking: () => {}, problems: [], error: null, showing: null, resetDocumentDraft: () => {}, shown: emptyDoc() },
      onCommit: () => {},
      onError: () => {},
      onClose: () => {},
    }),
  );
  assert.match(variantsHtml, /No variant inputs yet\./);
  assert.match(variantsHtml, /data-cad-audit-id="variants-empty-help"/);
  assert.doesNotMatch(variantsHtml, /An input names what it drives/);

  const paramsHtml = renderToStaticMarkup(
    createElement(ParametersPanel, {
      doc: emptyDoc(),
      onChange: () => {},
      onError: () => {},
      onClose: () => {},
    }),
  );
  assert.match(paramsHtml, /No parameters yet\./);
  assert.match(paramsHtml, /data-cad-audit-id="parameters-usage-help"/);
  assert.doesNotMatch(paramsHtml, /<details/);
});
