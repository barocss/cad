import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart } from '@barocss/cad';

function makeBox(min, max) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [min[0], min[1]], max: [max[0], max[1]] },
      { id: 'box', kind: 'extrude', sketch: 'sk', from: min[2], height: max[2] - min[2] },
    ],
  }).outputs[0].brep;
}
import {
  buildDrawingSheet,
  distanceToVisiblePartOutlineSheetMM,
  exportDrawingSheetDxf,
  exportDrawingSheetSvg,
} from '../src/index.ts';

test('#4416 exploded view snapshot 2D HLR projection aligns part outlines and item balloon leader anchors', () => {
  const baseBox = makeBox([0, 0, 0], [50, 40, 12]);
  const spacerBox = makeBox([10, 10, 12], [40, 30, 22]);
  const coverBox = makeBox([0, 0, 22], [50, 40, 30]);

  const drawing = buildDrawingSheet({
    breps: [],
    sheetSize: 'A3',
    views: ['front', 'iso'],
    explodedSnapshot: {
      stepId: 'step_explode_1',
      label: 'Exploded Assembly View',
      includeTrails: true,
      parts: [
        { partId: 'housing_base', itemNumber: 1, breps: [baseBox], offsetMM: [0, 0, 0] },
        { partId: 'mid_spacer', itemNumber: 2, breps: [spacerBox], offsetMM: [0, 0, 35] },
        { partId: 'top_cover', itemNumber: 3, breps: [coverBox], offsetMM: [0, 0, 75] },
      ],
    },
    balloons: true,
    bom: [
      { itemNumber: 1, partNumber: 'HB-01', description: 'Housing Base', quantity: 1 },
      { itemNumber: 2, partNumber: 'MS-02', description: 'Mid Spacer', quantity: 1 },
      { itemNumber: 3, partNumber: 'TC-03', description: 'Top Cover', quantity: 1 },
    ],
  });

  assert.ok(drawing.balloons, 'balloons array present on DrawingSheetResult');
  assert.equal(drawing.balloons.length, 3);

  const isoView = drawing.views.find(v => v.kind === 'iso');
  assert.ok(isoView, 'iso view placed');

  for (const b of drawing.balloons) {
    assert.equal(b.status, 'resolved', `balloon ${b.itemNumber} (${b.partId}) resolved`);
    assert.equal(b.view, 'iso');
    assert.ok(
      b.targetEdgeName?.startsWith(`${b.partId}/`),
      `expected edge name starting with ${b.partId}/, got ${String(b.targetEdgeName)}`,
    );

    // Verify balloon leader anchor lies directly on a visible projected outline edge of its exploded part
    const outlineErrMM = distanceToVisiblePartOutlineSheetMM(isoView, b.partId, b.anchorSheetMM);
    assert.ok(
      outlineErrMM < 1e-6,
      `balloon ${b.itemNumber} leader anchor deviates from visible part outline by ${outlineErrMM} mm`,
    );

    // Verify leaderEndSheetMM lies directly on the balloon circle circumference
    const rActual = Math.hypot(
      b.leaderEndSheetMM[0] - b.centerSheetMM[0],
      b.leaderEndSheetMM[1] - b.centerSheetMM[1],
    );
    assert.ok(Math.abs(rActual - b.radiusMM) < 1e-6);
  }

  // Verify balloon circles do not overlap each other
  for (let i = 0; i < drawing.balloons.length; i++) {
    for (let j = i + 1; j < drawing.balloons.length; j++) {
      const a = drawing.balloons[i];
      const b = drawing.balloons[j];
      const d = Math.hypot(a.centerSheetMM[0] - b.centerSheetMM[0], a.centerSheetMM[1] - b.centerSheetMM[1]);
      assert.ok(d > a.radiusMM + b.radiusMM, `balloons ${a.itemNumber} and ${b.itemNumber} overlap (d=${d})`);
    }
  }

  // Verify 2D projected explode trails exist for the 2 moved parts across both views (2 * 2 = 4 segments)
  assert.equal(drawing.explodeTrails?.length, 4);

  // Verify SVG and DXF exports contain balloon and trail elements cleanly
  const svg = exportDrawingSheetSvg(drawing);
  assert.ok(svg.includes('data-balloon="balloon_1"'));
  assert.ok(svg.includes('data-balloon="balloon_3"'));
  assert.ok(svg.includes('data-explode-trails="true"'));

  const dxf = exportDrawingSheetDxf(drawing);
  assert.ok(dxf.text.includes('CIRCLE'));
  assert.ok(dxf.bytes.length > 1000);
});
