import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { brepMassProperties, checkBrep, transformBrep, type Point } from '@barocss/cad';
import { bodyOperationCaseIds, bodyOperationInput, bodyOperationSources, type BodyOperationCaseId } from '../examples/body-operation-inputs.js';
import { buildBodyOperationCase, verifyBodyOperationCachedCapture } from '../examples/body-operation-fixtures.js';
import { verifyBodyOperationBrep, verifyBodyOperationGeometry } from '../examples/body-operation-oracles.js';

for (const id of bodyOperationCaseIds) test(`${id}: independent native material, supports, trim loops and original input`, () => {
  const fixture = buildBodyOperationCase(id), proof = fixture.metadata.proof;
  assert.equal(proof.topology.valid, true); assert.ok(Math.abs(proof.volume.actual - proof.volume.expected) <= proof.volume.tolerance);
  proof.centroid.actual.forEach((value, k) => assert.ok(Math.abs(value - proof.centroid.expected[k]) <= proof.centroid.tolerance));
  assert.equal(proof.authoredInputUnchanged, true); assert.equal(proof.nativeSource, fixture.breps[0].source);
  assert.equal(fixture.final.outputs.length, fixture.breps.length);
  fixture.breps.forEach((brep, i) => assert.equal(brep, fixture.final.outputs[i].brep, 'render the actual one-shot native objects'));
  assert.throws(() => verifyBodyOperationGeometry(id, fixture.input, fixture.final, 'unrelated before-call input'), /actual authored input/);
  if (id === 'prep-shell-open-box' || id === 'prep-draft-one-wall') {
    const capture = fixture.cachedCapture; assert.ok(capture);
    assert.equal(fixture.metadata.cachedAppendControl.performed, true);
    assert.equal(JSON.stringify(capture.appendInput), capture.appendInputBefore);
    assert.equal(JSON.stringify(capture.prefix.document), capture.sourceDocumentBefore);
    capture.sourceBreps.forEach((brep, i) => { assert.equal(brep, capture.prefix.outputs[i].brep); assert.equal(JSON.stringify(brep), capture.sourceBrepBytesBefore[i]); });
    assert.throws(() => verifyBodyOperationCachedCapture({ ...capture, sourceDocumentBefore: '{}' }, fixture.final, proof), /actual previous/);
    assert.throws(() => verifyBodyOperationCachedCapture({ ...capture, sourceBrepBytesBefore: ['{}'] }, fixture.final, proof), /actual previous/);
    assert.throws(() => verifyBodyOperationCachedCapture({ ...capture, appendInputBefore: '{}' }, fixture.final, proof), /actual authored input/);
    assert.throws(() => verifyBodyOperationCachedCapture({ ...capture, appendInput: { ...capture.appendInput, parameters: { forged: 1 } } }, fixture.final, proof), /actual authored input/);
  } else {
    assert.equal(fixture.cachedCapture, undefined); assert.deepEqual(fixture.metadata.cachedAppendControl, { performed: false, priorNativeOperandClaim: false });
  }
  if (id === 'prep-thicken-flat-both') {
    assert.equal(proof.nativeSource?.family, 'mesh'); assert.ok(proof.topology.counts.vertices > 8, 'retain the actual collinear native chains rather than substitute an ideal box');
    assert.equal(fixture.breps[0].faces.length, 6);
  }
  if (id === 'prep-draft-one-wall') assert.equal((proof.geometry.actualTiltedWall as { name: string }).name, 'd.draft.bottom');
});

const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;
for (const id of bodyOperationCaseIds) test(`${id}: a valid same-volume/same-centroid wrong shape is rejected`, () => {
  const fixture = buildBodyOperationCase(id), original = fixture.breps[0], before = JSON.stringify(original), centroid = fixture.metadata.proof.centroid.expected;
  const matrices: Record<BodyOperationCaseId, readonly [number, number, number, number, number, number, number, number, number]> = {
    'prep-tagged-revolve': [2, 0, 0, 0, .25, 0, 0, 0, 2],
    'prep-shell-open-box': [.5, 0, 0, 0, 2, 0, 0, 0, 1],
    'prep-thicken-flat-both': [.5, 0, 0, 0, 2, 0, 0, 0, 1],
    'prep-draft-one-wall': [.5, 0, 0, 0, 2, 0, 0, 0, 1],
  };
  const matrix = matrices[id], mapped = [matrix[0] * centroid[0], matrix[4] * centroid[1], matrix[8] * centroid[2]];
  const offset: Point = centroid.map((value, k) => value - mapped[k]) as Point;
  const wrong = transformBrep(original, { matrix, offset }), actual = brepMassProperties(wrong, 1), expected = brepMassProperties(original, 1);
  assert.equal(checkBrep(wrong, { strict: true }).valid, true, 'negative geometry must itself be a valid actual native body');
  assert.ok(Math.abs(actual.volume - expected.volume) <= fixture.metadata.proof.volume.tolerance, 'determinant-one deformation retains native volume');
  actual.centroid.forEach((value, k) => assert.ok(Math.abs(value - expected.centroid[k]) <= 1e-6, 'the affine offset retains the true centroid'));
  assert.throws(() => verifyBodyOperationBrep(id, wrong), /Body operation geometry:/, 'mass/centroid alone cannot pass the shape oracle');
  const translated = transformBrep(original, { matrix: identity, offset: [1, 0, 0] });
  assert.throws(() => verifyBodyOperationBrep(id, translated), /independent centroid/);
  assert.equal(JSON.stringify(original), before);
});

test('portable literal documents retain pinned source SHA, protocol and independent copies', () => {
  assert.equal(bodyOperationCaseIds.length, 4);
  for (const id of bodyOperationCaseIds) {
    const source = bodyOperationSources[id], bytes = readFileSync(resolve('../..', source.source));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), source.sourceSha256);
    const input = bodyOperationInput(id), compact = JSON.stringify(input), pretty = JSON.stringify(input, null, 2) + '\n';
    assert.equal(createHash('sha256').update(compact).digest('hex'), source.portableInputSha256);
    assert.equal(createHash('sha256').update(pretty).digest('hex'), source.preparedInputSha256);
    assert.deepEqual(JSON.parse(compact), input); const next = bodyOperationInput(id); assert.notEqual(input, next); assert.notEqual(input.features, next.features); assert.notEqual(input.features[0], next.features[0]);
    if (source.selection === 'conformance-part-document') assert.deepEqual(input, JSON.parse(bytes.toString('utf8')).input.partDocument);
    else assert.equal(source.selection, 'literal-test-helper-expansion');
  }
});
