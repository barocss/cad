import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { renderPictureView } from '@barocss/cad-agent/views';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { withParameters } from '@barocss/cad-model/engine/parameters';
import {
  DEFAULT_PASS1_MIN_SILHOUETTE_IOU,
  FIT_PARAMETERS_SCHEMA,
  createFittedPhotoReconstructor,
  fitParametersToPicture,
} from '../src/fitParametersToPicture.ts';
import { detectImageFormat } from '../src/imageCodec.ts';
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

describe('fitParametersToPicture Reverse-CAD parameter fitter', () => {
  it('converges Pass 1 outer silhouette blockout and Pass 2 inner hole 1px edges from perturbed initial guesses and emits diff + edge overlay PNGs', async () => {
    const plateSpec = getBuiltInPhotoToPartCorpusCases().find(c => c.id === 'simple-mounting-plate')!;
    const refPhoto = await renderCorpusReferencePhotoPng(plateSpec, 160);
    const perturbedDoc = withParameters(plateSpec.buildReferenceParametricDoc(), {
      plate_wid: 30,
      plate_thk: 15,
      hole_r: 2.5,
    });

    const dir = mkdtempSync(join(tmpdir(), 'barocss-fit-params-plate-'));
    try {
      const diffPath = join(dir, 'plate-diff.png');
      const overlayPath = join(dir, 'plate-edge-overlay.png');

      const report = await fitParametersToPicture(perturbedDoc, {
        referenceBytes: refPhoto.bytes,
        view: plateSpec.view,
        renderSize: 160,
        diffOut: diffPath,
        edgeOverlayOut: overlayPath,
        parameters: [
          { name: 'plate_wid', min: 24, max: 56, initial: 30, pass: 1, minStepMm: 0.25 },
          { name: 'plate_thk', min: 6, max: 22, initial: 15, pass: 1, minStepMm: 0.25 },
          { name: 'hole_r', min: 2, max: 6, initial: 2.5, pass: 2, minStepMm: 0.25 },
        ],
      });

      assert.equal(report.schema, FIT_PARAMETERS_SCHEMA);
      assert.equal(report.ok, true);
      assert.equal(report.pass1GatePassed, true);
      assert.equal(report.pass2Executed, true);
      assert.equal(report.completed, true);
      assert.equal(report.blocker, undefined);
      assert.equal(report.minPass1IoU, DEFAULT_PASS1_MIN_SILHOUETTE_IOU);
      assert.match(report.revision, /^[a-f0-9]{16}$/);
      assert.match(report.digest, /^[a-f0-9]{64}$/);

      assert.ok(
        report.finalMetrics.meanSilhouetteIoU > report.initialMetrics.meanSilhouetteIoU,
        `expected silhouetteIoU improvement (${report.initialMetrics.meanSilhouetteIoU} -> ${report.finalMetrics.meanSilhouetteIoU})`,
      );
      assert.ok(
        report.finalMetrics.meanSilhouetteIoU >= 0.96,
        `expected final silhouetteIoU >= 0.96, got ${report.finalMetrics.meanSilhouetteIoU}`,
      );
      assert.ok(
        report.finalMetrics.pass2Loss < report.pass1Metrics.pass2Loss,
        `expected Pass 2 to reduce inner-edge pass2Loss (${report.pass1Metrics.pass2Loss} -> ${report.finalMetrics.pass2Loss})`,
      );
      assert.ok(Math.abs(report.fittedParameters.plate_wid - 40) <= 1.0, `plate_wid=${report.fittedParameters.plate_wid}`);
      assert.ok(Math.abs(report.fittedParameters.plate_thk - 10) <= 1.0, `plate_thk=${report.fittedParameters.plate_thk}`);
      assert.ok(Math.abs(report.fittedParameters.hole_r - 4) <= 0.5, `hole_r=${report.fittedParameters.hole_r}`);

      assert.equal(existsSync(diffPath), true);
      assert.equal(existsSync(overlayPath), true);
      assert.equal(detectImageFormat(readFileSync(diffPath)), 'png');
      assert.equal(detectImageFormat(readFileSync(overlayPath)), 'png');
      assert.match(report.views[0]!.diffImageSha256 ?? '', /^[a-f0-9]{64}$/);
      assert.match(report.views[0]!.edgeOverlaySha256 ?? '', /^[a-f0-9]{64}$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recovers 5 perturbed parameters across multi-view (front + top) projections and passes createFittedPhotoReconstructor history propagation', async () => {
    const flangeSpec = getBuiltInPhotoToPartCorpusCases().find(c => c.id === 'bracket-stepped-flange')!;
    const gtDoc = flangeSpec.buildGroundTruthDoc();
    const gtEv = evaluateDoc(gtDoc, 0, 8, false);
    assert.equal(gtEv.ok, true);
    if (!gtEv.ok) return;

    const renderSize = 128;
    const padding = Math.max(12, Math.round(renderSize * 0.06));
    const frontRef = await renderPictureView(gtDoc, gtEv.bodies, { view: 'front', size: renderSize, padding });
    const topRef = await renderPictureView(gtDoc, gtEv.bodies, { view: 'top', size: renderSize, padding });
    assert.ok(typeof frontRef !== 'string' && typeof topRef !== 'string');

    const perturbedFlange = withParameters(flangeSpec.buildReferenceParametricDoc(), {
      base_d: 58,
      base_h: 12,
      boss_total_h: 18,
      boss_r: 14,
      bore_r: 4,
    });

    const multiFitted = await fitParametersToPicture(perturbedFlange, {
      renderSize,
      padding,
      views: [
        { id: 'front', view: 'front', referenceBytes: frontRef.png, weight: 1 },
        { id: 'top', view: 'top', referenceBytes: topRef.png, weight: 1 },
      ],
      parameters: [
        { name: 'base_d', min: 46, max: 62, initial: 58, pass: 1, minStepMm: 0.5 },
        { name: 'base_h', min: 5, max: 13, initial: 12, pass: 1, minStepMm: 0.5 },
        { name: 'boss_total_h', min: 15, max: 31, initial: 18, pass: 1, minStepMm: 0.5 },
        { name: 'boss_r', min: 12, max: 20, initial: 14, pass: 1, minStepMm: 0.5 },
        { name: 'bore_r', min: 3, max: 11, initial: 4, pass: 2, minStepMm: 0.5 },
      ],
    });

    assert.equal(multiFitted.completed, true);
    assert.equal(multiFitted.views.length, 2);
    assert.ok(multiFitted.finalMetrics.meanSilhouetteIoU >= 0.97, `meanIoU=${multiFitted.finalMetrics.meanSilhouetteIoU}`);
    assert.ok(multiFitted.finalMetrics.meanWithin2PxRatio >= 0.95, `within2Px=${multiFitted.finalMetrics.meanWithin2PxRatio}`);
    assert.ok(Math.abs(multiFitted.fittedParameters.base_d - 50) <= 1.0);
    assert.ok(Math.abs(multiFitted.fittedParameters.base_h - 8) <= 1.0);
    assert.ok(Math.abs(multiFitted.fittedParameters.boss_total_h - 22) <= 1.0);
    assert.ok(Math.abs(multiFitted.fittedParameters.boss_r - 18) <= 1.0);
    assert.ok(Math.abs(multiFitted.fittedParameters.bore_r - 7) <= 1.0);

    // Plug createFittedPhotoReconstructor directly into runPhotoToPartCorpus and verify downstream history-edit propagation
    const reconstructor = createFittedPhotoReconstructor(spec => {
      if (spec.id === 'simple-mounting-plate') {
        return {
          doc: withParameters(spec.buildReferenceParametricDoc(), { plate_wid: 32, plate_thk: 14, hole_r: 2.5 }),
          parameters: [
            { name: 'plate_wid', min: 24, max: 56, initial: 32, pass: 1, minStepMm: 0.25 },
            { name: 'plate_thk', min: 6, max: 22, initial: 14, pass: 1, minStepMm: 0.1 },
            { name: 'hole_r', min: 2, max: 6, initial: 2.5, pass: 2, minStepMm: 0.25 },
          ],
        };
      }
      return {
        doc: withParameters(spec.buildReferenceParametricDoc(), { base_d: 58, boss_total_h: 18, boss_r: 14, bore_r: 4 }),
        parameters: [
          { name: 'base_d', min: 46, max: 62, initial: 58, pass: 1, minStepMm: 0.25 },
          { name: 'boss_total_h', min: 14, max: 30, initial: 18, pass: 1, minStepMm: 0.1 },
          { name: 'boss_r', min: 12, max: 20, initial: 14, pass: 1, minStepMm: 0.25 },
          { name: 'bore_r', min: 3, max: 11, initial: 4, pass: 2, minStepMm: 0.25 },
        ],
      };
    });

    const corpusReport = await runPhotoToPartCorpus({
      caseIds: ['simple-mounting-plate', 'bracket-stepped-flange'],
      renderSize: 160,
      reconstructCase: reconstructor,
    });
    assert.equal(corpusReport.evaluation.total, 2);
    assert.equal(corpusReport.evaluation.completed, 2);
    for (const c of corpusReport.cases) {
      assert.equal(c.completed, true, `${c.caseId} failed: ${JSON.stringify(c.bottleneckNotes)}`);
      assert.equal(c.historyEdit.propagated, true);
    }
  });

  it('rejects topology-breaking candidate probes safely, fails closed when Pass 1 silhouette gate cannot be met, and blocks prototype pollution', async () => {
    const lBracketSpec = getBuiltInPhotoToPartCorpusCases().find(c => c.id === 'simple-l-bracket')!;
    const gtLDoc = lBracketSpec.buildGroundTruthDoc();
    const gtLEv = evaluateDoc(gtLDoc, 0, 8, false);
    assert.equal(gtLEv.ok, true);
    if (!gtLEv.ok) return;

    const topLPhoto = await renderPictureView(gtLDoc, gtLEv.bodies, { view: 'top', size: 128, padding: 12 });
    assert.ok(typeof topLPhoto !== 'string');

    // 1. Wide upper bound (max=75 > leg_x=60) forces +step probe (43 + 32 = 75) into a self-intersecting L-polygon,
    // which must be rejected cleanly via checkDocument/evaluateDoc while still converging to wall_t = 12.
    const wideBoundResult = await fitParametersToPicture(
      withParameters(lBracketSpec.buildReferenceParametricDoc(), { wall_t: 43 }),
      {
        referenceBytes: topLPhoto.png,
        view: 'top',
        renderSize: 128,
        padding: 12,
        parameters: [
          { name: 'wall_t', min: 11, max: 75, initial: 43, pass: 1, initialStepFraction: 0.5, minStepMm: 0.5 },
        ],
      },
    );
    assert.ok(
      wideBoundResult.rejectedInvalidCandidates >= 1,
      `expected >= 1 rejected self-intersecting candidate, got ${wideBoundResult.rejectedInvalidCandidates}`,
    );
    assert.equal(wideBoundResult.completed, true);
    assert.ok(Math.abs(wideBoundResult.fittedParameters.wall_t - 12) <= 0.5, `wall_t=${wideBoundResult.fittedParameters.wall_t}`);

    // 2. Solid un-notched block against L-bracket top silhouette (~0.38 max IoU < 0.85) MUST fail closed at Pass 1 gate without running Pass 2
    const solidBlock = emptyDoc();
    solidBlock.parameters = { w: 45, d: 45, h: 10 };
    solidBlock.nodes = [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'w' }, { parameter: 'd' }] },
      { kind: 'extrude', sketch: 0, height: { parameter: 'h' } },
    ];
    const gateFailReport = await fitParametersToPicture(solidBlock, {
      referenceBytes: topLPhoto.png,
      view: 'top',
      renderSize: 128,
      padding: 12,
      minPass1IoU: 0.85,
      parameters: [
        { name: 'w', min: 30, max: 70, initial: 45, pass: 1, minStepMm: 2 },
        { name: 'd', min: 30, max: 70, initial: 45, pass: 1, minStepMm: 2 },
        { name: 'h', min: 5, max: 20, initial: 10, pass: 2, minStepMm: 2 },
      ],
    });
    assert.equal(gateFailReport.pass1GatePassed, false);
    assert.equal(gateFailReport.pass2Executed, false);
    assert.equal(gateFailReport.completed, false);
    assert.ok(gateFailReport.blocker === 'visual_mismatch' || gateFailReport.blocker === 'dimension_estimation');
    assert.equal(gateFailReport.fittedParameters.h, 10, 'Pass 2 parameter must remain untouched when Pass 1 gate fails');

    // 3. Input validation & prototype-pollution refusals
    await assert.rejects(
      () =>
        fitParametersToPicture(solidBlock, {
          referenceBytes: topLPhoto.png,
          parameters: [{ name: 'missing_param', min: 1, max: 10 }],
        }),
      /does not exist in doc\.parameters/,
    );
    await assert.rejects(
      () =>
        fitParametersToPicture(solidBlock, {
          referenceBytes: topLPhoto.png,
          parameters: [{ name: 'w', min: 50, max: 20 }],
        }),
      /min < max/,
    );
    const poisonedOpts = JSON.parse('{"__proto__":{"polluted":1},"parameters":[{"name":"w","min":10,"max":50}]}');
    await assert.rejects(
      () => fitParametersToPicture(solidBlock, poisonedOpts),
      /forbidden prototype-polluting key/,
    );
  });

  it('#6606 rejects unreferenced parameters upfront, warns & short-circuits geometrically inert parameters, guards Pass 2 silhouette floor, and keeps evaluations invariant across artifact output', async () => {
    const plateSpec = getBuiltInPhotoToPartCorpusCases().find(c => c.id === 'simple-mounting-plate')!;
    const refPhoto = await renderCorpusReferencePhotoPng(plateSpec, 128);

    // 1a. Constant-folded / unreferenced parameter in doc.parameters must be rejected upfront (zero silent spin)
    const bakedDoc = emptyDoc();
    bakedDoc.parameters = { baked_w: 80, baked_h: 10 };
    bakedDoc.nodes = [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
      { kind: 'extrude', sketch: 0, height: 10 },
    ];
    await assert.rejects(
      () =>
        fitParametersToPicture(bakedDoc, {
          referenceBytes: refPhoto.bytes,
          view: plateSpec.view,
          renderSize: 128,
          parameters: [{ name: 'baked_w', min: 40, max: 120 }],
        }),
      /is not referenced by any node/,
    );

    // 1b. Parameter referenced ONLY by another unused parameter expression is still rejected upfront
    const deadChainDoc = emptyDoc();
    deadChainDoc.parameters = { raw_w: 40, derived_w: 80 };
    deadChainDoc.parameterExpressions = { derived_w: 'raw_w * 2' };
    deadChainDoc.nodes = [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
      { kind: 'extrude', sketch: 0, height: 10 },
    ];
    await assert.rejects(
      () =>
        fitParametersToPicture(deadChainDoc, {
          referenceBytes: refPhoto.bytes,
          view: plateSpec.view,
          renderSize: 128,
          parameters: [{ name: 'raw_w', min: 20, max: 60 }],
        }),
      /is not referenced by any node/,
    );

    // 1c. Transitive parameter via parameterExpressions feeding doc.nodes MUST still be accepted and optimize cleanly
    const transitiveDoc = emptyDoc();
    transitiveDoc.parameters = { half_w: 25, full_w: 50 };
    transitiveDoc.parameterExpressions = { full_w: 'half_w * 2' };
    transitiveDoc.nodes = [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'full_w' }, 40] },
      { kind: 'extrude', sketch: 0, height: 10 },
    ];
    const gtTransEv = evaluateDoc(
      withParameters(transitiveDoc, { half_w: 40 }),
      0,
      8,
      false,
    );
    assert.equal(gtTransEv.ok, true);
    if (!gtTransEv.ok) return;
    const transRef = await renderPictureView(
      withParameters(transitiveDoc, { half_w: 40 }),
      gtTransEv.bodies,
      { view: 'top', size: 128, padding: 12 },
    );
    assert.ok(typeof transRef !== 'string');
    const transRes = await fitParametersToPicture(transitiveDoc, {
      referenceBytes: transRef.png,
      view: 'top',
      renderSize: 128,
      padding: 12,
      parameters: [{ name: 'half_w', min: 20, max: 60, initial: 25, pass: 1, minStepMm: 1 }],
    });
    assert.equal(transRes.completed, true);
    assert.ok(Math.abs(transRes.fittedParameters.half_w - 40) <= 1.5, `half_w=${transRes.fittedParameters.half_w}`);

    // 1d. Syntactically referenced but geometrically inert parameter (cancelling expr `inert - inert + 80`)
    // must be detected via identical geometryDigest on iter 1, emit a warning note, and terminate without spinning.
    const inertDoc = emptyDoc();
    inertDoc.parameters = { inert_p: 30 };
    inertDoc.nodes = [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ expr: 'inert_p - inert_p + 80' }, 40] },
      { kind: 'extrude', sketch: 0, height: 10 },
    ];
    const inertRes = await fitParametersToPicture(inertDoc, {
      referenceBytes: transRef.png,
      view: 'top',
      renderSize: 128,
      padding: 12,
      maxIterationsPerPass: 20,
      parameters: [{ name: 'inert_p', min: 10, max: 60, initial: 30, pass: 1, minStepMm: 0.1 }],
    });
    assert.ok(
      inertRes.notes.some(n => /inert_p/.test(n) && /identical geometry digest/i.test(n)),
      `expected identical-geometry-digest warning note, got: ${JSON.stringify(inertRes.notes)}`,
    );
    assert.equal(
      inertRes.evaluations,
      3,
      `expected inert parameter to stop after initial + 2 iter-1 probes (3 evals across both passes), got ${inertRes.evaluations}`,
    );

    // 2. Pass 2 silhouette regression guard:
    // Adversarial coupled model: Pass 2 parameter `boss_r` improves inner-edge match to reference boss (r=14)
    // while simultaneously shrinking outer plate width (`80 - (boss_r - 4) * 2.5`) so silhouetteIoU drops below
    // minPass1IoU=0.95. Pass 2 MUST reject any candidate whose silhouetteIoU < minPass1IoU and stay completed=true.
    const refBossDoc = emptyDoc();
    refBossDoc.nodes = [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
      { kind: 'extrude', sketch: 0, height: 10 },
      { kind: 'sketch', profile: 'circle', center: [40, 20], radius: 14 },
      { kind: 'extrude', sketch: 2, height: 18 },
    ];
    const refBossEv = evaluateDoc(refBossDoc, 0, 8, false);
    assert.equal(refBossEv.ok, true);
    if (!refBossEv.ok) return;
    const refBossImg = await renderPictureView(refBossDoc, refBossEv.bodies, { view: 'top', size: 128, padding: 12 });
    assert.ok(typeof refBossImg !== 'string');

    const coupledDoc = emptyDoc();
    coupledDoc.parameters = { boss_r: 4, plate_l: 80 };
    coupledDoc.parameterExpressions = { plate_l: '80 - (boss_r - 4) * 2.5' };
    coupledDoc.nodes = [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'plate_l' }, 40] },
      { kind: 'extrude', sketch: 0, height: 10 },
      { kind: 'sketch', profile: 'circle', center: [40, 20], radius: { parameter: 'boss_r' } },
      { kind: 'extrude', sketch: 2, height: 18 },
    ];
    const regGuardFloor = 0.95;
    const regGuardReport = await fitParametersToPicture(coupledDoc, {
      referenceBytes: refBossImg.png,
      view: 'top',
      renderSize: 128,
      padding: 12,
      minPass1IoU: regGuardFloor,
      parameters: [{ name: 'boss_r', min: 4, max: 16, initial: 4, pass: 2, minStepMm: 1 }],
    });
    assert.equal(regGuardReport.pass1GatePassed, true);
    assert.equal(regGuardReport.pass2Executed, true);
    assert.equal(regGuardReport.completed, true);
    assert.ok(
      regGuardReport.finalMetrics.meanSilhouetteIoU >= regGuardFloor,
      `Pass 2 regressed silhouetteIoU=${regGuardReport.finalMetrics.meanSilhouetteIoU} < ${regGuardFloor}`,
    );
    for (const entry of regGuardReport.trace) {
      if (entry.pass === 2) {
        assert.ok(
          entry.meanSilhouetteIoU >= regGuardFloor,
          `Pass 2 iter ${entry.iteration} regressed silhouetteIoU=${entry.meanSilhouetteIoU} < ${regGuardFloor}`,
        );
      }
    }

    // 3. Artifact output isolation: identical run WITH diffOut + edgeOverlayOut must NOT increment evaluations or cacheHits
    const perturbedPlate = withParameters(plateSpec.buildReferenceParametricDoc(), {
      plate_wid: 36,
      plate_thk: 12,
      hole_r: 2.5,
    });
    const minPass1Floor = 0.90;
    const noArtReport = await fitParametersToPicture(perturbedPlate, {
      referenceBytes: refPhoto.bytes,
      view: plateSpec.view,
      renderSize: 128,
      minPass1IoU: minPass1Floor,
      parameters: [
        { name: 'plate_wid', min: 24, max: 56, initial: 36, pass: 1, minStepMm: 0.5 },
        { name: 'plate_thk', min: 6, max: 22, initial: 12, pass: 1, minStepMm: 0.5 },
        { name: 'hole_r', min: 2, max: 6, initial: 2.5, pass: 2, minStepMm: 0.5 },
      ],
    });
    const dir = mkdtempSync(join(tmpdir(), 'barocss-fit-params-6606-'));
    try {
      const diffPath = join(dir, 'diff.png');
      const overlayPath = join(dir, 'overlay.png');
      const withArtReport = await fitParametersToPicture(perturbedPlate, {
        referenceBytes: refPhoto.bytes,
        view: plateSpec.view,
        renderSize: 128,
        minPass1IoU: minPass1Floor,
        diffOut: diffPath,
        edgeOverlayOut: overlayPath,
        parameters: [
          { name: 'plate_wid', min: 24, max: 56, initial: 36, pass: 1, minStepMm: 0.5 },
          { name: 'plate_thk', min: 6, max: 22, initial: 12, pass: 1, minStepMm: 0.5 },
          { name: 'hole_r', min: 2, max: 6, initial: 2.5, pass: 2, minStepMm: 0.5 },
        ],
      });
      assert.equal(withArtReport.evaluations, noArtReport.evaluations);
      assert.equal(withArtReport.cacheHits, noArtReport.cacheHits);
      assert.deepEqual(withArtReport.fittedParameters, noArtReport.fittedParameters);
      assert.equal(existsSync(diffPath), true);
      assert.equal(existsSync(overlayPath), true);
      assert.match(withArtReport.views[0]!.diffImageSha256 ?? '', /^[a-f0-9]{64}$/);
      assert.match(withArtReport.views[0]!.edgeOverlaySha256 ?? '', /^[a-f0-9]{64}$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
