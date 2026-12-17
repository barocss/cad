import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MAX_EXPORT_STEM_BYTES,
  brepEnclosingBounds,
  brepMassProperties,
  checkBrep,
  evaluateCadAssembly,
  evaluateCadPart,
  exportStep,
  importStep,
  kernelDiagnosticOf,
  outputOf,
  parseDxf,
  sanitizeExportFileStem,
} from '../dist/index.js';
import {
  importGeneralIGES,
  sanitizeExportFileStem as sanitizeFromIo,
} from '../dist/io/index.js';
import { ownSnapshot } from '../dist/core/own-data.js';
import { kernelRefusal } from '../dist/core/barocss-error.js';

const utf8Bytes = str => Buffer.byteLength(str, 'utf8');

test('#30324 sanitizeExportFileStem handles Windows reserved names, invalid chars, and UTF-8 byte boundaries', () => {
  assert.equal(sanitizeExportFileStem, sanitizeFromIo);
  assert.equal(DEFAULT_MAX_EXPORT_STEM_BYTES, 120);

  // Clean names pass through unchanged
  assert.equal(sanitizeExportFileStem('MountingFlange_v2'), 'MountingFlange_v2');

  // Windows reserved device names (case-insensitive, with or without dotted suffix)
  for (const reserved of ['CON', 'prn', 'Aux', 'nul', 'COM1', 'com9', 'LPT1', 'lpt9', 'AUX.step']) {
    const out = sanitizeExportFileStem(reserved);
    assert.equal(out.startsWith('_'), true, `expected ${reserved} -> prefixed with _, got ${out}`);
    assert.equal(out.toLowerCase(), `_${reserved.toLowerCase()}`);
  }

  // Invalid characters, path separators, control chars, and trailing dots/spaces
  assert.equal(sanitizeExportFileStem('  ../dir\\part:a*b?"<c>|d\u0007..  '), '_dir_part_a_b___c__d_');
  assert.equal(sanitizeExportFileStem('   ...   '), 'part');

  // Multi-byte UTF-8 truncation never splits surrogate pairs or exceeds byte budget
  const korean = '한글부품이름_'.repeat(30); // 3 bytes per Hangul char
  const trimmedKo = sanitizeExportFileStem(korean, 32);
  assert.ok(utf8Bytes(trimmedKo) <= 32, `expected <= 32 UTF-8 bytes, got ${utf8Bytes(trimmedKo)}`);
  assert.equal(Buffer.from(trimmedKo, 'utf8').toString('utf8'), trimmedKo);

  const emoji = '🔧'.repeat(20); // 4 bytes per codepoint (surrogate pair in UTF-16)
  const trimmedEmoji = sanitizeExportFileStem(emoji, 10);
  assert.equal(trimmedEmoji, '🔧🔧');
  assert.equal(utf8Bytes(trimmedEmoji), 8);

  // Truncation that lands on a Windows reserved stem is still prefixed safely within budget
  const truncAux = sanitizeExportFileStem('AUXILIARY', 3);
  assert.ok(utf8Bytes(truncAux) <= 3);
  assert.notEqual(truncAux.toUpperCase(), 'AUX');
});

test('#26915 #30409 BUDGET refusals carry standardized KernelDiagnostic across DXF, IGES, assembly, and own-data', () => {
  // 1. DXF import maxPairs budget
  const tinyDxf = '0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n10\n21\n0\n0\nENDSEC\n0\nEOF\n';
  assert.throws(
    () => parseDxf(tinyDxf, { maxPairs: 3 }),
    err => {
      assert.equal(err.code, 'BUDGET');
      const d = kernelDiagnosticOf(err);
      assert.equal(d?.diagnosticCode, 'DXF_BUDGET_EXCEEDED');
      assert.equal(d?.measured, 4);
      assert.equal(d?.limit, 3);
      assert.equal(d?.unit, 'count');
      assert.ok(typeof d?.recoveryHint === 'string' && d.recoveryHint.length > 0);
      return true;
    },
  );

  // 2. IGES general import maxRecords budget
  const fakeIges = Array.from({ length: 10 }, (_, i) => `${' '.repeat(72)}S${String(i + 1).padStart(7, '0')}`).join('\n');
  assert.throws(
    () => importGeneralIGES(fakeIges, { maxRecords: 5 }),
    err => {
      assert.equal(err.code, 'BUDGET');
      const d = kernelDiagnosticOf(err);
      assert.equal(d?.diagnosticCode, 'IGES_BUDGET_EXCEEDED');
      assert.equal(d?.measured, 10);
      assert.equal(d?.limit, 5);
      assert.equal(d?.unit, 'count');
      assert.ok(typeof d?.recoveryHint === 'string' && d.recoveryHint.length > 0);
      return true;
    },
  );

  // 3. Assembly parts budget (> 1024)
  assert.throws(
    () => evaluateCadAssembly({
      schema: 'barocss-cad-assembly',
      version: 0,
      assemblyId: 'asm_budget',
      revision: 0,
      lengthUnit: 'mm',
      rotationUnit: 'deg',
      frame: 'assembly-space-xyz',
      parts: Array.from({ length: 1025 }, () => ({})),
      instances: [],
    }),
    err => {
      assert.equal(err.code, 'BUDGET');
      const d = kernelDiagnosticOf(err);
      assert.equal(d?.diagnosticCode, 'ASSEMBLY_BUDGET_EXCEEDED');
      assert.equal(d?.measured, 1025);
      assert.equal(d?.limit, 1024);
      assert.equal(d?.unit, 'count');
      assert.ok(typeof d?.recoveryHint === 'string' && d.recoveryHint.length > 0);
      return true;
    },
  );

  // 4. ownSnapshot string budget (> 262,144 chars)
  const bigStr = 'x'.repeat(262145);
  assert.throws(
    () => ownSnapshot(bigStr, false, {
      input: 'INPUT',
      owned: 'OWNED',
      budget: 'BUDGET',
      fail: (code, detail, diagnostic) => {
        throw kernelRefusal('own-data-test', code, detail, undefined, diagnostic);
      },
      wrap: (code, detail, cause) => {
        throw kernelRefusal('own-data-test', code, detail, cause);
      },
      isRefusal: e => e instanceof Error && e.name === 'BarocssError',
    }),
    err => {
      assert.equal(err.code, 'BUDGET');
      const d = kernelDiagnosticOf(err);
      assert.equal(d?.diagnosticCode, 'OWN_DATA_BUDGET_EXCEEDED');
      assert.equal(d?.measured, 262145);
      assert.equal(d?.limit, 262144);
      assert.equal(d?.unit, 'count');
      assert.ok(typeof d?.recoveryHint === 'string' && d.recoveryHint.length > 0);
      return true;
    },
  );
});

test('#30063 STEP import handles 5/6-turn round faces with 0, 1e-10, and 1e-8 rad seam orientations without slivers', () => {
  const R = 15;
  const sweep = (5 * Math.PI) / 3; // 300 degrees (5/6 turn)
  const expectedVol = 0.5 * R * R * sweep * 10;

  for (const angleOffset of [0, 1e-10, 1e-8]) {
    const a0 = angleOffset;
    const a1 = angleOffset + sweep;
    const p0 = [R * Math.cos(a0), R * Math.sin(a0)];
    const p1 = [R * Math.cos(a1), R * Math.sin(a1)];

    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        {
          id: 's',
          kind: 'sketch',
          profile: 'loop',
          segments: [
            { kind: 'line', start: [0, 0] },
            { kind: 'arc', start: p0, center: [0, 0], direction: 'ccw' },
            { kind: 'line', start: p1 },
          ],
        },
        { id: 'disc', kind: 'extrude', sketch: 's', height: 10 },
      ],
    });
    const brep = outputOf(snap, 'disc').brep;
    const stepText = exportStep(brep, { name: `sector_${angleOffset}` });
    const body = importStep(stepText);
    const report = checkBrep(body, { strict: true });
    assert.equal(report.valid, true, `offset=${angleOffset}: expected strict-valid B-Rep, got ${JSON.stringify(report.issues)}`);
    const vol = brepMassProperties(body, 1).volume;
    assert.ok(
      Math.abs(vol - expectedVol) / expectedVol < 1e-5,
      `offset=${angleOffset}: volume ${vol} drifted from ${expectedVol}`,
    );
  }
});

test('#30516 closed-loop boss-base concave fillet trims cleanly where supporting flat face turns away within fillet reach', () => {
  // Plate 20 x 30 x 6 mm (x in [0, 20], y in [0, 30], z in [0, 6]).
  // Cylindrical boss R=8, H=10 centered at (10, 15) on z=6:
  //   - Flat top face reach along X is only 2 mm (10 - 8 = 2), along Y is 7 mm (15 - 8 = 7).
  //   - Fillet radius = 3 mm exceeds the 2 mm X reach on the supporting planar face, while fitting the 10 mm boss height.
  const baseFeatures = [
    { id: 'ps', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 30] },
    { id: 'plate', kind: 'extrude', sketch: 'ps', height: 6 },
    { id: 'bs', kind: 'sketch', plane: { origin: [0, 0, 6], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [10, 15], radius: 8 },
    { id: 'boss', kind: 'extrude', sketch: 'bs', height: 10 },
    { id: 'u', kind: 'union', target: 'plate', tool: 'boss' },
  ];
  const unfilleted = outputOf(evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: baseFeatures,
  }), 'u').brep;
  const footEdge = unfilleted.edges.find(e => /plate\.top/.test(e.name ?? '') && /boss\.side/.test(e.name ?? ''));
  assert.ok(footEdge, 'expected closed boss-foot junction edge');

  const filleted = outputOf(evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...baseFeatures,
      { id: 'f', kind: 'fillet', target: 'u', edges: [footEdge.name], radius: 3 },
    ],
  }), 'f').brep;

  const check = checkBrep(filleted, { strict: true });
  assert.equal(check.valid, true, `expected strict-valid trimmed boss-base fillet, got ${JSON.stringify(check.issues)}`);

  // Trimmed fillet must NOT overhang outside the plate's X=[0, 20] or Y=[0, 30] outline
  const bounds = brepEnclosingBounds(filleted);
  assert.ok(bounds.min[0] >= -1e-4 && bounds.max[0] <= 20 + 1e-4, `X bounds overhung plate: [${bounds.min[0]}, ${bounds.max[0]}]`);
  assert.ok(bounds.min[1] >= -1e-4 && bounds.max[1] <= 30 + 1e-4, `Y bounds overhung plate: [${bounds.min[1]}, ${bounds.max[1]}]`);

  // Concave fillet adds material strictly
  const v0 = brepMassProperties(unfilleted, 1).volume;
  const v1 = brepMassProperties(filleted, 1).volume;
  assert.ok(v1 > v0 + 10, `expected trimmed concave fillet to add material (v0=${v0}, v1=${v1})`);

  // Short boss (radius > boss wall height = 10) must STILL refuse with RADIUS_EXCEEDS_FACE
  assert.throws(
    () => evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        ...baseFeatures,
        { id: 'f_too_tall', kind: 'fillet', target: 'u', edges: [footEdge.name], radius: 12 },
      ],
    }),
    err => /RADIUS_EXCEEDS_FACE/.test(err.message),
  );
});
