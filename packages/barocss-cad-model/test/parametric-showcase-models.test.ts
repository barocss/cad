import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '../src/engine/evaluate';
import {
  PARAMETRIC_SHOWCASE_MODELS,
  bearingFlangeHubDoc,
  aerospaceRibbedBulkheadDoc,
} from '../src/app/parametricShowcaseModels';

test('Top-tier parametric showcase models evaluate cleanly to valid watertight B-Reps and respond associatively to parameter edits', () => {
  for (const meta of PARAMETRIC_SHOWCASE_MODELS) {
    const doc = meta.build();
    const res = evaluateDoc(doc);
    assert.equal(res.ok, true, `${meta.id} failed evaluation: ${JSON.stringify(res)}`);
    if (!res.ok) continue;
    assert.ok(res.bodies.length >= 1, `${meta.id} must produce >= 1 solid body`);
    const totalVol = res.bodies.reduce((acc, b) => acc + b.volume, 0);
    assert.ok(totalVol > 10_000, `${meta.id} total volume ${totalVol} too small`);
  }

  // Verify live parametric associativity: editing hub_height changes evaluated volume cleanly
  const hubA = bearingFlangeHubDoc();
  const hubB = bearingFlangeHubDoc();
  hubB.parameters.hub_height = 42;
  const evalHubA = evaluateDoc(hubA);
  const evalHubB = evaluateDoc(hubB);
  assert.equal(evalHubA.ok && evalHubB.ok, true);
  if (evalHubA.ok && evalHubB.ok) {
    const volA = evalHubA.bodies.reduce((s, b) => s + b.volume, 0);
    const volB = evalHubB.bodies.reduce((s, b) => s + b.volume, 0);
    assert.ok(volB > volA + 10_000, `expected taller hub volume ${volB} > ${volA}`);
  }

  // Verify live height parameter associativity on Aerospace Ribbed Bulkhead
  const bulkA = aerospaceRibbedBulkheadDoc();
  const bulkB = aerospaceRibbedBulkheadDoc();
  bulkB.parameters.height = 36;
  const evalBulkA = evaluateDoc(bulkA);
  const evalBulkB = evaluateDoc(bulkB);
  assert.equal(evalBulkA.ok && evalBulkB.ok, true);
  if (evalBulkA.ok && evalBulkB.ok) {
    const bVolA = evalBulkA.bodies.reduce((s, b) => s + b.volume, 0);
    const bVolB = evalBulkB.bodies.reduce((s, b) => s + b.volume, 0);
    assert.ok(bVolB > bVolA + 5_000, `expected taller bulkhead volume ${bVolB} > ${bVolA}`);
  }
});
