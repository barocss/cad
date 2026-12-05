// G25d (#1550, #1541), experimental compute: mold undercut & draft classification
// and parting-line boundary extraction on the packed BVH hierarchy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { triangleBvh } from '@barocss/cad';
import { packBvh } from '../dist/compute/bvhPack.js';
import {
  UNDERCUT_WGSL,
  cpuUndercut,
  extractPartingLineEdges,
  gpuUndercut,
  undercutSamples,
} from '../dist/compute/undercut.js';

const BOX_IDX = [
  0, 2, 1, 1, 2, 3, // -Z bottom (0,1)
  4, 5, 6, 5, 7, 6, // +Z top (2,3)
  0, 1, 4, 1, 5, 4, // -Y side (4,5)
  2, 6, 3, 3, 6, 7, // +Y side (6,7)
  0, 4, 2, 2, 4, 6, // -X side (8,9)
  1, 3, 5, 3, 7, 5, // +X side (10,11)
];

function box(lo, hi, inward = false) {
  const P = [];
  for (let i = 0; i < 8; i++) {
    P.push(i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]);
  }
  const I = [];
  for (let t = 0; t < 12; t++) {
    const a = BOX_IDX[3 * t], b = BOX_IDX[3 * t + 1], c = BOX_IDX[3 * t + 2];
    I.push(...(inward ? [a, c, b] : [a, b, c]));
  }
  return { positions: P, indices: I };
}

function join(...ms) {
  const P = [], I = [];
  for (const m of ms) {
    const off = P.length / 3;
    P.push(...m.positions);
    for (const idx of m.indices) I.push(idx + off);
  }
  return { positions: P, indices: I };
}

/** Octahedron (square bipyramid) centered at origin with equator radius r and half-height h: 45 deg drafted faces. */
function bipyramid(r, h) {
  const positions = [
    r, 0, 0,   0, r, 0,   -r, 0, 0,   0, -r, 0, // 0..3 equator (Z=0)
    0, 0, h,                                    // 4 top apex (+Z)
    0, 0, -h,                                   // 5 bottom apex (-Z)
  ];
  const indices = [
    0, 1, 4,  1, 2, 4,  2, 3, 4,  3, 0, 4, // upper faces (+Z draft)
    1, 0, 5,  2, 1, 5,  3, 2, 5,  0, 3, 5, // lower faces (-Z draft)
  ];
  return { positions, indices };
}

test('#1550 cpuUndercut classifies box faces and extracts closed auto parting-line loop', () => {
  const m = box([0, 0, 0], [40, 30, 10]);
  const bvh = packBvh(triangleBvh(m.positions, m.indices));
  const samples = undercutSamples(m.positions, m.indices);
  const res = cpuUndercut(bvh, samples, [0, 0, 1], 2);

  // Bottom 2 triangles -> core (1); Top 2 triangles -> cavity (0); 8 vertical side triangles -> low draft (2)
  assert.equal(res.classes[0], 1);
  assert.equal(res.classes[1], 1);
  assert.equal(res.classes[2], 0);
  assert.equal(res.classes[3], 0);
  assert.equal(res.lowDraftCount, 8);
  assert.equal(res.undercutCount, 0);
  assert.equal(res.undercutPins.length, 0);

  // Strict mode has no direct 0<->1 edges on a vertical box; auto mode falls back to the top rim (perimeter 140 mm)
  const strict = extractPartingLineEdges(m.positions, m.indices, res.classes, 'strict');
  assert.equal(strict.segmentCount, 0);
  const auto = extractPartingLineEdges(m.positions, m.indices, res.classes, 'auto');
  assert.equal(auto.segmentCount, 4);
  assert.ok(Math.abs(auto.totalLength - 140) < 1e-3, `expected perimeter 140, got ${auto.totalLength}`);
});

test('#1550 drafted bipyramid yields direct cavity/core strict parting loop at Z=0 equator', () => {
  const m = bipyramid(10, 10);
  const bvh = packBvh(triangleBvh(m.positions, m.indices));
  const samples = undercutSamples(m.positions, m.indices);
  const res = cpuUndercut(bvh, samples, [0, 0, 1], 5);

  assert.equal(res.undercutCount, 0);
  assert.equal(res.lowDraftCount, 0);
  for (let t = 0; t < 4; t++) assert.equal(res.classes[t], 0);
  for (let t = 4; t < 8; t++) assert.equal(res.classes[t], 1);

  const parting = extractPartingLineEdges(m.positions, m.indices, res.classes, 'strict');
  assert.equal(parting.segmentCount, 4);
  const expectedPerimeter = 4 * Math.hypot(10, 10);
  assert.ok(Math.abs(parting.totalLength - expectedPerimeter) < 1e-3, `got ${parting.totalLength}`);
});

test('#1550 sealed internal cavity is detected as trapped undercut with 3D spatial pins', async () => {
  const m = join(box([0, 0, 0], [40, 30, 20]), box([10, 10, 5], [30, 20, 15], true));
  const bvh = packBvh(triangleBvh(m.positions, m.indices));
  const samples = undercutSamples(m.positions, m.indices);
  const res = cpuUndercut(bvh, samples, [0, 0, 1], 2, 8);

  // All 12 inner cavity triangles are blocked along both +Z and -Z -> class 3 (trapped undercut)
  assert.equal(res.undercutCount, 12);
  assert.equal(res.undercutPins.length, 8);
  for (const [x, y, z] of res.undercutPins) {
    assert.ok(x >= 9.9 && x <= 30.1 && y >= 9.9 && y <= 20.1 && z >= 4.9 && z <= 15.1,
      `pin out of cavity bounds: [${x}, ${y}, ${z}]`);
  }

  // Empty sample guard on gpuUndercut
  const emptyGpu = await gpuUndercut(null, bvh, { origins: new Float32Array(0), normals: new Float32Array(0), count: 0 });
  assert.equal(emptyGpu.classes.length, 0);
  assert.equal(emptyGpu.undercutCount, 0);

  assert.match(UNDERCUT_WGSL, /fn main\(@builtin\(global_invocation_id\)/);
  assert.match(UNDERCUT_WGSL, /rayHit\(o, params\.pull/);
});
