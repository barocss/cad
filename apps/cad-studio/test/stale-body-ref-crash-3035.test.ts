import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '@barocss/cad-model/app';
import { featureLabel, starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, freezeHistoryToBaseFeature } from '@barocss/cad-model/engine';
import { runDeriveFromMaster } from '../src/ui/derivedPartPanelModel';
import { iconFor } from '../src/ui/featureIcon';

test('featureLabel and iconFor guard undefined nodes during transient doc-shrinking commits (#3035)', () => {
  assert.equal(featureLabel(undefined as never, 2, []), 'Feature 3');
  assert.equal(iconFor(undefined), 'category');
});

test('all ribbon commands evaluate available() safely when doc shrinks via Derive Child or Freeze History while bodies still hold prior ref.node (#3035)', () => {
  const master = starterDoc();
  const initialEval = evaluateDoc(master, 0);
  assert.ok(initialEval.ok && initialEval.bodies.length > 0, 'starter doc must evaluate to at least 1 body');

  const outputKey = Object.keys(master.outputs)[0];
  const frozen = freezeHistoryToBaseFeature(master, outputKey);
  const derived = runDeriveFromMaster(master, {
    masterId: 'master_1',
    masterLabel: 'Bracket Master',
    mirror: 'yz',
    scale: 1.02,
    translateX: 0,
    includeParameters: true,
    insertIntoCurrent: false,
  });

  const selections: readonly Ctx['selection'][] = [
    { bodies: [], faces: [], edges: [], sketches: [], vertices: [] },
    { bodies: [0], faces: [], edges: [], sketches: [], vertices: [] },
    { bodies: [], faces: [{ body: 0, face: 0 }], edges: [], sketches: [], vertices: [] },
  ];

  for (const shrunkDoc of [frozen.doc, derived.doc]) {
    for (const selection of selections) {
      const staleCtx: Ctx = {
        doc: shrunkDoc,
        bodies: initialEval.bodies,
        selection,
        fresh: false,
      };

      for (const cmd of commands) {
        const avail = cmd.available(staleCtx);
        assert.equal(typeof avail.ok, 'boolean', `command ${cmd.id} available() must return { ok: boolean }`);
      }
    }
  }
});
