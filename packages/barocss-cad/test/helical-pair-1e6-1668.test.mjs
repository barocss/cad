import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
} from '../dist/index.js';
import { ensureCadPartsPlugin } from './_sibling-plugins.mjs';
const cadParts = await ensureCadPartsPlugin();
const checkPlacedSpurGears = cadParts?.checkPlacedSpurGears;
const isGearError = cadParts?.isGearError;

const FIXTURE_URL = new URL('../robustness/corpus/oracle/gear-helical-pair-crossing-intersect.json', import.meta.url);
const ORACLE_SCRIPT_PATH = fileURLToPath(new URL('../scripts/rb/oracle-helical-pair.mjs', import.meta.url));
const FIXTURE_PATH = fileURLToPath(FIXTURE_URL);

function outputOf(snapshot, id) {
  const out = snapshot.outputs.find(o => o.id === id) ?? snapshot.outputs.at(-1);
  assert.ok(out, `expected output for feature ${id}`);
  return out;
}

function componentMasses(brep) {
  return brep.bodies
    .map(body => {
      const shellIds = new Set(body.shells);
      const shells = brep.shells.filter(s => shellIds.has(s.id));
      const faceIds = new Set(shells.flatMap(s => s.faces));
      const faces = brep.faces.filter(f => faceIds.has(f.id));
      const m = brepMassProperties({ ...brep, bodies: [body], shells, faces }, 1);
      return { bodyId: body.id, volume: m.volume, centroid: m.centroid };
    })
    .sort((a, b) => b.volume - a.volume);
}

function geometryFingerprint(brep, report, mass, comps) {
  return createHash('sha256')
    .update(JSON.stringify({
      bodies: report.counts.bodies,
      topology: report.topology.map(({ shells, genus }) => ({ shells, genus })),
      volume: Number(mass.volume.toFixed(6)),
      centroid: mass.centroid.map(c => Number(c.toFixed(6))),
      components: comps.map(c => ({
        volume: Number(c.volume.toFixed(5)),
        sideOfYMinus1: c.centroid[1] > -1 ? 'above' : 'below',
      })),
    }))
    .digest('hex')
    .slice(0, 16);
}

test('#1668: original crossing helical gear pair restores 1e-6 accuracy against the independent involute section oracle in both operand orders', () => {
  const fixture = JSON.parse(readFileSync(FIXTURE_URL, 'utf8'));
  const expected = fixture.expect.outputs[0];
  assert.equal(expected.volume.relTol, 1e-6, 'corpus relTol must be restored to 1e-6');

  // Run the repository's independent analytical section integral script directly.
  const oracleOutput = execFileSync(process.execPath, [ORACLE_SCRIPT_PATH, FIXTURE_PATH], { encoding: 'utf8' });
  const idealMatch = oracleOutput.match(/Ideal involute, 240 axial intervals, 96 crossing brackets:\s*([0-9.]+)\s*mm/);
  assert.ok(idealMatch, `could not parse ideal involute oracle from:\n${oracleOutput}`);
  const idealOracleVolume = Number(idealMatch[1]);
  assert.ok(Math.abs(idealOracleVolume - expected.volume.value) < 1e-9, `oracle mismatch: ${idealOracleVolume} vs ${expected.volume.value}`);

  // Confirm we are NOT matching the historical D60 polygon approximation (24.1494735 mm^3).
  const d60Match = oracleOutput.match(/D60 tooth polygon, 120 axial intervals:\s*([0-9.]+)\s*mm/);
  assert.ok(d60Match, 'expected D60 polygon reference line');
  const d60Volume = Number(d60Match[1]);
  assert.ok(Math.abs(idealOracleVolume - d60Volume) / idealOracleVolume > 3e-5);

  const part = fixture.input.partDocument;
  const [first, second, operation] = part.features;
  const results = [];

  for (const [target, tool] of [[first.id, second.id], [second.id, first.id]]) {
    const snapshot = evaluateCadPart({
      ...part,
      features: [first, second, { ...operation, target, tool }],
    });
    const { brep } = outputOf(snapshot, operation.id);
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, `${target}∩${tool} invalid B-rep: ${report.issues.join('; ')}`);
    assert.equal(report.counts.bodies, expected.bodies);
    assert.deepEqual(
      report.topology.map(({ shells, genus }) => ({ shells, genus })),
      expected.topology,
    );

    const mass = brepMassProperties(brep, 1);
    const relErr = Math.abs(mass.volume - idealOracleVolume) / idealOracleVolume;
    assert.ok(
      relErr <= 1e-6,
      `${target}∩${tool} relErr ${relErr.toExponential(3)} exceeds 1e-6 (volume=${mass.volume}, oracle=${idealOracleVolume})`,
    );
    for (let axis = 0; axis < 3; axis++) {
      assert.ok(
        Math.abs(mass.centroid[axis] - expected.centroid.value[axis]) <= expected.centroid.absTol,
        `${target}∩${tool} centroid[${axis}]=${mass.centroid[axis]} outside expected ${expected.centroid.value[axis]} ± ${expected.centroid.absTol}`,
      );
    }

    const comps = componentMasses(brep);
    assert.equal(comps.length, 2);
    assert.ok(Math.abs(comps[0].volume - 14.6683) < 0.01, `component 0 volume ${comps[0].volume}`);
    assert.ok(Math.abs(comps[1].volume - 9.4821) < 0.01, `component 1 volume ${comps[1].volume}`);
    assert.ok(comps[0].centroid[1] > -1 && comps[1].centroid[1] < -1, 'Y = -1 must separate the two overlap components');

    const fp = geometryFingerprint(brep, report, mass, comps);
    results.push({ order: `${target}∩${tool}`, volume: mass.volume, relErr, fp });
  }

  // Operand-order symmetry and deterministic fingerprint reproducibility.
  const orderRelDiff = Math.abs(results[0].volume - results[1].volume) / results[0].volume;
  assert.ok(orderRelDiff <= 1e-9, `operand-order volume asymmetry ${orderRelDiff.toExponential(3)} > 1e-9`);
  assert.equal(results[0].fp, results[1].fp, 'reproducible fingerprint must match across operand orders');

  // Re-run a∩b to prove determinism.
  const rerunSnap = evaluateCadPart(part);
  const rerunBrep = outputOf(rerunSnap, operation.id).brep;
  const rerunRep = checkBrep(rerunBrep, { strict: true });
  const rerunMass = brepMassProperties(rerunBrep, 1);
  const rerunFp = geometryFingerprint(rerunBrep, rerunRep, rerunMass, componentMasses(rerunBrep));
  assert.equal(rerunFp, results[0].fp, 're-evaluation must reproduce the exact same fingerprint');
});

test('#1668: preserves nearby clear/crossing controls and same-hand / angle refusals', () => {
  const fixture = JSON.parse(readFileSync(FIXTURE_URL, 'utf8'));
  const [driver, mate, operation] = fixture.input.partDocument.features;

  // Nearby clear control (phase 0°): properly meshing gears do not interfere, and checkPlacedSpurGears passes.
  const clearSnap = evaluateCadPart({
    ...fixture.input.partDocument,
    features: [driver, { ...mate, mesh: { gear: 'a', phase: 0 } }],
  });
  const clearA = outputOf(clearSnap, 'a');
  const clearB = outputOf(clearSnap, 'b');
  const clearCheck = checkPlacedSpurGears(clearA.gearPlacement, clearB.gearPlacement);
  assert.equal(clearCheck.sweep.interference, false, '0° phase meshing helical pair must be interference-free');
  assert.ok(clearCheck.sweep.minimumClearance > 0, `expected positive backlash clearance, got ${clearCheck.sweep.minimumClearance}`);

  // Nearby crossing control (phase 2.5°): valid strict B-rep with positive overlap smaller than 3°.
  const nearSnap = evaluateCadPart({
    ...fixture.input.partDocument,
    features: [driver, { ...mate, mesh: { gear: 'a', phase: 2.5 } }, operation],
  });
  const nearBrep = outputOf(nearSnap, operation.id).brep;
  const nearReport = checkBrep(nearBrep, { strict: true });
  assert.ok(nearReport.valid, `phase 2.5° B-rep invalid: ${nearReport.issues.join('; ')}`);
  const nearVol = brepMassProperties(nearBrep, 1).volume;
  assert.ok(nearVol > 10 && nearVol < 24.15, `expected phase 2.5° overlap volume in (10, 24.15), got ${nearVol}`);

  // Refusal control 1: same-hand meshing helical pair must be refused (MATE_INCOMPATIBLE).
  assert.throws(
    () => evaluateCadPart({
      ...fixture.input.partDocument,
      features: [driver, { ...mate, hand: 'right' }],
    }),
    e => (isGearError(e) && e.code === 'MATE_INCOMPATIBLE') || /MATE_INCOMPATIBLE.*same hand/.test(e.message),
    'same-hand helical mate must be refused',
  );

  // Refusal control 2: helix angle > 45° must be refused (UNSUPPORTED_GEAR_KIND).
  assert.throws(
    () => evaluateCadPart({
      ...fixture.input.partDocument,
      features: [{ ...driver, helixAngle: 50 }],
    }),
    e => (isGearError(e) && e.code === 'UNSUPPORTED_GEAR_KIND') || /UNSUPPORTED_GEAR_KIND|helix angle/i.test(e.message),
    'helix angle > 45° must be refused',
  );
});
