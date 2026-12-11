import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type BodyRef, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { featureId } from '../src/engine/ids';
import { deleteFeature, moveFeature } from '../src/chat/features';
import {
  buildHistoryFocusOrder,
  createHistoryDisplayGroup,
  expandGroupForNode,
  projectHistoryDisplayItems,
  renameHistoryDisplayGroup,
  stepHistoryKeyboardFocus,
  toggleHistoryDisplayGroupCollapsed,
  ungroupHistoryDisplayGroup,
  type HistoryDisplayGroup,
} from '../src/app';

/**
 * Builds a complex 30-visible-step (40-node) single-part CNC machined actuator mounting bracket
 * across 3 logical manufacturing stages:
 *   Stage 1 ("베이스 가공"): Base plate + left/right mounting pads + center rib + actuator hub + front stiffener flange (11 visible steps)
 *   Stage 2 ("장착 홀"): 4x countersunk M6 mounting holes + center Ø12 shaft bore + 2x dowel pin holes + 2x sensor mount holes (9 visible steps)
 *   Stage 3 ("마감"): 2x weight-relief pockets + 2x corner clearance notches + top sensor recess (10 visible steps)
 * Evaluates to 1 complex manifold solid B-Rep body.
 */
function buildComplex30StepMachinedBracket(): {
  doc: StudioDoc;
  visibleIndices: number[];
  stageRanges: {
    base: [number, number];
    mounting: [number, number];
    finish: [number, number];
  };
} {
  let doc = emptyDoc();
  const visibleIndices: number[] = [];
  let currentBody: BodyRef | null = null;

  const addBase = (x0: number, y0: number, x1: number, y1: number, z0: number, height: number) => {
    const sk = doc.nodes.length;
    doc = withNode(doc, {
      kind: 'sketch',
      profile: 'polygon',
      plane: { origin: [0, 0, z0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
    });
    const ex = doc.nodes.length;
    doc = withNode(doc, { kind: 'extrude', sketch: sk, height });
    visibleIndices.push(ex);
    if (!currentBody) {
      currentBody = { node: ex, side: 'solid' };
      return ex;
    }
    const un = doc.nodes.length;
    doc = withNode(doc, { kind: 'union', left: currentBody, right: { node: ex, side: 'solid' } });
    visibleIndices.push(un);
    currentBody = { node: un, side: 'solid' };
    return un;
  };

  const addHole = (cx: number, cy: number, radius: number, countersink?: number) => {
    assert.ok(currentBody);
    const hIdx = doc.nodes.length;
    doc = withNode(doc, {
      kind: 'hole',
      parent: currentBody,
      center: [cx, cy],
      radius,
      ...(countersink ? { countersink } : {}),
    });
    visibleIndices.push(hIdx);
    currentBody = { node: hIdx, side: 'solid' };
    return hIdx;
  };

  const addCut = (x0: number, y0: number, x1: number, y1: number, z0: number, height: number) => {
    assert.ok(currentBody);
    const sk = doc.nodes.length;
    doc = withNode(doc, {
      kind: 'sketch',
      profile: 'polygon',
      plane: { origin: [0, 0, z0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
    });
    const tool = doc.nodes.length;
    doc = withNode(doc, { kind: 'extrude', sketch: sk, height });
    visibleIndices.push(tool);
    const diff = doc.nodes.length;
    doc = withNode(doc, { kind: 'difference', parent: currentBody, tool: { node: tool, side: 'solid' } });
    visibleIndices.push(diff);
    currentBody = { node: diff, side: 'solid' };
    return diff;
  };

  // Stage 1: 베이스 가공 (11 visible steps)
  const b0 = addBase(0, 0, 140, 80, 0, 10);              // Base plate 140×80×10
  addBase(10, 10, 42, 70, 9.5, 8.5);                     // Left mounting pad
  addBase(98, 10, 130, 70, 9.5, 8.5);                    // Right mounting pad
  addBase(40, 32, 100, 48, 9.5, 6.5);                    // Center stiffening rib
  addBase(58, 18, 82, 62, 9.5, 12.5);                    // Central actuator hub
  const bLast = addBase(40, 10, 100, 16, 9.5, 5.5);      // Front stiffener flange

  // Stage 2: 장착 홀 (9 visible steps)
  const m0 = addHole(20, 22, 3.2, 9.5);                  // Left-front M6 csk
  addHole(20, 58, 3.2, 9.5);                             // Left-rear M6 csk
  addHole(120, 22, 3.2, 9.5);                            // Right-front M6 csk
  addHole(120, 58, 3.2, 9.5);                            // Right-rear M6 csk
  addHole(70, 40, 6.0);                                  // Center Ø12 shaft bore
  addHole(34, 40, 2.75);                                 // Left Ø5.5 dowel pin
  addHole(106, 40, 2.75);                                // Right Ø5.5 dowel pin
  addHole(50, 24, 2.2);                                  // Left sensor mount M4
  const mLast = addHole(90, 24, 2.2);                    // Right sensor mount M4

  // Stage 3: 마감 (10 visible steps)
  const f0 = addCut(46, 54, 56, 72, -1, 14);             // Left cable pass-through pocket
  addCut(84, 54, 94, 72, -1, 14);                        // Right weight-relief pocket
  addCut(-1, -1, 8, 8, -1, 14);                          // Front-left corner notch
  addCut(132, -1, 141, 8, -1, 14);                       // Front-right corner notch
  const fLast = addCut(64, 21, 76, 29, 16, 8);           // Top sensor recess

  assert.equal(visibleIndices.length, 30, 'Expected 30 visible history steps');
  return {
    doc,
    visibleIndices,
    stageRanges: {
      base: [b0, bLast],
      mounting: [m0, mLast],
      finish: [f0 - 1, fLast], // f0 is difference; f0 - 1 is its tool extrude
    },
  };
}

test('#764: 30-step machined bracket display groups keep geometry, node IDs & Undo invariant, support rename/collapse/jump/keyboard/reorder/Undo', () => {
  const { doc, visibleIndices, stageRanges } = buildComplex30StepMachinedBracket();
  const docJsonBefore = JSON.stringify(doc);

  // 1. Evaluate real 3D B-Rep baseline volume & topology.
  const evalBefore = evaluateDoc(doc);
  assert.equal(evalBefore.ok, true, evalBefore.ok ? "" : JSON.stringify(evalBefore.error)); assert.equal(evalBefore.bodies.length, 1, '30-step bracket must evaluate to 1 solid B-Rep body');
  const volBefore = evalBefore.bodies[0].volume;
  assert.ok(volBefore > 90000 && volBefore < 180000, `Expected realistic bracket volume, got ${volBefore}`);

  // 2. Create 3 named contiguous display groups: 베이스 / 체결 / 마감.
  let groups: readonly HistoryDisplayGroup[] = [];
  const g1 = createHistoryDisplayGroup(doc, visibleIndices, groups, {
    id: 'grp_base',
    name: '베이스',
    startIndex: stageRanges.base[0],
    endIndex: stageRanges.base[1],
  });
  assert.equal(g1.ok, true);
  if (!g1.ok) return;
  groups = g1.groups;

  const g2 = createHistoryDisplayGroup(doc, visibleIndices, groups, {
    id: 'grp_mount',
    name: '체결',
    startIndex: stageRanges.mounting[0],
    endIndex: stageRanges.mounting[1],
  });
  assert.equal(g2.ok, true);
  if (!g2.ok) return;
  groups = g2.groups;

  const g3 = createHistoryDisplayGroup(doc, visibleIndices, groups, {
    id: 'grp_finish',
    name: '마감',
    startIndex: stageRanges.finish[0],
    endIndex: stageRanges.finish[1],
  });
  assert.equal(g3.ok, true);
  if (!g3.ok) return;
  groups = g3.groups;

  // Reject overlapping / nested group creation and blank names.
  const overlapAttempt = createHistoryDisplayGroup(doc, visibleIndices, groups, {
    name: '중첩금지',
    startIndex: stageRanges.base[1],
    endIndex: stageRanges.mounting[0],
  });
  assert.equal(overlapAttempt.ok, false);
  const blankAttempt = createHistoryDisplayGroup(doc, visibleIndices, groups, {
    name: '   ',
    startIndex: stageRanges.base[0],
    endIndex: stageRanges.base[0],
  });
  assert.equal(blankAttempt.ok, false);

  // 3. Rename '베이스' -> '베이스 가공', collapse 베이스 가공 & 마감, verify exact doc/geometry invariance.
  const renamed = renameHistoryDisplayGroup(groups, 'grp_base', '베이스 가공');
  assert.equal(renamed.ok, true);
  if (!renamed.ok) return;
  groups = toggleHistoryDisplayGroupCollapsed(renamed.groups, 'grp_base', true);
  groups = toggleHistoryDisplayGroupCollapsed(groups, 'grp_finish', true);

  assert.equal(JSON.stringify(doc), docJsonBefore, 'Display grouping MUST NOT mutate StudioDoc');
  const evalAfter = evaluateDoc(doc);
  assert.equal(evalAfter.bodies[0].volume, volBefore, '3D B-Rep volume must be bit-identical after grouping');

  // 4. Verify keyboard navigation skips collapsed children and traverses expanded children.
  const projCollapsed = projectHistoryDisplayItems(doc, visibleIndices, groups);
  assert.equal(projCollapsed.activeGroupCount, 3);
  assert.equal(projCollapsed.totalGroupedSteps, 30);
  const focusOrder = buildHistoryFocusOrder(projCollapsed.items);
  // grp_base (collapsed: 1 header) + grp_mount (expanded: 1 header + 9 hole steps) + grp_finish (collapsed: 1 header) = 12 focus stops
  assert.equal(focusOrder.length, 12);
  assert.equal(focusOrder[0], 'group:grp_base');
  assert.equal(focusOrder[1], 'group:grp_mount');
  assert.equal(focusOrder[2], `step:${stageRanges.mounting[0]}`);
  assert.equal(focusOrder[11], 'group:grp_finish');
  assert.equal(stepHistoryKeyboardFocus(projCollapsed.items, 'group:grp_base', 1), 'group:grp_mount');
  assert.equal(stepHistoryKeyboardFocus(projCollapsed.items, 'group:grp_mount', -1), 'group:grp_base');

  // 5. Filter by group name ("마감") isolates the exact stage.
  const filteredFinish = projectHistoryDisplayItems(doc, visibleIndices, groups, { query: '마감' });
  assert.equal(filteredFinish.items.length, 1);
  assert.equal(filteredFinish.items[0].kind, 'group');
  if (filteredFinish.items[0].kind === 'group') {
    assert.equal(filteredFinish.items[0].group.name, '마감');
    assert.equal(filteredFinish.items[0].memberIndices.length, 10);
  }

  // 6. Suppress a feature inside collapsed '마감' group & test Jump-to-Issue auto-expands containing group.
  const suppressedTargetIdx = stageRanges.finish[1];
  const docWithSuppressed: StudioDoc = {
    ...doc,
    nodes: doc.nodes.map((n, idx) => (idx === suppressedTargetIdx ? ({ ...n, suppressed: true } as ModelNode) : n)),
  };
  const projIssue = projectHistoryDisplayItems(docWithSuppressed, visibleIndices, groups);
  assert.equal(projIssue.issueTargets.length, 1);
  assert.equal(projIssue.issueTargets[0].index, suppressedTargetIdx);
  assert.equal(projIssue.issueTargets[0].groupId, 'grp_finish');
  assert.equal(projIssue.issueTargets[0].reason, 'suppressed');

  const expandedForJump = expandGroupForNode(docWithSuppressed, groups, suppressedTargetIdx);
  assert.equal(expandedForJump.find(g => g.id === 'grp_finish')?.collapsed, false, 'Jump must auto-expand containing collapsed group');

  // 7. Reorder & Delete a feature -> verify stable featureId ownership + contiguity invariant + Undo restoration!
  const targetMountFeatureId = featureId(doc.nodes, stageRanges.mounting[0]);
  const moved = moveFeature(doc, stageRanges.mounting[1], -1);
  if ('doc' in moved) {
    const movedVisible = moved.doc.nodes
      .map((n, idx) => (n.kind === 'sketch' || n.kind === 'driven-sketch' ? -1 : idx))
      .filter(i => i >= 0);
    const projMoved = projectHistoryDisplayItems(moved.doc, movedVisible, groups);
    const seenNodeIndices = new Set<number>();
    for (const item of projMoved.items) {
      if (item.kind === 'group') {
        for (const idx of item.memberIndices) {
          assert.equal(seenNodeIndices.has(idx), false);
          seenNodeIndices.add(idx);
        }
      } else {
        assert.equal(seenNodeIndices.has(item.index), false);
        seenNodeIndices.add(item.index);
      }
    }
    assert.equal(seenNodeIndices.size, movedVisible.length);
  }

  // Delete last finish difference step -> group shrinks cleanly while keeping exact surviving stable IDs.
  const del = deleteFeature(doc, stageRanges.finish[1]);
  assert.equal('doc' in del, true);
  if ('doc' in del) {
    const delVisible = del.doc.nodes
      .map((n, idx) => (n.kind === 'sketch' || n.kind === 'driven-sketch' ? -1 : idx))
      .filter(i => i >= 0);
    const projDel = projectHistoryDisplayItems(del.doc, delVisible, groups);
    const finishItem = projDel.items.find(it => it.kind === 'group' && it.group.id === 'grp_finish');
    assert.ok(finishItem && finishItem.kind === 'group');
    assert.equal(finishItem.memberIndices.length, 9);
    const mountItem = projDel.items.find(it => it.kind === 'group' && it.group.id === 'grp_mount');
    assert.ok(mountItem && mountItem.kind === 'group');
    assert.ok(mountItem.memberFeatureIds.includes(targetMountFeatureId));
  }

  // Undo back to original `doc`: all 10 original stable feature IDs immediately rejoin '마감'!
  const projUndone = projectHistoryDisplayItems(doc, visibleIndices, groups);
  const restoredFinish = projUndone.items.find(it => it.kind === 'group' && it.group.id === 'grp_finish');
  assert.ok(restoredFinish && restoredFinish.kind === 'group');
  assert.equal(restoredFinish.memberIndices.length, 10);

  // 8. Ungroup '마감' leaves all 10 finish features intact as individual steps.
  const ungrouped = ungroupHistoryDisplayGroup(groups, 'grp_finish');
  assert.equal(ungrouped.length, 2);
  const projUngrouped = projectHistoryDisplayItems(doc, visibleIndices, ungrouped);
  assert.equal(projUngrouped.activeGroupCount, 2);
  assert.equal(projUngrouped.items.filter(it => it.kind === 'step').length, 10);
});
