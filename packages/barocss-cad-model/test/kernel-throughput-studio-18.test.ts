import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildThroughputDemoDoc,
  qualifyStudioThroughputDoc,
  readThroughputDemoConfig,
  runStudioThroughputFullSuite,
} from '../src/app/kernelThroughputBenchmark';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';

test('#18 Studio: 64-hole plate (134 faces), 48-side ellipse manifold, full 2000-hole (4006-face) scaling suite & Save/Open round-trip', async () => {
  // 1. 64-hole precision manifold plate (134 faces)
  const plateDoc = buildThroughputDemoDoc({ scene: 'hole-plate-64' });
  assert.deepEqual(readThroughputDemoConfig(plateDoc), { scene: 'hole-plate-64' });
  const plateRead = qualifyStudioThroughputDoc(plateDoc);
  assert.ok(plateRead);
  assert.equal(plateRead.qualified, true, `64-hole plate must qualify: ${JSON.stringify(plateRead)}`);
  assert.equal(plateRead.faceCount, 134);
  assert.equal(plateRead.strictValid, true);
  assert.equal(plateRead.quick100FaceBoolPassed, true);
  assert.equal(plateRead.quick500HoleFaces, 1006);

  // 2. 48-side ellipse manifold
  const ellipseDoc = buildThroughputDemoDoc({ scene: 'ellipse-manifold-48' });
  const ellipseRead = qualifyStudioThroughputDoc(ellipseDoc);
  assert.ok(ellipseRead?.qualified);
  assert.ok((ellipseRead?.faceCount ?? 0) >= 50);

  // 3. Full 2,000-hole (4,006-face) non-mutating scaling suite
  const full = runStudioThroughputFullSuite(plateDoc);
  assert.equal(full.docIntact, true);
  assert.equal(full.report.allCoreChecksValid, true);
  assert.equal(full.report.holePlateRows[3].faces, 4006);
  assert.equal(full.report.hundredFaceBoolean.passedTarget, true);

  // 4. Save / Open round-trip preserves 64-hole plate
  const bytes = encodeStudioFile(plateDoc);
  const reopened = await readStudioFile(bytes);
  assert.ok('doc' in reopened, `round-trip failed: ${JSON.stringify(reopened)}`);
  const rtRead = qualifyStudioThroughputDoc(reopened.doc);
  assert.equal(rtRead?.faceCount, 134);
  assert.ok(Math.abs((rtRead?.volumeMM3 ?? 0) - plateRead.volumeMM3) < 1e-6);
});
