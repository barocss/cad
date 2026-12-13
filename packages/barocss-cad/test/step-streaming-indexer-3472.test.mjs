import test from 'node:test';
import assert from 'node:assert/strict';
import {
  indexStepPart21Bytes,
  indexStepPart21Stream,
  partitionStepSolidSubgraphs,
  extractSolidStepSlice,
  importStepStreamParallel,
  buildBrep,
  checkBrep,
  exportStep,
  importStep,
} from '../dist/index.js';

function makeLine(id, a, b) {
  return { kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [a, b], weights: [1, 1] };
}

function makeQuad(id, p00, p10, p11, p01) {
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[p00, p01], [p10, p11]],
    weights: [[1, 1], [1, 1]],
  };
}

function makeBoxBrep(id, ox, oy, oz, size) {
  const b0 = [ox, oy, oz];
  const b1 = [ox + size, oy, oz];
  const b2 = [ox + size, oy + size, oz];
  const b3 = [ox, oy + size, oz];
  const t0 = [ox, oy, oz + size];
  const t1 = [ox + size, oy, oz + size];
  const t2 = [ox + size, oy + size, oz + size];
  const t3 = [ox, oy + size, oz + size];
  return buildBrep({
    source: { family: 'test-step', id },
    vertices: [
      { id: 'b0', point: b0 }, { id: 'b1', point: b1 }, { id: 'b2', point: b2 }, { id: 'b3', point: b3 },
      { id: 't0', point: t0 }, { id: 't1', point: t1 }, { id: 't2', point: t2 }, { id: 't3', point: t3 },
    ],
    edges: [
      { id: 'eb0', vertices: ['b0', 'b1'], curve: makeLine('cb0', b0, b1) },
      { id: 'eb1', vertices: ['b1', 'b2'], curve: makeLine('cb1', b1, b2) },
      { id: 'eb2', vertices: ['b2', 'b3'], curve: makeLine('cb2', b2, b3) },
      { id: 'eb3', vertices: ['b3', 'b0'], curve: makeLine('cb3', b3, b0) },
      { id: 'et0', vertices: ['t0', 't1'], curve: makeLine('ct0', t0, t1) },
      { id: 'et1', vertices: ['t1', 't2'], curve: makeLine('ct1', t1, t2) },
      { id: 'et2', vertices: ['t2', 't3'], curve: makeLine('ct2', t2, t3) },
      { id: 'et3', vertices: ['t3', 't0'], curve: makeLine('ct3', t3, t0) },
      { id: 'ev0', vertices: ['b0', 't0'], curve: makeLine('cv0', b0, t0) },
      { id: 'ev1', vertices: ['b1', 't1'], curve: makeLine('cv1', b1, t1) },
      { id: 'ev2', vertices: ['b2', 't2'], curve: makeLine('cv2', b2, t2) },
      { id: 'ev3', vertices: ['b3', 't3'], curve: makeLine('cv3', b3, t3) },
    ],
    bodies: [{
      id: `${id}_body`,
      kind: 'solid',
      shells: [{
        id: `${id}_shell`,
        closed: true,
        faces: [
          { id: 'f_bot', surface: makeQuad('s_bot', b0, b3, b2, b1), sense: 'forward', loops: [{ kind: 'outer', uses: [
            { edge: 'eb3', sense: 'reversed' }, { edge: 'eb2', sense: 'reversed' }, { edge: 'eb1', sense: 'reversed' }, { edge: 'eb0', sense: 'reversed' },
          ] }] },
          { id: 'f_top', surface: makeQuad('s_top', t0, t1, t2, t3), sense: 'forward', loops: [{ kind: 'outer', uses: [
            { edge: 'et0', sense: 'forward' }, { edge: 'et1', sense: 'forward' }, { edge: 'et2', sense: 'forward' }, { edge: 'et3', sense: 'forward' },
          ] }] },
          { id: 'f_south', surface: makeQuad('s_south', b0, b1, t1, t0), sense: 'forward', loops: [{ kind: 'outer', uses: [
            { edge: 'eb0', sense: 'forward' }, { edge: 'ev1', sense: 'forward' }, { edge: 'et0', sense: 'reversed' }, { edge: 'ev0', sense: 'reversed' },
          ] }] },
          { id: 'f_east', surface: makeQuad('s_east', b1, b2, t2, t1), sense: 'forward', loops: [{ kind: 'outer', uses: [
            { edge: 'eb1', sense: 'forward' }, { edge: 'ev2', sense: 'forward' }, { edge: 'et1', sense: 'reversed' }, { edge: 'ev1', sense: 'reversed' },
          ] }] },
          { id: 'f_north', surface: makeQuad('s_north', b2, b3, t3, t2), sense: 'forward', loops: [{ kind: 'outer', uses: [
            { edge: 'eb2', sense: 'forward' }, { edge: 'ev3', sense: 'forward' }, { edge: 'et2', sense: 'reversed' }, { edge: 'ev2', sense: 'reversed' },
          ] }] },
          { id: 'f_west', surface: makeQuad('s_west', b3, b0, t0, t3), sense: 'forward', loops: [{ kind: 'outer', uses: [
            { edge: 'eb3', sense: 'forward' }, { edge: 'ev0', sense: 'forward' }, { edge: 'et3', sense: 'reversed' }, { edge: 'ev3', sense: 'reversed' },
          ] }] },
        ],
      }],
    }],
  });
}

function buildMultiSolidStepBytes(count) {
  const bodies = [];
  for (let i = 0; i < count; i++) {
    bodies.push(makeBoxBrep(`box_${i}`, i * 25, 0, 0, 10 + i));
  }
  const stepText = exportStep(bodies);
  return new TextEncoder().encode(stepText);
}

function bytesToChunkedReadableStream(bytes, chunkSize) {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(bytes.byteLength, offset + chunkSize);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    },
  });
}

test('indexStepPart21Stream accurately indexes Part-21 entities across arbitrary 137-byte chunk boundaries (#3472)', async () => {
  const bytes = buildMultiSolidStepBytes(4);
  const stream = bytesToChunkedReadableStream(bytes, 137);
  const { index } = await indexStepPart21Stream(stream);

  assert.equal(index.summary.totalBytes, bytes.byteLength);
  assert.ok(index.summary.chunkCount > 50, `Expected many small chunks, got ${index.summary.chunkCount}`);
  assert.equal(index.solidRootIds.length, 4, `Expected 4 MANIFOLD_SOLID_BREP roots, got ${index.solidRootIds.length}`);
  assert.ok(index.summary.entityCount > 200);

  const direct = indexStepPart21Bytes(bytes, 4096);
  assert.equal(direct.summary.entityCount, index.summary.entityCount);
  assert.deepEqual(direct.solidRootIds, index.solidRootIds);
});

test('partitionStepSolidSubgraphs & extractSolidStepSlice isolate independent solids with reduced peak slice memory (#3472)', () => {
  const bytes = buildMultiSolidStepBytes(4);
  const index = indexStepPart21Bytes(bytes);
  const partitions = partitionStepSolidSubgraphs(index, 4);

  assert.equal(partitions.length, 4);
  const buckets = new Set(partitions.map((p) => p.workerBucket));
  assert.equal(buckets.size, 4, 'Expected balanced distribution across 4 worker buckets');

  for (const part of partitions) {
    const slice = extractSolidStepSlice(bytes, index, part);
    assert.ok(slice.byteLength < bytes.byteLength, 'Individual solid slice must be smaller than full assembly');
    const brep = importStep(slice.stepText);
    assert.equal(checkBrep(brep, { strict: true }).valid, true);
  }
});

test('importStepStreamParallel imports all 4 solids concurrently via ReadableStream & custom workerExecutor (#3472)', async () => {
  const bytes = buildMultiSolidStepBytes(4);
  const stream = bytesToChunkedReadableStream(bytes, 257);
  const phases = [];
  let workerCalls = 0;

  const result = await importStepStreamParallel(stream, {
    concurrency: 4,
    onProgress: (p) => phases.push(p.phase),
    workerExecutor: async (slice) => {
      workerCalls++;
      return [importStep(slice.stepText)];
    },
  });

  assert.equal(workerCalls, 4);
  assert.equal(result.solids.length, 4);
  assert.ok(result.peakSliceBytes < bytes.byteLength);
  assert.ok(phases.includes('indexing') && phases.includes('partitioning') && phases.includes('importing') && phases.includes('done'));
  for (const entry of result.solids) {
    assert.equal(checkBrep(entry.brep, { strict: true }).valid, true);
    assert.equal(entry.brep.faces.length, 6);
  }
});

test('step-streaming-indexer rejects invalid inputs with [INVALID_INPUT] (#3472)', async () => {
  assert.throws(() => indexStepPart21Bytes(new Uint8Array(0)), /\[INVALID_INPUT\]/);
  await assert.rejects(
    () => importStepStreamParallel(bytesToChunkedReadableStream(new Uint8Array(0), 64)),
    /\[INVALID_INPUT\]/,
  );
});
