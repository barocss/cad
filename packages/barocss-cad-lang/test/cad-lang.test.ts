import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { evaluateDoc, snapshotOf } from '@barocss/cad-model/engine';
import {
  CODECAD_DEFAULT_UNIT,
  CODECAD_FILE_EXTENSION,
  CODECAD_FORMAT_SPEC,
  CODECAD_FORMAT_VERSION,
  CODECAD_MEDIA_TYPE,
  CodeCadSyntaxError,
  FIRST_CLASS_BUILDERS,
  SUPPORTED_CODECAD_UNITS,
  SUPPORTED_CODECAD_VERSIONS,
  codeCadToStudioDoc,
  diffCodeCadDocs,
  formatCodeCadHeader,
  parseCodeCadHeader,
  studioDocToCodeCad,
} from '../src/index.js';

const PKG_ROOT = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(PKG_ROOT, '..', '..');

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

    // Headerless defaults to v1 / mm unless requireHeader is true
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

  it('refuses unsupported versions (v2, v0, v1.1) with CODECAD_UNSUPPORTED_VERSION and exact line/column', () => {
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
      () => codeCadToStudioDoc('// BaroCSS Code-CAD v1.1 (units: mm)\nparam w = 10\n'),
      (err: unknown) =>
        err instanceof CodeCadSyntaxError
        && err.code === 'CODECAD_UNSUPPORTED_VERSION'
        && err.line === 1
        && err.details?.version === '1.1',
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

describe('@barocss/cad-lang runnable examples, SPEC.md sync & docs/dsl.md invariants', () => {
  it('parses, evaluates to valid B-rep, and idempotently round-trips every .codecad file in examples/', () => {
    const examplesDir = join(PKG_ROOT, 'examples');
    const files = readdirSync(examplesDir).filter(f => f.endsWith(CODECAD_FILE_EXTENSION)).sort();
    assert.ok(files.length >= 3, `expected >= 3 runnable examples in examples/, got ${files.length}`);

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

      // Lossless idempotent round-trip
      const emitted1 = studioDocToCodeCad(doc1);
      const doc2 = codeCadToStudioDoc(emitted1, { requireHeader: true });
      const emitted2 = studioDocToCodeCad(doc2);
      assert.equal(emitted2, emitted1, `${file}: canonical emission must be idempotent`);
      const vol2 = brepMassProperties(snapshotOf(doc2).outputs[0].brep, 1).volume;
      assert.ok(Math.abs(vol2 - vol1) < 1e-6, `${file}: round-trip volume mismatch ${vol2} vs ${vol1}`);
    }
  });

  it('keeps SPEC.md builder reference 1:1 synchronized with FIRST_CLASS_BUILDERS and verifies docs/dsl.md', () => {
    const specMd = readFileSync(join(PKG_ROOT, 'SPEC.md'), 'utf8');
    assert.equal(FIRST_CLASS_BUILDERS.length, 19);
    for (const spec of FIRST_CLASS_BUILDERS) {
      assert.ok(specMd.includes(`\`${spec.callee}\``), `SPEC.md is missing first-class builder "${spec.callee}"`);
    }
    assert.ok(specMd.includes('CODECAD_UNSUPPORTED_VERSION'));
    assert.ok(specMd.includes('CODECAD_UNSUPPORTED_UNIT'));
    assert.ok(specMd.includes('```ebnf'));

    const dslMd = readFileSync(join(REPO_ROOT, 'docs', 'dsl.md'), 'utf8');
    assert.ok(dslMd.includes('@barocss/cad-lang'));
    assert.ok(dslMd.includes('@barocss/cad-react/dsl'));
    assert.ok(dslMd.includes('JSON Command Script'));
    assert.ok(dslMd.includes('barocss/cad-studio'));
  });

  it('enforces parser security guards (prototype keys, nesting depth, balanced parens)', () => {
    assert.throws(
      () => codeCadToStudioDoc('param __proto__ = 1'),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.code === 'CODECAD_SYNTAX_ERROR' && err.line === 1,
    );
    assert.throws(
      () => codeCadToStudioDoc('param bad = 1 ) ( 2'),
      (err: unknown) => err instanceof CodeCadSyntaxError && err.line === 1,
    );
    const deep = `${'['.repeat(70)}1${']'.repeat(70)}`;
    assert.throws(
      () => codeCadToStudioDoc(`const sk = sketch.polygon({ points: ${deep} })`),
      (err: unknown) => err instanceof CodeCadSyntaxError && /Maximum nesting depth/.test(err.message),
    );
  });
});
