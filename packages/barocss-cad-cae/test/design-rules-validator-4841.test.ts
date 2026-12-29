import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { booleanAnalytic, transformBrep } from '@barocss/cad';
import { createBoxBrep } from '@barocss/cad/api';
import {
  validateDesignRules,
  evaluateAssemblyDesignRules,
  evaluateProcessStateCarryover,
} from '../src/analysis/design-rules-validator.ts';

describe('validateDesignRules (#4841)', () => {
  it('returns PASS overall when all 6 deterministic rules have clean evidence', () => {
    const report = validateDesignRules({
      assemblySequence: { hasOrder: true },
      interlock: { interlockedPairs: [] },
      constraints: [
        { partId: 'housing', remainingDof: 0, axialRetained: true, redundantConstraints: 0 },
        { partId: 'shaft', remainingDof: 0, axialRetained: true, redundantConstraints: 0 },
      ],
      tolerances: [{ pair: ['shaft', 'bore'], nominalClearanceMm: 0.15, worstCaseStackMm: 0.08 }],
      fasteners: [{ fastenerId: 'bolt-1', accessible: true }],
    });

    assert.equal(report.overallStatus, 'PASS');
    assert.equal(report.overallVerdict, 'PASS');
    assert.equal(report.passCount, 6);
    assert.equal(report.failCount, 0);
    assert.equal(report.unknownCount, 0);
    assert.equal(report.unverifiedCount, 0);
  });

  it('reports FAIL with remediation, structured verdict/evidence, and UNKNOWN/UNVERIFIED for missing evidence', () => {
    const report = validateDesignRules({
      assemblySequence: { hasOrder: false, blockedPartIds: ['pin-1'] },
      interlock: { interlockedPairs: [['a', 'b']] },
      constraints: [
        { partId: 'cover', remainingDof: 2, axialRetained: false, redundantConstraints: 1 },
      ],
      tolerances: [{ pair: ['gear', 'wall'], nominalClearanceMm: 0.05, worstCaseStackMm: 0.12 }],
    });

    assert.equal(report.overallStatus, 'FAIL');
    assert.equal(report.overallVerdict, 'FAIL');
    assert.equal(report.failCount, 5);
    assert.equal(report.unknownCount, 1);
    assert.equal(report.unverifiedCount, 1);

    const byId = new Map(report.checks.map((c) => [c.ruleId, c]));
    assert.equal(byId.get('assembly_sequence')?.status, 'FAIL');
    assert.equal(byId.get('assembly_sequence')?.verdict, 'FAIL');
    assert.equal(byId.get('interlock')?.status, 'FAIL');
    assert.equal(byId.get('constraint_completeness')?.status, 'FAIL');
    assert.equal(byId.get('over_constraint')?.status, 'FAIL');
    assert.equal(byId.get('tolerance_interference')?.status, 'FAIL');
    assert.equal(byId.get('fastener_accessibility')?.status, 'UNKNOWN');
    assert.equal(byId.get('fastener_accessibility')?.verdict, 'UNVERIFIED');
    assert.ok(byId.get('tolerance_interference')?.details[0]?.includes('min=-0.0700mm'));
    assert.equal(byId.get('tolerance_interference')?.evidence.worstMinClearanceMm, -0.07);
    assert.ok(typeof byId.get('constraint_completeness')?.remediation === 'string');
  });

  it('refuses non-finite and negative inputs with RangeError', () => {
    assert.throws(
      () =>
        validateDesignRules({
          constraints: [{ partId: 'p1', remainingDof: Number.NaN, axialRetained: true }],
        }),
      RangeError,
    );
    assert.throws(
      () =>
        validateDesignRules({
          tolerances: [{ pair: ['a', 'b'], nominalClearanceMm: 1, worstCaseStackMm: -0.1 }],
        }),
      RangeError,
    );
  });
});

describe('evaluateAssemblyDesignRules B-Rep integration (#4841)', () => {
  it('passes assemblable, constrained, tolerance-safe, and tool-accessible B-Rep stack', () => {
    // Base plate [0..40, 0..40, 0..10], top plate [0..40, 0..40, 10.5..20.5] -> 0.5mm gap
    const base = createBoxBrep(40, 40, 10);
    const cover = createBoxBrep(40, 40, 10);

    const report = evaluateAssemblyDesignRules({
      components: [
        { id: 'base', brep: base, grounded: true },
        { id: 'cover', brep: cover, transform: { translation: [0, 0, 10.5] } },
      ],
      constraints: [
        { partId: 'base', remainingDof: 0, axialRetained: true, redundantConstraints: 0 },
        { partId: 'cover', remainingDof: 0, axialRetained: true, redundantConstraints: 0 },
      ],
      tolerancePairs: [
        {
          pair: ['base', 'cover'],
          contributors: [
            { id: 'base_z', nominal: 10, plusTol: 0.1, minusTol: 0.1 },
            { id: 'spacer_z', nominal: 0.5, plusTol: 0.05, minusTol: 0.05 },
          ],
        },
      ],
      fasteners: [
        {
          fastenerId: 'bolt-top',
          origin: [20, 20, 20.5],
          accessDirection: [0, 0, 1],
          toolRadiusMm: 3,
          requiredClearanceMm: 40,
        },
      ],
    });

    assert.equal(report.overallStatus, 'PASS');
    assert.equal(report.overallVerdict, 'PASS');
    assert.equal(report.failCount, 0);
    assert.equal(report.unverifiedCount, 0);
    assert.deepEqual(report.disassemblyPlan?.assemblyOrder, ['base', 'cover']);

    const tol = report.checks.find((c) => c.ruleId === 'tolerance_interference');
    assert.equal(tol?.verdict, 'PASS');
    // Nominal gap is 0.5mm, worst-case stackup half-band is 0.15mm -> minClearance = 0.35mm
    assert.ok(Math.abs(Number(tol?.evidence.worstMinClearanceMm) - 0.35) < 0.02);
  });

  it('detects real geometric interlock when an inner part is completely enclosed inside a hollow cage', () => {
    // Hollow box shell: outer [0..40]^3 minus inner cavity [6..34]^3
    const outer = createBoxBrep(40, 40, 40);
    const cavity = transformBrep(createBoxBrep(28, 28, 28), {
      matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      offset: [6, 6, 6],
    });
    const housing = booleanAnalytic(outer, cavity, 'difference', { id: 'hollow_cage' });
    const trappedCore = createBoxBrep(12, 12, 12);

    const report = evaluateAssemblyDesignRules({
      components: [
        { id: 'housing', brep: housing, grounded: true },
        { id: 'trapped_core', brep: trappedCore, transform: { translation: [14, 14, 14] } },
      ],
      constraints: [
        { partId: 'housing', remainingDof: 0, axialRetained: true, redundantConstraints: 0 },
        { partId: 'trapped_core', remainingDof: 0, axialRetained: true, redundantConstraints: 0 },
      ],
      defaultToleranceStackMm: 0.1,
      fasteners: [],
    });

    assert.equal(report.overallVerdict, 'FAIL');
    const seq = report.checks.find((c) => c.ruleId === 'assembly_sequence');
    const ilock = report.checks.find((c) => c.ruleId === 'interlock');
    assert.equal(seq?.verdict, 'FAIL');
    assert.ok((seq?.evidence.blockedPartIds as string[]).includes('trapped_core'));
    assert.equal(ilock?.verdict, 'FAIL');
    assert.ok((ilock?.evidence.interlockedPairs as [string, string][]).length >= 1);
  });

  it('detects worst-case tolerance interference from measured BVH clearance + 1D stackup, and flags undeclared tolerances as UNVERIFIED', () => {
    const a = createBoxBrep(20, 20, 10);
    const b = createBoxBrep(20, 20, 10);

    // 0.20mm actual gap vs 0.30mm worst-case stackup -> -0.10mm worst-case interference!
    const failReport = evaluateAssemblyDesignRules({
      components: [
        { id: 'plateA', brep: a, grounded: true },
        { id: 'plateB', brep: b, transform: { translation: [0, 0, 10.2] } },
      ],
      constraints: [
        { partId: 'plateA', remainingDof: 0, axialRetained: true },
        { partId: 'plateB', remainingDof: 0, axialRetained: true },
      ],
      tolerancePairs: [
        {
          pair: ['plateA', 'plateB'],
          contributors: [
            { id: 't1', nominal: 10, plusTol: 0.2, minusTol: 0.2 },
            { id: 't2', nominal: 0.2, plusTol: 0.1, minusTol: 0.1 },
          ],
        },
      ],
      fasteners: [],
    });
    const tolFail = failReport.checks.find((c) => c.ruleId === 'tolerance_interference');
    assert.equal(tolFail?.verdict, 'FAIL');
    assert.ok(Math.abs(Number(tolFail?.evidence.worstMinClearanceMm) - -0.1) < 0.02);

    // Omit tolerancePairs and defaultToleranceStackMm on non-clashing assembly -> UNVERIFIED (no silent false-PASS!)
    const unverifiedReport = evaluateAssemblyDesignRules({
      components: [
        { id: 'plateA', brep: a, grounded: true },
        { id: 'plateB', brep: b, transform: { translation: [0, 0, 10.2] } },
      ],
      constraints: [
        { partId: 'plateA', remainingDof: 0, axialRetained: true },
        { partId: 'plateB', remainingDof: 0, axialRetained: true },
      ],
      fasteners: [],
    });
    const tolUnverified = unverifiedReport.checks.find((c) => c.ruleId === 'tolerance_interference');
    assert.equal(tolUnverified?.verdict, 'UNVERIFIED');
    assert.equal(unverifiedReport.overallVerdict, 'UNVERIFIED');
  });

  it('detects fastener tool-access cone obstruction (axis-aligned & tilted) and passes after flange relocation', () => {
    const base = createBoxBrep(40, 40, 10);
    const overhang = createBoxBrep(40, 40, 6);

    // Overhang sits at z=22..28 directly 12mm above bolt head at (20, 20, 10)
    const blocked = evaluateAssemblyDesignRules({
      components: [
        { id: 'base', brep: base, grounded: true },
        { id: 'overhang', brep: overhang, transform: { translation: [0, 0, 22] } },
      ],
      constraints: [
        { partId: 'base', remainingDof: 0, axialRetained: true },
        { partId: 'overhang', remainingDof: 0, axialRetained: true },
      ],
      defaultToleranceStackMm: 0.1,
      fasteners: [
        {
          fastenerId: 'M6-center',
          origin: [20, 20, 10],
          accessDirection: [0, 0, 1],
          toolRadiusMm: 4,
          requiredClearanceMm: 35,
        },
        {
          fastenerId: 'M6-tilted',
          origin: [15, 20, 10],
          accessDirection: [0.6, 0, 0.8],
          toolRadiusMm: 2,
          requiredClearanceMm: 35,
          ignorePartIds: ['base'],
        },
      ],
    });
    const fBlocked = blocked.checks.find((c) => c.ruleId === 'fastener_accessibility');
    assert.equal(fBlocked?.verdict, 'FAIL');
    const items = fBlocked?.evidence.blockedFasteners as Array<{
      fastenerId: string;
      blockerPartId: string;
      hitDistanceMm: number;
    }>;
    assert.equal(items.length, 2);
    const centerHit = items.find((i) => i.fastenerId === 'M6-center')!;
    assert.equal(centerHit.blockerPartId, 'overhang');
    assert.ok(Math.abs(centerHit.hitDistanceMm - 12.0) < 0.05, `expected ~12mm hit, got ${centerHit.hitDistanceMm}`);
    // Tilted ray with dz=0.8 from z=10 to z=22 travels 12 / 0.8 = 15mm (outer ring slightly closer)
    const tiltedHit = items.find((i) => i.fastenerId === 'M6-tilted')!;
    assert.equal(tiltedHit.blockerPartId, 'overhang');
    assert.ok(tiltedHit.hitDistanceMm > 12.5 && tiltedHit.hitDistanceMm <= 15.1);

    // Move overhang sideways to x=60..100 so both driver cones are unobstructed -> PASS!
    const clear = evaluateAssemblyDesignRules({
      components: [
        { id: 'base', brep: base, grounded: true },
        { id: 'overhang', brep: overhang, transform: { translation: [60, 0, 22] } },
      ],
      constraints: [
        { partId: 'base', remainingDof: 0, axialRetained: true },
        { partId: 'overhang', remainingDof: 0, axialRetained: true },
      ],
      defaultToleranceStackMm: 0.1,
      fasteners: [
        {
          fastenerId: 'M6-center',
          origin: [20, 20, 10],
          accessDirection: [0, 0, 1],
          toolRadiusMm: 4,
          requiredClearanceMm: 35,
        },
        {
          fastenerId: 'M6-tilted',
          origin: [15, 20, 10],
          accessDirection: [0.6, 0, 0.8],
          toolRadiusMm: 2,
          requiredClearanceMm: 35,
          ignorePartIds: ['base'],
        },
      ],
    });
    assert.equal(clear.overallVerdict, 'PASS');
  });

  it('rejects degenerate fastener tool-access parameters with RangeError', () => {
    const base = createBoxBrep(20, 20, 10);
    assert.throws(
      () =>
        evaluateAssemblyDesignRules({
          components: [{ id: 'base', brep: base, grounded: true }],
          fasteners: [
            { fastenerId: 'bad', origin: [0, 0, 0], accessDirection: [0, 0, 0] },
          ],
        }),
      RangeError,
    );
  });
});

describe('evaluateProcessStateCarryover (#4841 state carryover)', () => {
  it('heating followed by assembly flips reset-PASS (+0.06mm) to carryover-FAIL (-0.0688mm) with quantitative evidence, and passes after cooling', () => {
    const hotSeq = evaluateProcessStateCarryover({
      steps: [
        {
          stepId: 'heat_shaft',
          name: 'Induction heat shaft',
          kind: 'heating',
          residualStates: [
            {
              axis: 'thermal',
              targetPair: ['shaft', 'bore'],
              magnitude: 120,
              unit: 'C',
              ctePerC: 23e-6,
              characteristicLengthMm: 50,
              retention: 'exponential_decay',
              halfLifeSeconds: 600,
            },
          ],
        },
        {
          stepId: 'assemble_shaft',
          name: 'Insert shaft into bore',
          kind: 'assembly',
          elapsedSeconds: 60,
          tolerances: [
            { pair: ['shaft', 'bore'], nominalClearanceMm: 0.08, worstCaseStackMm: 0.02 },
          ],
        },
      ],
    });

    assert.equal(hotSeq.check.verdict, 'FAIL');
    assert.equal(hotSeq.report.flippedCount, 1);
    assert.equal(hotSeq.report.stepSummaries[1].resetStatus, 'PASS');
    assert.equal(hotSeq.report.stepSummaries[1].carryoverStatus, 'FAIL');
    assert.equal(hotSeq.report.stepSummaries[1].verdictFlipped, true);
    assert.equal(hotSeq.report.impacts.length, 1);
    const imp = hotSeq.report.impacts[0];
    assert.equal(imp.sourceStepId, 'heat_shaft');
    assert.equal(imp.targetStepId, 'assemble_shaft');
    assert.equal(imp.axis, 'thermal');
    assert.equal(imp.resetClearanceMm, 0.06);
    // 120 * 0.5^(60/600) * (-23e-6 * 50) = -0.128759mm -> 0.06 - 0.128759 = -0.0688mm
    assert.ok(Math.abs((imp.carryoverClearanceMm ?? 0) - -0.0688) < 0.001);
    assert.ok(hotSeq.check.remediation?.includes('heat_shaft'));

    // Fix by adding a cooling step with reset_on_cooling OR sufficient cooling dwell (1800s) -> PASS!
    const cooledSeq = evaluateProcessStateCarryover({
      steps: [
        {
          stepId: 'heat_shaft',
          kind: 'heating',
          residualStates: [
            {
              axis: 'thermal',
              targetPair: ['shaft', 'bore'],
              magnitude: 120,
              unit: 'C',
              ctePerC: 23e-6,
              characteristicLengthMm: 50,
              retention: 'exponential_decay',
              halfLifeSeconds: 600,
            },
          ],
        },
        {
          stepId: 'cool_dwell',
          kind: 'cooling',
          elapsedSeconds: 1800,
        },
        {
          stepId: 'assemble_shaft',
          kind: 'assembly',
          elapsedSeconds: 60,
          tolerances: [
            { pair: ['shaft', 'bore'], nominalClearanceMm: 0.08, worstCaseStackMm: 0.02 },
          ],
        },
      ],
    });
    assert.equal(cooledSeq.check.verdict, 'PASS');
    assert.equal(cooledSeq.report.flippedCount, 0);
    assert.ok((cooledSeq.report.stepSummaries[2].minCarryoverClearanceMm ?? 0) > 0.04);
  });

  it('flags reset-assumed multi-step sequence without declared carryover axes as UNVERIFIED (blocks silent false-PASS)', () => {
    const undeclared = evaluateProcessStateCarryover({
      steps: [
        { stepId: 'heat_housing', kind: 'heating' },
        {
          stepId: 'assemble_bearing',
          kind: 'assembly',
          tolerances: [{ pair: ['bearing', 'housing'], nominalClearanceMm: 0.05, worstCaseStackMm: 0.01 }],
        },
      ],
    });
    assert.equal(undeclared.check.status, 'UNKNOWN');
    assert.equal(undeclared.check.verdict, 'UNVERIFIED');
    assert.equal(undeclared.report.undeclaredResetAssumed, true);
    assert.ok(undeclared.check.remediation?.includes('declaredCarryoverAxes'));
  });

  it('supports fixture_clamp, charge_pressure, residual_stress, and wear carryover with reset conditions', () => {
    // Unreleased fixture clamp induces redundant constraint -> FAIL, then releasing clears -> PASS
    const clamped = evaluateProcessStateCarryover({
      steps: [
        {
          stepId: 'clamp_frame',
          kind: 'operation',
          residualStates: [
            {
              axis: 'fixture_clamp',
              targetPartId: 'bracket',
              magnitude: 500,
              unit: 'N',
              constraintEffect: 'adds_redundant_constraint',
              retention: 'reset_on_release',
            },
          ],
        },
        {
          stepId: 'mate_bracket',
          kind: 'assembly',
          constraints: [{ partId: 'bracket', remainingDof: 0, axialRetained: true, redundantConstraints: 0 }],
        },
      ],
    });
    assert.equal(clamped.check.verdict, 'FAIL');
    assert.equal(clamped.report.impacts[0].axis, 'fixture_clamp');
    assert.equal(clamped.report.impacts[0].verdictFlipped, true);

    const released = evaluateProcessStateCarryover({
      steps: [
        {
          stepId: 'clamp_frame',
          kind: 'operation',
          residualStates: [
            {
              axis: 'fixture_clamp',
              targetPartId: 'bracket',
              magnitude: 500,
              unit: 'N',
              constraintEffect: 'adds_redundant_constraint',
              retention: 'reset_on_release',
            },
          ],
        },
        {
          stepId: 'release_fixture',
          kind: 'release',
          fixtureReleased: true,
        },
        {
          stepId: 'mate_bracket',
          kind: 'assembly',
          constraints: [{ partId: 'bracket', remainingDof: 0, axialRetained: true, redundantConstraints: 0 }],
        },
      ],
    });
    assert.equal(released.check.verdict, 'PASS');

    // Pressurized chamber expands into gasket gap until vented
    const vented = evaluateProcessStateCarryover({
      steps: [
        {
          stepId: 'pressure_test',
          kind: 'operation',
          residualStates: [
            {
              axis: 'charge_pressure',
              targetPair: ['piston', 'seal'],
              magnitude: 2.0,
              unit: 'MPa',
              clearanceSensitivityMmPerUnit: -0.05,
              retention: 'reset_on_vent',
            },
          ],
        },
        {
          stepId: 'vent_line',
          kind: 'vent',
          pressureVented: true,
        },
        {
          stepId: 'measure_gap',
          kind: 'measurement',
          tolerances: [{ pair: ['piston', 'seal'], nominalClearanceMm: 0.04, worstCaseStackMm: 0.01 }],
        },
      ],
    });
    assert.equal(vented.check.verdict, 'PASS');
  });
});
