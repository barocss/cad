import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import {
  PHOTO_TO_PART_CORPUS_CASE_IDS,
  PHOTO_TO_PART_CORPUS_SCHEMA,
  evaluatePhotoToPartCorpus,
  getBuiltInPhotoToPartCorpusCases,
  renderCorpusReferencePhotoPng,
  runPhotoToPartCase,
  runPhotoToPartCorpus,
} from '../src/photoToPartEval.ts';

describe('evaluatePhotoToPartCorpus (#4824)', () => {
  it('computes completion rates, tier averages, and sorted blocker counts', () => {
    const report = evaluatePhotoToPartCorpus([
      {
        caseId: 'plate-01',
        difficulty: 'simple',
        featureCount: 3,
        compareError: 0.02,
        maxAllowedError: 0.05,
        historyPropagated: true,
      },
      {
        caseId: 'bracket-01',
        difficulty: 'bracket',
        featureCount: 7,
        compareError: 0.04,
        maxAllowedError: 0.05,
        historyPropagated: true,
      },
      {
        caseId: 'housing-01',
        difficulty: 'housing',
        featureCount: 12,
        compareError: 0.14,
        maxAllowedError: 0.05,
        historyPropagated: false,
        blocker: 'curved_surface_sketch',
      },
    ]);

    assert.equal(report.total, 3);
    assert.equal(report.completed, 2);
    assert.ok(Math.abs(report.completionRate - 2 / 3) < 1e-9);
    assert.equal(report.byDifficulty.simple.completionRate, 1);
    assert.equal(report.byDifficulty.bracket.completionRate, 1);
    assert.equal(report.byDifficulty.housing.completionRate, 0);
    assert.deepEqual(report.blockerCounts, [{ blocker: 'curved_surface_sketch', count: 1 }]);
  });

  it('validates invalid errors and non-array inputs with RangeError', () => {
    assert.throws(
      () => evaluatePhotoToPartCorpus('invalid' as unknown as []),
      /must be an array/,
    );
    assert.throws(
      () =>
        evaluatePhotoToPartCorpus([
          {
            caseId: 'bad-01',
            difficulty: 'simple',
            featureCount: 2,
            compareError: Number.NaN,
            maxAllowedError: 0.05,
            historyPropagated: true,
          },
        ]),
      /compareError must be a finite non-negative number/,
    );
  });

  it('runs the full 6-case tiered photo-to-parametric corpus with comparePicture and real history-edit propagation', async () => {
    const report = await runPhotoToPartCorpus({ renderSize: 192 });
    assert.equal(report.schema, PHOTO_TO_PART_CORPUS_SCHEMA);
    assert.equal(report.renderSize, 192);
    assert.equal(report.alignMode, 'bbox-fit');
    assert.match(report.digest, /^[a-f0-9]{64}$/);
    assert.deepEqual(
      report.cases.map(c => c.caseId),
      [...PHOTO_TO_PART_CORPUS_CASE_IDS],
    );

    assert.equal(report.evaluation.total, 6);
    assert.equal(report.evaluation.completed, 6);
    assert.equal(report.evaluation.completionRate, 1);
    assert.equal(report.evaluation.byDifficulty.simple.total, 2);
    assert.equal(report.evaluation.byDifficulty.simple.completed, 2);
    assert.equal(report.evaluation.byDifficulty.bracket.total, 2);
    assert.equal(report.evaluation.byDifficulty.bracket.completed, 2);
    assert.equal(report.evaluation.byDifficulty.housing.total, 2);
    assert.equal(report.evaluation.byDifficulty.housing.completed, 2);
    assert.deepEqual(report.evaluation.blockerCounts, []);

    for (const c of report.cases) {
      assert.equal(c.completed, true, `${c.caseId} failed: ${JSON.stringify(c.bottleneckNotes)}`);
      assert.equal(c.checkPassed, true, `${c.caseId} baseline check failed`);
      assert.equal(c.historyEdit.rebuildCheckPassed, true, `${c.caseId} post-edit check failed`);
      assert.equal(c.historyEdit.propagated, true, `${c.caseId} history propagation failed`);
      assert.ok(c.featureCount >= 3, `${c.caseId} expected >= 3 features`);
      assert.ok(c.sketchCount >= 1, `${c.caseId} expected >= 1 sketch`);
      assert.ok(c.parameterCount >= 4, `${c.caseId} expected >= 4 named parameters`);
      assert.ok(c.silhouetteIoU >= 0.95, `${c.caseId} silhouetteIoU=${c.silhouetteIoU}`);
      assert.ok(c.compareError <= c.maxAllowedError, `${c.caseId} compareError=${c.compareError}`);
      assert.ok(c.nominalVolumeMm3 !== null && c.nominalVolumeMm3 > 0);
      assert.ok(c.historyEdit.volumeDeltaMm3 !== null && c.historyEdit.volumeDeltaMm3 > 0);
      assert.ok(c.historyEdit.bboxAxisDeltaMm !== null && c.historyEdit.bboxAxisDeltaMm > 0);
      assert.match(c.referencePhotoSha256, /^[a-f0-9]{64}$/);
      assert.ok(c.referencePhotoBytes > 100);
    }
  });

  it('produces bit-exact deterministic report digests and reference photo hashes across repeated runs', async () => {
    const r1 = await runPhotoToPartCorpus({
      caseIds: ['simple-mounting-plate', 'bracket-stepped-flange'],
      renderSize: 160,
    });
    const r2 = await runPhotoToPartCorpus({
      caseIds: ['simple-mounting-plate', 'bracket-stepped-flange'],
      renderSize: 160,
    });
    assert.equal(r1.digest, r2.digest);
    assert.deepEqual(r1.evaluation, r2.evaluation);
    assert.equal(r1.cases[0]!.referencePhotoSha256, r2.cases[0]!.referencePhotoSha256);
    assert.equal(r1.cases[1]!.referencePhotoSha256, r2.cases[1]!.referencePhotoSha256);
  });

  it('detects and classifies structured bottlenecks (history_propagation, dimension_estimation, curved_surface_sketch)', async () => {
    const report = await runPhotoToPartCorpus({
      caseIds: ['simple-mounting-plate', 'simple-l-bracket', 'bracket-stepped-flange'],
      renderSize: 160,
      reconstructCase: spec => {
        if (spec.id === 'simple-mounting-plate') {
          // Static hardcoded extrude (matches photo silhouette 100%, but breaks parametric history propagation!)
          const doc = emptyDoc();
          doc.parameters = { plate_thk: 10 };
          doc.nodes = [
            { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
            { kind: 'extrude', sketch: 0, height: 10 },
            { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [14, 20], radius: 4 },
            { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [66, 20], radius: 4 },
          ];
          return doc;
        }
        if (spec.id === 'simple-l-bracket') {
          // Wrong dimensional aspect ratio (flat thin bar instead of L-bracket) -> dimension_estimation / visual_mismatch
          const doc = emptyDoc();
          doc.parameters = { depth_z: 24 };
          doc.nodes = [
            { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [140, 12] },
            { kind: 'extrude', sketch: 0, height: { parameter: 'depth_z' } },
          ];
          return doc;
        }
        // Broken curved circular sketch (zero radius) -> curved_surface_sketch
        const broken = emptyDoc();
        broken.parameters = { boss_total_h: 22 };
        broken.nodes = [
          { kind: 'sketch', profile: 'circle', center: [35, 25], radius: 0 },
          { kind: 'extrude', sketch: 0, height: { parameter: 'boss_total_h' } },
        ];
        return broken;
      },
    });

    assert.equal(report.evaluation.total, 3);
    assert.equal(report.evaluation.completed, 0);
    assert.equal(report.evaluation.completionRate, 0);

    const byId = new Map(report.cases.map(c => [c.caseId, c]));
    const staticPlate = byId.get('simple-mounting-plate')!;
    assert.equal(staticPlate.checkPassed, true);
    assert.ok(staticPlate.silhouetteIoU >= 0.98, 'static plate matches silhouette');
    assert.equal(staticPlate.historyEdit.propagated, false);
    assert.equal(staticPlate.historyEdit.volumeDeltaMm3, 0);
    assert.equal(staticPlate.completed, false);
    assert.equal(staticPlate.blocker, 'history_propagation');

    const badRatio = byId.get('simple-l-bracket')!;
    assert.equal(badRatio.completed, false);
    assert.ok(badRatio.compareError > badRatio.maxAllowedError);
    assert.ok(badRatio.blocker === 'dimension_estimation' || badRatio.blocker === 'visual_mismatch');

    const brokenCurve = byId.get('bracket-stepped-flange')!;
    assert.equal(brokenCurve.checkPassed, false);
    assert.equal(brokenCurve.completed, false);
    assert.equal(brokenCurve.blocker, 'curved_surface_sketch');

    assert.equal(report.evaluation.blockerCounts.reduce((acc, b) => acc + b.count, 0), 3);
  });

  it('enforces strict input validation and rejects NaN, duplicates, and prototype-polluting keys', async () => {
    const forbiddenKeys = ['__proto__', 'constructor', 'prototype'] as const;

    // Duplicate caseId & non-boolean historyPropagated & invalid blocker in evaluatePhotoToPartCorpus
    assert.throws(
      () =>
        evaluatePhotoToPartCorpus([
          { caseId: 'dup', difficulty: 'simple', featureCount: 2, compareError: 0.01, maxAllowedError: 0.05, historyPropagated: true },
          { caseId: 'dup', difficulty: 'simple', featureCount: 2, compareError: 0.01, maxAllowedError: 0.05, historyPropagated: true },
        ]),
      /duplicated/,
    );
    assert.throws(
      () =>
        evaluatePhotoToPartCorpus([
          { caseId: 'bad-bool', difficulty: 'simple', featureCount: 2, compareError: 0.01, maxAllowedError: 0.05, historyPropagated: 'yes' as unknown as boolean },
        ]),
      /historyPropagated must be a boolean/,
    );
    assert.throws(
      () =>
        evaluatePhotoToPartCorpus([
          { caseId: 'bad-blocker', difficulty: 'simple', featureCount: 2, compareError: 0.01, maxAllowedError: 0.05, historyPropagated: true, blocker: 'bogus' as never },
        ]),
      /blocker is unsupported/,
    );

    const spec0 = getBuiltInPhotoToPartCorpusCases()[0]!;
    for (const key of forbiddenKeys) {
      assert.throws(
        () =>
          evaluatePhotoToPartCorpus([
            { caseId: key, difficulty: 'simple', featureCount: 2, compareError: 0.01, maxAllowedError: 0.05, historyPropagated: true },
          ]),
        /forbidden prototype-polluting key/,
      );
      const badCaseObj = JSON.parse(
        `{"caseId":"ok-1","difficulty":"simple","featureCount":2,"compareError":0.01,"maxAllowedError":0.05,"historyPropagated":true,"${key}":1}`,
      );
      assert.throws(() => evaluatePhotoToPartCorpus([badCaseObj]), /forbidden prototype-polluting key/);

      const badOpts = JSON.parse(`{"${key}":1}`);
      await assert.rejects(() => runPhotoToPartCorpus(badOpts), /forbidden prototype-polluting key/);
      await assert.rejects(() => runPhotoToPartCase(spec0, badOpts), /forbidden prototype-polluting key/);
      await assert.rejects(
        () => runPhotoToPartCorpus({ caseIds: [key as never] }),
        /forbidden prototype-polluting key/,
      );
    }

    // Invalid renderSize, NaN maxAllowedErrorOverride, unknown/duplicate caseIds, invalid difficulties
    await assert.rejects(() => runPhotoToPartCorpus({ renderSize: Number.NaN }), /renderSize/);
    await assert.rejects(() => runPhotoToPartCorpus({ renderSize: 32 }), /renderSize/);
    await assert.rejects(() => runPhotoToPartCorpus({ maxAllowedErrorOverride: Number.POSITIVE_INFINITY }), /maxAllowedError/);
    await assert.rejects(() => runPhotoToPartCorpus({ maxAllowedErrorOverride: -0.1 }), /maxAllowedError/);
    await assert.rejects(() => runPhotoToPartCorpus({ caseIds: ['does-not-exist' as never] }), /Unknown photo-to-part corpus caseId/);
    await assert.rejects(
      () => runPhotoToPartCorpus({ caseIds: ['simple-mounting-plate', 'simple-mounting-plate'] }),
      /Duplicate caseId/,
    );
    await assert.rejects(() => runPhotoToPartCorpus({ difficulties: ['impossible' as never] }), /difficulties\[0\]/);
    await assert.rejects(() => renderCorpusReferencePhotoPng(spec0, Number.NaN), /renderSize/);

    // R2 hardening: non-function reconstructCase fails upfront with RangeError (never raw TypeError)
    await assert.rejects(
      () => runPhotoToPartCorpus({ caseIds: ['simple-mounting-plate'], reconstructCase: 'not-a-fn' as never }),
      (err: unknown) => err instanceof RangeError && /reconstructCase must be a function/.test(err.message),
    );
    await assert.rejects(
      () => runPhotoToPartCase(spec0, { reconstructCase: 123 as never }),
      (err: unknown) => err instanceof RangeError && /reconstructCase must be a function/.test(err.message),
    );

    // R2 hardening: prototype-polluting keys in reconstructCase return value / doc.parameters and spec objects
    for (const key of forbiddenKeys) {
      await assert.rejects(
        () =>
          runPhotoToPartCase(spec0, {
            renderSize: 64,
            reconstructCase: () => {
              const poisoned = spec0.buildReferenceParametricDoc();
              Object.defineProperty(poisoned.parameters, key, { value: 99, enumerable: true, configurable: true });
              return poisoned;
            },
          }),
        (err: unknown) => err instanceof RangeError && /forbidden prototype-polluting key/.test(err.message),
      );
      await assert.rejects(
        () =>
          runPhotoToPartCase(spec0, {
            renderSize: 64,
            reconstructCase: () => {
              const wrapper: Record<string, unknown> = { doc: spec0.buildReferenceParametricDoc() };
              Object.defineProperty(wrapper, key, { value: 1, enumerable: true, configurable: true });
              return wrapper as never;
            },
          }),
        (err: unknown) => err instanceof RangeError && /forbidden prototype-polluting key/.test(err.message),
      );
      const poisonedSpec = { ...spec0, anchorsMm: JSON.parse(`{"plate_len":80,"${key}":1}`) };
      await assert.rejects(
        () => runPhotoToPartCase(poisonedSpec as never, { renderSize: 64 }),
        (err: unknown) => err instanceof RangeError && /forbidden prototype-polluting key/.test(err.message),
      );
      await assert.rejects(
        () => renderCorpusReferencePhotoPng(poisonedSpec as never, 64),
        (err: unknown) => err instanceof RangeError && /forbidden prototype-polluting key/.test(err.message),
      );
    }
  });
});
