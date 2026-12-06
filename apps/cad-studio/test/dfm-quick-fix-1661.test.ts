import assert from 'node:assert/strict';
import test from 'node:test';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, revisionOf } from '@barocss/cad-model/engine';
import { extractDfmSpatialPins, printability } from '@barocss/cad-model/mfg';
import { computeDesignHealth } from '../src/app/designHealth';
import { executeHealthQuickFix, resolveHealthQuickFixProposal } from '../src/app/healthQuickFix';
import type { StudioNotice } from '../src/app/studioNotice';
import { printOpenSurfaceWarnings } from '../src/viewport/printSettings';

function makeBracketAndOversizedPartDoc(): StudioDoc {
  // Left body (b2): 40x30x10 mm bracket with Ø1 mm through hole (radius 0.5 mm -> triggers DFM hole rule, fixable to Ø2 mm).
  // Right body (b4): oversized 300x300x10 mm plate (exceeds default 220x220x250 mm print bed -> build-volume warning, no quick fix).
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    process: 'fdm',
    printer: 'fdm-220',
    print: { direction: [0, 0, 1] },
    parameters: {},
    nextId: 5,
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-60, -15], max: [-20, 15] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
      { id: 'n2', kind: 'hole', parent: { node: 1, side: 'solid' }, face: 'n1.top', center: [-40, 0], radius: 0.5 },
      { id: 'n3', kind: 'sketch', profile: 'rectangle', min: [10, -150], max: [310, 150] },
      { id: 'n4', kind: 'extrude', sketch: 3, height: 10 },
    ],
    outputs: {
      bracket: { node: 2, side: 'solid' },
      oversized: { node: 4, side: 'solid' },
    },
  };
}

function makeBracketAndOpenSurfaceDoc(): StudioDoc {
  // Exact #1661 desktop reproduction:
  // Left body (b2): 40x30x10 mm bracket with Ø1 mm through hole (radius 0.5 mm).
  // Right bodies: solid block (b4) + open surface patch (b5, 4 boundary edges -> "Open surface included" warning).
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    process: 'fdm',
    printer: 'fdm-220',
    print: { direction: [0, 0, 1] },
    parameters: {},
    nextId: 6,
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-55, -15], max: [-15, 15] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
      { id: 'n2', kind: 'hole', parent: { node: 1, side: 'solid' }, face: 'n1.top', center: [-35, 0], radius: 0.5 },
      { id: 'n3', kind: 'sketch', profile: 'rectangle', min: [15, -15], max: [55, 15] },
      { id: 'n4', kind: 'extrude', sketch: 3, height: 10 },
      {
        id: 'n5',
        kind: 'surface-patch',
        version: 1,
        curves: [
          { kind: 'curve', id: 'e0', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[15, -15, 14], [55, -15, 14]], weights: [1, 1] },
          { kind: 'curve', id: 'e1', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[55, -15, 14], [55, 15, 14]], weights: [1, 1] },
          { kind: 'curve', id: 'e2', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[55, 15, 14], [15, 15, 14]], weights: [1, 1] },
          { kind: 'curve', id: 'e3', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[15, 15, 14], [15, -15, 14]], weights: [1, 1] },
        ],
      },
    ],
    outputs: {
      bracket: { node: 2, side: 'solid' },
      block: { node: 4, side: 'solid' },
    },
  };
}

test('#1661: Open surface warning and build-volume warning never bind to or edit another body hole', async () => {
  const doc = makeBracketAndOversizedPartDoc();
  const ev = evaluateDoc(doc, 1);
  assert.equal(ev.ok, true, ev.ok ? '' : ev.error.detail);
  const rev = revisionOf(doc);
  const report = await printability(doc, ev.bodies, async () => null);
  const pins = extractDfmSpatialPins(doc, ev.bodies, report);

  const openSurfaceWarning = 'Open surface included: Sheet body (b4) has 4 open boundary edges and is excluded from slicing.';
  const health = computeDesignHealth({
    doc,
    bodies: ev.bodies,
    printWarnings: [openSurfaceWarning],
    dfmPins: pins,
    docRevision: rev,
  });

  // 1. Open surface warning MUST NOT expose quickFix, and executing quick fix on it MUST refuse with zero mutation
  const openItem = health.items.find(item => item.detail.includes('Open surface included'));
  assert.ok(openItem, 'expected Open surface included item in design health');
  assert.equal(openItem.quickFix, undefined, 'Open surface included warning must not expose a Quick fix binding');

  const toasts: StudioNotice[] = [];
  let committedDoc: StudioDoc | null = null;
  const openExec = await executeHealthQuickFix({
    item: openItem,
    doc,
    bodies: ev.bodies,
    currentRevision: rev,
    resolvePins: async () => pins,
    commit: next => { committedDoc = next; return true; },
    setToast: notice => toasts.push(notice),
  });
  assert.equal(openExec.ok, false);
  assert.equal(openExec.committed, false);
  assert.equal(committedDoc, null, 'Open surface quick-fix attempt must never mutate or commit the document');
  assert.equal((doc.nodes[2] as { radius: number }).radius, 0.5);
  assert.equal(toasts.at(-1)?.title, 'No deterministic quick fix');

  // 2. Oversized build-volume warning (`bed-fit` rule) MUST NOT expose quickFix or touch the Ø1 mm hole on the bracket
  const fitItem = health.items.find(item => item.id.startsWith('dfm:bed-fit:'));
  assert.ok(fitItem, 'expected build-volume fit warning in design health');
  assert.equal(fitItem.quickFix, undefined, 'Build-volume warning has no deterministic quick fix');
  const fitExec = await executeHealthQuickFix({
    item: fitItem,
    doc,
    bodies: ev.bodies,
    currentRevision: rev,
    resolvePins: async () => pins,
    commit: next => { committedDoc = next; return true; },
    setToast: notice => toasts.push(notice),
  });
  assert.equal(fitExec.ok, false);
  assert.equal(committedDoc, null, 'Build-volume warning must never trigger the bracket hole fix');

  // 3. Hole warning on the bracket DOES expose a target-bound quickFix and widens ONLY the bracket hole Ø1 -> Ø2 mm
  const holeItem = health.items.find(item => item.id.startsWith('dfm:hole:'));
  assert.ok(holeItem, 'expected hole warning in design health');
  assert.ok(holeItem.quickFix, 'expected target-bound quickFix on hole warning');
  assert.equal(holeItem.quickFix.ruleId, 'hole');
  assert.equal(holeItem.quickFix.revision, rev);
  assert.match(holeItem.quickFix.label, /Widen hole to Ø2 mm/);

  // 4. Stale revision refusal: changing revision blocks execution without editing
  const staleRes = resolveHealthQuickFixProposal(holeItem, pins, `${rev}-stale`);
  assert.equal(staleRes.ok, false);
  assert.match(staleRes.reason ?? '', /earlier model revision/i);

  // 5. Rejected commit (`commit` returns false) MUST NOT show "Quick fix applied"
  toasts.length = 0;
  const rejectedCommit = await executeHealthQuickFix({
    item: holeItem,
    doc,
    bodies: ev.bodies,
    currentRevision: rev,
    resolvePins: async () => pins,
    commit: () => false,
    setToast: notice => toasts.push(notice),
  });
  assert.equal(rejectedCommit.ok, false);
  assert.equal(rejectedCommit.committed, false);
  assert.equal(toasts.at(-1)?.title, 'Quick fix not applied');
  assert.notEqual(toasts.at(-1)?.title, 'Quick fix applied');

  // 6. Accepted commit widens ONLY the bracket hole (radius 0.5 -> 1.0) and leaves the oversized body untouched
  toasts.length = 0;
  const appliedExec = await executeHealthQuickFix({
    item: holeItem,
    doc,
    bodies: ev.bodies,
    currentRevision: rev,
    resolvePins: async () => pins,
    commit: next => { committedDoc = next; return true; },
    setToast: notice => toasts.push(notice),
  });
  assert.equal(appliedExec.ok, true);
  assert.equal(appliedExec.committed, true);
  assert.ok(committedDoc);
  assert.equal((committedDoc.nodes[2] as { radius: number }).radius, 1);
  assert.deepEqual(committedDoc.nodes[3], doc.nodes[3], 'unrelated right body sketch must remain identical');
  assert.deepEqual(committedDoc.nodes[4], doc.nodes[4], 'unrelated right body extrude must remain identical');
  assert.equal(toasts.at(-1)?.title, 'Quick fix applied');
});

test('#1661: real bracket + open surface model preserves open surface on refusal and fixes only bracket hole', async () => {
  const doc = makeBracketAndOpenSurfaceDoc();
  const ev = evaluateDoc(doc, 1);
  assert.equal(ev.ok, true, ev.ok ? '' : ev.error.detail);
  const rev = revisionOf(doc);
  const report = await printability(doc, ev.bodies, async () => null);
  const pins = extractDfmSpatialPins(doc, ev.bodies, report);
  const openWarnings = printOpenSurfaceWarnings(doc, ev.bodies);
  assert.ok(openWarnings.length >= 1, 'expected open surface body in two-body scene');

  const health = computeDesignHealth({
    doc,
    bodies: ev.bodies,
    printWarnings: openWarnings,
    dfmPins: pins,
    docRevision: rev,
  });
  const openItem = health.items.find(i => i.id.startsWith('dfm:open-surface:'));
  const holeItem = health.items.find(i => i.id.startsWith('dfm:hole:'));
  assert.ok(openItem && holeItem);
  assert.equal(openItem.quickFix, undefined);
  assert.ok(holeItem.quickFix);

  let mutated: StudioDoc | null = null;
  const openRes = await executeHealthQuickFix({
    item: openItem,
    doc,
    bodies: ev.bodies,
    currentRevision: rev,
    resolvePins: async () => pins,
    commit: next => { mutated = next; return true; },
    setToast: () => {},
  });
  assert.equal(openRes.ok, false);
  assert.equal(mutated, null);

  const holeRes = await executeHealthQuickFix({
    item: holeItem,
    doc,
    bodies: ev.bodies,
    currentRevision: rev,
    resolvePins: async () => pins,
    commit: next => { mutated = next; return true; },
    setToast: () => {},
  });
  assert.equal(holeRes.ok, true);
  assert.ok(mutated);
  assert.equal((mutated.nodes[2] as { radius: number }).radius, 1);
  assert.deepEqual(mutated.nodes[4], doc.nodes[4]);
  assert.deepEqual(mutated.nodes[5], doc.nodes[5]);
});
