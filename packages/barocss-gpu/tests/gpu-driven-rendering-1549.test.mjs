// #1549: GPU-Driven Rendering (Indirect Draw + Frustum/Hi-Z Culling) & View-Dependent Adaptive Tessellation tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DRAW_INDEXED_INDIRECT_STRIDE_U32,
  GPU_INSTANCE_STRIDE_WORDS,
  packGpuInstancesBuffer,
  packIndirectDrawTemplates,
  buildHiZPyramid,
  testAabbHiZOcclusion,
  executeGpuDrivenCullPass,
  computeAdaptivePatchTessellation,
  tessellateBicubicPatchAdaptive,
  buildHiZDownsampleWgsl,
  buildGpuDrivenCullWgsl,
  buildAdaptiveTessellationWgsl,
} from '../dist/engine/gpu-driven-rendering.js';

/** Builds a WebGPU (clip Z in [0, 1]) right-handed perspective view-projection matrix (column-major). */
function makeWebGpuViewProj(eye, target, up = [0, 1, 0], fovYDeg = 45, aspect = 16 / 9, near = 1, far = 2000) {
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = v => {
    const l = Math.hypot(v[0], v[1], v[2]);
    return [v[0] / l, v[1] / l, v[2] / l];
  };

  const zAxis = norm(sub(eye, target));
  const xAxis = norm(cross(up, zAxis));
  const yAxis = cross(zAxis, xAxis);

  // Column-major view matrix
  const view = [
    xAxis[0], yAxis[0], zAxis[0], 0,
    xAxis[1], yAxis[1], zAxis[1], 0,
    xAxis[2], yAxis[2], zAxis[2], 0,
    -dot(xAxis, eye), -dot(yAxis, eye), -dot(zAxis, eye), 1,
  ];

  // WebGPU perspective matrix (NDC Z in [0, 1])
  const f = 1 / Math.tan(((fovYDeg * Math.PI) / 180) * 0.5);
  const nf = 1 / (near - far);
  const proj = [
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, far * nf, -1,
    0, 0, far * near * nf, 0,
  ];

  // Multiply proj * view (column-major)
  const out = new Array(16).fill(0);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let s = 0;
      for (let k = 0; k < 4; k++) {
        s += proj[k * 4 + row] * view[col * 4 + k];
      }
      out[col * 4 + row] = s;
    }
  }
  return out;
}

/** Creates a curved 4x4 bicubic Bézier dome patch over [x0..x1] x [y0..y1] with height amplitude `amp`. */
function makeCurvedPatch(x0, x1, y0, y1, amp = 25) {
  const controlPoints = [];
  for (let j = 0; j < 4; j++) {
    const v = j / 3;
    const y = y0 + (y1 - y0) * v;
    for (let i = 0; i < 4; i++) {
      const u = i / 3;
      const x = x0 + (x1 - x0) * u;
      const z = amp * Math.sin(Math.PI * u) * Math.sin(Math.PI * v) + amp * 0.35 * Math.sin(Math.PI * u);
      controlPoints.push([x, y, z]);
    }
  }
  return { patchId: `patch_${x0}_${y0}`, controlPoints };
}

test('#1549 packGpuInstancesBuffer & packIndirectDrawTemplates emit exact WebGPU ABI buffers', () => {
  const templates = [
    { batchId: 'bolts', indexCount: 360, firstIndex: 0, baseVertex: 0, maxInstances: 500 },
    { batchId: 'plates', indexCount: 1200, firstIndex: 360, baseVertex: 120, maxInstances: 200 },
  ];
  const packedDraws = packIndirectDrawTemplates(templates);
  assert.equal(packedDraws.batchCount, 2);
  assert.equal(packedDraws.totalCapacity, 700);
  assert.equal(packedDraws.byteLength, 2 * DRAW_INDEXED_INDIRECT_STRIDE_U32 * 4);
  assert.equal(packedDraws.indirectArgs[0], 360);
  assert.equal(packedDraws.indirectArgs[1], 0);
  assert.equal(packedDraws.indirectArgs[4], 0);
  assert.equal(packedDraws.indirectArgs[5 + 0], 1200);
  assert.equal(packedDraws.indirectArgs[5 + 2], 360);
  assert.equal(packedDraws.indirectArgs[5 + 3], 120);
  assert.equal(packedDraws.indirectArgs[5 + 4], 500);

  const packedInst = packGpuInstancesBuffer([
    { instanceId: 'i0', batchIndex: 0, bounds: [-5, -5, -5, 5, 5, 5], lodBias: 1.25 },
    { instanceId: 'i1', batchIndex: 1, bounds: [10, 0, 0, 20, 10, 10] },
  ]);
  assert.equal(packedInst.instanceCount, 2);
  assert.equal(packedInst.byteLength, 2 * GPU_INSTANCE_STRIDE_WORDS * 4);
  assert.equal(packedInst.uint32[3], 0); // batchIndex 0
  assert.equal(packedInst.float32[11], Math.fround(Math.hypot(5, 5, 5))); // bounding sphere radius (f32)
  assert.equal(packedInst.uint32[GPU_INSTANCE_STRIDE_WORDS + 3], 1); // batchIndex 1
  assert.equal(packedInst.uint32[GPU_INSTANCE_STRIDE_WORDS + 13], 1); // instanceIndex 1
});

test('#1549 Hi-Z depth pyramid & executeGpuDrivenCullPass cull frustum, sub-pixel, and occluded instances into indirect args', () => {
  const vp = makeWebGpuViewProj([0, 0, 120], [0, 0, 0], [0, 1, 0], 45, 16 / 9, 1, 1000);
  const camera = { viewProj: vp, viewportWidth: 1280, viewportHeight: 720, reverseZ: false };

  // Create a 64x64 Hi-Z depth buffer where the center region has a near occluder wall at depth 0.50
  const w = 64;
  const h = 64;
  const depth0 = new Float32Array(w * h).fill(1.0);
  for (let y = 16; y < 48; y++) {
    for (let x = 16; x < 48; x++) {
      depth0[y * w + x] = 0.50;
    }
  }
  const hiz = buildHiZPyramid(depth0, w, h, false);
  assert.equal(hiz.levels.length, 7); // 64, 32, 16, 8, 4, 2, 1
  assert.equal(hiz.levels[hiz.levels.length - 1].width, 1);

  // Foreground box near z = 110 (closer than wall depth 0.50 -> NOT occluded)
  const frontBox = [-2, -2, 108, 2, 2, 112];
  assert.equal(testAabbHiZOcclusion(frontBox, vp, hiz), false);

  // Background box behind the wall at z = -200 (farther than wall depth 0.50 -> OCCLUDED)
  const backBox = [-5, -5, -210, 5, 5, -190];
  assert.equal(testAabbHiZOcclusion(backBox, vp, hiz), true);

  // Run full GPU-driven cull pass across 1,000 instances (visible + behind camera + behind occluder + tiny sub-pixel)
  const templates = [
    { batchId: 'b0', indexCount: 180, firstIndex: 0, baseVertex: 0, maxInstances: 600 },
    { batchId: 'b1', indexCount: 540, firstIndex: 180, baseVertex: 90, maxInstances: 600 },
  ];
  const instances = [];
  // 200 clearly visible in front of occluder / outside occluder wall
  for (let i = 0; i < 200; i++) {
    const x = -55 + (i % 20) * 1.2;
    const y = -20 + Math.floor(i / 20) * 4;
    instances.push({ instanceId: `vis_${i}`, batchIndex: i % 2, bounds: [x, y, 0, x + 1, y + 1, 2] });
  }
  // 400 behind camera (z > 150) -> frustum culled
  for (let i = 0; i < 400; i++) {
    instances.push({ instanceId: `behind_${i}`, batchIndex: i % 2, bounds: [-5, -5, 200 + i, 5, 5, 205 + i] });
  }
  // 250 behind the center occluder wall -> Hi-Z occluded
  for (let i = 0; i < 250; i++) {
    instances.push({ instanceId: `occ_${i}`, batchIndex: i % 2, bounds: [-3, -3, -250 - i * 0.5, 3, 3, -245 - i * 0.5] });
  }
  // 150 tiny sub-pixel specks far away -> sub-pixel culled
  for (let i = 0; i < 150; i++) {
    instances.push({ instanceId: `tiny_${i}`, batchIndex: i % 2, bounds: [-250, 0, -500, -249.99, 0.01, -499.99] });
  }

  const res = executeGpuDrivenCullPass(templates, instances, camera, {
    hiZPyramid: hiz,
    minScreenPixels: 1.0,
  });

  assert.equal(res.stats.totalInstances, 1000);
  assert.equal(res.stats.frustumCulled, 400);
  assert.ok(res.stats.hiZOccluded >= 200, `expected >= 200 Hi-Z occluded instances, got ${res.stats.hiZOccluded}`);
  assert.ok(res.stats.subPixelCulled >= 100, `expected >= 100 sub-pixel culled instances, got ${res.stats.subPixelCulled}`);
  assert.ok(res.stats.visibleInstances > 0 && res.stats.visibleInstances <= 250);
  const indirectSum = res.indirectArgs[1] + res.indirectArgs[DRAW_INDEXED_INDIRECT_STRIDE_U32 + 1];
  assert.equal(indirectSum, res.stats.visibleInstances);
  assert.equal(res.stats.activeBatchCount, 2);
});

test('#1549 computeAdaptivePatchTessellation & tessellateBicubicPatchAdaptive refine near camera and guarantee crack-free shared edges', () => {
  const patchLeft = makeCurvedPatch(-40, 0, -20, 20, 30);
  const patchRight = makeCurvedPatch(0, 40, -20, 20, 30);

  const nearCam = {
    viewProj: makeWebGpuViewProj([0, 0, 90], [0, 0, 0], [0, 1, 0], 45, 16 / 9, 1, 2000),
    viewportWidth: 1920,
    viewportHeight: 1080,
  };
  const farCam = {
    viewProj: makeWebGpuViewProj([0, 0, 900], [0, 0, 0], [0, 1, 0], 45, 16 / 9, 1, 2000),
    viewportWidth: 1920,
    viewportHeight: 1080,
  };

  const nearFactors = computeAdaptivePatchTessellation(patchLeft, nearCam, { targetPixelError: 0.5 });
  const farFactors = computeAdaptivePatchTessellation(patchLeft, farCam, { targetPixelError: 0.5 });
  assert.ok(
    nearFactors.innerU > farFactors.innerU && nearFactors.innerV > farFactors.innerV,
    `near camera should refine higher than far camera (near ${nearFactors.innerU}x${nearFactors.innerV} vs far ${farFactors.innerU}x${farFactors.innerV})`,
  );

  // Crack-free stitching invariant: patchLeft.edgeRight === patchRight.edgeLeft!
  const leftF = computeAdaptivePatchTessellation(patchLeft, nearCam, { targetPixelError: 0.6 });
  const rightF = computeAdaptivePatchTessellation(patchRight, nearCam, { targetPixelError: 0.6 });
  assert.equal(leftF.edgeRight, rightF.edgeLeft, 'shared seam must have bit-identical edge tessellation level');

  // Generate watertight stitched mesh and verify analytical unit normals and index bounds
  const mesh = tessellateBicubicPatchAdaptive(patchLeft, nearCam, { targetPixelError: 0.6 });
  assert.ok(mesh.vertexCount > 0 && mesh.triangleCount > 0);
  assert.equal(mesh.positions.length, mesh.vertexCount * 3);
  assert.equal(mesh.normals.length, mesh.vertexCount * 3);
  assert.equal(mesh.uvs.length, mesh.vertexCount * 2);
  assert.equal(mesh.indices.length, mesh.triangleCount * 3);
  for (let i = 0; i < mesh.indices.length; i++) {
    assert.ok(mesh.indices[i] < mesh.vertexCount);
  }
  for (let v = 0; v < mesh.vertexCount; v++) {
    const len = Math.hypot(mesh.normals[v * 3], mesh.normals[v * 3 + 1], mesh.normals[v * 3 + 2]);
    assert.ok(Math.abs(len - 1) < 1e-4, `normal ${v} must be unit-length (got ${len})`);
  }
});

test('#1549 WGSL compute shader generators emit the expected WebGPU declarations for Hi-Z, Indirect Cull, and Adaptive Tessellation', () => {
  const hizStd = buildHiZDownsampleWgsl({ reverseZ: false });
  const hizRev = buildHiZDownsampleWgsl({ reverseZ: true });
  assert.ok(hizStd.includes('@compute @workgroup_size(8, 8, 1)') && hizStd.includes('depth = max(depth, srcDepth'));
  assert.ok(hizRev.includes('depth = min(depth, srcDepth'));

  const cullWgsl = buildGpuDrivenCullWgsl({ workgroupSize: 64, enableHiZ: true, reverseZ: false });
  assert.ok(cullWgsl.includes('@compute @workgroup_size(64, 1, 1)'));
  assert.ok(cullWgsl.includes('struct DrawIndexedIndirectArgs'));
  assert.ok(cullWgsl.includes('atomicCompareExchangeWeak'));
  assert.ok(cullWgsl.includes('hizMip0'));

  const tessWgsl = buildAdaptiveTessellationWgsl({ workgroupSize: 64, maxTessLevel: 32 });
  assert.ok(tessWgsl.includes('@compute @workgroup_size(64, 1, 1)'));
  assert.ok(tessWgsl.includes('struct PatchTessFactors'));
  assert.ok(tessWgsl.includes('sqrt((0.75 * maxD2)'));
});

test('#1549 odd Hi-Z footprints preserve an opening at a mip partition', () => {
  const identity = [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const lip = [-.18,-.4,.6,-.02,.48,.7]; // over base column 2; over one base row tall, so tests mip 1
  for (const reverseZ of [false,true]) {
    const raw = new Float32Array(15).fill(reverseZ ? .9 : .3);
    assert.equal(testAabbHiZOcclusion(lip,identity,buildHiZPyramid(raw,5,3,reverseZ)),true);
    raw[7] = reverseZ ? 0 : 1;
    assert.equal(testAabbHiZOcclusion(lip,identity,buildHiZPyramid(raw,5,3,reverseZ)),false);
  }
});

test('#1549 disabled CPU instances are not compacted into an indirect draw', () => {
  const viewProj = [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const result = executeGpuDrivenCullPass([{batchId:'plates',indexCount:36,firstIndex:0,baseVertex:0,maxInstances:1}],
    [{instanceId:'hidden',batchIndex:0,flags:0,bounds:[-.1,-.1,.2,.1,.1,.3]}],
    {viewProj,viewportWidth:100,viewportHeight:100});
  assert.equal(result.indirectArgs[1],0);
});
