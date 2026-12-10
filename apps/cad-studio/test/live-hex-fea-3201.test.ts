import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode } from '@barocss/cad-model/doc';
import {
  LIVE_HEX_FEA_DEFAULTS,
  evaluateLiveHexFea,
} from '../src/ui/liveHexFeaPanelModel';

test('Live Active-Doc 3D Hex-Voxel Structural FEA (#3201): voxelizes active B-rep, solves Von Mises & renders SVG', () => {
  // 1. Active StudioDoc B-rep solid (64×32×8 mm plate)
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    min: [0, 0],
    max: [64, 32],
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 8 });

  const live = evaluateLiveHexFea(doc, LIVE_HEX_FEA_DEFAULTS);
  assert.equal(live.valid, true, `live FEA failed: ${live.error}`);
  assert.equal(live.sourceMode, 'voxelized-brep');
  assert.ok(live.elementCount >= 8);
  assert.equal(live.result?.converged, true, `live converged=${live.result?.converged} res=${live.result?.relativeResidual}`);
  assert.ok((live.result?.maxVonMisesMPa ?? 0) > 0);
  assert.ok((live.result?.maxDisplacementMM ?? 0) > 0);
  assert.ok(live.heatmapSvg.includes('<svg'));

  // 2. Parametric cantilever preset
  const beam = evaluateLiveHexFea(emptyDoc(), {
    ...LIVE_HEX_FEA_DEFAULTS,
    sourceId: 'cantilever-beam',
    material: 'steel-a36',
    loadZNewtons: 1000,
  });
  assert.equal(beam.valid, true, `beam failed: ${beam.error}`);
  assert.equal(beam.result?.converged, true, `beam converged=${beam.result?.converged}`);
});
