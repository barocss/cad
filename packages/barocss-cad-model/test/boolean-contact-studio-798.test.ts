import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBooleanContactDemoDoc,
  qualifyStudioBooleanContactDoc,
  runShellTangentRefusalProbe,
} from '../src/app/booleanContactQualification';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { canonicalOf } from '../src/util/revision';

test('#798 Studio: mixed faceted cavity, shell tangent control & refusal, operand-order commutativity, and Save/Open round-trip', async () => {
  // 1. Mixed faceted cube minus buried Ø6 × 10 mm exact cylinder (7717.256661 mm³, representation='faceted')
  const cavityDoc = buildBooleanContactDemoDoc({ scene: 'mixed-faceted-cavity', swapped: false });
  const cavityReadout = qualifyStudioBooleanContactDoc(cavityDoc)!;
  assert.equal(cavityReadout.evaluatedOk, true);
  assert.equal(cavityReadout.qualified, true);
  assert.equal(cavityReadout.representation, 'faceted');
  assert.ok(cavityReadout.volumeErrorMM3 < 1e-6);

  // Save & fresh Open round-trip preserves mixed faceted cavity identically
  const savedCavity = encodeStudioFile(cavityDoc);
  const reopenedCavity = await readStudioFile(savedCavity);
  assert.ok('doc' in reopenedCavity);
  if ('doc' in reopenedCavity) {
    assert.equal(canonicalOf(reopenedCavity.doc), canonicalOf(cavityDoc));
    const reopenedReadout = qualifyStudioBooleanContactDoc(reopenedCavity.doc)!;
    assert.equal(reopenedReadout.fingerprint, cavityReadout.fingerprint);
  }

  // 2. Closed-shell 0.99 mm passing cut (83.976953975 mm³) + live r=1.00 mm tangent refusal routed to #9
  const shellDoc = buildBooleanContactDemoDoc({ scene: 'shell-tangent-control', swapped: false });
  const shellReadout = qualifyStudioBooleanContactDoc(shellDoc)!;
  assert.equal(shellReadout.evaluatedOk, true);
  assert.equal(shellReadout.qualified, true);
  assert.ok(shellReadout.volumeErrorMM3 < 1e-7);

  const probe = runShellTangentRefusalProbe(shellDoc);
  assert.equal(probe.refused, true);
  assert.equal(probe.docPreserved, true);
  assert.equal(probe.disposition?.ownerIssue, '#9');

  // 3. Box-edge sphere tangency (20261024:147) identical fingerprints in A∪B and B∪A
  const edgeAB = qualifyStudioBooleanContactDoc(buildBooleanContactDemoDoc({ scene: 'box-edge-sphere-tangent', swapped: false }))!;
  const edgeBA = qualifyStudioBooleanContactDoc(buildBooleanContactDemoDoc({ scene: 'box-edge-sphere-tangent', swapped: true }))!;
  assert.equal(edgeAB.qualified, true);
  assert.equal(edgeBA.qualified, true);
  assert.equal(edgeAB.fingerprint, edgeBA.fingerprint);

  // 4. Mixed contained cylinder Intersect (representation='curved') identical fingerprints in A∩B and B∩A
  const mixAB = qualifyStudioBooleanContactDoc(buildBooleanContactDemoDoc({ scene: 'mixed-contained-intersect', swapped: false }))!;
  const mixBA = qualifyStudioBooleanContactDoc(buildBooleanContactDemoDoc({ scene: 'mixed-contained-intersect', swapped: true }))!;
  assert.equal(mixAB.qualified, true);
  assert.equal(mixBA.qualified, true);
  assert.equal(mixAB.representation, 'curved');
  assert.equal(mixBA.representation, 'curved');
  assert.equal(mixAB.fingerprint, mixBA.fingerprint);
});
