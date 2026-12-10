import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';
import {
  VOXEL_PRESETS,
  buildVoxelSdfStudioDoc,
  evaluateVoxelSdf,
} from '../src/ui/voxelSdfPanelModel';

test('3D Voxel SDF & Marching Tetrahedra (#3184): computes ray-parity inside, BVH depth, cavity shell, gyroid infill & 3D mesh', () => {
  const doc = emptyDoc();

  // 1. Hollow Shell mode creates solid wall + hollow interior cavity + closed Marching-Tetrahedra mesh
  const hollow = evaluateVoxelSdf(doc, {
    presetId: 'hollow-cube',
    mode: 'hollow-shell',
    pitchMM: 3.0,
    wallThickMM: 5.5,
    sliceRatio: 0.5,
  });
  assert.equal(hollow.valid, true);
  assert.ok(hollow.insideVoxels > 0, 'should detect inside voxels');
  assert.ok(hollow.solidVoxels > 0, 'should retain shell wall voxels');
  assert.ok(hollow.cavityVoxels > 0, 'should carve hollow interior cavity');
  assert.ok(hollow.outputTris >= 100, 'marchingTetrahedra should generate triangles');

  // 2. Gyroid Lattice Core mode produces gyroid interior field
  const gyroid = evaluateVoxelSdf(doc, {
    presetId: 'gyroid-block',
    mode: 'gyroid-infill',
    pitchMM: 2.8,
    wallThickMM: 4.0,
    sliceRatio: 0.5,
  });
  assert.equal(gyroid.valid, true);
  assert.ok(gyroid.outputTris >= 100, 'gyroid marchingTetrahedra should generate triangles');

  // 3. 3D StudioDoc build evaluates cleanly via snapshotOf
  const built = buildVoxelSdfStudioDoc(hollow);
  const snap = snapshotOf(built);
  assert.ok(Object.keys(snap.outputs).length >= 1);
  assert.equal(VOXEL_PRESETS.length, 4);
});
