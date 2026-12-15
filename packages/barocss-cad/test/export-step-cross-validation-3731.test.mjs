import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ExportCrossValidationError,
  compareExportGeometryMetrics,
  evaluateCadPart,
  exportStep,
  exportStepAssembly,
  exportStepVerified,
  finishBrepEdges,
  measureBrepsExportMetrics,
  transformBrep,
  verifyStepRoundTrip,
} from '../dist/index.js';
import { createBoxBrep, createCylinderBrep } from '../dist/api/index.js';

function makeScaledStep(stepText, scale) {
  return stepText.replace(
    /CARTESIAN_POINT\('([^']*)',\(([-+0-9.Eed]+),([-+0-9.Eed]+),([-+0-9.Eed]+)\)\)/g,
    (_match, label, x, y, z) =>
      `CARTESIAN_POINT('${label}',(${Number(x) * scale},${Number(y) * scale},${Number(z) * scale}))`,
  );
}

function makeShiftedStep(stepText, dx, dy, dz) {
  return stepText.replace(
    /CARTESIAN_POINT\('([^']*)',\(([-+0-9.Eed]+),([-+0-9.Eed]+),([-+0-9.Eed]+)\)\)/g,
    (_match, label, x, y, z) =>
      `CARTESIAN_POINT('${label}',(${Number(x) + dx},${Number(y) + dy},${Number(z) + dz}))`,
  );
}

test('#3731 exportStepVerified runs self cross-validation by default and passes for box, cylinder, filleted, revolved, and multi-body parts', () => {
  const box = createBoxBrep(20, 30, 40, 'box_3731');
  const cyl = createCylinderBrep(12, 35, 'cyl_3731');
  const namedBox = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    name: 'box_3731_part',
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk_box', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 30] },
      { id: 'ext_box', kind: 'extrude', sketch: 'sk_box', height: 40 },
    ],
  }).outputs[0].brep;
  const edgeName = namedBox.edges.find(e => e.name)?.name;
  assert.ok(edgeName);
  const filleted = finishBrepEdges(namedBox, [edgeName], 2, 'fillet', 'fillet_3731');
  const rev = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    name: 'rev_3731_part',
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk_rev', kind: 'sketch', plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [5, 0], max: [15, 20] },
      { id: 'rev_3731', kind: 'revolve', sketch: 'sk_rev', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    ],
  }).outputs[0].brep;

  for (const [label, input] of [
    ['box', box],
    ['cylinder', cyl],
    ['filleted', filleted],
    ['revolved', rev],
    ['multi-body', [box, transformBrep(cyl, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [60, 0, 0] })]],
  ]) {
    const res = exportStepVerified(input, {
      name: label,
      sourceRevision: `rev-${label}`,
      sha256: `sha-${label}`,
      timestamp: '1970-01-01T00:00:00Z',
    });
    assert.ok(res.text.includes('ISO-10303-21;'), `${label} must emit STEP`);
    assert.ok(res.verification, `${label} must include verification report by default`);
    assert.equal(res.verification.schema, 'barocss-export-cross-validation');
    assert.equal(res.verification.format, 'step');
    assert.equal(res.verification.ok, true, `${label} verification failed: ${JSON.stringify(res.verification.issues)}`);
    assert.equal(res.verification.status, 'passed');
    assert.equal(res.verification.sourceRevision, `rev-${label}`);
    assert.equal(res.verification.sha256, `sha-${label}`);
    assert.equal(res.verification.diffs.solidCountDelta, 0);
    assert.ok(res.verification.diffs.volumeRelErr < 1e-4, `${label} volumeRelErr=${res.verification.diffs.volumeRelErr}`);
    assert.ok(res.verification.diffs.surfaceAreaRelErr < 1e-4, `${label} surfaceAreaRelErr=${res.verification.diffs.surfaceAreaRelErr}`);
    assert.ok(res.verification.diffs.centroidAbsErrMm < 1e-3, `${label} centroidAbsErrMm=${res.verification.diffs.centroidAbsErrMm}`);
    assert.ok(res.verification.diffs.bboxMaxAbsErrMm < 1e-3, `${label} bboxMaxAbsErrMm=${res.verification.diffs.bboxMaxAbsErrMm}`);
    assert.equal(res.verification.reimportedBrepCheck?.valid, true);
  }

  // Opt-out verify: false still works explicitly
  const skipped = exportStepVerified(box, { name: 'box', verify: false });
  assert.ok(skipped.text.includes('ISO-10303-21;'));
  assert.equal(skipped.verification, null);
});

test('#3731 verifyStepRoundTrip supports multi-level STEP assemblies with placed occurrences', () => {
  const part = createBoxBrep(10, 10, 20, 'asm_part');
  const assembly = {
    rootId: 'root',
    definitions: [
      {
        id: 'root',
        name: 'root_asm',
        breps: [],
        occurrences: [
          {
            id: 'occ_a',
            name: 'Part A',
            definitionId: 'part_def',
            placement: { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] },
          },
          {
            id: 'occ_b',
            name: 'Part B',
            definitionId: 'part_def',
            placement: { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [40, 0, 0] },
          },
        ],
      },
      {
        id: 'part_def',
        name: 'Part Def',
        breps: [part],
        occurrences: [],
      },
    ],
  };

  const stepText = exportStepAssembly(assembly, {
    name: 'root_asm',
    timestamp: '1970-01-01T00:00:00Z',
  });
  const report = verifyStepRoundTrip(assembly, stepText, {
    sourceRevision: 'asm-rev-1',
    sha256: 'asm-sha-1',
  });
  assert.equal(report.ok, true, `assembly verification failed: ${JSON.stringify(report.issues)}`);
  assert.equal(report.source.solidCount, 2);
  assert.equal(report.reimported?.solidCount, 2);
  assert.equal(report.diffs?.solidCountDelta, 0);
  assert.ok((report.diffs?.volumeRelErr ?? 1) < 1e-6);
  assert.ok((report.diffs?.centroidAbsErrMm ?? 1) < 1e-6);
});

test('#3731 intentionally corrupted STEP fixtures are deterministically caught with structured codes', () => {
  const box = createBoxBrep(20, 20, 20, 'corrupt_box');
  const goodStep = exportStep(box, { name: 'corrupt_box', timestamp: '1970-01-01T00:00:00Z' });

  // 1. Scale distortion (+10% linear -> +33.1% volume, +21% surface area)
  const scaledStep = makeScaledStep(goodStep, 1.1);
  const scaleReport = verifyStepRoundTrip(box, scaledStep, { sourceRevision: 'rev-scale', sha256: 'sha-scale' });
  assert.equal(scaleReport.ok, false);
  assert.equal(scaleReport.status, 'failed');
  assert.ok(scaleReport.issues.some(i => i.code === 'EXPORT_CROSS_VALIDATION_VOLUME_MISMATCH'));
  assert.ok(scaleReport.issues.some(i => i.code === 'EXPORT_CROSS_VALIDATION_SURFACE_AREA_MISMATCH'));
  assert.ok(scaleReport.issues.some(i => i.code === 'EXPORT_CROSS_VALIDATION_BBOX_MISMATCH'));

  // 2. Rigid translation shift (+5 mm in X -> volume/area unchanged, centroid & bbox fail)
  const shiftedStep = makeShiftedStep(goodStep, 5, 0, 0);
  const shiftReport = verifyStepRoundTrip(box, shiftedStep);
  assert.equal(shiftReport.ok, false);
  assert.equal(shiftReport.diffs?.volumeRelErr, 0);
  assert.ok(shiftReport.issues.some(i => i.code === 'EXPORT_CROSS_VALIDATION_CENTROID_MISMATCH'));
  assert.ok(shiftReport.issues.some(i => i.code === 'EXPORT_CROSS_VALIDATION_BBOX_MISMATCH'));

  // 3. Dropped solid in multi-body export -> solid count mismatch
  const box2 = transformBrep(box, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [50, 0, 0] });
  const missingSolidReport = verifyStepRoundTrip([box, box2], goodStep);
  assert.equal(missingSolidReport.ok, false);
  assert.equal(missingSolidReport.diffs?.solidCountDelta, -1);
  assert.ok(missingSolidReport.issues.some(i => i.code === 'EXPORT_CROSS_VALIDATION_SOLID_COUNT_MISMATCH'));

  // 4. Truncated / syntactically broken STEP -> reimport failed
  const truncatedStep = goodStep.slice(0, Math.floor(goodStep.length / 3));
  const truncReport = verifyStepRoundTrip(box, truncatedStep);
  assert.equal(truncReport.ok, false);
  assert.equal(truncReport.reimported, null);
  assert.equal(truncReport.issues[0]?.code, 'EXPORT_CROSS_VALIDATION_REIMPORT_FAILED');

  // 5. Warn mode still reports ok: false, status: 'warning' (no silent pass!)
  const warnReport = verifyStepRoundTrip(box, scaledStep, { onMismatch: 'warn' });
  assert.equal(warnReport.ok, false);
  assert.equal(warnReport.status, 'warning');
  assert.ok(warnReport.issues.every(i => i.severity === 'warning'));
});

test('#3731 compareExportGeometryMetrics extends cleanly to STL/GLB and rejects invalid inputs upfront', () => {
  const box = createBoxBrep(10, 20, 30, 'mesh_ext');
  const src = measureBrepsExportMetrics([box]);

  const stlOk = compareExportGeometryMetrics('stl', src, src, { sourceRevision: 'r1', sha256: 'abc' });
  assert.equal(stlOk.format, 'stl');
  assert.equal(stlOk.ok, true);
  assert.equal(stlOk.status, 'passed');

  const glbBad = compareExportGeometryMetrics('glb', src, { ...src, volumeMm3: src.volumeMm3 * 0.8 });
  assert.equal(glbBad.format, 'glb');
  assert.equal(glbBad.ok, false);
  assert.equal(glbBad.issues[0]?.code, 'EXPORT_CROSS_VALIDATION_VOLUME_MISMATCH');

  assert.throws(
    () => verifyStepRoundTrip(box, '   '),
    err => err instanceof ExportCrossValidationError && err.diagnosticCode === 'EXPORT_CROSS_VALIDATION_INVALID_INPUT',
  );
  assert.throws(
    () => verifyStepRoundTrip([], 'ISO-10303-21;'),
    err => err instanceof ExportCrossValidationError && err.diagnosticCode === 'EXPORT_CROSS_VALIDATION_INVALID_INPUT',
  );
  assert.throws(
    () => compareExportGeometryMetrics('step', src, src, { tolerances: { volumeRelTol: Number.NaN } }),
    err => err instanceof ExportCrossValidationError && err.diagnosticCode === 'EXPORT_CROSS_VALIDATION_INVALID_INPUT',
  );
  assert.throws(
    () => compareExportGeometryMetrics('step', src, src, { tolerances: { bboxAbsTolMm: -1 } }),
    err => err instanceof ExportCrossValidationError && err.diagnosticCode === 'EXPORT_CROSS_VALIDATION_INVALID_INPUT',
  );
});

test('#3996: compareExportGeometryMetrics fails explicitly on NaN/non-finite metrics and negative-reimported zero-source volume', () => {
  const box = createBoxBrep(20, 20, 20, 'cv_nan_box');
  const src = measureBrepsExportMetrics([box]);

  // 1. Reimported NaN across all quantitative metrics must fail with all 4 mismatch codes (never ok: true!)
  const allNanReport = compareExportGeometryMetrics('step', src, {
    ...src,
    volumeMm3: Number.NaN,
    surfaceAreaMm2: Number.NaN,
    centroidMm: [Number.NaN, Number.NaN, Number.NaN],
    bboxMm: { min: [Number.NaN, 0, 0], max: [Number.NaN, 0, 0], diagonal: Number.NaN },
  });
  assert.equal(allNanReport.ok, false);
  assert.equal(allNanReport.status, 'failed');
  assert.ok(Number.isNaN(allNanReport.diffs.bboxMaxAbsErrMm));
  const codes = new Set(allNanReport.issues.map(i => i.code));
  assert.ok(codes.has('EXPORT_CROSS_VALIDATION_VOLUME_MISMATCH'));
  assert.ok(codes.has('EXPORT_CROSS_VALIDATION_SURFACE_AREA_MISMATCH'));
  assert.ok(codes.has('EXPORT_CROSS_VALIDATION_CENTROID_MISMATCH'));
  assert.ok(codes.has('EXPORT_CROSS_VALIDATION_BBOX_MISMATCH'));

  // 2. Non-finite source metrics must also fail explicitly with EXPORT_CROSS_VALIDATION_INVALID_INPUT
  const badSrcReport = compareExportGeometryMetrics(
    'step',
    { ...src, volumeMm3: Number.NaN },
    src,
  );
  assert.equal(badSrcReport.ok, false);
  assert.equal(badSrcReport.status, 'failed');
  assert.ok(badSrcReport.issues.some(i => i.code === 'EXPORT_CROSS_VALIDATION_INVALID_INPUT'));
  assert.ok(badSrcReport.issues.some(i => i.code === 'EXPORT_CROSS_VALIDATION_VOLUME_MISMATCH'));

  // 3. Infinity in bbox diagonal alone must still trigger BBOX_MISMATCH
  const badDiagReport = compareExportGeometryMetrics('step', src, {
    ...src,
    bboxMm: { ...src.bboxMm, diagonal: Number.POSITIVE_INFINITY },
  });
  assert.equal(badDiagReport.ok, false);
  assert.ok(badDiagReport.issues.some(i => i.code === 'EXPORT_CROSS_VALIDATION_BBOX_MISMATCH'));

  // 4. source.volumeMm3 === 0 with negative reimported volume must report non-zero volumeRelErr and fail
  const zeroSrc = { ...src, volumeMm3: 0 };
  const negVolReport = compareExportGeometryMetrics('step', zeroSrc, { ...zeroSrc, volumeMm3: -5 });
  assert.equal(negVolReport.ok, false);
  assert.ok(negVolReport.diffs.volumeRelErr > 0, `expected positive volumeRelErr, got ${negVolReport.diffs.volumeRelErr}`);
  assert.ok(negVolReport.issues.some(i => i.code === 'EXPORT_CROSS_VALIDATION_VOLUME_MISMATCH'));
});
