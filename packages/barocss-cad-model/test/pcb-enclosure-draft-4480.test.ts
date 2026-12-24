import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '../src/engine/evaluate';
import { emptyDoc, withIds } from '../src/doc';
import { checkPcbEnclosureFit } from '../src/io/pcbEnclosureFit';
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

test('#5298: generateAndCheckPcbEnclosureDraft expands outerH above tall RJ45 port and honors bottom-side component standoff clearance', () => {
  const rj45Input: PcbEnclosureDraftInput = {
    id: 'RJ45_BOARD_5298',
    name: '60x40 RJ45 Carrier',
    board: { widthMM: 60, depthMM: 40, thicknessMM: 1.6, originMM: [0, 0, 0] },
    mountingHoles: [
      { id: 'MH1', xMM: 5, yMM: 5, diameterMM: 3.2 },
      { id: 'MH2', xMM: 55, yMM: 5, diameterMM: 3.2 },
      { id: 'MH3', xMM: 55, yMM: 35, diameterMM: 3.2 },
      { id: 'MH4', xMM: 5, yMM: 35, diameterMM: 3.2 },
    ],
    connectorPorts: [
      { refdes: 'J_RJ45', edge: '-Y', centerAlongEdgeMM: 30, widthMM: 16.0, heightMM: 13.5 },
    ],
    tallestComponentHeightMM: 6.0,
    tallestBottomComponentHeightMM: 5.5,
  };

  const result = generateAndCheckPcbEnclosureDraft(rj45Input);

  // Bottom component 5.5 mm + default 1.0 mm clearance -> standoffHeightMM raised from default 4.0 to 6.5 mm
  assert.ok(result.trayDimensionsMM.standoffTopZMM >= 2.0 + 6.5 - 1e-6, `standoffTopZMM=${result.trayDimensionsMM.standoffTopZMM}`);
  // RJ45 cutout top vMax = boardTopZ + 13.5 + 0.5; outerH must keep solid top rim (>= wallT = 2.5 mm) above vMax
  const portCutout = result.cutouts[0];
  const portVMax = portCutout.cutoutBoxMaxMM[2];
  assert.ok(
    result.trayDimensionsMM.outerMaxMM[2] >= portVMax + 2.5 - 1e-6,
    `Expected outerH (${result.trayDimensionsMM.outerMaxMM[2]}) >= portVMax + 2.5 (${portVMax + 2.5})`,
  );
  assert.equal(result.warnings.length, 0, `Unexpected warnings: ${JSON.stringify(result.warnings)}`);

  // Self-fit verification must NOT fail on the RJ45 cutout (no U-shaped top rim cut)
  assert.equal(result.fitReport.connectorPorts.length, 1);
  assert.notEqual(result.fitReport.connectorPorts[0].status, 'fail', `RJ45 port check must not fail: ${result.fitReport.connectorPorts[0].reason}`);
  assert.notEqual(result.fitReport.fitStatus, 'fail', `Expected non-failing fitStatus, got ${result.fitReport.fitStatus}`);

  // Place an actual 16 x 15 x 13.5 mm J_RJ45 connector body on the board to exercise measureWallCutoutOpening directly
  const boardTopZ = result.trayDimensionsMM.standoffTopZMM + 1.6;
  const rj45Doc = withIds({
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [22, -1], max: [38, 14] },
      { kind: 'extrude', sketch: 0, height: 13.5, from: boardTopZ },
    ],
  });
  const trayEval = evaluateDoc(result.doc, 1);
  const rj45Eval = evaluateDoc(rj45Doc, 1);
  assert.ok(trayEval.ok && rj45Eval.ok);
  const asmDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'Enclosure_Base', name: 'Enclosure_Base', doc: result.doc, position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number] },
      { id: 'J_RJ45', name: 'J_RJ45', doc: rj45Doc, position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number] },
    ],
  };
  const fitWithConn = checkPcbEnclosureFit(
    asmDoc,
    { rootBodies: [], instanceBodies: new Map([['Enclosure_Base', trayEval.bodies], ['J_RJ45', rj45Eval.bodies]]) },
    result.fitSpec,
    null,
  );
  const portWithConn = fitWithConn.connectorPorts[0];
  assert.equal(portWithConn.status, 'pass', `Expected RJ45 cutout status=pass, got ${portWithConn.status}: ${portWithConn.reason}`);
  assert.ok(portWithConn.actualOpeningSizeUVMM, 'Expected measured cutout opening size');
  assert.ok(
    Math.abs(portWithConn.actualOpeningSizeUVMM[1] - 14.5) < 0.05,
    `Expected full 14.5 mm RJ45 cutout height (unclipped top rim), got ${portWithConn.actualOpeningSizeUVMM[1]}`,
  );
});
