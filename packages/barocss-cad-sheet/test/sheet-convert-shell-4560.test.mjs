import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf } from '@barocss/cad';
import { measureSheetBody, registerCadSheetOperations } from '../src/index.ts';

registerCadSheetOperations();

test('#4560: sheet-convert on shelled open-top box detects wall thickness (2mm) matching measureSheetBody instead of box height (40mm)', () => {
  const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'rectangle', min: [0, 0], max: [100, 80] },
      { id: 'bx', kind: 'extrude', sketch: 'sk', height: 40 },
      { id: 'sh', kind: 'shell', target: 'bx', open: ['bx.top'], thickness: 2 },
      { id: 'cv', kind: 'sheet-convert', target: 'sh', face: 'bx.bottom', bendRadius: 2, kFactor: 0.42 },
    ],
  });
  const cvOut = outputOf(res, 'cv');
  const measured = measureSheetBody(cvOut.brep, 'bx.bottom');
  assert.equal(measured.thickness, 2);
  assert.equal(cvOut.sheet?.thickness, 2, 'sheet-convert must detect 2mm wall thickness, not 40mm top rim height');
  assert.equal(cvOut.sheet?.fixedFace, 'bx.bottom');
});
