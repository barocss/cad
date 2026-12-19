import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeCadPreviewGlb, encodeCadPreviewGlbWithReport } from '../dist/glb-preview.js';

function makePacket(id, offsetX) {
  return {
    version: 0,
    surfaceId: id,
    revision: 1,
    lengthUnit: 'mm',
    coordinateSystem: 'right-handed-z-up',
    winding: 'ccw',
    positions: [offsetX, 0, 0, offsetX + 10, 0, 0, offsetX + 10, 10, 0, offsetX, 10, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
    parameters: [0, 0, 1, 0, 1, 1, 0, 1],
    bounds: { min: [offsetX, 0, 0], max: [offsetX + 10, 10, 0] },
  };
}

test('#4905 encodeCadPreviewGlb and encodeCadPreviewGlbWithReport support 108+ assembly preview packets', () => {
  const packets = Array.from({ length: 120 }, (_, idx) => makePacket(`citadel_part_${idx + 1}`, idx * 15));
  const glb = encodeCadPreviewGlb(packets);
  const view = new DataView(glb);
  assert.equal(view.getUint32(0, true), 0x46546c67);
  assert.equal(view.getUint32(4, true), 2);
  assert.ok(glb.byteLength > 10_000);

  const withReport = encodeCadPreviewGlbWithReport(packets);
  assert.equal(withReport.report.surfaces.length, 120);
  assert.equal(withReport.glb.byteLength, withReport.report.outputBytes);
});
