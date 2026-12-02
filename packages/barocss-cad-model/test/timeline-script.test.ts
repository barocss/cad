import test from 'node:test';
import assert from 'node:assert/strict';
import { withNode } from '../src/doc/graph';
import { emptyDoc, starterDoc, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart } from '../src/engine/evaluate';
import { dispatchTool, type ChatState } from '../src/chat/tools';
import {
  exportTimelineScript,
  replayTimelineScript,
  TIMELINE_SCRIPT_SCHEMA,
} from '../src/chat/timelineScript';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

function totalVolume(doc: StudioDoc): number {
  const ev = evaluateDoc(doc, 0, 8, false);
  assert.ok(ev.ok, ev.ok ? '' : JSON.stringify(ev.error));
  return ev.bodies.reduce((sum, b) => sum + (b.volume ?? 0), 0);
}

test('exportTimelineScript deterministically exports and replays parametric base part with sketches, features, parameters, and materials', async () => {
  // Build a parametric bracket from scratch using parameters + sketch + extrude + hole + fillet + material.
  let state: ChatState = { doc: emptyDoc(), bodies: [] };
  const steps: [string, Record<string, unknown>][] = [
    ['set_parameters', { add: { width: 80, depth: 50, thick: 12, holeR: 4 } }],
    [
      'add_features',
      {
        features: [
          {
            kind: 'sketch',
            profile: 'rectangle',
            min: [0, 0],
            max: [{ parameter: 'width' }, { parameter: 'depth' }],
          },
          { kind: 'extrude', sketch: 0, height: { parameter: 'thick' } },
          {
            kind: 'hole',
            parent: { node: 1, side: 'solid' },
            center: [40, 25],
            radius: { parameter: 'holeR' },
          },
          {
            kind: 'fillet',
            parent: { node: 2, side: 'solid' },
            edges: ['n1.side0|n1.top'],
            radius: 2,
          },
        ],
      },
    ],
    ['set_material', { material: 'al6061' }],
  ];
  for (const [tool, args] of steps) {
    const out = await dispatchTool(state, tool, args, evaluate);
    assert.ok(!out.isError, `${tool} failed: ${out.content}`);
    state = out.state;
  }

  // Determinism across repeated exports
  const expJson1 = exportTimelineScript(state.doc, { format: 'json' });
  const expJson2 = exportTimelineScript(state.doc, { format: 'json' });
  assert.equal(expJson1.script.schema, TIMELINE_SCRIPT_SCHEMA);
  assert.equal(expJson1.sha256, expJson2.sha256);
  assert.equal(expJson1.text, expJson2.text);
  assert.equal(expJson1.metadata.parameterCount, 4);
  assert.equal(expJson1.metadata.featureCount, 4);
  assert.equal(expJson1.metadata.sketchCount, 1);

  // Replay JSON from emptyDoc()
  const replayedJson = await replayTimelineScript(expJson1.text, evaluate);
  assert.deepEqual(replayedJson.doc.parameters, state.doc.parameters);
  assert.equal(replayedJson.doc.nodes.length, state.doc.nodes.length);
  assert.deepEqual(replayedJson.doc.bodies, state.doc.bodies);
  assert.ok(Math.abs(totalVolume(replayedJson.doc) - totalVolume(state.doc)) < 1e-4);

  // Replay JS (`barocss-cad-script-v1`) from emptyDoc()
  const expJs = exportTimelineScript(state.doc, { format: 'js' });
  assert.match(expJs.text, /barocss-cad-script-v1/);
  assert.match(expJs.text, /set_parameters\(/);
  assert.match(expJs.text, /set_material\(/);
  const replayedJs = await replayTimelineScript(expJs.text, evaluate);
  assert.deepEqual(replayedJs.doc.parameters, state.doc.parameters);
  assert.equal(replayedJs.doc.nodes.length, state.doc.nodes.length);
  assert.ok(Math.abs(totalVolume(replayedJs.doc) - totalVolume(state.doc)) < 1e-4);

  // CLI script format wraps replayable JSON deterministically
  const expCli = exportTimelineScript(state.doc, { format: 'cli', sourceFile: 'bracket.bcad', outDocPath: 'out.bcad' });
  assert.match(expCli.text, /^#!\/usr\/bin\/env bash/);
  assert.match(expCli.text, /barocss-cad run - -o "\$OUT_DOC"/);
});

test('exportTimelineScript collapses untouched command macros (box, cylinder) when verified and falls back cleanly on edited features', async () => {
  let state: ChatState = { doc: emptyDoc(), bodies: [] };
  const r1 = await dispatchTool(state, 'run_command', { command: 'box', values: { w: 40, d: 30, h: 10, x: 0, y: 0, z: 0 } }, evaluate);
  assert.ok(!r1.isError);
  state = r1.state;
  const r2 = await dispatchTool(state, 'run_command', { command: 'cylinder', values: { r: 8, h: 15, x: 60, y: 0, z: 0 } }, evaluate);
  assert.ok(!r2.isError);
  state = r2.state;

  const exported = exportTimelineScript(state.doc, { format: 'js' });
  assert.match(exported.text, /\bbox\(/);
  assert.match(exported.text, /\bcylinder\(/);

  const replayed = await replayTimelineScript(exported.text, evaluate);
  assert.equal(replayed.doc.nodes.length, state.doc.nodes.length);
  assert.ok(Math.abs(totalVolume(replayed.doc) - totalVolume(state.doc)) < 1e-4);

  // When preferCommands: false, emits raw feature nodes cleanly too
  const rawExp = exportTimelineScript(state.doc, { format: 'json', preferCommands: false });
  assert.ok(rawExp.script.steps.every(s => s.tool === 'add_features'));
  const rawReplay = await replayTimelineScript(rawExp.script, evaluate);
  assert.ok(Math.abs(totalVolume(rawReplay.doc) - totalVolume(state.doc)) < 1e-4);
});

test('exportTimelineScript handles non-contiguous feature IDs (after deletions) and full assembly graphs (parts, mates, locks, patterns, cuts, steps)', async () => {
  let state: ChatState = { doc: emptyDoc(), bodies: [] };
  // Build base plate, create and delete an extra node so feature IDs jump (`n0, n1` then `n3`)
  for (const [tool, args] of [
    ['run_command', { command: 'box', values: { w: 100, d: 80, h: 10, x: 0, y: 0, z: 0 } }],
    ['run_command', { command: 'box', values: { w: 10, d: 10, h: 10, x: 200, y: 0, z: 0 } }],
    ['delete_feature', { index: 3 }],
    ['add_features', { features: [{ kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], radius: 2 }] }],
    ['add_part', { name: 'Pin', position: [0, 0, 10], rotation: [0, 0, 0] }],
    ['add_part', { name: 'Stopper', position: [70, 50, 10], rotation: [0, 0, 0] }],
  ] as [string, Record<string, unknown>][]) {
    const out = await dispatchTool(state, tool, args, evaluate);
    assert.ok(!out.isError, `${tool} failed: ${out.content}`);
    state = out.state;
  }

  const p1 = state.doc.instances![0].id;
  const p2 = state.doc.instances![1].id;

  for (const [tool, args] of [
    ['set_parameters', { part: p1, add: { pinR: 6, pinH: 24 } }],
    ['add_features', {
      part: p1,
      features: [
        { kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'pinR' } },
        { kind: 'extrude', sketch: 0, height: { parameter: 'pinH' } },
      ],
    }],
    ['run_command', { part: p2, command: 'box', values: { w: 14, d: 14, h: 8, x: 0, y: 0, z: 0 } }],
    ['add_mate', { kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: p1, face: 'n1.bottom' } }],
    ['lock_part', { part: p2, to: 'base' }],
    ['pattern_part', { seed: p1, kind: 'linear', direction: [1, 0, 0], spacing: 25, count: 3 }],
    ['cut_parts', { profile: { kind: 'circle', radius: 3 }, at: [77, 57, 25], dir: [0, 0, -1], depth: 'through', parts: [p2], name: 'ThruBolt' }],
    ['add_assembly_step', { name: 'Install pins & stopper', parts: [p1, p2] }],
  ] as [string, Record<string, unknown>][]) {
    const out = await dispatchTool(state, tool, args, evaluate);
    assert.ok(!out.isError, `${tool} failed: ${out.content}`);
    state = out.state;
  }

  for (const fmt of ['json', 'js'] as const) {
    const exported = exportTimelineScript(state.doc, { format: fmt });
    const replayed = await replayTimelineScript(exported.text, evaluate);
    assert.equal(replayed.doc.nodes.length, state.doc.nodes.length);
    assert.equal(replayed.doc.instances?.length, state.doc.instances?.length);
    assert.equal(replayed.doc.mates?.length, state.doc.mates?.length);
    assert.equal(replayed.doc.instancePatterns?.length, state.doc.instancePatterns?.length);
    assert.equal(replayed.doc.assemblyCuts?.length, state.doc.assemblyCuts?.length);
    assert.equal(replayed.doc.assemblySteps?.length, state.doc.assemblySteps?.length);
    assert.deepEqual(replayed.doc.instances?.[0].doc.parameters, state.doc.instances?.[0].doc.parameters);
    assert.ok(Math.abs(totalVolume(replayed.doc) - totalVolume(state.doc)) < 1e-3);
  }

  // Starter doc smoke round-trip
  const starterExp = exportTimelineScript(starterDoc(), { format: 'js' });
  const starterRep = await replayTimelineScript(starterExp.text, evaluate);
  assert.ok(Math.abs(totalVolume(starterRep.doc) - totalVolume(starterDoc())) < 1e-3);
});

test('replayTimelineScript refuses malformed or invalid script inputs clearly', async () => {
  await assert.rejects(
    () => replayTimelineScript('{"schema":"wrong","version":1}', evaluate, { format: 'json' }),
    err => err instanceof Error && /expected schema/i.test(err.message),
  );
  await assert.rejects(
    () => replayTimelineScript(withNode(emptyDoc(), { kind: 'extrude', sketch: 0, height: 10 } as never) as never, evaluate),
    err => err instanceof Error && /invalid timeline script/i.test(err.message),
  );
});
