// #1570: 10,000+ Part Large Assembly Out-of-Core Streaming, SAH-BVH HLOD Cut & LRU Cache tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAssemblyHlodTree,
  evaluateAssemblyStreamingFrame,
  AssemblyStreamingCache,
  raycastAssemblyHlod,
  queryAssemblyBox,
  MemoryOutOfCoreChunkStore,
  LazyExactBrepLoader,
  benchmarkOutOfCoreAssembly10k,
} from '../src/index.ts';

/** Generates a synthetic 12,000-part 3D factory/machine assembly with 24 shared part prototypes. */
function makeLargeAssembly(nx = 30, ny = 20, nz = 20) {
  const definitions = Array.from({ length: 24 }, (_, d) => ({
    definitionId: `proto_${d}`,
    lod0Triangles: 200 + d * 80,
    lod0Bytes: 16_384 + d * 4096,
  }));

  const instances = [];
  let idx = 0;
  for (let ix = 0; ix < nx; ix++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let iz = 0; iz < nz; iz++) {
        const cx = ix * 120;
        const cy = iy * 120;
        const cz = iz * 120;
        const half = 12 + ((idx * 7) % 18); // 24..60 mm part sizes
        instances.push({
          instanceId: `part_${idx}`,
          definitionId: `proto_${idx % definitions.length}`,
          bounds: [cx - half, cy - half, cz - half, cx + half, cy + half, cz + half],
          category: idx % 5 === 0 ? 'fastener' : 'structural',
        });
        idx++;
      }
    }
  }
  return { definitions, instances };
}

test('#1570 buildAssemblyHlodTree builds SAH-BVH over 12,000 instanced parts rapidly with valid bounds', () => {
  const { definitions, instances } = makeLargeAssembly(30, 20, 20); // 12,000 parts!
  assert.equal(instances.length, 12_000);

  const t0 = performance.now();
  const tree = buildAssemblyHlodTree(definitions, instances, { maxLeafSize: 8, sahBins: 12 });
  const buildMs = performance.now() - t0;

  assert.equal(tree.stats.instanceCount, 12_000);
  assert.equal(tree.stats.uniqueDefinitionCount, 24);
  assert.equal(tree.stats.instancingRatio, 500);
  assert.ok(tree.stats.nodeCount > 1000);
  assert.ok(tree.stats.maxDepth <= 32);
  assert.ok(buildMs < 2000, `12,000-part SAH-BVH build took ${buildMs.toFixed(1)} ms`);

  // Root bounds enclose every single instance
  const rb = tree.totalBounds;
  assert.ok(rb[0] < 0 && rb[3] > 29 * 120);
  assert.ok(rb[1] < 0 && rb[4] > 19 * 120);
  assert.ok(rb[2] < 0 && rb[5] > 19 * 120);
});

test('#1570 evaluateAssemblyStreamingFrame culls frustum, collapses distant HLOD clusters, and honors triangle budget', () => {
  const { definitions, instances } = makeLargeAssembly(30, 20, 20); // 12,000 parts
  const tree = buildAssemblyHlodTree(definitions, instances, { maxLeafSize: 8 });

  // 1. Far overview camera looking at the assembly center: HLOD clusters collapse distant subtrees dramatically!
  const farCam = {
    eye: [-6000, -6000, 5000],
    target: [1800, 1200, 1200],
    fovYDeg: 45,
    aspect: 16 / 9,
    viewportHeightPx: 1080,
  };
  const farFrame = evaluateAssemblyStreamingFrame(tree, farCam, {
    hlodPixelErrorThreshold: 4.0,
    minInstancePixels: 1.5,
    enableHlodClusters: true,
  });

  // All 12,000 instances are accounted for (culled + collapsed + rendered)
  const accounted =
    farFrame.stats.frustumCulledInstances +
    farFrame.stats.subPixelCulledInstances +
    farFrame.stats.hlodCollapsedInstances +
    farFrame.stats.renderedIndividualInstances;
  assert.equal(accounted, 12_000);
  assert.ok(farFrame.hlodClusters.length > 0, 'distant view should activate HLOD cluster proxies');
  assert.ok(farFrame.stats.hlodCollapsedInstances > 5000, `expected > 5000 HLOD-collapsed parts, got ${farFrame.stats.hlodCollapsedInstances}`);
  assert.ok(farFrame.stats.triangleReductionRatio > 0.85, `expected > 85% triangle reduction, got ${(farFrame.stats.triangleReductionRatio * 100).toFixed(1)}%`);
  assert.ok(farFrame.stats.drawCallCount < 400, `instancing + HLOD should keep draw calls compact (got ${farFrame.stats.drawCallCount})`);

  // 2. Close-up inspection camera inside assembly center looking +X: > 60% behind/outside frustum + LOD0 near parts + triangle budget enforcement
  const closeCam = {
    eye: [1800, 1200, 1200],
    target: [2400, 1200, 1200],
    fovYDeg: 45,
    aspect: 16 / 9,
    viewportHeightPx: 1080,
  };
  const budgeted = evaluateAssemblyStreamingFrame(tree, closeCam, {
    maxFrameTriangles: 250_000,
  });
  assert.ok(budgeted.stats.frustumCulledInstances > 6000, `close camera should frustum-cull > 50% of assembly (got ${budgeted.stats.frustumCulledInstances})`);
  assert.ok(budgeted.stats.renderedTriangles <= 250_000, `triangle budget respected (${budgeted.stats.renderedTriangles} <= 250000)`);
  assert.ok(budgeted.visibleInstances.some(v => v.lodLevel === 0), 'nearest parts render at full LOD0');
});

test('#1570 AssemblyStreamingCache enforces strict byte budget with LRU eviction, coarse-LOD fallback, and pinned parts', () => {
  const { definitions, instances } = makeLargeAssembly(10, 10, 10); // 1,000 parts
  const tree = buildAssemblyHlodTree(definitions, instances);

  // Tight 200 KiB budget to exercise streaming, coarse fallback, pinning, and LRU eviction
  const cache = new AssemblyStreamingCache({
    memoryBudgetBytes: 200 * 1024,
    maxRequestsPerFrame: 8,
  });

  // Pre-seed coarse LOD2 chunks for proto_0..proto_5 so fallback rendering works immediately
  for (let d = 0; d < 6; d++) {
    cache.commitLoadedChunk(`proto_${d}`, 2, 4096, 40);
  }
  // Pin proto_0 (e.g. currently selected/edited part) so it is never evicted
  cache.pinDefinition('proto_0');

  const cam = {
    eye: [-80, -80, 80],
    target: [300, 300, 300],
    fovYDeg: 45,
    aspect: 16 / 9,
    viewportHeightPx: 1080,
  };
  const frame = evaluateAssemblyStreamingFrame(tree, cam, { enableHlodClusters: false });
  const plan1 = cache.planStreamingStep(frame);
  assert.ok(plan1.requestsToLoad.length > 0 && plan1.requestsToLoad.length <= 8);
  assert.ok(plan1.fallbackRenderCount > 0, 'pre-seeded LOD2 chunks should provide coarse fallback while LOD0/1 stream in');

  // Stream in chunks across multiple frames and push cache past 200 KiB to trigger LRU eviction
  for (let step = 0; step < 6; step++) {
    const plan = cache.planStreamingStep(frame);
    for (const req of plan.requestsToLoad) {
      cache.commitLoadedRequest(req, req.estimatedBytes);
    }
  }

  // Force extra cold chunks to guarantee eviction pressure
  for (let k = 0; k < 12; k++) {
    cache.commitLoadedChunk(`cold_asset_${k}`, 0, 32_768, 500);
  }

  const stats = cache.getStats();
  assert.ok(stats.usedBytes <= stats.budgetBytes, `cache stayed within byte budget (${stats.usedBytes} <= ${stats.budgetBytes})`);
  assert.ok(stats.evictionCount > 0, 'cold unpinned chunks were evicted by LRU');
  assert.equal(cache.hasChunk('proto_0', 2), true, 'pinned definition proto_0 survived eviction pressure');
});

test('#1570 raycastAssemblyHlod and queryAssemblyBox perform exact O(log N) picking and section-box queries', () => {
  const { definitions, instances } = makeLargeAssembly(20, 20, 20); // 8,000 parts
  const tree = buildAssemblyHlodTree(definitions, instances);

  // Ray straight along +X through row (y=240, z=360) hits all 20 parts along ix = 0..19 in ascending distance order!
  const hits = raycastAssemblyHlod(tree, [-200, 240, 360], [1, 0, 0]);
  assert.equal(hits.length, 20, `expected 20 hits along row, got ${hits.length}`);
  for (let i = 1; i < hits.length; i++) {
    assert.ok(hits[i].tEnter >= hits[i - 1].tEnter, 'raycast hits must be sorted nearest-first');
  }
  assert.ok(Math.abs(hits[0].distanceMM - (200 - (tree.instances[hits[0].instanceIndex].bounds[3] - 0))) < 50);

  // 3D Section-box query covering a 3 x 3 x 3 sub-block of parts (ix in [2..4], iy in [3..5], iz in [1..3])
  const boxHits = queryAssemblyBox(tree, [210, 330, 90, 510, 630, 390]);
  assert.equal(boxHits.length, 27, `expected 3x3x3 = 27 parts in section box, got ${boxHits.length}`);
});

test('#1570 refuses oversize and invalid streamed chunks without evicting residents', () => {
  const cache = new AssemblyStreamingCache({memoryBudgetBytes: 1024});
  cache.commitLoadedChunk('coarse_fixture', 2, 768);
  const before = cache.getStats();
  for (const size of [1025, NaN, Infinity, -1, 1.25]) {
    assert.deepEqual(cache.commitLoadedChunk('oversize_fixture', 0, size), []);
    assert.equal(cache.hasChunk('oversize_fixture', 0), false);
    assert.deepEqual(cache.getStats(), before);
  }
  assert.equal(before.budgetBytes, 1024);
  assert.equal(cache.hasChunk('coarse_fixture', 2), true);
  assert.throws(() => new AssemblyStreamingCache({memoryBudgetBytes: Infinity}), RangeError);
  assert.throws(() => new AssemblyStreamingCache({memoryBudgetBytes: -1}), RangeError);
  assert.throws(() => new AssemblyStreamingCache({memoryBudgetBytes: 1.5}), RangeError);
});

test('#1570 insufficient evictable capacity preserves pinned parts and coarse fallback', () => {
  const cache = new AssemblyStreamingCache({memoryBudgetBytes: 8192});
  cache.commitLoadedChunk('held_fixture', 0, 6144);
  cache.pinDefinition('held_fixture');
  cache.commitLoadedChunk('incoming_bracket', 2, 2048);
  const before = cache.getStats();
  assert.deepEqual(cache.commitLoadedChunk('incoming_bracket', 0, 4096), []);
  assert.deepEqual(cache.getStats(), before);
  assert.equal(cache.findCoarserFallback('incoming_bracket', 0), 2);
  assert.equal(cache.hasChunk('incoming_bracket', 0), false);
  assert.equal(cache.hasChunk('held_fixture', 0), true);

  cache.unpinDefinition('held_fixture');
  assert.deepEqual(cache.commitLoadedChunk('incoming_bracket', 0, 4096), ['held_fixture@L0']);
  assert.equal(cache.hasChunk('incoming_bracket', 0), true);
  assert.equal(cache.hasChunk('incoming_bracket', 2), true);
  assert.equal(cache.getStats().usedBytes, 6144);
});

function visibleStreamingFrame(highPriorityBytes, lowerPriorityBytes) {
  const definition = (definitionId, lod0Bytes) => ({definitionId, lod0Bytes, lod0Triangles: 100});
  const instance = (instanceId, definitionId, x) => ({instanceId, definitionId, bounds: [x-10,-10,-10,x+10,10,10]});
  const tree = buildAssemblyHlodTree(
    [definition('inspection_fixture', highPriorityBytes), definition('mount_bracket', lowerPriorityBytes)],
    [instance('fixture_left', 'inspection_fixture', -24), instance('fixture_center', 'inspection_fixture', 0), instance('bracket', 'mount_bracket', 24)],
  );
  const frame = evaluateAssemblyStreamingFrame(tree,
    {eye:[0,-90,0],target:[0,0,0],up:[0,0,1],fovYDeg:55,aspect:1.5,viewportHeightPx:900},
    {enableHlodClusters:false,lodPixelThresholds:[0,0,0]});
  assert.deepEqual(frame.drawBatches.map(b => [b.definitionId,b.lodLevel,b.definitionBytes,b.instanceCount]),
    [['inspection_fixture',0,highPriorityBytes,2],['mount_bracket',0,lowerPriorityBytes,1]]);
  return frame;
}

test('#1570 skips an impossible 8 KiB fetch before spending the only request slot', () => {
  const frame = visibleStreamingFrame(8192, 2048);
  const cache = new AssemblyStreamingCache({memoryBudgetBytes:4096,maxRequestsPerFrame:1});
  const plan = cache.planStreamingStep(frame);
  assert.equal(plan.missingCount, 2, 'both parts are still missing before the eligible load');
  assert.deepEqual(plan.requestsToLoad.map(r => [r.definitionId,r.estimatedBytes]), [['mount_bracket',2048]]);
  const request = plan.requestsToLoad[0];
  cache.commitLoadedChunk(request.definitionId, request.lodLevel, request.estimatedBytes);
  for (let i = 0; i < 3; i++) {
    const next = cache.planStreamingStep(frame);
    assert.equal(next.residentHitCount, 1);
    assert.equal(next.missingCount, 1);
    assert.deepEqual(next.requestsToLoad, []);
  }
  assert.equal(cache.getStats().usedBytes, 2048);
});

test('#1570 pinned memory defers a higher-priority upgrade but leaves its coarse fallback visible', () => {
  const frame = visibleStreamingFrame(4096, 1536);
  const cache = new AssemblyStreamingCache({memoryBudgetBytes:8192,maxRequestsPerFrame:1});
  cache.commitLoadedChunk('jig_base', 0, 6144);
  cache.pinDefinition('jig_base');
  cache.commitLoadedChunk('inspection_fixture', 2, 512);
  const held = cache.planStreamingStep(frame);
  assert.equal(held.fallbackRenderCount, 1);
  assert.equal(held.missingCount, 1);
  assert.deepEqual(held.requestsToLoad.map(r => r.definitionId), ['mount_bracket']);
  cache.commitLoadedChunk('mount_bracket', 0, 1536);
  assert.equal(cache.getStats().usedBytes, 8192);
  cache.unpinDefinition('jig_base');
  assert.deepEqual(cache.planStreamingStep(frame).requestsToLoad.map(r => r.definitionId), ['inspection_fixture']);
});

test('#1570 also filters HLOD proxies before the per-frame request cap', () => {
  const {definitions, instances} = makeLargeAssembly(5, 5, 5);
  const tree = buildAssemblyHlodTree(definitions, instances);
  const frame = evaluateAssemblyStreamingFrame(tree,
    {eye:[-2000,-2000,1000],target:[240,240,240],fovYDeg:45,aspect:1.5,viewportHeightPx:900},
    {hlodPixelErrorThreshold:1000});
  assert.ok(frame.hlodClusters.length > 0);
  const small = new AssemblyStreamingCache({memoryBudgetBytes:512,maxRequestsPerFrame:1});
  const rejected = small.planStreamingStep(frame);
  assert.equal(rejected.missingCount, frame.hlodClusters.length);
  assert.deepEqual(rejected.requestsToLoad, []);
  const largeEnough = new AssemblyStreamingCache({memoryBudgetBytes:256*1024,maxRequestsPerFrame:1});
  assert.equal(largeEnough.planStreamingStep(frame).requestsToLoad[0]?.kind, 'hlod-proxy');
});

function collidingStreamingFrames() {
  const definitionId = 'hlod_n0';
  const tree = buildAssemblyHlodTree([{definitionId,lod0Bytes:4096,lod0Triangles:96}],
    Array.from({length:16},(_,i)=>({instanceId:'mount_'+i,definitionId,bounds:[i*30-8,-8,-8,i*30+8,8,8]})));
  const camera = {eye:[225,-2000,0],target:[225,0,0],up:[0,0,1],fovYDeg:45,aspect:1.5,viewportHeightPx:900};
  const overview = evaluateAssemblyStreamingFrame(tree,camera,{enableHlodClusters:true,hlodPixelErrorThreshold:1000});
  const individual = evaluateAssemblyStreamingFrame(tree,camera,{enableHlodClusters:false,lodPixelThresholds:[10000,9000,8000]});
  assert.deepEqual(overview.hlodClusters.map(x=>[x.proxyId,x.proxyBytes,x.proxyTriangles]), [[definitionId,5243,123]]);
  assert.deepEqual(individual.drawBatches.map(x=>[x.definitionId,x.lodLevel,x.definitionBytes,x.trianglesPerInstance]), [[definitionId,3,256,12]]);
  return {overview,individual,definitionId};
}

test('#1570 a proxy and definition with the same ID are independently requested in both load orders', () => {
  const {overview,individual,definitionId} = collidingStreamingFrames();
  for (const frames of [[overview,individual],[individual,overview]]) {
    const cache = new AssemblyStreamingCache({memoryBudgetBytes:64*1024});
    const keys = [];
    for (const frame of frames) {
      const plan = cache.planStreamingStep(frame);
      assert.equal(plan.residentHitCount,0);
      assert.equal(plan.missingCount,1);
      assert.equal(plan.requestsToLoad.length,1);
      const request = plan.requestsToLoad[0];
      keys.push(request.chunkKey);
      assert.equal(request.fallbackLodLevel,null);
      assert.deepEqual(cache.commitLoadedRequest(request,request.estimatedBytes),[]);
      assert.equal(cache.planStreamingStep(frame).residentHitCount,1);
      if (request.kind === 'hlod-proxy' && keys.length === 1) assert.equal(cache.findCoarserFallback(definitionId,0),null);
    }
    assert.equal(new Set(keys).size,2);
    assert.equal(cache.hasChunk(definitionId,3),true);
    assert.equal(cache.hasChunk(definitionId,3,'hlod-proxy'),true);
    assert.equal(cache.findCoarserFallback(definitionId,0),3);
    assert.equal(cache.getStats().usedBytes,5499);
    assert.equal(cache.getStats().residentChunkCount,2);
  }
});

test('#1570 pinning a native definition does not protect a same-name proxy from eviction', () => {
  const {overview,individual,definitionId} = collidingStreamingFrames();
  const cache = new AssemblyStreamingCache({memoryBudgetBytes:6000});
  for (const frame of [overview,individual]) {
    const request = cache.planStreamingStep(frame).requestsToLoad[0];
    cache.commitLoadedRequest(request,request.estimatedBytes);
  }
  cache.pinDefinition(definitionId);
  assert.deepEqual(cache.commitLoadedChunk('other',0,4096),[AssemblyStreamingCache.chunkKey(definitionId,3,'hlod-proxy')]);
  assert.equal(cache.hasChunk(definitionId,3),true);
  assert.equal(cache.hasChunk(definitionId,3,'hlod-proxy'),false);
  assert.equal(cache.getStats().usedBytes,4352);
});

function mountRailBvh() {
  return buildAssemblyHlodTree([{definitionId:'mount_bracket',lod0Bytes:4096,lod0Triangles:96}],
    Array.from({length:12},(_,i)=>({instanceId:'mount_'+i,definitionId:'mount_bracket',
      bounds:[10+30*i,0,i<2?0:20,20+30*i,8,i<2?8:28]})),{maxLeafSize:2});
}

test('#1570 parallel rail picking includes both closed boundaries but excludes nearby outside rays', () => {
  const tree=mountRailBvh();
  assert.ok(tree.nodes.some(n=>!n.isLeaf));
  const hit=(origin,direction,max)=>raycastAssemblyHlod(tree,origin,direction,max)
    .map(x=>[x.instanceId,x.tEnter,x.tExit]);
  const forward=[['mount_0',10,20],['mount_1',40,50]];
  for (const y of [0,7.99,8]) {
    for (const z of [0,4,8]) assert.deepEqual(hit([0,y,z],[1,-0,0]),forward);
  }
  for (const origin of [[0,8.01,4],[0,-0.01,4],[0,4,8.01]]) assert.deepEqual(hit(origin,[1,0,0]),[]);
  assert.deepEqual(hit([60,8,8],[-2,0,0]),[['mount_1',10,20],['mount_0',40,50]]);
  assert.deepEqual(hit([0,8,4],[1,0,0],10),[['mount_0',10,20]]);
  assert.deepEqual(hit([0,8,4],[1,0,0],9.99),[]);
  assert.deepEqual(hit([10,8,4],[1,0,0],0),[['mount_0',0,10]]);
});

test('#1570 nearly parallel, scaled and malformed directions keep the mm ray contract', () => {
  const tree=mountRailBvh();
  const hit=(origin,direction,max)=>raycastAssemblyHlod(tree,origin,direction,max)
    .map(x=>[x.instanceId,x.tEnter,x.tExit]);
  assert.deepEqual(hit([0,8+5e-13,4],[1,-1e-13,0]),[['mount_0',10,20],['mount_1',40,50]]);
  assert.deepEqual(hit([0,8,4],[Number.MIN_VALUE,0,0]),[['mount_0',10,20],['mount_1',40,50]]);
  assert.deepEqual(hit([0,8,4],[Number.MAX_VALUE,0,0]),[['mount_0',10,20],['mount_1',40,50]]);
  for (const dir of [[0,0,0],[NaN,0,0],[Infinity,0,0]]) assert.deepEqual(hit([0,8,4],dir),[]);
  assert.deepEqual(hit([0,8,4],[1,0,0],NaN),[]);
});

test('#1570 Phase 2: Out-of-Core chunk store, LazyExactBrepLoader & 10,000-instance assembly streaming benchmark', async () => {
  const store = new MemoryOutOfCoreChunkStore();
  const key = AssemblyStreamingCache.chunkKey('bracket_a', 0, 'definition');
  await store.putChunk(key, new Uint8Array([1, 2, 3, 4]));
  assert.equal(await store.hasChunk(key), true);
  assert.deepEqual([...(await store.getChunk(key))], [1, 2, 3, 4]);

  const cache = new AssemblyStreamingCache({ memoryBudgetBytes: 64 * 1024 });
  const loader = new LazyExactBrepLoader(store, cache, bytes => ({ sum: bytes.reduce((a, b) => a + b, 0) }));
  const first = await loader.loadExact('bracket_a');
  assert.ok(first && first.fromCache === false && first.data.sum === 10);
  const second = await loader.loadExact('bracket_a');
  assert.ok(second && second.fromCache === true);
  assert.equal(loader.loadedCount, 1);
  loader.releaseExact('bracket_a');
  assert.equal(loader.loadedCount, 0);

  const bench = await benchmarkOutOfCoreAssembly10k(10_000, 40);
  assert.equal(bench.instanceCount, 10_000);
  const frameEvalBudgetMs = process.env.CI ? 200 : 50;
  assert.ok(
    bench.frameEvalMs < frameEvalBudgetMs,
    `10k HLOD frame eval too slow: ${bench.frameEvalMs.toFixed(2)}ms (budget ${frameEvalBudgetMs}ms)`,
  );
  assert.ok(bench.triangleReductionRatio > 0.5, `expected >50% triangle reduction via HLOD, got ${bench.triangleReductionRatio}`);
  assert.ok(bench.lazyExactLoadMs < 20);
});
