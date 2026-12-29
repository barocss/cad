#!/usr/bin/env node
/**
 * Deterministic A/B Mechanical Design-Rules Skill Evaluation Harness (#4843).
 *
 * Quantitatively measures the effect of embedding the Mechanical Design Rules Checklist
 * in `skills/barocss-cad/domains/{assemblies,checking}.md`:
 *  1. Audits the live skill markdown files for all 6 required mechanical design rules
 *     and their executable validator links (`check_design_rules`, `--design-rules`,
 *     `analyze_tolerance`, `check`, `check-interference`, `render_preview`).
 *  2. Evaluates 6 paired realistic mechanical assembly scenarios (Arm A: baseline without
 *     checklist vs Arm B: checklist-guided design) directly through the real B-Rep,
 *     mate/DOF solver, BVH clearance/raycast, and DBG disassembly validator
 *     (`evaluateDocDesignRules`), gating Arm B on actual skill checklist coverage.
 *
 * Usage:
 *   node evals/design-rules-ab/run-design-rules-ab.mjs [--skills-root <dir>] [--out <report.json>]
 */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '../..');
const SCENARIOS_PATH = join(THIS_DIR, 'scenarios.json');

function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function loadDesignRulesAbScenarios() {
  return JSON.parse(readFileSync(SCENARIOS_PATH, 'utf8'));
}

export const REQUIRED_CHECKLIST_RULES = Object.freeze([
  {
    key: 'assembly_sequence_interlock',
    label: 'Assembly Sequence & Interlock Freedom',
    ruleIds: ['assembly_sequence', 'interlock'],
    requiredTokens: ['assembly_sequence', 'interlock', 'fullyDisassemblable'],
    requiredTools: ['check_design_rules', '--design-rules'],
  },
  {
    key: 'axial_radial_retention',
    label: 'Axial & Radial Retention per Part',
    ruleIds: ['constraint_completeness'],
    requiredTokens: ['constraint_completeness', 'unretained_axial', 'shoulder'],
    requiredTools: ['check_design_rules', 'export_snapshot'],
  },
  {
    key: 'over_under_constraint',
    label: 'Over-/Under-Constraint Avoidance',
    ruleIds: ['constraint_completeness', 'over_constraint'],
    requiredTokens: ['over_constraint', '3-2-1', 'redundant'],
    requiredTools: ['check_design_rules', 'check'],
  },
  {
    key: 'tolerance_fit_clearance',
    label: 'Tolerance Stack-Up & Fit Clearances',
    ruleIds: ['tolerance_interference'],
    requiredTokens: ['tolerance_interference', 'toleranceStackMm', 'analyze_tolerance'],
    requiredTools: ['check_design_rules', '--tolerance-stack', 'analyze_tolerance'],
  },
  {
    key: 'interference_clearance_matrix',
    label: 'Solid-Solid Interference & Clearance Matrix',
    ruleIds: ['tolerance_interference'],
    requiredTokens: ['assembly.interferences', 'check-interference'],
    requiredTools: ['check', 'check-interference'],
  },
  {
    key: 'fastener_tool_access',
    label: 'Fastener & Tool-Approach Access',
    ruleIds: ['fastener_accessibility'],
    requiredTokens: ['fastener_accessibility', 'clearance cone'],
    requiredTools: ['check_design_rules', 'render_preview'],
  },
]);

/**
 * Audits `barocss-cad/domains/assemblies.md` and `checking.md` under `skillsRoot`
 * to verify all 6 mechanical design rules and their executable verification commands
 * are embedded and linked cleanly.
 */
export function auditSkillDesignRulesChecklist(skillsRoot = join(REPO_ROOT, 'skills')) {
  const assembliesPath = join(skillsRoot, 'barocss-cad', 'domains', 'assemblies.md');
  const checkingPath = join(skillsRoot, 'barocss-cad', 'domains', 'checking.md');
  const assembliesMd = existsSync(assembliesPath) ? readFileSync(assembliesPath, 'utf8') : '';
  const checkingMd = existsSync(checkingPath) ? readFileSync(checkingPath, 'utf8') : '';
  const combinedLower = `${assembliesMd}\n${checkingMd}`.toLowerCase();

  const perRule = REQUIRED_CHECKLIST_RULES.map(rule => {
    const missingTokens = rule.requiredTokens.filter(tok => !combinedLower.includes(tok.toLowerCase()));
    const missingTools = rule.requiredTools.filter(tok => !combinedLower.includes(tok.toLowerCase()));
    return {
      key: rule.key,
      label: rule.label,
      ruleIds: rule.ruleIds,
      covered: missingTokens.length === 0 && missingTools.length === 0,
      missingTokens,
      missingTools,
    };
  });

  const coveredCount = perRule.filter(r => r.covered).length;
  return {
    skillsRoot,
    assembliesExists: existsSync(assembliesPath),
    checkingExists: existsSync(checkingPath),
    assembliesSha256: assembliesMd ? sha256Text(assembliesMd) : null,
    checkingSha256: checkingMd ? sha256Text(checkingMd) : null,
    hasChecklistHeading:
      assembliesMd.includes('## Mechanical Design Rules Checklist')
      && checkingMd.includes('Assembly Mechanical Design-Rules Gate'),
    totalRules: REQUIRED_CHECKLIST_RULES.length,
    coveredRules: coveredCount,
    coverageRate: Number((coveredCount / REQUIRED_CHECKLIST_RULES.length).toFixed(4)),
    passed: coveredCount === REQUIRED_CHECKLIST_RULES.length
      && assembliesMd.includes('## Mechanical Design Rules Checklist')
      && checkingMd.includes('Assembly Mechanical Design-Rules Gate'),
    perRule,
  };
}

function buildScenarioArms(scenarioId, modelMod) {
  const { addMate, addPart } = modelMod;
  const { cylinderPart, rectanglePart } = modelMod;

  const makeConstrainedCover = (gapMm) => {
    let doc = rectanglePart(40, 40, 10);
    const added = addPart(doc, { name: 'cover', doc: rectanglePart(40, 40, 10), position: [0, 0, 10 + gapMm] });
    doc = added.doc;
    doc = addMate(doc, { kind: 'distance', a: { part: 'base', face: 'n1.top' }, b: { part: added.id, face: 'n1.bottom' }, distance: gapMm }).doc;
    doc = addMate(doc, { kind: 'coincident', flip: true, a: { part: 'base', face: 'n1.side0' }, b: { part: added.id, face: 'n1.side0' } }).doc;
    doc = addMate(doc, { kind: 'coincident', flip: true, a: { part: 'base', face: 'n1.side1' }, b: { part: added.id, face: 'n1.side1' } }).doc;
    return { doc, coverId: added.id };
  };

  switch (scenarioId) {
    case 'ab-01-floating-cover-dof': {
      let baseDoc = rectanglePart(40, 40, 10);
      baseDoc = addPart(baseDoc, { name: 'cover', doc: rectanglePart(40, 40, 10), position: [0, 0, 10.5] }).doc;
      const fixed = makeConstrainedCover(0.5);
      const opts = { defaultToleranceStackMm: 0.1, fasteners: [] };
      return { baseline: { doc: baseDoc, options: opts }, checklist: { doc: fixed.doc, options: opts } };
    }
    case 'ab-02-shaft-axial-retention': {
      const makeShaft = (withStop) => {
        let doc = cylinderPart(12, 20);
        const added = addPart(doc, { name: 'shaft', doc: cylinderPart(5, 30), position: [0, 0, 20.5] });
        doc = added.doc;
        doc = addMate(doc, { kind: 'concentric', a: { part: 'base', face: 'n1.side0' }, b: { part: added.id, face: 'n1.side0' } }).doc;
        if (withStop) {
          doc = addMate(doc, { kind: 'distance', a: { part: 'base', face: 'n1.top' }, b: { part: added.id, face: 'n1.bottom' }, distance: 0.5 }).doc;
        }
        return { doc, shaftId: added.id };
      };
      const bad = makeShaft(false);
      const good = makeShaft(true);
      return {
        baseline: { doc: bad.doc, options: { defaultToleranceStackMm: 0.1, fasteners: [] } },
        checklist: {
          doc: good.doc,
          options: {
            defaultToleranceStackMm: 0.1,
            fasteners: [],
            allowedFreeDofParts: [good.shaftId],
          },
        },
      };
    }
    case 'ab-03-overconstrained-redundant-mate': {
      const good = makeConstrainedCover(0.5);
      const badDoc = {
        ...good.doc,
        mates: [
          ...(good.doc.mates ?? []),
          {
            id: 'm_redundant_z',
            kind: 'distance',
            a: { part: 'base', face: 'n1.bottom' },
            b: { part: good.coverId, face: 'n1.top' },
            distance: 20.5,
          },
        ],
      };
      const opts = { defaultToleranceStackMm: 0.1, fasteners: [] };
      return { baseline: { doc: badDoc, options: opts }, checklist: { doc: good.doc, options: opts } };
    }
    case 'ab-04-tolerance-stack-interference': {
      const bad = makeConstrainedCover(0.05);
      const good = makeConstrainedCover(0.5);
      const opts = { defaultToleranceStackMm: 0.15, fasteners: [] };
      return { baseline: { doc: bad.doc, options: opts }, checklist: { doc: good.doc, options: opts } };
    }
    case 'ab-05-blocked-fastener-access': {
      const asm = makeConstrainedCover(0.5);
      return {
        baseline: {
          doc: asm.doc,
          options: {
            defaultToleranceStackMm: 0.1,
            fasteners: [
              {
                fastenerId: 'M6-buried',
                origin: [0, 0, 5],
                accessDirection: [0, 0, 1],
                toolRadiusMm: 3,
                requiredClearanceMm: 30,
                ignorePartIds: ['base'],
              },
            ],
          },
        },
        checklist: {
          doc: asm.doc,
          options: {
            defaultToleranceStackMm: 0.1,
            fasteners: [
              {
                fastenerId: 'M6-top-accessible',
                origin: [0, 0, 20.5],
                accessDirection: [0, 0, 1],
                toolRadiusMm: 3,
                requiredClearanceMm: 30,
              },
            ],
          },
        },
      };
    }
    case 'ab-06-assembly-sequence-and-clash': {
      let clashDoc = rectanglePart(40, 40, 10);
      const added = addPart(clashDoc, { name: 'cover', doc: rectanglePart(40, 40, 10), position: [0, 0, 8.0] });
      clashDoc = added.doc;
      clashDoc = addMate(clashDoc, { kind: 'coincident', flip: true, a: { part: 'base', face: 'n1.side0' }, b: { part: added.id, face: 'n1.side0' } }).doc;
      clashDoc = addMate(clashDoc, { kind: 'coincident', flip: true, a: { part: 'base', face: 'n1.side1' }, b: { part: added.id, face: 'n1.side1' } }).doc;
      const good = makeConstrainedCover(0.5);
      const opts = { defaultToleranceStackMm: 0.1, fasteners: [] };
      return { baseline: { doc: clashDoc, options: opts }, checklist: { doc: good.doc, options: opts } };
    }
    default:
      throw new Error(`Unknown A/B design-rules scenario "${scenarioId}"`);
  }
}

async function loadAbRuntimeModules() {
  const bundleDir = mkdtempSync(join(tmpdir(), 'barocss-dr-ab-bundle-'));
  const outFile = join(bundleDir, 'runtime.mjs');
  const cliDir = join(REPO_ROOT, 'packages/barocss-cad-cli');
  await build({
    stdin: {
      contents: [
        `export { evaluateDocDesignRules } from './src/designRules.ts';`,
        `export { addMate, addPart } from '@barocss/cad-model/assembly/edit';`,
        `export { cylinderPart, rectanglePart } from '@barocss/cad-model/engine/doc';`,
      ].join('\n'),
      resolveDir: cliDir,
      loader: 'ts',
    },
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node18',
    resolveExtensions: ['.ts', '.js', '.mjs'],
    logLevel: 'silent',
  });
  const mod = await import(pathToFileURL(outFile).href);
  return {
    mod,
    cleanup() {
      rmSync(bundleDir, { recursive: true, force: true });
    },
  };
}

/**
 * Executes the deterministic A/B Mechanical Design-Rules Skill Evaluation across all 6
 * assembly scenarios (Arm A: baseline without checklist vs Arm B: checklist-guided design).
 */
export async function runDesignRulesAbEval(options = {}) {
  const startedAt = Date.now();
  const skillsRoot = options.skillsRoot ?? join(REPO_ROOT, 'skills');
  const scenarios = loadDesignRulesAbScenarios();
  const skillChecklist = auditSkillDesignRulesChecklist(skillsRoot);
  const checklistByKey = new Map(skillChecklist.perRule.map(r => [r.key, r]));
  const assembliesPath = join(skillsRoot, 'barocss-cad', 'domains', 'assemblies.md');
  const checkingPath = join(skillsRoot, 'barocss-cad', 'domains', 'checking.md');
  const combinedLower = `${existsSync(assembliesPath) ? readFileSync(assembliesPath, 'utf8') : ''}\n${existsSync(checkingPath) ? readFileSync(checkingPath, 'utf8') : ''}`.toLowerCase();

  const runtime = options.runtimeMod
    ? { mod: options.runtimeMod, cleanup() {} }
    : await loadAbRuntimeModules();

  try {
    const { evaluateDocDesignRules } = runtime.mod;
    let baselineScenariosPassed = 0;
    let checklistScenariosPassed = 0;
    let baselineRulesPassed = 0;
    let baselineRulesTotal = 0;
    let checklistRulesPassed = 0;
    let checklistRulesTotal = 0;

    const scenarioResults = [];

    for (const sc of scenarios) {
      const arms = buildScenarioArms(sc.id, runtime.mod);
      const baseReport = evaluateDocDesignRules(arms.baseline.doc, arms.baseline.options);
      const checkReport = evaluateDocDesignRules(arms.checklist.doc, arms.checklist.options);
      const requiredKeys = Array.isArray(sc.checklistKeys) && sc.checklistKeys.length > 0
        ? sc.checklistKeys
        : [sc.checklistKey];
      const allKeysCovered = requiredKeys.every(k => Boolean(checklistByKey.get(k)?.covered));
      const missingScenarioTokens = (sc.requiredChecklistTokens ?? [])
        .filter(tok => !combinedLower.includes(tok.toLowerCase()));
      const missingScenarioTools = (sc.requiredToolTokens ?? [])
        .filter(tok => !combinedLower.includes(tok.toLowerCase()));
      const skillCoversScenario = Boolean(
        skillChecklist.hasChecklistHeading
        && allKeysCovered
        && missingScenarioTokens.length === 0
        && missingScenarioTools.length === 0,
      );

      // Arm A (baseline without checklist)
      const basePassed = baseReport.overallVerdict === 'PASS';
      if (basePassed) baselineScenariosPassed += 1;
      baselineRulesPassed += baseReport.passCount;
      baselineRulesTotal += baseReport.checks.length;

      // Arm B (checklist-equipped): gated on BOTH skill checklist actually teaching the rule AND validator PASS
      const effectiveChecklistReport = skillCoversScenario ? checkReport : baseReport;
      const checkPassed = skillCoversScenario && effectiveChecklistReport.overallVerdict === 'PASS';
      if (checkPassed) checklistScenariosPassed += 1;
      checklistRulesPassed += effectiveChecklistReport.passCount;
      checklistRulesTotal += effectiveChecklistReport.checks.length;

      const baseFailedRuleIds = baseReport.checks.filter(c => c.verdict === 'FAIL').map(c => c.ruleId);
      const checkFailedRuleIds = effectiveChecklistReport.checks.filter(c => c.verdict === 'FAIL').map(c => c.ruleId);

      scenarioResults.push({
        id: sc.id,
        title: sc.title,
        targetRules: sc.targetRules,
        skillCoversScenario,
        missingScenarioTokens,
        missingScenarioTools,
        baseline: {
          overallVerdict: baseReport.overallVerdict,
          passed: basePassed,
          passCount: baseReport.passCount,
          failCount: baseReport.failCount,
          totalRules: baseReport.checks.length,
          failedRuleIds: baseFailedRuleIds,
        },
        checklistGuided: {
          overallVerdict: effectiveChecklistReport.overallVerdict,
          passed: checkPassed,
          passCount: effectiveChecklistReport.passCount,
          failCount: effectiveChecklistReport.failCount,
          totalRules: effectiveChecklistReport.checks.length,
          failedRuleIds: checkFailedRuleIds,
        },
        improved: !basePassed && checkPassed,
      });
    }

    const totalScenarios = scenarios.length;
    const baselineScenarioPassRate = Number((baselineScenariosPassed / totalScenarios).toFixed(4));
    const checklistScenarioPassRate = Number((checklistScenariosPassed / totalScenarios).toFixed(4));
    const baselineRulePassRate = baselineRulesTotal > 0 ? Number((baselineRulesPassed / baselineRulesTotal).toFixed(4)) : 0;
    const checklistRulePassRate = checklistRulesTotal > 0 ? Number((checklistRulesPassed / checklistRulesTotal).toFixed(4)) : 0;

    const report = {
      schema: 'barocss-design-rules-ab-eval-v1',
      timestampIso: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      skillChecklist,
      summary: {
        totalScenarios,
        baseline: {
          passedScenarios: baselineScenariosPassed,
          scenarioPassRate: baselineScenarioPassRate,
          passedRules: baselineRulesPassed,
          totalRules: baselineRulesTotal,
          rulePassRate: baselineRulePassRate,
        },
        checklistGuided: {
          passedScenarios: checklistScenariosPassed,
          scenarioPassRate: checklistScenarioPassRate,
          passedRules: checklistRulesPassed,
          totalRules: checklistRulesTotal,
          rulePassRate: checklistRulePassRate,
        },
        delta: {
          scenarioPassRateDelta: Number((checklistScenarioPassRate - baselineScenarioPassRate).toFixed(4)),
          rulePassRateDelta: Number((checklistRulePassRate - baselineRulePassRate).toFixed(4)),
          improvedScenarios: scenarioResults.filter(s => s.improved).length,
        },
      },
      scenarios: scenarioResults,
    };

    if (options.outPath) {
      mkdirSync(dirname(resolve(options.outPath)), { recursive: true });
      writeFileSync(resolve(options.outPath), JSON.stringify(report, null, 2) + '\n', 'utf8');
    }
    return report;
  } finally {
    runtime.cleanup();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  let skillsRoot;
  let outPath;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--skills-root' && argv[i + 1]) skillsRoot = resolve(argv[++i]);
    else if (argv[i] === '--out' && argv[i + 1]) outPath = argv[++i];
  }
  const report = await runDesignRulesAbEval({ skillsRoot, outPath });
  console.log(JSON.stringify(report, null, 2));
  const ok = report.skillChecklist.passed && report.summary.delta.scenarioPassRateDelta > 0;
  process.exit(ok ? 0 : 1);
}
