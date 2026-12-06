import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { rectanglePart, withNode } from '@barocss/cad-model/engine/doc';
import { refOf } from '@barocss/cad-model/app/bodyRef';
import {
  GPU_DRIVEN_INSTANCE_THRESHOLD,
  MeshAssemblyScene,
  buildLargeMeshAssemblyDoc,
  evaluateMemoryGuard,
  meshAssemblyBatches,
  meshAssemblyPlan,
  planMeshAssemblyGpuDriven,
  type MeshAssemblyBatch,
} from '../src/viewport/meshAssembly';
import { GpuRenderer } from '../src/viewport/gpuRenderer';
import { runStudioDfmSummary } from '../src/viewport/useGpuMaps';
import { OrbitCamera } from '../src/viewport/camera';

function makeUnitCubeBatch(count: number, prefix: string, opacity = 1): MeshAssemblyBatch {
  const positions = new Float32Array([
    -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1,
    -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1,
  ]);
  const normals = new Float32Array(positions.length);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    1, 2, 6, 1, 6, 5,
    3, 0, 4, 3, 4, 7,
  ]);
  const paths: string[] = [];
  const transforms: number[] = [];
  const colors: number[] = [];
  for (let i = 0; i < count; i++) {
    paths.push(`${prefix}/inst-${i}`);
    const tx = (i % 20) * 10 - 100;
    const ty = Math.floor(i / 20) * 10 - 40;
    const tz = -50 - (i % 5) * 15;
    transforms.push(
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      tx, ty, tz, 1,
    );
    colors.push(0.7, 0.72, 0.76);
  }
  return {
    geometry: { positions, normals, indices },
    paths,
    transforms,
    colors,
    opacity,
  };
}

function makePerspectiveViewProj(): readonly number[] {
  const aspect = 16 / 9;
  const f = 1 / Math.tan((45 * Math.PI) / 360);
  const near = 1;
  const far = 500;
  return [
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, far / (near - far), -1,
    0, 0, (far * near) / (near - far), 0,
  ];
}

test('MeshAssemblyScene activates AssemblySceneRenderer GPU-driven compaction at >= 250 instances', () => {
  const smallBatches = [makeUnitCubeBatch(40, 'rackA')];
  const smallPlan = planMeshAssemblyGpuDriven(smallBatches);
  assert.equal(smallPlan.stats.active, false);
  assert.equal(smallPlan.stats.instanceCount, 40);
  assert.equal(smallPlan.stats.threshold, GPU_DRIVEN_INSTANCE_THRESHOLD);

  const largeBatches = [
    makeUnitCubeBatch(180, 'rackA', 1),
    makeUnitCubeBatch(140, 'rackB', 0.85),
  ];
  const addedMeshes: { visible: boolean; instanceCount: number; bounds: null; geometry: { dispose(): void }; remove(): void; setInstances(): void }[] = [];
  const stubViewer = {
    add(_geom: unknown, opts: { instances?: { transforms: number[] } }) {
      const mesh = {
        visible: true,
        instanceCount: (opts.instances?.transforms.length ?? 0) / 16,
        bounds: null,
        geometry: { dispose() {} },
        remove() {},
        setInstances() {},
      };
      addedMeshes.push(mesh);
      return mesh;
    },
  };

  const scene = new MeshAssemblyScene();
  scene.update(stubViewer as never, largeBatches);
  assert.equal(scene.isGpuDrivenActive(), true);
  const stats = scene.getGpuDrivenStats();
  assert.equal(stats.instanceCount, 320);
  assert.equal(stats.batchCount, 2);
  assert.equal(stats.naiveDrawCalls, 320);
  assert.equal(stats.indirectDrawCalls, 2);
  assert.ok(stats.drawCallReductionPct > 99, `expected >99% draw call reduction, got ${stats.drawCallReductionPct}`);
  assert.equal(stats.packedMatrixBytes, 320 * 64);

  scene.setSelection(['rackA/inst-0', 'rackB']);
  const framePlan = scene.prepareGpuDrivenFrame({
    viewProj: makePerspectiveViewProj(),
    viewportWidth: 1280,
    viewportHeight: 720,
  });
  assert.ok(framePlan !== null);
  assert.equal(framePlan.highlight.selectedCount, 2);
  assert.equal(
    framePlan.telemetry.visibleParts
      + framePlan.telemetry.frustumCulled
      + framePlan.telemetry.hiZOccluded
      + framePlan.telemetry.subPixelCulled,
    320,
  );
  assert.equal(scene.getGpuDrivenStats().visibleParts, framePlan.telemetry.visibleParts);
});

test('GpuRenderer forwards temporalReprojection to PathTraceSession and syncs live camera updates', async () => {
  const calls: { options: unknown; syncedCameras: unknown[] } = { options: null, syncedCameras: [] };
  const fakeCamera = {
    projection: 'perspective',
    position: [0, 0, 100],
    target: [0, 0, 0],
    up: [0, 0, 1],
    fovY: 45,
    halfHeight: 50,
    near: 0.1,
    far: 1000,
  };
  const fakeSession = {
    width: 640,
    height: 360,
    samples: 1,
    running: false,
    async sample() { return 1; },
    async start() {},
    stop() {},
    async capture() { return { width: 640, height: 360, samples: 1, data: new Uint8Array(4) }; },
    async setCamera(cam: unknown) { calls.syncedCameras.push(cam); },
    interactiveStats() {
      return { samples: 1, cameraUpdates: calls.syncedCameras.length, temporalEnabled: true, temporalFrames: 1, envCdfCacheHit: true };
    },
    dispose() {},
  };
  const stubViewer = {
    camera: fakeCamera,
    grid: {},
    setBackground() {},
    requestRender() {},
    add() { return { visible: true, remove() {}, geometry: { dispose() {} } }; },
    createGeometry() { return { dispose() {} }; },
    async createPathTrace(opts: unknown) {
      calls.options = opts;
      return fakeSession;
    },
  };

  const renderer = Object.create(GpuRenderer.prototype) as GpuRenderer;
  Object.assign(renderer, { viewer: stubViewer, sync: () => {} });

  const cam = new OrbitCamera();
  const session = await renderer.createPathTrace(cam, { width: 640, height: 360 });
  assert.deepEqual(calls.options, { width: 640, height: 360, temporalReprojection: true });

  await renderer.syncPathTraceCamera(session, cam);
  assert.equal(calls.syncedCameras.length, 1);
  assert.equal(calls.syncedCameras[0], fakeCamera);

  await renderer.createPathTrace(cam, { width: 320, height: 240, temporalReprojection: false });
  assert.deepEqual(calls.options, { width: 320, height: 240, temporalReprojection: false });
});

test('runStudioDfmSummary evaluates unified @barocss/gpu DFM pipeline on Studio bodies', async () => {
  const base = rectanglePart(40, 30, 20);
  const evalBase = evaluateDoc(base, 1);
  assert.ok(evalBase.ok);
  const shelledDoc = withNode(base, { kind: 'shell', parent: refOf(evalBase.bodies[0]), thickness: 2, open: [] } as never);
  const evalShell = evaluateDoc(shelledDoc, 2);
  assert.ok(evalShell.ok);

  const summary = await runStudioDfmSummary(evalShell.bodies, null, {
    minWallThicknessMM: 1.5,
    pullDirection: [0, 0, 1],
    minDraftDeg: 2,
  });
  assert.equal(summary.state, 'ready');
  assert.equal(summary.backend, 'cpu');
  assert.ok(summary.minWallMM > 0 && summary.maxWallMM >= summary.minWallMM, JSON.stringify(summary));
  assert.ok(summary.partingLineSegments >= 0);
  assert.ok(summary.totalMs >= 0);
});

test('buildLargeMeshAssemblyDoc routes 5,000 parts through GPU-driven culling and memory guard (#1778)', () => {
  const doc = buildLargeMeshAssemblyDoc(5000);
  const plan = meshAssemblyPlan(doc);
  assert.ok(plan !== null, 'expected large rigid mesh rack to take GPU-driven fast path');
  const [[partDoc, placements]] = [...plan.parts.entries()];
  assert.equal(placements.length, 5000);
  const evaluated = evaluateDoc(partDoc, 1);
  assert.ok(evaluated.ok);
  const batches = meshAssemblyBatches(evaluated.bodies, placements);
  assert.equal(batches.length, 1);

  const cam = new OrbitCamera();
  cam.aspect = 16 / 9;
  cam.distance = 650;
  cam.target = [0, 0, 20];

  const { stats, framePlan } = planMeshAssemblyGpuDriven(batches, {
    camera: {
      viewProj: Array.from(cam.viewProjection()),
      viewportWidth: 1440,
      viewportHeight: 900,
    },
  });
  assert.equal(stats.active, true);
  assert.equal(stats.instanceCount, 5000);
  assert.ok(stats.drawCallReductionPct >= 99.9, `expected >= 99.9% reduction, got ${stats.drawCallReductionPct}`);
  assert.ok(stats.gpuBufferBytes > 0);
  assert.ok(stats.memoryStatus === 'ok' || stats.memoryStatus === 'warning');
  assert.ok(framePlan !== null);
  assert.equal(
    stats.visibleParts + stats.frustumCulled + stats.hiZOccluded + stats.subPixelCulled,
    5000,
  );

  // Verify memory guard thresholds cleanly
  const okGuard = evaluateMemoryGuard(8 * 1024 * 1024, 512);
  assert.equal(okGuard.memoryStatus, 'ok');
  const warnGuard = evaluateMemoryGuard(400 * 1024 * 1024, 512);
  assert.equal(warnGuard.memoryStatus, 'warning');
  const critGuard = evaluateMemoryGuard(490 * 1024 * 1024, 512);
  assert.equal(critGuard.memoryStatus, 'critical');
});
