import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  LDRAW_LDU_TO_MM,
  LDrawFormatError,
  exportLDrawAssembly,
  importLDrawAssembly,
  lduToMm,
  measureLDrawRoundTripErrorMm,
  mmToLdu,
} from '../src/ldraw.ts';

describe('LDraw (.ldr / .mpd) import and export', () => {
  it('parses a sample .ldr file with catalog matching and reports missing parts', () => {
    const sampleLdr = [
      '0 Name: sample-frame.ldr',
      '0 Author: BaroCSS',
      '0 !LICENSE CC-BY-2.0',
      '1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat',
      '0 STEP',
      '1 1 20 -24 0 1 0 0 0 1 0 0 0 1 unknown-9999.dat',
      '1 14 40 -24 0 1 0 0 0 1 0 0 0 1 UNKNOWN-9999.DAT',
    ].join('\n');

    const catalog = {
      resolvePart(partId) {
        if (partId === '3001.dat') {
          return { catalogEntryId: 'std-2x4', label: 'Standard 2x4 block' };
        }
        return undefined;
      },
    };

    const result = importLDrawAssembly(sampleLdr, { catalog });
    assert.equal(result.isMultiPart, false);
    assert.equal(result.stepCount, 2);
    assert.equal(result.metadata.name, 'sample-frame.ldr');
    assert.equal(result.metadata.license, 'CC-BY-2.0');
    assert.equal(result.instances.length, 3);
    assert.equal(result.instances[0].resolution, 'catalog');
    assert.equal(result.instances[0].catalogEntryId, 'std-2x4');
    assert.equal(result.instances[1].resolution, 'placeholder');
    assert.ok(Math.abs(result.instances[1].positionMm[0] - lduToMm(20)) < 1e-9);
    assert.ok(Math.abs(result.instances[1].positionMm[1] - (-24 * LDRAW_LDU_TO_MM)) < 1e-9);
    assert.equal(result.missingParts.length, 1);
    assert.equal(result.missingParts[0].partId, 'unknown-9999.dat');
    assert.equal(result.missingParts[0].count, 2);

    assert.throws(
      () => importLDrawAssembly(sampleLdr, { catalog, missingPartPolicy: 'error' }),
      LDrawFormatError,
    );
  });

  it('expands .mpd submodels with accumulated transforms and rejects circular references', () => {
    const sampleMpd = [
      '0 FILE root.ldr',
      '0 Name: root.ldr',
      '1 16 100 0 0 1 0 0 0 1 0 0 0 1 sub.ldr',
      '0 NOFILE',
      '0 FILE sub.ldr',
      '1 2 20 0 0 1 0 0 0 1 0 0 0 1 3005.dat',
      '0 NOFILE',
    ].join('\n');

    const result = importLDrawAssembly(sampleMpd);
    assert.equal(result.isMultiPart, true);
    assert.deepEqual(result.submodelNames, ['root.ldr', 'sub.ldr']);
    assert.equal(result.instances.length, 1);
    assert.equal(result.instances[0].colorCode, 2);
    assert.ok(Math.abs(result.instances[0].positionMm[0] - lduToMm(120)) < 1e-9);

    const cyclicMpd = [
      '0 FILE a.ldr',
      '1 16 0 0 0 1 0 0 0 1 0 0 0 1 b.ldr',
      '0 FILE b.ldr',
      '1 16 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr',
    ].join('\n');
    assert.throws(() => importLDrawAssembly(cyclicMpd), LDrawFormatError);
  });

  it('round-trips placement and steps accurately between mm and LDU', () => {
    assert.ok(Math.abs(lduToMm(mmToLdu(12.34)) - 12.34) < 1e-9);

    const source = [
      { partId: '3001.dat', colorCode: 4, step: 1, positionMm: [0, 0, 0] },
      { partId: '3002.dat', colorCode: 1, step: 2, positionMm: [8, -9.6, 16] },
      {
        partId: '3005.dat',
        colorCode: 14,
        step: 3,
        transformMm: [
          0, 0, 1, 24.4,
          0, 1, 0, -19.2,
          -1, 0, 0, 32.0,
          0, 0, 0, 1,
        ],
      },
    ];

    const exported = exportLDrawAssembly(source, {
      modelName: 'roundtrip.ldr',
      author: 'BaroCSS',
      license: 'CC-BY-2.0',
      wrapInMpd: true,
    });
    const reimported = importLDrawAssembly(exported);
    const err = measureLDrawRoundTripErrorMm(source, reimported.instances);
    assert.equal(err.instanceCountMatches, true);
    assert.equal(err.stepsMatch, true);
    assert.ok(err.maxPositionErrorMm < 1e-4, `maxPositionErrorMm=${err.maxPositionErrorMm}`);
    assert.ok(err.maxMatrixElementError < 1e-4, `maxMatrixElementError=${err.maxMatrixElementError}`);
    assert.equal(reimported.stepCount, 3);
  });

  it('#5439: aborts acyclic MPD diamond DAG exponential blowup (2^31) safely via maxInstances budget', () => {
    const lines = [];
    for (let i = 0; i < 31; i += 1) {
      lines.push(`0 FILE m${i}.ldr`);
      lines.push(`1 16 0 0 0 1 0 0 0 1 0 0 0 1 m${i + 1}.ldr`);
      lines.push(`1 16 20 0 0 1 0 0 0 1 0 0 0 1 m${i + 1}.ldr`);
      lines.push('0 NOFILE');
    }
    lines.push('0 FILE m31.ldr');
    lines.push('1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat');
    lines.push('0 NOFILE');
    const dagBomb = lines.join('\n');

    // Default placeholder policy hits maxInstances (100_000) immediately without OOM
    const t0 = performance.now();
    assert.throws(() => importLDrawAssembly(dagBomb), LDrawFormatError);
    assert.ok(performance.now() - t0 < 100, 'default placeholder DAG rejection must complete in < 100 ms');
    // Custom tight maxInstances budget also triggers cleanly
    assert.throws(() => importLDrawAssembly(dagBomb, { maxInstances: 64 }), /maxInstances/i);
    // Even under missingPartPolicy: 'skip' with default maxInstances, O(V+E) pre-pass aborts promptly (< 100 ms)
    const tSkip = performance.now();
    assert.throws(
      () => importLDrawAssembly(dagBomb, { missingPartPolicy: 'skip' }),
      LDrawFormatError,
    );
    assert.ok(performance.now() - tSkip < 100, 'skip-policy default-budget DAG rejection must complete in < 100 ms');
  });

  it('#5182: measureLDrawRoundTripErrorMm sorts original by canonical step order and verifies partId/colorCode equality', () => {
    const unsorted = [
      { partId: '3001.DAT', colorCode: 4, step: 3, positionMm: [100, 0, 0] },
      { partId: '3002.dat', colorCode: 1, step: 1, positionMm: [0, 0, 0] },
      { partId: '3005.dat', step: 1, positionMm: [8, 0, 0] },
    ];
    const reimp = importLDrawAssembly(exportLDrawAssembly(unsorted));
    const err = measureLDrawRoundTripErrorMm(unsorted, reimp.instances);
    assert.equal(err.instanceCountMatches, true);
    assert.equal(err.stepsMatch, true);
    assert.equal(err.partIdsMatch, true);
    assert.equal(err.colorCodesMatch, true);
    assert.ok(err.maxPositionErrorMm < 1e-4, `maxPositionErrorMm=${err.maxPositionErrorMm}`);
    assert.ok(err.maxMatrixElementError < 1e-4, `maxMatrixElementError=${err.maxMatrixElementError}`);

    // Mismatched partId / colorCode must be detected
    const tampered = reimp.instances.map((inst, i) => (i === 0 ? { ...inst, partId: '9999.dat', colorCode: 99 } : inst));
    const bad = measureLDrawRoundTripErrorMm(unsorted, tampered);
    assert.equal(bad.partIdsMatch, false);
    assert.equal(bad.colorCodesMatch, false);
  });
});
