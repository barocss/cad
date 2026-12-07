import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Ctx, Selection } from '@barocss/cad-model/app';
import { emptyDoc, rectanglePart, starterDoc, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { contextualActionChips, contextualModelCommand, DESIGN_QUICK_COMMANDS } from '../src/app/modelRail';
import {
  applyQuickFitOverrides,
  buildQuickFitShareUrl,
  cableAdapterDoc,
  parseQuickFitUrl,
  QUICK_FIT_PRESETS,
} from '../src/app/quickFitMode';
import {
  detectDocumentDomainPacks,
  DOMAIN_PACKS,
  domainPackForCommand,
  LEFT_PANEL_TABS,
  MANUFACTURE_TABS,
  normalizeWorkspaceMode,
  resolveActiveDomainPacks,
  resolveInspectorSurface,
  STUDIO_WORKSPACES,
  type InspectorSurfaceInput,
} from '../src/app/workspaceIa';
import { createStudioStore } from '../src/state/store';

const studioRoot = resolve(import.meta.dirname, '..');
const { build } = createRequire(join(studioRoot, 'package.json'))('esbuild') as typeof import('esbuild');

// Bundle UI components with samples stubbed (samples.ts uses Vite's import.meta.glob) so SSR assertions run under Node.
const uiRenderers = await (async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'workspace-ia-934-ui-'));
  const outfile = join(outDir, 'bundle.mjs');
  try {
    await build({
      stdin: {
        contents: `
          import { createElement } from 'react';
          import { renderToStaticMarkup } from 'react-dom/server.edge';
          import { StudioTopBar } from './src/ui/StudioTopBar.tsx';
          import { LeftNavigationPanel } from './src/ui/LeftNavigationPanel.tsx';
          import { ManufactureWorkspacePanel } from './src/ui/ManufactureWorkspacePanel.tsx';
          import { QuickFitModeView } from './src/ui/QuickFitModeView.tsx';
          export const renderTopBar = (props) => renderToStaticMarkup(createElement(StudioTopBar, props));
          export const renderLeftNav = (props) => renderToStaticMarkup(createElement(LeftNavigationPanel, props));
          export const renderManufacture = (props) => renderToStaticMarkup(createElement(ManufactureWorkspacePanel, props));
          export const renderQuickFit = (props) => renderToStaticMarkup(createElement(QuickFitModeView, props));
        `,
        resolveDir: studioRoot,
        loader: 'tsx',
      },
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      logLevel: 'silent',
      alias: { '@': join(studioRoot, 'src') },
      plugins: [
        {
          name: 'stub-samples-and-css',
          setup(b) {
            b.onResolve({ filter: /\.css$/ }, args => ({ path: args.path, namespace: 'empty-css' }));
            b.onLoad({ filter: /.*/, namespace: 'empty-css' }, () => ({ contents: '', loader: 'js' }));
            b.onResolve({ filter: /\/samples(?:\.ts)?$/ }, args => ({ path: args.path, namespace: 'stub-samples' }));
            b.onLoad({ filter: /.*/, namespace: 'stub-samples' }, () => ({
              contents: 'export const SAMPLES = []; export const ROBOT_SAMPLES = []; export const robotSampleFile = () => null;',
              loader: 'js',
            }));
          },
        },
      ],
    });
    return await import(pathToFileURL(outfile).href) as {
      renderTopBar(props: unknown): string;
      renderLeftNav(props: unknown): string;
      renderManufacture(props: unknown): string;
      renderQuickFit(props: unknown): string;
    };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
})();

test('6 task-intent workspaces exclude Sketch as a sibling and normalize legacy modes', () => {
  assert.deepEqual(
    STUDIO_WORKSPACES.map(w => w.id),
    ['Design', 'Assemble', 'Draw', 'Manufacture', 'Simulate', 'Render'],
  );
  assert.equal(normalizeWorkspaceMode('Model'), 'Design');
  assert.equal(normalizeWorkspaceMode('Drawing'), 'Draw');
  assert.equal(normalizeWorkspaceMode('Manufacture'), 'Manufacture');
  assert.equal(normalizeWorkspaceMode('Simulate'), 'Simulate');
  assert.equal(normalizeWorkspaceMode('Assemble'), 'Assemble');
  assert.equal(normalizeWorkspaceMode('Render'), 'Render');
});

test('StudioTopBar renders 5 workspaces and contextual Sketch focus banner inside Design', () => {
  const baseProps = {
    file: {
      name: 'Bracket',
      dirty: false,
      rename() {},
      newPart() {},
      async open() {},
      save() {},
      async insertPart() {},
    },
    history: {
      undo: { text: 'Undo', disabled: true },
      redo: { text: 'Redo', disabled: true },
      replay() {},
    },
    panels: {
      chat: { open: false, toggle() {} },
      library: { open: false, toggle() {} },
      parameters: { open: false, toggle() {} },
      versions: { open: false, toggle() {} },
      quickFit: { active: false, enter() {} },
    },
    template: { doc: emptyDoc(), onTemplate() {}, onNotice() {} },
    exchange: {
      stl() {},
      async threeMf() {},
      async step() {},
      editableCopy: { async run() {}, disabled: false },
    },
  };

  const designHtml = uiRenderers.renderTopBar({
    ...baseProps,
    workspace: {
      active: 'Design',
      rendering: false,
      drawing: false,
      sketchButton: null,
      requestMode() {},
      requestSketch() {},
      finishSketch() {},
      finishBlocked: false,
      focus: { remember() {}, take: () => null, dialog: null },
    },
  });

  for (const ws of ['Design', 'Assemble', 'Draw', 'Manufacture', 'Simulate', 'Render']) {
    assert.match(designHtml, new RegExp(`data-workspace-btn="${ws}"`));
  }
  assert.doesNotMatch(designHtml, /data-sketch-focus/);
  assert.match(designHtml, /aria-label="Quick-Fit Configure"/);

  const sketchHtml = uiRenderers.renderTopBar({
    ...baseProps,
    workspace: {
      active: 'Design',
      sketchPlane: 'XY',
      rendering: false,
      drawing: false,
      sketchButton: null,
      requestMode() {},
      requestSketch() {},
      finishSketch() {},
      cancelSketch() {},
      finishBlocked: false,
      focus: { remember() {}, take: () => null, dialog: null },
    },
  });

  assert.match(sketchHtml, /data-sketch-focus/);
  assert.match(sketchHtml, /Sketch · XY/);
  assert.match(sketchHtml, /aria-label="Exit sketch"/);
});

test('3-panel LeftNavigationPanel supports Tree, Specs, and Versions tabs and collapsed strip', () => {
  assert.deepEqual(LEFT_PANEL_TABS.map(t => t.id), ['tree', 'specs', 'versions']);

  const collapsedHtml = uiRenderers.renderLeftNav({
    open: false,
    tab: 'tree',
    onToggle() {},
    onSelectTab() {},
    treeContent: 'TREE_BODY',
    specsContent: 'SPECS_BODY',
    versionsContent: 'VERSIONS_BODY',
  });
  assert.match(collapsedHtml, /data-left-panel="collapsed"/);
  assert.doesNotMatch(collapsedHtml, /TREE_BODY/);

  const specsHtml = uiRenderers.renderLeftNav({
    open: true,
    tab: 'specs',
    badges: { tree: 2, specs: 4 },
    onToggle() {},
    onSelectTab() {},
    treeContent: 'TREE_BODY',
    specsContent: 'SPECS_BODY',
    versionsContent: 'VERSIONS_BODY',
  });
  assert.match(specsHtml, /data-left-panel="open"/);
  assert.match(specsHtml, /data-left-tab="specs"/);
  assert.match(specsHtml, /SPECS_BODY/);
  assert.doesNotMatch(specsHtml, /TREE_BODY/);
  assert.doesNotMatch(specsHtml, /VERSIONS_BODY/);

  const versionsHtml = uiRenderers.renderLeftNav({
    open: true,
    tab: 'versions',
    onToggle() {},
    onSelectTab() {},
    treeContent: 'TREE_BODY',
    specsContent: 'SPECS_BODY',
    versionsContent: 'VERSIONS_BODY',
  });
  assert.match(versionsHtml, /VERSIONS_BODY/);
  assert.doesNotMatch(versionsHtml, /SPECS_BODY/);
});

test('resolveInspectorSurface enforces single-purpose contextual inspector without stacked scroll walls', () => {
  const base: InspectorSurfaceInput = {
    workspace: 'Design',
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

  assert.equal(resolveInspectorSurface(base), 'selection');
  assert.equal(resolveInspectorSurface({ ...base, hasActiveCommand: true, bomOpen: true }), 'command-hud');
  assert.equal(resolveInspectorSurface({ ...base, workspace: 'Manufacture' }), 'manufacture');
  assert.equal(resolveInspectorSurface({ ...base, workspace: 'Render' }), 'render');
  assert.equal(resolveInspectorSurface({ ...base, sketching: true }), 'sketch');
  assert.equal(resolveInspectorSurface({ ...base, workspace: 'Assemble', clearanceActive: true }), 'clearance');
  // Robot inspector stays hidden unless Robotics Domain Pack is active.
  assert.equal(resolveInspectorSurface({ ...base, hasJointTree: true, roboticsPackActive: false }), 'selection');
  assert.equal(resolveInspectorSurface({ ...base, hasJointTree: true, roboticsPackActive: true }), 'robot');
});

test('ManufactureWorkspacePanel consolidates 6 disciplines and badges CAM as Beta Preview · Not for Production', () => {
  assert.deepEqual(MANUFACTURE_TABS.map(t => t.id), ['print', 'sheet', 'frame', 'mould', 'cam', 'cost']);
  const doc = rectanglePart(40, 24, 12);
  const res = evaluateDoc(doc, 0);
  assert.ok(res.ok);
  const ctx: Ctx = { doc, bodies: res.bodies, selection: { faces: [], edges: [], bodies: [] } };

  const camHtml = uiRenderers.renderManufacture({
    tab: 'cam',
    onTab() {},
    doc,
    bodies: res.bodies,
    ctx,
    onStartCommand() {},
    print: {
      options: { layer: 0, printed: false, supports: false },
      onOptions() {},
      onDirection() {},
      state: { stage: 'idle', count: 0, display: null, error: null },
    },
    cam: {
      options: { setup: 0, progress: 0, cellPitch: 0.5 },
      onOptions() {},
      state: { stage: 'idle', count: 0, display: null, package: null, error: null },
    },
    exports: { threeMf() {}, stl() {} },
    sheet: { hasSheetBody: false, openFlatPattern() {} },
    frame: { hasFrameBody: false, openCutList() {} },
    mould: { mapKind: null, hasPull: false, onMapKind() {} },
  });

  assert.match(camHtml, /Beta Preview · Not for Production/);
  assert.match(camHtml, /Print/);
  assert.match(camHtml, /Sheet/);
  assert.match(camHtml, /Frame/);
  assert.match(camHtml, /Mould/);
  assert.match(camHtml, /CAM/);
});

test('Design quick rail exposes 6 essential commands and expands contextual chips for face, edge, and 2-body picks', () => {
  assert.equal(DESIGN_QUICK_COMMANDS.length, 6);
  assert.deepEqual(
    DESIGN_QUICK_COMMANDS.map(c => c.id),
    ['sketch', 'extrude', 'revolve', 'hole', 'fillet', 'union'],
  );

  // Build two bodies to verify face, edge, and 2-body contextual chips.
  const twoBodiesDoc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { kind: 'extrude', sketch: 0, height: 10 },
      { kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [30, 20] },
      { kind: 'extrude', sketch: 2, height: 10 },
    ],
  };
  const evaluated = evaluateDoc(twoBodiesDoc, 0);
  assert.ok(evaluated.ok);
  assert.equal(evaluated.bodies.length, 2);

  const empty: Selection = { faces: [], edges: [], bodies: [] };
  const topFace = evaluated.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topFace >= 0);

  const faceCtx: Ctx = { doc: twoBodiesDoc, bodies: evaluated.bodies, selection: { ...empty, faces: [{ body: 0, face: topFace }] } };
  const faceChips = contextualActionChips(faceCtx, true).map(c => c.command.id);
  assert.ok(faceChips.includes('sketch'));
  assert.ok(faceChips.includes('hole'));
  assert.equal(contextualModelCommand(faceCtx, true)?.id, 'hole');

  const edgeCtx: Ctx = { doc: twoBodiesDoc, bodies: evaluated.bodies, selection: { ...empty, edges: [{ body: 0, edge: 0 }] } };
  const edgeChips = contextualActionChips(edgeCtx, true).map(c => c.command.id);
  assert.deepEqual(edgeChips, ['fillet', 'chamfer', 'measure']);

  const twoBodyCtx: Ctx = { doc: twoBodiesDoc, bodies: evaluated.bodies, selection: { ...empty, bodies: [0, 1] } };
  const twoBodyChips = contextualActionChips(twoBodyCtx, true).map(c => c.command.id);
  assert.deepEqual(twoBodyChips, ['union', 'difference', 'intersect', 'align', 'interference']);

  const threeBodiesDoc: StudioDoc = {
    ...twoBodiesDoc,
    nodes: [
      ...twoBodiesDoc.nodes,
      { kind: 'sketch', profile: 'rectangle', min: [60, 0], max: [75, 10] },
      { kind: 'extrude', sketch: 4, height: 8 },
    ],
  };
  const evaluated3 = evaluateDoc(threeBodiesDoc, 2);
  assert.equal(evaluated3.ok, true);
  if (!evaluated3.ok) return;
  const threeBodyCtx: Ctx = { doc: threeBodiesDoc, bodies: evaluated3.bodies, selection: { ...empty, bodies: [0, 1, 2] } };
  const threeBodyChips = contextualActionChips(threeBodyCtx, true).map(c => c.command.id);
  assert.deepEqual(threeBodyChips, ['align', 'distribute']);
});

test('Domain Packs stay hidden on default parts and auto-activate for robotics, frames, mould, subd, and Cmd+K commands', () => {
  assert.deepEqual(DOMAIN_PACKS.map(p => p.id), ['robotics', 'frames', 'mould', 'subd', 'developer']);
  const plain = starterDoc();
  assert.deepEqual(detectDocumentDomainPacks(plain), []);
  assert.equal(resolveActiveDomainPacks(plain).size, 0);

  // Robotics doc
  const robotDoc: StudioDoc = { ...emptyDoc(), robot: { version: 1, base: 'link0', joints: {} } as StudioDoc['robot'] };
  assert.deepEqual(detectDocumentDomainPacks(robotDoc), ['robotics']);
  assert.deepEqual(detectDocumentDomainPacks(plain, true), ['robotics']);

  // Structural frame doc
  const frameDoc: StudioDoc = { ...emptyDoc(), frames: { version: 1 } };
  assert.deepEqual(detectDocumentDomainPacks(frameDoc), ['frames']);

  // Mould doc
  const mouldDoc: StudioDoc = { ...emptyDoc(), mould: { version: 1, pull: [0, 0, 1] } };
  assert.deepEqual(detectDocumentDomainPacks(mouldDoc), ['mould']);

  // SubD doc
  const subdDoc: StudioDoc = {
    ...emptyDoc(),
    nodes: [{ kind: 'subd', name: 'organic', cage: { positions: [], faces: [] } }],
  };
  assert.deepEqual(detectDocumentDomainPacks(subdDoc), ['subd']);

  // Cmd+K command mapping & manual overrides
  assert.equal(domainPackForCommand('subd-box'), 'subd');
  assert.equal(domainPackForCommand('frame'), 'frames');
  assert.equal(domainPackForCommand('draft'), 'mould');
  assert.equal(domainPackForCommand('extrude'), null);

  const resolved = resolveActiveDomainPacks(subdDoc, {
    invokedPacks: ['frames'],
    manualOverrides: { developer: true, subd: false },
  });
  assert.ok(resolved.has('frames'));
  assert.ok(resolved.has('developer'));
  assert.ok(!resolved.has('subd'));
});

test('Quick-Fit Configure mode parses URL params, evaluates all presets in kernel, and renders configurator view', () => {
  const parsed = parseQuickFitUrl('?mode=quickfit&preset=adapter&p.plate_width=88&p.hole_a_radius=6&p.bad=abc');
  assert.equal(parsed.active, true);
  assert.equal(parsed.preset, 'adapter');
  assert.deepEqual(parsed.paramOverrides, { plate_width: 88, hole_a_radius: 6 });

  const configureParsed = parseQuickFitUrl('?mode=configure');
  assert.equal(configureParsed.active, true);
  assert.equal(configureParsed.preset, null);

  assert.equal(parseQuickFitUrl('').active, false);

  // Every Quick-Fit preset evaluates cleanly to valid solid geometry.
  for (const preset of QUICK_FIT_PRESETS) {
    const built = preset.build();
    const ev = evaluateDoc(built, 0);
    assert.ok(ev.ok, `Quick-Fit preset ${preset.id} failed evaluation`);
    assert.ok(ev.bodies.length > 0, `Quick-Fit preset ${preset.id} produced no bodies`);
  }

  // Override & share URL round-trip
  const adapter = applyQuickFitOverrides(cableAdapterDoc(), { plate_width: 90, unknown_param: 99 });
  assert.equal(adapter.parameters.plate_width, 90);
  assert.equal('unknown_param' in adapter.parameters, false);

  const shareUrl = buildQuickFitShareUrl('https://studio.barocss.dev/', 'adapter', adapter.parameters);
  assert.ok(shareUrl, 'Named preset should produce a share URL');
  const roundTripped = parseQuickFitUrl(new URL(shareUrl).search);
  assert.equal(roundTripped.active, true);
  assert.equal(roundTripped.preset, 'adapter');
  assert.equal(roundTripped.paramOverrides.plate_width, 90);

  // Current/local documents must decline URL sharing instead of emitting preset-less links (#1062).
  assert.equal(buildQuickFitShareUrl('https://studio.barocss.dev/', 'current', adapter.parameters), null);
  assert.equal(buildQuickFitShareUrl('https://studio.barocss.dev/', null, adapter.parameters), null);

  const evAdapter = evaluateDoc(adapter, 0);
  assert.ok(evAdapter.ok);

  const html = uiRenderers.renderQuickFit({
    fileName: 'Cable-Guide-Adapter',
    doc: adapter,
    bodies: evAdapter.bodies,
    fresh: true,
    busy: false,
    preset: 'adapter',
    viewport: 'VIEWPORT_MOCK',
    onSelectPreset() {},
    onChangeParameter() {},
    onApplyConfiguration() {},
    onReset() {},
    onCopyShareLink() {},
    onExportStep() {},
    onExportStl() {},
    onExportThreeMf() {},
    onAskAi() {},
    onExitQuickFit() {},
  });

  assert.match(html, /data-quickfit-mode/);
  assert.match(html, /Quick-Fit/);
  assert.match(html, /plate_width/);
  assert.match(html, /Open Studio/);
  assert.match(html, /STEP/);
  assert.match(html, /3MF/);
  assert.match(html, /STL/);
});

test('StudioStore initializes 5-workspace IA defaults cleanly', () => {
  const store = createStudioStore();
  const view = store.viewport.store.get();
  assert.equal(view.workspace, 'Design');
  assert.equal(view.leftPanelTab, 'tree');
  assert.equal(view.manufactureTab, 'print');
  assert.equal(view.quickFitMode, false);
  assert.equal(view.rendering, false);
  assert.equal(view.drawing, false);
});
