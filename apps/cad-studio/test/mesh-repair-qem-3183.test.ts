import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';
import {
  MESH_REPAIR_PRESETS,
  buildRepairedMeshStudioDoc,
  runMeshRepairAndQem,
} from '../src/ui/meshRepairQemPanelModel';

test('Mesh Repair, QEM Decimation & STL-to-STEP (#3183): closes open holes, strips floaters, decimates & exports STEP', () => {
  const doc = emptyDoc();

  // 1. Open-Hole Housing: detects hole + dupes + degenerates, Liepa-fills to watertight, exports STEP
  const boxRes = runMeshRepairAndQem(doc, {
    presetId: 'open-hole-box',
    decimateRatio: 1.0,
    featureAngleDeg: 35,
    fillHoles: true,
    removeFloaters: true,
  });
  assert.equal(boxRes.valid, true);
  assert.ok((boxRes.diagnosis?.holes.length ?? 0) >= 1, 'should diagnose open hole');
  assert.equal(boxRes.repairReport?.holesFilled, 1, 'Liepa should fill 1 hole');
  assert.equal(boxRes.repairReport?.closed, true, 'repaired housing should be watertight');
  assert.ok(boxRes.stepText?.includes('ISO-10303-21;'), 'stlToStep should emit STEP text');
  assert.ok((boxRes.stepReport?.analyticFaces ?? 0) >= 6, 'should recognize box planar faces');

  // 2. Corrupted Sleeve: reorients flipped triangles and drops stray floater
  const cylRes = runMeshRepairAndQem(doc, {
    presetId: 'flipped-floater-cyl',
    decimateRatio: 0.65,
    featureAngleDeg: 40,
    fillHoles: true,
    removeFloaters: true,
  });
  assert.equal(cylRes.valid, true);
  assert.ok((cylRes.repairReport?.flipped ?? 0) > 0, 'should flip misoriented triangles');
  assert.equal(cylRes.repairReport?.floatersRemoved, 1, 'should strip stray floater');
  assert.equal(cylRes.repairReport?.closed, true);

  // 3. High-Res Cylinder QEM decimation reduces triangle count with bounded Hausdorff distance
  const qemRes = runMeshRepairAndQem(doc, {
    presetId: 'dense-cylinder-qem',
    decimateRatio: 0.35,
    featureAngleDeg: 40,
    fillHoles: true,
    removeFloaters: true,
  });
  assert.equal(qemRes.valid, true);
  assert.ok(qemRes.finalTris < qemRes.repairedTris, 'QEM should reduce triangles');
  assert.ok((qemRes.decimateReport?.distance?.hausdorff ?? Infinity) < 1.0);

  // 4. 3D StudioDoc load produces a valid evaluated B-rep solid
  const builtDoc = buildRepairedMeshStudioDoc(boxRes);
  const snap = snapshotOf(builtDoc);
  assert.ok(Object.keys(snap.outputs).length >= 1, 'StudioDoc should evaluate facet B-rep');
  assert.equal(MESH_REPAIR_PRESETS.length, 4);
});
