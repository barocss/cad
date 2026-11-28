import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { brepMassProperties, checkBrep, transformBrep } from '@barocss/cad';
import { hardwareCaseIds, hardwareInput, hardwareSources } from '../examples/hardware-inputs.js';
import { buildHardwareCase } from '../examples/hardware-fixtures.js';
import { verifyHardwareBrep, verifyHardwareGeometry } from '../examples/hardware-oracles.js';

const id = 'r12b-internal-m2-z40';
test('the literal internal gear retains native trims, phases, reports and independent numerical checks', () => {
  const fixture = buildHardwareCase(id), proof = fixture.metadata.proof;
  assert.equal(proof.topology.valid, true); assert.equal(proof.authoredInputUnchanged, true);
  assert.ok(proof.numerical.convergence <= proof.numerical.convergenceTolerance);
  assert.ok(proof.numerical.nativeRelativeError <= proof.numerical.relativeTolerance);
  assert.equal(proof.geometry.tips.length, 40); assert.equal(proof.geometry.circles.length, 82);
  assert.equal(proof.geometry.flanks.samples, 80 * 129);
  assert.ok(proof.geometry.flanks.worstSampleDistance <= .0002);
  assert.equal(proof.report.manufacturingValidated, false);
  assert.equal(proof.report.rootPolicy, 'schematic-corner');
  assert.ok(proof.report.diagnostics.some(item => item.code === 'ROOT_TRANSITION_UNVALIDATED'));
  assert.equal(fixture.breps.length, fixture.final.outputs.length);
  fixture.breps.forEach((brep, i) => assert.equal(brep, fixture.final.outputs[i].brep));
  assert.throws(() => verifyHardwareGeometry(id, fixture.input, fixture.final, '{}'), /actual authored input/);
});

test('a valid half-tooth rotation retains mass and topology but fails the authored tooth phases', () => {
  const fixture = buildHardwareCase(id), original = fixture.breps[0], before = JSON.stringify(original);
  const angle = Math.PI / 40, c = Math.cos(angle), s = Math.sin(angle);
  const wrong = transformBrep(original, { matrix: [c, -s, 0, s, c, 0, 0, 0, 1] });
  const originalMass = brepMassProperties(original, 1), wrongMass = brepMassProperties(wrong, 1);
  const topology = checkBrep(wrong, { strict: true });
  assert.equal(topology.valid, true, 'the negative geometry must be an actual valid native body');
  assert.deepEqual(topology.topology.map(({ shells, genus }) => ({ shells, genus })), [{ shells: 1, genus: 1 }]);
  // This rigid rotation retains volume/centroid; use the accepted native-control bounds,
  // separate from the source numerical reference and fitted-profile criteria.
  assert.ok(Math.abs(originalMass.volume - wrongMass.volume) <= 1e-7);
  wrongMass.centroid.forEach((value, axis) => assert.ok(Math.abs(value - originalMass.centroid[axis]) <= 1e-9));
  assert.throws(() => verifyHardwareBrep(wrong), /phase #/, 'unchanged mass, topology and radii do not prove tooth placement');
  assert.equal(JSON.stringify(original), before);
});

test('one portable full document preserves exact source SHA and independent authored copies', () => {
  assert.deepEqual(hardwareCaseIds, [id]);
  const source = hardwareSources[id], bytes = readFileSync(resolve('../..', source.source));
  const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
  assert.equal(hash(bytes), source.sourceSha256);
  const input = hardwareInput(id), next = hardwareInput(id);
  assert.equal(hash(JSON.stringify(input)), source.portableInputSha256);
  assert.equal(hash(JSON.stringify(input, null, 2) + '\n'), source.preparedInputSha256);
  assert.deepEqual(input, JSON.parse(bytes.toString('utf8')).input.partDocument);
  assert.notEqual(input, next); assert.notEqual(input.features, next.features); assert.notEqual(input.features[0], next.features[0]);
  assert.throws(() => hardwareInput('worm' as typeof id), /Unknown hardware case/);
});
