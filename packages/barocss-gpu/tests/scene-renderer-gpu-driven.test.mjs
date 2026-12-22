import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AssemblySceneRenderer,
  planAssemblyIndirectBatches,
  planAssemblyPackedBatches,
} from '../dist/viewer/index.js';
import {
  createGpuDrivenCullScratch,
  executeGpuDrivenCullPass,
  executePackedGpuDrivenCullPass,
} from '../dist/index.js';

function perspectiveColMajor(fovYRad, aspect, near, far) {
  const f = 1 / Math.tan(fovYRad / 2);
  const nf = 1 / (near - far);
  // WebGPU 0..1 clip Z right-handed perspective
  return [
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, far * nf, -1,
    0, 0, far * near * nf, 0,
  ];
}

function lookAtColMajor(eye, target, up) {
  let fx = target[0] - eye[0];
  let fy = target[1] - eye[1];
  let fz = target[2] - eye[2];
  const fl = Math.hypot(fx, fy, fz);
  fx /= fl; fy /= fl; fz /= fl;

  let rx = fy * up[2] - fz * up[1];
  let ry = fz * up[0] - fx * up[2];
  let rz = fx * up[1] - fy * up[0];
  const rl = Math.hypot(rx, ry, rz);
  rx /= rl; ry /= rl; rz /= rl;

  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  return [
    rx, ux, -fx, 0,
    ry, uy, -fy, 0,
    rz, uz, -fz, 0,
    -(rx * eye[0] + ry * eye[1] + rz * eye[2]),
    -(ux * eye[0] + uy * eye[1] + uz * eye[2]),
    fx * eye[0] + fy * eye[1] + fz * eye[2],
    1,
  ];
}

function mulMat4ColMajor(a, b) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0]
        + a[1 * 4 + r] * b[c * 4 + 1]
        + a[2 * 4 + r] * b[c * 4 + 2]
        + a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function makeCamera(eye, target, width = 1280, height = 720) {
  const proj = perspectiveColMajor((45 * Math.PI) / 180, width / height, 0.5, 400);
  const view = lookAtColMajor(eye, target, [0, 0, 1]);
  return {
    viewProj: mulMat4ColMajor(proj, view),
    viewportWidth: width,
    viewportHeight: height,
    reverseZ: false,
  };
}

test('planAssemblyIndirectBatches compacts 10,000 assembly parts into 4 indirect draw batches and filters hidden/invalid parts', () => {
  const geometries = ['flange', 'bracket', 'shaft', 'housing'];
  const materials = ['steel', 'aluminum'];
  const parts = [];

  for (let y = 0; y < 100; y++) {
    for (let x = 0; x < 100; x++) {
      const idx = y * 100 + x;
      const g = geometries[idx % 4];
      const m = materials[idx % 2];
      const wx = (x - 50) * 3;
      const wy = (y - 50) * 3;
      parts.push({
        id: `part-${idx}`,
        geometryId: g,
        materialId: m,
        indexCount: 360,
        worldBounds: [wx - 0.8, wy - 0.8, 0, wx + 0.8, wy + 0.8, 1.6],
        worldMatrix: [
          1, 0, 0, 0,
          0, 1, 0, 0,
          0, 0, 1, 0,
          wx, wy, 0, 1,
        ],
      });
    }
  }
  // Add hidden and degenerate parts that must be skipped
  parts.push({
    id: 'hidden-part',
    geometryId: 'flange',
    materialId: 'steel',
    indexCount: 120,
    worldBounds: [0, 0, 0, 1, 1, 1],
    visible: false,
  });
  parts.push({
    id: 'bad-aabb',
    geometryId: 'flange',
    materialId: 'steel',
    indexCount: 120,
    worldBounds: [0, 0, 0, Number.NaN, 1, 1],
  });

  const plan = planAssemblyIndirectBatches(parts);
  assert.equal(plan.totalInputParts, 10002);
  assert.equal(plan.visibleInputParts, 10000);
  assert.equal(plan.hiddenInputParts, 2);
  // 4 geometries x (idx%4 pairs deterministically with idx%2 -> 4 unique (geo, mat) pairs)
  assert.equal(plan.batchedDrawCalls, 4);
  assert.equal(plan.naiveDrawCalls, 10000);
  assert.equal(plan.drawCallReductionPct, 99.96);
  assert.equal(plan.packedMatrixBytes, 10000 * 16 * 4);
  assert.equal(plan.packedInstances.instanceCount, 10000);
  assert.equal(plan.packedInstances.byteLength, 10000 * 64);
});

test('AssemblySceneRenderer performs frustum + Hi-Z occlusion culling across 10,000 parts and encodes indirect draws', () => {
  const renderer = new AssemblySceneRenderer({ enableHiZ: true, minScreenPixels: 0.75 });
  const parts = [];
  for (let y = 0; y < 100; y++) {
    for (let x = 0; x < 100; x++) {
      const idx = y * 100 + x;
      const wx = (x - 50) * 2.5;
      const wy = y * 2.5 + 4;
      parts.push({
        id: `inst-${idx}`,
        geometryId: `mesh-${idx % 4}`,
        materialId: 'metal',
        indexCount: 240,
        worldBounds: [wx - 0.7, wy - 0.7, 0, wx + 0.7, wy + 0.7, 1.4],
      });
    }
  }
  renderer.setParts(parts);

  const camera = makeCamera([0, -24, 16], [0, 45, 0], 1280, 720);
  const frameNoHiZ = renderer.prepareFrame(camera);
  assert.equal(frameNoHiZ.telemetry.totalParts, 10000);
  assert.equal(frameNoHiZ.telemetry.hiZActive, false);
  assert.ok(frameNoHiZ.telemetry.frustumCulled > 2000, 'frustum culls off-screen instances');
  assert.ok(frameNoHiZ.telemetry.visibleParts > 500, 'visible instances remain inside frustum');
  assert.ok(frameNoHiZ.telemetry.indirectDrawCalls <= 4, 'collapsed into <= 4 indirect draws');
  assert.ok(frameNoHiZ.telemetry.drawCallReductionPct >= 99.95);

  // Build a foreground occluder depth buffer blocking the central screen band at very close depth
  const dw = 64;
  const dh = 64;
  const depthBuf = new Float32Array(dw * dh).fill(1.0);
  for (let py = 12; py < 56; py++) {
    for (let px = 14; px < 50; px++) {
      depthBuf[py * dw + px] = 0.08;
    }
  }
  renderer.updateDepthPyramid(depthBuf, dw, dh, false);

  const frameWithHiZ = renderer.prepareFrame(camera);
  assert.equal(frameWithHiZ.telemetry.hiZActive, true);
  assert.ok(frameWithHiZ.telemetry.hiZOccluded > 100, 'Hi-Z pyramid occludes instances behind foreground wall');
  assert.ok(frameWithHiZ.telemetry.visibleParts < frameNoHiZ.telemetry.visibleParts);

  // Verify per-instance debug classifier matches aggregate telemetry
  const classified = renderer.classifyInstances(camera);
  assert.equal(classified.length, 10000);
  const counts = { visible: 0, frustum: 0, hiz: 0, subpixel: 0 };
  for (const item of classified) counts[item.status]++;
  assert.equal(counts.visible, frameWithHiZ.telemetry.visibleParts);
  assert.equal(counts.frustum, frameWithHiZ.telemetry.frustumCulled);
  assert.equal(counts.hiz, frameWithHiZ.telemetry.hiZOccluded);

  // Verify section clip, highlight overlay state, and drawIndexedIndirect encoding
  renderer.setSectionClip({ normal: [0, 0, 1], offset: 12, cap: [0.9, 0.4, 0.2] });
  renderer.setSelection(['inst-10', 'inst-11']);
  renderer.setHover('inst-12');
  renderer.setGhosts(['inst-99']);

  const frameWithState = renderer.prepareFrame(camera);
  assert.deepEqual(frameWithState.sectionClip, { normal: [0, 0, 1], offset: 12, cap: [0.9, 0.4, 0.2] });
  assert.equal(frameWithState.highlight.selectedCount, 2);
  assert.equal(frameWithState.highlight.hoveredId, 'inst-12');
  assert.equal(frameWithState.highlight.ghostCount, 1);

  const recordedDraws = [];
  const fakePass = {
    drawIndexedIndirect(buf, offset) {
      recordedDraws.push({ buf, offset });
    },
  };
  const sentinelBuf = { label: 'indirect-args' };
  const emitted = renderer.encodePass(fakePass, sentinelBuf, frameWithState);
  assert.equal(emitted, frameWithState.indirectPlan.totalDrawCalls);
  assert.equal(recordedDraws.length, emitted);
  assert.equal(recordedDraws[0].buf, sentinelBuf);
  assert.equal(recordedDraws[0].offset, 0);
});

test('setPackedBatches + executePackedGpuDrivenCullPass match setParts telemetry bit-for-bit with zero-copy matrices & arena reuse', () => {
  const count = 10000;
  const localBounds = [-0.7, -0.7, 0, 0.7, 0.7, 1.4];
  const worldMatrices = new Float32Array(count * 16);
  const parts = [];

  for (let y = 0; y < 100; y++) {
    for (let x = 0; x < 100; x++) {
      const idx = y * 100 + x;
      const wx = (x - 50) * 2.5;
      const wy = y * 2.5 + 4;
      const off = idx * 16;
      worldMatrices[off] = 1;
      worldMatrices[off + 5] = 1;
      worldMatrices[off + 10] = 1;
      worldMatrices[off + 12] = wx;
      worldMatrices[off + 13] = wy;
      worldMatrices[off + 14] = 0;
      worldMatrices[off + 15] = 1;

      parts.push({
        id: `rack/m_${idx}`,
        geometryId: 'mesh-0',
        materialId: 'opacity-1.000',
        indexCount: 240,
        worldBounds: [wx - 0.7, wy - 0.7, 0, wx + 0.7, wy + 0.7, 1.4],
        worldMatrix: worldMatrices.subarray(off, off + 16),
      });
    }
  }

  const refRenderer = new AssemblySceneRenderer({ enableHiZ: true, minScreenPixels: 0.75 });
  const packedRenderer = new AssemblySceneRenderer({ enableHiZ: true, minScreenPixels: 0.75 });

  const refPlan = refRenderer.setParts(parts);
  const packedPlan = packedRenderer.setPackedBatches([
    {
      geometryId: 'mesh-0',
      materialId: 'opacity-1.000',
      indexCount: 240,
      localBounds,
      worldMatrices,
      idPrefix: 'rack/m_',
    },
  ]);

  // Zero-copy matrix sharing check
  assert.equal(packedPlan.batches[0].worldMatrices, worldMatrices);
  assert.equal(packedPlan.visibleInputParts, refPlan.visibleInputParts);
  assert.equal(packedPlan.packedMatrixBytes, refPlan.packedMatrixBytes);

  const dw = 64, dh = 64;
  const depthBuf = new Float32Array(dw * dh).fill(1.0);
  for (let py = 14; py < 52; py++) {
    for (let px = 16; px < 48; px++) depthBuf[py * dw + px] = 0.08;
  }
  refRenderer.updateDepthPyramid(depthBuf, dw, dh, false);
  packedRenderer.updateDepthPyramid(depthBuf, dw, dh, false);

  const camera = makeCamera([0, -24, 16], [0, 45, 0], 1280, 720);
  const refFrame = refRenderer.prepareFrame(camera);
  const packedFrame = packedRenderer.prepareFrame(camera);

  assert.equal(packedFrame.telemetry.visibleParts, refFrame.telemetry.visibleParts);
  assert.equal(packedFrame.telemetry.frustumCulled, refFrame.telemetry.frustumCulled);
  assert.equal(packedFrame.telemetry.hiZOccluded, refFrame.telemetry.hiZOccluded);
  assert.equal(packedFrame.telemetry.subPixelCulled, refFrame.telemetry.subPixelCulled);
  assert.equal(packedFrame.telemetry.indirectDrawCalls, refFrame.telemetry.indirectDrawCalls);

  // Also verify direct executeGpuDrivenCullPass vs executePackedGpuDrivenCullPass with reusable scratch
  const scratch = createGpuDrivenCullScratch();
  const directAoS = executeGpuDrivenCullPass(refPlan.templates, refPlan.instances, camera, {
    hiZPyramid: refRenderer.getDepthPyramid(),
    minScreenPixels: 0.75,
  });
  const directSoA1 = executePackedGpuDrivenCullPass(packedPlan.templates, packedPlan.packedInstances, camera, {
    hiZPyramid: packedRenderer.getDepthPyramid(),
    minScreenPixels: 0.75,
  }, scratch);
  const firstScratchBacking = scratch.visibleInstanceIndices.buffer;
  const directSoA2 = executePackedGpuDrivenCullPass(packedPlan.templates, packedPlan.packedInstances, camera, {
    hiZPyramid: packedRenderer.getDepthPyramid(),
    minScreenPixels: 0.75,
  }, scratch);
  assert.equal(scratch.visibleInstanceIndices.buffer, firstScratchBacking, 'scratch ArrayBuffer must be reused across frames');
  assert.deepEqual(directSoA2.stats, directAoS.stats);
  assert.deepEqual([...directSoA1.indirectArgs], [...directAoS.indirectArgs]);

  // Verify arena ArrayBuffer reuse when calling setPackedBatches again with <= capacity
  const firstArenaBuffer = packedPlan.packedInstances.float32.buffer;
  const smallerBuilt = planAssemblyPackedBatches([
    {
      geometryId: 'mesh-0',
      materialId: 'opacity-1.000',
      indexCount: 240,
      localBounds,
      worldMatrices: worldMatrices.subarray(0, 5000 * 16),
      idPrefix: 'rack/m_',
    },
  ], firstArenaBuffer);
  assert.equal(smallerBuilt.arenaBuffer, firstArenaBuffer, 'instance arena ArrayBuffer must be reused without reallocation');
  assert.equal(smallerBuilt.plan.visibleInputParts, 5000);

  // Verify lazy instanceIds and lazy instances getters work on demand
  assert.equal(packedPlan.batches[0].instanceIds[42], 'rack/m_42');
  assert.equal(packedPlan.instances[42].instanceId, 'rack/m_42');
  assert.equal(packedRenderer.classifyInstances(camera)[42].instanceId, 'rack/m_42');
});
