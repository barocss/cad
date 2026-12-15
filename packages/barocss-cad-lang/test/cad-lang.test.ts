import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { emptyDoc, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, snapshotOf } from '@barocss/cad-model/engine';
import {
  CODECAD_CORE_DOC_FIELDS,
  CODECAD_DEFAULT_UNIT,
  CODECAD_FILE_EXTENSION,
  CODECAD_FORMAT_SPEC,
  CODECAD_FORMAT_VERSION,
  CODECAD_MEDIA_TYPE,
  CodeCadSyntaxError,
  FALLBACK_BOUNDARY_KINDS,
  FIRST_CLASS_BUILDERS,
  MAX_LCS_DIFF_CELLS,
  SUPPORTED_CODECAD_UNITS,
  SUPPORTED_CODECAD_VERSIONS,
  codeCadToStudioDoc,
  diffCodeCadDocs,
  extractDocumentMetadata,
  formatCodeCadHeader,
  listDocumentMetadataFields,
  parseCodeCadHeader,
  studioDocToCodeCad,
} from '../src/index.js';

const PKG_ROOT = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(PKG_ROOT, '..', '..');

interface BuilderRoundTripRow {
  readonly callee: string;
  readonly expectedKind: string;
  readonly targetIndex: number;
  readonly source: string;
  readonly assertNode?: (node: Record<string, unknown>) => void;
}

/**
 * Table-driven exhaustive round-trip matrix covering ALL 27 first-class v1 builders.
 * Adding a new first-class builder only requires appending one row here.
 */
const FIRST_CLASS_BUILDER_ROUNDTRIP_ROWS: readonly BuilderRoundTripRow[] = [
  {
    callee: 'sketch.rectangle',
    expectedKind: 'sketch',
    targetIndex: 0,
    source: 'const sk = sketch.rectangle({ min: [0, 0], max: [40, 20] })\nexport out = sk\n',
    assertNode: n => assert.equal(n.profile, 'rectangle'),
  },
  {
    callee: 'sketch.circle',
    expectedKind: 'sketch',
    targetIndex: 0,
    source: 'const sk = sketch.circle({ center: [10, 15], radius: 8 })\nexport out = sk\n',
    assertNode: n => { assert.equal(n.profile, 'circle'); assert.equal(n.radius, 8); },
  },
  {
    callee: 'sketch.polygon',
    expectedKind: 'sketch',
    targetIndex: 0,
    source: 'const sk = sketch.polygon({ points: [[0, 0], [30, 0], [15, 25]] })\nexport out = sk\n',
    assertNode: n => assert.equal(n.profile, 'polygon'),
  },
  {
    callee: 'sketch.loop',
    expectedKind: 'sketch',
    targetIndex: 0,
    source: 'const sk = sketch.loop({ segments: [{ kind: "line", a: [0, 0], b: [20, 0] }, { kind: "arc", a: [20, 0], b: [0, 0], bulge: 1 }] })\nexport out = sk\n',
    assertNode: n => { assert.equal(n.profile, 'loop'); assert.equal((n.segments as unknown[]).length, 2); },
  },
  {
    callee: 'extrude',
    expectedKind: 'extrude',
    targetIndex: 1,
    source: 'const sk = sketch.rectangle({ min: [0, 0], max: [20, 20] })\nconst b = extrude(sk, { height: 12 })\nexport out = b\n',
    assertNode: n => { assert.equal(n.sketch, 0); assert.equal(n.height, 12); },
  },
  {
    callee: 'revolve',
    expectedKind: 'revolve',
    targetIndex: 1,
    source: 'const sk = sketch.polygon({ points: [[5, 0], [15, 0], [15, 20], [5, 20]] })\nconst b = revolve(sk, { axis: "y", origin: [0, 0], angle: 360 })\nexport out = b\n',
    assertNode: n => { assert.equal(n.sketch, 0); assert.equal(n.axis, 'y'); assert.equal(n.angle, 360); },
  },
  {
    callee: 'loft',
    expectedKind: 'loft',
    targetIndex: 0,
    source: 'const l = loft({ sections: [{ kind: "rectangle", z: 0, min: [0, 0], max: [20, 20] }, { kind: "rectangle", z: 30, min: [5, 5], max: [15, 15] }], smooth: true })\nexport out = l\n',
    assertNode: n => { assert.equal(n.smooth, true); assert.equal((n.sections as unknown[]).length, 2); },
  },
  {
    callee: 'sweep',
    expectedKind: 'sweep',
    targetIndex: 1,
    source: 'const sk = sketch.circle({ center: [0, 0], radius: 4 })\nconst sw = sweep(sk, { path: [{ kind: "straight", length: 25 }, { kind: "bend", radius: 10, angle: 90, toward: "x" }] })\nexport out = sw\n',
    assertNode: n => { assert.equal(n.sketch, 0); assert.equal((n.path as unknown[]).length, 2); },
  },
  {
    callee: 'hole',
    expectedKind: 'hole',
    targetIndex: 2,
    source: 'const sk = sketch.rectangle({ min: [0, 0], max: [40, 40] })\nconst b = extrude(sk, { height: 10 })\nconst h = hole(b, { center: [20, 20], radius: 4 })\nexport out = h\n',
    assertNode: n => { assert.deepEqual(n.parent, { node: 1, side: 'solid' }); assert.equal(n.radius, 4); },
  },
  {
    callee: 'fillet',
    expectedKind: 'fillet',
    targetIndex: 2,
    source: 'const sk = sketch.rectangle({ min: [0, 0], max: [40, 40] })\nconst b = extrude(sk, { height: 10 })\nconst f = fillet(b, { edges: ["n1.side0|n1.top"], radius: 2 })\nexport out = f\n',
    assertNode: n => { assert.deepEqual(n.edges, ['n1.side0|n1.top']); assert.equal(n.radius, 2); },
  },
  {
    callee: 'chamfer',
    expectedKind: 'chamfer',
    targetIndex: 2,
    source: 'const sk = sketch.rectangle({ min: [0, 0], max: [40, 40] })\nconst b = extrude(sk, { height: 10 })\nconst c = chamfer(b, { edges: ["n1.side0|n1.side1"], distance: 1.5 })\nexport out = c\n',
    assertNode: n => { assert.deepEqual(n.edges, ['n1.side0|n1.side1']); assert.equal(n.distance, 1.5); },
  },
  {
    callee: 'shell',
    expectedKind: 'shell',
    targetIndex: 2,
    source: 'const sk = sketch.rectangle({ min: [0, 0], max: [40, 40] })\nconst b = extrude(sk, { height: 20 })\nconst sh = shell(b, { thickness: 2, open: ["n1.top"] })\nexport out = sh\n',
    assertNode: n => { assert.equal(n.thickness, 2); assert.deepEqual(n.open, ['n1.top']); },
  },
  {
    callee: 'draft',
    expectedKind: 'draft',
    targetIndex: 2,
    source: 'const sk = sketch.rectangle({ min: [0, 0], max: [40, 40] })\nconst b = extrude(sk, { height: 20 })\nconst dr = draft(b, { faces: ["n1.side0"], angle: 5, pull: "z" })\nexport out = dr\n',
    assertNode: n => { assert.equal(n.angle, 5); assert.equal(n.pull, 'z'); },
  },
  {
    callee: 'rib',
    expectedKind: 'rib',
    targetIndex: 2,
    source: 'const sk = sketch.rectangle({ min: [0, 0], max: [60, 40] })\nconst b = extrude(sk, { height: 10 })\nconst r = rib(b, { min: [28, 5, 10], max: [32, 35, 22] })\nexport out = r\n',
    assertNode: n => { assert.deepEqual(n.min, [28, 5, 10]); assert.deepEqual(n.max, [32, 35, 22]); },
  },
  {
    callee: 'split',
    expectedKind: 'split',
    targetIndex: 2,
    source: 'const sk = sketch.rectangle({ min: [0, 0], max: [40, 20] })\nconst b = extrude(sk, { height: 20 })\nconst sp = split(b, { at: 10, axis: "z", outputSide: "positive" })\nexport out = sp.positive\n',
    assertNode: n => { assert.equal(n.at, 10); assert.equal(n.axis, 'z'); assert.equal(n.outputSide, 'positive'); },
  },
  {
    callee: 'pattern.linear',
    expectedKind: 'linear-pattern',
    targetIndex: 2,
    source: 'const sk = sketch.circle({ center: [5, 5], radius: 3 })\nconst pin = extrude(sk, { height: 12 })\nconst row = pattern.linear(pin, { axis: "x", spacing: 15, count: 4 })\nexport out = row\n',
    assertNode: n => { assert.equal(n.axis, 'x'); assert.equal(n.spacing, 15); assert.equal(n.count, 4); },
  },
  {
    callee: 'pattern.circular',
    expectedKind: 'circular-pattern',
    targetIndex: 2,
    source: 'const sk = sketch.circle({ center: [20, 0], radius: 3 })\nconst pin = extrude(sk, { height: 12 })\nconst ring = pattern.circular(pin, { axis: "z", angle: 60, count: 6, pivot: [0, 0, 0] })\nexport out = ring\n',
    assertNode: n => { assert.equal(n.axis, 'z'); assert.equal(n.angle, 60); assert.equal(n.count, 6); },
  },
  {
    callee: 'boolean.union',
    expectedKind: 'union',
    targetIndex: 4,
    source: 'const s1 = sketch.rectangle({ min: [0, 0], max: [20, 20] })\nconst b1 = extrude(s1, { height: 10 })\nconst s2 = sketch.rectangle({ min: [10, 0], max: [30, 20] })\nconst b2 = extrude(s2, { height: 10 })\nconst u = boolean.union(b1, b2)\nexport out = u\n',
    assertNode: n => { assert.deepEqual(n.left, { node: 1, side: 'solid' }); assert.deepEqual(n.right, { node: 3, side: 'solid' }); },
  },
  {
    callee: 'boolean.intersect',
    expectedKind: 'intersect',
    targetIndex: 4,
    source: 'const s1 = sketch.rectangle({ min: [0, 0], max: [20, 20] })\nconst b1 = extrude(s1, { height: 10 })\nconst s2 = sketch.rectangle({ min: [10, 0], max: [30, 20] })\nconst b2 = extrude(s2, { height: 10 })\nconst inter = boolean.intersect(b1, b2)\nexport out = inter\n',
    assertNode: n => { assert.deepEqual(n.left, { node: 1, side: 'solid' }); assert.deepEqual(n.right, { node: 3, side: 'solid' }); },
  },
  {
    callee: 'boolean.difference',
    expectedKind: 'difference',
    targetIndex: 4,
    source: 'const s1 = sketch.rectangle({ min: [0, 0], max: [20, 20] })\nconst b1 = extrude(s1, { height: 10 })\nconst s2 = sketch.circle({ center: [10, 10], radius: 4 })\nconst b2 = extrude(s2, { height: 10 })\nconst diff = boolean.difference(b1, b2)\nexport out = diff\n',
    assertNode: n => { assert.deepEqual(n.parent, { node: 1, side: 'solid' }); assert.deepEqual(n.tool, { node: 3, side: 'solid' }); },
  },
  {
    callee: 'translate',
    expectedKind: 'translate',
    targetIndex: 2,
    source: 'const sk = sketch.rectangle({ min: [0, 0], max: [10, 10] })\nconst b = extrude(sk, { height: 10 })\nconst t = translate(b, { offset: [5, 10, 15] })\nexport out = t\n',
    assertNode: n => assert.deepEqual(n.offset, [5, 10, 15]),
  },
  {
    callee: 'rotate',
    expectedKind: 'rotate',
    targetIndex: 2,
    source: 'const sk = sketch.rectangle({ min: [0, 0], max: [10, 10] })\nconst b = extrude(sk, { height: 10 })\nconst r = rotate(b, { axis: "z", angle: 45, pivot: [5, 5, 0] })\nexport out = r\n',
    assertNode: n => { assert.equal(n.axis, 'z'); assert.equal(n.angle, 45); },
  },
  {
    callee: 'mirror',
    expectedKind: 'mirror',
    targetIndex: 2,
    source: 'const sk = sketch.rectangle({ min: [5, 0], max: [15, 10] })\nconst b = extrude(sk, { height: 10 })\nconst m = mirror(b, { plane: "yz", keep: true })\nexport out = m\n',
    assertNode: n => { assert.equal(n.plane, 'yz'); assert.equal(n.keep, true); },
  },
  {
    callee: 'scale',
    expectedKind: 'scale',
    targetIndex: 2,
    source: 'const sk = sketch.rectangle({ min: [0, 0], max: [10, 10] })\nconst b = extrude(sk, { height: 10 })\nconst sc = scale(b, { factor: 1.5 })\nexport out = sc\n',
    assertNode: n => assert.equal(n.factor, 1.5),
  },
  {
    callee: 'offsetPlane',
    expectedKind: 'offset-plane',
    targetIndex: 0,
    source: 'const p = offsetPlane({ base: "xy", offset: 25 })\n',
    assertNode: n => { assert.equal(n.base, 'xy'); assert.equal(n.offset, 25); },
  },
  {
    callee: 'sheet.base',
    expectedKind: 'sheet-base',
    targetIndex: 1,
    source: 'const sk = sketch.rectangle({ min: [0, 0], max: [80, 40] })\nconst base = sheet.base(sk, { thickness: 2, bendRadius: 2, kFactor: 0.4 })\nexport out = base\n',
    assertNode: n => { assert.equal(n.thickness, 2); assert.equal(n.bendRadius, 2); },
  },
  {
    callee: 'sheet.flange',
    expectedKind: 'sheet-flange',
    targetIndex: 2,
    source: 'const sk = sketch.rectangle({ min: [0, 0], max: [80, 40] })\nconst base = sheet.base(sk, { thickness: 2, bendRadius: 2, kFactor: 0.4 })\nconst fl = sheet.flange(base, { edges: ["n1.side1|n1.top"], length: 25, angleDegrees: 90, bendRadius: 2 })\nexport out = fl\n',
    assertNode: n => { assert.equal(n.length, 25); assert.equal(n.angleDegrees, 90); },
  },
];

describe('@barocss/cad-lang file format contract & strict header validation', () => {
  it('exposes canonical .codecad format constants and emits exact v1 mm header', () => {
    assert.equal(CODECAD_FILE_EXTENSION, '.codecad');
    assert.equal(CODECAD_MEDIA_TYPE, 'text/x-barocss-codecad');
    assert.equal(CODECAD_FORMAT_VERSION, 1);
    assert.deepEqual([...SUPPORTED_CODECAD_VERSIONS], [1]);
    assert.equal(CODECAD_DEFAULT_UNIT, 'mm');
    assert.deepEqual([...SUPPORTED_CODECAD_UNITS], ['mm']);
    assert.equal(CODECAD_FORMAT_SPEC.extension, '.codecad');
    assert.equal(formatCodeCadHeader(), '// BaroCSS Code-CAD v1 (units: mm)');
    assert.equal(formatCodeCadHeader('mm'), '// BaroCSS Code-CAD v1 (units: mm)');
  });

  it('parses valid v1 headers, BOM, leading comments, and headerless snippets cleanly', () => {
    const h1 = parseCodeCadHeader('// BaroCSS Code-CAD v1 (units: mm)\nparam w = 10\n');
    assert.deepEqual(h1, { version: 1, units: 'mm', hasHeader: true, headerLine: 1 });

    const hBom = parseCodeCadHeader('\uFEFF\n// file note\n// BaroCSS Code-CAD v1 (units: mm)\nparam w = 10\n');
    assert.deepEqual(hBom, { version: 1, units: 'mm', hasHeader: true, headerLine: 3 });

    const hNoUnits = parseCodeCadHeader('// BaroCSS Code-CAD v1\nparam w = 10\n');
    assert.deepEqual(hNoUnits, { version: 1, units: 'mm', hasHeader: true, headerLine: 1 });

    const hDefault = parseCodeCadHeader('param w = 10\n');
    assert.deepEqual(hDefault, { version: 1, units: 'mm', hasHeader: false, headerLine: null });

    assert.throws(
      () => parseCodeCadHeader('param w = 10\n', { requireHeader: true }),
      (err: unknown) =>
        err instanceof CodeCadSyntaxError
        && err.code === 'CODECAD_MISSING_HEADER'
        && err.line === 1
        && err.column === 1,
    );
  });

  it('refuses unsupported versions (v2, v0, v01, v1.1, and post-block-comment v2) with CODECAD_UNSUPPORTED_VERSION', () => {
    assert.throws(
      () => codeCadToStudioDoc('// BaroCSS Code-CAD v2 (units: mm)\nparam w = 10\n'),
      (err: unknown) =>
        err instanceof CodeCadSyntaxError
        && err.code === 'CODECAD_UNSUPPORTED_VERSION'
        && err.line === 1
        && err.column === 21
        && err.details?.version === '2',
    );
    assert.throws(
      () => codeCadToStudioDoc('\n// BaroCSS Code-CAD v0 (units: mm)\nparam w = 10\n'),
      (err: unknown) =>
        err instanceof CodeCadSyntaxError
        && err.code === 'CODECAD_UNSUPPORTED_VERSION'
        && err.line === 2
        && err.details?.version === '0',
    );
    assert.throws(
      () => codeCadToStudioDoc('// BaroCSS Code-CAD v01 (units: mm)\nparam w = 10\n'),
      (err: unknown) =>
        err instanceof CodeCadSyntaxError
        && err.code === 'CODECAD_UNSUPPORTED_VERSION'
        && err.line === 1
        && err.details?.version === '01',
    );
    assert.throws(
      () => codeCadToStudioDoc('// BaroCSS Code-CAD v1.1 (units: mm)\nparam w = 10\n'),
      (err: unknown) =>
        err instanceof CodeCadSyntaxError
        && err.code === 'CODECAD_UNSUPPORTED_VERSION'
        && err.line === 1
        && err.details?.version === '1.1',
    );
    assert.throws(
      () => codeCadToStudioDoc('/* file note */ // BaroCSS Code-CAD v2 (units: mm)\nparam w = 10\n'),
      (err: unknown) =>
        err instanceof CodeCadSyntaxError
        && err.code === 'CODECAD_UNSUPPORTED_VERSION'
        && err.line === 1
        && err.details?.version === '2',
    );
  });

  it('refuses unsupported units ((units: in), (units: cm)) with CODECAD_UNSUPPORTED_UNIT and exact line/column', () => {
    assert.throws(
      () => codeCadToStudioDoc('// BaroCSS Code-CAD v1 (units: in)\nparam w = 10\n'),
      (err: unknown) =>
        err instanceof CodeCadSyntaxError
        && err.code === 'CODECAD_UNSUPPORTED_UNIT'
        && err.line === 1
        && err.column === 32
        && err.details?.unit === 'in',
    );
    assert.throws(
      () => codeCadToStudioDoc('// BaroCSS Code-CAD v1 (units: cm)\nparam w = 10\n'),
      (err: unknown) =>
        err instanceof CodeCadSyntaxError
        && err.code === 'CODECAD_UNSUPPORTED_UNIT'
        && err.line === 1
        && err.details?.unit === 'cm',
    );
  });

  it('refuses malformed or duplicate headers with CODECAD_INVALID_HEADER', () => {
    assert.throws(
      () => codeCadToStudioDoc('// BaroCSS Code-CAD\nparam w = 10\n'),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.code === 'CODECAD_INVALID_HEADER' && err.line === 1,
    );
    assert.throws(
      () => codeCadToStudioDoc('// BaroCSS Code-CAD v1 extra-junk\nparam w = 10\n'),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.code === 'CODECAD_INVALID_HEADER' && err.line === 1,
    );
    assert.throws(
      () => codeCadToStudioDoc('// BaroCSS Code-CAD v1 (units: mm)\n// BaroCSS Code-CAD v1 (units: mm)\nparam w = 10\n'),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.code === 'CODECAD_INVALID_HEADER' && err.line === 2,
    );
  });

  it('round-trips emitted header idempotently (emit -> parse(requireHeader) -> emit)', () => {
    const initial = codeCadToStudioDoc(`
      // BaroCSS Code-CAD v1 (units: mm)
      param w = 50
      param d = 30
      param h = 10
      const sk = sketch.rectangle({ min: [0, 0], max: [w, d] })
      const box = extrude(sk, { height: h })
      export main = box
    `, { requireHeader: true });

    const code1 = studioDocToCodeCad(initial);
    assert.equal(code1.startsWith('// BaroCSS Code-CAD v1 (units: mm)\n'), true);
    const parsed = codeCadToStudioDoc(code1, { requireHeader: true });
    assert.equal(parsed.units, 'mm');
    const code2 = studioDocToCodeCad(parsed);
    assert.equal(code2, code1);
    assert.equal(diffCodeCadDocs(initial, parsed).identical, true);
  });
});

describe('@barocss/cad-lang exhaustive table-driven builder, body-ref, fallback & diagnostic coverage (#4067, #4071)', () => {
  it('round-trips all 27 first-class builders idempotently with zero node() fallback', () => {
    // Ensure the table covers 100% of FIRST_CLASS_BUILDERS with zero drift.
    assert.deepEqual(
      FIRST_CLASS_BUILDER_ROUNDTRIP_ROWS.map(r => r.callee).sort(),
      FIRST_CLASS_BUILDERS.map(b => b.callee).sort(),
      'table-driven round-trip matrix must cover every entry in FIRST_CLASS_BUILDERS',
    );

    for (const row of FIRST_CLASS_BUILDER_ROUNDTRIP_ROWS) {
      const doc1 = codeCadToStudioDoc(row.source);
      const targetNode = doc1.nodes[row.targetIndex] as unknown as Record<string, unknown>;
      assert.ok(targetNode, `${row.callee}: expected node at index ${row.targetIndex}`);
      assert.equal(targetNode.kind, row.expectedKind, `${row.callee}: wrong node.kind`);
      row.assertNode?.(targetNode);

      const code1 = studioDocToCodeCad(doc1);
      assert.equal(code1.includes(`${row.callee}(`), true, `${row.callee}: emitter must use first-class builder syntax, got:\n${code1}`);
      assert.equal(code1.includes('= node('), false, `${row.callee}: first-class builder must NOT fall back to node():\n${code1}`);

      const doc2 = codeCadToStudioDoc(code1, { requireHeader: true });
      const code2 = studioDocToCodeCad(doc2);
      assert.equal(code2, code1, `${row.callee}: canonical emission must be idempotent`);
      assert.equal(diffCodeCadDocs(doc1, doc2).identical, true, `${row.callee}: semantic diff after round-trip must be identical`);
    }
  });

  it('round-trips all body side reference selectors (.solid, .positive, .negative, [n]) cleanly', () => {
    const src = [
      '// BaroCSS Code-CAD v1 (units: mm)',
      'const sk = sketch.rectangle({ min: [0, 0], max: [40, 20] })',
      'const blk = extrude(sk, { height: 20 })',
      'const sp = split(blk, { at: 10, axis: "z" })',
      'const movedPos = translate(sp.positive, { offset: [0, 0, 5] })',
      'const movedNeg = translate(sp.negative, { offset: [0, 0, -5] })',
      'export upper = movedPos',
      'export lower = movedNeg',
      'export piece0 = sp[0]',
      'export piece1 = sp[1]',
      '',
    ].join('\n');

    const doc1 = codeCadToStudioDoc(src, { requireHeader: true });
    assert.deepEqual((doc1.nodes[3] as unknown as { parent: unknown }).parent, { node: 2, side: 'positive' });
    assert.deepEqual((doc1.nodes[4] as unknown as { parent: unknown }).parent, { node: 2, side: 'negative' });
    assert.deepEqual(doc1.outputs.piece0, { node: 2, side: 0 });
    assert.deepEqual(doc1.outputs.piece1, { node: 2, side: 1 });

    const code1 = studioDocToCodeCad(doc1);
    assert.ok(code1.includes('sp.positive'));
    assert.ok(code1.includes('sp.negative'));
    assert.ok(code1.includes('sp[0]'));
    assert.ok(code1.includes('sp[1]'));

    const doc2 = codeCadToStudioDoc(code1, { requireHeader: true });
    assert.equal(studioDocToCodeCad(doc2), code1);
    assert.equal(diffCodeCadDocs(doc1, doc2).identical, true);
  });

  it('round-trips representative non-first-class fallback ModelNodes losslessly via node({...})', () => {
    const fallbackNodes: readonly Record<string, unknown>[] = [
      { id: 'n2', name: 'span_pat', kind: 'linear-span-pattern', parent: { node: 1, side: 'solid' }, axis: 'x', span: 80, count: 4 },
      { id: 'n2', name: 'hem_edge', kind: 'sheet-hem', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], hemType: 'closed', length: 6 },
      { id: 'n2', name: 'dome_top', kind: 'face-dome', parent: { node: 1, side: 'solid' }, face: 'n1.top', height: 4, shape: 'spherical' },
      { id: 'n2', name: 'curve_sw', kind: 'sweep-curve', sketch: 0, name2: 'rail', path: { kind: 'line', a: [0, 0, 0], b: [0, 0, 30] } },
    ];

    for (const rawNode of fallbackNodes) {
      const base = emptyDoc();
      const doc1: StudioDoc = {
        ...base,
        nodes: [
          { id: 'n0', name: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] } as unknown as ModelNode,
          { id: 'n1', name: 'box', kind: 'extrude', sketch: 0, height: 10 } as unknown as ModelNode,
          rawNode as unknown as ModelNode,
        ],
        outputs: { out: { node: 2, side: 'solid' } },
        nextId: 3,
      };

      const code1 = studioDocToCodeCad(doc1);
      assert.ok(code1.includes('= node('), `${String(rawNode.kind)}: expected lossless node({...}) fallback`);
      const doc2 = codeCadToStudioDoc(code1, { requireHeader: true });
      const code2 = studioDocToCodeCad(doc2);
      assert.equal(code2, code1, `${String(rawNode.kind)}: fallback emission must be idempotent`);
      assert.deepEqual(doc2.nodes[2], doc1.nodes[2], `${String(rawNode.kind)}: fallback node payload must round-trip losslessly`);
      assert.equal(diffCodeCadDocs(doc1, doc2).identical, true);
    }
  });

  it('synchronizes chained symbolic parameter expressions and preserves negative/derived parameters', () => {
    const src = [
      'param base_w = 40',
      'param offset_z = -5',
      'param double_w = base_w * 2',
      'param span = double_w + 10',
      'const sk = sketch.rectangle({ min: [0, 0], max: [span, base_w] })',
      'const b = extrude(sk, { height: 10 })',
      'const t = translate(b, { offset: [0, 0, offset_z] })',
      'export main = t',
    ].join('\n');

    const doc1 = codeCadToStudioDoc(src);
    assert.equal(doc1.parameters.base_w, 40);
    assert.equal(doc1.parameters.offset_z, -5);
    assert.equal(doc1.parameters.double_w, 80);
    assert.equal(doc1.parameters.span, 90);
    assert.equal(doc1.parameterExpressions?.double_w, 'base_w * 2');
    assert.equal(doc1.parameterExpressions?.span, 'double_w + 10');

    const code1 = studioDocToCodeCad(doc1);
    const doc2 = codeCadToStudioDoc(code1, { requireHeader: true });
    assert.equal(studioDocToCodeCad(doc2), code1);
    assert.equal(doc2.parameters.span, 90);
  });

  it('bounds memory and time on 10,000+-line diffs via prefix/suffix trimming and linear fallback (#4108)', () => {
    assert.equal(MAX_LCS_DIFF_CELLS, 1_000_000);
    const N = 10_000;
    const base = emptyDoc();
    const paramsA: Record<string, number> = {};
    const paramsLocalEdit: Record<string, number> = {};
    const paramsAllChanged: Record<string, number> = {};
    for (let i = 0; i < N; i++) {
      const k = `p${i}`;
      paramsA[k] = i;
      paramsLocalEdit[k] = i === 5000 ? 999_999 : i;
      paramsAllChanged[k] = i + 1;
    }
    const docA: StudioDoc = { ...base, parameters: paramsA };
    const docLocal: StudioDoc = { ...base, parameters: paramsLocalEdit };
    const docAllDiff: StudioDoc = { ...base, parameters: paramsAllChanged };

    // 1. Localized single-line edit in a 10,000-line doc -> prefix/suffix trimming produces exact 1-line diff rapidly
    const t0 = performance.now();
    const localDiff = diffCodeCadDocs(docA, docLocal);
    const localMs = performance.now() - t0;
    assert.equal(localDiff.identical, false);
    assert.deepEqual(localDiff.changedParameters, [{ name: 'p5000', before: 5000, after: 999_999 }]);
    assert.equal(localDiff.unifiedLines.filter(l => l.startsWith('- ')).length, 1);
    assert.equal(localDiff.unifiedLines.filter(l => l.startsWith('+ ')).length, 1);
    assert.ok(localMs < 2000, `localized 10k-line diff took ${localMs.toFixed(1)}ms (expected < 2000ms)`);

    // 2. Worst-case 10,000 completely different lines (100M cells >> MAX_LCS_DIFF_CELLS) -> O(m+n) linear fallback, zero OOM
    const t1 = performance.now();
    const fullDiff = diffCodeCadDocs(docA, docAllDiff);
    const fullMs = performance.now() - t1;
    assert.equal(fullDiff.identical, false);
    assert.equal(fullDiff.changedParameters.length, N);
    assert.equal(fullDiff.unifiedLines.filter(l => l.startsWith('- ')).length, N);
    assert.equal(fullDiff.unifiedLines.filter(l => l.startsWith('+ ')).length, N);
    assert.ok(fullMs < 2000, `worst-case 10k-line diff took ${fullMs.toFixed(1)}ms (expected < 2000ms)`);
  });

  it('catches invalid inputs with precise line/column diagnostics (meta-validation)', () => {
    const invalidCases: readonly { name: string; source: string; line: number; pattern: RegExp }[] = [
      { name: 'node() missing kind', source: 'const x = node({ radius: 5 })\n', line: 1, pattern: /kind/ },
      { name: 'unknown builder', source: 'param w = 10\nconst x = foo.bar({ w: w })\n', line: 2, pattern: /Unknown Code-CAD builder/ },
      { name: 'invalid body side', source: 'const s = sketch.rectangle({ min: [0, 0], max: [10, 10] })\nconst b = extrude(s, { height: 5 })\nexport x = b.bogus\n', line: 3, pattern: /Unknown body side/ },
      { name: 'non-numeric body index', source: 'const s = sketch.rectangle({ min: [0, 0], max: [10, 10] })\nconst b = extrude(s, { height: 5 })\nexport x = b["bad"]\n', line: 3, pattern: /numeric body part index/ },
      { name: 'non-object options arg', source: 'const s = sketch.rectangle({ min: [0, 0], max: [10, 10] })\nconst b = extrude(s, 123)\n', line: 2, pattern: /must be an options object/ },
      { name: 'unknown identifier', source: 'const s = sketch.rectangle({ min: [0, 0], max: [missingParam, 10] })\n', line: 1, pattern: /Unknown identifier/ },
      { name: 'unterminated string', source: 'const s = sketch.rectangle({ name: "oops })\n', line: 1, pattern: /Unterminated string/ },
      { name: 'unterminated block comment', source: 'param a = 1\n/* never closed\n', line: 2, pattern: /Unterminated block comment/ },
      { name: 'unexpected character', source: 'param a = 1\n@bad\n', line: 2, pattern: /Unexpected character/ },
      { name: 'forbidden prototype key', source: 'param __proto__ = 1\n', line: 1, pattern: /Forbidden/ },
      { name: 'unbalanced parens', source: 'param bad = 1 ) ( 2\n', line: 1, pattern: /Unexpected|Unbalanced/ },
    ];

    for (const tc of invalidCases) {
      assert.throws(
        () => codeCadToStudioDoc(tc.source),
        (err: unknown) =>
          err instanceof CodeCadSyntaxError
          && err.line === tc.line
          && err.column >= 1
          && tc.pattern.test(err.message),
        `invalid case "${tc.name}" did not throw expected CodeCadSyntaxError at line ${tc.line}`,
      );
    }

    const deep = `${'['.repeat(70)}1${']'.repeat(70)}`;
    assert.throws(
      () => codeCadToStudioDoc(`const sk = sketch.polygon({ points: ${deep} })`),
      (err: unknown) => err instanceof CodeCadSyntaxError && /Maximum nesting depth/.test(err.message),
    );
  });
});

describe('@barocss/cad-lang runnable examples, SPEC.md sync & docs/dsl.md invariants', () => {
  it('parses, evaluates to valid B-rep, and idempotently round-trips every .codecad file in examples/ (with 05 pattern example free of node() fallback)', () => {
    const examplesDir = join(PKG_ROOT, 'examples');
    const files = readdirSync(examplesDir).filter(f => f.endsWith(CODECAD_FILE_EXTENSION)).sort();
    assert.ok(files.length >= 5, `expected >= 5 runnable examples in examples/, got ${files.length}`);
    assert.ok(files.includes('05-patterned-mounting-rail.codecad'));

    for (const file of files) {
      const source = readFileSync(join(examplesDir, file), 'utf8');
      const header = parseCodeCadHeader(source, { requireHeader: true });
      assert.equal(header.version, 1, `${file}: expected v1 header`);
      assert.equal(header.units, 'mm', `${file}: expected mm units`);

      const doc1 = codeCadToStudioDoc(source, { requireHeader: true });
      const ev1 = evaluateDoc(doc1, 1);
      assert.equal(ev1.ok, true, `${file}: evaluateDoc failed: ${ev1.ok ? '' : ev1.error}`);
      const snap1 = snapshotOf(doc1);
      assert.ok(snap1.outputs.length >= 1, `${file}: expected >= 1 solid output`);
      const brep1 = snap1.outputs[0].brep;
      assert.equal(checkBrep(brep1).valid, true, `${file}: B-rep invalid`);
      const vol1 = brepMassProperties(brep1, 1).volume;
      assert.ok(vol1 > 0, `${file}: expected positive volume, got ${vol1}`);

      const emitted1 = studioDocToCodeCad(doc1);
      if (file === '05-patterned-mounting-rail.codecad') {
        assert.ok(emitted1.includes('pattern.linear('), `${file}: must emit first-class pattern.linear(...)`);
        assert.equal(emitted1.includes('= node('), false, `${file}: pattern example must NOT contain node() fallback`);
      }
      const doc2 = codeCadToStudioDoc(emitted1, { requireHeader: true });
      const emitted2 = studioDocToCodeCad(doc2);
      assert.equal(emitted2, emitted1, `${file}: canonical emission must be idempotent`);
      const vol2 = brepMassProperties(snapshotOf(doc2).outputs[0].brep, 1).volume;
      assert.ok(Math.abs(vol2 - vol1) < 1e-6, `${file}: round-trip volume mismatch ${vol2} vs ${vol1}`);
    }
  });

  it('keeps SPEC.md builder & fallback reference 1:1 synchronized with code and verifies ADR + docs/dsl.md', () => {
    const specMd = readFileSync(join(PKG_ROOT, 'SPEC.md'), 'utf8');
    assert.equal(FIRST_CLASS_BUILDERS.length, 27);
    for (const spec of FIRST_CLASS_BUILDERS) {
      assert.ok(specMd.includes(`\`${spec.callee}\``), `SPEC.md is missing first-class builder "${spec.callee}"`);
    }
    for (const kind of FALLBACK_BOUNDARY_KINDS) {
      assert.ok(specMd.includes(`\`${kind}\``), `SPEC.md is missing fallback boundary kind "${kind}"`);
    }
    assert.ok(specMd.includes('CODECAD_UNSUPPORTED_VERSION'));
    assert.ok(specMd.includes('CODECAD_UNSUPPORTED_UNIT'));
    assert.ok(specMd.includes('```ebnf'));
    assert.ok(specMd.includes('Architecture Decision Record (ADR)'), 'SPEC.md must record builder vs repeat/loop ADR');

    const dslMd = readFileSync(join(REPO_ROOT, 'docs', 'dsl.md'), 'utf8');
    assert.ok(dslMd.includes('@barocss/cad-lang'));
    assert.ok(dslMd.includes('@barocss/cad-react/dsl'));
    assert.ok(dslMd.includes('JSON Command Script'));
    assert.ok(dslMd.includes('barocss/cad-studio'));
  });

  it('#4119: preserves document-level fields (render, bodies, configurations, drawing, mates, instances, requirements) losslessly via meta({...}) with omit/refuse modes & security guards', () => {
    const base = codeCadToStudioDoc([
      'param w = 60',
      'param h = 20',
      'const sk = sketch.rectangle({ min: [0, 0], max: [w, 40] })',
      'const body = extrude(sk, { height: h })',
      'export main = body',
    ].join('\n'));

    const richDoc: StudioDoc = {
      ...base,
      render: {
        preset: 'studio-warm',
        background: '#181c24',
        note: 'line1\nline2\t"quoted"\\slash\u001b',
      } as unknown as StudioDoc['render'],
      bodies: {
        main: { color: '#3b82f6', metalness: 0.4, roughness: 0.25 } as unknown as NonNullable<StudioDoc['bodies']>[string],
      },
      configurations: {
        small: { w: 40, h: 12 },
        large: { w: 90, h: 28 },
      },
      drawing: {
        title: 'Bracket Rev A',
        sheet: 'A3',
      } as unknown as StudioDoc['drawing'],
      mates: [
        { id: 'm1', kind: 'coincident', offset: -2.5 },
      ] as unknown as StudioDoc['mates'],
      instances: [
        {
          id: 'inst_1',
          name: 'Pin',
          position: [10, -5, 0],
          rotation: [0, 0, 90],
          // Nested object containing `{ parameter: 'w' }` and `{ expr: 'w * 2' }` MUST NOT be rewritten inside meta()!
          doc: {
            ...base,
            nodes: [
              { kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'w' } },
              { kind: 'extrude', sketch: 0, height: { expr: 'w * 2' } },
            ] as unknown as StudioDoc['nodes'],
          },
        },
      ] as unknown as StudioDoc['instances'],
      requirements: [
        { id: 'req_1', kind: 'mass', maxKg: 0.5, active: true, note: null },
      ] as unknown as StudioDoc['requirements'],
    };

    const metaFields = listDocumentMetadataFields(richDoc);
    assert.deepEqual(metaFields, ['bodies', 'configurations', 'drawing', 'instances', 'mates', 'render', 'requirements']);
    assert.equal(CODECAD_CORE_DOC_FIELDS.has('nodes'), true);
    assert.deepEqual(Object.keys(extractDocumentMetadata(richDoc)), metaFields);

    // 1. Default `preserve` mode: lossless round-trip + byte-identical idempotence
    const emitted1 = studioDocToCodeCad(richDoc);
    assert.ok(emitted1.includes('meta({'), 'expected emitted .codecad to include meta({...}) block');
    const parsed = codeCadToStudioDoc(emitted1, { requireHeader: true });
    assert.deepEqual(parsed.render, richDoc.render);
    assert.deepEqual(parsed.bodies, richDoc.bodies);
    assert.deepEqual(parsed.configurations, richDoc.configurations);
    assert.deepEqual(parsed.drawing, richDoc.drawing);
    assert.deepEqual(parsed.mates, richDoc.mates);
    assert.deepEqual(parsed.instances, richDoc.instances);
    assert.deepEqual(parsed.requirements, richDoc.requirements);
    assert.equal(studioDocToCodeCad(parsed), emitted1, 'meta({...}) emission must be byte-idempotent');
    const rtDiff = diffCodeCadDocs(richDoc, parsed);
    assert.equal(rtDiff.identical, true);
    assert.deepEqual(rtDiff.addedDocumentFields, []);
    assert.deepEqual(rtDiff.removedDocumentFields, []);
    assert.deepEqual(rtDiff.changedDocumentFields, []);

    // 2. Document-field-only edit is detected by diffCodeCadDocs
    const restyledDoc: StudioDoc = {
      ...richDoc,
      bodies: { main: { color: '#ef4444', metalness: 0.8, roughness: 0.15 } as unknown as NonNullable<StudioDoc['bodies']>[string] },
    };
    const styleDiff = diffCodeCadDocs(richDoc, restyledDoc);
    assert.equal(styleDiff.identical, false);
    assert.deepEqual(styleDiff.changedDocumentFields, ['bodies']);
    assert.deepEqual(styleDiff.addedDocumentFields, []);
    assert.deepEqual(styleDiff.removedDocumentFields, []);

    // 3. `omit` mode omits meta({...}) cleanly
    const omittedCode = studioDocToCodeCad(richDoc, { documentFields: 'omit' });
    assert.equal(omittedCode.includes('meta('), false);
    assert.deepEqual(listDocumentMetadataFields(codeCadToStudioDoc(omittedCode)), []);

    // 4. `refuse` mode fails closed with CODECAD_UNSUPPORTED_DOC_FIELDS listing the exact fields
    assert.throws(
      () => studioDocToCodeCad(richDoc, { documentFields: 'refuse' }),
      (err: unknown) =>
        err instanceof CodeCadSyntaxError
        && err.code === 'CODECAD_UNSUPPORTED_DOC_FIELDS'
        && Array.isArray(err.details?.fields)
        && (err.details?.fields as string[]).includes('render')
        && (err.details?.fields as string[]).includes('bodies')
        && (err.details?.fields as string[]).includes('configurations'),
    );

    // 5. Security & contract guards inside meta({...})
    assert.throws(
      () => codeCadToStudioDoc('meta({ "__proto__": { "polluted": true } })\n'),
      (err: unknown) => err instanceof CodeCadSyntaxError && /Forbidden property key/.test(err.message),
    );
    assert.throws(
      () => codeCadToStudioDoc('meta({ "nodes": [] })\n'),
      (err: unknown) => err instanceof CodeCadSyntaxError && /cannot override core document field "nodes"/.test(err.message),
    );
    assert.throws(
      () => codeCadToStudioDoc('meta([1, 2, 3])\n'),
      (err: unknown) => err instanceof CodeCadSyntaxError && /expects a JSON object literal/.test(err.message),
    );
    assert.throws(
      () => codeCadToStudioDoc('meta({ "render": badIdent })\n'),
      (err: unknown) => err instanceof CodeCadSyntaxError && /Expected JSON literal value/.test(err.message),
    );
    assert.throws(
      () => codeCadToStudioDoc(`meta({ "a": ${'['.repeat(70)}1${']'.repeat(70)} })\n`),
      (err: unknown) => err instanceof CodeCadSyntaxError && /Maximum nesting depth/.test(err.message),
    );
  });
});
