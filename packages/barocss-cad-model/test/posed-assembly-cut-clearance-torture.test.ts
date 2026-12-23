import assert from 'node:assert/strict';
import test from 'node:test';
import { addAssemblyCut, assemblyCutProblems, cutDocOf } from '../src/assembly/cuts';
import { addPart } from '../src/assembly/edit';
import { cutTool } from '../src/engine/assemblyCut';
import { emptyDoc, placedBase, rectanglePart, withNode, type PartInstance, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { placementOf } from '../src/engine/placement';
import {
  applyFill,
  assemblyPlacedBodies,
  clearanceMap,
  CONTACT_GAP_MM,
  fillOverlap,
  pendingPairs,
  poseOf,
  type ClearancePair,
} from '../src/team/clearanceMap';

const evaluate = async (doc: StudioDoc) => evaluateDoc(doc, 1);

const box = (x: number, y: number, z: number): StudioDoc => rectanglePart(x, y, z);

const makeInst = (
  id: string,
  doc: StudioDoc,
  position: [number, number, number],
  rotation: [number, number, number] = [0, 0, 0],
): PartInstance => ({ id, name: id, doc, position, rotation });

const asm = (base: StudioDoc, ...instances: PartInstance[]): StudioDoc => ({ ...base, instances });

function meshVolume(p: ArrayLike<number>, idx: ArrayLike<number>): number {
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = 3 * idx[t];
    const b = 3 * idx[t + 1];
    const c = 3 * idx[t + 2];
    v +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

const volumeOfDoc = async (doc: StudioDoc): Promise<number> => {
  const r = await evaluate(doc);
  assert.ok(r.ok, JSON.stringify(r.ok ? '' : r.error));
  return r.bodies.reduce((sum, b) => sum + (b.volume ?? 0), 0);
};

const onlyPair = (pairs: readonly ClearancePair[]): ClearancePair => {
  assert.equal(pairs.length, 1, JSON.stringify(pairs.map(p => [p.a, p.b, p.state])));
  return pairs[0];
};

function slottedBlock(w: number, d: number, h: number, slotMinX: number, slotMaxX: number): StudioDoc {
  const outer = rectanglePart(w, d, h);
  const slotSketch = withNode(outer, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [slotMinX, -1],
    max: [slotMaxX, d + 1],
  } as never);
  const slotSolid = withNode(slotSketch, {
    kind: 'extrude',
    sketch: outer.nodes.length,
    height: h + 2,
    from: -1,
  } as never);
  return withNode(slotSolid, {
    kind: 'difference',
    parent: { node: 1, side: 'solid' },
    tool: { node: slotSketch.nodes.length, side: 'solid' },
  } as never);
}

test('Domain 3: cutDocOf cache invalidates on pose/savedPlacement/doc changes, savedPlacement drives through-cut reach, and 3-axis selective cut preserves uncut siblings', async () => {
  // 1. cutDocOf cache invalidation under the same parent StudioDoc reference.
  const plate = box(40, 40, 10);
  const plateVol = 40 * 40 * 10;
  const radius = 5;
  const holeVol = Math.PI * radius * radius * 10;
  const parent = addAssemblyCut(
    addPart(emptyDoc(), { name: 'Plate', doc: plate, position: [0, 0, 0] }).doc,
    {
      profile: { kind: 'circle', radius },
      at: [20, 20, 10],
      dir: [0, 0, -1],
      depth: 'through',
      targets: ['p1'],
    },
  ).doc;

  const baseInst = parent.instances![0];
  const cachedA = cutDocOf(baseInst, parent);
  assert.equal(cutDocOf(baseInst, parent), cachedA, 'same inst pose/doc reuses cached cut doc');
  assert.ok(Math.abs(await volumeOfDoc(cachedA) - (plateVol - holeVol)) < 1e-6 * plateVol);

  // Move live instance so the cut misses the plate completely, reusing the exact same parent ref.
  const movedInst: PartInstance = { ...baseInst, position: [100, 0, 0] };
  const cachedB = cutDocOf(movedInst, parent);
  assert.notEqual(cachedB, cachedA, 'pose change must invalidate cutDocOf cache');
  assert.ok(Math.abs(await volumeOfDoc(cachedB) - plateVol) < 1e-6 * plateVol, 'moved part misses the cut');

  // Restore via savedPlacement: cut anchors to savedPlacement under the same parent ref.
  const savedBackInst: PartInstance = {
    ...movedInst,
    savedPlacement: { position: [0, 0, 0], rotation: [0, 0, 0] },
  };
  const cachedC = cutDocOf(savedBackInst, parent);
  assert.notEqual(cachedC, cachedB, 'savedPlacement change must invalidate cutDocOf cache');
  assert.ok(Math.abs(await volumeOfDoc(cachedC) - (plateVol - holeVol)) < 1e-6 * plateVol, 'savedPlacement restores hole');

  // Swap source inst.doc under the exact same parent ref and pose.
  const thickerPlate = box(40, 40, 15);
  const thickerInst: PartInstance = { ...savedBackInst, doc: thickerPlate };
  const cachedD = cutDocOf(thickerInst, parent);
  assert.notEqual(cachedD, cachedC, 'source doc change must invalidate cutDocOf cache');
  assert.ok(
    Math.abs(await volumeOfDoc(cachedD) - (40 * 40 * 15 - Math.PI * radius * radius * 15)) < 1e-6 * (40 * 40 * 15),
    'updated source doc volume reflects new plate thickness',
  );

  // 2. savedPlacement vs tilted live rotation (45 deg) through-cut 10,000 mm reach consistency.
  // A 9,990 x 20 x 20 mm beam saved horizontally along X has only 20 mm along [0, 0, 1] (no partial-through),
  // even when tilted live by 45 deg. Conversely, a 20 x 20 x 9,990 mm column saved vertically exceeds
  // 10,000 mm with margin along [0, 0, 1] even when tilted live by 45 deg.
  const longHorizontalBeam = box(9990, 20, 20);
  const beamAsm = addAssemblyCut(
    {
      ...emptyDoc(),
      instances: [
        {
          id: 'beam',
          name: 'Beam',
          doc: longHorizontalBeam,
          position: [0, 0, 0],
          rotation: [0, 0, 0],
          savedPlacement: { position: [0, 0, 0], rotation: [0, 0, 0] },
        },
      ],
    },
    {
      profile: { kind: 'circle', radius: 3 },
      at: [500, 10, 20],
      dir: [0, 0, -1],
      depth: 'through',
      targets: ['beam'],
    },
  ).doc;
  const tiltedBeamAsm: StudioDoc = {
    ...beamAsm,
    instances: [{ ...beamAsm.instances![0], rotation: [0, 45, 0] }],
  };
  const beamProblems = await assemblyCutProblems(tiltedBeamAsm, evaluate);
  assert.deepEqual(
    beamProblems.filter(p => p.kind === 'partial-through'),
    [],
    'through-cut reach must be evaluated at savedPlacement, matching placedBase',
  );
  const longVerticalBeam = box(20, 20, 9990);
  const forgedVertical: StudioDoc = {
    ...emptyDoc(),
    instances: [
      {
        id: 'col',
        name: 'Column',
        doc: longVerticalBeam,
        position: [0, 0, 0],
        rotation: [0, 45, 0],
        savedPlacement: { position: [0, 0, 0], rotation: [0, 0, 0] },
      },
    ],
    assemblyCuts: [
      {
        id: 'cut1',
        profile: { kind: 'circle', radius: 3 },
        at: [10, 10, 0],
        dir: [0, 0, 1],
        depth: 'through',
        targets: ['col'],
      },
    ],
  };
  const verticalProblems = await assemblyCutProblems(forgedVertical, evaluate);
  assert.ok(
    verticalProblems.some(p => p.kind === 'partial-through' && p.part === 'col'),
    `expected partial-through at savedPlacement despite 45 deg live tilt, got ${JSON.stringify(verticalProblems)}`,
  );

  // 3. 3-axis [30, 45, 60] rotation cutTool alignment and selective multi-instance preservation.
  const rot3: [number, number, number] = [30, 45, 60];
  const pos3: [number, number, number] = [7, -3, 12];
  const m = placementOf(makeInst('p1', plate, pos3, rot3)).m;
  const applyRot = (v: readonly number[]): [number, number, number] => [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
  const cutAtLocal = applyRot([20, 20, 5]);
  const cutAtWorld: [number, number, number] = [
    cutAtLocal[0] + pos3[0],
    cutAtLocal[1] + pos3[1],
    cutAtLocal[2] + pos3[2],
  ];
  const cutDirWorld = applyRot([0, 0, 1]);
  const twoInst: StudioDoc = {
    ...emptyDoc(),
    instances: [
      makeInst('p1', plate, pos3, rot3),
      makeInst('p2', plate, [100, -20, 5], rot3),
    ],
  };
  const cutTwo = addAssemblyCut(twoInst, {
    profile: { kind: 'circle', radius },
    at: cutAtWorld,
    dir: cutDirWorld,
    depth: 'through',
    targets: ['p1'],
  }).doc;
  const toolCheck = cutTool(cutTwo.assemblyCuts![0], cutTwo.instances![0]);
  assert.ok(Math.abs(toolCheck.chunk.normal[0]) < 1e-11);
  assert.ok(Math.abs(toolCheck.chunk.normal[1]) < 1e-11);
  assert.ok(Math.abs(Math.abs(toolCheck.chunk.normal[2]) - 1) < 1e-11);
  assert.ok(Math.abs(await volumeOfDoc(placedBase(cutTwo.instances![0], cutTwo)) - (plateVol - holeVol)) < 1e-5 * plateVol);
  assert.equal(await volumeOfDoc(placedBase(cutTwo.instances![1], cutTwo)), plateVol, 'uncut sibling preserved to 0.000 mm³');
});

test('Domain 3: 37 deg rotated 0.000 mm nominal seam resolves to touching vs 0.01 mm shallow overlap, and poseOf matches placementOf to 1e-12', async () => {
  assert.equal(CONTACT_GAP_MM, 1e-4);

  // poseOf must match placementOf exactly on arbitrary 3-axis rotations.
  const rot3: [number, number, number] = [30, 45, 60];
  const probeInst = makeInst('r', box(10, 10, 10), [11, -7, 23], rot3);
  const actualPose = poseOf(probeInst);
  const expectedPose = placementOf(probeInst);
  for (let i = 0; i < 9; i++) {
    assert.ok(
      Math.abs(actualPose.m[i] - expectedPose.m[i]) < 1e-12,
      `poseOf.m[${i}] ${actualPose.m[i]} vs placementOf.m[${i}] ${expectedPose.m[i]}`,
    );
  }
  assert.deepEqual(actualPose.t, expectedPose.t);

  const angleDeg = 37;
  const rad = (angleDeg * Math.PI) / 180;
  const plate = box(20, 20, 10);

  // 1. 0.000 mm nominal flush seam rotated 37 deg about Z.
  const flushDoc = asm(
    emptyDoc(),
    makeInst('a', plate, [0, 0, 0], [0, 0, angleDeg]),
    makeInst('b', plate, [20 * Math.cos(rad), 20 * Math.sin(rad), 0], [0, 0, angleDeg]),
  );
  const flushBodies = await assemblyPlacedBodies(flushDoc, evaluate);
  const flushMap = clearanceMap(flushBodies, { near: 1 });
  const flushPair = onlyPair(flushMap.pairs);
  assert.equal(flushPair.state, 'contact');
  assert.ok(flushPair.minGap <= CONTACT_GAP_MM, `expected minGap <= ${CONTACT_GAP_MM}, got ${flushPair.minGap}`);
  assert.equal(flushMap.pending, 1);
  const flushFill = fillOverlap(flushMap, flushBodies, pendingPairs(flushMap)[0]);
  assert.ok('volume' in flushFill.overlap, JSON.stringify(flushFill.overlap));
  assert.ok(flushFill.overlap.volume <= 1e-6, `expected touching volume <= 1e-6, got ${flushFill.overlap.volume}`);
  assert.equal(applyFill(flushMap, flushFill), true);
  assert.equal(flushPair.state, 'touching');

  // 2. 0.01 mm shallow overlap rotated 37 deg about Z: V = 0.01 * 20 * 10 = 2.000 mm³.
  const overlapDoc = asm(
    emptyDoc(),
    makeInst('a', plate, [0, 0, 0], [0, 0, angleDeg]),
    makeInst('b', plate, [19.99 * Math.cos(rad), 19.99 * Math.sin(rad), 0], [0, 0, angleDeg]),
  );
  const overlapBodies = await assemblyPlacedBodies(overlapDoc, evaluate);
  const overlapMap = clearanceMap(overlapBodies, { near: 1 });
  const overlapPair = onlyPair(overlapMap.pairs);
  assert.equal(overlapPair.state, 'contact');
  assert.equal(overlapMap.pending, 1);
  const overlapFill = fillOverlap(overlapMap, overlapBodies, pendingPairs(overlapMap)[0]);
  assert.ok('volume' in overlapFill.overlap, JSON.stringify(overlapFill.overlap));
  assert.ok(
    Math.abs(overlapFill.overlap.volume - 2.0) < 1e-5,
    `expected 2.000 mm³, got ${overlapFill.overlap.volume}`,
  );
  assert.equal(applyFill(overlapMap, overlapFill), true);
  assert.equal(overlapPair.state, 'overlap');
});

test('Domain 3: multi-lump slotted block and bar intersection conserves 100% of volume and overlap mesh across both lumps', async () => {
  // Block spans x=[0, 40], y=[0, 20], z=[0, 10] with central through-slot x=[15, 25].
  // Bar spans x=[0, 40], y=[-15, 5], z=[0, 10], overlapping y=[0, 5] on both 15 mm walls.
  // Analytical volume: 2 * (15 * 5 * 10) = 1,500 mm³.
  const block = slottedBlock(40, 20, 10, 15, 25);
  const bar = box(40, 20, 10);
  const doc = asm(block, makeInst('bar', bar, [0, -15, 0]));
  const bodies = await assemblyPlacedBodies(doc, evaluate);
  const map = clearanceMap(bodies, { near: 1 });
  const pair = onlyPair(map.pairs);
  assert.equal(pair.state, 'contact');
  assert.equal(map.pending, 1);

  const fill = fillOverlap(map, bodies, pendingPairs(map)[0]);
  assert.ok('volume' in fill.overlap, JSON.stringify(fill.overlap));
  assert.ok(
    Math.abs(fill.overlap.volume - 1500) < 1e-6,
    `expected analytic volume 1500 mm³, got ${fill.overlap.volume}`,
  );
  const signedMeshVol = meshVolume(fill.overlap.mesh.positions, fill.overlap.mesh.indices);
  assert.ok(
    Math.abs(signedMeshVol - 1500) < 1e-2,
    `expected multi-lump mesh volume 1500 mm³, got ${signedMeshVol}`,
  );
  assert.equal(applyFill(map, fill), true);
  assert.equal(pair.state, 'overlap');
});
