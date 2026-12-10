import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { brepMassProperties, checkBrep, transformBrep } from '@barocss/cad';
import { hardwareCaseIds, hardwareInput, hardwareSources } from '../examples/hardware-inputs.js';
import { buildHardwareCase } from '../examples/hardware-fixtures.js';
import { verifyConnectorBrep, verifyShaftBrep, verifyHardwareBrep, verifyHardwareGeometry } from '../examples/hardware-oracles.js';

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
  assert.deepEqual(hardwareCaseIds, [id, 'r12c-connector-usb-c-opening', 'r12c-shaft-steps-fillets', 'r12c-bearing-6204-seat']);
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

const connectorId = 'r12c-connector-usb-c-opening';
test('literal connector preserves both native outputs, exact source and blind-pocket reports', () => {
  const fixture = buildHardwareCase(connectorId), proof = fixture.metadata.proof;
  assert.equal(proof.authoredInputUnchanged, true);
  assert.deepEqual(fixture.final.outputs.map(output => output.id), ['o', 'b']);
  assert.equal(fixture.breps.length, 2);
  fixture.breps.forEach((brep, i) => assert.equal(brep, fixture.final.outputs[i].brep));
  assert.equal(proof.report.envelopeOnly, true);
  assert.equal(proof.body.overlap, 0);
  proof.proofs[1].geometry.ranges.forEach((range, axis) => range.forEach((value, bound) => assert.ok(Math.abs(value - [[15.875, 24.125], [8.8, 11.2], [3.8, 10.31]][axis][bound]) <= 1e-8)));
  const source = hardwareSources[connectorId], bytes = readFileSync(resolve('../..', source.source));
  const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
  assert.equal(hash(bytes), source.sourceSha256);
  assert.equal(hash(JSON.stringify(fixture.input)), source.portableInputSha256);
  assert.equal(hash(JSON.stringify(fixture.input, null, 2) + '\n'), source.preparedInputSha256);
  assert.deepEqual(fixture.input, JSON.parse(bytes.toString('utf8')).input.partDocument);
  const next = hardwareInput(connectorId);
  assert.notEqual(next, fixture.input); assert.notEqual(next.features, fixture.input.features);
  assert.throws(() => verifyHardwareGeometry(connectorId, fixture.input, fixture.final, '{}'), /authored input/);
});

test('valid connector translations and centered rotations fail placement despite invariant volume', () => {
  const fixture = buildHardwareCase(connectorId), original = fixture.breps[1], before = JSON.stringify(original);
  const mass = brepMassProperties(original, 1);
  const controls = [
    { name: 'translation', matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [.01, 0, 0] },
    { name: 'centered-quarter-turn', matrix: [0, -1, 0, 1, 0, 0, 0, 0, 1], offset: [30, -10, 0] },
  ] as const;
  for (const control of controls) {
    const wrong = transformBrep(original, control), wrongMass = brepMassProperties(wrong, 1);
    const topology = checkBrep(wrong, { strict: true });
    assert.equal(topology.valid, true);
    assert.deepEqual(topology.topology.map(({ shells, genus }) => ({ shells, genus })), [{ shells: 1, genus: 0 }]);
    assert.ok(Math.abs(wrongMass.volume - mass.volume) <= 1e-7);
    wrongMass.centroid.forEach((value, axis) => assert.ok(Math.abs(value - mass.centroid[axis] - (control.name === 'translation' && axis === 0 ? .01 : 0)) <= 1e-9));
    assert.throws(() => verifyConnectorBrep(wrong, true), /stadium axis|differs from/);
  }
  assert.equal(JSON.stringify(original), before);
});

const shaftId = 'r12c-shaft-steps-fillets';
test('literal shaft retains the exact full input, admitted native net, report and numerical source reference', () => {
  const fixture = buildHardwareCase(shaftId), proof = fixture.metadata.proof;
  const source = hardwareSources[shaftId], bytes = readFileSync(resolve('../..', source.source));
  const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
  assert.equal(hash(bytes), source.sourceSha256);
  assert.equal(hash(JSON.stringify(fixture.input)), source.portableInputSha256);
  assert.equal(hash(JSON.stringify(fixture.input, null, 2) + '\n'), source.preparedInputSha256);
  assert.deepEqual(fixture.input, JSON.parse(bytes.toString('utf8')).input.partDocument);
  assert.notEqual(hardwareInput(shaftId).features, fixture.input.features);
  assert.equal(proof.topology.valid, true); assert.equal(proof.geometry.semanticFamilies.length, 11);
  assert.equal(proof.geometry.actualFaceCount, 22); assert.equal(proof.report.manufacturingValidated, false);
  assert.equal(proof.nativeSource, fixture.breps[0].source, 'Preserve the actual native source verbatim');
  assert.match(proof.reference, /numerical.*Simpson/);
  assert.equal(fixture.breps[0], fixture.final.outputs[0].brep);
  assert.throws(() => verifyHardwareGeometry(shaftId, fixture.input, fixture.final, '{}'), /authored input/);
});

test('valid shaft rigid transforms preserve the admitted mass but fail authored axis and stations', () => {
  const fixture = buildHardwareCase(shaftId), original = fixture.breps[0], before = JSON.stringify(original);
  const mass = brepMassProperties(original, 1), c = mass.centroid;
  const controls = [
    { name: 'translation', matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [.01, 0, 0] },
    { name: 'centered-X-quarter-turn', matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0], offset: [0, c[1] + c[2], c[2] - c[1]] },
  ] as const;
  for (const control of controls) {
    const wrong = transformBrep(original, control), actual = brepMassProperties(wrong, 1);
    assert.equal(checkBrep(wrong, { strict: true }).valid, true);
    assert.ok(Math.abs(actual.volume - mass.volume) <= Math.abs(mass.volume) * 1e-8);
    actual.centroid.forEach((value, axis) => assert.ok(Math.abs(value - c[axis] - (control.name === 'translation' && axis === 0 ? .01 : 0)) <= 1e-6));
    assert.throws(() => verifyShaftBrep(wrong));
  }
  assert.equal(JSON.stringify(original), before);
});

const bearingId = 'r12c-bearing-6204-seat';
test('literal bearing retains the original seven features, three native outputs, public reports and contacts', () => {
  const fixture = buildHardwareCase(bearingId), proof = fixture.metadata.proof;
  assert.deepEqual(fixture.input.features.map(feature => feature.id), ['s', 'o', 'oe', 'c', 'ce', 'h', 'b']);
  assert.deepEqual(fixture.final.outputs.map(output => output.id), ['s', 'h', 'b']);
  assert.equal(fixture.breps.length, 3);
  fixture.breps.forEach((brep, index) => assert.equal(brep, fixture.final.outputs[index].brep));
  assert.deepEqual(proof.outputs.map(output => output.strict.topology[0].genus), [0, 1, 1]);
  assert.equal(proof.authoredInputUnchanged, true);
  assert.equal(proof.report.notForStructuralCalculation, true);
  assert.equal(proof.shaft.manufacturingValidated, false);
  assert.equal(proof.report.housing!.shoulder, null);
  assert.equal(proof.report.warnings.length, 1);
  assert.equal(proof.livePublicObservations[1].publicMass.method, 'closed-form');
  assert.equal(proof.livePublicObservations[1].directBrepMass.method, 'quadrature');
  assert.deepEqual(proof.contacts.shaftBearingRadial.z, [31, 43]);
  assert.deepEqual(proof.contacts.shaftBearingAxial.radialInterval, [11, 12.5]);
  assert.deepEqual(proof.contacts.housingBearingRadial.z, [31, 43]);
  assert.equal(proof.contacts.shaftHousing.minimumRadialGap, 11);
  assert.ok(proof.contacts.housingBearingRadial.housing.every(face => face.trimBindings?.length === 4));
  const source = hardwareSources[bearingId], bytes = readFileSync(resolve('../..', source.source));
  const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
  assert.equal(hash(bytes), source.sourceSha256);
  assert.equal(hash(JSON.stringify(fixture.input)), source.portableInputSha256);
  assert.equal(hash(JSON.stringify(fixture.input, null, 2) + '\n'), source.preparedInputSha256);
  assert.deepEqual(fixture.input, JSON.parse(bytes.toString()).input.partDocument);
  assert.notEqual(hardwareInput(bearingId).features, fixture.input.features);
  assert.throws(() => verifyHardwareGeometry(bearingId, fixture.input, fixture.final, '{}'), /actual authored input/);
});

test('actual bearing rigid controls retain measured mass and strict topology while violating native placement', () => {
  const fixture = buildHardwareCase(bearingId), proof = fixture.metadata.proof;
  assert.deepEqual(proof.negatives.map(control => control.name), ['Z+.01', 'centered-X-quarter-turn']);
  for (const control of proof.negatives) {
    assert.equal(control.strict.valid, true);
    assert.deepEqual(control.strict.topology.map(({ shells, genus }) => ({ shells, genus })), [{ shells: 1, genus: 1 }]);
    assert.ok(Math.abs(control.volumeResidual) <= proof.outputs[2].directMass.volume * 1e-9);
    assert.ok(control.rejection);
    assert.ok(!control.axisMatches || !control.stationMatches);
  }
  assert.equal(proof.negatives[0].axisMatches, true);
  assert.equal(proof.negatives[0].stationMatches, false);
  assert.equal(proof.negatives[1].axisMatches, false);
});
