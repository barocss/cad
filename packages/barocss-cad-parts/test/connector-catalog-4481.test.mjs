import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart } from '@barocss/cad';
import {
  STANDARD_CONNECTOR_ROWS,
  listStandardConnectorRows,
  getStandardConnectorRow,
  connectorRowProblem,
  connectorOpening,
  connectorBody,
} from '../src/index.ts';

function makePanel(w = 60, h = 40, thickness = 2) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-w / 2, -h / 2], max: [w / 2, h / 2] },
      { id: 'panel', kind: 'extrude', sketch: 'sk', from: 0, height: thickness },
    ],
  }).outputs[0].brep;
}

test('#4481 all built-in standard connector rows pass connectorRowProblem with source or estimate provenance', () => {
  const rows = listStandardConnectorRows();
  assert.ok(rows.length >= 9);
  assert.equal(rows, STANDARD_CONNECTOR_ROWS);

  const ids = new Set();
  for (const row of rows) {
    assert.equal(connectorRowProblem(row), null, `invalid row ${row.id}: ${connectorRowProblem(row)}`);
    assert.equal(ids.has(row.id), false, `duplicate id ${row.id}`);
    ids.add(row.id);
    // Exactly one of source or estimate: true
    assert.notEqual(row.source !== undefined, row.estimate === true, `row ${row.id} provenance`);
  }

  // Case-insensitive alias lookup
  assert.equal(getStandardConnectorRow('USB-C')?.id, 'usb-c-receptacle');
  assert.equal(getStandardConnectorRow('hdmi')?.id, 'hdmi-type-a');
  assert.equal(getStandardConnectorRow('RJ45')?.id, 'rj45-modular');
  assert.equal(getStandardConnectorRow('dc-barrel')?.estimate, true);
  assert.equal(getStandardConnectorRow('does-not-exist'), undefined);
});

test('#4481 USB-C standard row cuts panel opening, checks mating body fit, and cites datasheet source', () => {
  const usbC = getStandardConnectorRow('usb-c');
  assert.ok(usbC);
  assert.ok(usbC.source && usbC.source.includes('USB Type-C'));

  const panel = makePanel(50, 30, 2);
  const topFace = panel.faces.find(f => f.name?.endsWith('.top'))?.name;
  assert.ok(topFace, 'panel top face exists');

  const cut = connectorOpening(panel, { row: usbC, face: topFace, center: [0, 0, 2] }, 'usbc_1');
  assert.equal(cut.report.row, 'usb-c-receptacle');
  assert.equal(cut.report.estimate, false);
  assert.equal(cut.report.source, usbC.source);
  assert.ok(cut.report.keepOut);
  assert.ok(cut.report.body);
  assert.ok(cut.report.body.gapWidth > 0);
  assert.ok(cut.report.body.gapHeight > 0);

  // Exact Boolean fit check: seated body must not overlap the cut panel
  const fit = connectorBody(cut.brep, cut.report, 'usbc_1_body');
  assert.ok(fit.overlap <= 1e-6, `unexpected overlap ${fit.overlap}`);
});
