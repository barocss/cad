import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  auditAnttSpecDirectory,
  runAnttConformanceSuite,
} from './check-antt-invariants.mjs';

test('auditAnttSpecDirectory validates checked-in packages/barocss-cad/specs/antt with zero holes', () => {
  const res = auditAnttSpecDirectory(undefined, { skipNative: true });
  assert.equal(res.ok, true, `unexpected spec audit issues: ${res.issues.join('; ')}`);
  assert.deepEqual(res.modulesChecked, [
    'BarocadFlexPipeInvariants',
    'BarocadFrameInvariants',
    'BarocadGearPhase',
    'BarocadMechanicalInvariants',
    'BarocadPlasticInvariants',
    'BarocadSheetMetalInvariants',
    'BarocadSurfaceSubdInvariants',
    'BernsteinBounds',
    'BooleanAndDepth',
    'BooleanStitchAndCurvature',
    'BrepEuler',
    'KinematicsAndContact',
    'Lib',
    'Prelude',
    'RevolveShellAndFeatureDag',
    'SubdCrdtAndHlrCache',
  ]);
  assert.equal(res.theoremsVerified, 212);
});

test('auditAnttSpecDirectory runs native antt machine-checker when ANTT_BIN is set', () => {
  if (!process.env.ANTT_BIN) return;
  const res = auditAnttSpecDirectory();
  assert.equal(res.ok, true, `native antt check failed: ${res.issues.join('; ')}`);
  assert.equal(res.nativeChecker.ran, true);
  assert.equal(res.nativeChecker.exitCode, 0);
  assert.ok(res.nativeChecker.admittedDeclarations >= 317, `expected >= 317 admitted declarations, got ${res.nativeChecker.admittedDeclarations}`);
  assert.equal(res.nativeChecker.rejectedDeclarations, 0);
});

test('auditAnttSpecDirectory rejects proof holes (?, {! !}), axioms, proved = False, and missing modules', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'barocss-antt-audit-test-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));

  mkdirSync(join(scratch, 'src'), { recursive: true });
  writeFileSync(
    join(scratch, 'antt-project.json'),
    JSON.stringify({ name: 'bad-spec', version: '0.1.0', src: 'src', root: 'Lib' }),
  );
  writeFileSync(join(scratch, 'src/Lib.antt'), 'pub mod Toy\npub mod MissingMod\n');
  writeFileSync(
    join(scratch, 'src/Toy.antt'),
    [
      'pub hole_thm : ℕ → ℕ',
      'hole_thm n = ?',
      'axiom fake_eq : 0 ≡ 1',
      'proved = False',
    ].join('\n'),
  );

  const res = auditAnttSpecDirectory(scratch, {
    skipNative: true,
    requiredTheorems: { Toy: ['hole_thm', 'missing_thm'] },
  });
  assert.equal(res.ok, false);
  assert.ok(res.issues.some(msg => msg.includes('MissingMod')));
  assert.ok(res.issues.some(msg => msg.includes('Incomplete proof hole')));
  assert.ok(res.issues.some(msg => msg.includes('axiom')));
  assert.ok(res.issues.some(msg => msg.includes('proved = False')));
  assert.ok(res.issues.some(msg => msg.includes('missing_thm')));
});

test('runAnttConformanceSuite verifies BrepEditor, bernsteinVectorLowerBound, booleanAnalytic, and rasterDepthTriangle', async () => {
  const report = await runAnttConformanceSuite({
    eulerSeeds: 120,
    bernsteinSeeds: 300,
    rasterTriangles: 50,
    gearTreeSeeds: 4,
    skipNative: true,
  });
  assert.equal(report.ok, true, `conformance violations: ${report.violations.join('; ')}`);
  assert.ok(report.euler.mutationsVerified > 4000);
  assert.ok(report.euler.maxGenusVerified >= 3);
  assert.equal(report.euler.maxShellsVerified, 3);
  assert.equal(report.bernstein.hullEnclosureChecks, 300 * 3 * 6);
  assert.ok(report.bernstein.certifiedPositiveCurves > 50);
  assert.equal(report.booleanAndDepth.nestedShellCount, 3);
  assert.ok(report.booleanAndDepth.nestedVolumeErrorMm3 < 1e-3);
  assert.equal(report.booleanAndDepth.splitCurvePieceCountVerified, true);
  assert.ok(report.booleanAndDepth.splitCurveVolumeErrorMm3 < 1e-3);
  assert.ok(report.stitchAndCurvature.stitchedManifoldEdgesVerified >= 60);
  assert.equal(report.stitchAndCurvature.spatialWeldPairsVerified, 500);
  assert.equal(report.revolveShellAndDag.revolveChecksVerified, 8);
  assert.equal(report.revolveShellAndDag.shellOpenGenusVerified, 1);
  assert.ok(report.revolveShellAndDag.lineageEdgesVerified >= 7);
  assert.equal(report.revolveShellAndDag.patternCountChecksVerified, 5);
  assert.equal(report.subdCrdtAndHlr.subdEulerChecksVerified, 1);
  assert.equal(report.subdCrdtAndHlr.subdStripMergeChecksVerified, 2);
  assert.equal(report.subdCrdtAndHlr.crdtCommutativityVerified, true);
  assert.equal(report.subdCrdtAndHlr.crdtRebindClassesVerified, 3);
  assert.equal(report.subdCrdtAndHlr.hlrCacheChecksVerified, 35);
  assert.ok(report.kinematicsAndContact.contactFramesVerified >= 180);
  assert.ok(report.kinematicsAndContact.frictionConeChecksVerified >= 360);
  assert.equal(report.kinematicsAndContact.springMonotonicityChecksVerified, 21);
  assert.ok(report.kinematicsAndContact.jointLimitChecksVerified >= 360);
  assert.equal(report.kinematicsAndContact.slotCenterChecksVerified, 7);
  assert.equal(report.kinematicsAndContact.hardeningCurveChecksVerified, 6);
  assert.equal(report.kinematicsAndContact.formingDeckChecksVerified, 1);
  assert.equal(report.dec24Waves.wave2bMirroredSeamAndLensChecks, 2);
  assert.equal(report.dec24Waves.wave1dBlendHealAndConeShellChecks, 4);
  assert.equal(report.dec24Waves.wave2cReplaceFaceAndWrapChecks, 3);
  assert.equal(report.dec24Waves.wave2aCircleSplitAndDedupChecks, 5);
  assert.equal(report.dec24Waves.wave1cOpenSewAndSubdGateChecks, 4);
  assert.equal(report.waves4a5a.wave4aBezierAndCrescentChecks, 3);
  assert.equal(report.waves4a5a.wave4bCurvedPipeAndSphereSplitChecks, 2);
  assert.equal(report.waves4a5a.wave4cOpenSheetFilletChecks, 1);
  assert.equal(report.waves4a5a.wave4dWatertightVCarveChecks, 1);
  assert.equal(report.waves4a5a.wave5aDirectEditChecks, 3);
  assert.equal(report.barocadGearAndShell.gearTreeTrialsVerified, 4);
  assert.equal(report.barocadGearAndShell.epicyclicRingsVerified, 3);
  assert.equal(report.barocadGearAndShell.multiOpenShellsVerified, 4);
  assert.equal(report.barocadMechanical.bearingChecksVerified, 9);
  assert.equal(report.barocadMechanical.wormChecksVerified, 5);
  assert.equal(report.barocadMechanical.bevelConeChecksVerified, 25);
  assert.equal(report.barocadMechanical.kinematicChainChecksVerified, 122);
  assert.equal(report.barocadPlastic.bossChecksVerified, 12);
  assert.equal(report.barocadPlastic.lipGrooveChecksVerified, 6);
  assert.equal(report.barocadPlastic.snapFitChecksVerified, 8);
  assert.equal(report.barocadPlastic.ventChecksVerified, 9);
  assert.equal(report.barocadPlastic.ribChecksVerified, 4);
  assert.equal(report.barocadSheetMetal.kFactorChecksVerified, 11);
  assert.equal(report.barocadSheetMetal.flangeFlatChecksVerified, 7);
  assert.equal(report.barocadSheetMetal.hemChecksVerified, 6);
  assert.equal(report.barocadSheetMetal.louverAndReliefChecksVerified, 8);
  assert.equal(report.barocadFlexPipe.sweepChecksVerified, 4);
  assert.equal(report.barocadFlexPipe.refusalChecksVerified, 4);
  assert.equal(report.barocadFlexPipe.brepChecksVerified, 3);
  assert.equal(report.barocadSurfaceSubd.thickenChecksVerified, 3);
  assert.equal(report.barocadSurfaceSubd.subdChecksVerified, 10);
  assert.equal(report.barocadSurfaceSubd.surfaceChecksVerified, 6);
  assert.equal(report.barocadFrame.frameProfileChecksVerified, 5);
  assert.equal(report.barocadFrame.frameTopologyChecksVerified, 5);
  assert.equal(report.barocadFrame.instanceChecksVerified, 2);
});
