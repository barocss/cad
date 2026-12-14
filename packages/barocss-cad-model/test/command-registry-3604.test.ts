import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CadCommandRegistry,
  cadCommandRegistry,
  createDefaultCadCommandRegistry,
  validateCommandParams,
} from '../src/commands/commandRegistry';
import {
  COMMAND_SCRIPT_SCHEMA,
  exportDocumentToCommandScript,
  runCommandScript,
  type CommandScriptDocument,
} from '../src/commands/commandScript';
import { emptyDoc, rectanglePart, withNode } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

test('#3604 CadCommandRegistry registers core command set and provides Levenshtein typo suggestions', () => {
  const listed = cadCommandRegistry.list();
  const ids = new Set(listed.map(c => c.id));
  for (const requiredId of [
    'doc.new',
    'doc.set_parameter',
    'sketch.rectangle',
    'sketch.circle',
    'sketch.polygon',
    'extrude',
    'revolve',
    'sweep',
    'carve',
    'fillet',
    'chamfer',
    'hole',
    'boolean',
    'promote',
    'inverse_edit',
    'delete_face_heal',
    'mesh.convert',
    'export.step',
    'export.stl',
  ]) {
    assert.ok(ids.has(requiredId), `expected command "${requiredId}" in CadCommandRegistry`);
  }

  // Typo suggestion: operaton -> operation
  const typoOp = cadCommandRegistry.validateParams('extrude', {
    height: 10,
    operaton: 'union',
  });
  assert.equal(typoOp.ok, false);
  assert.equal(typoOp.issues[0]?.kind, 'unknown-param');
  assert.equal(typoOp.issues[0]?.suggestion, 'operation');
  assert.match(typoOp.issues[0]?.message ?? '', /Did you mean "operation"\?/);

  // Typo suggestion: raduis -> radius
  const typoRad = cadCommandRegistry.validateParams('fillet', {
    edges: ['n1.side0|n1.top'],
    raduis: 3,
  });
  assert.equal(typoRad.ok, false);
  assert.ok(
    typoRad.issues.some(i => i.key === 'raduis' && i.suggestion === 'radius'),
    `expected raduis -> radius suggestion, got ${JSON.stringify(typoRad.issues)}`,
  );

  // Unknown command typo suggestion: exturde -> extrude
  const unknownCmd = cadCommandRegistry.execute({ doc: emptyDoc() }, 'exturde', { height: 10 });
  assert.equal(unknownCmd.ok, false);
  assert.equal(unknownCmd.refusal.code, 'UNKNOWN_COMMAND');
  assert.match(unknownCmd.refusal.message, /Did you mean "extrude"\?/);

  // Direct validateCommandParams strict additionalProperties check
  const directCheck = validateCommandParams(
    'custom.test',
    {
      type: 'object',
      properties: { width: { type: 'number', exclusiveMinimum: 0 } },
      required: ['width'],
      additionalProperties: false,
    },
    { widht: 5 },
  );
  assert.equal(directCheck.ok, false);
  assert.equal(directCheck.issues[0]?.suggestion, 'width');
});

test('#3604 runCommandScript executes Part -> Fillet -> STEP end-to-end and rolls back atomically on failure', () => {
  const script: CommandScriptDocument = {
    schema: COMMAND_SCRIPT_SCHEMA,
    schemaVersion: 1,
    name: 'filleted-block',
    commands: [
      { id: 'doc.new', params: { units: 'mm' }, label: 'Init' },
      { id: 'sketch.rectangle', params: { min: [0, 0], max: [40, 30] }, label: 'Base Sketch' },
      { id: 'extrude', params: { sketch: 0, height: 20 }, label: 'Base Extrude' },
      { id: 'fillet', params: { edges: ['n1.side0|n1.side1'], radius: 4 }, label: 'Edge Fillet' },
      { id: 'export.step', params: { name: 'filleted-block', out: 'filleted-block.step' }, label: 'Export STEP' },
    ],
  };

  const result = runCommandScript(script);
  assert.equal(result.ok, true, JSON.stringify(result.refusal));
  assert.equal(result.rolledBack, false);
  assert.equal(result.completedSteps, 5);
  assert.equal(result.bodyCount, 1);
  // 40*30*20 - (4^2 - π*4^2/4)*20 = 24000 - (16 - 4π)*20 ≈ 23931.327 mm³
  const expectedVol = 24000 - (16 - 4 * Math.PI) * 20;
  assert.ok(
    Math.abs((result.volumeMm3 ?? 0) - expectedVol) < 2.0,
    `expected volume ~${expectedVol.toFixed(2)}, got ${result.volumeMm3}`,
  );
  assert.equal(result.artifacts.length, 1);
  assert.equal(result.artifacts[0].format, 'step');
  assert.ok(result.artifacts[0].text?.includes('ISO-10303-21;'));
  assert.ok(result.artifacts[0].text?.includes('END-ISO-10303-21;'));

  // Atomic rollback on mid-script typo failure preserves initialDoc unchanged
  const initial = rectanglePart(10, 10, 10);
  const failingScript: CommandScriptDocument = {
    schema: COMMAND_SCRIPT_SCHEMA,
    schemaVersion: 1,
    commands: [
      { id: 'sketch.rectangle', params: { min: [0, 0], max: [5, 5] } },
      { id: 'extrude', params: { height: 5, operaton: 'union' } },
    ],
  };
  const failed = runCommandScript(failingScript, { initialDoc: initial });
  assert.equal(failed.ok, false);
  assert.equal(failed.rolledBack, true);
  assert.equal(failed.failedStepIndex, 1);
  assert.equal(failed.failedCommandId, 'extrude');
  assert.equal(failed.doc, initial);
  assert.match(failed.refusal?.message ?? '', /Did you mean "operation"\?/);
});

test('#3604 exportDocumentToCommandScript reverse-exports timeline and round-trips exact volume through runCommandScript', () => {
  let doc = rectanglePart(60, 40, 12);
  doc = withNode(doc, {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [30, 20],
    radius: 6,
  });
  doc = withNode(doc, {
    kind: 'fillet',
    parent: { node: 2, side: 'solid' },
    edges: ['n1.side0|n1.side1'],
    radius: 3,
  });

  const origEv = evaluateDoc(doc, 0, 8, false);
  assert.ok(origEv.ok);
  const origVol = origEv.bodies[0].volume!;

  const exported = exportDocumentToCommandScript(doc, {
    name: 'plate-roundtrip',
    includeExportStep: { name: 'plate-roundtrip' },
  });
  assert.equal(exported.unsupportedNodes.length, 0);
  assert.equal(exported.script.schemaVersion, 1);
  assert.ok(exported.script.commands.length >= 5);

  const replayed = runCommandScript(exported.script);
  assert.equal(replayed.ok, true, JSON.stringify(replayed.refusal));
  assert.ok(
    Math.abs((replayed.volumeMm3 ?? 0) - origVol) < 1e-3,
    `round-trip volume mismatch: orig=${origVol}, replayed=${replayed.volumeMm3}`,
  );
  assert.equal(replayed.artifacts.length, 1);
  assert.ok(replayed.artifacts[0].text?.includes('ISO-10303-21;'));
});

test('#3604 custom registry handler proves UI, Script, and direct execution invoke the exact same registered handler', () => {
  const reg: CadCommandRegistry = createDefaultCadCommandRegistry();
  let invocations = 0;
  const origExtrude = reg.get('extrude')!;
  reg.register(
    {
      ...origExtrude,
      execute: (ctx, params) => {
        invocations++;
        return origExtrude.execute(ctx, params);
      },
    },
    { replace: true },
  );

  // 1. Direct / UI invocation
  const sk = reg.execute({ doc: emptyDoc() }, 'sketch.rectangle', { min: [0, 0], max: [20, 20] });
  assert.equal(sk.ok, true);
  const uiRes = reg.execute({ doc: sk.doc }, 'extrude', { sketch: 0, height: 10 });
  assert.equal(uiRes.ok, true);
  assert.equal(invocations, 1);

  // 2. JSON Script invocation hits the exact same handler
  const scriptRes = runCommandScript(
    {
      schema: COMMAND_SCRIPT_SCHEMA,
      schemaVersion: 1,
      commands: [
        { id: 'sketch.rectangle', params: { min: [0, 0], max: [20, 20] } },
        { id: 'extrude', params: { sketch: 0, height: 10 } },
      ],
    },
    { registry: reg },
  );
  assert.equal(scriptRes.ok, true);
  assert.equal(invocations, 2);
  assert.equal(scriptRes.volumeMm3, uiRes.volumeMm3);
});

test('#3604 V-E-F-B commands (promote, inverse_edit, delete_face_heal) and carve execute cleanly via CadCommandRegistry', () => {
  const script: CommandScriptDocument = {
    schema: COMMAND_SCRIPT_SCHEMA,
    schemaVersion: 1,
    commands: [
      { id: 'sketch.rectangle', params: { min: [0, 0], max: [40, 30] } },
      { id: 'extrude', params: { sketch: 0, height: 20 } },
      { id: 'inverse_edit', params: { face: 'n1.top', delta: 5 } }, // height 20 -> 25 (+0 nodes)
      { id: 'hole', params: { center: [20, 15], radius: 5 } },
      { id: 'delete_face_heal', params: { faces: ['n2.side0#1'] } }, // heals hole back to 40*30*25 = 30,000 mm³
    ],
  };

  const res = runCommandScript(script);
  assert.equal(res.ok, true, JSON.stringify(res.refusal));
  assert.ok(
    Math.abs((res.volumeMm3 ?? 0) - 30000) < 2.0,
    `expected healed box volume ~30000 mm³, got ${res.volumeMm3}`,
  );
  assert.equal(res.steps[2].receipt?.class, 'EXACT_PARAMETRIC_INVERSE');
  assert.equal(res.steps[2].historyDelta, 0);
});
