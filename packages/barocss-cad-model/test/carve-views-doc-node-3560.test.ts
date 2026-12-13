import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, brepMassProperties } from '@barocss/cad';
import { featureLabel, leafBodies, parentsOf, type ModelNode } from '../dist/doc.js';
import { toPartDocument } from '../dist/engine.js';

test('#3560 carve-views Doc Node resolves parentsOf, leafBodies, nodeLabel, and compiles to live parametric CadPart', () => {
  const nodes: ModelNode[] = [
    {
      kind: 'sketch',
      plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [-20, 0],
      max: [20, { parameter: 'H' }],
    },
    {
      kind: 'sketch',
      plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
      profile: 'rectangle',
      min: [-12, 0],
      max: [12, 30],
    },
    {
      kind: 'carve-views',
      views: [0, 1],
      autoAlignCenters: false,
      softFilletRadius: 1,
    },
  ];

  assert.deepEqual(parentsOf(nodes[2]), [0, 1]);
  assert.deepEqual(leafBodies(nodes), [{ node: 2, side: 'solid' }]);
  assert.match(featureLabel(nodes[2], 2, nodes), /Carve \(2 views\)/);

  const partDoc = toPartDocument({ nodes, parameters: { H: 18 } });
  const eval1 = evaluateCadPart(partDoc);
  const brep1 = eval1.outputs[0].brep;
  assert.equal(checkBrep(brep1, { strict: true }).valid, true);
  const vol1 = brepMassProperties(brep1, 1).volume;
  assert.ok(vol1 > 16000 && vol1 < 18000, `vol1=${vol1}`);

  // Parametric rebuild when editing H from 18 -> 26
  const eval2 = evaluateCadPart({ ...partDoc, parameters: { H: 26 } });
  const brep2 = eval2.outputs[0].brep;
  assert.equal(checkBrep(brep2, { strict: true }).valid, true);
  const vol2 = brepMassProperties(brep2, 1).volume;
  assert.ok(vol2 > vol1 * 1.35, `vol2=${vol2} should exceed vol1=${vol1}`);
});
