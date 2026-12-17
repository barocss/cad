import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '../src/engine/evaluate';
import {
  generateAndCheckPcbEnclosureDraft,
  generatePcbEnclosureDraft,
  inferNearestBoardEdge,
  type PcbEnclosureDraftInput,
} from '../src/io/pcbEnclosureDraft';

const SAMPLE_BOARD: PcbEnclosureDraftInput = {
  id: 'sample-ctrl-v1',
  name: 'Sample Controller PCB',
  board: {
    widthMM: 80,
    depthMM: 50,
    thicknessMM: 1.6,
    originMM: [0, 0, 0],
    targetName: 'PCB_Board',
  },
  mountingHoles: [
    { id: 'MH1', xMM: 5, yMM: 5, diameterMM: 3.2 },
    { id: 'MH2', xMM: 75, yMM: 5, diameterMM: 3.2 },
    { id: 'MH3', xMM: 75, yMM: 45, diameterMM: 3.2 },
    { id: 'MH4', xMM: 5, yMM: 45, diameterMM: 3.2 },
  ],
  connectorPorts: [
    {
      refdes: 'J1',
      edge: '-Y',
      centerAlongEdgeMM: 40,
      widthMM: 9.0,
      heightMM: 3.4,
      cutoutMarginMM: 0.5,
    },
  ],
  tallestComponentHeightMM: 8.0,
  tallestComponentRefdes: 'C1',
};

test('generatePcbEnclosureDraft builds tray dimensions, 4 standoffs, and connector cutout for sample board', () => {
  const draft = generatePcbEnclosureDraft(SAMPLE_BOARD, {
    wallThicknessMM: 2.5,
    floorThicknessMM: 2.5,
    boardClearanceMM: 1.0,
    standoffHeightMM: 4.0,
    lidClearanceMM: 2.0,
    extraCavityHeightMM: 2.0,
  });

  // Outer XY: (80 + 2*1 + 2*2.5) = 87, (50 + 2*1 + 2*2.5) = 57
  assert.deepEqual(draft.trayDimensionsMM.outerSizeMM, [87, 57, 20.1]);
  assert.deepEqual(draft.trayDimensionsMM.innerSizeMM, [82, 52, 17.6]);
  assert.equal(draft.trayDimensionsMM.standoffTopZMM, 6.5);
  assert.equal(draft.trayDimensionsMM.lidInnerZMM, 18.1);

  assert.equal(draft.standoffs.length, 4);
  for (const so of draft.standoffs) {
    assert.equal(so.boreDiameterMM, 3.2);
    assert.equal(so.outerDiameterMM, 6.0);
    assert.equal(so.topZMM, 6.5);
  }

  assert.equal(draft.cutouts.length, 1);
  assert.equal(draft.cutouts[0].refdes, 'J1');
  assert.equal(draft.cutouts[0].edge, '-Y');
  assert.deepEqual(draft.cutouts[0].wallSpanMM, [-3.5, -1.0]);
  assert.deepEqual(draft.cutouts[0].openingSizeUVMM, [10.0, 4.4]);
  assert.equal(draft.warnings.length, 0);

  // Fit spec tracks generated geometry 1:1
  assert.equal(draft.fitSpec.version, 1);
  assert.equal(draft.fitSpec.mountingHoles.length, 4);
  assert.equal(draft.fitSpec.connectorPorts.length, 1);
  assert.equal(draft.fitSpec.connectorPorts[0].connectorRefdes, 'J1');
  assert.equal(draft.fitSpec.datum.standoffTopZMM, 6.5);
});

test('generateAndCheckPcbEnclosureDraft evaluates solid tray and returns explicit pass/untested fit checks', () => {
  const result = generateAndCheckPcbEnclosureDraft(SAMPLE_BOARD, {
    wallThicknessMM: 2.5,
    floorThicknessMM: 2.5,
    boardClearanceMM: 1.0,
    standoffHeightMM: 4.0,
    lidClearanceMM: 2.0,
    extraCavityHeightMM: 2.0,
  });

  const evaluated = evaluateDoc(result.doc, 1);
  assert.equal(evaluated.ok, true);
  if (!evaluated.ok) return;
  assert.equal(evaluated.bodies.length, 1);
  assert.ok(evaluated.bodies[0].mesh.positions.length > 0, 'tray mesh should be non-empty');

  const { fitReport } = result;
  assert.equal(fitReport.readOnly, true);
  assert.ok(['pass', 'untested'].includes(fitReport.fitStatus), `unexpected fitStatus: ${fitReport.fitStatus}`);
  assert.ok(['pass', 'untested'].includes(fitReport.datumCheck.status));
  assert.ok(['pass', 'untested'].includes(fitReport.lidClearance.status));

  assert.equal(fitReport.mountingHoles.length, 4);
  for (const h of fitReport.mountingHoles) {
    assert.ok(['pass', 'untested'].includes(h.status), `hole ${h.id} status=${h.status}: ${h.reason}`);
  }

  assert.equal(fitReport.connectorPorts.length, 1);
  for (const p of fitReport.connectorPorts) {
    assert.ok(['pass', 'untested'].includes(p.status), `port ${p.id} status=${p.status}: ${p.reason}`);
  }
});

test('inferNearestBoardEdge selects closest edge across all four sides', () => {
  const board = { widthMM: 80, depthMM: 50, originMM: [0, 0, 0] as const };
  assert.equal(inferNearestBoardEdge(board, [40, 1]), '-Y');
  assert.equal(inferNearestBoardEdge(board, [40, 49]), '+Y');
  assert.equal(inferNearestBoardEdge(board, [2, 25]), '-X');
  assert.equal(inferNearestBoardEdge(board, [78, 25]), '+X');
});
