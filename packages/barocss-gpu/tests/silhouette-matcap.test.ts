import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MATCAP_INSPECTION_WGSL,
  MATCAP_MODE_ID,
  SILHOUETTE_EXTRACT_WGSL,
  evaluateMatCapInspection,
  extractSilhouetteEdges,
} from '../src/viewer/silhouette-matcap.ts';

describe('silhouette-matcap', () => {
  it('extracts view-dependent silhouette edges where (N1·V)*(N2·V) <= 0', () => {
    const segs = extractSilhouetteEdges(
      [
        {
          id: 1,
          p0: [0, 0, 0],
          p1: [0, 10, 0],
          normalA: [0.3, 0, 0.95], // front-facing
          normalB: [-0.3, 0, -0.95], // back-facing
        },
        {
          id: 2,
          p0: [1, 0, 0],
          p1: [1, 10, 0],
          normalA: [0.2, 0, 0.98], // front-facing
          normalB: [0.5, 0, 0.86], // front-facing
        },
      ],
      [0, 0, 1],
    );
    assert.equal(segs.length, 1);
    assert.equal(segs[0].edgeId, 1);
    assert.equal(segs[0].reason, 'silhouette');
  });

  it('supports perspective mode and optional crease angle emission', () => {
    const segs = extractSilhouetteEdges(
      [
        {
          id: 10,
          p0: [0, 0, 0],
          p1: [0, 5, 0],
          normalA: [0.707, 0, 0.707],
          normalB: [-0.707, 0, 0.707],
        },
      ],
      [0, 2.5, 20],
      { perspective: true, creaseAngleDeg: 60 },
    );
    assert.equal(segs.length, 1);
    assert.equal(segs[0].reason, 'crease');
  });

  it('evaluates clay, ceramic, and reflection MatCap modes and exports WGSL shaders', () => {
    assert.equal(MATCAP_MODE_ID.clay, 0);
    assert.equal(MATCAP_MODE_ID.ceramic, 1);
    assert.equal(MATCAP_MODE_ID.reflection, 2);

    const clay = evaluateMatCapInspection([0, 0, 1], 'clay');
    const ceramic = evaluateMatCapInspection([0.3, 0.4, 0.86], 'ceramic');
    const reflection = evaluateMatCapInspection([0.1, 0.05, 0.99], 'reflection');
    for (const c of [...clay, ...ceramic, ...reflection]) {
      assert.ok(c >= 0 && c <= 1);
    }
    assert.ok(SILHOUETTE_EXTRACT_WGSL.includes('cs_extract_silhouettes'));
    assert.ok(MATCAP_INSPECTION_WGSL.includes('fs_matcap_inspection'));
  });
});
