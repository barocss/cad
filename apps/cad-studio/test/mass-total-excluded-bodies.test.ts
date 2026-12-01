import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { boxCage } from '@barocss/cad-model/app/primitives';
import { type StudioDoc, withNode } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import { SelectionInspector } from '../src/ui/SelectionInspector';
import { classifyBodyMass, summarizeGroupMass } from '../src/ui/massSummary';

function openSubdCage(center: [number, number, number] = [30, 5, 0]) {
  const cage = boxCage(20, 14, 10, 2, center);
  return { ...cage, faces: cage.faces.slice(1) };
}

function cubeAndOpenSheetDoc(height = 10): StudioDoc {
  const base: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { kind: 'extrude', id: 'n1', sketch: 0, height },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
  };
  const withSheet = withNode(base, {
    kind: 'subd',
    name: 'Open Sheet',
    cage: openSubdCage([30, 5, 0]),
  });
  const sheetKey = Object.keys(withSheet.outputs).find(k => k !== 'b1');
  assert.ok(sheetKey, 'open SubD sheet should register an output key');
  return {
    ...withSheet,
    bodies: {
      b1: { name: 'Al Cube', material: 'al6061' },
      [sheetKey]: { name: 'Open Sheet' },
    },
  };
}

function renderInspector(args: {
  doc: StudioDoc;
  evaluated?: StudioDoc;
  bodies: BodyResult[];
  selectedBodies?: number[];
  fresh?: boolean;
  busy?: boolean;
  massReady?: boolean;
  material?: string;
}) {
  return renderToStaticMarkup(
    createElement(SelectionInspector, {
      model: {
        doc: args.doc,
        evaluated: args.evaluated ?? args.doc,
        bodies: args.bodies,
        fresh: args.fresh ?? true,
        busy: args.busy ?? false,
        massReady: args.massReady ?? true,
      },
      selection: { faces: [], edges: [], bodies: args.selectedBodies ?? [] },
      materialSettings: { material: args.material ?? 'al6061', setMaterial() {} },
      display: { showBox: false, setShowBox() {}, inertiaAt: 'centre', setInertiaAt() {} },
      changes: {
        commit() {
          throw new Error('render must not mutate document');
        },
        setSelection() {},
        edgesToCurves() {},
        async loadBendTable() {},
        setFlatView() {},
        setCutListView() {},
        separate() {},
      },
      children: null,
    }),
  );
}

test('2.7 g aluminium cube + open SubD sheet: single, multi, and part mass views distinguish excluded open surface', () => {
  const doc = cubeAndOpenSheetDoc(10);
  const evaluated = evaluateDoc(doc, 1);
  assert.ok(evaluated.ok);
  assert.equal(evaluated.bodies.length, 2);
  const cubeIdx = evaluated.bodies.findIndex(b => b.key === 'b1');
  const sheetIdx = evaluated.bodies.findIndex(b => b.key !== 'b1');
  assert.ok(cubeIdx >= 0 && sheetIdx >= 0);
  const cube = evaluated.bodies[cubeIdx];
  const sheet = evaluated.bodies[sheetIdx];
  assert.equal(cube.topology?.kind, 'solid');
  assert.equal(sheet.topology?.kind, 'sheet');
  assert.ok((sheet.topology?.openShells ?? 0) > 0);
  assert.equal(sheet.volume, null);

  // Domain classification checks
  const cubeClass = classifyBodyMass(doc, cube, 2.7);
  assert.equal(cubeClass.status, 'included');
  assert.ok(Math.abs(cubeClass.properties.mass - 2.7) < 1e-9);
  assert.deepEqual(cubeClass.properties.centroid.map(v => Math.round(v * 1e6) / 1e6), [5, 5, 5]);

  const sheetClass = classifyBodyMass(doc, sheet, 2.7);
  assert.equal(sheetClass.status, 'excluded');
  assert.equal(sheetClass.reason, 'open-surface');
  assert.equal(sheetClass.reasonLabel, 'Open surface');

  const summary = summarizeGroupMass(doc, evaluated.bodies, 2.7);
  assert.equal(summary.kind, 'partial');
  assert.equal(summary.included.length, 1);
  assert.equal(summary.excluded.length, 1);
  assert.equal(summary.unavailable.length, 0);
  assert.ok(summary.properties);
  assert.ok(Math.abs(summary.properties.mass - 2.7) < 1e-9);

  // 1. Cube alone selected: complete solid mass, no partial badge
  const cubeOnlyHtml = renderInspector({ doc, bodies: evaluated.bodies, selectedBodies: [cubeIdx] });
  assert.match(cubeOnlyHtml, /Mass <b>2\.7 g<\/b>/);
  assert.match(cubeOnlyHtml, /Centre of mass <b>5, 5, 5<\/b>/);
  assert.doesNotMatch(cubeOnlyHtml, /PARTIAL|INCOMPLETE|Excluded/);

  // 2. Open SubD sheet alone selected: explicitly excluded, never 0 g
  const sheetOnlyHtml = renderInspector({ doc, bodies: evaluated.bodies, selectedBodies: [sheetIdx] });
  assert.match(sheetOnlyHtml, /Open surface/);
  assert.match(sheetOnlyHtml, /Excluded · open surface/);
  assert.doesNotMatch(sheetOnlyHtml, /Mass <b>0 g<\/b>/);

  // 3. Both bodies selected: partial selection total + excluded Open Sheet
  const bothHtml = renderInspector({ doc, bodies: evaluated.bodies, selectedBodies: [cubeIdx, sheetIdx] });
  assert.match(bothHtml, /BODY · 2 selected/);
  assert.match(bothHtml, /PARTIAL/);
  assert.match(bothHtml, /Partial mass.*\(1\/2\).*2\.7 g/);
  assert.match(bothHtml, /Centre of mass.*\(1\/2\).*5, 5, 5/);
  assert.match(bothHtml, /Excluded \(1\)/);
  assert.match(bothHtml, new RegExp(`Open Sheet \\(${sheet.key}\\)`));
  assert.match(bothHtml, /Open surface/);
  assert.match(bothHtml, /data-cad-scope="selection-mass-partial"/);

  // 4. Deselected (Part summary): partial total + excluded Open Sheet + bounds
  const partHtml = renderInspector({ doc, bodies: evaluated.bodies, selectedBodies: [] });
  assert.match(partHtml, /PART · 2 bodies/);
  assert.match(partHtml, /PARTIAL/);
  assert.match(partHtml, /Partial mass.*\(1\/2\).*2\.7 g/);
  assert.match(partHtml, /Centre of mass.*\(1\/2\).*5, 5, 5/);
  assert.match(partHtml, /Excluded \(1\)/);
  assert.match(partHtml, new RegExp(`Open Sheet \\(${sheet.key}\\)`));
  assert.match(partHtml, /data-cad-scope="part-mass-partial"/);
  assert.match(partHtml, /Bounds/);
});

function twoSolidsAndOpenSheetDoc(): StudioDoc {
  const base: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { kind: 'extrude', id: 'n1', sketch: 0, height: 10 },
      { kind: 'sketch', id: 'n2', profile: 'rectangle', min: [50, 0], max: [60, 10] },
      { kind: 'extrude', id: 'n3', sketch: 2, height: 10 },
    ],
    outputs: { b1: { node: 1, side: 'solid' }, b3: { node: 3, side: 'solid' } },
    nextId: 4,
  };
  const withSheet = withNode(base, {
    kind: 'subd',
    name: 'Open Sheet',
    cage: openSubdCage([30, 5, 0]),
  });
  const sheetKey = Object.keys(withSheet.outputs).find(k => k !== 'b1' && k !== 'b3');
  assert.ok(sheetKey, 'open SubD sheet should register an output key');
  return {
    ...withSheet,
    bodies: {
      b1: { name: 'Al Cube', material: 'al6061' },
      b3: { name: 'Broken Solid', material: 'al6061' },
      [sheetKey]: { name: 'Open Sheet' },
    },
  };
}

test('completed solid with unavailable mass or unresolved material never masquerades as complete total', () => {
  const docWithBroken = twoSolidsAndOpenSheetDoc();
  const evaluated = evaluateDoc(docWithBroken, 2);
  assert.ok(evaluated.ok);
  const cube = evaluated.bodies.find(b => b.key === 'b1')!;
  const secondEval = evaluated.bodies.find(b => b.key === 'b3')!;
  const sheet = evaluated.bodies.find(b => b.key !== 'b1' && b.key !== 'b3')!;

  const brokenSolid: BodyResult = {
    ...secondEval,
    topology: { kind: 'solid', bodyCount: 1, openShells: 0, boundaryEdges: 0 },
    volume: null,
    mass: null,
    centroid: undefined,
    inertia: undefined,
    massRef: undefined,
  };

  // Solid + unavailable solid: primary Mass is Incomplete, partial subtotal clearly labeled, no whole-assembly COM
  const pairSummary = summarizeGroupMass(docWithBroken, [cube, brokenSolid], 2.7);
  assert.equal(pairSummary.kind, 'incomplete');
  assert.equal(pairSummary.included.length, 1);
  assert.equal(pairSummary.unavailable.length, 1);
  assert.equal(pairSummary.excluded.length, 0);
  assert.equal(pairSummary.unavailable[0].reason, 'mass-unavailable');

  const pairHtml = renderInspector({ doc: docWithBroken, bodies: [cube, brokenSolid], selectedBodies: [] });
  assert.match(pairHtml, /PART · 2 bodies/);
  assert.match(pairHtml, /INCOMPLETE/);
  assert.match(pairHtml, /Mass <b>Incomplete<\/b>/);
  assert.match(pairHtml, /Partial subtotal \(1\/2\).*2\.7 g/);
  assert.match(pairHtml, /Unavailable \(1\)/);
  assert.match(pairHtml, /Broken Solid \(b3\)/);
  assert.match(pairHtml, /Mass unavailable/);
  assert.doesNotMatch(pairHtml, /Mass <b>2\.7 g<\/b>/);
  assert.doesNotMatch(pairHtml, /Centre of mass/);
  assert.match(pairHtml, /data-cad-scope="part-mass-incomplete"/);

  // Single selection of broken solid shows Mass Unavailable
  const brokenSingleHtml = renderInspector({ doc: docWithBroken, bodies: [cube, brokenSolid], selectedBodies: [1] });
  assert.match(brokenSingleHtml, /Mass <b>Unavailable<\/b>/);

  // 3-body mix (good solid + unavailable solid + open sheet): separates Unavailable and Excluded
  const mixedHtml = renderInspector({ doc: docWithBroken, bodies: [cube, brokenSolid, sheet], selectedBodies: [] });
  assert.match(mixedHtml, /PART · 3 bodies/);
  assert.match(mixedHtml, /INCOMPLETE/);
  assert.match(mixedHtml, /Partial subtotal \(1\/3\).*2\.7 g/);
  assert.match(mixedHtml, /Unavailable \(1\)/);
  assert.match(mixedHtml, /Broken Solid \(b3\)/);
  assert.match(mixedHtml, /Excluded \(1\)/);
  assert.match(mixedHtml, /Open Sheet/);

  // Unresolved material on second solid preserves Unknown mass + Unavailable listing
  const unresolvedDoc: StudioDoc = {
    ...docWithBroken,
    bodies: {
      ...docWithBroken.bodies,
      b3: { name: 'Mystery Solid', material: 'unknown-alloy' },
    },
  };
  const unresolvedPairHtml = renderInspector({ doc: unresolvedDoc, bodies: [cube, secondEval], selectedBodies: [] });
  assert.match(unresolvedPairHtml, /INCOMPLETE/);
  assert.match(unresolvedPairHtml, /Mass <b>Unknown<\/b>/);
  assert.match(unresolvedPairHtml, /Partial subtotal \(1\/2\).*2\.7 g/);
  assert.match(unresolvedPairHtml, /Mystery Solid \(b3\)/);
  assert.match(unresolvedPairHtml, /Unresolved material/);

  // Sole body with unresolved material keeps Unknown contract
  const unresolvedSoleHtml = renderInspector({ doc: unresolvedDoc, bodies: [secondEval], selectedBodies: [] });
  assert.match(unresolvedSoleHtml, /UNAVAILABLE/);
  assert.match(unresolvedSoleHtml, /Mass <b>Unknown<\/b>/);

  // Open surface only part keeps bounds & shows No solid mass
  const sheetOnlyPartHtml = renderInspector({ doc: docWithBroken, bodies: [sheet], selectedBodies: [] });
  assert.match(sheetOnlyPartHtml, /PART · 1 body/);
  assert.match(sheetOnlyPartHtml, /NO SOLIDS/);
  assert.match(sheetOnlyPartHtml, /No solid mass/);
  assert.match(sheetOnlyPartHtml, /Excluded \(1\)/);
  assert.match(sheetOnlyPartHtml, /Bounds/);
});

test('pending and stale partial outputs keep source attribution and never display partial mass as assembly total', () => {
  const docBase = twoSolidsAndOpenSheetDoc();
  const docPending: StudioDoc = {
    ...docBase,
    bodies: { ...docBase.bodies, b3: { name: 'Pending Solid', material: 'al6061' } },
  };
  const evaluated = evaluateDoc(docPending, 3);
  assert.ok(evaluated.ok);
  const cube = evaluated.bodies.find(b => b.key === 'b1')!;
  const secondEval = evaluated.bodies.find(b => b.key === 'b3')!;
  const sheet = evaluated.bodies.find(b => b.key !== 'b1' && b.key !== 'b3')!;
  const pendingSecond: BodyResult = {
    ...secondEval,
    volume: null,
    mass: null,
    centroid: undefined,
    inertia: undefined,
    massRef: 42,
  };

  // Pending partial output (cube resolved 2.7 g, second solid still computing)
  const pendingSummary = summarizeGroupMass(docPending, [cube, pendingSecond, sheet], 2.7);
  assert.equal(pendingSummary.kind, 'pending');
  assert.equal(pendingSummary.properties, null);
  assert.equal(pendingSummary.pending.length, 1);

  const pendingPartHtml = renderInspector({
    doc: docPending,
    bodies: [cube, pendingSecond, sheet],
    massReady: false,
  });
  assert.match(pendingPartHtml, /PART · 3 bodies/);
  assert.match(pendingPartHtml, /PENDING/);
  assert.match(pendingPartHtml, /aria-label="Mass pending"/);
  assert.match(pendingPartHtml, /Pending \(1\/3\)/);
  assert.match(pendingPartHtml, /Pending Solid \(b3\)/);
  assert.match(pendingPartHtml, /Excluded \(1\)/);
  assert.match(pendingPartHtml, /Open Sheet/);
  assert.doesNotMatch(pendingPartHtml, /2\.7 g/);

  // Pending group that also has an unavailable (unresolved material) body keeps both sources
  const docPendingUnresolved: StudioDoc = {
    ...docPending,
    bodies: { ...docPending.bodies, b1: { name: 'Mystery Cube', material: 'unknown-alloy' } },
  };
  const pendingUnresolvedHtml = renderInspector({
    doc: docPendingUnresolved,
    bodies: [cube, pendingSecond, sheet],
    massReady: false,
  });
  assert.match(pendingUnresolvedHtml, /Pending \(1\/3\)/);
  assert.match(pendingUnresolvedHtml, /Unavailable \(1\)/);
  assert.match(pendingUnresolvedHtml, /Mystery Cube \(b1\)/);
  assert.match(pendingUnresolvedHtml, /Excluded \(1\)/);

  const pendingSelHtml = renderInspector({
    doc: docPending,
    bodies: [cube, pendingSecond],
    selectedBodies: [0, 1],
    massReady: false,
  });
  assert.match(pendingSelHtml, /BODY · 2 selected/);
  assert.match(pendingSelHtml, /PENDING/);
  assert.match(pendingSelHtml, /Together <b aria-label="Mass pending">…<\/b>/);
  assert.match(pendingSelHtml, /Pending Solid \(b3\)/);

  // Stale partial output while recomputing (fresh: false, busy: true)
  const doc = cubeAndOpenSheetDoc(10);
  const twoBodyEval = evaluateDoc(doc, 4);
  assert.ok(twoBodyEval.ok);
  const updatingPartHtml = renderInspector({
    doc,
    bodies: twoBodyEval.bodies,
    fresh: false,
    busy: true,
    massReady: true,
  });
  assert.match(updatingPartHtml, /PART · 2 bodies/);
  assert.match(updatingPartHtml, /UPDATING/);
  assert.match(updatingPartHtml, /Updating…/);
  assert.match(updatingPartHtml, /data-cad-status="busy"/);
  assert.doesNotMatch(updatingPartHtml, /2\.7 g/);

  // Stale partial output after evaluation failure (fresh: false, busy: false)
  const stalePartHtml = renderInspector({
    doc,
    bodies: twoBodyEval.bodies,
    fresh: false,
    busy: false,
    massReady: true,
  });
  assert.match(stalePartHtml, /PART · 2 bodies/);
  assert.match(stalePartHtml, /STALE/);
  assert.match(stalePartHtml, /Model failed — fix or undo to inspect\./);
  assert.match(stalePartHtml, /data-cad-status="stale"/);
  assert.doesNotMatch(stalePartHtml, /2\.7 g/);

  const staleSelHtml = renderInspector({
    doc,
    bodies: twoBodyEval.bodies,
    selectedBodies: [0, 1],
    fresh: false,
    busy: false,
    massReady: true,
  });
  assert.match(staleSelHtml, /BODY · 2 selected/);
  assert.match(staleSelHtml, /STALE/);
  assert.doesNotMatch(staleSelHtml, /2\.7 g/);
});

test('recompute, undo, and save/fresh-open round-trip preserve partial mass and excluded body identity', () => {
  const initialDoc = cubeAndOpenSheetDoc(10);
  const initialEval = evaluateDoc(initialDoc, 10);
  assert.ok(initialEval.ok);

  // Recompute after editing cube height 10 -> 20 mm (2.7 g -> 5.4 g)
  const editedDoc = cubeAndOpenSheetDoc(20);
  const editedEval = evaluateDoc(editedDoc, 11);
  assert.ok(editedEval.ok);
  const editedSummary = summarizeGroupMass(editedDoc, editedEval.bodies, 2.7);
  assert.equal(editedSummary.kind, 'partial');
  assert.ok(editedSummary.properties);
  assert.ok(Math.abs(editedSummary.properties.mass - 5.4) < 1e-9);
  assert.deepEqual(editedSummary.properties.centroid.map(v => Math.round(v * 1e6) / 1e6), [5, 5, 10]);
  assert.equal(editedSummary.excluded.length, 1);
  assert.equal(editedSummary.excluded[0].name, 'Open Sheet');

  // Undo back to initialDoc
  const undoEval = evaluateDoc(initialDoc, 12);
  assert.ok(undoEval.ok);
  const undoSummary = summarizeGroupMass(initialDoc, undoEval.bodies, 2.7);
  assert.equal(undoSummary.kind, 'partial');
  assert.ok(undoSummary.properties);
  assert.ok(Math.abs(undoSummary.properties.mass - 2.7) < 1e-9);
  assert.deepEqual(undoSummary.properties.centroid.map(v => Math.round(v * 1e6) / 1e6), [5, 5, 5]);

  // Save (JSON serialize) -> fresh Open (JSON parse) -> re-evaluate
  const saved = JSON.stringify(initialDoc);
  const reopenedDoc = JSON.parse(saved) as StudioDoc;
  const reopenedEval = evaluateDoc(reopenedDoc, 13);
  assert.ok(reopenedEval.ok);
  const reopenedHtml = renderInspector({ doc: reopenedDoc, bodies: reopenedEval.bodies, selectedBodies: [] });
  assert.match(reopenedHtml, /PART · 2 bodies/);
  assert.match(reopenedHtml, /PARTIAL/);
  assert.match(reopenedHtml, /Partial mass.*\(1\/2\).*2\.7 g/);
  assert.match(reopenedHtml, /Open Sheet/);
  assert.match(reopenedHtml, /Open surface/);
});

test('all-solid assemblies stay complete with zero partial badges or exclusion lists', () => {
  const doc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { kind: 'extrude', id: 'n1', sketch: 0, height: 10 },
      { kind: 'sketch', id: 'n2', profile: 'rectangle', min: [30, 0], max: [40, 10] },
      { kind: 'extrude', id: 'n3', sketch: 2, height: 10 },
    ],
    outputs: { b1: { node: 1, side: 'solid' }, b3: { node: 3, side: 'solid' } },
    nextId: 4,
    bodies: { b1: { material: 'al6061' }, b3: { material: 'al6061' } },
  };
  const evaluated = evaluateDoc(doc, 20);
  assert.ok(evaluated.ok);
  const html = renderInspector({ doc, bodies: evaluated.bodies, selectedBodies: [] });
  assert.match(html, /PART · 2 bodies/);
  assert.match(html, /Mass <b>5\.4 g<\/b>/);
  assert.match(html, /Centre of mass <b>20, 5, 5<\/b>/);
  assert.doesNotMatch(html, /PARTIAL|INCOMPLETE|Excluded|Unavailable/);
});
