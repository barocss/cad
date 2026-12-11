import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc.ts';
import { evaluatePart } from '../src/engine/evaluate.ts';
import {
  buildGhostOverlayBodies,
  createTurnCheckpointLedger,
  recordTurnCheckpoint,
  rollbackToTurnCheckpoint,
  setActiveGhostTurn,
} from '../src/chat/turnGhostDiff.ts';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

test('#1542 turn ghost checkpoint records 3D volume/parameter/feature deltas, builds ghost overlay, and rolls back cleanly', async () => {
  let doc0: StudioDoc = { ...emptyDoc(), parameters: { W: 20, H: 10 } };
  doc0 = withNode(doc0, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  doc0 = withNode(doc0, { kind: 'extrude', sketch: 0, height: 10 });
  const r0 = await evaluate(doc0);
  assert.ok(r0.ok);

  // Turn 1: add a center hole (reduces volume by pi * 3^2 * 10 ≈ 282.743 mm^3)
  let doc1: StudioDoc = { ...doc0, parameters: { W: 20, H: 10, R: 3 } };
  doc1 = withNode(doc1, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 10], radius: 3 });
  const r1 = await evaluate(doc1);
  assert.ok(r1.ok);

  let ledger = createTurnCheckpointLedger();
  ledger = recordTurnCheckpoint(ledger, {
    turnId: 'turn-1',
    prompt: 'Add a 6 mm center hole',
    beforeDoc: doc0,
    afterDoc: doc1,
    beforeBodies: r0.bodies,
    afterBodies: r1.bodies,
  });

  assert.equal(ledger.checkpoints.length, 1);
  assert.equal(ledger.activeGhostTurnId, 'turn-1');
  const cp1 = ledger.checkpoints[0];
  assert.equal(cp1.featureDeltas.length, 1);
  assert.equal(cp1.featureDeltas[0].status, 'added');
  assert.equal(cp1.parameterDeltas.length, 1);
  assert.equal(cp1.parameterDeltas[0].name, 'R');
  assert.ok(cp1.volumeDeltaMM3 < -280 && cp1.volumeDeltaMM3 > -285, `got ${cp1.volumeDeltaMM3}`);

  // Build 3D translucent ghost overlay for turn-1
  const ghosts = buildGhostOverlayBodies(ledger, { opacity: 0.3 });
  assert.equal(ghosts.length, r0.bodies.length);
  assert.equal(ghosts[0].role, 'before-ghost');
  assert.equal(ghosts[0].opacity, 0.3);
  assert.equal(ghosts[0].body, r0.bodies[0]);

  // Hide ghost overlay
  ledger = setActiveGhostTurn(ledger, null);
  assert.deepEqual(buildGhostOverlayBodies(ledger), []);

  // Roll back to before turn-1 -> restores doc0 cleanly
  const rolled = rollbackToTurnCheckpoint(ledger, 'turn-1');
  assert.equal(rolled.ok, true);
  assert.equal(rolled.restoredDoc, doc0);
  assert.equal(rolled.ledger.checkpoints.length, 0);
  assert.equal(rolled.ledger.activeGhostTurnId, null);

  // Unknown checkpoint returns ok: false
  const missing = rollbackToTurnCheckpoint(rolled.ledger, 'turn-999');
  assert.equal(missing.ok, false);
});

test('#1542 distinguishes moved/rotated StudioDoc.instances with zero volume delta from unchanged control', () => {
  const partDoc = { format: 'barocss-cad-model' as const, schema: 4 as const, nodes: [] };
  const docBefore = {
    format: 'barocss-cad-model' as const,
    schema: 4 as const,
    nodes: [],
    instances: [{ id: 'housing', name: 'Housing', doc: partDoc, position: [5, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number] }],
  };
  const docMoved = {
    format: 'barocss-cad-model' as const,
    schema: 4 as const,
    nodes: [],
    instances: [{ id: 'housing', name: 'Housing', doc: partDoc, position: [17, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number] }],
  };
  const fakeBody = [{ key: 'b0', volume: 4000 }] as unknown as import('../src/engine/evaluate').BodyResult[];

  // Moved +12 mm on X with zero volume delta -> must NOT report "No geometry change"
  const movedLedger = recordTurnCheckpoint(createTurnCheckpointLedger(), {
    turnId: 'turn-move',
    prompt: 'Move housing +12 mm along X',
    beforeDoc: docBefore,
    afterDoc: docMoved,
    beforeBodies: fakeBody,
    afterBodies: fakeBody,
  });
  const cpMoved = movedLedger.checkpoints[0];
  assert.equal(cpMoved.volumeDeltaMM3, 0);
  assert.equal(cpMoved.instanceDeltas.length, 1);
  assert.equal(cpMoved.instanceDeltas[0].status, 'moved');
  assert.equal(cpMoved.instanceDeltas[0].distanceMM, 12);
  assert.notEqual(cpMoved.summary, 'No geometry change');
  assert.ok(cpMoved.summary.includes('12 mm'), cpMoved.summary);

  // Unchanged control -> still reports "No geometry change"
  const sameLedger = recordTurnCheckpoint(createTurnCheckpointLedger(), {
    turnId: 'turn-same',
    prompt: 'No-op turn',
    beforeDoc: docBefore,
    afterDoc: docBefore,
    beforeBodies: fakeBody,
    afterBodies: fakeBody,
  });
  assert.equal(sameLedger.checkpoints[0].instanceDeltas.length, 0);
  assert.equal(sameLedger.checkpoints[0].summary, 'No geometry change');
});
