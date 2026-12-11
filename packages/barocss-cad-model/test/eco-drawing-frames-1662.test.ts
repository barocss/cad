import assert from 'node:assert/strict';
import test from 'node:test';
import { bomViewOf, deriveBom } from '../src/bom/core';
import { computeEcoRevisionDiff } from '../src/bom/ecoDiff';
import { drawingInputs } from '../src/chat/drawing';
import type { DrawingFrame } from '../src/doc/drawingTypes';
import type { StudioDoc } from '../src/doc/types';
import { issueContext } from '../src/drawing/issues';
import { defaultDrawing } from '../src/drawing/types';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { evaluateDoc } from '../src/engine/evaluate';
import { sheetSvg } from '../src/io/svg';

function makeMachinedPlateWithFrames(frames: DrawingFrame[]): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nextId: 4,
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 12 },
      { id: 'n2', kind: 'hole', parent: { node: 1, side: 'solid' }, face: 'n1.top', center: [15, 20], radius: 3 },
      { id: 'n3', kind: 'hole', parent: { node: 2, side: 'solid' }, face: 'n1.top', center: [45, 20], radius: 3 },
    ],
    outputs: { plate: { node: 3, side: 'solid' } },
    drawing: {
      ...defaultDrawing(),
      tolerancing: 'geometric',
      frames,
    },
  };
}

async function roundTrip(doc: StudioDoc): Promise<StudioDoc> {
  const bytes = encodeStudioFile(doc);
  const opened = await readStudioFile(bytes);
  assert.ok('doc' in opened, 'error' in opened ? opened.error : '');
  return opened.doc;
}

function renderDrawingSvg(doc: StudioDoc): string {
  const settings = doc.drawing ?? defaultDrawing();
  const input = drawingInputs(doc);
  assert.ok(!('error' in input), 'error' in input ? input.error : '');
  const ctx = issueContext({ ...input, settings });
  return sheetSvg(ctx.sheet, 'plate');
}

function bomFor(doc: StudioDoc) {
  return deriveBom(bomViewOf(doc, d => evaluateDoc(d, 1)));
}

test('#1662: computeEcoRevisionDiff reports drawing flatness tolerance changes, removals, additions, and ignores pure reordering (verified against native reopen + drawing SVG)', async () => {
  const frame010: DrawingFrame = {
    id: 'fcf-flatness-top',
    characteristic: 'flatness',
    value: 0.1,
    datums: [],
    view: 'front',
    place: [30, 18],
  };
  const frame030: DrawingFrame = {
    ...frame010,
    value: 0.3,
  };
  const frameParallel: DrawingFrame = {
    id: 'fcf-parallel-bot',
    characteristic: 'parallelism',
    value: 0.05,
    datums: ['A'],
    view: 'front',
    place: [30, -8],
  };

  // Native Save -> Fresh Open round-trip for all three baseline variants
  const doc010 = await roundTrip(makeMachinedPlateWithFrames([frame010]));
  const doc010Copy = await roundTrip(makeMachinedPlateWithFrames([{
    place: [30, 18],
    view: 'front',
    datums: [],
    value: 0.1,
    characteristic: 'flatness',
    id: 'fcf-flatness-top',
  } as DrawingFrame]));
  const doc030 = await roundTrip(makeMachinedPlateWithFrames([frame030]));
  const docRemoved = await roundTrip(makeMachinedPlateWithFrames([]));

  // Independent real drawing SVG check: 0.10 / 0.30 / removed actually differ in rendered SVG
  const svg010 = renderDrawingSvg(doc010);
  const svg030 = renderDrawingSvg(doc030);
  const svgRemoved = renderDrawingSvg(docRemoved);
  assert.ok(svg010.includes('>0.1<'), 'expected 0.1 flatness callout in baseline SVG');
  assert.ok(svg030.includes('>0.3<'), 'expected 0.3 flatness callout in modified SVG');
  assert.ok(!svgRemoved.includes('>0.1<') && !svgRemoved.includes('>0.3<'), 'expected removed flatness frame absent from SVG');
  assert.notEqual(svg010, svg030);
  assert.notEqual(svg010, svgRemoved);

  const bom010 = bomFor(doc010);
  const bom030 = bomFor(doc030);
  const bomRemoved = bomFor(docRemoved);

  // 1. Identical document control (even with different JSON key order) -> 0 ECO changes
  const sameDiff = computeEcoRevisionDiff(doc010, doc010Copy, bom010, bom010);
  assert.equal(sameDiff.hasChanges, false);
  assert.equal(sameDiff.drawingFrames.length, 0);
  assert.equal(sameDiff.summary, 'No ECO changes');

  // 2. Flatness 0.10 -> 0.30 mm -> 1 modified drawing frame with stable id and before/after tolerance
  const changedDiff = computeEcoRevisionDiff(doc010, doc030, bom010, bom030);
  assert.equal(changedDiff.hasChanges, true);
  assert.equal(changedDiff.features.length, 0, 'geometry nodes are unchanged');
  assert.equal(changedDiff.drawingFrames.length, 1);
  assert.deepEqual(changedDiff.drawingFrames[0], {
    id: 'fcf-flatness-top',
    status: 'changed',
    characteristicBefore: 'flatness',
    characteristicAfter: 'flatness',
    toleranceBefore: 0.1,
    toleranceAfter: 0.3,
    toleranceDelta: 0.2,
  });
  assert.match(changedDiff.summary, /1 drawing frame/);

  // 3. Flatness frame removed -> 1 removed drawing frame with stable id and before tolerance
  const removedDiff = computeEcoRevisionDiff(doc010, docRemoved, bom010, bomRemoved);
  assert.equal(removedDiff.hasChanges, true);
  assert.equal(removedDiff.drawingFrames.length, 1);
  assert.deepEqual(removedDiff.drawingFrames[0], {
    id: 'fcf-flatness-top',
    status: 'removed',
    characteristicBefore: 'flatness',
    characteristicAfter: null,
    toleranceBefore: 0.1,
    toleranceAfter: null,
    toleranceDelta: null,
  });
  assert.match(removedDiff.summary, /1 drawing frame/);

  // 4. Frame added control -> 1 added drawing frame
  const docTwo = await roundTrip(makeMachinedPlateWithFrames([frame010, frameParallel]));
  const addedDiff = computeEcoRevisionDiff(doc010, docTwo, bom010, bom010);
  assert.equal(addedDiff.hasChanges, true);
  assert.equal(addedDiff.drawingFrames.length, 1);
  assert.deepEqual(addedDiff.drawingFrames[0], {
    id: 'fcf-parallel-bot',
    status: 'added',
    characteristicBefore: null,
    characteristicAfter: 'parallelism',
    toleranceBefore: null,
    toleranceAfter: 0.05,
    toleranceDelta: null,
  });

  // 5. Pure reordering control ([f1, f2] -> [f2, f1]) -> 0 changes
  const docTwoReordered = await roundTrip(makeMachinedPlateWithFrames([frameParallel, frame010]));
  const reorderDiff = computeEcoRevisionDiff(docTwo, docTwoReordered, bom010, bom010);
  assert.equal(reorderDiff.hasChanges, false);
  assert.equal(reorderDiff.drawingFrames.length, 0);
  assert.equal(reorderDiff.summary, 'No ECO changes');
});
