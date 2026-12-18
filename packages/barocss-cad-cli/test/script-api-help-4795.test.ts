import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildScriptApiReference,
  lookupScriptCommand,
  verifyScriptApiReferenceAlignment,
  type ScriptCommandSpec,
} from '../src/scriptApiHelp.ts';

const sampleCommands: readonly ScriptCommandSpec[] = [
  {
    id: 'solid.extrude',
    domain: 'modeling',
    summary: 'Extrude a closed 2D sketch profile into a solid body.',
    params: [
      { name: 'sketchId', type: 'string', required: true },
      { name: 'distanceMm', type: 'number', required: true },
    ],
    returnsHandle: 'body_',
    example: 'solid.extrude({ sketchId: "sk_1", distanceMm: 20 })',
  },
  {
    id: 'sketch.rectangle',
    domain: 'sketch',
    summary: 'Create a rectangular sketch profile on a plane.',
    params: [
      { name: 'widthMm', type: 'number', required: true },
      { name: 'heightMm', type: 'number', required: true },
    ],
    returnsHandle: 'sk_',
    example: 'sketch.rectangle({ widthMm: 40, heightMm: 20 })',
  },
];

describe('scriptApiHelp (#4795)', () => {
  it('builds a deterministically sorted reference with domains and handle rules', () => {
    const ref = buildScriptApiReference(sampleCommands);
    assert.deepEqual(
      ref.commands.map((c) => c.id),
      ['sketch.rectangle', 'solid.extrude'],
    );
    assert.deepEqual(ref.domains, ['modeling', 'sketch']);
    assert.ok(ref.handleRules.length >= 4);
    assert.equal(lookupScriptCommand(ref, 'solid.extrude')?.returnsHandle, 'body_');
    assert.equal(lookupScriptCommand(ref, 'missing.cmd'), null);
  });

  it('rejects duplicate command IDs', () => {
    assert.throws(
      () => buildScriptApiReference([sampleCommands[0], sampleCommands[0]]),
      /Duplicate script command id/,
    );
  });

  it('detects missing and stale command IDs against the live registry', () => {
    const ref = buildScriptApiReference(sampleCommands);

    const aligned = verifyScriptApiReferenceAlignment(ref, ['sketch.rectangle', 'solid.extrude']);
    assert.equal(aligned.aligned, true);
    assert.deepEqual(aligned.missingFromReference, []);
    assert.deepEqual(aligned.staleInReference, []);

    const drifted = verifyScriptApiReferenceAlignment(ref, ['sketch.rectangle', 'mesh.export']);
    assert.equal(drifted.aligned, false);
    assert.deepEqual(drifted.missingFromReference, ['mesh.export']);
    assert.deepEqual(drifted.staleInReference, ['solid.extrude']);
  });
});
