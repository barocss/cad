import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runDfmAnalysisPipeline,
  wallThicknessColorRgb,
  TEMPORAL_REPROJECTION_WGSL,
  computeCameraMotionVectors,
  reprojectTemporalFrameCpu,
  EnvImportanceCdfCache,
} from '../dist/index.js';

function appendBoxMesh(positions, indices, x0, y0, z0, x1, y1, z1) {
  const base = positions.length / 3;
  // Outward-wound 8-corner box (6 faces, 12 triangles)
  const verts = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  for (const v of verts) positions.push(v[0], v[1], v[2]);
  const faces = [
    [0, 3, 2, 1], // -Z bottom
    [4, 5, 6, 7], // +Z top
    [0, 1, 5, 4], // -Y front
    [2, 3, 7, 6], // +Y back
    [0, 4, 7, 3], // -X left
    [1, 2, 6, 5], // +X right
  ];
  for (const [a, b, c, d] of faces) {
    indices.push(base + a, base + b, base + c, base + a, base + c, base + d);
  }
}

test('runDfmAnalysisPipeline detects thin walls, trapped undercuts, and parting-line segments over one shared BVH', async () => {
  // Build a thin-walled C-bracket (base plate + thin vertical web 1.0mm + upper overhang creating trapped undercut along +Z)
  const positions = [];
  const indices = [];
  appendBoxMesh(positions, indices, 0, 0, 0, 40, 20, 4);       // base flange (4mm thick)
  appendBoxMesh(positions, indices, 0, 0, 4, 1.0, 20, 20);     // thin side wall (1.0mm < 1.8mm threshold)
  appendBoxMesh(positions, indices, 0, 0, 20, 32, 20, 24);     // upper overhang -> traps underside & base top along Z!

  const report = await runDfmAnalysisPipeline(
    { positions: new Float32Array(positions), indices: new Uint32Array(indices) },
    {
      minWallThicknessMM: 1.8,
      maxWallThicknessMM: 6.0,
      pullDirection: [0, 0, 1],
      minDraftDeg: 2,
    },
  );

  assert.equal(report.backend, 'cpu');
  assert.equal(report.status, 'fail');
  assert.ok(report.sharedBvh.triangleCount === indices.length / 3);
  assert.ok(report.wallSummary.thinTriangleCount > 0, 'detects 1.0mm thin wall violation');
  assert.ok(report.wallSummary.minMM <= 1.05, `expected minMM <= 1.05, got ${report.wallSummary.minMM}`);
  assert.equal(report.thicknessColorsRgb.length, report.wallSummary.triangleCount * 3);
  assert.ok(report.moldSummary.undercutCount > 0, 'detects trapped overhang undercuts along +Z pull');
  assert.ok(report.undercut.undercutPins.length > 0, 'emits 3D spatial pins on undercut faces');
  assert.ok(report.partingLine.segmentCount > 0, 'extracts parting-line segments');

  // Verify heatmap ramp helper
  const red = wallThicknessColorRgb(0.8, 1.5, 6.0);
  const green = wallThicknessColorRgb(3.5, 1.5, 6.0);
  const blue = wallThicknessColorRgb(9.0, 1.5, 6.0);
  assert.ok(red[0] > 0.9 && red[1] < 0.3);
  assert.ok(green[1] > 0.7);
  assert.ok(blue[2] > 0.9);
});

test('reprojectTemporalFrameCpu reduces 1-spp Monte Carlo noise while rejecting depth/normal disocclusions', () => {
  assert.ok(TEMPORAL_REPROJECTION_WGSL.includes('fn reproject'));
  assert.ok(TEMPORAL_REPROJECTION_WGSL.includes('varianceGamma'));

  const W = 32;
  const H = 32;
  const N = W * H;
  const cleanRgb = new Float32Array(N * 3);
  const depth = new Float32Array(N);
  const normals = new Float32Array(N * 3);
  const zeroMotion = new Float32Array(N * 2);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const inBox = x >= 6 && x < 26 && y >= 6 && y < 26;
      if (inBox) {
        cleanRgb[i * 3] = 0.65;
        cleanRgb[i * 3 + 1] = 0.45;
        cleanRgb[i * 3 + 2] = 0.30;
        depth[i] = 5.0;
        normals[i * 3] = 0;
        normals[i * 3 + 1] = 0;
        normals[i * 3 + 2] = 1;
      } else {
        cleanRgb[i * 3] = 0.1;
        cleanRgb[i * 3 + 1] = 0.14;
        cleanRgb[i * 3 + 2] = 0.22;
        depth[i] = Infinity;
      }
    }
  }

  // Deterministic PRNG for reproducible 1-spp noise
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296 - 0.5;
  };
  const makeNoisy = () => {
    const out = new Float32Array(cleanRgb);
    for (let i = 0; i < N; i++) {
      if (!Number.isFinite(depth[i])) continue;
      out[i * 3] = Math.max(0, cleanRgb[i * 3] + rand() * 0.45);
      out[i * 3 + 1] = Math.max(0, cleanRgb[i * 3 + 1] + rand() * 0.45);
      out[i * 3 + 2] = Math.max(0, cleanRgb[i * 3 + 2] + rand() * 0.45);
    }
    return out;
  };

  const rmse = (buf) => {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < N; i++) {
      if (!Number.isFinite(depth[i])) continue;
      for (let c = 0; c < 3; c++) {
        const d = buf[i * 3 + c] - cleanRgb[i * 3 + c];
        sum += d * d;
        count++;
      }
    }
    return Math.sqrt(sum / count);
  };

  let histRgb = makeNoisy();
  const initialRmse = rmse(histRgb);
  let histCount = new Float32Array(N).fill(1);
  let lastResult = null;

  for (let frame = 0; frame < 10; frame++) {
    const curr = makeNoisy();
    lastResult = reprojectTemporalFrameCpu({
      width: W,
      height: H,
      currentRgb: curr,
      currentDepth: depth,
      currentNormals: normals,
      motionVectorsUv: zeroMotion,
      historyRgb: histRgb,
      historyDepth: depth,
      historyNormals: normals,
      historyCount: histCount,
    });
    histRgb = lastResult.resolvedRgb;
    histCount = lastResult.resolvedCount;
  }

  const finalRmse = rmse(histRgb);
  assert.ok(finalRmse < initialRmse * 0.55, `expected RMSE drop >45%: ${initialRmse.toFixed(4)} -> ${finalRmse.toFixed(4)}`);
  assert.equal(lastResult.reprojectionRate, 1);

  // Now simulate a sudden depth disocclusion jump in the center -> must reject history (zero ghosting)
  const disoccDepth = new Float32Array(depth);
  for (let y = 12; y < 20; y++) {
    for (let x = 12; x < 20; x++) {
      disoccDepth[y * W + x] = 2.0; // closer foreground surface
    }
  }
  const disoccRes = reprojectTemporalFrameCpu({
    width: W,
    height: H,
    currentRgb: cleanRgb,
    currentDepth: disoccDepth,
    currentNormals: normals,
    motionVectorsUv: zeroMotion,
    historyRgb: histRgb,
    historyDepth: depth,
    historyNormals: normals,
    historyCount: histCount,
  });
  assert.equal(disoccRes.disoccludedPixels, 64);
  assert.equal(disoccRes.resolvedCount[15 * W + 15], 1);

  // Verify camera motion vectors with identity matrices produce zero UV delta
  const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const ndcZ = new Float32Array(16).fill(0.5);
  const mv = computeCameraMotionVectors(id, id, ndcZ, 4, 4);
  assert.equal(mv.length, 32);
  for (let i = 0; i < mv.length; i++) {
    assert.ok(Math.abs(mv[i]) < 1e-6);
  }
});

test('EnvImportanceCdfCache caches HDRI MIS CDFs and evicts LRU entries at capacity', () => {
  const cache = new EnvImportanceCdfCache(2);
  const makeEnv = (r, g, b) => {
    const buf = new Uint8Array(8 * 4 * 4);
    for (let i = 0; i < 32; i++) {
      buf[i * 4] = r;
      buf[i * 4 + 1] = g;
      buf[i * 4 + 2] = b;
      buf[i * 4 + 3] = 255;
    }
    return buf;
  };

  const e1a = cache.getOrBuild('studio-softbox', makeEnv(240, 230, 220), 8, 4);
  const e1b = cache.getOrBuild('studio-softbox', makeEnv(240, 230, 220), 8, 4);
  assert.strictEqual(e1a, e1b, 'returns cached entry without rebuilding');

  cache.getOrBuild('sunset-sky', makeEnv(255, 160, 80), 8, 4);
  cache.getOrBuild('warehouse', makeEnv(180, 190, 200), 8, 4); // evicts studio-softbox

  assert.equal(cache.has('studio-softbox'), false);
  assert.equal(cache.has('sunset-sky'), true);
  assert.equal(cache.has('warehouse'), true);

  const st = cache.stats();
  assert.equal(st.size, 2);
  assert.equal(st.hits, 1);
  assert.equal(st.misses, 3);
  assert.equal(st.evictions, 1);
  assert.ok(st.bytesCached > 0);
});
