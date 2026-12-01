import test from 'node:test';
import assert from 'node:assert/strict';
import { triangleBvh, rayHit, nearestDistance2 } from '@barocss/cad';
import {
  prepareInstancedBatches,
  buildSceneBvh,
  raycastSceneBvh,
  raycastSceneBvhLinear,
} from '../dist/index.js';
import { packBvh, packedRayHit, packedNearestDistance2 } from '../dist/compute/bvhPack.js';
import { Viewer, Geometry, Mesh } from '../dist/viewer/viewer.js';
import { Camera } from '../dist/viewer/camera.js';
import { prepareGeometry } from '../dist/viewer/geometry.js';
import { frustumPlanes, boxInFrustum } from '../dist/viewer/bounds.js';
import { translation } from '../dist/viewer/math.js';

function makeUnitBoxGeometry(id = 'unit_box') {
  const faces = [
    { n: [0, 0, 1], v: [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]] },
    { n: [0, 0, -1], v: [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]] },
    { n: [1, 0, 0], v: [[0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]] },
    { n: [-1, 0, 0], v: [[-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5]] },
    { n: [0, 1, 0], v: [[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]] },
    { n: [0, -1, 0], v: [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]] },
  ];
  const positions = [], normals = [], uvs = [], indices = [];
  let base = 0;
  for (const face of faces) {
    for (const p of face.v) {
      positions.push(p[0], p[1], p[2]);
      normals.push(face.n[0], face.n[1], face.n[2]);
    }
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    base += 4;
  }
  return { id, positions, normals, uvs, indices };
}

function makeTorusMesh(majorR, minorR, majorSegs, minorSegs) {
  const positions = [], indices = [];
  for (let i = 0; i <= majorSegs; i++) {
    const u = (i / majorSegs) * Math.PI * 2;
    const cu = Math.cos(u), su = Math.sin(u);
    for (let j = 0; j <= minorSegs; j++) {
      const v = (j / minorSegs) * Math.PI * 2;
      const r = majorR + minorR * Math.cos(v);
      positions.push(r * cu, r * su, minorR * Math.sin(v));
    }
  }
  const stride = minorSegs + 1;
  for (let i = 0; i < majorSegs; i++) {
    for (let j = 0; j < minorSegs; j++) {
      const a = i * stride + j, b = a + 1, c = a + stride, d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  return { positions, indices };
}

test('1,000-instance assembly batching: draw reduction, micro-scale normal matrices, and lookup integrity', () => {
  const inputs = [];
  const geometries = ['bolt_m6', 'nut_m6', 'washer_m6', 'bracket', 'spacer'];
  const materials = ['steel_zinc', 'al_6061', 'brass', 'anodized_black'];

  for (let i = 0; i < 1000; i++) {
    const g = geometries[i % geometries.length];
    const m = materials[(i * 3) % materials.length];
    // Include CAD millimeter/micrometer scale (1e-4) to verify scale-invariant determinant check.
    const s = i % 25 === 0 ? 1e-4 : (i % 7 === 0 ? 0.5 : 1.0);
    inputs.push({
      id: `occ_${i}`,
      geometryId: g,
      materialId: m,
      worldMatrix: [
        s, 0, 0, 0,
        0, s * 2, 0, 0,
        0, 0, s * 0.5, 0,
        (i % 10) * 5, (Math.floor(i / 10) % 10) * 5, Math.floor(i / 100) * 5, 1,
      ],
      triangleCount: 64 + (i % geometries.length) * 16,
    });
  }
  for (let h = 0; h < 50; h++) {
    inputs.push({
      id: `hidden_${h}`,
      geometryId: 'bolt_m6',
      materialId: 'steel_zinc',
      worldMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -500, 1],
      triangleCount: 64,
      visible: false,
    });
  }

  const t0 = performance.now();
  const plan = prepareInstancedBatches(inputs);
  const elapsedMs = performance.now() - t0;

  assert.equal(plan.stats.totalInstances, 1000);
  assert.equal(plan.stats.hiddenInstances, 50);
  assert.equal(plan.stats.drawCallCount, 20);
  assert.equal(plan.stats.drawCallsSaved, 980);
  assert.ok(plan.stats.drawCallReductionRatio >= 0.98);
  assert.equal(plan.stats.instanceBufferBytes, 1000 * 104);
  assert.ok(elapsedMs < 250, `1,000-instance batching took ${elapsedMs.toFixed(1)}ms`);

  // Verify micro-scaled occurrence inverse-transpose normal matrix: diag(1/s, 1/(2s), 1/(0.5s)).
  const microRef = plan.instanceLookup.get('occ_0');
  assert.ok(microRef);
  const batch = plan.batches[microRef.batchIndex];
  const nOff = microRef.instanceIndex * 9;
  assert.ok(Math.abs(batch.normalMatrices[nOff + 0] - 1e4) < 1e-2);
  assert.ok(Math.abs(batch.normalMatrices[nOff + 4] - 5e3) < 1e-2);
  assert.ok(Math.abs(batch.normalMatrices[nOff + 8] - 2e4) < 1e-2);

  // Verify all 1,000 bidirectional lookups.
  for (let i = 0; i < 1000; i++) {
    const id = `occ_${i}`;
    const ref = plan.instanceLookup.get(id);
    assert.ok(ref, `missing instanceLookup for ${id}`);
    const rev = plan.pickIdLookup.get(ref.pickId);
    assert.equal(rev?.instanceId, id);
    assert.equal(plan.batches[ref.batchIndex].pickIds[ref.instanceIndex], ref.pickId);
  }
});

test('1,000-body SceneBvh raycast picking: 100% parity with linear scan and far-subtree pruning speedup', () => {
  const box = makeUnitBoxGeometry('fastener_box');
  const entries = [];
  let idx = 0;
  for (let ix = 0; ix < 10; ix++) {
    for (let iy = 0; iy < 10; iy++) {
      for (let iz = 0; iz < 10; iz++) {
        const s = idx % 100 === 0 ? 1e-3 : 1.0;
        entries.push({
          nodeId: `body_${idx++}`,
          geometryId: box.id,
          materialId: 'steel',
          geometry: box,
          worldMatrix: [
            s, 0, 0, 0,
            0, s, 0, 0,
            0, 0, s, 0,
            ix * 3, iy * 3, -iz * 3, 1,
          ],
        });
      }
    }
  }
  // Add an exact overlapping tie pair to confirm stackDist pruning never drops equal-distance ties.
  entries.push({
    nodeId: 'tie_a',
    geometryId: box.id,
    materialId: 'steel',
    geometry: box,
    worldMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 60, 0, 0, 1],
  });
  entries.push({
    nodeId: 'tie_b',
    geometryId: box.id,
    materialId: 'steel',
    geometry: box,
    worldMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 60, 0, 0, 1],
  });

  const bvh = buildSceneBvh(entries, { maxLeafSize: 4 });
  assert.equal(bvh.stats.entryCount, 1002);
  assert.equal(bvh.stats.totalTriangles, 1002 * 12);

  const rays = [];
  for (let ix = 0; ix < 10; ix++) {
    for (let iy = 0; iy < 10; iy++) {
      rays.push({ origin: [ix * 3 + 0.05, iy * 3 - 0.05, 10], direction: [0, 0, -1], near: 0, far: 200 });
    }
  }
  for (let i = 0; i < 150; i++) {
    rays.push({
      origin: [(i * 7) % 30 - 1, (i * 11) % 30 - 1, 15],
      direction: [((i % 7) - 3) * 0.06, (((i * 3) % 7) - 3) * 0.06, -1],
      near: 0,
      far: 200,
    });
  }
  for (let i = 0; i < 49; i++) {
    rays.push({ origin: [1.5 + (i % 9) * 3, 1.5, 10], direction: [0, 0, -1], near: 0, far: 200 });
  }
  rays.push({ origin: [60, 0, 5], direction: [0, 0, -1], near: 0, far: 200 });

  const stats = { nodesVisited: 0, aabbsTested: 0, entriesTested: 0, trianglesTested: 0 };
  let totalNodes = 0, totalTris = 0;
  for (const ray of rays) {
    const expected = raycastSceneBvhLinear(bvh, ray);
    const actual = raycastSceneBvh(bvh, ray, stats);
    assert.deepEqual(actual, expected);
    totalNodes += stats.nodesVisited;
    totalTris += stats.trianglesTested;
  }
  const tieHit = raycastSceneBvh(bvh, { origin: [60, 0, 5], direction: [0, 0, -1], near: 0, far: 200 });
  assert.equal(tieHit?.nodeId, 'tie_a');

  const triReduction = 1 - totalTris / (rays.length * bvh.stats.totalTriangles);
  assert.ok(triReduction > 0.96, `expected >96% triangle pruning, got ${(triReduction * 100).toFixed(2)}%`);
  assert.ok(totalNodes / rays.length < 40, `expected <40 nodes visited/ray with far-subtree pruning, got ${(totalNodes / rays.length).toFixed(1)}`);

  const tLin = performance.now();
  for (const ray of rays) raycastSceneBvhLinear(bvh, ray);
  const linearMs = performance.now() - tLin;

  const tBvh = performance.now();
  for (const ray of rays) raycastSceneBvh(bvh, ray);
  const bvhMs = performance.now() - tBvh;
  assert.ok(bvhMs < linearMs, `BVH (${bvhMs.toFixed(2)}ms) must outperform linear (${linearMs.toFixed(2)}ms)`);
});

test('PackedBvh high-density curved mesh raycast parity, near-child-first speed, and empty-BVH safety', () => {
  // Empty BVH must never infinite-loop.
  const emptyPacked = packBvh({
    positions: new Float64Array(0),
    indices: new Uint32Array(0),
    box: new Float64Array(0),
    left: new Int32Array(0),
    start: new Int32Array(0),
    count: new Int32Array(0),
    order: new Uint32Array(0),
    nodes: 0,
    size: 0,
  });
  assert.equal(packedRayHit(emptyPacked, 0, 0, 5, 0, 0, -1), Infinity);
  assert.equal(packedNearestDistance2(emptyPacked, 0, 0, 0, 42), 42);

  // High-density torus: 120 * 48 * 2 = 11,520 triangles.
  const torus = makeTorusMesh(10, 3, 120, 48);
  const bvh = triangleBvh(torus.positions, torus.indices);
  const packed = packBvh(bvh);
  assert.equal(packed.triangleCount, 11520);

  let seed = 42;
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let hits = 0;
  const t0 = performance.now();
  for (let i = 0; i < 600; i++) {
    const angle = rand() * Math.PI * 2;
    const ox = Math.cos(angle) * 20, oy = Math.sin(angle) * 20, oz = (rand() - 0.5) * 12;
    const tx = Math.cos(angle + (rand() - 0.5) * 0.4) * 10, ty = Math.sin(angle + (rand() - 0.5) * 0.4) * 10, tz = (rand() - 0.5) * 3;
    const dx = tx - ox, dy = ty - oy, dz = tz - oz, l = Math.hypot(dx, dy, dz);
    const d = [dx / l, dy / l, dz / l];
    const kernelT = rayHit(bvh, [ox, oy, oz], d);
    const packedT = packedRayHit(packed, ox, oy, oz, d[0], d[1], d[2]);
    if (Number.isFinite(kernelT)) hits++;
    assert.ok(
      Number.isFinite(kernelT) === Number.isFinite(packedT) || Math.abs(kernelT - packedT) < 1e-3,
      `ray ${i}: kernel=${kernelT} vs packed=${packedT}`,
    );
    if (Number.isFinite(kernelT) && Number.isFinite(packedT)) {
      assert.ok(Math.abs(kernelT - packedT) <= 1e-4 * bvh.size, `ray ${i}: ${kernelT} vs ${packedT}`);
    }
  }
  const elapsedMs = performance.now() - t0;
  assert.ok(hits > 200, `expected >200 torus hits, got ${hits}`);
  assert.ok(elapsedMs < 500, `600 high-density torus raycasts took ${elapsedMs.toFixed(1)}ms`);

  // Verify nearestDistance2 parity as well.
  for (let i = 0; i < 100; i++) {
    const qx = (rand() - 0.5) * 30, qy = (rand() - 0.5) * 30, qz = (rand() - 0.5) * 10;
    const kd = Math.sqrt(nearestDistance2(bvh, qx, qy, qz));
    const pd = Math.sqrt(packedNearestDistance2(packed, qx, qy, qz));
    assert.ok(Math.abs(kd - pd) <= 1e-4 * bvh.size);
  }
});

test('Viewer 1,000-instance frustum culling, CPU raycast accuracy, and zero GPU resource leaks across resize/clear/dispose', () => {
  const liveBuffers = new Set();
  const liveTextures = new Set();
  let totalBuffers = 0, totalTextures = 0;

  const makeBuffer = desc => {
    totalBuffers++;
    const buf = {
      label: desc?.label ?? 'buf',
      size: desc?.size ?? 0,
      destroyed: false,
      destroy() {
        assert.equal(this.destroyed, false, `double destroy on buffer ${this.label}`);
        this.destroyed = true;
        liveBuffers.delete(this);
      },
    };
    liveBuffers.add(buf);
    return buf;
  };
  const makeTexture = desc => {
    totalTextures++;
    const size = desc?.size ?? [1, 1];
    const tex = {
      label: desc?.label ?? 'tex',
      width: size[0],
      height: size[1],
      destroyed: false,
      createView() { return {}; },
      destroy() {
        assert.equal(this.destroyed, false, `double destroy on texture ${this.label}`);
        this.destroyed = true;
        liveTextures.delete(this);
      },
    };
    liveTextures.add(tex);
    return tex;
  };

  const device = {
    limits: { maxTextureDimension2D: 8192, maxBufferSize: 256 * 1024 * 1024 },
    queue: { writeBuffer() {}, writeTexture() {}, submit() {}, onSubmittedWorkDone: () => Promise.resolve() },
    createBuffer: makeBuffer,
    createTexture: makeTexture,
    createBindGroup: () => ({}),
    createSampler: () => ({}),
    destroy() {},
  };

  const viewer = Object.create(Viewer.prototype);
  const pipeline = { getBindGroupLayout: () => ({}) };
  const pipelines = new Map([
    ['lit', pipeline], ['unlit', pipeline], ['output', pipeline], ['oitComposite', pipeline],
  ]);
  const canvas = { width: 640, height: 480, clientWidth: 640, clientHeight: 480 };
  Object.assign(viewer, {
    canvas,
    options: { antialias: true },
    camera: new Camera({ position: [0, -60, 45], target: [0, 0, 0], up: [0, 0, 1], fovY: 40 }),
    lights: [],
    environment: {},
    grid: { visible: false },
    device,
    context: { unconfigure() {} },
    contextConfigured: true,
    pipelines,
    materialLayout: {},
    surfaceLayout: {},
    atlasLayout: {},
    mipSampler: {},
    rampSampler: {},
    envSampler: {},
    shadowSampler: {},
    atlasSampler: {},
    white: { texture: makeTexture({ size: [1, 1], label: 'white' }), group: {} },
    black: makeTexture({ size: [1, 1], label: 'black' }),
    emptyShadow: makeTexture({ size: [1, 1], label: 'emptyShadow' }),
    emptyFront: makeTexture({ size: [1, 1], label: 'emptyFront' }),
    emptyFrontSamples: makeTexture({ size: [1, 1], label: 'emptyFrontSamples' }),
    brdfLut: makeTexture({ size: [4, 4], label: 'brdfLut' }),
    frameBuffer: makeBuffer({ size: 2368, label: 'frame' }),
    outputBuffer: makeBuffer({ size: 512, label: 'output' }),
    objectBuffer: makeBuffer({ size: 64 * 512, label: 'object' }),
    objectCapacity: 64,
    objectData: new Float32Array((64 * 512) / 4),
    shadowFrameBuffers: [makeBuffer({ size: 2368, label: 'shadowFrame0' })],
    shadowFrameGroups: [],
    shadowCapGroups: [],
    zeroParams: makeBuffer({ size: 64, label: 'zeroParams' }),
    identityInstance: makeBuffer({ size: 68, label: 'identityInstance' }),
    meshes: [],
    geometries: new Set(),
    textures: new Set(),
    renderTargets: new Set(),
    pathTraces: new Set(),
    costRecords: new Map(),
    freeSlots: [],
    nextSlot: 0,
    nextId: 1,
    pickSceneRevision: 0,
    disposed: false,
    recovering: null,
    recoveryFailure: null,
    scheduled: 0,
    waiters: [],
    pixelRatio: 1,
    accelerate: true,
    orderIndependent: true,
    clip: null,
    targets: null,
    pickTargets: null,
    oit: null,
    bloomChain: null,
    focusPass: null,
    shadowMap: null,
    lightProbe: null,
    atlas: { font: 'monospace', fields: [], added: [] },
    atlasVersion: 1,
    atlasGpu: null,
    zeroUV: null,
    zeroUVBuffers: [],
    visOpaque: [],
    visTransparent: [],
    visEntries: [],
    requestRender() {},
    bindFrames() {},
  });

  const box = makeUnitBoxGeometry('inst_box');
  const geom = viewer.createGeometry({ positions: box.positions, normals: box.normals, indices: box.indices });

  // 1) 1,000 instances on a single instanced Mesh (10x10x10 grid).
  const transforms = new Float32Array(1000 * 16);
  const colors = new Float32Array(1000 * 3);
  let k = 0;
  for (let ix = 0; ix < 10; ix++) {
    for (let iy = 0; iy < 10; iy++) {
      for (let iz = 0; iz < 10; iz++) {
        const m = translation([(ix - 4.5) * 3, (iy - 4.5) * 3, (iz - 4.5) * 3]);
        transforms.set(m, k * 16);
        colors[k * 3] = ix / 9;
        colors[k * 3 + 1] = iy / 9;
        colors[k * 3 + 2] = iz / 9;
        k++;
      }
    }
  }
  const instMesh = viewer.add(geom, { name: 'assembly_1000', instances: { transforms, colors } });
  const bounds = instMesh.bounds;
  assert.ok(bounds);
  assert.equal(bounds.min[0], -14);
  assert.equal(bounds.max[0], 14);

  // Upload geometry & instance buffer.
  viewer.upload(geom);
  viewer.instanceBuffer(instMesh);

  // Test CPU raycast accuracy against multiple specific instances across the 1,000-instance scene tree.
  viewer.camera.position = [0, 0, 50];
  viewer.camera.target = [0, 0, 0];
  viewer.camera.up = [0, 1, 0];
  viewer.camera.clip(bounds);
  const vp = viewer.camera.viewProjection(viewer.aspect);
  const project = pt => {
    const q = [0, 1, 3].map(r => vp[r] * pt[0] + vp[4 + r] * pt[1] + vp[8 + r] * pt[2] + vp[12 + r]);
    return [(q[0] / q[2] * 0.5 + 0.5) * canvas.clientWidth, (0.5 - q[1] / q[2] * 0.5) * canvas.clientHeight];
  };
  for (const [ix, iy] of [[0, 0], [4, 5], [9, 9], [2, 7]]) {
    // Top layer (iz = 9) is nearest to camera at z = +50.
    const expectedInstance = ix * 100 + iy * 10 + 9;
    const [sx, sy] = project([(ix - 4.5) * 3, (iy - 4.5) * 3, 4.5 * 3 + 0.5]);
    const hit = viewer.raycast(sx, sy);
    assert.ok(hit, `expected raycast hit for (${ix}, ${iy})`);
    assert.equal(hit.mesh, instMesh);
    assert.equal(hit.instance, expectedInstance);
  }

  // 2) Test clear() destroys instanced mesh's GPU instance buffer without leaking!
  const beforeClearBuffers = liveBuffers.size;
  viewer.clear();
  assert.ok(liveBuffers.size < beforeClearBuffers, 'clear() must destroy geometry & instance GPU buffers');
  assert.equal(instMesh.instances.buffer, null);

  // 3) 500 separate meshes sharing one geometry + frustum culling verification.
  const sharedGeom = viewer.createGeometry({ positions: box.positions, normals: box.normals, indices: box.indices });
  for (let i = 0; i < 500; i++) {
    viewer.add(sharedGeom, {
      transform: translation([(i % 25 - 12) * 3, (Math.floor(i / 25) - 10) * 3, 0]),
    });
  }
  viewer.camera.position = [0, -120, 90];
  viewer.camera.target = [0, 0, 0];
  viewer.camera.up = [0, 0, 1];
  viewer.fit();
  const fullView = viewer.visibleMeshes(viewer.camera.viewProjection(viewer.aspect));
  assert.equal(fullView.opaque.length, 500);
  assert.equal(fullView.culled, 0);

  // Zoom in close to origin: majority of the 500 meshes must be frustum-culled!
  viewer.camera.position = [0, -6, 4];
  viewer.camera.target = [0, 0, 0];
  viewer.camera.clip(viewer.sceneBounds());
  const closeView = viewer.visibleMeshes(viewer.camera.viewProjection(viewer.aspect));
  assert.ok(closeView.culled > 400, `expected >400 culled meshes up close, got ${closeView.culled}`);
  assert.equal(closeView.opaque.length + closeView.culled, 500);

  // Verify frustumPlanes / boxInFrustum directly agrees with visibleMeshes.
  const planes = frustumPlanes(viewer.camera.viewProjection(viewer.aspect));
  assert.equal(boxInFrustum(planes, { min: [-1, -1, -1], max: [1, 1, 1] }), true);
  assert.equal(boxInFrustum(planes, { min: [100, 100, -1], max: [102, 102, 1] }), false);

  // 4) Repeated resize + OIT + pick targets + zeroUV growth + atlas recreation -> zero leaked GPU resources on dispose!
  for (let r = 0; r < 20; r++) {
    const w = 320 + r * 32;
    const h = 240 + r * 24;
    canvas.width = w;
    canvas.height = h;
    viewer.ensureTargets(w, h);
    if (r % 2 === 0) viewer.ensureOit(w, h);
    if (r % 3 === 0) viewer.ensurePickTargets();
  }
  // Force zeroUV growth across multiple capacities to confirm older zeroUV buffers are tracked and destroyed.
  viewer.zeroUVs(1000);
  viewer.zeroUVs(100000);
  viewer.zeroUVs(300000);

  // Force glyph atlas texture recreation via labelFont & redrawGlyphs.
  viewer.atlasGpu = { device, texture: makeTexture({ size: [1024, 1024], label: 'atlas1' }), group: {}, atlas: viewer.atlas };
  viewer.redrawGlyphs();
  assert.equal(viewer.atlasGpu, null);

  // Dispose must release EVERY remaining live GPU buffer and texture cleanly.
  viewer.dispose();
  assert.equal(liveBuffers.size, 0, `leaked GPU buffers: ${[...liveBuffers].map(b => b.label).join(', ')}`);
  assert.equal(liveTextures.size, 0, `leaked GPU textures: ${[...liveTextures].map(t => t.label).join(', ')}`);
  assert.ok(totalBuffers > 10 && totalTextures > 100, `expected substantial resize allocation churn, got ${totalBuffers} bufs / ${totalTextures} texs`);
});
