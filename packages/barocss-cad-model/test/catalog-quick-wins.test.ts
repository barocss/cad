import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { FilletNodeSchema } from '../src/schema/nodes';
import { checkNode } from '../src/chat/features';
import { circularPatternOverlapDiagnostic } from '../src/engine/circularPatternSpan';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { encodeStudioFile, decodeStudioFile } from '../src/engine/container';
import { readStudioDoc } from '../src/engine/migrate';
import { rectanglePart, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';

test('Fillet AST union accepts radii-only, constant radius, and legacy radius+radii, while rejecting neither', async () => {
  const base = rectanglePart(40, 28, 20);
  const edge = 'n1.side0|n1.top';
  const stations: [{ at: [number, number, number]; radius: number }, { at: [number, number, number]; radius: number }] = [
    { at: [0, 0, 20], radius: 1.5 },
    { at: [40, 0, 20], radius: 5.5 },
  ];

  // 1) Radii-only variable fillet (no redundant radius field)
  const radiiOnly: ModelNode = { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [edge], radii: stations };
  assert.equal(FilletNodeSchema.safeParse(radiiOnly).success, true);
  assert.equal(checkNode(radiiOnly, base.nodes, base.parameters), null);

  const docRadiiOnly: StudioDoc = withNode(base, radiiOnly);
  const evalRadiiOnly = evaluateDoc(docRadiiOnly, 1);
  assert.ok(evalRadiiOnly.ok, evalRadiiOnly.ok ? '' : evalRadiiOnly.error.detail);
  const [{ brep }] = partBreps(docRadiiOnly);
  assert.equal(checkBrep(brep, { strict: true }).valid, true);

  // Save / fresh Open round-trip preserves radii-only fillet
  const decoded = await decodeStudioFile(encodeStudioFile(docRadiiOnly));
  const reopened = readStudioDoc(decoded.text);
  assert.ok('doc' in reopened);
  const evalReopened = evaluateDoc(reopened.doc, 2);
  assert.ok(evalReopened.ok);
  assert.equal(evalReopened.bodies[0].volume, evalRadiiOnly.bodies[0].volume);

  // 2) Legacy saved fillet with both radius and radii still validates & evaluates cleanly
  const legacyBoth: ModelNode = { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [edge], radius: 1.5, radii: stations };
  assert.equal(FilletNodeSchema.safeParse(legacyBoth).success, true);
  assert.equal(checkNode(legacyBoth, base.nodes, base.parameters), null);
  const evalLegacy = evaluateDoc(withNode(base, legacyBoth), 3);
  assert.ok(evalLegacy.ok);
  assert.equal(evalLegacy.bodies[0].volume, evalRadiiOnly.bodies[0].volume);

  // 3) Neither radius nor radii is refused by both schema and checkNode
  const neither = { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [edge] };
  assert.equal(FilletNodeSchema.safeParse(neither).success, false);
  assert.match(checkNode(neither as unknown as ModelNode, base.nodes, base.parameters) ?? '', /radius.*radii/i);
});

test('circular-pattern step angle multiple of 360° emits explicit overlap diagnostic without breaking load', async () => {
  const base = rectanglePart(10, 12, 14);
  const overlapping: StudioDoc = withNode(base, {
    kind: 'circular-pattern',
    parent: { node: 1, side: 'solid' },
    axis: 'z',
    angle: 360,
    count: 8,
    pivot: [0, -20, 0],
  });

  const diag = circularPatternOverlapDiagnostic({ kind: 'circular-pattern', angle: 360, count: 8 });
  assert.ok(diag);
  assert.equal(diag.code, 'CIRCULAR_PATTERN_STEP_OVERLAP');
  assert.equal(diag.suggestedStep, 45);
  assert.equal(diag.warning, true);
  assert.match(diag.text, /multiple of 360°/);
  assert.match(diag.text, /45°/);

  // Negative & higher multiples also detected; valid steps and count=1 return null
  assert.equal(circularPatternOverlapDiagnostic({ kind: 'circular-pattern', angle: -360, count: 4 })?.suggestedStep, 90);
  assert.equal(circularPatternOverlapDiagnostic({ kind: 'circular-pattern', angle: 720, count: 3 })?.suggestedStep, 120);
  assert.equal(circularPatternOverlapDiagnostic({ kind: 'circular-pattern', angle: 45, count: 8 }), null);
  assert.equal(circularPatternOverlapDiagnostic({ kind: 'circular-pattern', angle: 360, count: 1 }), null);

  // Document still evaluates and surfaces the warning in BodyResult.notes
  const evaluated = evaluateDoc(overlapping, 4);
  assert.ok(evaluated.ok, evaluated.ok ? '' : evaluated.error.detail);
  const warningNote = evaluated.bodies[0].notes?.find(n => n.warning && /multiple of 360°/.test(n.text));
  assert.ok(warningNote, 'overlapping circular pattern body must carry explicit warning note');

  // Non-overlapping circular pattern carries no overlap warning
  const spaced = withNode(base, {
    kind: 'circular-pattern',
    parent: { node: 1, side: 'solid' },
    axis: 'z',
    angle: 45,
    count: 8,
    pivot: [0, -20, 0],
  });
  const evalSpaced = evaluateDoc(spaced, 5);
  assert.ok(evalSpaced.ok);
  assert.equal(evalSpaced.bodies[0].notes?.some(n => /multiple of 360°/.test(n.text)) ?? false, false);

  // Save/reopen round-trip preserves the existing saved document cleanly
  const decoded = await decodeStudioFile(encodeStudioFile(overlapping));
  const reopened = readStudioDoc(decoded.text);
  assert.ok('doc' in reopened);
  const evalReopened = evaluateDoc(reopened.doc, 6);
  assert.ok(evalReopened.ok);
  assert.ok(evalReopened.bodies[0].notes?.some(n => n.warning && /multiple of 360°/.test(n.text)));
});
