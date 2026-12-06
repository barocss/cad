import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNonManifoldDemoDoc,
  qualifyStudioNonManifoldDoc,
  readNonManifoldDemoConfig,
  runStudioNonManifoldAudit,
} from '../src/app/nonManifoldBooleanQualification';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';

test('#9 Studio: edge-touch blocks, general-body bridge recovery, vertex-touch blocks, STEP lump loss note & Save/Open round-trip', async () => {
  // 1. Edge-touch dual bore blocks
  const edgeDoc = buildNonManifoldDemoDoc({ scene: 'edge-touch-blocks', mode: 'keep' });
  assert.deepEqual(readNonManifoldDemoConfig(edgeDoc), { scene: 'edge-touch-blocks', mode: 'keep' });
  const edgeRead = qualifyStudioNonManifoldDoc(edgeDoc);
  assert.ok(edgeRead);
  assert.equal(edgeRead.qualified, true, `edge-touch must qualify: ${JSON.stringify(edgeRead)}`);
  assert.equal(edgeRead.viewportBodyCount, 2);
  assert.equal(edgeRead.keepBodyKind, 'general');
  assert.equal(edgeRead.keepEdgeUses, 4);
  assert.equal(edgeRead.splitBodyCount, 2);
  assert.equal(edgeRead.splitStrictValid, true);
  assert.equal(edgeRead.bridgeRecoveredSolid, true);
  assert.ok(Math.abs(edgeRead.bridgeVolumeMM3 - 20000) < 1e-6);
  assert.equal(edgeRead.stepLumpCount, 2);
  assert.equal(edgeRead.stepHasLossNote, true);

  // 2. General Body + Bridge Recovery (1 strict manifold solid with central bore)
  const bridgedDoc = buildNonManifoldDemoDoc({ scene: 'edge-touch-bridged', mode: 'keep' });
  const bridgedRead = qualifyStudioNonManifoldDoc(bridgedDoc);
  assert.ok(bridgedRead?.qualified);
  assert.equal(bridgedRead?.viewportBodyCount, 1);
  // 20000 - pi * 6^2 * 20 = 20000 - 720*pi ≈ 17738.053
  assert.ok(Math.abs((bridgedRead?.viewportVolumeMM3 ?? 0) - (20000 - Math.PI * 36 * 20)) < 1e-3);

  // 3. Vertex-touch diagonal blocks
  const vertDoc = buildNonManifoldDemoDoc({ scene: 'vertex-touch-blocks', mode: 'keep' });
  const vertRead = qualifyStudioNonManifoldDoc(vertDoc);
  assert.ok(vertRead?.qualified);
  assert.equal(vertRead?.keepBodyKind, 'general');
  assert.equal(vertRead?.keepMultiDiscVertices, 1);
  assert.equal(vertRead?.stepLumpCount, 2);

  // 4. Non-mutating comprehensive audit
  const audit = runStudioNonManifoldAudit(edgeDoc);
  assert.equal(audit.edgeSplitBodies, 2);
  assert.equal(audit.edgeKeepEdgeUses, 4);
  assert.equal(audit.vertexKeepDiscs, 2);
  assert.ok(Math.abs(audit.bridgeRecoveredVolMM3 - 2.5) < 1e-11);
  assert.ok(Math.abs(audit.selfUnionVolMM3 - 1.0) < 1e-11);
  assert.equal(audit.stepLumps, 2);
  assert.equal(audit.stepLossNote, true);
  assert.equal(audit.docIntact, true);

  // 5. Save/Open round-trip
  const bytes = encodeStudioFile(bridgedDoc);
  const reopened = await readStudioFile(bytes);
  assert.ok('doc' in reopened, `round-trip failed: ${JSON.stringify(reopened)}`);
  const rtRead = qualifyStudioNonManifoldDoc(reopened.doc);
  assert.ok(rtRead?.qualified);
  assert.ok(Math.abs((rtRead?.viewportVolumeMM3 ?? 0) - (bridgedRead?.viewportVolumeMM3 ?? 0)) < 1e-6);
});
