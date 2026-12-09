import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolvePreviewModeForWorkspace,
  shouldAutoExpandDockForInspect,
  shouldAutoExpandDockForWorkspace,
  shouldShow3dStageChrome,
  shouldShowCompactPreview,
  shouldShowContextualActionChips,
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

test('Selection actions bar stays hidden while Section view is active so Section toolbar is never occluded', () => {
  const idleDesign = {
    workspace: 'Design' as const,
    rendering: false,
    drawing: false,
    sketching: false,
    hasActiveCommand: false,
    proposalsGhost: false,
    variantExplorerOpen: false,
    sectionActive: false,
  };
  assert.equal(shouldShowContextualActionChips(idleDesign), true);
  assert.equal(shouldShowContextualActionChips({ ...idleDesign, workspace: 'Assemble' }), true);
  assert.equal(shouldShowContextualActionChips({ ...idleDesign, sectionActive: true }), false);
  assert.equal(shouldShowContextualActionChips({ ...idleDesign, workspace: 'Assemble', sectionActive: true }), false);
  assert.equal(shouldShowContextualActionChips({ ...idleDesign, workspace: 'Simulate' }), false);
  assert.equal(shouldShowContextualActionChips({ ...idleDesign, workspace: 'Render' }), false);
});

test('Entering dedicated inspector workspaces expands a collapsed dock without locking it open', () => {
  assert.equal(shouldAutoExpandDockForWorkspace('Design', 'Render'), true);
  assert.equal(shouldAutoExpandDockForWorkspace('Design', 'Manufacture'), true);
  assert.equal(shouldAutoExpandDockForWorkspace('Design', 'Simulate'), true);
  assert.equal(shouldAutoExpandDockForWorkspace('Render', 'Render'), false);
  assert.equal(shouldAutoExpandDockForWorkspace('Design', 'Assemble'), false);
  assert.equal(shouldAutoExpandDockForWorkspace('Render', 'Design'), false);
});

test('#2128 entering Measure or Interference expands a collapsed dock once without locking it open', () => {
  assert.equal(shouldAutoExpandDockForInspect(false, true), true);
  assert.equal(shouldAutoExpandDockForInspect(true, true), false);
  assert.equal(shouldAutoExpandDockForInspect(true, false), false);
  assert.equal(shouldAutoExpandDockForInspect(false, false), false);
});
