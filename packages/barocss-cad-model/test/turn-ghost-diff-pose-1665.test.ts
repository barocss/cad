import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, placedBase, placedDoc, withNode, type StudioDoc } from '../src/engine/doc.ts';
import { evaluatePlaced, type BodyResult } from '../src/engine/evaluate.ts';
import { placementOf } from '../src/engine/placement.ts';
import {
  compareInstanceRotation,
  createTurnCheckpointLedger,
  recordTurnCheckpoint,
} from '../src/chat/turnGhostDiff.ts';

function evalInstances(doc: StudioDoc, rev: number): BodyResult[] {
  const bodies: BodyResult[] = [];
  for (const inst of doc.instances ?? []) {
    const res = evaluatePlaced(placedDoc(inst, doc), placedBase(inst, doc), placementOf(inst), rev, 8);
    assert.ok(res.ok, res.ok ? '' : res.error.detail);
    bodies.push(...res.bodies);
  }
  return bodies;
}

function bracketPartDoc(): StudioDoc {
  // Asymmetric 20 × 14 × 6 mm sensor bracket with an off-center M4 mounting hole.
  let part = emptyDoc();
  part = withNode(part, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 14] });
  part = withNode(part, { kind: 'extrude', sketch: 0, height: 6 });
  part = withNode(part, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [15, 10], radius: 2 });
  return part;
}

function placedBracketDoc(
  part: StudioDoc,
  position: [number, number, number],
  rotation: [number, number, number],
): StudioDoc {
  return {
    ...emptyDoc(),
    instances: [{
      id: 'sensor-bracket',
      name: 'Sensor Bracket',
      doc: part,
      position,
      rotation,
    }],
  };
}

function bodyBounds(bodies: readonly BodyResult[]) {
  assert.ok(bodies.length > 0, 'expected at least one evaluated body');
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let count = 0;
  for (const b of bodies) {
    const pos = b.mesh.positions;
    for (let i = 0; i < pos.length; i += 3) {
      count++;
      if (pos[i] < min[0]) min[0] = pos[i];
      if (pos[i + 1] < min[1]) min[1] = pos[i + 1];
      if (pos[i + 2] < min[2]) min[2] = pos[i + 2];
      if (pos[i] > max[0]) max[0] = pos[i];
      if (pos[i + 1] > max[1]) max[1] = pos[i + 1];
      if (pos[i + 2] > max[2]) max[2] = pos[i + 2];
    }
  }
  assert.ok(count > 0, 'expected non-empty mesh positions');
  return { min, max };
}

function maxBoundsDiff(a: { min: number[]; max: number[] }, b: { min: number[]; max: number[] }): number {
  let d = 0;
  for (let i = 0; i < 3; i++) {
    d = Math.max(d, Math.abs(a.min[i] - b.min[i]), Math.abs(a.max[i] - b.max[i]));
  }
  return d;
}

test('#1665 0° → 360° Z rotation has identical evaluated bounds/volume and reports no geometry change (authored edit separated)', async () => {
  const part = bracketPartDoc();
  const doc0 = placedBracketDoc(part, [5, 0, 0], [0, 0, 0]);
  const doc360 = placedBracketDoc(part, [5, 0, 0], [0, 0, 360]);

  const b0 = evalInstances(doc0, 1);
  const b360 = evalInstances(doc360, 2);
  assert.ok(maxBoundsDiff(bodyBounds(b0), bodyBounds(b360)) < 1e-4);
  assert.ok(Math.abs((b0[0].volume ?? 0) - (b360[0].volume ?? 0)) < 1e-3);

  const ledger = recordTurnCheckpoint(createTurnCheckpointLedger(), {
    turnId: 'turn-0-360',
    prompt: 'Set bracket Z rotation to 360°',
    beforeDoc: doc0,
    afterDoc: doc360,
    beforeBodies: b0,
    afterBodies: b360,
  });
  const cp = ledger.checkpoints[0];
  assert.equal(cp.instanceDeltas.length, 0);
  assert.equal(cp.summary, 'No geometry change');
  assert.equal(cp.authoredPlacementEdits.length, 1);
  assert.equal(cp.authoredPlacementEdits[0].poseEquivalent, true);
  assert.deepEqual(cp.authoredPlacementEdits[0].authoredRotationDeltaDeg, [0, 0, 360]);
});

test('#1665 359° → 1° reports shortest relative rotation +2° (not -358°) and 0° → 90° detects 90° rotation', async () => {
  const part = bracketPartDoc();
  const doc359 = placedBracketDoc(part, [5, 0, 0], [0, 0, 359]);
  const doc1 = placedBracketDoc(part, [5, 0, 0], [0, 0, 1]);
  const b359 = evalInstances(doc359, 1);
  const b1 = evalInstances(doc1, 2);
  assert.ok(maxBoundsDiff(bodyBounds(b359), bodyBounds(b1)) > 0.1);

  const cpWrap = recordTurnCheckpoint(createTurnCheckpointLedger(), {
    turnId: 'turn-359-1',
    prompt: 'Nudge bracket from 359° to 1°',
    beforeDoc: doc359,
    afterDoc: doc1,
    beforeBodies: b359,
    afterBodies: b1,
  }).checkpoints[0];

  assert.equal(cpWrap.instanceDeltas.length, 1);
  assert.equal(cpWrap.instanceDeltas[0].status, 'rotated');
  assert.deepEqual(cpWrap.instanceDeltas[0].rotationDeltaDeg, [0, 0, 2]);
  assert.equal(cpWrap.instanceDeltas[0].rotationAngleDeg, 2);
  assert.deepEqual(cpWrap.instanceDeltas[0].authoredRotationDeltaDeg, [0, 0, -358]);
  assert.equal(cpWrap.summary, '1 occurrence rotated (2°)');

  // Reverse direction 1° → 359° must report -2° about Z
  const cpReverse = recordTurnCheckpoint(createTurnCheckpointLedger(), {
    turnId: 'turn-1-359',
    prompt: 'Nudge bracket from 1° to 359°',
    beforeDoc: doc1,
    afterDoc: doc359,
    beforeBodies: b1,
    afterBodies: b359,
  }).checkpoints[0];
  assert.deepEqual(cpReverse.instanceDeltas[0].rotationDeltaDeg, [0, 0, -2]);
  assert.equal(cpReverse.instanceDeltas[0].rotationAngleDeg, 2);

  // Positive control: 0° → 90° shifts evaluated bounds by ~20 mm
  const doc0 = placedBracketDoc(part, [5, 0, 0], [0, 0, 0]);
  const doc90 = placedBracketDoc(part, [5, 0, 0], [0, 0, 90]);
  const bodies0 = evalInstances(doc0, 3);
  const bodies90 = evalInstances(doc90, 4);
  const b0 = bodyBounds(bodies0);
  const b90 = bodyBounds(bodies90);
  assert.ok(maxBoundsDiff(b0, b90) > 19.5, `expected ~20 mm bounds shift, got ${maxBoundsDiff(b0, b90)}`);

  const cp90 = recordTurnCheckpoint(createTurnCheckpointLedger(), {
    turnId: 'turn-0-90',
    prompt: 'Rotate bracket 90° around Z',
    beforeDoc: doc0,
    afterDoc: doc90,
    beforeBodies: bodies0,
    afterBodies: bodies90,
  }).checkpoints[0];
  assert.equal(cp90.instanceDeltas.length, 1);
  assert.equal(cp90.instanceDeltas[0].status, 'rotated');
  assert.deepEqual(cp90.instanceDeltas[0].rotationDeltaDeg, [0, 0, 90]);
  assert.equal(cp90.instanceDeltas[0].rotationAngleDeg, 90);
  assert.equal(cp90.instanceDeltas[0].authoredRotationDeltaDeg, undefined);
});

test('#1665 multi-axis equivalent rotations match evaluated 3D geometry (identity dual, Euler dual, gimbal lock)', async () => {
  const part = bracketPartDoc();
  const equivalentPairs: Array<{ label: string; a: [number, number, number]; b: [number, number, number] }> = [
    { label: 'identity half-turn dual', a: [0, 0, 0], b: [180, 180, 180] },
    { label: 'general XYZ Euler dual', a: [10, 20, 30], b: [190, 160, 210] },
    { label: 'gimbal-lock Y=90° dual', a: [30, 90, 50], b: [0, 90, 20] },
  ];

  let rev = 1;
  for (const pair of equivalentPairs) {
    const docA = placedBracketDoc(part, [5, 0, 0], pair.a);
    const docB = placedBracketDoc(part, [5, 0, 0], pair.b);
    const bodiesA = evalInstances(docA, rev++);
    const bodiesB = evalInstances(docB, rev++);
    const diff = maxBoundsDiff(bodyBounds(bodiesA), bodyBounds(bodiesB));
    assert.ok(diff < 1e-3, `${pair.label}: evaluated bounds should match, got diff ${diff}`);

    const cp = recordTurnCheckpoint(createTurnCheckpointLedger(), {
      turnId: `eq-${pair.label}`,
      prompt: pair.label,
      beforeDoc: docA,
      afterDoc: docB,
      beforeBodies: bodiesA,
      afterBodies: bodiesB,
    }).checkpoints[0];
    assert.equal(cp.instanceDeltas.length, 0, `${pair.label}: expected no geometric delta`);
    assert.equal(cp.summary, 'No geometry change', pair.label);
    assert.equal(cp.authoredPlacementEdits.length, 1, pair.label);
    assert.equal(cp.authoredPlacementEdits[0].poseEquivalent, true, pair.label);
  }

  // Multi-axis non-equivalent pair: [10, 20, 30] → [190, 160, 212] is a pure +2° world Z turn
  const docBase = placedBracketDoc(part, [5, 0, 0], [10, 20, 30]);
  const docPlus2 = placedBracketDoc(part, [5, 0, 0], [190, 160, 212]);
  const bodiesBase = evalInstances(docBase, rev++);
  const bodiesPlus2 = evalInstances(docPlus2, rev++);
  assert.ok(maxBoundsDiff(bodyBounds(bodiesBase), bodyBounds(bodiesPlus2)) > 0.1);

  const cpPlus2 = recordTurnCheckpoint(createTurnCheckpointLedger(), {
    turnId: 'multi-plus-2',
    prompt: 'Equivalent Euler dual plus 2° world Z',
    beforeDoc: docBase,
    afterDoc: docPlus2,
    beforeBodies: bodiesBase,
    afterBodies: bodiesPlus2,
  }).checkpoints[0];
  assert.equal(cpPlus2.instanceDeltas.length, 1);
  assert.equal(cpPlus2.instanceDeltas[0].status, 'rotated');
  assert.deepEqual(cpPlus2.instanceDeltas[0].rotationDeltaDeg, [0, 0, 2]);
  assert.equal(cpPlus2.instanceDeltas[0].rotationAngleDeg, 2);
  assert.deepEqual(cpPlus2.instanceDeltas[0].authoredRotationDeltaDeg, [180, 140, 182]);

  // 180° half-turn singularity handling on X, Y, Z
  assert.deepEqual(compareInstanceRotation([0, 0, 0], [180, 0, 0]).rotationDeltaDeg, [180, 0, 0]);
  assert.deepEqual(compareInstanceRotation([0, 0, 0], [0, 180, 0]).rotationDeltaDeg, [0, 180, 0]);
  assert.deepEqual(compareInstanceRotation([0, 0, 0], [0, 0, 180]).rotationDeltaDeg, [0, 0, 180]);
});

test('#1665 translation +12 mm regression stays intact even when paired with 0° → 360° equivalent rotation', async () => {
  const part = bracketPartDoc();
  const docBefore = placedBracketDoc(part, [5, 0, 0], [0, 0, 0]);
  const docMoved = placedBracketDoc(part, [17, 0, 0], [0, 0, 360]);

  const bodiesBefore = evalInstances(docBefore, 1);
  const bodiesMoved = evalInstances(docMoved, 2);
  const b0 = bodyBounds(bodiesBefore);
  const b1 = bodyBounds(bodiesMoved);
  assert.ok(Math.abs((b1.min[0] - b0.min[0]) - 12) < 1e-3);
  assert.ok(Math.abs((b1.max[0] - b0.max[0]) - 12) < 1e-3);

  const cp = recordTurnCheckpoint(createTurnCheckpointLedger(), {
    turnId: 'turn-move-12',
    prompt: 'Move bracket +12 mm along X with 360° angle wrap',
    beforeDoc: docBefore,
    afterDoc: docMoved,
    beforeBodies: bodiesBefore,
    afterBodies: bodiesMoved,
  }).checkpoints[0];
  assert.equal(cp.instanceDeltas.length, 1);
  assert.equal(cp.instanceDeltas[0].status, 'moved');
  assert.equal(cp.instanceDeltas[0].distanceMM, 12);
  assert.deepEqual(cp.instanceDeltas[0].translationDeltaMM, [12, 0, 0]);
  assert.equal(cp.instanceDeltas[0].rotationDeltaDeg, undefined);
  assert.equal(cp.summary, '1 occurrence moved (12 mm)');
  assert.equal(cp.authoredPlacementEdits.length, 1);
  assert.equal(cp.authoredPlacementEdits[0].poseEquivalent, true);
});
