import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';

test('surfaceLoftCommand lofts square-to-circle and 3-section smooth open sketches with Inspector edit & Thicken (#2379)', () => {
  const cmd = commands.find(c => c.id === 'surface-loft');
  assert.ok(cmd, 'surface-loft command must be registered');

  // 1. Mixed square-to-circle transition duct
  let ductDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-18, -18], max: [18, 18] });
  ductDoc = withNode(ductDoc, {
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: 12,
    plane: { origin: [0, 0, 32], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  const ductCtx: Ctx = { doc: ductDoc, bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [0, 1] } };
  assert.equal(cmd.available(ductCtx).ok, true);

  const builtDuct = cmd.build!(ductCtx, cmd.defaults!(ductCtx));
  const ductIdx = builtDuct.nodes.length - 1;
  assert.equal(featureLabel(builtDuct.nodes[ductIdx], ductIdx, builtDuct.nodes), 'Loft surface (2)');
  const ductEv = evaluateDoc(builtDuct, 1);
  assert.ok(ductEv.ok, ductEv.ok ? '' : JSON.stringify(ductEv.error));
  assert.equal(ductEv.bodies[0].topology?.kind, 'sheet');

  // Thicken composition -> watertight solid
  const thickDoc = withNode(builtDuct, { kind: 'thicken', parent: { node: ductIdx, side: 'solid' }, thickness: 2 });
  const thickEv = evaluateDoc(thickDoc, 1);
  assert.ok(thickEv.ok, thickEv.ok ? '' : JSON.stringify(thickEv.error));
  assert.equal(thickEv.bodies[0].topology?.kind, 'solid');

  // 2. 3-section smooth open ribbon + Inspector Transition toggle
  let wingDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', closed: false, points: [[-20, 0], [0, 6], [20, 0]] });
  wingDoc = withNode(wingDoc, { kind: 'sketch', profile: 'polygon', closed: false, points: [[-16, 2], [0, 10], [16, 2]], plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  wingDoc = withNode(wingDoc, { kind: 'sketch', profile: 'polygon', closed: false, points: [[-10, 1], [0, 5], [10, 1]], plane: { origin: [0, 0, 40], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  const wingCtx: Ctx = { doc: wingDoc, bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [0, 1, 2] } };
  const builtWing = cmd.build!(wingCtx, { smooth: 'smooth', closed: 'open' });
  const wingIdx = builtWing.nodes.length - 1;
  assert.equal(featureLabel(builtWing.nodes[wingIdx], wingIdx, builtWing.nodes), 'Loft surface (3) · smooth');
  const wingEv = evaluateDoc(builtWing, 1);
  assert.ok(wingEv.ok, wingEv.ok ? '' : JSON.stringify(wingEv.error));
  assert.equal(wingEv.bodies[0].topology?.kind, 'sheet');

  const fields = editFields(builtWing.nodes, wingIdx, { doc: builtWing });
  const smoothField = fields.find(f => f.key === 'smooth');
  assert.ok(smoothField && smoothField.kind === 'choice');
  assert.equal(smoothField.get(builtWing.nodes), 'smooth');
  const ruledNodes = smoothField.set(builtWing.nodes, 'ruled');
  const ruledEv = evaluateDoc({ ...builtWing, nodes: ruledNodes }, 1);
  assert.ok(ruledEv.ok);
});
