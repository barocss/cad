import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { awaitingSelectionGuidance, awaitingSelectionHint } from '../src/app/useFeatureDiagnostic.ts';

const empty = { edges: [], faces: [], bodies: [], sketches: [] };

test('UX B-4 (#1805): all 10+ major features return calm guidance & neutral badge when targets are missing', () => {
  const cases: Array<[string, string]> = [
    ['fillet', 'pick edges'],
    ['face-fillet', 'pick faces'],
    ['full-round', 'pick face'],
    ['chamfer', 'pick edges'],
    ['shell', 'pick face'],
    ['draft', 'pick faces'],
    ['hole', 'pick face'],
    ['loft', 'pick profiles'],
    ['sweep-curve', 'pick profile'],
    ['pipe', 'pick profile'],
    ['revolve', 'pick profile'],
    ['union', 'pick bodies'],
    ['subtract', 'pick bodies'],
    ['intersect', 'pick bodies'],
    ['mirror', 'pick body'],
  ];

  for (const [cmdId, expectedBadge] of cases) {
    const g = awaitingSelectionGuidance(cmdId, empty, 0);
    assert.ok(g, `expected guidance for ${cmdId}`);
    assert.equal(g.badge, expectedBadge, `badge mismatch for ${cmdId}`);
    assert.ok(g.hint.length > 10, `hint too short for ${cmdId}`);
    assert.equal(awaitingSelectionHint(cmdId, empty, 0), g.hint);
  }
});

test('UX B-4 (#1805): partial vs complete selection transitions cleanly for Loft, Sweep, Boolean, and Face Fillet', () => {
  // Loft: 1 sketch still awaits a second profile; 2 sketches clears guidance
  assert.equal(
    awaitingSelectionGuidance('loft', { edges: [], faces: [], bodies: [], sketches: [0] })?.badge,
    'pick profiles',
  );
  assert.equal(
    awaitingSelectionGuidance('loft', { edges: [], faces: [], bodies: [], sketches: [0, 1] }),
    null,
  );

  // Sweep: profile selected without direct path -> pick path; with path -> null
  assert.equal(
    awaitingSelectionGuidance('sweep-curve', { edges: [], faces: [], bodies: [], sketches: [0] }, 0)?.badge,
    'pick path',
  );
  assert.equal(
    awaitingSelectionGuidance('sweep-curve', { edges: [], faces: [], bodies: [], sketches: [0] }, 1),
    null,
  );

  // Boolean Subtract: 1 body still awaits cutter; 2 bodies clears guidance
  assert.equal(
    awaitingSelectionGuidance('subtract', { edges: [], faces: [], bodies: [0] })?.badge,
    'pick bodies',
  );
  assert.equal(
    awaitingSelectionGuidance('subtract', { edges: [], faces: [], bodies: [0, 1] }),
    null,
  );

  // Face fillet: 1 face still awaits second face; 2 faces clears guidance
  assert.equal(
    awaitingSelectionGuidance('face-fillet', { edges: [], faces: [{ body: 0, face: 0 } as never], bodies: [] })?.badge,
    'pick faces',
  );
  assert.equal(
    awaitingSelectionGuidance('face-fillet', { edges: [], faces: [{ body: 0, face: 0 } as never, { body: 0, face: 1 } as never], bodies: [] }),
    null,
  );

  // Extrude remains unaffected
  assert.equal(awaitingSelectionGuidance('extrude', empty), null);
});

test('UX B-4 (#1805): Hud suppresses redundant Ask AI button when 1-click deterministic safe repair is present', () => {
  const hudSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../src/ui/Hud.tsx'), 'utf8');
  assert.match(hudSrc, /onAskAi=\{errorDiagnostic\?\.safeRepair \? undefined : onAskAiRepair\}/);
  assert.match(hudSrc, /data-selection-badge=\{selectionGuidance\.badge\}/);
});
