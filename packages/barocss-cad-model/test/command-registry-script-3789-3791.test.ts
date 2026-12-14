import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cadCommandRegistry,
  validateCommandParams,
} from '../src/commands/commandRegistry';
import {
  exportDocumentToCommandScript,
  runCommandScript,
} from '../src/commands/commandScript';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

test('#3789 resolvePlaneParam refuses invalid plane strings (with typo suggestions), malformed objects, non-finite coords, and zero/collinear vectors across all sketch.* commands', () => {
  const doc = emptyDoc();

  // 1. Typo string 'frontt' -> INVALID_PARAMS with suggestion 'front' on all 3 sketch commands
  const sketchCalls: ReadonlyArray<{ id: string; base: Record<string, unknown> }> = [
    { id: 'sketch.rectangle', base: { min: [0, 0], max: [20, 10] } },
    { id: 'sketch.circle', base: { center: [0, 0], radius: 10 } },
    { id: 'sketch.polygon', base: { points: [[0, 0], [20, 0], [10, 15]] } },
  ];

  for (const { id, base } of sketchCalls) {
    const badTypo = cadCommandRegistry.execute({ doc }, id, { ...base, plane: 'frontt' });
    assert.equal(badTypo.ok, false, `${id} must refuse plane="frontt"`);
    assert.equal(badTypo.refusal.code, 'INVALID_PARAMS');
    assert.equal(badTypo.doc, doc);
    assert.match(badTypo.refusal.message, /Did you mean "front"\?/);
    assert.equal(badTypo.refusal.details?.suggestion, 'front');

    const badRev = cadCommandRegistry.execute({ doc }, id, { ...base, plane: 'zx' });
    assert.equal(badRev.ok, false, `${id} must refuse plane="zx"`);
    assert.equal(badRev.refusal.code, 'INVALID_PARAMS');
    assert.match(badRev.refusal.message, /Did you mean "xz"\?/);
    assert.equal(badRev.refusal.details?.suggestion, 'xz');

    const badUnknown = cadCommandRegistry.execute({ doc }, id, { ...base, plane: 'completely_unknown_plane' });
    assert.equal(badUnknown.ok, false);
    assert.equal(badUnknown.refusal.code, 'INVALID_PARAMS');

    // Missing field in plane object
    const missingAxis = cadCommandRegistry.execute({ doc }, id, {
      ...base,
      plane: { origin: [0, 0, 0], normal: [0, 0, 1] },
    });
    assert.equal(missingAxis.ok, false);
    assert.equal(missingAxis.refusal.code, 'INVALID_PARAMS');

    // Non-finite coordinate in plane object
    const nanPlane = cadCommandRegistry.execute({ doc }, id, {
      ...base,
      plane: { origin: [0, Number.NaN, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    assert.equal(nanPlane.ok, false);
    assert.equal(nanPlane.refusal.code, 'INVALID_PARAMS');

    const strPlane = cadCommandRegistry.execute({ doc }, id, {
      ...base,
      plane: { origin: ['0', 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    assert.equal(strPlane.ok, false);
    assert.equal(strPlane.refusal.code, 'INVALID_PARAMS');

    // Zero normal vector
    const zeroNormal = cadCommandRegistry.execute({ doc }, id, {
      ...base,
      plane: { origin: [0, 0, 0], normal: [0, 0, 0], xAxis: [1, 0, 0] },
    });
    assert.equal(zeroNormal.ok, false);
    assert.equal(zeroNormal.refusal.code, 'INVALID_PARAMS');

    // Zero xAxis vector
    const zeroXAxis = cadCommandRegistry.execute({ doc }, id, {
      ...base,
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [0, 0, 0] },
    });
    assert.equal(zeroXAxis.ok, false);
    assert.equal(zeroXAxis.refusal.code, 'INVALID_PARAMS');

    // Collinear normal and xAxis
    const collinear = cadCommandRegistry.execute({ doc }, id, {
      ...base,
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [0, 0, 2] },
    });
    assert.equal(collinear.ok, false);
    assert.equal(collinear.refusal.code, 'INVALID_PARAMS');
  }

  // Valid named plane and explicit tilted plane still succeed
  const okNamed = cadCommandRegistry.execute({ doc }, 'sketch.rectangle', {
    min: [0, 0],
    max: [20, 10],
    plane: 'Front',
  });
  assert.equal(okNamed.ok, true);
  assert.deepEqual(
    (okNamed.doc.nodes[0] as { plane?: { normal: number[] } }).plane?.normal,
    [0, -1, 0],
  );

  const okTilted = cadCommandRegistry.execute({ doc }, 'sketch.circle', {
    center: [0, 0],
    radius: 8,
    plane: { origin: [10, -5, 3], normal: [-0.8, 0, 0.6], xAxis: [0.6, 0, 0.8] },
  });
  assert.equal(okTilted.ok, true);
  assert.deepEqual(
    (okTilted.doc.nodes[0] as { plane?: { origin: number[] } }).plane?.origin,
    [10, -5, 3],
  );
});

test('#3789 validateCommandParams strictly validates array items (types, finite numbers, integers, nested items)', () => {
  // Non-number in numeric array
  const badCenterStr = cadCommandRegistry.validateParams('sketch.circle', {
    center: ['bad', 0],
    radius: 5,
  });
  assert.equal(badCenterStr.ok, false);
  assert.ok(
    badCenterStr.issues.some(i => i.kind === 'type-mismatch' && i.key === 'center[0]'),
    `expected type-mismatch at center[0], got ${JSON.stringify(badCenterStr.issues)}`,
  );

  // NaN / Infinity in numeric array
  const badCenterNaN = cadCommandRegistry.validateParams('sketch.circle', {
    center: [Number.NaN, 0],
    radius: 5,
  });
  assert.equal(badCenterNaN.ok, false);
  assert.ok(badCenterNaN.issues.some(i => i.kind === 'type-mismatch' && i.key === 'center[0]'));

  const badRectInf = cadCommandRegistry.validateParams('sketch.rectangle', {
    min: [0, 0],
    max: [10, Number.POSITIVE_INFINITY],
  });
  assert.equal(badRectInf.ok, false);
  assert.ok(badRectInf.issues.some(i => i.kind === 'type-mismatch' && i.key === 'max[1]'));

  // Non-string in string[] edges
  const badEdges = cadCommandRegistry.validateParams('fillet', {
    edges: [123],
    radius: 2,
  });
  assert.equal(badEdges.ok, false);
  assert.ok(badEdges.issues.some(i => i.kind === 'type-mismatch' && i.key === 'edges[0]'));

  // Non-integer in integer[] viewSketches
  const badCarve = cadCommandRegistry.validateParams('carve', {
    viewSketches: [0, 1.5],
  });
  assert.equal(badCarve.ok, false);
  assert.ok(badCarve.issues.some(i => i.kind === 'type-mismatch' && i.key === 'viewSketches[1]'));

  // Non-array in sketch.polygon points
  const badPoly = cadCommandRegistry.validateParams('sketch.polygon', {
    points: [[0, 0], 'not-a-point', [10, 10]],
  });
  assert.equal(badPoly.ok, false);
  assert.ok(badPoly.issues.some(i => i.kind === 'type-mismatch' && i.key === 'points[1]'));

  // Nested array item validation (type + numeric bounds + enum)
  const nestedRes = validateCommandParams(
    'custom.nested',
    {
      type: 'object',
      properties: {
        matrix: {
          type: 'array',
          items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number', minimum: 0 } },
        },
        tags: {
          type: 'array',
          items: { type: 'string', enum: ['top', 'bottom'] },
        },
      },
      additionalProperties: false,
    },
    {
      matrix: [[1, -2], ['x', 3]],
      tags: ['topp'],
    },
  );
  assert.equal(nestedRes.ok, false);
  assert.ok(nestedRes.issues.some(i => i.kind === 'range-error' && i.key === 'matrix[0][1]'));
  assert.ok(nestedRes.issues.some(i => i.kind === 'type-mismatch' && i.key === 'matrix[1][0]'));
  assert.ok(nestedRes.issues.some(i => i.kind === 'enum-mismatch' && i.key === 'tags[0]' && i.suggestion === 'top'));
});

test('#3791 exportDocumentToCommandScript remaps featureId prefixes in fillet, chamfer, and delete-face after skipped suppressed nodes', () => {
  // Build timeline:
  //   0: suppressed sketch (n0 -> skipped!)
  //   1: active rectangle sketch (n1 -> remapped to n0)
  //   2: active extrude (n2 -> remapped to n1)
  //   3: active fillet on ['n2.side0|n2.side1'] -> must remap to ['n1.side0|n1.side1']
  //   4: active chamfer on ['n2.side2|n2.side3'] -> must remap to ['n1.side2|n1.side3']
  let doc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [10, 10],
    suppressed: true,
  });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [40, 30],
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 1,
    height: 20,
  });
  doc = withNode(doc, {
    kind: 'fillet',
    parent: { node: 2, side: 'solid' },
    edges: ['n2.side0|n2.side1'],
    radius: 4,
  });
  doc = withNode(doc, {
    kind: 'chamfer',
    parent: { node: 3, side: 'solid' },
    edges: ['n2.side2|n2.side3'],
    distance: 3,
  });

  const origEv = evaluateDoc(doc, 0, 8, false);
  assert.equal(origEv.ok, true, !origEv.ok ? JSON.stringify(origEv.error) : '');
  if (!origEv.ok) return;
  const origVol = origEv.bodies[0].volume!;

  const exported = exportDocumentToCommandScript(doc, { name: 'suppressed-fillet-chamfer' });
  const filletStep = exported.script.commands.find(c => c.id === 'fillet');
  const chamferStep = exported.script.commands.find(c => c.id === 'chamfer');
  assert.ok(filletStep && chamferStep);
  assert.equal(filletStep.params.targetNode, 1);
  assert.deepEqual(filletStep.params.edges, ['n1.side0|n1.side1']);
  assert.equal(chamferStep.params.targetNode, 2);
  assert.deepEqual(chamferStep.params.edges, ['n1.side2|n1.side3']);

  const replayed = runCommandScript(exported.script);
  assert.equal(replayed.ok, true, `round-trip failed: ${JSON.stringify(replayed.refusal)}`);
  assert.equal(replayed.bodyCount, 1);
  assert.ok(
    Math.abs((replayed.volumeMm3 ?? 0) - origVol) < 0.5,
    `replayed vol=${replayed.volumeMm3} vs orig=${origVol}`,
  );
});

test('#3791 exportDocumentToCommandScript remaps delete-face refs, custom feature IDs, and warns on skipped target refs', () => {
  // 0: suppressed sketch (n0 -> skipped)
  // 1: rectangle sketch (n1 -> n0)
  // 2: extrude with custom id 'base_plate' (n2 -> n1)
  // 3: hole (n3 -> n2)
  // 4: delete-face removing 'n3.side0' -> must remap to 'n2.side0' and heal back to full block volume 40*30*20 = 24000
  let doc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [5, 5],
    suppressed: true,
  });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [40, 30],
  });
  doc = withNode(doc, {
    kind: 'extrude',
    id: 'base_plate',
    sketch: 1,
    height: 20,
  });
  doc = withNode(doc, {
    kind: 'hole',
    parent: { node: 2, side: 'solid' },
    center: [20, 15],
    radius: 5,
  });
  doc = withNode(doc, {
    kind: 'delete-face',
    parent: { node: 3, side: 'solid' },
    faces: ['n3.side0'],
    expandCoaxial: true,
  });

  const exported = exportDocumentToCommandScript(doc);
  const delStep = exported.script.commands.find(c => c.id === 'delete_face_heal');
  assert.ok(delStep);
  assert.deepEqual(delStep.params.faces, ['n2.side0']);

  const replayed = runCommandScript(exported.script);
  assert.equal(replayed.ok, true, `delete-face round-trip failed: ${JSON.stringify(replayed.refusal)}`);
  assert.ok(Math.abs((replayed.volumeMm3 ?? 0) - 24000) < 1.0, `expected healed volume 24000, got ${replayed.volumeMm3}`);

  // Custom feature ID remapping on fillet + warning when referencing a skipped feature
  let customDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [5, 5],
    suppressed: true,
  });
  customDoc = withNode(customDoc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [30, 20],
  });
  customDoc = withNode(customDoc, {
    kind: 'extrude',
    id: 'my_block',
    sketch: 1,
    height: 15,
  });
  customDoc = withNode(customDoc, {
    kind: 'fillet',
    parent: { node: 2, side: 'solid' },
    edges: ['my_block.side0|my_block.side1'],
    radius: 3,
  });
  const customExported = exportDocumentToCommandScript(customDoc);
  const customFillet = customExported.script.commands.find(c => c.id === 'fillet');
  assert.deepEqual(customFillet?.params.edges, ['n1.side0|n1.side1']);
  const customReplay = runCommandScript(customExported.script);
  assert.equal(customReplay.ok, true, JSON.stringify(customReplay.refusal));

  // Unmapped / skipped feature ref records warning
  const badRefDoc = withNode(customDoc, {
    kind: 'delete-face',
    parent: { node: 3, side: 'solid' },
    faces: ['n0.top'],
  });
  const badExported = exportDocumentToCommandScript(badRefDoc);
  assert.ok(
    badExported.warnings.some(w => w.includes('n0.top') && w.includes('skipped')),
    `expected skipped-feature warning, got ${JSON.stringify(badExported.warnings)}`,
  );
});
