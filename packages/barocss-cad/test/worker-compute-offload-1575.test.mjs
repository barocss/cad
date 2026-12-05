// #1575: Web Worker + SharedArrayBuffer Zero-Copy Compute Offload tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import {
  SHARED_ARENA_MAGIC,
  isSharedArrayBufferAvailable,
  SharedGeometryArena,
  packSharedMesh,
  unpackSharedMesh,
  SharedCommandRingBuffer,
  WorkerComputePool,
  ComputeJobCancelledError,
} from '../dist/index.js';

test('#1575 SharedGeometryArena & packSharedMesh perform zero-copy aligned allocation, cancel, progress, and reset', () => {
  assert.equal(isSharedArrayBufferAvailable(), true);
  const arena = SharedGeometryArena.create({ capacityBytes: 64 * 1024, preferShared: true });
  assert.equal(arena.isShared, true);
  assert.equal(new Int32Array(arena.buffer, 0, 1)[0], SHARED_ARENA_MAGIC);

  // Pack a triangle mesh into the shared arena and unpack from an attached worker view
  const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 10, 5]);
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const indices = new Uint32Array([0, 1, 2, 1, 3, 2]);
  const desc = packSharedMesh(arena, { meshId: 'bracket_mesh', positions, normals, indices });

  assert.equal(desc.vertexCount, 4);
  assert.equal(desc.triangleCount, 2);
  assert.equal(desc.positions.byteOffset % 16, 0, 'Float32 slices must be 16-byte aligned');

  const workerArena = SharedGeometryArena.attach(arena.buffer);
  const unpacked = unpackSharedMesh(workerArena, desc);
  assert.equal(unpacked.positions.buffer, arena.buffer, 'zero-copy: unpacked view must share the exact underlying SharedArrayBuffer');
  assert.deepEqual([...unpacked.positions], [...positions]);
  assert.deepEqual([...unpacked.indices], [...indices]);

  // Mutating in workerArena is immediately visible in main arena (true shared memory)
  unpacked.positions[0] = 42.5;
  assert.equal(arena.viewFloat32(desc.positions)[0], 42.5);

  // Cooperative cancel + progress + generation reset
  workerArena.setProgress(0.65);
  assert.ok(Math.abs(arena.getProgress() - 0.65) < 1e-3);
  arena.requestCancel();
  assert.equal(workerArena.isCancelled(), true);

  const nextGen = arena.reset();
  assert.equal(nextGen, 2);
  assert.equal(arena.getStats().usedBytes, 0);
  assert.equal(arena.isCancelled(), false);
});

test('#1575 SharedCommandRingBuffer streams atomic packets without loss and tracks overflow', () => {
  const ring = SharedCommandRingBuffer.create(8, true);
  const workerRing = SharedCommandRingBuffer.attach(ring.buffer);

  // Capacity 8 ring holds up to 7 items before full
  for (let i = 1; i <= 7; i++) {
    assert.equal(ring.tryPush({ opcode: 100 + i, jobId: i, arg0: i * 10, arg1: i * 100 }), true);
  }
  assert.equal(ring.size(), 7);
  assert.equal(ring.tryPush({ opcode: 999, jobId: 8, arg0: 0, arg1: 0 }), false);
  assert.equal(ring.droppedCount(), 1);

  for (let i = 1; i <= 7; i++) {
    const pkt = workerRing.tryPop();
    assert.deepEqual(pkt, { opcode: 100 + i, jobId: i, arg0: i * 10, arg1: i * 100 });
  }
  assert.equal(workerRing.tryPop(), null);
  assert.equal(ring.size(), 0);
});

test('#1575 WorkerComputePool schedules by priority, executes mapParallel in order, and supports cancellation', async () => {
  const pool = new WorkerComputePool({ workerCount: 2 });
  const executionOrder = [];

  pool.registerKernel('record', (label) => {
    executionOrder.push(label);
    return `done:${label}`;
  });
  pool.registerKernel('squareChunk', (nums) => nums.map(n => n * n));

  // Verify priority ordering with single-slot pool so queue ordering is deterministic
  const seqPool = new WorkerComputePool({ workerCount: 1 });
  seqPool.registerKernel('record', (label) => {
    executionOrder.push(label);
    return label;
  });
  const jFirst = seqPool.submit('record', 'first-normal', { priority: 'normal' });
  const jLow = seqPool.submit('record', 'second-low', { priority: 'low' });
  const jHigh = seqPool.submit('record', 'third-high', { priority: 'high' });
  const jCancel = seqPool.submit('record', 'cancelled-job', { priority: 'low' });
  jCancel.cancel();

  await assert.rejects(jCancel.promise, err => err instanceof ComputeJobCancelledError);
  const res = await Promise.all([jFirst.promise, jHigh.promise, jLow.promise]);
  assert.deepEqual(res, ['first-normal', 'third-high', 'second-low']);
  assert.deepEqual(executionOrder, ['first-normal', 'third-high', 'second-low']);
  assert.equal(seqPool.getStats().cancelledJobs, 1);

  // Parallel map over 200 items preserves exact order
  const inputs = Array.from({ length: 200 }, (_, i) => i + 1);
  let lastProgress = 0;
  const squared = await pool.mapParallel('squareChunk', inputs, {
    chunkSize: 25,
    onProgress: (done, total) => {
      lastProgress = done / total;
    },
  });
  assert.equal(squared.length, 200);
  assert.equal(squared[0], 1);
  assert.equal(squared[199], 40000);
  assert.equal(lastProgress, 1);

  await pool.shutdown();
  await seqPool.shutdown();
});

test('#1575 real OS thread (Node worker_threads) writes zero-copy geometry into SharedGeometryArena', async () => {
  const arena = SharedGeometryArena.create({ capacityBytes: 16 * 1024, preferShared: true });
  const alloc = arena.allocFloat32(1024);
  for (let i = 0; i < 1024; i++) alloc.view[i] = i;

  // Spawn an actual Node worker_thread that multiplies all 1024 floats in-place via SharedArrayBuffer
  await new Promise((resolve, reject) => {
    const workerCode = `
      const { workerData, parentPort } = require('node:worker_threads');
      const { buffer, byteOffset, length } = workerData;
      const hdr = new Int32Array(buffer, 0, 8);
      Atomics.add(hdr, 7, 1); // enterWorker
      const arr = new Float32Array(buffer, byteOffset, length);
      for (let i = 0; i < length; i++) arr[i] = arr[i] * 2 + 1;
      Atomics.store(hdr, 6, 1000); // progress = 1.0
      Atomics.sub(hdr, 7, 1); // leaveWorker
      parentPort.postMessage('ok');
    `;
    const w = new Worker(workerCode, {
      eval: true,
      workerData: {
        buffer: arena.buffer,
        byteOffset: alloc.handle.byteOffset,
        length: alloc.handle.length,
      },
    });
    w.once('message', () => resolve());
    w.once('error', reject);
  });

  assert.equal(arena.getProgress(), 1);
  assert.equal(arena.getStats().activeWorkers, 0);
  assert.equal(alloc.view[0], 1);
  assert.equal(alloc.view[500], 1001);
  assert.equal(alloc.view[1023], 2047);
});

test('#1575 cancelling a running job settles immediately but does not reuse its busy slot', async () => {
  let rejectTransport, emitProgress, firstStarted;
  const started = new Promise(r => { firstStarted = r; });
  const progress = [];
  const pool = new WorkerComputePool({transports:[{workerIndex:0, execute(message,ctx) {
    if (message.payload === 'held') return new Promise((_, reject) => {
      rejectTransport = reject; emitProgress = ctx.reportProgress; firstStarted();
    });
    return Promise.resolve({jobId:message.jobId,ok:true,result:message.payload});
  }}]});
  const old = pool.submit('measure','held',{onProgress:f=>progress.push(f)});
  const outcome = assert.rejects(old.promise,{name:'ComputeJobCancelledError'});
  const next = pool.submit('measure',756);
  await started;
  old.cancel();
  await outcome;
  assert.equal(old.getStatus(),'cancelled');
  assert.equal(next.getStatus(),'queued');
  emitProgress(.95);
  rejectTransport(new Error('transport unwinding after cancellation'));
  assert.equal(await next.promise,756);
  assert.deepEqual(progress,[]);
  assert.equal(pool.getStats().failedJobs,0);
  assert.equal(pool.getStats().cancelledJobs,1);
  await pool.shutdown();
});

test('#1575 shutdown cancels running and pending jobs even when terminate leaves execute unresolved', async () => {
  let enter, terminations=0;
  const entered = new Promise(r=>{enter=r;});
  const pool = new WorkerComputePool({transports:[{workerIndex:0,execute(){enter();return new Promise(()=>{});},
    terminate(){terminations++;}}]});
  const running=pool.submit('measure',42), queued=pool.submit('measure',18);
  const outcomes=[running,queued].map(h=>assert.rejects(h.promise,{name:'ComputeJobCancelledError'}));
  await entered;
  await Promise.all([pool.shutdown(),pool.shutdown(),...outcomes]);
  assert.deepEqual([running.getStatus(),queued.getStatus()],['cancelled','cancelled']);
  assert.equal(pool.getStats().activeJobs,0);
  assert.equal(pool.getStats().cancelledJobs,2);
  assert.equal(terminations,1);
});

test('#1575 transport identity and synchronous failure cannot deliver a mismatched job result', async () => {
  const pool = new WorkerComputePool({transports:[{workerIndex:0,execute(msg){
    if(msg.payload==='throws')throw new Error('transport open failed');
    if(msg.payload==='stale')return Promise.resolve({jobId:msg.jobId-1,ok:true,result:41});
    return Promise.resolve({jobId:msg.jobId,ok:true,result:42});
  }}]});
  await assert.rejects(pool.submit('area','throws').promise,/transport open failed/);
  await assert.rejects(pool.submit('area','stale').promise,/did not match job/);
  assert.equal(await pool.submit('area','current').promise,42);
  assert.equal(pool.getStats().failedJobs,2);
  await pool.shutdown();
});
