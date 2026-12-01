import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, facetBrepFromTriangles, tessellateBrep } from '../dist/index.js';
import { brepLines, brepSelection } from '../dist/api/index.js';

function uvSphere(r, segU, segV) {
  const positions = [0, 0, r], indices = [];
  for (let iv = 1; iv < segV; iv++) {
    const phi = (Math.PI * iv) / segV;
    const sp = Math.sin(phi), cp = Math.cos(phi);
    for (let iu = 0; iu < segU; iu++) {
      const th = (2 * Math.PI * iu) / segU;
      positions.push(r * sp * Math.cos(th), r * sp * Math.sin(th), r * cp);
    }
  }
  const south = positions.length / 3;
  positions.push(0, 0, -r);
  const at = (iv, iu) => 1 + (iv - 1) * segU + (((iu % segU) + segU) % segU);
  for (let iu = 0; iu < segU; iu++) indices.push(0, at(1, iu), at(1, iu + 1));
  for (let iv = 1; iv < segV - 1; iv++) {
    for (let iu = 0; iu < segU; iu++) {
      const a = at(iv, iu), b = at(iv + 1, iu), c = at(iv + 1, iu + 1), d = at(iv, iu + 1);
      indices.push(a, b, c, a, c, d);
    }
  }
  for (let iu = 0; iu < segU; iu++) indices.push(south, at(segV - 1, iu + 1), at(segV - 1, iu));
  return { positions, indices };
}

function facetedBox(sx, sy, sz) {
  return {
    positions: [
      0, 0, 0, sx, 0, 0, sx, sy, 0, 0, sy, 0,
      0, 0, sz, sx, 0, sz, sx, sy, sz, 0, sy, sz,
    ],
    indices: [
      0, 2, 1, 0, 3, 2,
      4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4,
      1, 2, 6, 1, 6, 5,
      2, 3, 7, 2, 7, 6,
      3, 0, 4, 3, 4, 7,
    ],
  };
}

test('#1162 brepLines and brepSelection hide smooth interior facet seams on sphere and decimated sphere', () => {
  const sphere = uvSphere(20, 32, 20);
  const brep = facetBrepFromTriangles(sphere.positions, sphere.indices, { id: 'sphere' });
  const mesh = tessellateBrep(brep);
  assert.equal(brep.faces.length, 2);
  assert.equal(brepLines(brep, mesh).length, 0, 'smooth sphere facet seam must be hidden in brepLines');
  assert.equal(brepSelection(brep, mesh).edges().count, 0, 'smooth sphere facet seam must be hidden in brepSelection');

  const decDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'm', kind: 'mesh', positions: sphere.positions, indices: sphere.indices, representation: 'facets' },
      { id: 'd', kind: 'decimate', target: 'm', ratio: 0.25 },
    ],
  };
  const decOut = evaluateCadPart(decDoc).outputs[0];
  const decMesh = tessellateBrep(decOut.brep);
  assert.equal(brepLines(decOut.brep, decMesh).length, 0, 'decimated sphere must emit zero seam lines');
  assert.equal(brepSelection(decOut.brep, decMesh).edges().count, 0, 'decimated sphere must expose zero seam edges');
});

test('#1162 brepLines and brepSelection preserve sharp facet box edges and exact B-rep edges', () => {
  const box = facetedBox(20, 15, 10);
  const facetBox = facetBrepFromTriangles(box.positions, box.indices, { id: 'fbox' });
  const facetMesh = tessellateBrep(facetBox);
  assert.equal(brepLines(facetBox, facetMesh).length, 12 * 6, 'faceted box keeps all 12 sharp edges');
  assert.equal(brepSelection(facetBox, facetMesh).edges().count, 12);

  const exactPart = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 15] },
      { id: 'e', kind: 'extrude', sketch: 's', height: 10 },
    ],
  });
  const exactBrep = exactPart.outputs[0].brep;
  const exactMesh = tessellateBrep(exactBrep);
  assert.equal(brepLines(exactBrep, exactMesh).length, 12 * 6, 'exact analytic box edges untouched');
  assert.equal(brepSelection(exactBrep, exactMesh).edges().count, 12);
});
