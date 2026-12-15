import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { createDefaultCadCommandRegistry } from '../src/commands/commandRegistry';
import { exportDocumentToCommandScript, runCommandScript } from '../src/commands/commandScript';
import { deleteFeature } from '../src/chat/features';
import { featureLabel } from '../src/doc/labels';
import { parentsOf, withNode } from '../src/doc/graph';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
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

test('#3995: rail_revolve rejects non-numeric/non-finite/zero axis vectors and commandScript skips unmapped profile/rail or non-finite dims', () => {
  const reg = createDefaultCadCommandRegistry();
  const baseDoc = {
    version: 1 as const,
    parameters: {},
    nodes: [
      {
        kind: 'sketch' as const,
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'rectangle' as const,
        min: [10, 0] as [number, number],
        max: [18, 20] as [number, number],
      },
      {
        kind: 'sketch' as const,
        profile: 'rectangle' as const,
        min: [-14, -14] as [number, number],
        max: [14, 14] as [number, number],
      },
    ],
  };

  const invalidAxes: unknown[] = [
    { origin: [null, 0], direction: 'y' },
    { origin: ['', 0], direction: 'y' },
    { origin: [false, 0], direction: 'y' },
    { origin: [Number.NaN, 0], direction: 'y' },
    { origin: [0, Number.POSITIVE_INFINITY], direction: 'y' },
    { origin: [0, 0], direction: [0, 0] },
    { origin: ['', 0, 0], direction: [0, 1, 0] },
    { origin: [0, 0, 0], direction: [0, 1, null] },
    { origin: [0, 0, 0], direction: [0, 1, Number.NaN] },
    { origin: [0, 0, 0], direction: [0, 0, Number.POSITIVE_INFINITY] },
    { origin: [0, 0, 0], direction: [0, 0, 0] },
  ];

  for (const axis of invalidAxes) {
    const res = reg.execute(
      { doc: baseDoc },
      'rail_revolve',
      { profile: 0, rail: 1, axis },
    );
    assert.equal(res.ok, false, `expected VALUE refusal for axis=${JSON.stringify(axis)}`);
    assert.equal(res.refusal?.code, 'VALUE', `expected VALUE refusal code for axis=${JSON.stringify(axis)}`);
  }

  const badTypeAxisRes = reg.execute(
    { doc: baseDoc },
    'rail_revolve',
    { profile: 0, rail: 1, axis: 'invalid-axis' },
  );
  assert.equal(badTypeAxisRes.ok, false);
  assert.equal(badTypeAxisRes.refusal?.code, 'INVALID_PARAMS');

  // Unmapped / skipped profile or rail sketch must NOT emit a dangling rail_revolve command
  const skippedProfileExport = exportDocumentToCommandScript({
    version: 1,
    parameters: {},
    nodes: [
      {
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [10, 0],
        max: [18, 20],
        suppressed: true,
      },
      {
        kind: 'sketch',
        profile: 'rectangle',
        min: [-14, -14],
        max: [14, 14],
      },
      {
        kind: 'rail-revolve',
        version: 1,
        profile: 0,
        rail: 1,
        axis: { origin: [0, 0], direction: 'y' },
      },
    ],
  });
  assert.equal(
    skippedProfileExport.script.commands.some(c => c.id === 'rail_revolve'),
    false,
    'rail-revolve referencing suppressed/unmapped profile must be skipped',
  );
  assert.ok(skippedProfileExport.unsupportedNodes.length >= 1);
  assert.ok(skippedProfileExport.warnings.some(w => w.includes('rail-revolve')));

  // Non-finite resolved axis origin or referenceRadius must also skip safely
  const nonFiniteDimExport = exportDocumentToCommandScript({
    version: 1,
    parameters: { badR: Number.NaN },
    nodes: [
      {
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [10, 0],
        max: [18, 20],
      },
      {
        kind: 'sketch',
        profile: 'rectangle',
        min: [-14, -14],
        max: [14, 14],
      },
      {
        kind: 'rail-revolve',
        version: 1,
        profile: 0,
        rail: 1,
        axis: { origin: [{ parameter: 'badR' }, 0], direction: 'y' },
      },
      {
        kind: 'rail-revolve',
        version: 1,
        profile: 0,
        rail: 1,
        referenceRadius: { parameter: 'badR' },
      },
    ],
  });
  assert.equal(
    nonFiniteDimExport.script.commands.some(c => c.id === 'rail_revolve'),
    false,
    'rail-revolve with non-finite axis or referenceRadius must be skipped',
  );
  assert.equal(nonFiniteDimExport.unsupportedNodes.length, 2);
});

test('#4082: deleteFeature preceding rail-revolve remaps profile & rail indices and evaluates strictly', () => {
  let doc: StudioDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [100, 100], max: [110, 110] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 5 });
  doc = withNode(doc, {
    kind: 'sketch',
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    profile: 'rectangle',
    min: [10, 0],
    max: [18, 20],
  });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-14, -14],
    max: [14, 14],
  });
  doc = withNode(doc, {
    kind: 'rail-revolve',
    version: 1,
    profile: 2,
    rail: 3,
    axis: { origin: [0, 0], direction: 'y' },
  });

  const del = deleteFeature(doc, 1);
  assert.ok('doc' in del, 'error' in del ? del.error : '');
  const nextDoc = del.doc;
  assert.equal(nextDoc.nodes.length, 3);
  const rr = nextDoc.nodes[2];
  assert.equal(rr.kind, 'rail-revolve');
  assert.equal(rr.profile, 0, 'profile index must remap from 2 -> 0 after deleting nodes 0..1');
  assert.equal(rr.rail, 1, 'rail index must remap from 3 -> 1 after deleting nodes 0..1');

  const evalRes = evaluateDoc(nextDoc, 2);
  assert.equal(evalRes.ok, true, evalRes.ok ? '' : evalRes.error.detail);
  const breps = partBreps(nextDoc);
  assert.equal(breps.length, 1);
  assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
  assert.ok(brepMassProperties(breps[0].brep, 1).volume > 1000);
});
