import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, prefixDoc, starterDoc, type StudioDoc } from '@barocss/cad-model/doc';
import { createStudioHistoryControls, describeHistoryAction } from '../src/state/studioHistoryControls';
import { buildShortcutHelpEntries, WORKSPACE_SHORTCUTS } from '../src/ui/ShortcutHelp';
import { formatBcadSaveToast, formatByteSize, formatSolidCount, formatStepExportToast } from '../src/files/exportToastFormat';

test('describeHistoryAction and createStudioHistoryControls produce actionable Undo/Redo labels', () => {
  const base = emptyDoc();
  const withExtrude: StudioDoc = prefixDoc({
    ...base,
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] },
      { kind: 'extrude', sketch: 0, height: 15 },
    ],
  }, 2);
  assert.equal(describeHistoryAction(base, withExtrude), 'Extrude 15 mm');

  const paramDocA: StudioDoc = { ...starterDoc(), parameters: { wall: 2.5, width: 60 } };
  const paramDocB: StudioDoc = { ...paramDocA, parameters: { wall: 3.2, width: 60 } };
  const paramDocC: StudioDoc = { ...paramDocA, parameters: { wall: 4.0, width: 70 } };
  assert.equal(describeHistoryAction(paramDocA, paramDocB), 'parameter wall = 3.2');
  assert.equal(describeHistoryAction(paramDocA, paramDocC), '2 parameters');

  const procDoc: StudioDoc = { ...paramDocA, process: 'cnc' };
  assert.equal(describeHistoryAction(paramDocA, procDoc), 'process cnc');

  const controls = createStudioHistoryControls({
    document: {
      current: withExtrude,
      undo: [{ doc: base }],
      redo: [{ doc: paramDocB }],
      replay: () => {},
    },
    sketch: { editing: false, availability: null, replay: () => {} },
    cage: null,
    skeleton: null,
  });
  assert.equal(controls.undo.disabled, false);
  assert.equal(controls.undo.text, 'Undo Extrude 15 mm');
  assert.equal(controls.redo.disabled, false);
  assert.match(controls.redo.text, /^Redo /);
});

test('ShortcutHelp entries reflect latest 6 workspaces, Variants (⌥V), AI Copilot (⌘L), Command Palette, and Quick-Fit', () => {
  const { workspaces, general } = buildShortcutHelpEntries();
  const wsText = workspaces.map(([k, d]) => `${k} ${d}`).join('\n');
  for (const ws of ['Design', 'Assemble', 'Draw', 'Manufacture', 'Simulate', 'Render']) {
    assert.ok(wsText.includes(ws), `expected workspace "${ws}" in ShortcutHelp`);
  }
  assert.ok(WORKSPACE_SHORTCUTS.some(([k]) => k.includes('⌥V')), 'expected Variants ⌥V shortcut');
  assert.ok(WORKSPACE_SHORTCUTS.some(([k, d]) => k.includes('⌘L') && /Instant CAD/i.test(d)), 'expected AI Copilot ⌘L / Instant CAD');
  assert.ok(WORKSPACE_SHORTCUTS.some(([k]) => k.includes('⇧⌘K')), 'expected Command Palette ⇧⌘K');
  assert.ok(WORKSPACE_SHORTCUTS.some(([k]) => /Quick-Fit/i.test(k)), 'expected Quick-Fit entry');
  assert.ok(general.some(([k]) => k === '⌥V'), 'expected ⌥V in General shortcuts');
});

test('Export completion toast formatters show filename, format, byte size, and solid count', () => {
  assert.equal(formatByteSize(512), '512 B');
  assert.equal(formatByteSize(18_842), '18.4 KB');
  assert.equal(formatByteSize(2_464_154), '2.35 MB');
  assert.equal(formatSolidCount(1), '1 solid');
  assert.equal(formatSolidCount(3), '3 solids');

  const stepToast = formatStepExportToast({ fileName: 'Bracket-01.step', bytes: 18_842, solidCount: 1 });
  assert.equal(stepToast.title, 'STEP written: Bracket-01.step');
  assert.match(stepToast.hint, /18\.4 KB/);
  assert.match(stepToast.hint, /1 solid/);

  const draftStepToast = formatStepExportToast({
    fileName: 'Housing.step',
    bytes: 42_000,
    solidCount: 2,
    draftWarning: 'Contains draft features.',
  });
  assert.equal(draftStepToast.title, 'STEP written as a draft');
  assert.match(draftStepToast.hint, /Housing\.step/);
  assert.match(draftStepToast.hint, /2 solids/);

  const bcadToast = formatBcadSaveToast({ fileName: 'Bracket-01', bytes: 4_920, solidCount: 1 });
  assert.equal(bcadToast.title, 'Saved Bracket-01.bcad');
  assert.match(bcadToast.hint, /4\.8 KB/);
  assert.match(bcadToast.hint, /1 solid/);
});
