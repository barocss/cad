import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart, outputOf } from '@barocss/cad';
import {
  BUILTIN_CONNECTOR_ROWS,
  connectorSectionArea,
  getBuiltinConnectorRow,
  connectorRowProblem,
} from '../src/index.ts';
import { registerCadPartsOperations } from '../src/registry.ts';

registerCadPartsOperations();

const D = (features) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const PANEL = [
  { id: 'ps', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] },
  { id: 'p', kind: 'extrude', sketch: 'ps', height: 10 },
];

test('#4481 BUILTIN_CONNECTOR_ROWS are all valid and cite source or flag estimate', () => {
  assert.ok(BUILTIN_CONNECTOR_ROWS.length >= 6);
  const ids = new Set(BUILTIN_CONNECTOR_ROWS.map((r) => r.id));
  assert.ok(ids.has('usb-c-receptacle'));
  assert.ok(ids.has('hdmi-type-a'));
  assert.ok(ids.has('rj45-8p8c'));
  assert.ok(ids.has('usb-a-receptacle'));
  assert.ok(ids.has('dc-barrel-5.5x2.1'));
  assert.ok(ids.has('audio-3.5mm'));

  for (const row of BUILTIN_CONNECTOR_ROWS) {
    assert.equal(connectorRowProblem(row), null, `Row ${row.id} failed validation`);
    assert.equal(
      typeof row.source === 'string',
      row.estimate !== true,
      `Row ${row.id} must have either source or estimate: true`,
    );
  }

  assert.equal(getBuiltinConnectorRow('USB-C-RECEPTACLE')?.id, 'usb-c-receptacle');
  assert.equal(getBuiltinConnectorRow('missing-connector'), undefined);
});

test('#4481 USB-C built-in row creates panel cutout, passes fit check, and keeps source citation', () => {
  const usbC = getBuiltinConnectorRow('usb-c-receptacle');
  assert.ok(usbC);
  assert.equal(usbC.estimate, undefined);
  assert.match(usbC.source ?? '', /USB Type-C/i);

  const s = evaluateCadPart(
    D([
      ...PANEL,
      { id: 'o', kind: 'connector-opening', target: 'p', face: 'p.top', row: usbC, center: [20, 10, 10] },
      { id: 'b', kind: 'connector-body', opening: 'o' },
    ]),
  );
  const o = outputOf(s, 'o');
  const b = outputOf(s, 'b');

  assert.equal(checkBrep(o.brep).valid, true);
  assert.equal(checkBrep(b.brep).valid, true);
  assert.equal(o.connector.row, 'usb-c-receptacle');
  assert.equal(o.connector.estimate, false);
  assert.equal(o.connector.source, usbC.source);
  assert.ok(o.connector.keepOut);
  assert.ok(o.connector.body);
  assert.equal(b.connectorBody.overlap, 0);
});

test('#5315 USB-C through-wall cutout succeeds on 2 mm thin injection shell floor and side wall while refusing lateral run-off and off-body placements', () => {
  const SHELL_2MM = [
    { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] },
    { id: 'box', kind: 'extrude', sketch: 'bs', height: 25 },
    { id: 'sh', kind: 'shell', target: 'box', faces: ['box.top'], thickness: 2 },
  ];
  // Deep preset USB-C receptacle (depth 6.2 mm > 2 mm shell wall)
  const deepUsbC = {
    id: 'usb-c-deep-5315',
    name: 'USB-C Receptacle (6.2 mm preset)',
    opening: { shape: 'stadium', width: 9.0, height: 3.2, depth: 6.2 },
    body: { shape: 'stadium', width: 8.34, height: 2.56, length: 7.5 },
    keepOut: { margin: 2.0, depth: 18.0 },
    estimate: true,
  };
  const shellVol = brepMassProperties(outputOf(evaluateCadPart(D(SHELL_2MM)), 'sh').brep, 1).volume;
  const expectedCutVol = connectorSectionArea(deepUsbC.opening) * 2.0;

  // 1. Cutout centered on the 2 mm shell bottom floor (outside bottom face z=0)
  const floorSnap = evaluateCadPart(
    D([
      ...SHELL_2MM,
      { id: 'o_floor', kind: 'connector-opening', target: 'sh', face: 'box.bottom', row: deepUsbC, center: [25, 25, 0] },
      { id: 'b_floor', kind: 'connector-body', opening: 'o_floor' },
    ]),
  );
  const oFloor = outputOf(floorSnap, 'o_floor');
  const bFloor = outputOf(floorSnap, 'b_floor');
  assert.equal(checkBrep(oFloor.brep, { strict: true }).valid, true, 'floor 2 mm cutout must be strict valid');
  const removedFloor = shellVol - brepMassProperties(oFloor.brep, 1).volume;
  assert.ok(Math.abs(removedFloor - expectedCutVol) < 1e-3, `expected floor cut vol ${expectedCutVol.toFixed(4)}, got ${removedFloor.toFixed(4)}`);
  assert.equal(bFloor.connectorBody.overlap, 0, 'connector body must seat with 0 overlap on 2 mm floor');

  // 2. Cutout centered on the 2 mm shell outer side wall (y=0, 50x25 face)
  const sideSnap = evaluateCadPart(
    D([
      ...SHELL_2MM,
      { id: 'o_side', kind: 'connector-opening', target: 'sh', face: 'box.side0', row: deepUsbC, center: [25, 0, 12.5] },
      { id: 'b_side', kind: 'connector-body', opening: 'o_side' },
    ]),
  );
  const oSide = outputOf(sideSnap, 'o_side');
  const bSide = outputOf(sideSnap, 'b_side');
  assert.equal(checkBrep(oSide.brep, { strict: true }).valid, true, 'side wall 2 mm cutout must be strict valid');
  const removedSide = shellVol - brepMassProperties(oSide.brep, 1).volume;
  assert.ok(Math.abs(removedSide - expectedCutVol) < 1e-3, `expected side cut vol ${expectedCutVol.toFixed(4)}, got ${removedSide.toFixed(4)}`);
  assert.equal(bSide.connectorBody.overlap, 0, 'connector body must seat with 0 overlap on 2 mm side wall');

  // 3. Adversarial refusal: lateral run-off past the edge of the 2 mm side wall MUST still be refused
  assert.throws(
    () => outputOf(evaluateCadPart(D([
      ...SHELL_2MM,
      { id: 'o_edge', kind: 'connector-opening', target: 'sh', face: 'box.side0', row: deepUsbC, center: [2, 0, 12.5] },
    ])), 'o_edge'),
    (e) => /\[CONNECTOR_PLACEMENT\] the opening runs off the face/.test(e.message),
  );

  // 4. Adversarial refusal: completely off-body placement on the face plane MUST still be refused
  assert.throws(
    () => outputOf(evaluateCadPart(D([
      ...SHELL_2MM,
      { id: 'o_off', kind: 'connector-opening', target: 'sh', face: 'box.side0', row: deepUsbC, center: [120, 0, 12.5] },
    ])), 'o_off'),
    (e) => /\[CONNECTOR_PLACEMENT\] the opening runs off the face/.test(e.message),
  );
});
