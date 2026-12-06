import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FeatureGraphCrdt,
  computeGeometryDiff,
  resolveReviewPin,
  synthesizeParametricGraph,
  checkCopilotGraphDfm,
  autoRepairGraphDfm,
  CadNodeGraphEngine,
  PlmVault,
} from '../dist/index.js';

test('#1563 FeatureGraphCrdt converges deterministically across peers, computes 3D geometry diff & re-anchors review pins', () => {
  const peerA = new FeatureGraphCrdt('peer-A');
  const peerB = new FeatureGraphCrdt('peer-B');

  const op1 = peerA.upsertFeature('f1', 'extrude', { height: 10 }, 1, 1000);
  const op2 = peerB.upsertFeature('f2', 'fillet', { radius: 2 }, 2, 1005);
  const op3 = peerB.upsertFeature('f1', 'extrude', { height: 15 }, 1, 1010);

  peerA.mergeState([op2, op3]);
  peerB.mergeState([op1]);

  assert.deepEqual(peerA.getActiveFeatures(), peerB.getActiveFeatures());
  assert.equal(peerA.getActiveFeatures().find(f => f.id === 'f1')?.params.height, 15);

  const diff = computeGeometryDiff(
    [{ id: 'body_0', volumeMM3: 1000, centroid: [0, 0, 5], faceIds: ['f0', 'f1'] }],
    [
      { id: 'body_0', volumeMM3: 1200, centroid: [0, 0, 6], faceIds: ['f0', 'f1'] },
      { id: 'boss_1', volumeMM3: 150, centroid: [10, 0, 12], faceIds: ['f2'] },
    ],
  );
  assert.deepEqual(diff.added, ['boss_1']);
  assert.deepEqual(diff.modified, ['body_0']);
  assert.equal(diff.totalVolumeDeltaMM3, 350);

  const pin = {
    id: 'pin-1',
    faceTnpId: 'extrude.top',
    localUv: [0.5, 0.5],
    worldPositionMM: [0, 0, 10],
    author: 'alice',
    resolved: false,
    comments: [{ id: 'c1', author: 'alice', text: 'Add 2mm fillet', timestampMs: 1000 }],
  };
  const anchored = resolveReviewPin(pin, (id) => (id === 'extrude.top' ? [0, 0, 15] : null));
  assert.equal(anchored.attached, true);
  assert.deepEqual(anchored.pin.worldPositionMM, [0, 0, 15]);
});

test('#1567 synthesizeParametricGraph & autoRepairGraphDfm generate and auto-fix DFM-compliant parametric graphs', () => {
  const graph = synthesizeParametricGraph('80x50x25 mm ABS injection enclosure with 0.6 mm wall and 4 M1 holes');
  assert.equal(graph.process, 'injection');
  assert.equal(graph.material, 'abs');
  assert.ok(graph.parameters.some(p => p.name === 'W' && p.valueMM === 80));
  assert.ok(graph.features.some(f => f.kind === 'draft'));

  const violations = checkCopilotGraphDfm(graph);
  assert.ok(violations.length >= 2, 'expected min-wall and min-hole-diameter violations');

  const repair = autoRepairGraphDfm(graph);
  assert.equal(repair.fullyResolved, true);
  assert.equal(repair.violationsAfter.length, 0);
  assert.ok(repair.appliedFixes.length >= 2);
});

test('#1579 CadNodeGraphEngine evaluates DAG visual scripts and enforces plugin sandbox capabilities', () => {
  const engine = new CadNodeGraphEngine(['read-geometry', 'emit-features', 'read-parameters']);
  engine.registerPlugin({
    id: 'rib-generator',
    version: '1.0.0',
    capabilities: ['emit-features'],
    nodes: [{
      type: 'custom.rib',
      requiredCapabilities: ['emit-features'],
      evaluate: (inputs) => ({ kind: 'rib', lengthMM: Number(inputs.len ?? 10) }),
    }],
  });

  const res = engine.evaluate({
    nodes: [
      { id: 'w', type: 'const.number', config: { value: 20 } },
      { id: 's', type: 'const.number', config: { value: 2 } },
      { id: 'len', type: 'math.mul' },
      { id: 'rib', type: 'custom.rib' },
    ],
    edges: [
      { fromNode: 'w', toNode: 'len', toPort: 'a' },
      { fromNode: 's', toNode: 'len', toPort: 'b' },
      { fromNode: 'len', toNode: 'rib', toPort: 'len' },
    ],
  });
  assert.deepEqual(res.outputs.get('rib'), { kind: 'rib', lengthMM: 40 });

  assert.throws(() => engine.registerPlugin({
    id: 'bad-exporter',
    version: '1.0.0',
    capabilities: ['export-mesh'],
    nodes: [],
  }), /ungranted capability/);
});

test('#1588 PlmVault computes multi-level BOM rollups, Where-Used ECO impact, and approval workflow', () => {
  const vault = new PlmVault();
  vault.addRevision({ partId: 'M3_BOLT', revision: 'A', name: 'M3x10 Screw', unitMassG: 1.5, children: [], requiredApprovals: 1 });
  vault.addRevision({
    partId: 'BRACKET_SUB', revision: 'A', name: 'Bracket Subassembly', unitMassG: 20,
    children: [{ partId: 'M3_BOLT', revision: 'A', qty: 4 }], requiredApprovals: 1,
  });
  vault.addRevision({
    partId: 'ROBOT_ARM', revision: 'A', name: 'Robot Arm Top', unitMassG: 100,
    children: [{ partId: 'BRACKET_SUB', revision: 'A', qty: 2 }], requiredApprovals: 2,
  });

  const bom = vault.computeIndentedBom('ROBOT_ARM', 'A');
  // 100 + 2 * (20 + 4 * 1.5) = 100 + 52 = 152 g
  assert.equal(bom.totalMassG, 152);
  assert.equal(bom.lines.find(l => l.partId === 'M3_BOLT')?.extendedQty, 8);

  const impact = vault.whereUsedImpact('M3_BOLT');
  assert.deepEqual(impact.directParents, ['BRACKET_SUB']);
  assert.deepEqual(impact.affectedTopAssemblies, ['ROBOT_ARM']);

  vault.submitForReview('ROBOT_ARM', 'A');
  assert.equal(vault.approve('ROBOT_ARM', 'A', 'lead-eng').state, 'IN_REVIEW');
  assert.equal(vault.approve('ROBOT_ARM', 'A', 'qa-mgr').state, 'RELEASED');
});
