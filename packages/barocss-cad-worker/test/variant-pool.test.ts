import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, prefixDoc, starterDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  aerospaceRibbedBulkheadDoc,
  bearingFlangeHubDoc,
  curvedPipeManifoldDoc,
  finnedThermalHeatsinkDoc,
} from '@barocss/cad-model/app/parametricShowcaseModels';
import { evaluateDoc, evaluatePart } from '@barocss/cad-model/engine/evaluate';
import { MeshSender } from '@barocss/cad-model/engine/meshWire';
import { WireReceiver, type WireDoc } from '@barocss/cad-model/engine/wireDoc';
import {
  VariantWorkerPool,
  buildParametricVariantCandidates,
  clampGeometricParameterSet,
  computeSafeParameterBounds,
  createSyncEnginePort,
  evaluateVariants,
  extractVariantParameters,
  isWithinSafeBounds,
  projectVariantThumbnail,
  type CadEnginePort,
} from '../src/index';

function parametricEnclosureDoc(): StudioDoc {
  const doc = emptyDoc();
  doc.process = 'fdm';
  doc.parameters = {
    width: 60,
    depth: 40,
    height: 20,
    wall_thickness: 2.5,
  };
  doc.nodes = [
    {
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [{ parameter: 'width' }, { parameter: 'depth' }],
    },
    { kind: 'extrude', sketch: 0, height: { parameter: 'height' } },
    {
      kind: 'shell',
      parent: { node: 1, side: 'solid' },
      open: ['n1.top'],
      thickness: { parameter: 'wall_thickness' },
    },
  ];
  doc.requirements = [
    {
      id: 'R1',
      source: 'Minimum wall thickness at least 2.0 mm',
      hard: true,
      check: { op: '>=', query: { fn: 'min_wall' }, value: 2.0, unit: 'mm' },
    },
    {
      id: 'R2',
      source: 'Overall width at most 70 mm',
      hard: true,
      check: { op: '<=', query: { fn: 'bbox', axis: 'x' }, value: 70, unit: 'mm' },
    },
  ];
  return prefixDoc(doc, doc.nodes.length);
}

test('evaluateVariants evaluates 3 parametric candidates concurrently across parallel worker lanes', async () => {
  const doc = parametricEnclosureDoc();
  const candidates = buildParametricVariantCandidates(doc, { count: 3 });
  assert.equal(candidates.length, 3);
  assert.deepEqual(candidates.map(c => c.kind), ['lightweight', 'stiff', 'support-free']);

  let inFlight = 0;
  let peakConcurrency = 0;
  const lanesUsed = new Set<number>();

  const createTrackedPort = (laneIndex: number): CadEnginePort => {
    lanesUsed.add(laneIndex);
    const inner = createSyncEnginePort();
    return {
      ...inner,
      async evaluate(candidateDoc, revision) {
        inFlight++;
        peakConcurrency = Math.max(peakConcurrency, inFlight);
        await new Promise(resolve => setTimeout(resolve, 15));
        try {
          return await inner.evaluate(candidateDoc, revision);
        } finally {
          inFlight--;
        }
      },
    };
  };

  const completedOrder: string[] = [];
  const batch = await evaluateVariants({
    baseDoc: doc,
    candidates,
    maxConcurrency: 3,
    createPort: createTrackedPort,
    onCandidateComplete: result => { completedOrder.push(result.id); },
  });

  assert.equal(batch.cancelled, false);
  assert.equal(batch.concurrency, 3);
  assert.equal(lanesUsed.size, 3);
  assert.ok(peakConcurrency >= 2, `expected concurrent lane execution, observed peak=${peakConcurrency}`);
  assert.equal(completedOrder.length, 3);
  assert.equal(batch.results.length, 3);
  assert.ok(batch.baseline.massG !== null && batch.baseline.massG > 0);
  assert.ok(batch.baseline.volumeMm3 !== null && batch.baseline.volumeMm3 > 0);

  const lightweight = batch.results.find(r => r.kind === 'lightweight')!;
  const stiff = batch.results.find(r => r.kind === 'stiff')!;
  const supportFree = batch.results.find(r => r.kind === 'support-free')!;

  assert.ok(lightweight.ok && stiff.ok && supportFree.ok);
  assert.ok((lightweight.massG ?? 0) < (stiff.massG ?? 0), 'lightweight candidate should weigh less than max stiffness');
  assert.ok((lightweight.volumeDeltaMm3 ?? 0) < 0, 'lightweight candidate should reduce volume relative to baseline');
  assert.ok((stiff.volumeDeltaMm3 ?? 0) > 0, 'stiff candidate should increase volume relative to baseline');

  // Hard Spec & DFM summaries are collected for each candidate.
  assert.equal(stiff.spec.total, 2);
  assert.equal(stiff.spec.status, 'pass');
  assert.equal(supportFree.dfm.process, 'fdm');
  assert.ok(supportFree.dfm.pass > 0);
  assert.ok(supportFree.physics.solidCount >= 1);
  assert.ok(supportFree.physics.bbox !== null);

  // Isometric SVG projection thumbnail is generated with valid bounded coordinates.
  assert.ok(lightweight.thumbnail && lightweight.thumbnail.segments.length >= 6);
  for (const seg of lightweight.thumbnail.segments) {
    assert.ok(seg.x1 >= 0 && seg.x1 <= lightweight.thumbnail.width);
    assert.ok(seg.y1 >= 0 && seg.y1 <= lightweight.thumbnail.height);
  }
});

test('evaluateVariants surfaces Hard Spec failure when a candidate violates a requirement', async () => {
  const doc = parametricEnclosureDoc();
  const batch = await evaluateVariants({
    baseDoc: doc,
    candidates: [
      { id: 'thin', label: 'Ultra Thin', kind: 'lightweight', parameters: { wall_thickness: 1.0 } },
      { id: 'thick', label: 'Rigid', kind: 'stiff', parameters: { wall_thickness: 3.5 } },
    ],
    maxConcurrency: 2,
  });

  const thin = batch.results.find(r => r.id === 'thin')!;
  const thick = batch.results.find(r => r.id === 'thick')!;
  assert.ok(thin.ok && thick.ok);
  assert.equal(thin.spec.status, 'fail');
  assert.equal(thin.spec.hardFailing, 1);
  assert.ok(thin.spec.failingIds.includes('R1'));
  assert.equal(thick.spec.status, 'pass');
  assert.equal(thick.spec.hardFailing, 0);
});

test('buildParametricVariantCandidates works even on unparameterized starterDoc()', async () => {
  const doc = starterDoc();
  const candidates = buildParametricVariantCandidates(doc, { prompt: 'Show 4 alternatives' });
  assert.equal(candidates.length, 4);

  const batch = await evaluateVariants({
    baseDoc: doc,
    candidates,
    maxConcurrency: 4,
  });
  assert.equal(batch.results.length, 4);
  assert.ok(batch.results.every(r => r.ok));
  assert.ok(batch.results[0].massG !== batch.results[1].massG);
});

test('VariantWorkerPool honors AbortSignal cancellation and evaluateSingle scrubbing', async () => {
  const doc = parametricEnclosureDoc();
  const baseEval = evaluateDoc(doc, 1, 8, false);
  assert.ok(baseEval.ok);

  const pool = new VariantWorkerPool({ maxLanes: 2 });
  try {
    const abort = new AbortController();
    abort.abort();
    const cancelled = await pool.evaluateVariants({
      baseDoc: doc,
      baseBodies: baseEval.bodies,
      candidates: buildParametricVariantCandidates(doc, { count: 2 }),
      signal: abort.signal,
    });
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.results.length, 0);

    const scrubbed = await pool.evaluateSingle(
      doc,
      { id: 'scrub', label: 'Custom', kind: 'custom', parameters: { wall_thickness: 3.0, width: 64 } },
      { massG: 50, volumeMm3: 18500 },
    );
    assert.equal(scrubbed.ok, true);
    assert.equal(scrubbed.parameters.wall_thickness, 3.0);
    assert.equal(scrubbed.parameters.width, 64);
    assert.ok(scrubbed.thumbnail && scrubbed.thumbnail.segments.length > 0);
  } finally {
    pool.dispose();
  }
});

test('computeSafeParameterBounds and extractVariantParameters reflect Spec & process bounds', () => {
  const doc = parametricEnclosureDoc();
  const wallBounds = computeSafeParameterBounds(doc, 'wall_thickness', 2.5);
  assert.ok(wallBounds.safeMin >= 2.0, `expected safeMin >= 2.0 from Spec R1, got ${wallBounds.safeMin}`);
  assert.equal(wallBounds.source, 'Spec R1');
  assert.equal(isWithinSafeBounds(2.5, wallBounds), true);
  assert.equal(isWithinSafeBounds(1.2, wallBounds), false);

  const widthBounds = computeSafeParameterBounds(doc, 'width', 60);
  assert.ok(widthBounds.safeMax <= 70, `expected safeMax <= 70 from Spec R2, got ${widthBounds.safeMax}`);
  assert.equal(widthBounds.source, 'Spec R2');

  const extracted = extractVariantParameters(doc);
  assert.deepEqual(extracted.slice(0, 2).map(e => e.name), ['width', 'wall_thickness']);

  const evalRes = evaluateDoc(doc, 1, 8, false);
  assert.ok(evalRes.ok);
  const thumb = projectVariantThumbnail(evalRes.bodies);
  assert.ok(thumb && thumb.segments.length > 0);
});

test('projectVariantThumbnail renders curved internal hole rims from mesh.edgeLines (#1044)', () => {
  const doc = starterDoc();
  const evalRes = evaluateDoc(doc, 1, 8, false);
  assert.ok(evalRes.ok);
  const thumb = projectVariantThumbnail(evalRes.bodies);
  assert.ok(thumb, 'thumbnail must be produced');
  // 12 outer straight edges + curved top/bottom circular hole rims (decimated to <= 16 segs each)
  assert.ok(thumb.segments.length >= 28, `expected outer box + hole rim segments (>=28), got ${thumb.segments.length}`);
});

test('CNC Bearing Flange Hub and Bracket-01 generate 3/3 valid DFM-PASS variants with geometric clearance clamping', async () => {
  // 1. CNC Bearing Flange Hub: coaxial bore + stepped hub + 4 bolt holes at r = 32
  const hubDoc = bearingFlangeHubDoc();
  const hubCandidates = buildParametricVariantCandidates(hubDoc, { count: 3 });
  const hubBatch = await evaluateVariants({ baseDoc: hubDoc, candidates: hubCandidates, maxConcurrency: 3 });
  assert.equal(hubBatch.results.length, 3);
  for (const r of hubBatch.results) {
    assert.equal(r.ok, true, `Hub ${r.label} should build cleanly, got error=${r.error}`);
    assert.equal(r.dfm.status, 'pass', `Hub ${r.label} should pass DFM, got ${r.dfm.status} (${r.dfm.issues.join(',')})`);
    assert.ok((r.physics.minWallMm ?? 0) >= 1.5, `Hub ${r.label} minWall should be >= 1.5mm, got ${r.physics.minWallMm}`);
    assert.ok(r.paramDiffs.length >= 1, `Hub ${r.label} should report parameter diffs`);
    // Geometric clearances: bolt circle at r = 32 must sit cleanly inside flange_radius and outside hub_radius.
    const { flange_radius, hub_radius, bore_radius, bolt_radius, flange_thick } = r.parameters;
    assert.ok(flange_thick >= 1.5, `flange_thick >= 1.5mm (${flange_thick})`);
    assert.ok(flange_radius >= 32 + bolt_radius + 1.5, `flange_radius (${flange_radius}) must clear outer bolt edge (${32 + bolt_radius})`);
    assert.ok(hub_radius <= 32 - bolt_radius - 1.5, `hub_radius (${hub_radius}) must clear inner bolt edge (${32 - bolt_radius})`);
    assert.ok(hub_radius - bore_radius >= 1.5, `hub-bore radial wall (${hub_radius - bore_radius}) >= 1.5mm`);
  }
  const hubLight = hubBatch.results.find(r => r.kind === 'lightweight')!;
  const hubStiff = hubBatch.results.find(r => r.kind === 'stiff')!;
  assert.ok((hubLight.massDeltaPct ?? 0) < 0, 'Lightweight hub must reduce mass');
  assert.ok((hubStiff.massDeltaPct ?? 0) > 0, 'Max Stiffness hub must increase mass');

  // 2. Bracket-01 (starterDoc): 3/3 valid & DFM PASS with diffs
  const bracketDoc = starterDoc();
  const bracketBatch = await evaluateVariants({
    baseDoc: bracketDoc,
    candidates: buildParametricVariantCandidates(bracketDoc, { count: 3 }),
    maxConcurrency: 3,
  });
  assert.equal(bracketBatch.results.length, 3);
  for (const r of bracketBatch.results) {
    assert.equal(r.ok, true, `Bracket ${r.label} should build cleanly`);
    assert.equal(r.dfm.status, 'pass', `Bracket ${r.label} should pass DFM`);
    assert.ok((r.physics.minWallMm ?? 0) >= 1.5);
    assert.ok(r.paramDiffs.length >= 1);
  }
});

test('clampGeometricParameterSet repairs aggressive bore, bolt-circle, and thin-wall violations across showcase parts', async () => {
  const hubDoc = bearingFlangeHubDoc();
  const clamped = clampGeometricParameterSet(hubDoc, {
    flange_radius: 26,
    flange_thick: 0.7,
    hub_radius: 31,
    hub_height: 20,
    bore_radius: 24,
    bolt_radius: 4.5,
  });
  assert.ok(clamped.flange_thick >= 1.5);
  assert.ok(clamped.flange_radius >= 32 + clamped.bolt_radius + 1.5);
  assert.ok(clamped.hub_radius <= 32 - clamped.bolt_radius - 1.5);
  assert.ok(clamped.hub_radius - clamped.bore_radius >= 1.5);

  // Showcase models: 100% build success and 0 DFM failures.
  for (const [label, doc] of [
    ['Aerospace Ribbed Bulkhead', aerospaceRibbedBulkheadDoc()],
    ['Finned Thermal Heatsink', finnedThermalHeatsinkDoc()],
    ['3D Swept Curved Manifold', curvedPipeManifoldDoc()],
  ] as const) {
    const batch = await evaluateVariants({
      baseDoc: doc,
      candidates: buildParametricVariantCandidates(doc, { count: 3 }),
      maxConcurrency: 3,
    });
    assert.equal(batch.results.length, 3);
    for (const r of batch.results) {
      assert.equal(r.ok, true, `${label} ${r.label} must build cleanly`);
      assert.notEqual(r.dfm.status, 'fail', `${label} ${r.label} must not fail DFM`);
      assert.ok((r.physics.minWallMm ?? 0) >= 1.5, `${label} ${r.label} minWall >= 1.5mm`);
    }
    const light = batch.results.find(r => r.kind === 'lightweight')!;
    assert.ok((light.massDeltaPct ?? 0) < 0, `${label} Lightweight must reduce mass, got ${light.massDeltaPct}%`);
  }
});

function createMockWorkerFactory(options: {
  failSpawnNumbers?: ReadonlySet<number>;
  delayMs?: number;
} = {}) {
  const failSpawns = options.failSpawnNumbers ?? new Set<number>();
  const delayMs = options.delayMs ?? 12;
  let spawnCount = 0;
  let coldInFlight = 0;
  let peakColdBoots = 0;
  let warmInFlight = 0;
  let peakWarmConcurrency = 0;

  const createWorker = (): Worker => {
    const spawnNum = ++spawnCount;
    const wire = new WireReceiver();
    const meshesOut = new MeshSender();
    let seenFirstRequest = false;
    let terminated = false;

    const fake = {
      onmessage: null as ((event: MessageEvent) => void) | null,
      onerror: null as ((event: ErrorEvent) => void) | null,
      onmessageerror: null as (() => void) | null,
      postMessage(msg: { id: number; type: string; doc: WireDoc; revision: number; slot?: string }) {
        if (terminated) return;
        const isCold = !seenFirstRequest;
        seenFirstRequest = true;
        if (isCold) {
          coldInFlight++;
          peakColdBoots = Math.max(peakColdBoots, coldInFlight);
        } else {
          warmInFlight++;
          peakWarmConcurrency = Math.max(peakWarmConcurrency, warmInFlight);
        }

        setTimeout(() => {
          if (isCold) coldInFlight--;
          else warmInFlight--;
          if (terminated) return;

          if (failSpawns.has(spawnNum)) {
            fake.onerror?.({
              message: 'Failed to load worker module (net::ERR_INSUFFICIENT_RESOURCES)',
              preventDefault() {},
            } as unknown as ErrorEvent);
            return;
          }

          const unpacked = wire.unpack(msg.doc);
          const result = evaluatePart(unpacked, msg.revision, 8, (msg.slot as 'check') ?? 'check');
          const packed = meshesOut.pack(`part:${msg.slot ?? 'part'}`, result);
          fake.onmessage?.({
            data: { id: msg.id, result: packed.result, nativeMass: [] },
          } as MessageEvent);
        }, delayMs);
      },
      terminate() {
        terminated = true;
      },
    };
    return fake as unknown as Worker;
  };

  return {
    createWorker,
    stats: () => ({ spawnCount, peakColdBoots, peakWarmConcurrency }),
  };
}

test('VariantWorkerPool serializes cold worker boots, then runs warmed worker lanes concurrently', async () => {
  const doc = parametricEnclosureDoc();
  const baseEval = evaluateDoc(doc, 1, 8, false);
  assert.ok(baseEval.ok);
  const candidates = buildParametricVariantCandidates(doc, { count: 3 });

  const factory = createMockWorkerFactory({ delayMs: 15 });
  const pool = new VariantWorkerPool({
    maxLanes: 3,
    workerOptions: { createWorker: factory.createWorker },
  });

  try {
    // Batch 1: cold start across 3 lanes must serialize initial module-worker boot.
    const coldBatch = await pool.evaluateVariants({
      baseDoc: doc,
      baseBodies: baseEval.bodies,
      candidates,
      maxConcurrency: 3,
      skipDfm: true,
    });
    assert.equal(coldBatch.results.length, 3);
    assert.ok(coldBatch.results.every(r => r.ok), 'all 3 cold-boot variants should succeed');
    assert.equal(factory.stats().spawnCount, 3);
    assert.equal(factory.stats().peakColdBoots, 1, 'cold worker boots must be serialized to prevent script-fetch saturation');

    // Batch 2: warmed lanes execute concurrently in parallel without respawning.
    const warmBatch = await pool.evaluateVariants({
      baseDoc: doc,
      baseBodies: baseEval.bodies,
      candidates,
      maxConcurrency: 3,
      skipDfm: true,
    });
    assert.equal(warmBatch.results.length, 3);
    assert.ok(warmBatch.results.every(r => r.ok), 'all 3 warm variants should succeed');
    assert.equal(factory.stats().spawnCount, 3, 'warm pool must reuse existing workers');
    assert.ok(factory.stats().peakWarmConcurrency >= 2, `warm lanes should run concurrently, got peak=${factory.stats().peakWarmConcurrency}`);
  } finally {
    pool.dispose();
  }
});

test('VariantWorkerPool automatically restarts a failed worker lane and recovers cleanly across regenerates', async () => {
  const doc = parametricEnclosureDoc();
  const baseEval = evaluateDoc(doc, 1, 8, false);
  assert.ok(baseEval.ok);
  const candidates = buildParametricVariantCandidates(doc, { count: 3 });

  // Simulate lane 1's initial worker failing on cold boot (e.g., ERR_INSUFFICIENT_RESOURCES).
  const factory = createMockWorkerFactory({ failSpawnNumbers: new Set([2]), delayMs: 10 });
  const pool = new VariantWorkerPool({
    maxLanes: 3,
    workerOptions: { createWorker: factory.createWorker },
  });

  try {
    const firstBatch = await pool.evaluateVariants({
      baseDoc: doc,
      baseBodies: baseEval.bodies,
      candidates,
      maxConcurrency: 3,
      skipDfm: true,
    });
    assert.equal(firstBatch.results.length, 3);
    for (const r of firstBatch.results) {
      assert.equal(r.ok, true, `${r.label} should recover automatically after transient worker boot failure: ${r.error ?? ''}`);
    }
    assert.equal(factory.stats().spawnCount, 4, 'failed lane should restart once (3 initial + 1 restart)');

    // Subsequent Regenerate / Config switch reuses the recovered pool cleanly with 0 extra spawns.
    const secondBatch = await pool.evaluateVariants({
      baseDoc: doc,
      baseBodies: baseEval.bodies,
      candidates,
      maxConcurrency: 3,
      skipDfm: true,
    });
    assert.equal(secondBatch.results.length, 3);
    assert.ok(secondBatch.results.every(r => r.ok), 'regenerated batch must succeed on recovered lane');
    assert.equal(factory.stats().spawnCount, 4, 'recovered lane should remain healthy without respawning');
  } finally {
    pool.dispose();
  }
});
