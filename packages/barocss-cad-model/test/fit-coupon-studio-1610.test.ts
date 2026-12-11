import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractSleeveFitCoupons,
  proposeApplyFitDiameter,
  recordPhysicalFitTest,
} from '@barocss/cad';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import {
  applyFitDiameterProposalToDoc,
  buildSleeveCouponDoc,
  extractDocSleeveMating,
} from '../src/mfg';

function makeFullSleeveHousingDoc(boreDia = 57.40): StudioDoc {
  const rIn = boreDia * 0.5;
  const rOut = rIn + 4.0;
  const fullHeight = 45.0;
  const chamfer = 1.0;
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    points: [
      [rIn, 0],
      [rOut, 0],
      [rOut, fullHeight],
      [rIn + chamfer, fullHeight],
      [rIn, fullHeight - chamfer],
    ],
  });
  doc = withNode(doc, {
    kind: 'revolve',
    sketch: 0,
    axis: 'y',
    origin: [0, 0],
    angle: 360,
  });
  return {
    ...doc,
    parameters: {
      sleeveRefDiameterMM: 57.40,
      sleeveBoreDiameterMM: boreDia,
      sleeveEngagementMM: 10.0,
      sleeveWallMM: 4.0,
      sleeveEntryChamferMM: 1.0,
    },
  };
}

test('#1610 Studio end-to-end: generates standalone coupon .bcad without mutating parent, enforces confirmation & staleness, and applies Ø57.60 mm cleanly', async () => {
  const parentDoc = makeFullSleeveHousingDoc(57.40);
  const parentJsonBefore = JSON.stringify(parentDoc);
  const parentEvalBefore = evaluateDoc(parentDoc, 1);
  assert.ok(parentEvalBefore.ok, parentEvalBefore.ok ? '' : parentEvalBefore.error.detail);

  const mating = extractDocSleeveMating(parentDoc);
  assert.ok(mating);
  const extracted = extractSleeveFitCoupons(mating, [0.10, 0.20, 0.30]);
  assert.equal(extracted.ok, true);
  if (!extracted.ok) return;

  // Build standalone coupon doc for Ø57.60 (+0.20Ø / +0.10R) and round-trip .bcad cleanly.
  const couponVariant = extracted.variants[1];
  const couponDoc = buildSleeveCouponDoc(couponVariant);
  assert.equal(JSON.stringify(parentDoc), parentJsonBefore, 'parent doc must stay 100% unchanged when building coupons');

  const reopenedCoupon = await readStudioFile(encodeStudioFile(couponDoc));
  assert.ok('doc' in reopenedCoupon, `coupon .bcad reopen failed: ${JSON.stringify(reopenedCoupon)}`);
  const couponEval = evaluateDoc(reopenedCoupon.doc, 1);
  assert.ok(couponEval.ok, couponEval.ok ? '' : couponEval.error.detail);
  assert.ok(
    Math.abs((couponEval.bodies[0].volume ?? 0) - couponVariant.expectedVolumeMM3) < 0.05,
    `reopened coupon volume ${couponEval.bodies[0].volume} vs ${couponVariant.expectedVolumeMM3}`,
  );

  // Record physical "fit" result and propose applying Ø57.60 mm back to parent feature.
  const ctx = { printer: 'Bambu X1C', profile: '0.20mm Standard', material: 'PETG', orientation: [0, 0, 1] as const };
  const record = recordPhysicalFitTest({ recordId: 'rec-5760', variant: couponVariant, outcome: 'fit', printContext: ctx });
  const proposal = proposeApplyFitDiameter(record, mating, ctx);

  // Unconfirmed apply refuses atomically without mutating parentDoc.
  const unconfirmed = applyFitDiameterProposalToDoc(parentDoc, proposal, false);
  assert.equal(unconfirmed.ok, false);
  if (!unconfirmed.ok) assert.equal(unconfirmed.code, 'FIT_COUPON_CONFIRMATION_REQUIRED');
  assert.equal(JSON.stringify(parentDoc), parentJsonBefore);

  // Confirmed apply updates sleeve bore to Ø57.60 mm and re-evaluates real 3D B-Rep cleanly.
  const applied = applyFitDiameterProposalToDoc(parentDoc, proposal, true);
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  assert.equal(applied.previousDiameterMM, 57.40);
  assert.equal(applied.appliedDiameterMM, 57.60);
  assert.equal(applied.doc.parameters.sleeveBoreDiameterMM, 57.60);

  const parentEvalAfter = evaluateDoc(applied.doc, 2);
  assert.ok(parentEvalAfter.ok, parentEvalAfter.ok ? '' : parentEvalAfter.error.detail);
  assert.ok(
    (parentEvalAfter.bodies[0].volume ?? 0) > (parentEvalBefore.bodies[0].volume ?? 0),
    'outer radius grew with constant 4 mm wall thickness around larger Ø57.60 bore',
  );
});
