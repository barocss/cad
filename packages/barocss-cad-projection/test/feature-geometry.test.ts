import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, faceGeometry, transformBrep, type CadPartSnapshot, type Point } from '@barocss/cad';
import { buildFeatureCase } from '../examples/feature-fixtures.js';
import { featureCaseIds, type FeatureCaseId } from '../examples/feature-inputs.js';
import { verifyFeatureGeometry, type FeatureStage } from '../examples/feature-oracles.js';
const volumes: Record<FeatureCaseId, number> = { mirror: 525, scale: 4000, 'linear-pattern-touching': 600 - 6 * Math.PI, 'linear-feature-pattern': 17520, 'rectangular-feature-pattern': 23040, 'offset-face': 7000, 'replace-face': 11850, 'delete-face-heal-bore': 12000 };
const close = (actual: number, expected: number, tolerance = 1e-8) => assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
for (const id of featureCaseIds) test(`${id}: independent native material, geometry, topology and cached identity`, () => {
  const fixture = buildFeatureCase(id), brep = fixture.breps[0], proof = fixture.metadata.proof;
  assert.equal(fixture.breps.length, 1); assert.equal(checkBrep(brep, { strict: true }).valid, true); close(brepMassProperties(brep, 1).volume, volumes[id], 1e-7);
  assert.equal(proof.operandImmutability.authoredInputUnchanged, true); assert.equal(proof.operandImmutability.stages.length, fixture.input.features.length - 1);
  assert.ok(proof.operandImmutability.stages.every(stage => stage.documentUnchanged && stage.brepsUnchanged));
  assert.equal(fixture.metadata.invalidControls.length, 1); assert.equal(fixture.metadata.invalidControls[0].inputUnchanged, true);
  if (id === 'scale') {
    const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6), expected: Point[] = [];
    for (const x of [0, 10]) for (const y of [0, 10]) for (const z of [0, 5]) expected.push([c * (2 * x + 1) - s * (2 * y + 2), s * (2 * x + 1) + c * (2 * y + 2), 2 * z + 3]);
    assert.equal(brep.vertices.length, 8); for (const point of expected) assert.ok(brep.vertices.some(vertex => Math.hypot(...vertex.point.map((value, k) => value - point[k])) < 1e-8));
  } else if (id === 'linear-pattern-touching') {
    const cylinders = brep.faces.map(face => faceGeometry(face)).filter(g => g.kind === 'cylinder');
    for (const x of [5, 15, 25]) assert.ok(cylinders.some(g => g.kind === 'cylinder' && Math.abs(g.c[0] - x) < 1e-8 && Math.abs(g.c[1] - 5) < 1e-8 && Math.abs(g.r - 1) < 1e-8));
    assert.deepEqual(proof.topology.topology.map(body => body.genus), [3]);
  } else if (id === 'linear-feature-pattern' || id === 'rectangular-feature-pattern') {
    const rows = id === 'linear-feature-pattern' ? 1 : 2;
    for (let j = 0; j < rows; j++) for (let i = 0; i < 3; i++) for (const x of [8 + 16 * i, 12 + 16 * i]) for (const y of [8 + 16 * j, 12 + 16 * j]) for (const z of [0, 10]) assert.ok(brep.vertices.some(vertex => Math.hypot(vertex.point[0] - x, vertex.point[1] - y, vertex.point[2] - z) < 1e-8));
    assert.deepEqual(proof.topology.topology.map(body => body.genus), [rows === 1 ? 3 : 6]);
  } else if (id === 'offset-face') {
    const top = brep.faces.find(face => face.name === 'b.top'); assert.ok(top?.surface.kind === 'surface'); assert.ok(top.surface.controlPoints.flat().every(point => point[2] === 35));
    assert.ok(proof.identity.faces.every(face => face.idPreserved));
  } else if (id === 'replace-face') {
    const wall = brep.faces.find(face => face.name === 'b.side1'); assert.ok(wall?.surface.kind === 'surface'); assert.ok(wall.surface.controlPoints.flat().every(point => Math.abs(2 * point[0] - point[2] - 74) < 1e-8));
    assert.ok(proof.identity.faces.every(face => face.idPreserved));
  } else if (id === 'delete-face-heal-bore') {
    const before = fixture.stages.get('h')!.snapshot.outputs[0].brep;
    assert.equal(brep.bodies, before.bodies); assert.ok(proof.identity.faces.every(face => face.idPreserved && face.sameSurfaceObject));
    close(brepMassProperties(brep, 1).volume - brepMassProperties(before, 1).volume, 90 * Math.PI, 1e-7);
  } else assert.ok(brep.faces.some(face => face.name?.includes('@m')));
});

test('the oracle rejects a valid equal-volume native body at the wrong geometric placement', () => {
  const fixture = buildFeatureCase('scale'), original = fixture.final.outputs[0], moved = transformBrep(original.brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [1, 0, 0] });
  assert.equal(checkBrep(moved, { strict: true }).valid, true); close(brepMassProperties(moved, 1).volume, 4000, 1e-7);
  const final: CadPartSnapshot = { ...fixture.final, outputs: [{ ...original, brep: moved }] }, stages = new Map(fixture.stages), last = fixture.input.features.at(-1)!.id;
  stages.set(last, { ...stages.get(last)!, snapshot: final });
  assert.throws(() => verifyFeatureGeometry('scale', fixture.input, stages, final), /missing native corner/);
});

test('cached before-captures and bore-heal reference identity are checked rather than copied metadata', () => {
  const fixture = buildFeatureCase('delete-face-heal-bore'), last = fixture.input.features.at(-1)!.id, stages = new Map<string, FeatureStage>(fixture.stages), stage = stages.get(last)!;
  stages.set(last, { ...stage, previousInputBefore: { ...stage.previousInputBefore!, breps: ['unrelated fresh object'] } });
  assert.throws(() => verifyFeatureGeometry('delete-face-heal-bore', fixture.input, stages, fixture.final), /actual cached native operand/);
  const final: CadPartSnapshot = { ...fixture.final, outputs: [{ ...fixture.final.outputs[0], brep: structuredClone(fixture.final.outputs[0].brep) }] }, cloned = new Map(fixture.stages);
  cloned.set(last, { ...stage, snapshot: final });
  assert.throws(() => verifyFeatureGeometry('delete-face-heal-bore', fixture.input, cloned, final), /retained stock ownership/);
});
