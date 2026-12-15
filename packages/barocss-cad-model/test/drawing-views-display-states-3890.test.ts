import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDxf } from '@barocss/cad';
import { isExplodeTrailEdge, isPhantomOverlayEdge } from '@barocss/cad-projection';
import { emptyDoc, type PartInstance, type StudioDoc } from '../src/doc/types';
import { withIds } from '../src/doc/ids';
import { readDrawingInputs } from '../src/drawing/inputs';
import { evaluateDrawingViewWithState } from '../src/drawing/viewState';
import { buildSheet } from '../src/drawing/sheet';
import { layoutSheet } from '../src/drawing/views';
import { readDrawing } from '../src/drawing/types';
import { checkSheetsInput, forSheet, mergeSheet } from '../src/drawing/sheets';
import { sheetSvg } from '../src/io/svg';
import { sheetPdf } from '../src/io/pdf';
import { sheetDxf, sheetDxfDocument } from '../src/io/dxf';
import { encodeStudioFile, validateSafeSaveSync } from '../src/engine/container';
import { readStudioDoc } from '../src/engine/migrate';
import {
  bindDisplayStateToConfiguration,
  createIsolationStack,
  exitAllIsolation,
  getConfigurationDisplayStates,
  hideInIsolationLayer,
  popIsolationLayer,
  pushIsolationLayer,
  resolveEffectiveDisplayState,
  switchDisplayState,
  upsertAssemblyPosition,
  upsertDisplayState,
  upsertExplodedView,
} from '../src/engine/displayStates';

function boxPartDoc(width = 40, depth = 20, height = 10, paramW = false): StudioDoc {
  const doc = emptyDoc();
  doc.parameters = paramW ? { w: width, d: depth, h: height } : {};
  doc.nodes = [
    {
      id: 'n0',
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: paramW ? [{ expr: 'w' }, { expr: 'd' }] : [width, depth],
    },
    {
      id: 'n1',
      kind: 'extrude',
      sketch: 0,
      height: paramW ? { expr: 'h' } : height,
    },
  ];
  doc.outputs = { b1: { node: 1 } };
  return withIds(doc);
}

function hingeAssemblyDoc(): StudioDoc {
  const base = boxPartDoc(40, 20, 10);
  const leafDoc = boxPartDoc(40, 20, 10);
  const coverDoc = boxPartDoc(20, 20, 6);
  const leafInst: PartInstance = {
    id: 'leaf',
    name: 'Hinge Leaf',
    doc: leafDoc,
    position: [40, 0, 0],
    rotation: [0, 0, 0],
  };
  const coverInst: PartInstance = {
    id: 'cover',
    name: 'Top Cover',
    doc: coverDoc,
    position: [10, 0, 10],
    rotation: [0, 0, 0],
  };
  let doc: StudioDoc = {
    ...base,
    instances: [leafInst, coverInst],
  };
  doc = upsertAssemblyPosition(doc, {
    id: 'pos_0deg',
    name: 'Hinge Closed (0°)',
    occurrences: {
      leaf: { position: [40, 0, 0], rotation: [0, 0, 0] },
    },
  });
  doc = upsertAssemblyPosition(doc, {
    id: 'pos_90deg',
    name: 'Hinge Open (90°)',
    occurrences: {
      leaf: { position: [40, 20, 0], rotation: [0, 0, 90] },
    },
  });
  doc = upsertExplodedView(doc, {
    id: 'exp_service',
    name: 'Service Explode',
    explodeFactor: 0.8,
    occurrenceOffsets: {
      leaf: [35, 0, 0],
      cover: [0, 0, 30],
    },
    showTrails: true,
  });
  return doc;
}

test('#3890 AC1: standard view + exploded view with trails on one sheet project differently, preserve canonical BOM, and survive .bcad round-trip', () => {
  let doc = hingeAssemblyDoc();
  doc = upsertDisplayState(doc, {
    id: 'ds_no_cover',
    name: 'Hide Cover',
    occurrences: {
      cover: { hidden: true },
    },
  });

  doc = {
    ...doc,
    drawing: {
      sheet: 'A3',
      projection: 'third',
      scope: { kind: 'assembly' },
      hidden: true,
      dimensions: [],
      views: ['front', 'top', 'right', 'iso'],
      tables: [{ id: 'bom1', from: 'bom' }],
      viewStates: {
        // Standard front view with cover hidden in THIS view only
        front: { displayStateId: 'ds_no_cover' },
        // Exploded iso view with trails on the SAME sheet
        iso: { explodedViewId: 'exp_service', showExplodeTrails: true },
      },
    },
  };

  // Safe Save + Reopen .bcad round-trip
  const safe = validateSafeSaveSync(doc);
  assert.equal(safe.ok, true, `Safe Save failed: ${safe.ok ? '' : safe.message}`);
  const bytes = encodeStudioFile(doc);
  const reopened = readStudioDoc(new TextDecoder().decode(bytes));
  assert.ok(!('error' in reopened), `reopen failed: ${'error' in reopened ? reopened.error : ''}`);
  if ('error' in reopened) return;

  const restoredSettings = readDrawing(reopened.doc.drawing);
  assert.deepEqual(restoredSettings.viewStates?.iso, { explodedViewId: 'exp_service', showExplodeTrails: true });
  assert.deepEqual(restoredSettings.viewStates?.front, { displayStateId: 'ds_no_cover' });
  assert.equal(reopened.doc.explodedViews?.length, 1);

  // Compare standard iso vs exploded iso projection
  const plainSettings = { ...restoredSettings, viewStates: undefined };
  const plainInputs = readDrawingInputs(reopened.doc, plainSettings);
  assert.ok(typeof plainInputs !== 'string', typeof plainInputs === 'string' ? plainInputs : '');
  const boundInputs = readDrawingInputs(reopened.doc, restoredSettings);
  assert.ok(typeof boundInputs !== 'string', typeof boundInputs === 'string' ? boundInputs : '');
  if (typeof plainInputs === 'string' || typeof boundInputs === 'string') return;

  // Standard vs Exploded iso views must project differently, and exploded iso carries trails
  const plainIsoSpan = plainInputs.views.iso.max[0] - plainInputs.views.iso.min[0];
  const explodedIsoSpan = boundInputs.views.iso.max[0] - boundInputs.views.iso.min[0];
  assert.ok(explodedIsoSpan > plainIsoSpan + 10, `expected exploded iso span (${explodedIsoSpan}) > plain (${plainIsoSpan})`);
  assert.ok(boundInputs.views.iso.edges.some(isExplodeTrailEdge), 'exploded iso view must include explode trail edges');
  assert.ok(!boundInputs.views.top.edges.some(isExplodeTrailEdge), 'unbound top view must remain unexploded without trails');

  // Front view hid cover via displayStateId, so its vertical height is smaller than canonical (10mm vs 16mm)
  const frontHeight = boundInputs.views.front.max[1] - boundInputs.views.front.min[1];
  const rightHeight = boundInputs.views.right.max[1] - boundInputs.views.right.min[1];
  assert.ok(rightHeight - frontHeight > 4, `expected front view with hidden cover (${frontHeight}) shorter than right view (${rightHeight})`);

  // Canonical BOM must preserve ALL assembly parts regardless of per-view explode/display-state hide!
  const bom = boundInputs.meta.bom;
  assert.ok(bom, 'BOM must be present');
  assert.equal(bom.lines.length, plainInputs.meta.bom?.lines.length, 'BOM rows must remain canonical and unaffected by per-view hides/explode');
  assert.ok(bom.lines.some(l => l.item.includes('Top Cover') || l.parts.includes('cover')), 'hidden cover must still appear in canonical BOM');

  // Sheet SVG/PDF/DXF emit phantom trail lines
  const layout = layoutSheet(boundInputs.views, restoredSettings);
  const sheet = buildSheet(boundInputs.views, layout, restoredSettings, boundInputs.meta);
  const svg = sheetSvg(sheet, 'Assembly Exploded');
  assert.ok(svg.includes('stroke-dasharray="10 1.5 1.5 1.5 1.5 1.5"'));
});

test('#3890 AC2: 0° hinge baseline + 90° overlay projects moved leaf in ISO 128 PHANTOM across SVG/PDF/DXF without mutating active model', () => {
  const doc = hingeAssemblyDoc();
  const snapshotBefore = JSON.stringify({
    activeAssemblyPositionId: doc.activeAssemblyPositionId,
    instances: doc.instances?.map(i => ({ id: i.id, position: i.position, rotation: i.rotation, hidden: i.hidden })),
  });

  const settings = readDrawing({
    sheet: 'A3',
    projection: 'third',
    scope: { kind: 'assembly' },
    hidden: true,
    dimensions: [],
    views: ['front', 'top', 'right', 'iso'],
    viewStates: {
      top: {
        assemblyPositionId: 'pos_0deg',
        overlayPositions: [{ assemblyPositionId: 'pos_90deg', lineStyle: 'phantom' }],
      },
    },
  });

  const inputs = readDrawingInputs(doc, settings);
  assert.ok(typeof inputs !== 'string', typeof inputs === 'string' ? inputs : '');
  if (typeof inputs === 'string') return;

  // Verify active model state is 100% untouched
  const snapshotAfter = JSON.stringify({
    activeAssemblyPositionId: doc.activeAssemblyPositionId,
    instances: doc.instances?.map(i => ({ id: i.id, position: i.position, rotation: i.rotation, hidden: i.hidden })),
  });
  assert.equal(snapshotAfter, snapshotBefore, 'active document model state must never be mutated by overlay projection');

  const phantomEdges = inputs.views.top.edges.filter(isPhantomOverlayEdge);
  assert.ok(phantomEdges.length > 0, 'top view must include ISO 128 phantom edges for 90° leaf position');
  // Only the moved leaf should be projected in phantom — NOT the stationary cover or base
  assert.ok(phantomEdges.every(e => e.name.includes('leaf/')), 'only moved occurrence (leaf) should appear in phantom overlay');
  assert.ok(!phantomEdges.some(e => e.name.includes('cover/')), 'stationary cover must not be duplicated in phantom overlay');

  const layout = layoutSheet(inputs.views, settings);
  const sheet = buildSheet(inputs.views, layout, settings, inputs.meta);

  // 1. SVG preserves ISO 128 phantom dasharray
  const svg = sheetSvg(sheet, 'Hinge Motion Overlay');
  assert.ok(svg.includes('stroke-dasharray="10 1.5 1.5 1.5 1.5 1.5"'), 'SVG must preserve ISO 128 phantom linetype');

  // 2. PDF preserves ISO 128 phantom dash pattern
  const pdfBytes = sheetPdf(sheet, 'Hinge Motion Overlay');
  const pdfText = new TextDecoder('latin1').decode(pdfBytes);
  assert.ok(pdfText.includes('[10 1.5 1.5 1.5 1.5 1.5] 0 d'), 'PDF must preserve ISO 128 phantom dash pattern');

  // 3. DXF preserves PHANTOM layer + BC_PHANTOM linetype and parses cleanly under strict mode
  const dxfDoc = sheetDxfDocument(sheet, layout, 'AC1015');
  assert.ok(dxfDoc.layers?.some(l => l.name === 'PHANTOM' && l.linetype === 'BC_PHANTOM'));
  assert.ok(dxfDoc.entities.some(e => e.layer === 'PHANTOM'));
  const dxfText = sheetDxf(sheet, layout, 'AC1015').text;
  const parsed = parseDxf(dxfText, { strict: true });
  assert.equal(parsed.warnings.length, 0, `strict parseDxf warnings: ${JSON.stringify(parsed.warnings)}`);
  assert.ok(parsed.document.entities.some(e => e.layer === 'PHANTOM'));
});

test('#3890 AC3: switching active document configuration does not affect a view bound to a specific configRowId', () => {
  const part = boxPartDoc(40, 20, 10, true);
  part.designTable = {
    version: 1,
    nextRowId: 3,
    defaultConfigurationId: 'cfg_1',
    activeConfigurationId: 'cfg_1',
    rows: [
      { rowId: 'cfg_1', id: 'Short', name: 'Short (40mm)', parameters: { w: 40, d: 20, h: 10 } },
      { rowId: 'cfg_2', id: 'Long', name: 'Long (120mm)', parameters: { w: 120, d: 20, h: 10 } },
    ],
  };

  const settings = readDrawing({
    sheet: 'A4',
    projection: 'third',
    hidden: true,
    dimensions: [],
    views: ['front', 'top', 'right', 'iso'],
    viewStates: {
      // Bound strictly to immutable rowId cfg_1
      front: { configRowId: 'cfg_1' },
    },
  });

  const beforeSwitch = readDrawingInputs(part, settings);
  assert.ok(typeof beforeSwitch !== 'string', typeof beforeSwitch === 'string' ? beforeSwitch : '');
  if (typeof beforeSwitch === 'string') return;
  const frontWidthBefore = beforeSwitch.views.front.max[0] - beforeSwitch.views.front.min[0];
  assert.ok(Math.abs(frontWidthBefore - 40) < 1e-4, `expected bound front width 40mm, got ${frontWidthBefore}`);

  // Switch active document configuration to cfg_2 AND rename cfg_1's display id/name
  const switchedDoc: StudioDoc = {
    ...part,
    parameters: { w: 120, d: 20, h: 10 },
    designTable: {
      ...part.designTable,
      activeConfigurationId: 'cfg_2',
      rows: [
        { ...part.designTable.rows[0], id: 'Short-Renamed', name: 'Compact Variant' },
        part.designTable.rows[1],
      ],
    },
  };

  const afterSwitch = readDrawingInputs(switchedDoc, settings);
  assert.ok(typeof afterSwitch !== 'string', typeof afterSwitch === 'string' ? afterSwitch : '');
  if (typeof afterSwitch === 'string') return;

  const frontWidthAfter = afterSwitch.views.front.max[0] - afterSwitch.views.front.min[0];
  const topWidthAfter = afterSwitch.views.top.max[0] - afterSwitch.views.top.min[0];
  assert.ok(Math.abs(frontWidthAfter - 40) < 1e-4, `cfg_1-bound front view must stay 40mm after active switch, got ${frontWidthAfter}`);
  assert.ok(Math.abs(topWidthAfter - 120) < 1e-4, `unbound top view follows active config (120mm), got ${topWidthAfter}`);
  assert.equal(switchedDoc.designTable?.activeConfigurationId, 'cfg_2', 'active configuration ID must remain untouched');
});

test('#3890 AC4: display states, rename tracking, new/deleted bodies, per-config binding, isolation stack push/hide/pop, and non-crashing diagnostics', () => {
  let doc = hingeAssemblyDoc();
  doc.designTable = {
    version: 1,
    nextRowId: 3,
    activeConfigurationId: 'cfg_1',
    rows: [
      { rowId: 'cfg_1', id: 'Default', name: 'Default' },
      { rowId: 'cfg_2', id: 'Inspection', name: 'Inspection' },
    ],
  };

  // Author two named Display States keyed by stable bodyId / occurrenceId
  doc = upsertDisplayState(doc, {
    id: 'ds_assembly',
    name: 'Assembly Review',
    bodies: {
      b1: { hidden: false, color: '#2563eb', opacity: 0.9 },
    },
    occurrences: {
      leaf: { hidden: false, color: '#e11d48', opacity: 0.55 },
      cover: { hidden: true },
    },
  });
  doc = upsertDisplayState(doc, {
    id: 'ds_xray',
    name: 'X-Ray',
    bodies: {
      b1: { hidden: false, opacity: 0.25, ghost: true },
    },
    occurrences: {
      leaf: { hidden: false, color: '#10b981', opacity: 0.8 },
      cover: { hidden: false, opacity: 0.2 },
    },
  });

  // Bind independent display states per configuration
  const bind1 = bindDisplayStateToConfiguration(doc, 'cfg_1', 'ds_assembly');
  assert.equal(bind1.diagnostics.length, 0);
  doc = bind1.doc;
  const bind2 = bindDisplayStateToConfiguration(doc, 'cfg_2', 'ds_xray');
  assert.equal(bind2.diagnostics.length, 0);
  doc = bind2.doc;

  const cfg1States = getConfigurationDisplayStates(doc, 'cfg_1');
  const cfg2States = getConfigurationDisplayStates(doc, 'cfg_2');
  assert.equal(cfg1States.activeId, 'ds_assembly');
  assert.equal(cfg2States.activeId, 'ds_xray');

  // Switch active display state to ds_assembly
  const sw = switchDisplayState(doc, 'ds_assembly');
  assert.equal(sw.diagnostics.length, 0);
  doc = sw.doc;

  // 1. Rename occurrence display name -> stable occurrenceId ('leaf') keeps exact color & opacity!
  doc = {
    ...doc,
    instances: doc.instances?.map(i => (i.id === 'leaf' ? { ...i, name: 'Renamed Articulated Leaf' } : i)),
  };
  const resolvedRenamed = resolveEffectiveDisplayState(doc);
  assert.equal(resolvedRenamed.diagnostics.length, 0);
  assert.equal(resolvedRenamed.occurrences.leaf.hidden, false);
  assert.equal(resolvedRenamed.occurrences.leaf.color, '#e11d48');
  assert.equal(resolvedRenamed.occurrences.leaf.opacity, 0.55);
  assert.equal(resolvedRenamed.occurrences.cover.hidden, true);
  assert.equal(resolvedRenamed.bodies.b1.color, '#2563eb');
  assert.equal(resolvedRenamed.bodies.b1.opacity, 0.9);

  // 2. Newly added occurrence after display state was saved defaults to visible (hidden: false)
  const docWithNewPart: StudioDoc = {
    ...doc,
    instances: [
      ...(doc.instances ?? []),
      { id: 'pin', name: 'Hinge Pin', doc: boxPartDoc(6, 6, 20), position: [40, 10, 0], rotation: [0, 0, 0] },
    ],
  };
  const resolvedWithNew = resolveEffectiveDisplayState(docWithNewPart);
  assert.equal(resolvedWithNew.occurrences.pin.hidden, false, 'newly added occurrence must default to visible');
  assert.equal(resolvedWithNew.occurrences.cover.hidden, true);

  // 3. Temporary Isolation Layer Stack: push -> manual hide inside isolation -> nested push -> pop -> exact prior state restored!
  let stack = createIsolationStack('ds_assembly');
  stack = pushIsolationLayer(stack, {
    id: 'iso_hinge_pair',
    label: 'Isolate Leaf + Pin',
    isolatedOccurrenceIds: ['leaf', 'pin'],
  });
  let inIso1 = resolveEffectiveDisplayState(docWithNewPart, { isolationStack: stack });
  assert.equal(inIso1.isolationDepth, 1);
  assert.equal(inIso1.bodies.b1.hidden, true, 'non-isolated base body hidden in isolation');
  assert.equal(inIso1.occurrences.leaf.hidden, false);
  assert.equal(inIso1.occurrences.pin.hidden, false);
  assert.equal(inIso1.occurrences.cover.hidden, true);
  // Appearance overrides remain intact inside isolation
  assert.equal(inIso1.occurrences.leaf.color, '#e11d48');
  assert.equal(inIso1.occurrences.leaf.opacity, 0.55);

  // Manual hide inside Layer 1 belongs ONLY to Layer 1
  stack = hideInIsolationLayer(stack, { occurrenceIds: ['pin'] });
  inIso1 = resolveEffectiveDisplayState(docWithNewPart, { isolationStack: stack });
  assert.equal(inIso1.occurrences.pin.hidden, true, 'manual hide applies inside Layer 1');
  assert.equal(inIso1.occurrences.leaf.hidden, false);

  // Nested Isolation Layer 2
  stack = pushIsolationLayer(stack, {
    id: 'iso_leaf_only',
    isolatedOccurrenceIds: ['leaf'],
  });
  const inIso2 = resolveEffectiveDisplayState(docWithNewPart, { isolationStack: stack });
  assert.equal(inIso2.isolationDepth, 2);
  assert.equal(inIso2.occurrences.leaf.hidden, false);
  assert.equal(inIso2.occurrences.pin.hidden, true);

  // Pop Layer 2 -> back to Layer 1 (pin still manually hidden in Layer 1)
  stack = popIsolationLayer(stack);
  const backToIso1 = resolveEffectiveDisplayState(docWithNewPart, { isolationStack: stack });
  assert.equal(backToIso1.isolationDepth, 1);
  assert.equal(backToIso1.occurrences.pin.hidden, true);

  // Pop Layer 1 -> EXACT prior Display State restored (including originally hidden cover, visible pin & b1, and all colors/opacities!)
  stack = popIsolationLayer(stack);
  const restored = resolveEffectiveDisplayState(docWithNewPart, { isolationStack: stack });
  assert.equal(restored.isolationDepth, 0);
  assert.equal(restored.bodies.b1.hidden, false);
  assert.equal(restored.bodies.b1.color, '#2563eb');
  assert.equal(restored.bodies.b1.opacity, 0.9);
  assert.equal(restored.occurrences.leaf.hidden, false);
  assert.equal(restored.occurrences.leaf.color, '#e11d48');
  assert.equal(restored.occurrences.leaf.opacity, 0.55);
  assert.equal(restored.occurrences.pin.hidden, false, 'manual hide inside isolation layer must NOT leak after exit');
  assert.equal(restored.occurrences.cover.hidden, true, 'originally hidden cover must stay hidden after exiting isolation');

  // exitAllIsolation from multi-layer stack also restores cleanly
  const multiStack = pushIsolationLayer(pushIsolationLayer(createIsolationStack('ds_assembly'), { isolatedBodyIds: ['b1'] }), { isolatedBodyIds: [] });
  assert.equal(exitAllIsolation(multiStack).layers.length, 0);

  // 4. Deleted occurrence + nonexistent IDs + malformed refs produce non-crashing diagnostic warnings
  const docDeletedCover: StudioDoc = {
    ...doc,
    instances: doc.instances?.filter(i => i.id !== 'cover'),
  };
  const resolvedDeleted = resolveEffectiveDisplayState(docDeletedCover);
  assert.ok(resolvedDeleted.diagnostics.some(d => d.code === 'UNKNOWN_OCCURRENCE_ID' && d.targetId === 'cover'));
  assert.equal(resolvedDeleted.occurrences.leaf.color, '#e11d48', 'surviving occurrences still resolve cleanly');

  const badSwitch = switchDisplayState(doc, 'nonexistent_ds');
  assert.equal(badSwitch.doc, doc);
  assert.ok(badSwitch.diagnostics.some(d => d.code === 'UNKNOWN_DISPLAY_STATE' && d.targetId === 'nonexistent_ds'));

  const badViewInputs = readDrawingInputs(doc, readDrawing({
    sheet: 'A4',
    projection: 'third',
    scope: { kind: 'assembly' },
    hidden: true,
    dimensions: [],
    viewStates: {
      front: {
        configRowId: 'missing_cfg',
        assemblyPositionId: 'missing_pos',
        explodedViewId: 'missing_exp',
        displayStateId: 'missing_ds',
        overlayPositions: [{ assemblyPositionId: 'missing_overlay', lineStyle: 'phantom' }],
      },
    },
  }));
  assert.ok(typeof badViewInputs !== 'string', 'nonexistent viewState IDs must not crash drawing evaluation');
  if (typeof badViewInputs === 'string') return;
  const codes = new Set((badViewInputs.viewStateDiagnostics ?? []).map(d => d.code));
  assert.ok(codes.has('UNKNOWN_CONFIG_ROW'));
  assert.ok(codes.has('UNKNOWN_ASSEMBLY_POSITION'));
  assert.ok(codes.has('UNKNOWN_EXPLODED_VIEW'));
  assert.ok(codes.has('UNKNOWN_DISPLAY_STATE'));

  // 5. Safe Save rejects malformed persisted display state schema (e.g. out-of-range opacity)
  const corruptedDoc: StudioDoc = {
    ...doc,
    displayStates: [{ id: 'bad', name: 'Bad', bodies: { b1: { opacity: 2.5 } } }],
  };
  const safeCorrupt = validateSafeSaveSync(corruptedDoc);
  assert.equal(safeCorrupt.ok, false, 'Safe Save must reject malformed display state opacity > 1');

  // 6. Multi-sheet checkSheetsInput & forSheet preserve DrawingSheet.viewState cleanly
  const multiSheets = [
    {
      id: 's2',
      name: 'Exploded Sheet',
      views: ['iso'],
      viewState: { explodedViewId: 'exp_service', showExplodeTrails: true },
    },
  ];
  assert.deepEqual(checkSheetsInput(multiSheets), []);
  const multiSettings = readDrawing({
    sheet: 'A3',
    projection: 'third',
    scope: { kind: 'assembly' },
    hidden: true,
    dimensions: [],
    sheets: multiSheets,
  });
  const sheet2 = forSheet(multiSettings, 1);
  assert.deepEqual(sheet2.viewStates?.iso, { explodedViewId: 'exp_service', showExplodeTrails: true });
});

test('#3890 review hardening: Display State hidden:false un-hides hidden occurrence, prototype keys guarded, and manual-hide-only isolation preserves base hidden items', () => {
  // 1. Display State hidden:false explicitly shows an occurrence that is hidden:true on the base doc
  let doc = hingeAssemblyDoc();
  doc = {
    ...doc,
    instances: doc.instances?.map(i => (i.id === 'cover' ? { ...i, hidden: true } : i)),
  };
  doc = upsertDisplayState(doc, {
    id: 'ds_show_cover',
    name: 'Show Hidden Cover',
    occurrences: { cover: { hidden: false } },
  });
  const unhideInputs = readDrawingInputs(doc, readDrawing({
    sheet: 'A3',
    projection: 'third',
    scope: { kind: 'assembly' },
    hidden: true,
    dimensions: [],
    viewStates: {
      front: { displayStateId: 'ds_show_cover' },
    },
  }));
  assert.ok(typeof unhideInputs !== 'string', typeof unhideInputs === 'string' ? unhideInputs : '');
  if (typeof unhideInputs === 'string') return;
  const frontHeight = unhideInputs.views.front.max[1] - unhideInputs.views.front.min[1];
  const rightHeight = unhideInputs.views.right.max[1] - unhideInputs.views.right.min[1];
  assert.ok(frontHeight - rightHeight > 4, `ds_show_cover (hidden:false) must un-hide cover in front view (${frontHeight} vs ${rightHeight})`);

  // 2. Prototype keys (__proto__, constructor, prototype, toString) cannot bypass guards or pollute lookups
  for (const badKey of ['constructor', 'prototype']) {
    const badDs = validateSafeSaveSync({
      ...doc,
      displayStates: [{ id: badKey, name: 'Bad' }],
    });
    assert.equal(badDs.ok, false, `Safe Save must reject forbidden DisplayState id "${badKey}"`);
    const badEntry = validateSafeSaveSync({
      ...doc,
      displayStates: [{ id: 'ds_ok', name: 'OK', occurrences: { [badKey]: { hidden: true } } }],
    });
    assert.equal(badEntry.ok, false, `Safe Save must reject forbidden occurrence key "${badKey}"`);
  }
  const protoLookupDoc: StudioDoc = {
    ...doc,
    displayStates: [{
      id: 'ds_proto',
      name: 'Proto Ref',
      bodies: { toString: { hidden: true } },
      occurrences: { constructor: { hidden: true } },
    }],
  };
  const protoResolved = resolveEffectiveDisplayState(protoLookupDoc, { displayStateId: 'ds_proto' });
  assert.ok(protoResolved.diagnostics.some(d => d.code === 'UNKNOWN_BODY_ID' && d.targetId === 'toString'));
  assert.ok(protoResolved.diagnostics.some(d => d.code === 'UNKNOWN_OCCURRENCE_ID' && d.targetId === 'constructor'));

  // 3. Isolation layer with ONLY manuallyHiddenOccurrenceIds (no isolated*Ids) must NOT resurrect base-hidden items
  let manualIsoDoc = hingeAssemblyDoc();
  manualIsoDoc = upsertDisplayState(manualIsoDoc, {
    id: 'ds_base_hidden',
    name: 'Cover Hidden Base',
    occurrences: { cover: { hidden: true } },
  });
  let stack = createIsolationStack('ds_base_hidden');
  stack = pushIsolationLayer(stack, { id: 'manual_only_layer' });
  stack = hideInIsolationLayer(stack, { occurrenceIds: ['leaf'] });
  const manualIsoResolved = resolveEffectiveDisplayState(manualIsoDoc, { isolationStack: stack });
  assert.equal(manualIsoResolved.occurrences.cover.hidden, true, 'base-hidden cover must stay hidden in manual-hide-only isolation layer');
  assert.equal(manualIsoResolved.occurrences.leaf.hidden, true, 'manually hidden leaf must be hidden in layer');
  assert.equal(manualIsoResolved.bodies.b1.hidden, false, 'base visible body remains visible');

  // Popping restores leaf while keeping cover hidden
  const afterPop = resolveEffectiveDisplayState(manualIsoDoc, { isolationStack: popIsolationLayer(stack) });
  assert.equal(afterPop.occurrences.cover.hidden, true);
  assert.equal(afterPop.occurrences.leaf.hidden, false);
});

test('#4055 regression: mergeSheet does not materialize sheet.viewState defaults into root viewStates so subsequent sheet.viewState updates and clears take effect', () => {
  const whole = readDrawing({
    sheet: 'A3',
    projection: 'third',
    scope: { kind: 'assembly' },
    hidden: true,
    dimensions: [],
    sheets: [
      {
        id: 's2',
        name: 'Exploded Sheet',
        views: ['iso'],
        viewState: {
          explodedViewId: 'exp_v1',
          showExplodeTrails: true,
          overlayPositions: [{ assemblyPositionId: 'pos_90', lineStyle: 'phantom' }],
        },
      },
    ],
  });

  // 1. No-op forSheet -> mergeSheet round-trip must NOT materialize inherited sheet defaults into root viewStates
  const s2 = forSheet(whole, 1);
  assert.equal(s2.viewStates?.iso?.explodedViewId, 'exp_v1');
  assert.equal(s2.viewStates?.iso?.showExplodeTrails, true);
  const merged = mergeSheet(whole, 1, s2);
  assert.equal(merged.viewStates, undefined, 'no-op mergeSheet must keep root viewStates undefined');

  // 2. Updating sheets[0].viewState after mergeSheet must take effect in forSheet
  const updated = {
    ...merged,
    sheets: [{ ...merged.sheets![0], viewState: { explodedViewId: 'exp_v2', showExplodeTrails: false } }],
  };
  const afterUpdate = forSheet(updated, 1);
  assert.deepEqual(afterUpdate.viewStates?.iso, { explodedViewId: 'exp_v2', showExplodeTrails: false });

  // 3. Clearing sheets[0].viewState after mergeSheet must clear inherited viewState in forSheet
  const { viewState: _dropped, ...sheetWithoutViewState } = merged.sheets![0];
  const cleared = { ...merged, sheets: [sheetWithoutViewState] };
  const afterClear = forSheet(cleared, 1);
  assert.equal(afterClear.viewStates, undefined);

  // 4. Genuine per-view override on sheet 1 is preserved without materializing inherited sheet defaults
  const editedS2 = {
    ...s2,
    viewStates: {
      ...s2.viewStates,
      iso: { ...s2.viewStates!.iso, showExplodeTrails: false, displayStateId: 'ds_wire' },
    },
  };
  const mergedOverride = mergeSheet(whole, 1, editedS2);
  assert.deepEqual(
    mergedOverride.viewStates,
    { iso: { showExplodeTrails: false, displayStateId: 'ds_wire' } },
    'only genuine per-view overrides should be stored in root viewStates',
  );
  // Updating sheet default explodedViewId still propagates underneath the per-view override!
  const updatedWithOverride = {
    ...mergedOverride,
    sheets: [{ ...mergedOverride.sheets![0], viewState: { explodedViewId: 'exp_v2', showExplodeTrails: true } }],
  };
  const afterUpdateOverride = forSheet(updatedWithOverride, 1);
  assert.deepEqual(afterUpdateOverride.viewStates?.iso, {
    explodedViewId: 'exp_v2',
    showExplodeTrails: false,
    displayStateId: 'ds_wire',
  });
});

test('#4056 & #4057 regression: nested sub-assembly phantom overlay excludes stationary children, readDrawingInputs propagates viewState evaluation errors, and derived config rows inherit Display State bindings', () => {
  // 1. (#4056) Nested sub-assembly with stationary child ("sub1/housing") + moved child ("sub1/arm")
  const housingDoc = boxPartDoc(20, 20, 10);
  const armDoc = boxPartDoc(30, 8, 6);
  const subDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'housing', name: 'Housing', doc: housingDoc, position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
      { id: 'arm', name: 'Arm', doc: armDoc, position: [50, 0, 0], rotation: [0, 0, 0], grounded: true },
    ],
  };
  let asmDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'sub1', name: 'SubAssembly', doc: subDoc, position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
    ],
  };
  asmDoc = upsertAssemblyPosition(asmDoc, {
    id: 'pos_arm_45',
    name: 'Arm 45 deg',
    occurrences: {
      'sub1/arm': { position: [50, 40, 0], rotation: [0, 0, 45] },
    },
  });

  const viewEval = evaluateDrawingViewWithState(asmDoc, 'top', {
    overlayPositions: [{ assemblyPositionId: 'pos_arm_45', lineStyle: 'phantom' }],
  });
  assert.equal(viewEval.ok, true, viewEval.ok ? '' : viewEval.error);
  if (viewEval.ok) {
    const phantomEdges = viewEval.projection.edges.filter(isPhantomOverlayEdge);
    assert.ok(phantomEdges.length > 0, 'moved nested child sub1/arm must emit phantom overlay edges');
    // Stationary housing sits in x in [0, 20], y in [0, 20]; moved arm is at x >= 35 or y >= 35.
    // Verify ZERO phantom overlay edges fall inside the stationary housing box [0..20, 0..20]!
    const leakedIntoHousing = phantomEdges.some(e => e.pieces.some(piece => {
      if (piece.curve.kind !== 'line') return false;
      const p0 = piece.curve.a;
      const p1 = piece.curve.b;
      return p0[0] >= -1e-3 && p0[0] <= 20.001 && p0[1] >= -1e-3 && p0[1] <= 20.001
        && p1[0] >= -1e-3 && p1[0] <= 20.001 && p1[1] >= -1e-3 && p1[1] <= 20.001;
    }));
    assert.equal(leakedIntoHousing, false, 'stationary nested sibling sub1/housing must NOT leak into phantom overlay edges');
  }

  // 2. (#4056) readDrawingInputs must propagate viewState evaluation failure instead of silently returning baseline view
  let badConfigDoc = boxPartDoc(40, 20, 10, true);
  badConfigDoc = {
    ...badConfigDoc,
    designTable: {
      schemaVersion: 1,
      activeRowId: 'ok_row',
      parameterNames: ['w'],
      rows: [
        { rowId: 'ok_row', id: 'OK', parameters: { w: 40 } },
        { rowId: 'bad_row', id: 'Broken', parameters: { w: -50 } },
      ],
    },
  };
  const badRes = readDrawingInputs(badConfigDoc, readDrawing({
    sheet: 'A4',
    projection: 'third',
    hidden: true,
    dimensions: [],
    viewStates: {
      front: { configRowId: 'bad_row' },
    },
  }));
  assert.equal(typeof badRes, 'string', 'readDrawingInputs must return error string when a bound viewState fails to evaluate');
  if (typeof badRes === 'string') {
    assert.ok(badRes.includes('front'), `error message should identify failing view "front", got: ${badRes}`);
  }

  // 3. (#4057) Derived config row (parentId) inherits parent's displayStateId & displayStateIds
  let inheritDoc = boxPartDoc(40, 20, 10, true);
  inheritDoc = upsertDisplayState(inheritDoc, {
    id: 'ds_wire',
    name: 'Wireframe',
    bodies: { b1: { ghost: true, opacity: 0.35 } },
  });
  inheritDoc = {
    ...inheritDoc,
    designTable: {
      schemaVersion: 1,
      activeRowId: 'cfg_2',
      parameterNames: ['w'],
      rows: [
        { rowId: 'cfg_1', id: 'base', parameters: { w: 40 }, displayStateId: 'ds_wire', displayStateIds: ['ds_wire'] },
        { rowId: 'cfg_2', id: 'tall', parentId: 'cfg_1', parameters: { w: 60 } },
      ],
    },
  };

  const cfgList = getConfigurationDisplayStates(inheritDoc, 'tall');
  assert.equal(cfgList.activeId, 'ds_wire', 'derived row must inherit active displayStateId from parent');
  assert.deepEqual(cfgList.displayStates.map(s => s.id), ['ds_wire']);
  assert.equal(cfgList.diagnostics.length, 0);

  const eff = resolveEffectiveDisplayState(inheritDoc, { configRowId: 'tall' });
  assert.equal(eff.activeDisplayStateId, 'ds_wire', 'resolveEffectiveDisplayState must apply inherited displayStateId for derived row');
  assert.equal(eff.bodies.b1.ghost, true);
  assert.equal(eff.bodies.b1.opacity, 0.35);
});

test('#4149 & #4150 regression: manual-hide isolation layer stays hidden behind subsequent scoped isolation layer (bodies & occurrences) and phantom overlay evaluation guards projection errors', () => {
  // 1. (#4149) Two visible bodies + two visible occurrences
  let doc = hingeAssemblyDoc();
  doc = withIds({
    ...doc,
    nodes: [
      ...doc.nodes,
      { kind: 'sketch', profile: 'rectangle', min: [80, 0], max: [100, 20] },
      { kind: 'extrude', sketch: 2, height: 10 },
    ],
    outputs: {
      ...(doc.outputs ?? {}),
      b2: { node: 3 },
    },
  });

  // Layer 1: manual-hide-only (no explicit isolatedBodyIds/isolatedOccurrenceIds) hides b1 and leaf
  let stack = createIsolationStack();
  stack = pushIsolationLayer(stack, { id: 'l1_manual' });
  stack = hideInIsolationLayer(stack, {
    bodyIds: ['b1'],
    occurrenceIds: ['leaf'],
  });
  // Layer 2: scoped isolation lists BOTH b1 & b2 and BOTH leaf & cover
  stack = pushIsolationLayer(stack, {
    id: 'l2_scoped',
    isolatedBodyIds: ['b1', 'b2'],
    isolatedOccurrenceIds: ['leaf', 'cover'],
  });

  const resolved = resolveEffectiveDisplayState(doc, { isolationStack: stack });
  assert.equal(resolved.bodies.b1.hidden, true, 'b1 manually hidden in layer 1 must NOT be re-shown by layer 2 scoped isolation');
  assert.equal(resolved.bodies.b2.hidden, false, 'b2 listed in layer 2 scoped isolation must remain visible');
  assert.equal(resolved.occurrences.leaf.hidden, true, 'leaf manually hidden in layer 1 must NOT be re-shown by layer 2 scoped isolation');
  assert.equal(resolved.occurrences.cover.hidden, false, 'cover listed in layer 2 scoped isolation must remain visible');

  // Popping layer 2 keeps layer 1's manual hides intact; popping layer 1 restores full visibility
  const afterPop1 = resolveEffectiveDisplayState(doc, { isolationStack: popIsolationLayer(stack) });
  assert.equal(afterPop1.bodies.b1.hidden, true);
  assert.equal(afterPop1.occurrences.leaf.hidden, true);
  const afterExit = resolveEffectiveDisplayState(doc, { isolationStack: exitAllIsolation(stack) });
  assert.equal(afterExit.bodies.b1.hidden, false);
  assert.equal(afterExit.occurrences.leaf.hidden, false);

  // Sanity: isolating a body hidden ONLY by base Display State (no prior manual-hide isolation layer) still shows it
  const dsDoc = upsertDisplayState(doc, {
    id: 'ds_hide_b1',
    name: 'Hide b1',
    bodies: { b1: { hidden: true } },
  });
  const firstScopeStack = pushIsolationLayer(createIsolationStack('ds_hide_b1'), {
    id: 'l1_iso_b1',
    isolatedBodyIds: ['b1'],
  });
  const isoFromDs = resolveEffectiveDisplayState(dsDoc, { isolationStack: firstScopeStack });
  assert.equal(isoFromDs.bodies.b1.hidden, false, 'explicitly isolating a Display-State-hidden body on first scoped layer should show it');
  assert.equal(isoFromDs.bodies.b2.hidden, true);

  // 2. (#4150) Overlay projection/evaluation failures return structured { ok: false, error, diagnostics } instead of throwing
  const badOverlayDoc = upsertAssemblyPosition(hingeAssemblyDoc(), {
    id: 'pos_bad_scale',
    name: 'Degenerate',
    occurrences: {
      leaf: { position: [1e18, 1e18, 1e18], rotation: [0, 0, 0] },
    },
  });
  // Inject a malformed moved instance doc whose evaluation fails during overlay extraction/projection
  const brokenLeafDoc: StudioDoc = withIds({
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [-10, -10] },
      { kind: 'extrude', sketch: 0, height: -5 },
    ],
  });
  const brokenOverlayAsm: StudioDoc = {
    ...badOverlayDoc,
    instances: [
      { ...badOverlayDoc.instances![0], doc: brokenLeafDoc },
      badOverlayDoc.instances![1],
    ],
  };
  const overlayRes = evaluateDrawingViewWithState(brokenOverlayAsm, 'top', {
    overlayPositions: [{ assemblyPositionId: 'pos_90deg', lineStyle: 'phantom' }],
  });
  assert.equal(overlayRes.ok, false, 'broken overlay must return structured { ok: false } without throwing');
  assert.ok(typeof overlayRes.error === 'string' && overlayRes.error.length > 0);
});
