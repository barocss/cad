import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolvePreviewModeForWorkspace,
  shouldShow3dStageChrome,
  shouldShowCompactPreview,
} from '../src/app/workspaceIa.ts';

test('Workspace state isolation clears Manufacture print/CNC preview on Simulate/Draw/Render/Design/Assemble transitions', () => {
  // Entering Manufacture activates print/cnc preview according to active tab
  assert.equal(resolvePreviewModeForWorkspace('none', 'Manufacture', 'print'), 'print');
  assert.equal(resolvePreviewModeForWorkspace('none', 'Manufacture', 'cam'), 'cnc');
  assert.equal(resolvePreviewModeForWorkspace('print', 'Manufacture', 'cost'), 'none');

  // Switching from Manufacture (Print) -> Simulate MUST clear print bed slice so 3D B-Rep face picking works
  assert.equal(resolvePreviewModeForWorkspace('print', 'Simulate', 'print'), 'none');
  assert.equal(resolvePreviewModeForWorkspace('cnc', 'Simulate', 'cam'), 'none');
  assert.equal(resolvePreviewModeForWorkspace('analysis', 'Simulate', 'mould'), 'none');
  assert.equal(resolvePreviewModeForWorkspace('clearance', 'Simulate', 'print'), 'none');

  // Switching to Draw, Render, Design, or Assemble clears leaked print/cnc preview modes
  assert.equal(resolvePreviewModeForWorkspace('print', 'Draw', 'print'), 'none');
  assert.equal(resolvePreviewModeForWorkspace('print', 'Render', 'print'), 'none');
  assert.equal(resolvePreviewModeForWorkspace('print', 'Design', 'print'), 'none');
  assert.equal(resolvePreviewModeForWorkspace('print', 'Assemble', 'print'), 'none');
  assert.equal(resolvePreviewModeForWorkspace('clearance', 'Assemble', 'print'), 'clearance');
});

test('Compact Preview & Analysis dock panel never leaks into Manufacture, Simulate, Draw, or Render', () => {
  const clearFlags = { hasActiveCommand: false, stepAsk: false, routePanelOpen: false };
  assert.equal(shouldShowCompactPreview('Design', clearFlags), true);
  assert.equal(shouldShowCompactPreview('Assemble', clearFlags), true);
  assert.equal(shouldShowCompactPreview('Simulate', clearFlags), false);
  assert.equal(shouldShowCompactPreview('Manufacture', clearFlags), false);
  assert.equal(shouldShowCompactPreview('Draw', clearFlags), false);
  assert.equal(shouldShowCompactPreview('Render', clearFlags), false);
  assert.equal(shouldShowCompactPreview('Design', { ...clearFlags, hasActiveCommand: true }), false);
  assert.equal(shouldShowCompactPreview('Design', { ...clearFlags, sketching: true }), false);
});

test('3D stage chrome (status bar, view controls, feature history) hides completely in 2D Draw workspace', () => {
  assert.equal(shouldShow3dStageChrome(false), true);
  assert.equal(shouldShow3dStageChrome(true), false);
});
