import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyDoc,
  createLocalDatumFrame,
  isLocalOnlyPart,
  partFrameIsolationOf,
  partInternalExternalDependencies,
  validateDocumentFrameIsolation,
  validatePartFrameIsolation,
  encodeStudioFile,
  readStudioFile,
  readStudioDocValue,
  validateSafeSaveSync,
  type StudioDoc,
} from '../src/doc';
import {
  addMate,
  addPart,
  computeAssemblyInvalidationRadius,
  editDefinition,
  offerRevision,
  acceptRevision,
  placePart,
  publishElement,
  setPartFrameIsolation,
  unpublishElement,
} from '../src/assembly';
import {
  evaluateDoc,
  evaluatePlaced,
  forgetSnapshots,
  originSnapshotCacheStats,
  placementOf,
  resetOriginSnapshotCacheStats,
} from '../src/engine';
import { placedBase, placedDoc } from '../src/engine/placedDoc';
import { createDefaultCadCommandRegistry } from '../src/commands/commandRegistry';
import { BarocssError } from '../src/engine/refusal';

function boxPartDoc(
  w: number,
  d: number,
  h: number,
  opts: { frameIsolation?: 'shared' | 'local-only'; paramH?: boolean } = {},
): StudioDoc {
  return {
    ...emptyDoc(),
    ...(opts.frameIsolation ? { frameIsolation: opts.frameIsolation } : {}),
    parameters: opts.paramH ? { h } : {},
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: opts.paramH ? { parameter: 'h' } : h },
    ],
    outputs: { b0: { node: 1, side: 'solid' } },
  };
}

test('#3903 [1]: local-only part owns local datum frame and rejects direct world/sibling references across validate, save/read, and commands', () => {
  // 1. Dedicated local datum frame metadata
  const frame = createLocalDatumFrame('p1');
  assert.equal(frame.partId, 'p1');
  assert.deepEqual(frame.origin, { id: 'local:origin', point: [0, 0, 0] });
  assert.deepEqual(frame.axes.x.direction, [1, 0, 0]);
  assert.deepEqual(frame.axes.y.direction, [0, 1, 0]);
  assert.deepEqual(frame.axes.z.direction, [0, 0, 1]);
  assert.equal(frame.planes.xy.id, 'local:xy');
  assert.equal(frame.planes.yz.id, 'local:yz');
  assert.equal(frame.planes.zx.id, 'local:zx');

  // 2. Command execution on a local-only part allows local:xy/local:yz/local:zx and rejects world:xy / frame:'world' / sibling edge refs
  const registry = createDefaultCadCommandRegistry();
  const isolatedDoc: StudioDoc = { ...emptyDoc(), frameIsolation: 'local-only' };

  const okSketch = registry.execute({ doc: isolatedDoc }, 'sketch.rectangle', {
    min: [0, 0],
    max: [20, 15],
    plane: 'local:xy',
  });
  assert.equal(okSketch.ok, true, `local:xy sketch must succeed: ${okSketch.refusal?.message}`);

  const worldStringSketch = registry.execute({ doc: isolatedDoc }, 'sketch.rectangle', {
    min: [0, 0],
    max: [20, 15],
    plane: 'world:xy',
  });
  assert.equal(worldStringSketch.ok, false);
  assert.equal(worldStringSketch.refusal?.code, 'PART_ISOLATED_EXTERNAL_REF');
  assert.match(worldStringSketch.refusal?.message ?? '', /publishedElements|assembly mate/i);

  const worldObjSketch = registry.execute({ doc: isolatedDoc }, 'sketch.rectangle', {
    min: [0, 0],
    max: [20, 15],
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0], frame: 'world' },
  });
  assert.equal(worldObjSketch.ok, false);
  assert.equal(worldObjSketch.refusal?.code, 'PART_ISOLATED_EXTERNAL_REF');

  // Sibling edge reference via fillet command on an isolated solid
  const okBox = registry.execute({ doc: okSketch.doc }, 'extrude', { height: 10 });
  assert.equal(okBox.ok, true);
  const badFillet = registry.execute({ doc: okBox.doc }, 'fillet', {
    edges: ['p2/n1.top|p2/n1.side0'],
    radius: 1,
  });
  assert.equal(badFillet.ok, false);
  assert.equal(badFillet.refusal?.code, 'PART_ISOLATED_EXTERNAL_REF');

  // 3. Document validation, Safe Save, readStudioDocValue, evaluateDoc, addPart, setPartFrameIsolation & editDefinition all enforce PART_ISOLATED_EXTERNAL_REF
  const badWorldPart: StudioDoc = {
    ...boxPartDoc(20, 20, 10, { frameIsolation: 'local-only' }),
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20], plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0], frame: 'world' } },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
    ],
  };
  assert.equal(validatePartFrameIsolation(badWorldPart)[0]?.code, 'PART_ISOLATED_EXTERNAL_REF');
  assert.equal(evaluateDoc(badWorldPart, 1).ok, false);
  const safeSaveRes = validateSafeSaveSync(badWorldPart);
  assert.equal(safeSaveRes.ok, false);
  if (!safeSaveRes.ok) assert.equal(safeSaveRes.code, 'PART_ISOLATED_EXTERNAL_REF');
  const readBad = readStudioDocValue(badWorldPart);
  assert.ok('error' in readBad && readBad.error.includes('PART_ISOLATED_EXTERNAL_REF'));

  // Sibling part references in an assembly: bearing housingRef, frame follows, hole face on sibling, unpublished derivedLinks
  let asm = emptyDoc();
  const a1 = addPart(asm, { name: 'Housing', doc: boxPartDoc(40, 40, 20, { frameIsolation: 'local-only' }), grounded: true });
  asm = a1.doc;

  const badSiblingHolePart: StudioDoc = {
    ...boxPartDoc(20, 20, 10, { frameIsolation: 'local-only' }),
    nodes: [
      ...boxPartDoc(20, 20, 10).nodes,
      { id: 'n2', kind: 'hole', parent: { node: 1, side: 'solid' }, face: `${a1.id}/n1.top`, center: [10, 10], radius: 3 },
    ],
  };
  assert.throws(
    () => addPart(asm, { name: 'Bracket', doc: badSiblingHolePart, frameIsolation: 'local-only' }),
    (e: unknown) => e instanceof BarocssError && e.code === 'PART_ISOLATED_EXTERNAL_REF',
  );

  // Unpublished frame.follows targeting sibling part is refused when switching to local-only or editing
  const frameFollowsDoc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      {
        id: 'n0',
        kind: 'frame',
        follows: { part: a1.id, sketch: 'n0' },
        points: [[0, 0, 0], [10, 0, 0]],
        segments: [{ a: 0, b: 1 }],
        section: { kind: 'rectangle', w: 10, h: 10, wall: 1 },
      },
    ],
  };
  // Allowed as 'shared'
  const sharedAdded = addPart(asm, { name: 'FramePart', doc: frameFollowsDoc });
  // Refused when attempting to switch to 'local-only' without publishedElements
  assert.throws(
    () => setPartFrameIsolation(sharedAdded.doc, sharedAdded.id, 'local-only'),
    (e: unknown) => e instanceof BarocssError && e.code === 'PART_ISOLATED_EXTERNAL_REF',
  );

  // Publishing the source sketch explicitly via publishedElements permits local-only isolation!
  const withPublished = publishElement(sharedAdded.doc, {
    id: 'pub_housing_outline',
    name: 'Housing Outline Sketch',
    kind: 'sketch',
    sourcePart: a1.id,
    sourceRef: 'n0',
  });
  const nowIsolated = setPartFrameIsolation(withPublished, sharedAdded.id, 'local-only');
  assert.equal(validateDocumentFrameIsolation(nowIsolated).length, 0);
  // Unpublishing while still referenced by local-only part is refused!
  assert.throws(
    () => unpublishElement(nowIsolated, 'pub_housing_outline'),
    (e: unknown) => e instanceof BarocssError && e.code === 'PART_ISOLATED_EXTERNAL_REF',
  );

  // editDefinition & offerRevision/acceptRevision refuse introducing forbidden external refs on a local-only part
  const editRes = editDefinition(asm, a1.id, badWorldPart);
  assert.ok('error' in editRes && editRes.error.includes('PART_ISOLATED_EXTERNAL_REF'));

  // Shared part definition metadata for offerRevision / acceptRevision check
  const asmWithDef: StudioDoc = {
    ...asm,
    instances: asm.instances!.map(i => (i.id === a1.id ? { ...i, part: { id: 'part1', rev: 'A' } } : i)),
  };
  const offered = offerRevision(asmWithDef, 'part1', badWorldPart, 'Housing-RevB');
  assert.ok('error' in offered && offered.error.includes('PART_ISOLATED_EXTERNAL_REF'));
  const forcedPending: StudioDoc = {
    ...asmWithDef,
    pendingParts: { part1: { doc: badWorldPart, rev: 'B', name: 'Housing-RevB' } },
  };
  assert.throws(
    () => acceptRevision(forcedPending, 'part1'),
    (e: unknown) => e instanceof BarocssError && e.code === 'PART_ISOLATED_EXTERNAL_REF',
  );
});

test('#3903 [2]: assembly mates assemble local-only parts via faces and local datum planes with zero internal external dependencies', async () => {
  let asm = emptyDoc();
  const basePart = addPart(asm, {
    name: 'BaseBlock',
    doc: boxPartDoc(40, 40, 12),
    grounded: true,
    frameIsolation: 'local-only',
  });
  asm = basePart.doc;

  const lidPart = addPart(asm, {
    name: 'TopLid',
    doc: boxPartDoc(40, 40, 8),
    position: [15, 25, 40],
    frameIsolation: 'local-only',
  });
  asm = lidPart.doc;

  // Mate 1: physical face-to-face coincident (p1 top -> p2 bottom)
  const m1 = addMate(asm, {
    kind: 'coincident',
    a: { part: basePart.id, face: 'n1.top' },
    b: { part: lidPart.id, face: 'n1.bottom' },
  });
  assert.equal(m1.problems.length, 0);
  asm = m1.doc;

  // Mate 2: local datum plane alignment (local:yz -> local:yz)
  const m2 = addMate(asm, {
    kind: 'coincident',
    a: { part: basePart.id, face: 'local:yz' },
    b: { part: lidPart.id, face: 'local:yz' },
  });
  assert.equal(m2.problems.length, 0);
  asm = m2.doc;

  // Mate 3: local datum plane alignment (local:zx -> local:zx)
  const m3 = addMate(asm, {
    kind: 'coincident',
    a: { part: basePart.id, face: 'local:zx' },
    b: { part: lidPart.id, face: 'local:zx' },
  });
  assert.equal(m3.problems.length, 0);
  asm = m3.doc;

  const p1 = asm.instances!.find(i => i.id === basePart.id)!;
  const p2 = asm.instances!.find(i => i.id === lidPart.id)!;
  assert.equal(isLocalOnlyPart(p1), true);
  assert.equal(isLocalOnlyPart(p2), true);

  // Lid bottom rests flush on base top (z = 12) and local datum planes align at x = 0, y = 0!
  assert.ok(Math.abs(p2.position[0] - 0) < 1e-6, `expected x=0, got ${p2.position[0]}`);
  assert.ok(Math.abs(p2.position[1] - 0) < 1e-6, `expected y=0, got ${p2.position[1]}`);
  assert.ok(Math.abs(p2.position[2] - 12) < 1e-6, `expected z=12, got ${p2.position[2]}`);

  // Internal feature graphs carry ZERO external references (mates live strictly on the assembly layer)
  assert.equal(partInternalExternalDependencies(p1.doc, { partId: p1.id }).length, 0);
  assert.equal(partInternalExternalDependencies(p2.doc, { partId: p2.id }).length, 0);
  assert.equal(validateDocumentFrameIsolation(asm).length, 0);

  // Safe Save & reload round-trip preserves frameIsolation & mates intact
  const bytes = encodeStudioFile(asm);
  const reopened = await readStudioFile(bytes);
  assert.ok('doc' in reopened, JSON.stringify(reopened));
  assert.equal(partFrameIsolationOf(reopened.doc.instances![0]), 'local-only');
  assert.equal(partFrameIsolationOf(reopened.doc.instances![1]), 'local-only');
  assert.equal(reopened.doc.mates?.length, 3);
});

test('#3903 [3]: editing a local-only part internal dimension preserves 100% sibling B-Rep cache hits and minimal mate invalidation', () => {
  forgetSnapshots();

  // Root assembly with 3 parts:
  //   p1 (local-only, grounded, parameterized height h = 10)
  //   p2 (local-only, mated to p1.top via m1 -> moves rigidly when p1 grows!)
  //   p3 (independent sibling, mated to base via m2 -> completely untouched!)
  let asm: StudioDoc = boxPartDoc(100, 100, 5);
  const p1Add = addPart(asm, {
    name: 'BaseColumn',
    doc: boxPartDoc(30, 30, 10, { frameIsolation: 'local-only', paramH: true }),
    grounded: true,
    frameIsolation: 'local-only',
  });
  asm = p1Add.doc;

  const p2Add = addPart(asm, {
    name: 'MatedCap',
    doc: boxPartDoc(30, 30, 6, { frameIsolation: 'local-only' }),
    position: [0, 0, 50],
    frameIsolation: 'local-only',
  });
  asm = p2Add.doc;

  const p3Add = addPart(asm, {
    name: 'UnrelatedSibling',
    doc: boxPartDoc(18, 22, 14, { frameIsolation: 'local-only' }),
    position: [70, 70, 20],
    frameIsolation: 'local-only',
  });
  asm = p3Add.doc;

  // m1 connects p1 <-> p2; m2 connects base <-> p3 (strictly disconnected from p1!)
  const m1Res = addMate(asm, {
    kind: 'coincident',
    a: { part: p1Add.id, face: 'n1.top' },
    b: { part: p2Add.id, face: 'n1.bottom' },
  });
  assert.equal(m1Res.problems.length, 0);
  asm = m1Res.doc;

  const m2Res = addMate(asm, {
    kind: 'coincident',
    a: { part: 'base', face: 'n1.top' },
    b: { part: p3Add.id, face: 'n1.bottom' },
  });
  assert.equal(m2Res.problems.length, 0);
  asm = m2Res.doc;

  // Initial evaluation of all 3 placed parts populates the origin B-Rep snapshot cache (3 misses, 0 hits)
  for (const inst of asm.instances!) {
    const res = evaluatePlaced(placedDoc(inst, asm), placedBase(inst, asm), placementOf(inst), 1, 8);
    assert.equal(res.ok, true);
  }
  const initialStats = originSnapshotCacheStats();
  assert.equal(initialStats.misses, 3);
  assert.equal(initialStats.hits, 0);

  // Edit ONLY p1's internal height parameter (h: 10 -> 25)
  resetOriginSnapshotCacheStats();
  const p1Before = asm.instances!.find(i => i.id === p1Add.id)!;
  const updatedP1Doc: StudioDoc = {
    ...p1Before.doc,
    parameters: { ...p1Before.doc.parameters, h: 25 },
  };
  const edited = editDefinition(asm, p1Add.id, updatedP1Doc);
  assert.ok(!('error' in edited), 'error' in edited ? edited.error : '');
  assert.equal(edited.changed, true);
  const nextAsm = edited.doc;

  // Verify minimal dirty-propagation & invalidation plan
  const plan = computeAssemblyInvalidationRadius(asm, nextAsm);
  assert.deepEqual(plan.dirtyParts, [p1Add.id]);
  assert.deepEqual(plan.cachedSiblingParts, [p2Add.id, p3Add.id]);
  assert.deepEqual(plan.poseOnlyParts, [p2Add.id]);
  assert.deepEqual(plan.affectedMates, [m1Res.mate.id]);
  assert.deepEqual(plan.untouchedMates, [m2Res.mate.id]);

  // Verify p2 moved rigidly to z = 25 while p3 stayed fixed at z = 5
  const p2After = nextAsm.instances!.find(i => i.id === p2Add.id)!;
  const p3After = nextAsm.instances!.find(i => i.id === p3Add.id)!;
  assert.ok(Math.abs(p2After.position[2] - 25) < 1e-6, `p2 must follow p1 top to z=25, got ${p2After.position[2]}`);
  assert.ok(Math.abs(p3After.position[2] - 5) < 1e-6, `p3 must stay at z=5, got ${p3After.position[2]}`);

  // Re-evaluate all 3 placed parts: ONLY p1 misses cache (1 miss); p2 AND p3 BOTH hit cache (2 hits, 0 sibling B-Rep rebuilds)!
  for (const inst of nextAsm.instances!) {
    const res = evaluatePlaced(placedDoc(inst, nextAsm), placedBase(inst, nextAsm), placementOf(inst), 2, 8);
    assert.equal(res.ok, true);
  }
  const afterEditStats = originSnapshotCacheStats();
  assert.equal(afterEditStats.misses, 1, `only edited p1 should rebuild B-Rep, got ${afterEditStats.misses} misses`);
  assert.equal(afterEditStats.hits, 2, `both siblings p2 and p3 must hit origin B-Rep cache, got ${afterEditStats.hits} hits`);

  // Rigid assembly pose move (placePart) on a free local-only part incurs ZERO B-Rep re-evaluation (all cache hits)!
  resetOriginSnapshotCacheStats();
  const movedAsm = placePart(nextAsm, { part: p3Add.id, position: [80, 70, 5] }).doc;
  for (const inst of movedAsm.instances!) {
    const res = evaluatePlaced(placedDoc(inst, movedAsm), placedBase(inst, movedAsm), placementOf(inst), 3, 8);
    assert.equal(res.ok, true);
  }
  const afterPoseStats = originSnapshotCacheStats();
  assert.equal(afterPoseStats.misses, 0, 'pure rigid pose move must incur 0 B-Rep misses');
  assert.equal(afterPoseStats.hits, 3, 'all 3 parts must hit origin B-Rep cache on rigid pose move');
});

test('#3903 [4]: legacy documents without frameIsolation default to shared with zero regression, and hostile metadata is rejected', () => {
  // 1. Default isolation is 'shared'
  const legacyDoc = boxPartDoc(20, 20, 10);
  assert.equal(legacyDoc.frameIsolation, undefined);
  assert.equal(partFrameIsolationOf(legacyDoc), 'shared');
  assert.equal(isLocalOnlyPart(legacyDoc), false);

  // World-tagged plane on a 'shared' doc remains valid without regression
  const registry = createDefaultCadCommandRegistry();
  const sharedWorld = registry.execute({ doc: emptyDoc() }, 'sketch.rectangle', {
    min: [0, 0],
    max: [10, 10],
    plane: 'world:xy',
  });
  assert.equal(sharedWorld.ok, true, `shared doc must keep allowing world:xy: ${sharedWorld.refusal?.message}`);

  // 2. Hostile / invalid frameIsolation values & prototype-polluting publishedElements are rejected with VALUE
  assert.throws(
    () => addPart(emptyDoc(), { name: 'Bad', doc: legacyDoc, frameIsolation: 'strict' as never }),
    (e: unknown) => e instanceof BarocssError && e.code === 'VALUE',
  );
  assert.throws(
    () => publishElement(emptyDoc(), { id: '__proto__', name: 'Evil', kind: 'sketch', sourcePart: 'p1', sourceRef: 'n0' }),
    (e: unknown) => e instanceof BarocssError && e.code === 'VALUE',
  );
  assert.throws(
    () => publishElement(emptyDoc(), { id: 'pub1', name: 'BadKind', kind: 'invalid' as never, sourcePart: 'p1', sourceRef: 'n0' }),
    (e: unknown) => e instanceof BarocssError && e.code === 'VALUE',
  );
  const dupBase = publishElement(emptyDoc(), { id: 'pub1', name: 'A', kind: 'sketch', sourcePart: 'p1', sourceRef: 'n0' });
  const badDupDoc: StudioDoc = {
    ...dupBase,
    publishedElements: [
      ...dupBase.publishedElements!,
      { id: 'pub1', name: 'B', kind: 'sketch', sourcePart: 'p1', sourceRef: 'n0' },
    ],
  };
  assert.equal(validateDocumentFrameIsolation(badDupDoc)[0]?.code, 'VALUE');
});

test('#3903 [5]: adversarial peer-review hardening (child self-grant bypass, bearing/frame extra fields, unmated pattern seed, REF_STRING_KEYS & pendingParts)', () => {
  // 1. Child partDoc.publishedElements CANNOT self-grant access to an unpublished sibling part
  const asmSelfGrant: StudioDoc = {
    ...emptyDoc(),
    instances: [
      {
        id: 'p1',
        name: 'SneakyChild',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        frameIsolation: 'local-only',
        doc: {
          ...boxPartDoc(20, 20, 10, { frameIsolation: 'local-only' }),
          publishedElements: [{ id: 'self_grant', name: 'Fake', kind: 'body', sourcePart: 'p2', sourceRef: 'n1.top' }],
          nodes: [
            ...boxPartDoc(20, 20, 10).nodes,
            { id: 'n2', kind: 'hole', parent: { node: 1, side: 'solid' }, face: 'p2/n1.top', center: [5, 5], radius: 2 },
          ],
        },
      },
      { id: 'p2', name: 'Sibling', position: [50, 0, 0], rotation: [0, 0, 0], doc: boxPartDoc(20, 20, 10) },
    ],
  };
  assert.equal(validateDocumentFrameIsolation(asmSelfGrant)[0]?.code, 'PART_ISOLATED_EXTERNAL_REF');

  // 2. Bearing/frame nodes with published housingRef/follows MUST STILL have remaining fields scanned
  const asmWithPublished: StudioDoc = {
    ...emptyDoc(),
    publishedElements: [
      { id: 'pub_body', name: 'Housing Body', kind: 'body', sourcePart: 'p2', sourceRef: 'b0' },
      { id: 'pub_sk', name: 'Housing Sketch', kind: 'sketch', sourcePart: 'p2', sourceRef: 'n0' },
    ],
    instances: [
      {
        id: 'p1',
        name: 'IsoPart',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        frameIsolation: 'local-only',
        doc: {
          ...emptyDoc(),
          frameIsolation: 'local-only',
          nodes: [
            {
              id: 'n0',
              kind: 'bearing',
              housingRef: { part: 'p2', body: 'b0' },
              plane: 'world:xy',
            } as unknown as StudioDoc['nodes'][number],
          ],
        },
      },
      { id: 'p2', name: 'Housing', position: [50, 0, 0], rotation: [0, 0, 0], doc: boxPartDoc(20, 20, 10) },
    ],
  };
  assert.equal(validateDocumentFrameIsolation(asmWithPublished)[0]?.code, 'PART_ISOLATED_EXTERNAL_REF');

  const asmFrameExtra: StudioDoc = {
    ...asmWithPublished,
    instances: [
      {
        ...asmWithPublished.instances![0],
        doc: {
          ...emptyDoc(),
          frameIsolation: 'local-only',
          nodes: [
            {
              id: 'n0',
              kind: 'frame',
              follows: { part: 'p2', sketch: 'n0' },
              points: [[0, 0, 0], [10, 0, 0]],
              segments: [{ a: 0, b: 1 }],
              section: { kind: 'rectangle', w: 10, h: 10, wall: 1 },
              face: 'p2/n1.top',
            } as unknown as StudioDoc['nodes'][number],
          ],
        },
      },
      asmWithPublished.instances![1],
    ],
  };
  assert.equal(validateDocumentFrameIsolation(asmFrameExtra)[0]?.code, 'PART_ISOLATED_EXTERNAL_REF');

  // 3. Unmated local-only pattern seed driving a pattern copy that IS mated to p2
  const seedDoc = boxPartDoc(20, 20, 10, { frameIsolation: 'local-only', paramH: true });
  const patternAsm: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'p1', name: 'Seed', position: [0, 0, 0], rotation: [0, 0, 0], grounded: true, frameIsolation: 'local-only', doc: seedDoc },
      { id: 'pat1-1', name: 'SeedCopy', position: [40, 0, 0], rotation: [0, 0, 0], grounded: true, frameIsolation: 'local-only', pattern: { id: 'pat1', k: 1 }, doc: seedDoc },
      { id: 'p2', name: 'Follower', position: [40, 0, 10], rotation: [0, 0, 0], frameIsolation: 'local-only', doc: boxPartDoc(20, 20, 6, { frameIsolation: 'local-only' }) },
    ],
    instancePatterns: [{ id: 'pat1', seed: 'p1', count: 2, kind: 'linear', dir: [1, 0, 0], spacing: 40 }],
    mates: [{ id: 'm_copy', kind: 'coincident', a: { part: 'pat1-1', face: 'n1.top' }, b: { part: 'p2', face: 'n1.bottom' } }],
  };
  const updatedSeedDoc: StudioDoc = { ...seedDoc, parameters: { h: 24 } };
  const editedPat = editDefinition(patternAsm, 'p1', updatedSeedDoc);
  assert.ok(!('error' in editedPat), 'error' in editedPat ? editedPat.error : '');
  const patPlan = computeAssemblyInvalidationRadius(patternAsm, editedPat.doc, ['p1']);
  assert.ok(patPlan.affectedMates.includes('m_copy'), `unmated pattern seed edit must include driven-copy mate m_copy, got ${JSON.stringify(patPlan.affectedMates)}`);
  const followerAfter = editedPat.doc.instances!.find(i => i.id === 'p2')!;
  assert.ok(Math.abs(followerAfter.position[2] - 24) < 1e-6, `follower mated to driven pattern copy must move to z=24, got ${followerAfter.position[2]}`);

  // 4. Expanded REF_STRING_KEYS (`on`, `hingeEdge`) + `pendingParts` custom-named sibling detection
  const extraKeysDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      {
        id: 'bracket',
        name: 'Bracket',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        frameIsolation: 'local-only',
        part: { id: 'part_bracket', rev: 'A' },
        doc: {
          ...boxPartDoc(20, 20, 10, { frameIsolation: 'local-only' }),
          nodes: [
            ...boxPartDoc(20, 20, 10).nodes,
            { id: 'n2', kind: 'draft', parent: { node: 1, side: 'solid' }, faces: ['n1.side0'], hingeEdge: 'housing/n1.top|housing/n1.side0', angle: 3 } as unknown as StudioDoc['nodes'][number],
          ],
        },
      },
      { id: 'housing', name: 'Housing', position: [50, 0, 0], rotation: [0, 0, 0], doc: boxPartDoc(30, 30, 15) },
    ],
  };
  assert.equal(validateDocumentFrameIsolation(extraKeysDoc)[0]?.code, 'PART_ISOLATED_EXTERNAL_REF');

  const pendingSiblingDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      {
        id: 'bracket',
        name: 'Bracket',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        frameIsolation: 'local-only',
        part: { id: 'part_bracket', rev: 'A' },
        doc: boxPartDoc(20, 20, 10, { frameIsolation: 'local-only' }),
      },
      { id: 'housing', name: 'Housing', position: [50, 0, 0], rotation: [0, 0, 0], doc: boxPartDoc(30, 30, 15) },
    ],
    pendingParts: {
      part_bracket: {
        rev: 'B',
        name: 'Bracket-RevB',
        doc: {
          ...boxPartDoc(20, 20, 10, { frameIsolation: 'local-only' }),
          nodes: [
            ...boxPartDoc(20, 20, 10).nodes,
            { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [5, 5], on: 'housing/n1.top' } as unknown as StudioDoc['nodes'][number],
          ],
        },
      },
    },
  };
  assert.equal(validateDocumentFrameIsolation(pendingSiblingDoc)[0]?.code, 'PART_ISOLATED_EXTERNAL_REF');
});

test('#4020 [6]: Shared-doc WeakSet validation, revision/edit isolation precedence, fixed-part BFS boundary, and no-wildcard publishedElementMatches', () => {
  // 1A. Shared doc reference across p1 (shared) and p2 (local-only) with world plane MUST still flag p2
  const sharedWorldDoc: StudioDoc = {
    ...boxPartDoc(20, 20, 10),
    nodes: [
      {
        id: 'n0',
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [20, 20],
        plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0], frame: 'world' },
      },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
    ],
  };
  const sharedAsmA: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'p1', name: 'P1', position: [0, 0, 0], rotation: [0, 0, 0], frameIsolation: 'shared', doc: sharedWorldDoc },
      { id: 'p2', name: 'P2', position: [40, 0, 0], rotation: [0, 0, 0], frameIsolation: 'local-only', doc: sharedWorldDoc },
    ],
  };
  const findingsA = validateDocumentFrameIsolation(sharedAsmA);
  assert.ok(findingsA.some(f => f.code === 'PART_ISOLATED_EXTERNAL_REF' && f.partId === 'p2'), `expected p2 world-plane finding, got ${JSON.stringify(findingsA)}`);

  // 1B. Shared doc reference across p1 (local-only) and p2 (local-only) containing 'p1/n1.top' MUST flag p2
  const sharedSiblingRefDoc: StudioDoc = {
    ...boxPartDoc(20, 20, 10),
    nodes: [
      ...boxPartDoc(20, 20, 10).nodes,
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [5, 5], on: 'p1/n1.top' } as unknown as StudioDoc['nodes'][number],
    ],
  };
  const sharedAsmB: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'p1', name: 'P1', position: [0, 0, 0], rotation: [0, 0, 0], frameIsolation: 'local-only', doc: sharedSiblingRefDoc },
      { id: 'p2', name: 'P2', position: [40, 0, 0], rotation: [0, 0, 0], frameIsolation: 'local-only', doc: sharedSiblingRefDoc },
    ],
  };
  const findingsB = validateDocumentFrameIsolation(sharedAsmB);
  assert.ok(findingsB.some(f => f.code === 'PART_ISOLATED_EXTERNAL_REF' && f.partId === 'p2'), `expected p2 sibling-ref finding on shared doc, got ${JSON.stringify(findingsB)}`);

  // 2. offerRevision, acceptRevision, and editDefinition MUST preserve placed 'local-only' isolation precedence
  const isolatedAsm: StudioDoc = {
    ...emptyDoc(),
    instances: [
      {
        id: 'p1',
        name: 'Part1',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        frameIsolation: 'local-only',
        part: { id: 'part1', rev: 'A' },
        doc: boxPartDoc(20, 20, 10, { frameIsolation: 'local-only' }),
      },
      {
        id: 'p2',
        name: 'Part2',
        position: [60, 0, 0],
        rotation: [0, 0, 0],
        doc: boxPartDoc(20, 20, 10),
      },
    ],
  };
  const badSharedRev: StudioDoc = {
    ...boxPartDoc(25, 20, 10, { frameIsolation: 'shared' }),
    nodes: [
      {
        id: 'n0',
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [25, 20],
        plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0], frame: 'world' },
      },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
    ],
  };
  const offeredBad = offerRevision(isolatedAsm, 'part1', badSharedRev, 'RevB');
  assert.ok('error' in offeredBad && /PART_ISOLATED_EXTERNAL_REF/.test(offeredBad.error), 'offerRevision must reject shared rev with world ref on local-only placed part');

  const forgedPendingAsm: StudioDoc = {
    ...isolatedAsm,
    pendingParts: { part1: { doc: badSharedRev, rev: 'B', name: 'RevB' } },
  };
  assert.throws(
    () => acceptRevision(forgedPendingAsm, 'part1'),
    (e: unknown) => String(e).includes('PART_ISOLATED_EXTERNAL_REF') || (e instanceof BarocssError && e.code === 'PART_ISOLATED_EXTERNAL_REF'),
    'acceptRevision must refuse forged shared pending rev with world ref on local-only placed part',
  );

  const editedBad = editDefinition(isolatedAsm, 'p1', badSharedRev);
  assert.ok('error' in editedBad && /PART_ISOLATED_EXTERNAL_REF/.test(editedBad.error), 'editDefinition must reject shared edit with world ref on local-only placed part');

  // Clean edit with frameIsolation: 'shared' on a local-only placed part MUST NOT downgrade placed frameIsolation to 'shared'
  const cleanSharedEdit = boxPartDoc(28, 20, 10, { frameIsolation: 'shared' });
  const editedClean = editDefinition(isolatedAsm, 'p1', cleanSharedEdit);
  assert.ok(!('error' in editedClean), `clean edit unexpectedly failed: ${'error' in editedClean ? editedClean.error : ''}`);
  assert.equal(editedClean.doc.instances!.find(i => i.id === 'p1')!.frameIsolation, 'local-only', 'editDefinition must never silently downgrade local-only to shared');

  // 3A. computeAssemblyInvalidationRadius mate BFS MUST stop at non-dirty 'base' and grounded parts
  const baseMateAsmBefore: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'p0', name: 'Chassis', position: [0, 0, 0], rotation: [0, 0, 0], grounded: true, doc: boxPartDoc(100, 100, 10) },
      { id: 'p1', name: 'BracketA', position: [10, 10, 10], rotation: [0, 0, 0], frameIsolation: 'local-only', doc: boxPartDoc(20, 20, 10, { frameIsolation: 'local-only' }) },
      { id: 'p3', name: 'BracketB', position: [60, 10, 10], rotation: [0, 0, 0], frameIsolation: 'local-only', doc: boxPartDoc(20, 20, 10, { frameIsolation: 'local-only' }) },
    ],
    mates: [
      { id: 'm_base_a', kind: 'coincident', a: { part: 'base', face: 'xy' }, b: { part: 'p1', face: 'n1.bottom' } } as unknown as NonNullable<StudioDoc['mates']>[number],
      { id: 'm_base_b', kind: 'coincident', a: { part: 'base', face: 'xy' }, b: { part: 'p3', face: 'n1.bottom' } } as unknown as NonNullable<StudioDoc['mates']>[number],
      { id: 'm_chassis_a', kind: 'coincident', a: { part: 'p0', face: 'n1.top' }, b: { part: 'p1', face: 'n1.bottom' } } as unknown as NonNullable<StudioDoc['mates']>[number],
      { id: 'm_chassis_b', kind: 'coincident', a: { part: 'p0', face: 'n1.top' }, b: { part: 'p3', face: 'n1.bottom' } } as unknown as NonNullable<StudioDoc['mates']>[number],
    ],
  };
  const baseMateAsmAfter: StudioDoc = {
    ...baseMateAsmBefore,
    instances: baseMateAsmBefore.instances!.map(i =>
      i.id === 'p1' ? { ...i, doc: boxPartDoc(20, 20, 16, { frameIsolation: 'local-only' }) } : i,
    ),
  };
  const radP1 = computeAssemblyInvalidationRadius(baseMateAsmBefore, baseMateAsmAfter, ['p1']);
  assert.deepEqual([...radP1.affectedMates].sort(), ['m_base_a', 'm_chassis_a']);
  assert.deepEqual([...radP1.untouchedMates].sort(), ['m_base_b', 'm_chassis_b']);
  assert.deepEqual([...radP1.poseOnlyParts], []);

  // Editing the grounded chassis p0 itself STILL invalidates both p1 and p3 mates
  const chassisEditedAfter: StudioDoc = {
    ...baseMateAsmBefore,
    instances: baseMateAsmBefore.instances!.map(i =>
      i.id === 'p0' ? { ...i, doc: boxPartDoc(100, 100, 14) } : i,
    ),
  };
  const radP0 = computeAssemblyInvalidationRadius(baseMateAsmBefore, chassisEditedAfter, ['p0']);
  assert.ok(radP0.affectedMates.includes('m_chassis_a') && radP0.affectedMates.includes('m_chassis_b'));
  assert.ok(radP0.poseOnlyParts.includes('p1') && radP0.poseOnlyParts.includes('p3'));

  // 3B. publishedElementMatches MUST NOT wildcard-allow missing sourceRef when another element on sourcePart is published
  const wildcardDoc: StudioDoc = {
    ...emptyDoc(),
    publishedElements: [{ id: 'pub_axis', name: 'Axis', kind: 'axis', sourcePart: 'p2', sourceRef: 'a0' }],
    instances: [
      {
        id: 'p1',
        name: 'P1',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        frameIsolation: 'local-only',
        doc: {
          ...boxPartDoc(20, 20, 10, { frameIsolation: 'local-only' }),
          nodes: [
            ...boxPartDoc(20, 20, 10).nodes,
            { id: 'n2', kind: 'bearing', housingRef: { part: 'p2' }, bore: 10, od: 26, width: 8 } as unknown as StudioDoc['nodes'][number],
            { id: 'n3', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [4, 4], target: { part: 'p2', faces: ['n1.top'] } } as unknown as StudioDoc['nodes'][number],
          ],
        },
      },
      { id: 'p2', name: 'P2', position: [50, 0, 0], rotation: [0, 0, 0], doc: boxPartDoc(20, 20, 10) },
    ],
  };
  const wcFindings = validateDocumentFrameIsolation(wildcardDoc);
  assert.ok(wcFindings.filter(f => f.code === 'PART_ISOLATED_EXTERNAL_REF' && f.partId === 'p1').length >= 2, `expected >= 2 findings rejecting omitted sourceRef wildcard, got ${JSON.stringify(wcFindings)}`);
});
