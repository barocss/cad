import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adoptStepNamedUcsIntoDoc,
  makeStepNamedUcsFixtureDoc,
  runStepNamedUcsExchangeCheck,
} from '../src/assembly';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { exportStudioStep } from '../src/engine/evaluate';
import { revisionOf } from '../src/util/revision';

test('#205 Studio end-to-end: default off, selective semantic UCS export, independent readback, stale-revision refusal, additive adopt & .bcad Save/Open', async () => {
  const doc = makeStepNamedUcsFixtureDoc();
  const docBefore = JSON.stringify(doc);

  // 1. Default OFF: all 3 datums remain in omittedRootDatums and zero UCS emitted.
  const defaultRes = runStepNamedUcsExchangeCheck(doc, [], { name: 'box80', timestamp: '2026-12-06T00:00:00' });
  assert.equal(defaultRes.exported.exportedRootDatums, undefined);
  assert.equal(defaultRes.exported.omittedRootDatums?.length, 3);
  assert.equal(defaultRes.readback.coordinateSystems.length, 0);
  assert.equal(defaultRes.strictBrepValid, true);
  assert.ok(Math.abs(defaultRes.solidVolumeMM3 - 40000) < 1e-6);

  // 2. Selective subset export: select D1 (F_SETUP) and D3 (설치_기준면), omit D2 (duplicate F_SETUP).
  const subsetRes = runStepNamedUcsExchangeCheck(doc, ['D1', 'D3'], { name: 'box80', timestamp: '2026-12-06T00:00:00' });
  assert.deepEqual(subsetRes.exported.exportedRootDatums?.map(d => d.id), ['D1', 'D3']);
  assert.deepEqual(subsetRes.exported.omittedRootDatums?.map(d => d.id), ['D2']);
  assert.equal(subsetRes.readback.coordinateSystems.length, 2);
  assert.equal(subsetRes.readback.invalid.length, 0);
  assert.ok(subsetRes.sampleWorldPointMM);
  // Exact #205 verification oracle: local [2,3,5] in F_SETUP -> world [15,22,33] mm
  assert.ok(Math.abs(subsetRes.sampleWorldPointMM[0] - 15) < 1e-12);
  assert.ok(Math.abs(subsetRes.sampleWorldPointMM[1] - 22) < 1e-12);
  assert.ok(Math.abs(subsetRes.sampleWorldPointMM[2] - 33) < 1e-12);
  assert.equal(JSON.stringify(doc), docBefore, 'Export and readback must not mutate source doc');

  // 3. Export all 3 datums (including duplicate display name F_SETUP on D1 & D2 + Korean D3).
  const allRes = runStepNamedUcsExchangeCheck(doc, ['D1', 'D2', 'D3'], { name: 'box80', timestamp: '2026-12-06T00:00:00' });
  assert.equal(allRes.exported.exportedRootDatums?.length, 3);
  assert.equal(allRes.exported.omittedRootDatums, undefined);
  assert.equal(allRes.readback.coordinateSystems.length, 3);
  assert.equal(allRes.readback.coordinateSystems.filter(u => u.name === 'F_SETUP').length, 2);
  assert.equal(allRes.readback.coordinateSystems.find(u => u.id === 'D3')?.name, '설치_기준면');

  // 4. Stale / deleted datum ID refusal on export.
  assert.throws(() => exportStudioStep(doc, { name: 'box80', includeRootDatumIds: ['D_DELETED'] }), /not found|missing/i);

  // 5. Stale-revision refusal on additive adoption.
  const stale = adoptStepNamedUcsIntoDoc(doc, 'stale-rev-0000', allRes.exported.text);
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.code, 'STEP_UCS_STALE_REVISION');

  // 6. Valid additive adoption preserves all original datums & history and disambiguates colliding IDs cleanly.
  const adopted = adoptStepNamedUcsIntoDoc(doc, revisionOf(doc), subsetRes.exported.text);
  assert.equal(adopted.ok, true);
  if (!adopted.ok) return;
  assert.equal(adopted.adopted.length, 2);
  assert.equal(adopted.doc.references?.datums.length, 5); // 3 original + 2 adopted additively
  assert.deepEqual(adopted.doc.nodes, doc.nodes);
  assert.equal(adopted.adopted[0].name, 'F_SETUP');
  assert.equal(adopted.adopted[1].name, '설치_기준면');

  // 7. Native .bcad Save & fresh Open round-trip preserves all 5 datums & exact box geometry.
  const reopened = await readStudioFile(encodeStudioFile(adopted.doc));
  assert.ok('doc' in reopened);
  assert.deepEqual(reopened.doc, adopted.doc);
});
