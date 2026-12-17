import test from 'node:test';
import assert from 'node:assert/strict';

import { part } from '../dist/api/index.js';
import {
  brepMassProperties,
  evaluateCadPart,
  exportStl,
  readStl,
  tessellateBrep,
  validateExportMesh,
} from '../dist/index.js';

function signedMeshVolume(coords) {
  let vol = 0;
  for (let i = 0; i < coords.length; i += 9) {
    const x0 = coords[i], y0 = coords[i + 1], z0 = coords[i + 2];
    const x1 = coords[i + 3], y1 = coords[i + 4], z1 = coords[i + 5];
    const x2 = coords[i + 6], y2 = coords[i + 7], z2 = coords[i + 8];
    vol += (x0 * (y1 * z2 - z1 * y2) - y0 * (x1 * z2 - z1 * x2) + z0 * (x1 * y2 - y1 * x2)) / 6;
  }
  return Math.abs(vol);
}

test('#4208: small curved rim fillets on cylinder keep bounded O(spq^2) STL triangle counts without O(R/r) rail explosion', () => {
  const triCounts = [];
  for (const radius of [5, 2, 1, 0.5, 0.2]) {
    const p = part('c')
      .cylinder({ r: 20, h: 20 })
      .fillet(b => b.edges().curved().convex(), { radius });
    const out = evaluateCadPart(p.doc).outputs[0];
    const exactVol = brepMassProperties(out.brep, 1).volume;

    const stl = exportStl(out);
    const coords = readStl(stl);
    const tris = coords.length / 9;
    triCounts.push(tris);

    // Previously r=0.5 exploded to 129,646 triangles (~6.3 MB); bounded curvature-balanced metric keeps all radii < 8,000 tris.
    assert.ok(tris < 8000, `radius=${radius}: expected < 8000 default STL triangles, got ${tris}`);

    const mesh = tessellateBrep(out.brep, { segmentsPerQuarter: 16 });
    const valid = validateExportMesh(mesh.positions, mesh.indices, { format: 'stl' });
    assert.equal(valid.ok, true, `radius=${radius}: STL mesh must be watertight manifold: ${JSON.stringify(valid.issues)}`);

    const meshVol = signedMeshVolume(coords);
    const relVolErr = Math.abs(meshVol - exactVol) / exactVol;
    assert.ok(relVolErr < 3e-3, `radius=${radius}: expected volume error < 3e-3, got ${relVolErr}`);
  }

  // r=0.2 must stay within 2x of r=5 instead of scaling 25x-30x by R/r
  assert.ok(
    triCounts[triCounts.length - 1] < triCounts[0] * 1.5,
    `expected r=0.2 tris (${triCounts[triCounts.length - 1]}) < 1.5x r=5 tris (${triCounts[0]})`,
  );
});

test('#4208: high-resolution segmentsPerQuarter=64 on r=0.5 rim fillet stays well within readStl 2M triangle budget', () => {
  const p = part('c_hi')
    .cylinder({ r: 20, h: 20 })
    .fillet(b => b.edges().curved().convex(), { radius: 0.5 });
  const out = evaluateCadPart(p.doc).outputs[0];
  const stl = exportStl(out, { segmentsPerQuarter: 64 });
  const tris = readStl(stl).length / 9;
  // Previously 2,312,004 triangles (exceeding readStl 2,000,000 limit); now ~68,572 triangles.
  assert.ok(tris < 120000, `expected < 120,000 triangles at spq=64, got ${tris}`);
});
