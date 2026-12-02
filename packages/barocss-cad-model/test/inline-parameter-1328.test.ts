import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyInlineParameterAssignment,
  applyInlineParameterBatch,
  dimFromExpression,
  evaluateDoc,
  evaluateInlineExpression,
  findParameterUsages,
  nextDimensionSymbol,
  parseInlineParameterInput,
  singleParameterOfDim,
} from '../src/engine';
import { readStudioDoc } from '../src/engine/migrate';
import { removeParameter, renameParameter } from '../src/engine/parameters';
import { editCommand } from '../src/app/editCommand';
import { editFields, type BindableField } from '../src/app/editFields';
import { profileOf } from '../src/sketch/loops';
import { outlineFields } from '../src/sketch/outlineFields';
import { resolveSketchDims, sketchShapes } from '../src/sketch/reopen';
import type { SketchNode, StudioDoc } from '../src/doc';

function makeBoxDoc(parameters: Record<string, number> = { width: 40 }, parameterExpressions?: Record<string, string>): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters,
    ...(parameterExpressions ? { parameterExpressions } : {}),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'width' }, 30], id: 'n0' },
      { kind: 'extrude', sketch: 0, height: 20, id: 'n1' },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
  };
}

test('#1328 parseInlineParameterInput parses assignments, unit conversions, and formulas', () => {
  const doc = makeBoxDoc({ width: 40 });
  const a1 = parseInlineParameterInput('wall = 3 mm', { doc, unitKind: 'linear' });
  assert.equal(a1.kind, 'assign');
  if (a1.kind === 'assign') {
    assert.equal(a1.name, 'wall');
    assert.equal(a1.value, 3);
    assert.equal(a1.expr, null);
    assert.equal(a1.isUpdate, false);
  }

  const a2 = parseInlineParameterInput('pitch = width / 4', { doc, unitKind: 'linear' });
  assert.equal(a2.kind, 'assign');
  if (a2.kind === 'assign') {
    assert.equal(a2.name, 'pitch');
    assert.equal(a2.value, 10);
    assert.equal(a2.expr, 'width / 4');
    assert.deepEqual(a2.references, ['width']);
  }

  const a3 = parseInlineParameterInput('=gap = 0.5 in', { doc, unitKind: 'linear' });
  assert.equal(a3.kind, 'assign');
  if (a3.kind === 'assign') {
    assert.equal(a3.name, 'gap');
    assert.ok(Math.abs(a3.value - 12.7) < 1e-9);
    assert.equal(a3.expr, null);
  }

  const e1 = parseInlineParameterInput('width * 0.5', { doc, unitKind: 'linear' });
  assert.equal(e1.kind, 'expr');
  if (e1.kind === 'expr') {
    assert.equal(e1.value, 20);
    assert.equal(e1.expr, 'width * 0.5');
    assert.deepEqual(e1.references, ['width']);
  }

  const n1 = parseInlineParameterInput('25 + 5', { doc, unitKind: 'linear' });
  assert.deepEqual(n1, { kind: 'number', value: 30 });
});

test('#1328 validates identifiers, reserved names, driven collisions, cycles, and unit compatibility', () => {
  const doc: StudioDoc = {
    ...makeBoxDoc({ width: 40, half: 20 }, { half: 'width / 2' }),
    drivenDimensions: {
      span_ref: { kind: 'edge-length', target: { body: { node: 1, side: 'solid' }, edge: 'e0' } },
    },
  };

  assert.equal(parseInlineParameterInput('1bad = 5', { doc, unitKind: 'linear' }).kind, 'error');
  const reserved = parseInlineParameterInput('pi = 3', { doc, unitKind: 'linear' });
  assert.equal(reserved.kind, 'error');
  if (reserved.kind === 'error') assert.equal(reserved.code, 'RESERVED_NAME');

  const unitKw = parseInlineParameterInput('mm = 2', { doc, unitKind: 'linear' });
  assert.equal(unitKw.kind, 'error');
  if (unitKw.kind === 'error') assert.equal(unitKw.code, 'RESERVED_NAME');

  const driven = parseInlineParameterInput('span_ref = 10', { doc, unitKind: 'linear' });
  assert.equal(driven.kind, 'error');
  if (driven.kind === 'error') assert.equal(driven.code, 'DRIVEN_COLLISION');

  const selfCycle = parseInlineParameterInput('width = width + 1', { doc, unitKind: 'linear' });
  assert.equal(selfCycle.kind, 'error');
  if (selfCycle.kind === 'error') assert.equal(selfCycle.code, 'PARAMETER_CYCLE');

  const indirectCycle = parseInlineParameterInput('width = half * 2', { doc, unitKind: 'linear' });
  assert.equal(indirectCycle.kind, 'error');
  if (indirectCycle.kind === 'error') assert.equal(indirectCycle.code, 'PARAMETER_CYCLE');

  const fieldSelfRef = parseInlineParameterInput('width * 2', {
    doc,
    unitKind: 'linear',
    targetParameterName: 'width',
  });
  assert.equal(fieldSelfRef.kind, 'error');
  if (fieldSelfRef.kind === 'error') assert.equal(fieldSelfRef.code, 'PARAMETER_CYCLE');

  const badAngleUnit = parseInlineParameterInput('tilt = 10 mm', { doc, unitKind: 'angle' });
  assert.equal(badAngleUnit.kind, 'error');
  if (badAngleUnit.kind === 'error') assert.equal(badAngleUnit.code, 'UNIT_MISMATCH');

  const badLinearUnit = parseInlineParameterInput('wall = 45 deg', { doc, unitKind: 'linear' });
  assert.equal(badLinearUnit.kind, 'error');
  if (badLinearUnit.kind === 'error') assert.equal(badLinearUnit.code, 'UNIT_MISMATCH');

  const badCrossUnitRef = parseInlineParameterInput('width + tilt', {
    doc: { ...doc, parameters: { ...doc.parameters, tilt: 30 } },
    unitKind: 'linear',
    refUnits: { width: 'linear', tilt: 'angle' },
  });
  assert.equal(badCrossUnitRef.kind, 'error');
  if (badCrossUnitRef.kind === 'error') assert.equal(badCrossUnitRef.code, 'UNIT_MISMATCH');

  const validAngle = parseInlineParameterInput('tilt = 0.5 rad', { doc, unitKind: 'angle' });
  assert.equal(validAngle.kind, 'assign');
  if (validAngle.kind === 'assign') {
    assert.ok(Math.abs(validAngle.value - (90 / Math.PI)) < 1e-9);
  }

  const divZero = evaluateInlineExpression('8 / 0', doc.parameters, { unitKind: 'linear' });
  assert.equal(divZero.ok, false);
});

test('#1328 applyInlineParameterBatch creates literal and derived params atomically and supports nextDimensionSymbol', () => {
  const base = makeBoxDoc({ d1: 10 });
  assert.equal(nextDimensionSymbol(base, ['d2']), 'd3');

  const next = applyInlineParameterBatch(base, [
    { name: 'd2', value: 25, expr: null },
    { name: 'boxW', value: 50, expr: 'd2 * 2' },
  ]);
  assert.equal(next.parameters.d2, 25);
  assert.equal(next.parameters.boxW, 50);
  assert.equal(next.parameterExpressions?.boxW, 'd2 * 2');
});

test('#1328 editFields bindExpr binds feature fields and readStudioDoc preserves sketch outline/slot expressions & Used by', async () => {
  const base = makeBoxDoc({ boxW: 60 });
  const batch = applyInlineParameterBatch(base, [{ name: 'halfH', value: 30, expr: 'boxW / 2' }]);
  const fields = editFields(batch.nodes, 1, batch.parameters);
  const heightField = fields.find(f => f.key === 'h') as BindableField | undefined;
  assert.ok(heightField?.bindExpr && heightField?.expr);
  const boundNodes = heightField.bindExpr(batch.nodes, 'boxW / 2');
  assert.ok(boundNodes);
  assert.equal(heightField.expr(boundNodes), 'boxW / 2');

  const docWithSketchExprs: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: { boxW: 60, halfH: 30 },
    parameterExpressions: { halfH: 'boxW / 2' },
    nodes: [
      {
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [60, 0] },
          { kind: 'line', start: [60, 30] },
          { kind: 'line', start: [0, 30] },
        ],
        outline: {
          points: [[0, 0], [60, 0], [60, 30], [0, 30]],
          bulges: [0, 0, 0, 0],
          lengths: { 0: 60, 1: 30 },
          hv: { h: [0, 2], v: [1, 3] },
          expressions: { len0: 'boxW', len1: 'boxW / 2' },
        },
        id: 'n0',
      },
      boundNodes[1],
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
  };

  // readStudioDoc roundtrip preserves outline.expressions cleanly
  const readRes = readStudioDoc(JSON.stringify(docWithSketchExprs));
  assert.ok('doc' in readRes, 'error' in readRes ? readRes.error : '');
  const roundtripped = readRes.doc;
  const sk0 = roundtripped.nodes[0] as Extract<SketchNode, { profile: 'loop' }>;
  assert.deepEqual(sk0.outline?.expressions, { len0: 'boxW', len1: 'boxW / 2' });

  // Used by reverse lookup sees outline.expressions and node bindings
  const usages = findParameterUsages(roundtripped, 'boxW');
  assert.ok(usages.readingParameters.includes('halfH'), `readingParameters=${JSON.stringify(usages.readingParameters)}`);
  assert.ok(usages.affectedNodeIndices.includes(0), `affectedNodeIndices=${JSON.stringify(usages.affectedNodeIndices)} direct=${JSON.stringify(usages.direct)}`);
  assert.ok(usages.affectedNodeIndices.includes(1), `affectedNodeIndices(1)=${JSON.stringify(usages.affectedNodeIndices)} node1=${JSON.stringify(roundtripped.nodes[1])}`);

  // Renaming and removing parameters rewrites and cleans outline.expressions
  const renamed = renameParameter(roundtripped, 'boxW', 'panelW');
  const skRenamed = renamed.nodes[0] as Extract<SketchNode, { profile: 'loop' }>;
  assert.deepEqual(skRenamed.outline?.expressions, { len0: 'panelW', len1: 'panelW / 2' });

  const resolvedSk = resolveSketchDims(skRenamed, renamed.parameters);
  assert.ok((await evaluateDoc({ ...renamed, nodes: [resolvedSk, renamed.nodes[1]] }, 1)).ok);

  const removed = removeParameter(renamed, 'panelW');
  const skRemoved = removed.nodes[0] as Extract<SketchNode, { profile: 'loop' }>;
  assert.equal(skRemoved.outline?.expressions, undefined);

  // Also test sketchShapes populates read-only dimHints on circle & slot expressions roundtrip
  const slotProfile = profileOf([{ kind: 'slot', a: [-20, 0], b: [20, 0], r: 10, expressions: { length: 'boxW', width: 'halfH' } }]);
  assert.ok('node' in slotProfile);
  const slotReopened = sketchShapes(slotProfile.node, roundtripped.parameters);
  assert.deepEqual(slotReopened.shape?.kind === 'slot' ? slotReopened.shape.expressions : null, { length: 'boxW', width: 'halfH' });

  const circleDoc: StudioDoc = {
    ...makeBoxDoc({ circR: 12 }),
    nodes: [
      { kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'circR', scale: 0.5 }, id: 'n0' },
      { kind: 'extrude', sketch: 0, height: 15, id: 'n1' },
    ],
  };
  const cShapes = sketchShapes(circleDoc.nodes[0] as SketchNode, circleDoc.parameters);
  assert.equal(cShapes.shape?.kind, 'circle');
  assert.deepEqual(cShapes.shape?.dimHints, { diameter: 'circR' });
  assert.equal(cShapes.shape?.expressions, undefined);
  assert.equal(singleParameterOfDim({ parameter: 'circR' }), 'circR');
  assert.deepEqual(dimFromExpression('circR'), { parameter: 'circR' });
  assert.deepEqual(dimFromExpression('circR / 2'), { expr: 'circR / 2' });
  assert.ok(outlineFields(docWithSketchExprs.nodes, 0, 'o', docWithSketchExprs.parameters).length > 0);
  assert.ok(editCommand(1, docWithSketchExprs.nodes, docWithSketchExprs));
});
