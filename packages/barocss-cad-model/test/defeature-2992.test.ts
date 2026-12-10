import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, editFields, type Ctx } from '../src/app.ts';
import { starterDoc, type StudioDoc } from '../src/doc.ts';
import { featureLabel } from '../src/doc/labels.ts';
import { evaluateDoc } from '../src/engine.ts';
import { readStudioDoc } from '../src/engine/migrate.ts';

test('Solid -> Modify -> Defeature removes small holes on Bracket-01, supports threshold edit & .bcad round-trip (#2992)', () => {
  const baseDoc = starterDoc();
  const baseEv = evaluateDoc(baseDoc, 0);
  assert.equal(baseEv.ok, true, baseEv.ok ? '' : baseEv.error.message);
  assert.equal(baseEv.bodies.length, 1);
  const baseMass = baseEv.bodies[0].mass ?? 0;
  assert.ok(baseMass > 40 && baseMass < 44, `expected Bracket-01 baseline mass ~43.2 g, got ${baseMass}`);

  const cmd = commands.find(c => c.id === 'defeature');
  assert.ok(cmd, 'defeature command must be registered');

  const ctx: Ctx = {
    doc: baseDoc,
    bodies: baseEv.bodies,
    selection: { faces: [], edges: [], bodies: [0] },
  };
  assert.equal(cmd.available(ctx).ok, true);

  // Default holeMaxDiameter=10 removes the Ø8 through-hole cleanly, restoring solid block mass (~44.23 g)
  const defaults = cmd.defaults(ctx);
  assert.equal(defaults.holeMaxDiameter, 10);

  const dfDoc = cmd.build(ctx, defaults);
  const dfIdx = dfDoc.nodes.length - 1;
  const dfNode = dfDoc.nodes[dfIdx];
  assert.equal(dfNode.kind, 'defeature');
  assert.match(featureLabel(dfNode, dfIdx, dfDoc.nodes), /Defeature \(Holes ≤10/);

  const dfEv = evaluateDoc(dfDoc, 1);
  assert.equal(dfEv.ok, true, dfEv.ok ? '' : dfEv.error.message);
  assert.equal(dfEv.bodies.length, 1);
  const dfMass = dfEv.bodies[0].mass ?? 0;
  assert.ok(dfMass > baseMass + 0.5, `expected defeatured mass (${dfMass}) > holed baseline (${baseMass})`);

  // .bcad save & reload round-trip
  const loaded = readStudioDoc(JSON.stringify(dfDoc));
  assert.ok('doc' in loaded, 'error' in loaded ? loaded.error : '');
  assert.equal(loaded.doc.nodes[dfIdx]?.kind, 'defeature');

  // History edit: lower holeMaxDiameter to 6 mm -> Ø8 hole is preserved, mass returns to baseline
  const fields = editFields(dfDoc.nodes, dfIdx, dfDoc.parameters);
  const holeField = fields.find(f => f.key === 'holeMaxDiameter' && f.kind === 'number');
  assert.ok(holeField && holeField.kind === 'number');
  const nextNodes = holeField.set(dfDoc.nodes, 6);
  const keepHoleDoc: StudioDoc = { ...dfDoc, nodes: nextNodes };
  assert.match(featureLabel(keepHoleDoc.nodes[dfIdx], dfIdx, keepHoleDoc.nodes), /Holes ≤6/);

  const keepHoleEv = evaluateDoc(keepHoleDoc, 2);
  assert.equal(keepHoleEv.ok, true, keepHoleEv.ok ? '' : keepHoleEv.error.message);
  const keepHoleMass = keepHoleEv.bodies[0].mass ?? 0;
  assert.ok(Math.abs(keepHoleMass - baseMass) < 0.05, `expected mass (${keepHoleMass}) to match holed baseline (${baseMass}) when holeMaxDiameter=6 < 8`);
});
