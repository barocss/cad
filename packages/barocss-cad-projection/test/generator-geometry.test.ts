import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart, transformBrep, type CadPartDocument, type CadPartSnapshot } from '@barocss/cad';
import { generatorCaseIds, generatorInput } from '../examples/generator-inputs.js';
import { buildGeneratorCase } from '../examples/generator-fixtures.js';
import { verifyGeneratorGeometry } from '../examples/generator-oracles.js';
for (const id of generatorCaseIds) test(`${id}: independent material, native geometry and actual source provenance`, () => {
  const fixture = buildGeneratorCase(id), proof = fixture.metadata.proof;
  assert.equal(checkBrep(fixture.breps[0], { strict: true }).valid, true);
  assert.ok(Math.abs(proof.volume.actual - proof.volume.expected) <= proof.volume.tolerance);
  assert.equal(proof.inputImmutability.authoredInputUnchanged, true); assert.equal(proof.inputImmutability.priorNativeOperands, 0);
  assert.equal(proof.provenance.feature, fixture.input.features[0].id); assert.equal(proof.provenance.kind, fixture.input.features[0].kind);
  assert.ok(proof.identity.faces.length > 0 && proof.identity.edges.length > 0);
  const input = generatorInput(id), before = JSON.stringify(input);
  const feature = { ...input.features[0], generator: 'unknown-generator@999' };
  const invalid = { ...input, features: [feature] } as unknown as CadPartDocument, invalidBefore = JSON.stringify(invalid);
  assert.throws(() => evaluateCadPart(invalid), (cause: unknown) => {
    const error = cause as Error & { details?: { category?: string } }; assert.equal(error.details?.category, 'CAPABILITY'); assert.match(error.message, /generator .* is not known/); return true;
  });
  assert.equal(JSON.stringify(input), before); assert.equal(JSON.stringify(invalid), invalidBefore);
});

test('an equal-volume sleeve translated away from the authored axis is rejected by its actual geometry', () => {
  const id = 'r12c-coupling-stepped-sleeve', input = generatorInput(id), before = JSON.stringify(input), snapshot = evaluateCadPart(input), original = snapshot.outputs[0];
  const brep = transformBrep(original.brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0.5, 0, 0] });
  const moved: CadPartSnapshot = { ...snapshot, outputs: [{ ...original, brep }] };
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  assert.throws(() => verifyGeneratorGeometry(id, input, moved, before), /coupling cylinder axis/);
  assert.throws(() => verifyGeneratorGeometry(id, input, snapshot, 'unrelated authored input'), /actual authored input/);
});

test('an equal-volume bevel rotated by half a tooth pitch is rejected by its actual phase', () => {
  const id = 'r12b-bevel-m2-z20-z40', input = generatorInput(id), before = JSON.stringify(input), snapshot = evaluateCadPart(input), original = snapshot.outputs[0];
  const angle = Math.PI / 20, c = Math.cos(angle), s = Math.sin(angle);
  const brep = transformBrep(original.brep, { matrix: [c, -s, 0, s, c, 0, 0, 0, 1], offset: [0, 0, 0] });
  const rotated: CadPartSnapshot = { ...snapshot, outputs: [{ ...original, brep }] };
  const actual = brepMassProperties(brep, 1), expected = brepMassProperties(original.brep, 1);
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  assert.ok(Math.abs(actual.volume - expected.volume) <= expected.volume * 1e-10, 'rotation retains native volume');
  assert.ok(Math.hypot(...actual.centroid.map((value, k) => value - expected.centroid[k])) <= 1e-8, 'rotation retains the axis centroid');
  assert.deepEqual(brep.source, original.brep.source);
  assert.deepEqual(brep.faces.map(face => face.name), original.brep.faces.map(face => face.name));
  assert.throws(() => verifyGeneratorGeometry(id, input, rotated, before), /actual schematic root meridian/);
  assert.equal(JSON.stringify(input), before);
  assert.equal(JSON.stringify(snapshot.document), before);
});
