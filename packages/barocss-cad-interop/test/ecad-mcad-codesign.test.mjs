import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyEcoDecisions,
  createEcoProposal,
  exportIdfEmnOutline,
  exportKicadEdgeCuts,
  validateRigidFlexBend,
} from '../src/ecad-mcad-codesign.ts';

const sampleBoard = {
  name: 'main_controller',
  thicknessMM: 1.6,
  outline: [
    [0, 0],
    [80, 0],
    [80, 50],
    [0, 50],
  ],
  holes: [{ id: 'M1', x: 5, y: 5, drillMM: 3.2 }],
  keepouts: [
    { id: 'usb_zone', minX: 60, minY: 10, maxX: 80, maxY: 30, maxHeightMM: 8, side: 'top' },
  ],
};

test('exportIdfEmnOutline emits IDF 3.0 board outline, holes, and keepout sections', () => {
  const emn = exportIdfEmnOutline(sampleBoard);
  assert.match(emn, /^BOARD_FILE 3\.0/m);
  assert.match(emn, /\.BOARD_OUTLINE UNOWNED/);
  assert.match(emn, /\.DRILLED_HOLES/);
  assert.match(emn, /3\.2 5 5 NPTH BOARD MTG ECAD/);
  assert.match(emn, /\.PLACE_KEEPOUT MCAD/);
});

test('exportKicadEdgeCuts emits gr_line Edge.Cuts, NPTH hole, and keepout zone', () => {
  const kicad = exportKicadEdgeCuts(sampleBoard);
  assert.match(kicad, /\(gr_line .* \(layer "Edge\.Cuts"\)\)/);
  assert.match(kicad, /np_thru_hole circle/);
  assert.match(kicad, /\(zone .* \(name "usb_zone"\)/);
});

test('ECO proposal handshake tracks accept/reject decisions immutably', () => {
  const proposal = createEcoProposal('eco-1', 1, sampleBoard);
  assert.equal(proposal.decisions.outline, 'pending');
  assert.equal(proposal.decisions['hole:M1'], 'pending');

  const updated = applyEcoDecisions(proposal, {
    outline: 'accept',
    'keepout:usb_zone': 'reject',
  });
  assert.equal(proposal.decisions.outline, 'pending');
  assert.equal(updated.decisions.outline, 'accept');
  assert.equal(updated.decisions['keepout:usb_zone'], 'reject');

  assert.throws(
    () => applyEcoDecisions(proposal, { unknown: 'accept' }),
    RangeError,
  );
});

test('validateRigidFlexBend validates copper strain and minimum bend radius', () => {
  const ok = validateRigidFlexBend({
    foldAngleDeg: 90,
    bendRadiusMM: 8,
    flexThicknessMM: 0.15,
    copperThicknessUM: 35,
  });
  assert.equal(ok.pass, true);
  assert.ok(ok.arcLengthMM > 0);
  assert.ok(ok.copperStrainPercent <= ok.maxAllowedStrainPercent);

  const tooTight = validateRigidFlexBend({
    foldAngleDeg: 180,
    bendRadiusMM: 0.5,
    flexThicknessMM: 0.2,
    copperThicknessUM: 35,
  });
  assert.equal(tooTight.pass, false);
});

test('exportKicadEdgeCuts emits both F.CrtYd and B.CrtYd zones when keepout side is both (#5193)', () => {
  const kicad = exportKicadEdgeCuts({
    name: 'PSU',
    thicknessMM: 1.6,
    outline: [[0, 0], [100, 0], [100, 60], [0, 60]],
    keepouts: [{ id: 'KO_BOTH', minX: 40, minY: 10, maxX: 45, maxY: 50, maxHeightMM: 0, side: 'both' }],
  });
  assert.ok(kicad.includes('(layer "F.CrtYd") (name "KO_BOTH")'));
  assert.ok(kicad.includes('(layer "B.CrtYd") (name "KO_BOTH")'));
});
