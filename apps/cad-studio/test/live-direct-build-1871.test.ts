import test from 'node:test';
import assert from 'node:assert/strict';
import { starterDoc } from '@barocss/cad-model/doc';
import { DEFAULT_AUTONOMY_LEVEL, autonomyModeOf, normalizeAutonomyLevel } from '../src/app/autonomyModes';
import { stateNote } from '../server/chatServer';

test('#1871 Studio defaults to L3 Auto-Build Safe so modeling applies live without Accept walls', () => {
  assert.equal(DEFAULT_AUTONOMY_LEVEL, 3);
  assert.equal(normalizeAutonomyLevel(null), 3);
  assert.equal(normalizeAutonomyLevel(undefined), 3);
  assert.equal(normalizeAutonomyLevel(''), 3);
  // Explicit user choices L1/L2/L4 remain honored 1:1
  assert.equal(normalizeAutonomyLevel(1), 1);
  assert.equal(normalizeAutonomyLevel(2), 2);
  assert.equal(normalizeAutonomyLevel(4), 4);
  assert.match(autonomyModeOf(3).description, /live step-by-step/i);
});

test('#1871 L3/L4 stateNote instructs incremental visual milestones for real-time 3D viewport feedback', () => {
  const doc = starterDoc();
  const l3 = stateNote(doc, 3);
  assert.match(l3, /Autonomy L3:/);
  assert.match(l3, /incremental visual milestones/i);
  assert.match(l3, /render live in 3D/i);
  assert.match(l3, /features\.material/);

  const l4 = stateNote(doc, 4);
  assert.match(l4, /Autonomy L4:/);
  assert.match(l4, /incremental visual milestones/i);

  // L1 & L2 keep their strict proposal instructions intact
  const l2 = stateNote(doc, 2);
  assert.match(l2, /propose anything more in this turn/i);
});
