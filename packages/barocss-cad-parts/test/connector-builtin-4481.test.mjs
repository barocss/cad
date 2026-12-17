import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, outputOf } from '@barocss/cad';
import {
  BUILTIN_CONNECTOR_ROWS,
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
