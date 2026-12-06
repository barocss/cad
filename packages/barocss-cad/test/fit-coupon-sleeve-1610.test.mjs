import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSleeveCouponBrep,
  compareCouponWithFullPart,
  evaluatePhysicalFitStatus,
  exportStep,
  extractSleeveFitCoupons,
  importStep,
  measureSleeveCouponBrep,
  proposeApplyFitDiameter,
  recordPhysicalFitTest,
} from '../dist/index.js';

const SLEEVE_MATING = {
  featureId: 'sleeve-bore',
  measuredReferenceDiameterMM: 57.40,
  nominalBoreDiameterMM: 57.40,
  engagementDepthMM: 10.0,
  wallThicknessMM: 4.0,
  entryGeometry: { kind: 'chamfer', distanceMM: 1.0, angleDeg: 45 },
  insertionAxis: [0, 0, 1],
};

const PRINT_CTX = {
  printer: 'Bambu X1C',
  profile: '0.20mm Standard',
  material: 'PETG',
  orientation: [0, 0, 1],
};

const close = (a, b, tol = 1e-4, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} !== ${b}`);

test('#1610: extracts 3 labeled sleeve coupons (Ø57.50/57.60/57.70) preserving exact engagement/wall/chamfer/axis and round-tripping STEP B-Rep', () => {
  const res = extractSleeveFitCoupons(SLEEVE_MATING, [0.10, 0.20, 0.30]);
  assert.equal(res.ok, true);
  assert.equal(res.physicallyTested, false, 'digital coupon extraction must never mark physically tested');
  assert.equal(res.variants.length, 3);

  const expectedBores = [57.50, 57.60, 57.70];
  const expectedDiam = [0.10, 0.20, 0.30];
  const expectedRad = [0.05, 0.10, 0.15];

  for (let i = 0; i < 3; i++) {
    const v = res.variants[i];
    close(v.boreDiameterMM, expectedBores[i], 1e-6, 'bore');
    close(v.diametralClearanceMM, expectedDiam[i], 1e-6, 'diametral clearance');
    close(v.radialClearanceMM, expectedRad[i], 1e-6, 'radial clearance');
    close(v.engagementDepthMM, 10.0, 1e-6, 'engagement');
    close(v.wallThicknessMM, 4.0, 1e-6, 'wall');
    assert.match(v.label, new RegExp(`Ø${expectedBores[i].toFixed(2)}`));

    // Build real 3D B-Rep coupon, export to STEP, reopen, and independently measure all dimensions!
    const built = buildSleeveCouponBrep(v);
    assert.equal(built.valid, true, `built coupon ${v.label} must be strict valid B-rep`);
    close(built.volumeMM3, v.expectedVolumeMM3, 0.05, `built volume ${v.label}`);

    const stepText = exportStep([built.brep], { name: v.couponId });
    const reopened = importStep(stepText);
    const measured = measureSleeveCouponBrep(reopened, v.insertionAxis);
    assert.equal(measured.validBrep, true, `reopened STEP coupon ${v.label} must be strict valid`);
    close(measured.boreDiameterMM, v.boreDiameterMM, 1e-3, `STEP bore ${v.label}`);
    close(measured.outerDiameterMM, v.outerDiameterMM, 1e-3, `STEP outer ${v.label}`);
    close(measured.wallThicknessMM, 4.0, 1e-3, `STEP wall ${v.label}`);
    close(measured.engagementDepthMM, 10.0, 1e-3, `STEP engagement ${v.label}`);
    close(measured.entryChamferWidthMM, 1.0, 1e-3, `STEP chamfer width ${v.label}`);
    close(measured.entryChamferDepthMM, 1.0, 1e-3, `STEP chamfer depth ${v.label}`);
    close(measured.volumeMM3, v.expectedVolumeMM3, 0.05, `STEP volume ${v.label}`);
  }
});

test('#1610: physical outcome staleness tracking, confirmation-gated proposal, shoulder refusal, and slicer-backed comparison only', () => {
  // Adjacent shoulder blocking insertion -> explicit unsupported refusal.
  const blocked = extractSleeveFitCoupons({ ...SLEEVE_MATING, adjacentShoulderBlocksInsertion: true });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'FIT_COUPON_UNSUPPORTED_SHOULDER');

  const extracted = extractSleeveFitCoupons(SLEEVE_MATING, [0.10, 0.20, 0.30]);
  assert.equal(extracted.ok, true);

  // Digital no-interference (record === null) NEVER counts as physically tested.
  const untested = evaluatePhysicalFitStatus(null, SLEEVE_MATING, PRINT_CTX);
  assert.equal(untested.physicallyTested, false);
  assert.equal(untested.validForApply, false);

  // Record physical "fit" on Ø57.60 (+0.20Ø / +0.10R).
  const rec = recordPhysicalFitTest({
    recordId: 'phys-1',
    variant: extracted.variants[1],
    outcome: 'fit',
    printContext: PRINT_CTX,
  });
  const fresh = evaluatePhysicalFitStatus(rec, SLEEVE_MATING, PRINT_CTX);
  assert.equal(fresh.physicallyTested, true);
  assert.equal(fresh.isStale, false);
  assert.equal(fresh.validForApply, true);

  // Proposal requires explicit confirmation and allows apply while fresh.
  const proposal = proposeApplyFitDiameter(rec, SLEEVE_MATING, PRINT_CTX);
  assert.equal(proposal.requiresExplicitConfirmation, true);
  assert.equal(proposal.canApply, true);
  close(proposal.proposedDiameterMM, 57.60, 1e-6);

  // Changing printer, profile, material, orientation, reference diameter, or mating geometry marks result STALE.
  const staleCases = [
    ['printer', SLEEVE_MATING, { ...PRINT_CTX, printer: 'Prusa MK4' }],
    ['profile', SLEEVE_MATING, { ...PRINT_CTX, profile: '0.16mm Fine' }],
    ['material', SLEEVE_MATING, { ...PRINT_CTX, material: 'ABS' }],
    ['orientation', SLEEVE_MATING, { ...PRINT_CTX, orientation: [1, 0, 0] }],
    ['reference', { ...SLEEVE_MATING, measuredReferenceDiameterMM: 57.45 }, PRINT_CTX],
    ['mating', { ...SLEEVE_MATING, wallThicknessMM: 5.0 }, PRINT_CTX],
  ];
  for (const [label, mating, ctx] of staleCases) {
    const st = evaluatePhysicalFitStatus(rec, mating, ctx);
    assert.equal(st.isStale, true, `${label} change must mark physical result stale`);
    assert.equal(st.validForApply, false, `${label} stale result must block apply`);
    const staleProp = proposeApplyFitDiameter(rec, mating, ctx);
    assert.equal(staleProp.canApply, false, `${label} stale proposal must not allow apply`);
  }

  // Material/time comparison ONLY from identified slicer profile or actual print (no universal claim).
  const noSlicer = compareCouponWithFullPart(null);
  assert.equal(noSlicer.available, false);
  const withSlicer = compareCouponWithFullPart({
    source: 'identified-slicer-profile',
    profileId: 'bambu-x1c-petg-020',
    couponMaterialGrams: 11.4,
    couponMinutes: 18,
    fullPartMaterialGrams: 142.0,
    fullPartMinutes: 235,
  });
  assert.equal(withSlicer.available, true);
  assert.ok(withSlicer.materialSavedGrams > 130 && withSlicer.timeSavedMinutes > 200);
});
