import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { awaitingCenterTarget, awaitingSnapTarget, commands, type Ctx, type Selection } from '@barocss/cad-model/app';
import { emptyDoc, rectanglePart, withNode, withSectionViews, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { contextualActionChips } from '../src/app/modelRail';
import { commandLaunchContext } from '../src/app/commandLaunchContext';
import { launchStudioCommand } from '../src/app/studioCommandLaunch';
import { commandApplyReadiness } from '../src/state/commandApply';
import {
  composeActiveSectionViews,
  createNamedSectionView,
  editSectionViewPlane,
  formatSectionViewSummary,
} from '../src/app/namedSectionViews';
import type { NamedSectionViewsController } from '../src/state/useNamedSectionViews';
import { NamedSectionViews } from '../src/ui/NamedSectionViews';
import { OutlinerSectionViews } from '../src/ui/OutlinerSectionViews';

const emptySel: Selection = { faces: [], edges: [], bodies: [] };
const boxCmd = commands.find(c => c.id === 'box')!;
const centerCmd = commands.find(c => c.id === 'center-between-faces')!;
const snapCmd = commands.find(c => c.id === 'snap-move')!;

test('Studio contextual chips, launch context, and apply readiness support center-between-faces and multi-target snap copy', () => {
  let doc = boxCmd.build!({ doc: emptyDoc(), bodies: [], selection: emptySel }, { w: 80, d: 40, h: 30, x: 0, y: 0, z: 0 });
  doc = boxCmd.build!({ doc, bodies: [], selection: emptySel }, { w: 50, d: 44, h: 24, x: 15, y: -2, z: 10 });
  doc = withNode(doc, { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } });
  doc = boxCmd.build!({ doc, bodies: [], selection: emptySel }, { w: 12, d: 12, h: 10, x: 5, y: 5, z: 12 });
  const evalRes = evaluateDoc(doc, 1);
  assert.ok(evalRes.ok);
  const bodies = evalRes.bodies;
  const leftWall = bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[0] - 1) < 1e-6 && Math.abs(f.centroid[0] - 15) < 1e-4);
  const rightWall = bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[0] + 1) < 1e-6 && Math.abs(f.centroid[0] - 65) < 1e-4);
  assert.ok(leftWall >= 0 && rightWall >= 0);

  // Two opposing faces on one housing + target body 1 -> Center Between Faces chip
  const centerCtx: Ctx = {
    doc,
    bodies,
    selection: { faces: [{ body: 0, face: leftWall }, { body: 0, face: rightWall }], edges: [], bodies: [1] },
  };
  assert.deepEqual(contextualActionChips(centerCtx, true).map(c => c.command.id), ['center-between-faces']);

  // Single body + missing faces -> awaitingCenterTarget blocks Apply until both faces are picked
  const incompleteValues = centerCmd.defaults!({ doc, bodies, selection: { faces: [], edges: [], bodies: [1] } });
  assert.equal(awaitingCenterTarget(incompleteValues), true);
  assert.equal(commandApplyReadiness(
    { cmd: centerCmd, ctx: { doc, bodies, selection: { faces: [], edges: [], bodies: [1] } }, values: incompleteValues, preview: 'ok' },
    { commandDoc: doc, modelCurrent: true, bearingRootCurrent: true, canChangeDocument: () => true },
  ).kind, 'blocked');

  const readyValues = centerCmd.defaults!(centerCtx);
  assert.equal(awaitingCenterTarget(readyValues), false);
  assert.equal(commandApplyReadiness(
    { cmd: centerCmd, ctx: centerCtx, values: readyValues, preview: 'ok' },
    { commandDoc: doc, modelCurrent: true, bearingRootCurrent: true, canChangeDocument: () => true },
  ).kind, 'ready');

  // Placed instance launch context carries authored instances for center-between-faces
  const instDoc: StudioDoc = {
    ...doc,
    instances: [{ id: 'p1', name: 'Pin', doc: rectanglePart(6, 6, 6), position: [10, 10, 10], rotation: [0, 0, 0] }],
  };
  const launchedCtx = commandLaunchContext({
    command: centerCmd,
    ctx: { doc, bodies, selection: emptySel, instanceSelection: ['p1'] },
    doc: instDoc,
    shownDoc: instDoc,
    selection: emptySel,
    hasDirectSelection: false,
    nativePlaneReady: true,
    snapStep: 1,
  });
  assert.equal(launchedCtx.doc.instances?.length, 1);

  // Multi-target vertex selection offers "Snap Copy" chip and readies Apply
  const multiSnapCtx: Ctx = {
    doc,
    bodies,
    selection: {
      faces: [],
      edges: [],
      bodies: [],
      vertices: [
        { body: 1, at: [5, 5, 12] },
        { body: 0, at: [0, 0, 30] },
        { body: 0, at: [80, 40, 30] },
      ],
    },
  };
  const chips = contextualActionChips(multiSnapCtx, true);
  assert.equal(chips[0]?.command.id, 'snap-move');
  assert.equal(chips[0]?.label, 'Snap Copy');
  const snapVals = snapCmd.defaults!(multiSnapCtx);
  assert.equal(snapVals.mode, 'copy');
  assert.equal(awaitingSnapTarget(snapVals), false);
});

test('launchStudioCommand executes smart selection commands (Edge Loop, Boundary Edges, Invert Selection)', () => {
  let doc = rectanglePart(30, 20, 10);
  doc = boxCmd.build!({ doc, bodies: [], selection: emptySel }, { w: 10, d: 10, h: 10, x: 50, y: 0, z: 0 });
  const evalRes = evaluateDoc(doc, 1);
  assert.ok(evalRes.ok);
  const bodies = evalRes.bodies;
  const ctx: Ctx = { doc, bodies, selection: { faces: [], edges: [{ body: 0, edge: 0 }], bodies: [] } };

  let capturedSelection: Selection = emptySel;
  let capturedInstances: string[] | undefined;
  let closedPalette = false;

  const loopCmd = commands.find(c => c.id === 'select-edge-loop')!;
  const boundaryCmd = commands.find(c => c.id === 'select-boundary-edges')!;
  const invertCmd = commands.find(c => c.id === 'invert-selection')!;
  assert.equal(loopCmd.shortcut, 'L');
  assert.equal(boundaryCmd.shortcut, 'Shift B');
  assert.equal(invertCmd.shortcut, 'Shift I');

  const launch = (cmd: typeof loopCmd, launchCtx: Ctx) => launchStudioCommand(cmd, undefined, {
    model: {
      doc, evaluated: doc, ctx: launchCtx, selection: launchCtx.selection, bodies,
      unavailable: false, fresh: true, busy: false, nativeVertexReady: true, hasPlacedSelection: false,
    },
    owner: {
      begin: () => 1,
      canChangeDocument: () => true,
      canUseEarlierCut: () => false,
      cutIntent: () => ({ doc, selection: launchCtx.selection, index: 0 }),
      canStartLinkedInset: () => false,
    },
    view: {
      closePalette: () => { closedPalette = true; },
      closeWorkspaceDrafts: () => {},
      notice: msg => assert.fail(`Unexpected notice: ${msg.title} — ${msg.hint}`),
      clearInputNotice: () => {},
    },
    entry: {
      derived: () => ({} as never),
      switchHeldCage: () => false,
      sketch: () => {},
      sketch3D: () => {},
      steps: () => {},
      cut: () => {},
      interference: () => {},
      cage: () => {},
      measureReady: () => true,
      measure: () => {},
      immediate: () => {},
      feature: () => ({} as never),
      select: (sel, instSel) => { capturedSelection = sel; capturedInstances = instSel; },
      activate: () => {},
    },
  });

  launch(loopCmd, ctx);
  assert.equal(closedPalette, true);
  assert.equal(capturedSelection.edges.length, 4);

  const faceCtx: Ctx = { doc, bodies, selection: { faces: [{ body: 0, face: 0 }], edges: [], bodies: [] } };
  launch(boundaryCmd, faceCtx);
  assert.equal(capturedSelection.edges.length, 4);

  const bodyCtx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [0] } };
  launch(invertCmd, bodyCtx);
  assert.deepEqual(capturedSelection.bodies, [1]);
  assert.equal(capturedInstances, undefined);
});

test('Named Section Views compose active cuts, edit planes/names, and render cleanly in Outliner and Inspector', () => {
  const box = { min: [0, 0, 0] as [number, number, number], max: [40, 20, 10] as [number, number, number] };
  const s1 = createNamedSectionView([], 'Mid X', { axis: 'x', box, activate: true, showHatch: true })!;
  const s2 = createNamedSectionView([s1], 'Mid Z', { axis: 'z', box, activate: true, showHatch: false })!;
  assert.equal(s1.id, 'section-1');
  assert.equal(s2.id, 'section-2');
  assert.equal(formatSectionViewSummary(s1), 'X ≥ 20');

  // Combining two toggled-on single-plane views merges both planes cleanly into `planes` mode
  const combined = composeActiveSectionViews([s1, s2]);
  assert.equal(combined.section?.mode, 'planes');
  assert.equal(combined.section?.planes.length, 2);
  assert.equal(combined.showHatch, true);

  // Editing plane position, flipping side, and toggling off
  const edited = editSectionViewPlane(s1, { at: 25, flip: true, name: 'Offset X cut' }, box)!;
  assert.equal(edited.name, 'Offset X cut');
  assert.equal(edited.planes[0].normal[0], -1);
  assert.equal(edited.planes[0].offset, -25);

  const singleOnly = composeActiveSectionViews([{ ...edited, active: false }, s2]);
  assert.equal(singleOnly.section?.mode, 'plane');
  assert.equal(singleOnly.section?.planes[0].axis, 'z');

  // Outliner + Inspector SSR rendering & concise tooltips
  const controller: NamedSectionViewsController = {
    views: [edited, s2],
    activeIds: ['section-2'],
    hasLiveSection: true,
    canCreate: true,
    disabledReason: undefined,
    save: () => true,
    toggle: () => true,
    activate: () => true,
    deactivateAll: () => true,
    rename: () => true,
    updateFromCurrent: () => true,
    editPlane: () => true,
    remove: () => true,
  };
  const outlinerHtml = renderToStaticMarkup(createElement(OutlinerSectionViews, { sectionViews: controller, locked: false }));
  const inspectorHtml = renderToStaticMarkup(createElement(NamedSectionViews, { sectionViews: controller }));
  assert.match(outlinerHtml, /Section Views/);
  assert.match(outlinerHtml, /Offset X cut/);
  assert.match(outlinerHtml, /Mid Z/);
  assert.match(inspectorHtml, /SECTION VIEWS/);
  assert.match(inspectorHtml, /Toggle inspector section view Offset X cut/);
  assert.match(inspectorHtml, /Activate inspector section view Mid Z/);
  for (const html of [outlinerHtml, inspectorHtml]) {
    for (const match of html.matchAll(/(?:title|data-tip-desc)="([^"]*)"/g)) {
      assert.ok(match[1].length <= 60, `Tooltip too long (${match[1].length}): ${match[1]}`);
    }
  }
  const savedDoc = withSectionViews(rectanglePart(40, 20, 10), [edited, s2]);
  assert.equal(savedDoc.sectionViews?.length, 2);
});
