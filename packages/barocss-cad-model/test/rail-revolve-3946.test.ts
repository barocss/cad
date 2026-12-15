import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { createDefaultCadCommandRegistry } from '../src/commands/commandRegistry';
import { exportDocumentToCommandScript, runCommandScript } from '../src/commands/commandScript';
import { featureLabel } from '../src/doc/labels';
import { parentsOf } from '../src/doc/graph';
import { emptyDoc } from '../src/engine/doc';
import type { StudioDoc } from '../src/doc/types';
import { partSnapshot } from '../src/engine/part';
import { RailRevolveNodeSchema } from '../src/schema/nodes';

test('#3946 cad-model rail-revolve node supports schema, labels, graph deps, parametric rebuild, and command script round-trip', () => {
  // 1. Zod schema validation
  const parsed = RailRevolveNodeSchema.parse({
    kind: 'rail-revolve',
    version: 1,
    profile: 0,
    rail: 1,
    axis: { origin: [0, 0], direction: 'y' },
    scaleMode: 'radial-proportional',
    capEnds: true,
    solid: true,
  });
  assert.equal(parsed.kind, 'rail-revolve');
  assert.throws(() => RailRevolveNodeSchema.parse({
    kind: 'rail-revolve',
    profile: 0,
    rail: 1,
    scaleMode: 'bogus',
  }));

  // 2. Labels & graph dependencies
  assert.equal(featureLabel({ kind: 'rail-revolve', profile: 0, rail: 1 }), 'Rail revolve');
  assert.equal(featureLabel({ kind: 'rail-revolve', profile: 0, rail: 1, scaleMode: 'rigid-offset', solid: false }), 'Rail revolve · rigid · surface');
  assert.deepEqual(parentsOf({ kind: 'rail-revolve', profile: 0, rail: 1 }), [0, 1]);

  // 3. End-to-end parametric StudioDoc rebuild + downstream shell
  const makeDoc = (h: number, halfW: number): StudioDoc => ({
    ...emptyDoc(),
    parameters: { h, halfW },
    nodes: [
      {
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'polygon',
        closed: false,
        points: [[{ parameter: 'halfW' }, 0], [12, { parameter: 'h' }]],
      },
      {
        kind: 'sketch',
        profile: 'rectangle',
        min: [{ expr: '-halfW' }, { expr: '-halfW' }],
        max: [{ parameter: 'halfW' }, { parameter: 'halfW' }],
      },
      {
        kind: 'rail-revolve',
        version: 1,
        profile: 0,
        rail: 1,
        axis: { origin: [0, 0], direction: 'y' },
        scaleMode: 'radial-proportional',
        capEnds: true,
        solid: true,
      },
    ],
  });

  const snap1 = partSnapshot(makeDoc(30, 20));
  assert.equal(snap1.outputs.length, 1);
  assert.equal(checkBrep(snap1.outputs[0].brep, { strict: true }).valid, true);
  // Square frustum: 40x40 base, 24x24 top, H=30 -> V = 31360
  const vol1 = brepMassProperties(snap1.outputs[0].brep, 1).volume;
  assert.ok(Math.abs(vol1 - 31360) < 1e-2, `expected 31360, got ${vol1}`);

  // Parameter update h: 30 -> 45 updates volume parametrically (exact 1.5x = 47040)
  const snap2 = partSnapshot(makeDoc(45, 20));
  assert.equal(checkBrep(snap2.outputs[0].brep, { strict: true }).valid, true);
  const vol2 = brepMassProperties(snap2.outputs[0].brep, 1).volume;
  assert.ok(Math.abs(vol2 - 47040) < 1e-2, `expected 47040, got ${vol2}`);

  // 4. Command registry execution + exportDocumentToCommandScript -> runCommandScript round-trip
  const reg = createDefaultCadCommandRegistry();
  assert.ok(reg.get('rail_revolve'), 'rail_revolve command must be registered');

  const badExec = reg.execute({ doc: emptyDoc() }, 'rail_revolve', { profile: 0, rail: 1 });
  assert.equal(badExec.ok, false);
  assert.equal(badExec.refusal?.code, 'NO_SKETCH');

  const exported = exportDocumentToCommandScript({
    ...emptyDoc(),
    parameters: { h: 30, halfW: 20 },
    nodes: [
      {
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'polygon',
        points: [[0, 0], [{ parameter: 'halfW' }, 0], [12, { parameter: 'h' }], [0, { parameter: 'h' }]],
      },
      {
        kind: 'sketch',
        profile: 'rectangle',
        min: [{ expr: '-halfW' }, { expr: '-halfW' }],
        max: [{ parameter: 'halfW' }, { parameter: 'halfW' }],
      },
      {
        kind: 'rail-revolve',
        version: 1,
        profile: 0,
        rail: 1,
        axis: { origin: [0, 0], direction: 'y' },
        scaleMode: 'radial-proportional',
        capEnds: true,
        solid: true,
      },
    ],
  });
  assert.equal(exported.unsupportedNodes.length, 0);
  assert.ok(exported.script.commands.some(c => c.id === 'rail_revolve'));

  const replayed = runCommandScript(exported.script, { registry: reg });
  assert.equal(replayed.ok, true, `replay failed: ${JSON.stringify(replayed.steps)}`);
  const replayedSnap = partSnapshot(replayed.doc);
  const replayedVol = brepMassProperties(replayedSnap.outputs[0].brep, 1).volume;
  assert.ok(Math.abs(replayedVol - 31360) < 1e-2, `replayed volume ${replayedVol} vs 31360`);
});
