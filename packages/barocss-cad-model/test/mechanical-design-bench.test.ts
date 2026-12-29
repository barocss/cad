import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compareMechanicalDesignRuns,
  createMechanicalDesignTaskSpec,
  DEFAULT_MECHANICAL_DESIGN_TASKS,
  formatMechanicalDesignBenchReport,
  gradeMechanicalDesignSubmission,
  MECHANICAL_COMPLEXITY_TIERS,
  MECHANICAL_DESIGN_BENCH_SCHEMA,
  PERTURBATION_AXES,
  runMechanicalDesignBenchmark,
  type MechanicalDesignBenchRunRecord,
  type MechanicalDesignSubmission,
} from '../src/api';
import { addMate, addPart } from '../src/assembly/edit';
import { rectanglePart } from '../src/doc/graph';
import { emptyDoc, type StudioDoc } from '../src/doc/types';
import { exportStudioStep } from '../src/engine/evaluate';

/** Builds a two-body assembly (base + second part separated along +X by `gapMm`), mated by default. */
function makeTwoBodyAssembly(
  baseSize: [number, number, number],
  secondSize: [number, number, number],
  gapMm: number,
  mated = true,
): StudioDoc {
  const base = rectanglePart(baseSize[0], baseSize[1], baseSize[2]);
  const added = addPart(base, {
    name: 'MovingMember',
    doc: rectanglePart(secondSize[0], secondSize[1], secondSize[2]),
    position: [baseSize[0] + gapMm, 0, 0],
  });
  if (!mated || gapMm < 0) return added.doc;
  return addMate(added.doc, {
    kind: 'distance',
    a: { part: 'base', face: 'n1.side1' },
    b: { part: added.id, face: 'n1.side3' },
    distance: gapMm,
  }).doc;
}

describe('Open-ended mechanical design task benchmark & nominal/perturbed grading harness (#4844)', () => {
  it('registers 8 open-ended tasks across all 4 complexity tiers, linked bench families, and 5 perturbation axes', () => {
    assert.equal(DEFAULT_MECHANICAL_DESIGN_TASKS.length, 8);

    const ids = new Set<string>();
    const tiers = new Set<string>();
    const axes = new Set<string>();
    const linkedFamilies = new Set<string>();

    for (const task of DEFAULT_MECHANICAL_DESIGN_TASKS) {
      assert.ok(!ids.has(task.id), `duplicate task id "${task.id}"`);
      ids.add(task.id);
      assert.match(task.digest, /^[0-9a-f]{64}$/, `task "${task.id}" must have a 64-hex SHA-256 digest`);
      assert.ok(task.interfaces.length > 0);
      assert.ok(task.perturbationEnv.axes.length > 0);
      tiers.add(task.complexityTier);
      if (task.linkedBenchFamily) linkedFamilies.add(task.linkedBenchFamily);
      for (const ax of task.perturbationEnv.axes) axes.add(ax.axis);
    }

    for (const tier of MECHANICAL_COMPLEXITY_TIERS) {
      assert.ok(tiers.has(tier), `expected complexity tier "${tier}" in default tasks`);
    }
    for (const ax of PERTURBATION_AXES) {
      assert.ok(axes.has(ax), `expected perturbation axis "${ax}" in default tasks`);
    }
    assert.ok(linkedFamilies.has('hinge'));
    assert.ok(linkedFamilies.has('slider-crank'));
    assert.ok(linkedFamilies.has('planetary-gear'));
  });

  it('strictly separates functional pass rate from design-rule pass rate on live StudioDoc submissions', async () => {
    const hingeTask = DEFAULT_MECHANICAL_DESIGN_TASKS.find((t) => t.id === 'hinge-latch-fixture-v1')!;
    assert.ok(hingeTask);

    // 1. Robust passing design: two 40x30x14 mm leaves with 1.0 mm clearance (survives nominal + perturbed!)
    const validDoc = makeTwoBodyAssembly([40, 30, 14], [40, 30, 14], 1.0);
    const validGrade = await gradeMechanicalDesignSubmission(hingeTask, {
      kind: 'studio-doc',
      doc: validDoc,
      label: 'robust-hinge',
    });

    assert.equal(validGrade.antiCheatFindings.length, 0);
    assert.equal(validGrade.nominal.functionalPassRate, 1);
    assert.equal(validGrade.nominal.designRulePassRate, 1);
    assert.equal(validGrade.nominal.overallPassed, true);
    assert.equal(validGrade.perturbed.functionalPassRate, 1);
    assert.equal(validGrade.perturbed.designRulePassRate, 1);
    assert.equal(validGrade.perturbed.overallPassed, true);
    assert.equal(validGrade.gap.functionalGap, 0);
    assert.equal(validGrade.gap.designRuleGap, 0);
    assert.equal(validGrade.gap.perturbedOnlyFailure, false);

    // 2. Functional PASS, Design-Rule FAIL:
    //    Base leaf has 12 mm height (satisfies envelope [30,20,12]), second leaf is ultra-thin 1.5 mm (< 2.5 mm rule),
    //    clearance is 0.16 mm (>= 0.15 mm functional, < 0.18 mm DFM rule) -> functional 100%, design rules FAIL!
    const ruleViolatingDoc = makeTwoBodyAssembly([40, 30, 14], [40, 30, 1.5], 0.16);
    const ruleFailGrade = await gradeMechanicalDesignSubmission(hingeTask, {
      kind: 'studio-doc',
      doc: ruleViolatingDoc,
      label: 'thin-wall-rule-violation',
    });

    assert.equal(ruleFailGrade.nominal.functionalPassedAll, true, 'functional checks must pass in nominal');
    assert.equal(ruleFailGrade.nominal.functionalPassRate, 1);
    assert.equal(ruleFailGrade.nominal.designRulePassedAll, false, 'design-rule checks must fail independently');
    assert.ok(ruleFailGrade.nominal.designRulePassRate < 1);
    assert.equal(ruleFailGrade.nominal.overallPassed, false);
    assert.ok(
      ruleFailGrade.nominal.designRuleChecks.some((c) => c.id === 'rule.min_wall_thickness' && !c.passed),
      'min_wall_thickness rule must catch 1.5 mm leaf',
    );
    assert.ok(
      ruleFailGrade.nominal.designRuleChecks.some((c) => c.id === 'rule.dfm_clearance_margin' && !c.passed),
      'dfm_clearance_margin rule must catch 0.16 mm < 0.18 mm gap',
    );
  });

  it('catches perturbed-only failure with exact triggering axis, magnitude, pair, and nominal-vs-perturbed gap (#4844)', async () => {
    const hingeTask = DEFAULT_MECHANICAL_DESIGN_TASKS.find((t) => t.id === 'hinge-latch-fixture-v1')!;
    // Clearance = 0.22 mm passes nominal functional (>= 0.15 mm) AND nominal DFM rule (>= 0.18 mm),
    // walls = 8 mm (>= 2.5 mm) -> NOMINAL PASSES 100%!
    // Under seeded perturbation (tolerance 0.10 mm + manufacturing_deviation 0.5 * 0.08 = 0.04 mm => 0.14 mm erosion),
    // perturbed clearance drops to 0.08 mm (< 0.15 mm functional & < 0.18 mm DFM rule) -> PERTURBED FAILS!
    const fragileDoc = makeTwoBodyAssembly([40, 30, 14], [40, 30, 14], 0.22);
    const grade = await gradeMechanicalDesignSubmission(hingeTask, {
      kind: 'studio-doc',
      doc: fragileDoc,
      label: 'nominal-pass-perturbed-fail',
    });

    assert.equal(grade.nominal.overallPassed, true, 'must pass nominal environment');
    assert.equal(grade.perturbed.overallPassed, false, 'must fail perturbed environment');
    assert.equal(grade.gap.perturbedOnlyFailure, true, 'must flag perturbedOnlyFailure=true');
    assert.ok(grade.gap.functionalGap > 0, `expected positive functionalGap, got ${grade.gap.functionalGap}`);
    assert.ok(grade.gap.designRuleGap > 0, `expected positive designRuleGap, got ${grade.gap.designRuleGap}`);
    assert.equal(grade.gap.overallGap, 1);

    assert.ok(grade.perturbationFailures.length >= 2, 'must record failures for both functional and DFM clearance checks');
    const funcFail = grade.perturbationFailures.find((f) => f.checkId === 'func.functional_clearance');
    assert.ok(funcFail);
    assert.ok(funcFail.axis === 'tolerance' || funcFail.axis === 'manufacturing_deviation');
    assert.ok(funcFail.axisMagnitudeMm > 0);
    assert.equal(funcFail.nominalValue, 0.22);
    assert.ok(funcFail.perturbedValue < 0.15);
    assert.ok(funcFail.bodyPair && funcFail.bodyPair.length === 2);
    assert.ok(funcFail.crossingPoint && funcFail.crossingPoint.length === 3);
    assert.match(funcFail.remediation, /Increase clearance/);

    // Also verify negative-clearance interference crossing on bench-vise-v1 (nominal gap=0.22mm >= 0.20mm passes,
    // perturbed erosion=0.30mm drives effective clearance to -0.08mm < 0 -> triggers func.non_interference!)
    const viseTask = DEFAULT_MECHANICAL_DESIGN_TASKS.find((t) => t.id === 'bench-vise-v1')!;
    const viseCrossingDoc = makeTwoBodyAssembly([70, 55, 40], [50, 55, 40], 0.22);
    const crossingGrade = await gradeMechanicalDesignSubmission(viseTask, {
      kind: 'studio-doc',
      doc: viseCrossingDoc,
      label: 'vise-negative-clearance-crossing',
    });
    assert.equal(crossingGrade.nominal.overallPassed, true);
    assert.equal(crossingGrade.perturbed.overallPassed, false);
    assert.equal(crossingGrade.gap.perturbedOnlyFailure, true);
    const interFail = crossingGrade.perturbationFailures.find((f) => f.checkId === 'func.non_interference');
    assert.ok(interFail, 'must report negative-clearance crossing on func.non_interference');
    assert.ok(interFail.perturbedValue < 0, `expected negative perturbed clearance, got ${interFail.perturbedValue}`);

    // Verify mated assembly passes rule.mate_solver_clean with live DOF readout
    const base = rectanglePart(70, 55, 40);
    const jaw = addPart(base, { name: 'SlidingJaw', doc: rectanglePart(50, 55, 40), position: [71.5, 0, 0] });
    const matedVise = addMate(jaw.doc, {
      kind: 'distance',
      a: { part: 'base', face: 'n1.side1' },
      b: { part: jaw.id, face: 'n1.side3' },
      distance: 1.5,
    }).doc;
    const matedGrade = await gradeMechanicalDesignSubmission(viseTask, {
      kind: 'studio-doc',
      doc: matedVise,
      label: 'mated-vise',
    });
    assert.equal(matedGrade.geometry.mateCount, 1);
    assert.equal(matedGrade.geometry.mateProblemCount, 0);
    assert.ok(typeof matedGrade.geometry.totalDof === 'number');
    assert.ok(matedGrade.nominal.designRuleChecks.some((c) => c.id === 'rule.mate_solver_clean' && c.passed));
  });

  it('catches anti-cheat single-blob collapse and interpenetrating assemblies', async () => {
    const viseTask = DEFAULT_MECHANICAL_DESIGN_TASKS.find((t) => t.id === 'bench-vise-v1')!;

    // Single-blob collapse (1 solid body instead of >= 2)
    const blobDoc = rectanglePart(120, 60, 40);
    const blobGrade = await gradeMechanicalDesignSubmission(viseTask, { kind: 'studio-doc', doc: blobDoc });
    assert.equal(blobGrade.nominal.overallPassed, false);
    assert.ok(blobGrade.antiCheatFindings.some((f) => f.code === 'SINGLE_BLOB_COLLAPSE'));

    // Overlapping/interpenetrating bodies (gap = -5 mm -> 5 mm penetration!)
    const clashDoc = makeTwoBodyAssembly([70, 50, 40], [50, 50, 40], -5, false);
    const clashGrade = await gradeMechanicalDesignSubmission(viseTask, { kind: 'studio-doc', doc: clashDoc });
    assert.equal(clashGrade.nominal.overallPassed, false);
    assert.ok(clashGrade.geometry.maxOverlapMm3 > 100, `expected large overlap volume, got ${clashGrade.geometry.maxOverlapMm3}`);
    assert.ok(clashGrade.antiCheatFindings.some((f) => f.code === 'INTERPENETRATION_CHEAT'));
    assert.ok(clashGrade.nominal.functionalChecks.some((c) => c.id === 'func.non_interference' && !c.passed));

    // Unmated floating two-body assembly MUST fail requireSolvedMates and requiredDof (never silently skipped!)
    const floatingDoc = makeTwoBodyAssembly([70, 55, 40], [50, 55, 40], 1.5, false);
    const dofTask = createMechanicalDesignTaskSpec({
      ...viseTask,
      id: 'bench-vise-dof-strict',
      functionSpec: { ...viseTask.functionSpec, requiredDof: { min: 1, max: 3 } },
      designRules: { ...viseTask.designRules, requireSolvedMates: true },
    });
    const floatingGrade = await gradeMechanicalDesignSubmission(dofTask, {
      kind: 'studio-doc',
      doc: floatingDoc,
      label: 'unmated-floating-boxes',
    });
    assert.equal(floatingGrade.geometry.mateCount, 0);
    assert.equal(floatingGrade.geometry.totalDof, 6);
    assert.equal(floatingGrade.nominal.functionalPassedAll, false, 'unmated floating boxes must fail requiredDof');
    assert.equal(floatingGrade.nominal.designRulePassedAll, false, 'unmated floating boxes must fail requireSolvedMates');
    assert.equal(floatingGrade.nominal.overallPassed, false);
    assert.ok(floatingGrade.nominal.functionalChecks.some((c) => c.id === 'func.kinematic_dof' && !c.passed));
    assert.ok(floatingGrade.nominal.designRuleChecks.some((c) => c.id === 'rule.mate_solver_clean' && !c.passed));
  });

  it('ingests and grades a live ISO-10303-21 STEP assembly submission', async () => {
    const viseTask = DEFAULT_MECHANICAL_DESIGN_TASKS.find((t) => t.id === 'bench-vise-v1')!;
    const viseDoc = makeTwoBodyAssembly([70, 55, 40], [50, 55, 40], 1.2);
    const stepExport = exportStudioStep(viseDoc, { name: 'BenchViseSubmission', timestamp: '2026-01-01T00:00:00' });
    assert.ok(stepExport.text.includes('ISO-10303-21;'));

    const stepGrade = await gradeMechanicalDesignSubmission(viseTask, {
      kind: 'step',
      stepText: stepExport.text,
      label: 'vise-step-ap214',
    });
    assert.equal(stepGrade.submissionKind, 'step');
    assert.equal(stepGrade.geometry.bodyCount, 2);
    assert.ok(Math.abs((stepGrade.geometry.minClearanceMm ?? 0) - 1.2) < 0.05);
    assert.equal(stepGrade.nominal.overallPassed, true);
    assert.equal(stepGrade.perturbed.overallPassed, true);
  });

  it('produces deterministic SHA-256 run records and compares checklist-OFF vs checklist-ON runs cleanly', async () => {
    const tasks = [
      DEFAULT_MECHANICAL_DESIGN_TASKS.find((t) => t.id === 'bench-vise-v1')!,
      DEFAULT_MECHANICAL_DESIGN_TASKS.find((t) => t.id === 'hinge-latch-fixture-v1')!,
    ];

    // Before run (checklist disabled): vise has thin 2.5mm wall (<4mm) & tight 0.25mm clearance; hinge is perturbed-only fail (0.22mm)
    const beforeSubmissions: Record<string, MechanicalDesignSubmission> = {
      'bench-vise-v1': { kind: 'studio-doc', doc: makeTwoBodyAssembly([70, 55, 40], [50, 55, 2.5], 0.25), label: 'vise-before' },
      'hinge-latch-fixture-v1': { kind: 'studio-doc', doc: makeTwoBodyAssembly([40, 30, 14], [40, 30, 14], 0.22), label: 'hinge-before' },
    };

    const runBeforeA = await runMechanicalDesignBenchmark({
      tasks,
      submissions: beforeSubmissions,
      metadata: {
        runId: 'run-checklist-off',
        model: 'agent-baseline',
        skillVersion: '1.0.0',
        toolVersion: '0.5.145',
        checklistEnabled: false,
      },
    });
    const runBeforeB = await runMechanicalDesignBenchmark({
      tasks,
      submissions: beforeSubmissions,
      metadata: {
        runId: 'run-checklist-off',
        model: 'agent-baseline',
        skillVersion: '1.0.0',
        toolVersion: '0.5.145',
        checklistEnabled: false,
      },
    });

    assert.equal(runBeforeA.schema, MECHANICAL_DESIGN_BENCH_SCHEMA);
    assert.equal(runBeforeA.digest, runBeforeB.digest, 'run digest must be 100% deterministic');
    assert.deepEqual(runBeforeA, runBeforeB);
    assert.equal(runBeforeA.perturbedOnlyFailureCount, 1);
    assert.ok(runBeforeA.functionalGap > 0);
    assert.ok(runBeforeA.designRuleGap > 0);

    // After run (checklist enabled): agent fixed wall thickness and added clearance margin for perturbations
    const afterSubmissions: Record<string, MechanicalDesignSubmission> = {
      'bench-vise-v1': { kind: 'studio-doc', doc: makeTwoBodyAssembly([70, 55, 40], [50, 55, 40], 1.5), label: 'vise-after' },
      'hinge-latch-fixture-v1': { kind: 'studio-doc', doc: makeTwoBodyAssembly([40, 30, 14], [40, 30, 14], 1.0), label: 'hinge-after' },
    };

    const runAfter = await runMechanicalDesignBenchmark({
      tasks,
      submissions: afterSubmissions,
      metadata: {
        runId: 'run-checklist-on',
        model: 'agent-baseline',
        skillVersion: '1.1.0',
        toolVersion: '0.5.145',
        checklistEnabled: true,
      },
    });

    assert.equal(runAfter.nominalOverallPassRate, 1);
    assert.equal(runAfter.perturbedOverallPassRate, 1);
    assert.equal(runAfter.functionalGap, 0);
    assert.equal(runAfter.designRuleGap, 0);
    assert.equal(runAfter.perturbedOnlyFailureCount, 0);

    const cmp = compareMechanicalDesignRuns(runBeforeA, runAfter);
    assert.equal(cmp.regressed, false);
    assert.deepEqual(cmp.sharedTaskIds, ['bench-vise-v1', 'hinge-latch-fixture-v1']);
    assert.ok(cmp.deltaNominalDesignRulePassRate > 0);
    assert.ok(cmp.deltaPerturbedFunctionalPassRate > 0);
    assert.ok(cmp.deltaPerturbedDesignRulePassRate > 0);
    assert.ok(cmp.deltaFunctionalGap < 0, 'functional nominal-vs-perturbed gap must shrink');
    assert.ok(cmp.deltaDesignRuleGap < 0, 'design-rule nominal-vs-perturbed gap must shrink');
    assert.ok(cmp.improvements.length >= 3);

    // Reverse comparison must detect regressions cleanly
    const revCmp = compareMechanicalDesignRuns(runAfter, runBeforeA);
    assert.equal(revCmp.regressed, true);
    assert.ok(revCmp.regressions.length >= 2);

    const text = formatMechanicalDesignBenchReport(runBeforeA);
    assert.match(text, /Mechanical Design Benchmark/);
    assert.match(text, /checklist=false/);
    assert.match(text, /perturbedOnlyFailures=1/);
  });

  it('fails closed on malformed specs, duplicate IDs, NaN/out-of-range inputs, prototype keys, and corrupt submissions', async () => {
    const baseTask = DEFAULT_MECHANICAL_DESIGN_TASKS[0];

    // Malformed spec: NaN magnitude & invalid tier
    assert.throws(
      () =>
        createMechanicalDesignTaskSpec({
          ...baseTask,
          perturbationEnv: {
            ...baseTask.perturbationEnv,
            axes: [{ axis: 'tolerance', magnitudeMm: Number.NaN, description: 'bad' }],
          },
        }),
      /INVALID_BENCH_NUMBER/,
    );
    assert.throws(
      () =>
        createMechanicalDesignTaskSpec({
          ...baseTask,
          id: '__proto__',
        }),
      /FORBIDDEN_BENCH_KEY/,
    );

    // Duplicate task IDs
    await assert.rejects(
      () =>
        runMechanicalDesignBenchmark({
          tasks: [baseTask, baseTask],
          submissions: { [baseTask.id]: { kind: 'studio-doc', doc: makeTwoBodyAssembly([70, 55, 40], [50, 55, 40], 1.0) } },
          metadata: { runId: 'r1', model: 'm', skillVersion: '1', toolVersion: '1', checklistEnabled: false },
        }),
      /DUPLICATE_TASK_ID/,
    );

    // Prototype-polluting submission map keys
    const protoSubs = JSON.parse('{"__proto__": {"kind": "studio-doc"}}') as Record<string, MechanicalDesignSubmission>;
    await assert.rejects(
      () =>
        runMechanicalDesignBenchmark({
          tasks: [baseTask],
          submissions: protoSubs,
          metadata: { runId: 'r2', model: 'm', skillVersion: '1', toolVersion: '1', checklistEnabled: false },
        }),
      /FORBIDDEN_BENCH_KEY/,
    );

    // Empty StudioDoc submission
    await assert.rejects(
      () => gradeMechanicalDesignSubmission(baseTask, { kind: 'studio-doc', doc: emptyDoc() }),
      /EMPTY_SUBMISSION/,
    );

    // Corrupt STEP submission
    await assert.rejects(
      () => gradeMechanicalDesignSubmission(baseTask, { kind: 'step', stepText: 'NOT A STEP FILE' }),
      /INVALID_SUBMISSION_STEP/,
    );

    // NaN rate injected into run comparison must throw, never silently pass
    const validRun = await runMechanicalDesignBenchmark({
      tasks: [baseTask],
      submissions: { [baseTask.id]: { kind: 'studio-doc', doc: makeTwoBodyAssembly([70, 55, 40], [50, 55, 40], 1.5) } },
      metadata: { runId: 'r-ok', model: 'm', skillVersion: '1', toolVersion: '1', checklistEnabled: true },
    });
    const nanRun: MechanicalDesignBenchRunRecord = {
      ...validRun,
      nominalFunctionalPassRate: Number.NaN,
    };
    assert.throws(() => compareMechanicalDesignRuns(validRun, nanRun), /INVALID_BENCH_NUMBER/);

    const nestedNanRun: MechanicalDesignBenchRunRecord = {
      ...validRun,
      taskResults: [
        {
          ...validRun.taskResults[0],
          nominal: { ...validRun.taskResults[0].nominal, designRulePassRate: Number.NaN },
        },
      ],
    };
    assert.throws(() => compareMechanicalDesignRuns(validRun, nestedNanRun), /INVALID_BENCH_NUMBER/);

    // Zero shared tasks comparison must throw
    const otherTask = DEFAULT_MECHANICAL_DESIGN_TASKS[1];
    const otherRun = await runMechanicalDesignBenchmark({
      tasks: [otherTask],
      submissions: { [otherTask.id]: { kind: 'studio-doc', doc: makeTwoBodyAssembly([70, 55, 90], [50, 55, 90], 1.5) } },
      metadata: { runId: 'r-other', model: 'm', skillVersion: '1', toolVersion: '1', checklistEnabled: true },
    });
    assert.throws(() => compareMechanicalDesignRuns(validRun, otherRun), /NO_SHARED_TASKS/);

    // Critic #1 R2 fail-closed guards: enums, booleans, null sub-objects, duplicate axes, nested __proto__, null taskResults, null nodes
    assert.throws(
      () =>
        createMechanicalDesignTaskSpec({
          ...baseTask,
          operatingData: { ...baseTask.operatingData, dutyCycle: 'nonexistent' as unknown as 'continuous' },
        }),
      /INVALID_BENCH_SPEC/,
    );
    assert.throws(
      () =>
        createMechanicalDesignTaskSpec({
          ...baseTask,
          designRules: { ...baseTask.designRules, requireWatertightSolids: 'yes' as unknown as boolean },
        }),
      /INVALID_BENCH_SPEC/,
    );
    assert.throws(
      () => createMechanicalDesignTaskSpec({ ...baseTask, functionSpec: null as unknown as typeof baseTask.functionSpec }),
      /INVALID_BENCH_OBJECT/,
    );
    assert.throws(
      () => createMechanicalDesignTaskSpec({ ...baseTask, catalogPolicy: null as unknown as typeof baseTask.catalogPolicy }),
      /INVALID_BENCH_OBJECT/,
    );
    assert.throws(
      () => createMechanicalDesignTaskSpec({ ...baseTask, interfaces: [null as unknown as (typeof baseTask.interfaces)[number]] }),
      /INVALID_BENCH_OBJECT/,
    );
    assert.throws(
      () =>
        createMechanicalDesignTaskSpec({
          ...baseTask,
          perturbationEnv: { ...baseTask.perturbationEnv, axes: [null as unknown as (typeof baseTask.perturbationEnv.axes)[number]] },
        }),
      /INVALID_BENCH_OBJECT/,
    );
    assert.throws(
      () =>
        createMechanicalDesignTaskSpec({
          ...baseTask,
          perturbationEnv: {
            ...baseTask.perturbationEnv,
            axes: [baseTask.perturbationEnv.axes[0], baseTask.perturbationEnv.axes[0]],
          },
        }),
      /DUPLICATE_PERTURBATION_AXIS/,
    );
    const nestedProto = JSON.parse('{"__proto__": {"polluted": true}}') as Record<string, unknown>;
    assert.throws(
      () =>
        createMechanicalDesignTaskSpec({
          ...baseTask,
          catalogPolicy: { ...baseTask.catalogPolicy, ...nestedProto } as typeof baseTask.catalogPolicy,
        }),
      /FORBIDDEN_BENCH_KEY/,
    );
    assert.throws(
      () => compareMechanicalDesignRuns(validRun, { ...validRun, taskResults: null as unknown as typeof validRun.taskResults }),
      /INVALID_BENCH_OBJECT/,
    );
    await assert.rejects(
      () =>
        gradeMechanicalDesignSubmission(baseTask, {
          kind: 'studio-doc',
          doc: { ...emptyDoc(), nodes: [null as unknown as StudioDoc['nodes'][number]] },
        }),
      /INVALID_SUBMISSION_DOC/,
    );
  });
});
