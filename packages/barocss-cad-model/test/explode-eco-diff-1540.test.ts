import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc.ts';
import type { BodyResult } from '../src/engine/evaluate.ts';
import type { Bom } from '../src/bom/core.ts';
import { explodeStepOffsets, explodeTrailLines } from '../src/assembly/explode.ts';
import { computeEcoRevisionDiff, diffAssemblyBom } from '../src/bom/ecoDiff.ts';

function stubBody(min: [number, number, number], max: [number, number, number]): BodyResult {
  return {
    key: 'b0',
    family: 'planar',
    volume: 1000,
    mass: 2.7,
    mesh: {
      positions: new Float32Array(),
      normals: new Float32Array(),
      faceOfVertex: new Float32Array(),
      indices: new Uint32Array(),
      edgeLines: new Float32Array(),
      edgeOfSegment: new Float32Array(),
      faces: [],
      edges: [],
      bounds: { min, max },
    },
  };
}

test('#1540 explodeStepOffsets applies custom axis/stage overrides and generates 3D trail lines', () => {
  const base = [stubBody([0, 0, 0], [40, 40, 10])];
  const instances = [
    { id: 'lid', bodies: [stubBody([0, 0, 10], [40, 40, 14])] },
    { id: 'bolt_1', bodies: [stubBody([5, 5, 14], [9, 9, 20])] },
  ];

  const offsets = explodeStepOffsets(base, instances, 1, [
    { instanceId: 'bolt_1', axis: [0, 0, 2], distanceMM: 25, stage: 2 },
  ]);
  // bolt_1 uses normalized +Z * 25 * 1 * 2 = +50 mm
  assert.deepEqual(offsets.get('bolt_1'), [0, 0, 50]);
  assert.ok(offsets.has('lid'));

  const trails = explodeTrailLines(instances, offsets);
  assert.equal(trails.length, 2);
  const boltTrail = trails.find(t => t.instanceId === 'bolt_1')!;
  assert.deepEqual(boltTrail.from, [7, 7, 17]);
  assert.deepEqual(boltTrail.to, [7, 7, 67]);
  assert.equal(boltTrail.lengthMM, 50);

  // Zero scale yields no offsets and no trails
  assert.equal(explodeTrailLines(instances, explodeStepOffsets(base, instances, 0)).length, 0);
});

test('#1540 diffAssemblyBom and computeEcoRevisionDiff report BOM, parameter, feature, and drawing deltas', () => {
  const bomBefore: Bom = {
    lines: [
      { item: 'Bracket', qty: 1, material: 'al-6061', mass: 45, source: null },
      { item: 'M4x12 Bolt', qty: 4, kind: 'fastener', size: 'M4x12', material: 'steel-304', mass: 2, source: 'catalogue' },
      { item: 'Legacy Spacer', qty: 2, material: 'abs', mass: 3, source: null },
    ],
    total: 59,
  };
  const bomAfter: Bom = {
    lines: [
      { item: 'Bracket', qty: 1, material: 'al-7075', mass: 48, source: null },
      { item: 'M4x12 Bolt', qty: 6, kind: 'fastener', size: 'M4x12', material: 'steel-304', mass: 2, source: 'catalogue' },
      { item: 'Washer M4', qty: 6, kind: 'fastener', size: 'M4', material: 'steel-304', mass: 0.5, source: 'catalogue' },
    ],
    total: 63,
  };

  const bomDiff = diffAssemblyBom(bomBefore, bomAfter);
  assert.equal(bomDiff.addedCount, 1);
  assert.equal(bomDiff.removedCount, 1);
  assert.equal(bomDiff.changedCount, 2);
  assert.equal(bomDiff.unchangedCount, 0);
  // qty: (+0 bracket) + (+2 bolts) + (-2 spacers) + (+6 washers) = +6
  assert.equal(bomDiff.totalQtyDelta, 6);
  // mass: (+3 bracket) + (+4 bolts) + (-6 spacers) + (+3 washers) = +4 g
  assert.equal(bomDiff.totalMassDeltaG, 4);

  let docBefore: StudioDoc = { ...emptyDoc(), parameters: { W: 40, H: 10 } };
  docBefore = withNode(docBefore, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] });
  docBefore = withNode(docBefore, { kind: 'extrude', sketch: 0, height: 10 });

  let docAfter: StudioDoc = { ...docBefore, parameters: { W: 50, H: 10, R: 3 } };
  docAfter = withNode(docAfter, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 10], radius: 2 });

  const eco = computeEcoRevisionDiff(docBefore, docAfter, bomBefore, bomAfter);
  assert.equal(eco.hasChanges, true);
  assert.equal(eco.parameters.length, 2); // W changed (+10), R added
  assert.equal(eco.features.length, 1);   // hole added at index 2
  assert.equal(eco.instances.length, 0);
  assert.match(eco.summary, /BOM \(\+1\/-1\/~2\)/);
  assert.match(eco.summary, /2 params/);
  assert.match(eco.summary, /1 feature/);
});

test('#1540 computeEcoRevisionDiff detects moved/rotated assembly occurrence with unchanged BOM', () => {
  const sameBom: Bom = {
    lines: [
      { item: 'Mount Bracket', qty: 1, material: 'al-6061', mass: 4.536, source: null },
    ],
    total: 4.536,
  };
  let bracketDoc = emptyDoc();
  bracketDoc = withNode(bracketDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 14] });
  bracketDoc = withNode(bracketDoc, { kind: 'extrude', sketch: 0, height: 6 });

  const beforeDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'mount', name: 'Mount Bracket', doc: bracketDoc, position: [5, 0, 0], rotation: [0, 0, 0] },
    ],
  };
  const afterDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'mount', name: 'Mount Bracket', doc: bracketDoc, position: [17, 0, 0], rotation: [0, 0, 0] },
    ],
  };

  const eco = computeEcoRevisionDiff(beforeDoc, afterDoc, sameBom, sameBom);
  assert.equal(eco.hasChanges, true);
  assert.equal(eco.bom.changedCount, 0);
  assert.equal(eco.instances.length, 1);
  assert.equal(eco.instances[0].id, 'mount');
  assert.equal(eco.instances[0].status, 'moved');
  assert.equal(eco.instances[0].translationMM, 12);
  assert.deepEqual(eco.instances[0].positionBefore, [5, 0, 0]);
  assert.deepEqual(eco.instances[0].positionAfter, [17, 0, 0]);
  assert.match(eco.summary, /1 instance/);

  const unchanged = computeEcoRevisionDiff(beforeDoc, beforeDoc, sameBom, sameBom);
  assert.equal(unchanged.hasChanges, false);
  assert.equal(unchanged.instances.length, 0);
});
