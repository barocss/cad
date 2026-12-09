import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc } from '@barocss/cad-model/doc';
import { classifyCommandPrereq } from '../src/app/commandPrereq.ts';
import { resolveInspectorSurface, type InspectorSurfaceInput } from '../src/app/workspaceIa.ts';
import { ModelTools } from '../src/ui/ModelTools.tsx';
import { ExplodeButton } from '../src/ui/ExplodeButton.tsx';
import { createValueStore } from '../src/state/valueStore.ts';

const baseSurface: InspectorSurfaceInput = {
  workspace: 'Assemble',
  hasActiveCommand: false,
  stepAsk: false,
  routePanelOpen: false,
  hasInsetReview: false,
  hasMidpointReview: false,
  sketching: false,
  bomOpen: false,
  rebuildOpen: false,
  variantsOpen: false,
  libraryOpen: false,
  hasMeasurement: false,
  hasCutDraft: false,
  cageActive: false,
  skeletonActive: false,
  hasBridgeActive: false,
  hasDirectFillActive: false,
  hasDirectSelection: false,
  hasInterference: false,
  stepsShown: false,
  hasNestedPart: false,
  instanceSelectionCount: 0,
  hasAssemblyDraft: false,
  roboticsPackActive: false,
  hasJointTree: false,
  clearanceActive: false,
};

test('#1985 Assemble Joints resolves to robot surface even when hasJointTree is false (so empty-state card renders)', () => {
  assert.equal(resolveInspectorSurface({ ...baseSurface, roboticsPackActive: true, hasJointTree: false }), 'robot');
  // In Design workspace, keep existing behavior (do not hijack inspector when there is no joint tree).
  assert.equal(resolveInspectorSurface({ ...baseSurface, workspace: 'Design', roboticsPackActive: true, hasJointTree: false }), 'selection');
});

test('#1985 AssembleCommandRail includes aria-label and data-tip on Steps, Clearance, BOM, and All tools', () => {
  const html = renderToStaticMarkup(createElement(ModelTools, {
    workspace: 'Assemble',
    command: {
      ctx: { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } },
      current: true,
      activeId: null,
      startTool: () => {},
      toolDragStart: () => {},
      toolDragEnd: () => {},
    },
    panels: {
      bomOpen: false,
      setBomOpen: () => {},
      rebuildOpen: false,
      setRebuildOpen: () => {},
      variantsOpen: false,
      setVariantsOpen: () => {},
    },
    domainPacks: {
      active: new Set(),
      toggle: () => {},
    },
    assembleActions: {
      stepsActive: true,
      openSteps: () => {},
      clearanceActive: false,
      toggleClearance: () => {},
    },
    openPalette: () => {},
  }));

  assert.match(html, /aria-label="Assembly steps"/);
  assert.match(html, /data-tip="Assembly steps"/);
  assert.match(html, /aria-label="Clearance preview"/);
  assert.match(html, /data-tip="Clearance"/);
  assert.match(html, /aria-label="Bill of materials"/);
  assert.match(html, /data-tip="Bill of materials"/);
  assert.match(html, /aria-label="Command palette"[^>]*data-tip="Command palette"/);
});

test('#1985 commandPrereq classifies Assembly cut as Placed part and Distribute as 3+ Bodies', () => {
  const cut = classifyCommandPrereq('Assembly cut needs placed parts: add a part to the assembly first.');
  assert.equal(cut.badge, 'Part');
  assert.equal(cut.pill, 'Requires: Placed part');

  const dist = classifyCommandPrereq('Select three or more bodies or placed parts to distribute.');
  assert.equal(dist.badge, '3+');
  assert.equal(dist.pill, 'Requires: 3+ Bodies');
});

test('#1985 ExplodeButton stays compact and workspace-ia reserves 292px for corner-left', () => {
  const store = createValueStore(0.65);
  const html = renderToStaticMarkup(createElement(ExplodeButton, { store }));
  assert.match(html, /Explode ×0\.65/);
  assert.match(html, /65%/);
  assert.match(html, /w-10/);

  const css = readFileSync(resolve(process.cwd(), 'src/ui/workspace-ia.css'), 'utf8');
  assert.match(css, /\.studio\.ia-3panel\s+\.corner-right\s*\{[^}]*calc\(100%\s*-\s*292px/);
});

test('#2036 Library panel takes priority over workspace-default panels in Manufacture, Simulate, and Render', () => {
  for (const workspace of ['Manufacture', 'Simulate', 'Render'] as const) {
    assert.equal(resolveInspectorSurface({ ...baseSurface, workspace, libraryOpen: true }), 'library');
  }
  assert.equal(resolveInspectorSurface({ ...baseSurface, workspace: 'Manufacture', libraryOpen: false }), 'manufacture');
  assert.equal(resolveInspectorSurface({ ...baseSurface, workspace: 'Simulate', libraryOpen: false }), 'simulate');
  assert.equal(resolveInspectorSurface({ ...baseSurface, workspace: 'Render', libraryOpen: false }), 'render');
});
