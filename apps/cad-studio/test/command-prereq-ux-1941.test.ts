import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { commands, type Ctx } from '@barocss/cad-model/app';
import {
  classifyCommandPrereq,
  cleanPrereqReason,
  formatSelectionContext,
  summarizeCommandHint,
} from '../src/app/commandPrereq.ts';
import { ribbonShortLabel } from '../src/app/designRibbonDomains.ts';
import { launchStudioCommand } from '../src/app/studioCommandLaunch.ts';
import type { StudioNotice } from '../src/app/studioNotice.ts';
import { ModelTools } from '../src/ui/ModelTools.tsx';

function makeStarterCtx() {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [] } };
  return { doc, ev, ctx };
}

test('#1941 classifyCommandPrereq covers all unavailable commands with clean reason, badge, and pill', () => {
  const { ctx } = makeStarterCtx();
  let checkedUnavailable = 0;
  for (const cmd of commands) {
    const avail = cmd.available(ctx);
    if (avail.ok) continue;
    checkedUnavailable++;
    const prereq = classifyCommandPrereq(avail.reason);
    assert.ok(prereq.badge.length >= 2 && prereq.badge.length <= 5, `${cmd.id}: bad badge "${prereq.badge}"`);
    assert.match(prereq.pill, /^Requires: /, `${cmd.id}: pill should start with "Requires: "`);
    assert.ok(!/^\[[A-Z0-9_]+\]/.test(prereq.reason), `${cmd.id}: raw tag leaked in "${prereq.reason}"`);
    assert.ok(['sketch', 'library', 'pick'].includes(prereq.action), `${cmd.id}: invalid action ${prereq.action}`);
  }
  assert.ok(checkedUnavailable >= 50, `expected >= 50 unavailable commands on empty selection, got ${checkedUnavailable}`);

  // Specific high-signal classifications
  assert.equal(cleanPrereqReason('[VALUE] Thicken: pick a surface first.'), 'Pick a surface first.');
  assert.equal(classifyCommandPrereq('Pick a flat face or a finished sketch first.').badge, 'Sk/F');
  assert.equal(classifyCommandPrereq('Pick a flat face or a finished sketch first.').action, 'sketch');
  assert.equal(classifyCommandPrereq('Load a bearing table in the Library panel first.').badge, 'Lib');
  assert.equal(classifyCommandPrereq('Load a bearing table in the Library panel first.').action, 'library');
  assert.equal(classifyCommandPrereq('Add another body so there are two bodies to combine.').badge, '2+B');
  assert.equal(classifyCommandPrereq('Pick an edge to chamfer.').badge, 'Edge');
  assert.equal(classifyCommandPrereq('Select a closed loop of 2 or more edges (or a face loop) to patch.').badge, 'Loop');
  assert.equal(classifyCommandPrereq('Select a sheet body to trim (optionally plus a cutting body).').badge, 'Surf');
  assert.equal(classifyCommandPrereq('Select an open sheet body or its boundary edges.').badge, 'Surf');
  assert.equal(classifyCommandPrereq('Select edges on a solid body: open surfaces cannot be chamfered (use Thicken first).').badge, 'Solid');
  assert.equal(classifyCommandPrereq('Select edges on a solid body: open surfaces cannot be chamfered (use Thicken first).').pill, 'Requires: Solid body');
  assert.equal(classifyCommandPrereq('Select a solid or mesh body to split: use Trim for open surfaces.').badge, 'Solid');
  assert.equal(classifyCommandPrereq('Select the flat face where the hole goes in.').badge, 'Flat');
  assert.equal(classifyCommandPrereq('Select one planar face to place the snap groove on.').badge, 'Flat');
  assert.equal(classifyCommandPrereq('Select one planar face to place the snap groove on.').pill, 'Requires: Flat face');
  const connectorCmd = commands.find(c => c.id === 'connector');
  assert.ok(connectorCmd);
  assert.equal(ribbonShortLabel(connectorCmd), 'Connector');
  assert.equal(summarizeCommandHint('Rounds edges. Not validated for manufacturing.'), 'Rounds edges.');
});

test('#1941 formatSelectionContext summarizes empty and active selections accurately', () => {
  const empty = formatSelectionContext({ faces: [], edges: [], bodies: [] }, 6, 16);
  assert.equal(empty.active, false);
  assert.equal(empty.label, 'No selection · 6/16 ready');

  const faceSel = formatSelectionContext(
    { faces: [{ body: 0, face: 0 }], edges: [], bodies: [] },
    11,
    16,
  );
  assert.equal(faceSel.active, true);
  assert.equal(faceSel.label, '1 face · 11/16 ready');

  const multiSel = formatSelectionContext(
    { faces: [{ body: 0, face: 0 }], edges: [{ body: 0, edge: 1 }, { body: 0, edge: 2 }], bodies: [] },
    13,
    16,
  );
  assert.equal(multiSel.active, true);
  assert.equal(multiSel.label, '1 face, 2 edges · 13/16 ready');
});

test('#1941 ModelTools renders selection context chip, micro-badges on dimmed tiles, and unlocks badges on face selection', () => {
  const { ctx } = makeStarterCtx();

  const renderRibbon = (c: Ctx) => renderToStaticMarkup(
    createElement(ModelTools, {
      workspace: 'Design',
      sketch: null,
      setSketch: () => {},
      clearSketchProfile: () => {},
      sketchWorkspace: { request: () => {}, rememberFocus: () => {} },
      command: {
        ctx: c,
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
    }),
  );

  const emptyHtml = renderRibbon(ctx);
  assert.match(emptyHtml, /ribbon-selection-chip/);
  assert.match(emptyHtml, /No selection · \d+\/\d+ ready/);
  assert.match(emptyHtml, /ribbon-prereq-badge/);
  assert.match(emptyHtml, /data-tip-prereq="Requires: /);
  assert.match(emptyHtml, /data-tip-cta="/);

  const emptyBadgeCount = (emptyHtml.match(/ribbon-prereq-badge/g) ?? []).length;
  assert.ok(emptyBadgeCount >= 6, `expected >= 6 prerequisite badges on empty Solid selection, got ${emptyBadgeCount}`);

  // Select face 0 of starter box -> selection chip becomes active & face-requiring tools unlock
  const faceCtx: Ctx = { ...ctx, selection: { faces: [{ body: 0, face: 0 }], edges: [], bodies: [] } };
  const faceHtml = renderRibbon(faceCtx);
  assert.match(faceHtml, /ribbon-selection-chip active/);
  assert.match(faceHtml, /1 face · \d+\/\d+ ready/);
  const faceBadgeCount = (faceHtml.match(/ribbon-prereq-badge/g) ?? []).length;
  assert.ok(
    faceBadgeCount < emptyBadgeCount,
    `expected fewer prerequisite badges after selecting a face (${faceBadgeCount} < ${emptyBadgeCount})`,
  );
});

test('#1941 launchStudioCommand attaches 1-click Start Sketch / Open Library actions and Pick-to-Start inputPick', () => {
  const { doc, ev, ctx } = makeStarterCtx();
  const notices: StudioNotice[] = [];
  let sketchClicked = 0;
  let libraryClicked = 0;

  const runUnavailable = (cmdId: string) => {
    const cmd = commands.find(c => c.id === cmdId);
    assert.ok(cmd, `command ${cmdId} must exist`);
    const ok = launchStudioCommand(cmd, undefined, {
      model: {
        doc,
        evaluated: doc,
        ctx,
        selection: ctx.selection,
        bodies: ev.bodies,
        unavailable: false,
        fresh: true,
        busy: false,
        nativeVertexReady: true,
        hasPlacedSelection: false,
      },
      owner: {
        begin: () => 1,
        canChangeDocument: () => true,
        canUseEarlierCut: () => true,
        cutIntent: () => null,
        canStartLinkedInset: () => true,
      },
      view: {
        closePalette: () => {},
        closeWorkspaceDrafts: () => {},
        notice: m => notices.push(m),
        clearInputNotice: () => {},
        onStartSketch: () => { sketchClicked++; },
        onOpenLibrary: () => { libraryClicked++; },
      },
      entry: {
        derived: () => { throw new Error('unused'); },
        switchHeldCage: () => false,
        sketch: () => {},
        sketch3D: () => {},
        steps: () => {},
        cut: () => {},
        interference: () => {},
        cage: () => {},
        measureReady: () => false,
        measure: () => {},
        immediate: () => {},
        feature: () => { throw new Error('unused'); },
        select: () => {},
        activate: () => {},
      },
    });
    assert.equal(ok, false);
    return notices[notices.length - 1];
  };

  // 1. Sketch-requiring command -> 1-click Start Sketch
  const plateNotice = runUnavailable('sheet-plate');
  assert.match(plateNotice.title, /Requires: Sketch/);
  assert.equal(plateNotice.action?.label, 'Start Sketch');
  assert.equal(plateNotice.inputPick?.id, 'sheet-plate');
  plateNotice.action?.run();
  assert.equal(sketchClicked, 1);

  // 2. Library-requiring command -> 1-click Open Library
  const bearingNotice = runUnavailable('bearing');
  assert.match(bearingNotice.title, /Requires: Library table/);
  assert.equal(bearingNotice.action?.label, 'Open Library');
  bearingNotice.action?.run();
  assert.equal(libraryClicked, 1);

  // 3. Pick-requiring command -> Pick-to-Start notice with inputPick & auto-start copy
  const shellNotice = runUnavailable('shell');
  assert.match(shellNotice.title, /Requires: Face/);
  assert.match(shellNotice.hint, /Select it in the viewport to start automatically\./);
  assert.equal(shellNotice.inputPick?.id, 'shell');
  assert.equal(shellNotice.action, undefined);
});
