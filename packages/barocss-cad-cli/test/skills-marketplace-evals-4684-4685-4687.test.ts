import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installCadSkillAndMcp, parseInitClients } from '../src/init.ts';
import {
  WORKFLOW_SKILL_CATALOG,
  WORKFLOW_SKILL_SLUGS,
  listWorkflowSkills,
  readDomainSkill,
  readWorkflowSkill,
} from '../src/skills.ts';
import { STRUCTURED_MCP_TOOLS } from '../src/schemas.ts';
import { evaluateDocDesignRules } from '../src/designRules.ts';
import { addMate, addPart } from '@barocss/cad-model/assembly/edit';
import { cylinderPart, rectanglePart } from '@barocss/cad-model/engine/doc';

const PKG_ROOT = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(PKG_ROOT, '../..');

test('#4684, #4687, #4892, #4933 & #4824: plugin manifests, root skills/ mirror, and 9 outcome workflow skills align cleanly across 3 agents with zero phantom MCP tools', () => {
  const rootPluginPath = join(REPO_ROOT, 'plugin.json');
  const claudePluginPath = join(REPO_ROOT, '.claude-plugin/plugin.json');
  const claudeMarketPath = join(REPO_ROOT, '.claude-plugin/marketplace.json');
  const codexPluginPath = join(REPO_ROOT, '.codex-plugin/plugin.json');
  const copilotPluginPath = join(REPO_ROOT, '.github/plugin/plugin.json');

  for (const p of [rootPluginPath, claudePluginPath, claudeMarketPath, codexPluginPath, copilotPluginPath]) {
    assert.ok(existsSync(p), `Expected manifest at ${p}`);
  }

  const rootPlugin = JSON.parse(readFileSync(rootPluginPath, 'utf8')) as {
    name: string;
    skills: string[];
    plannedSkills: Array<{ name: string; status: string; targetIssue: string }>;
    mcpServers: Record<string, unknown>;
  };
  assert.equal(rootPlugin.name, 'barocss-cad');
  assert.equal(rootPlugin.skills.length, 10);
  assert.ok(rootPlugin.plannedSkills.length >= 3);
  assert.ok(rootPlugin.mcpServers['barocss-cad']);

  for (const manifestPath of [claudePluginPath, codexPluginPath, copilotPluginPath]) {
    const mf = JSON.parse(readFileSync(manifestPath, 'utf8')) as { skills: string[] };
    assert.equal(mf.skills.length, 10, `${manifestPath} must list all 10 skills (core + 9 workflows)`);
    for (const slug of ['barocss-mcad-ecad-verification', 'barocss-simulation-signoff', 'barocss-robot-cell-layout', 'barocss-photo-to-parametric']) {
      assert.ok(mf.skills.some(s => s.includes(slug)), `${manifestPath} missing ${slug}`);
    }
  }

  const market = JSON.parse(readFileSync(claudeMarketPath, 'utf8')) as { plugins: Array<{ name: string; source: string }> };
  assert.equal(market.plugins[0]?.name, 'barocss-cad');

  // Verify all 9 workflow skills exist in both root skills/ (for npx skills / plugin marketplaces) and packages/barocss-cad-cli/skills/ (for npm tarball)
  const liveToolNames = new Set(STRUCTURED_MCP_TOOLS.map(t => t.name));
  assert.equal(WORKFLOW_SKILL_CATALOG.length, 9);
  for (const wf of listWorkflowSkills()) {
    const rootMdPath = join(REPO_ROOT, wf.relativePath);
    const pkgMdPath = join(PKG_ROOT, wf.relativePath);
    assert.ok(existsSync(rootMdPath), `Missing root skill file ${rootMdPath}`);
    assert.ok(existsSync(pkgMdPath), `Missing package skill file ${pkgMdPath}`);
    const rootMd = readFileSync(rootMdPath, 'utf8');
    const pkgMd = readFileSync(pkgMdPath, 'utf8');
    assert.equal(rootMd, pkgMd, `Root and package SKILL.md drifted for ${wf.slug}`);

    // Workflow skills must reference domain modules rather than duplicating them, and state completion gates + recovery
    assert.ok(rootMd.includes(`name: ${wf.slug}`), `${wf.slug} missing frontmatter name`);
    assert.ok(rootMd.includes('## Domain Module References'), `${wf.slug} missing Domain Module References`);
    assert.ok(rootMd.includes('## Completion Gate & Deliverables'), `${wf.slug} missing Completion Gate`);
    assert.ok(rootMd.includes('## Failure Recovery Paths'), `${wf.slug} missing Failure Recovery Paths`);
    for (const topic of wf.domainTopics) {
      assert.ok(rootMd.includes(topic), `${wf.slug} must reference domain module "${topic}"`);
    }

    // Zero phantom MCP tool names: every tool mentioned in its eval case's requiredToolMentions & steps must be live in STRUCTURED_MCP_TOOLS
    const casePath = join(REPO_ROOT, 'evals/cases', `${wf.evalCaseId}.json`);
    assert.ok(existsSync(casePath), `Missing eval case ${casePath}`);
    const evalCase = JSON.parse(readFileSync(casePath, 'utf8')) as {
      requiredToolMentions?: string[];
      steps: Array<{ tool: string }>;
    };
    for (const toolName of [...(evalCase.requiredToolMentions ?? []), ...evalCase.steps.map(s => s.tool)]) {
      assert.ok(liveToolNames.has(toolName), `Phantom MCP tool "${toolName}" referenced by ${wf.slug} / ${wf.evalCaseId}`);
    }

    const loaded = readWorkflowSkill(wf.slug);
    assert.equal(loaded.ok, true);
  }

  // README documents all 3 installation paths + planned skills table
  const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
  assert.ok(readme.includes('npx skills add barocss/cad'));
  assert.ok(readme.includes('/plugin marketplace add barocss/cad'));
  assert.ok(readme.includes('barocss-cnc-cam-release'));
});

test('#4684: clean-environment multi-agent installation works for Claude Code, Codex, and GitHub Copilot', async () => {
  assert.deepEqual(parseInitClients('claude,codex,copilot'), ['claude', 'codex', 'copilot']);

  const cleanDir = mkdtempSync(join(tmpdir(), 'barocss-4684-clean-install-'));
  try {
    const homeDir = join(cleanDir, 'home');
    const projDir = join(cleanDir, 'project');
    const report = installCadSkillAndMcp({
      clients: ['claude', 'codex', 'copilot'],
      scope: 'project',
      homeDir,
      projectDir: projDir,
      includeWorkflows: true,
    });
    assert.equal(report.ok, true);
    // 3 agents * (10 skills + 1 mcp-config) = 33 installed files
    assert.equal(report.files.length, 33);

    for (const slug of ['barocss-cad', ...WORKFLOW_SKILL_SLUGS]) {
      assert.ok(existsSync(join(projDir, '.claude/skills', slug, 'SKILL.md')), `Claude missing ${slug}`);
      assert.ok(existsSync(join(projDir, '.agents/skills', slug, 'SKILL.md')), `Codex missing ${slug}`);
      assert.ok(existsSync(join(projDir, '.github/skills', slug, 'SKILL.md')), `Copilot missing ${slug}`);
    }
    assert.ok(existsSync(join(projDir, '.mcp.json')));
    assert.ok(existsSync(join(projDir, '.codex/config.toml')));
    assert.ok(existsSync(join(projDir, '.vscode/mcp.json')));

    // Verify programmatic workflow skill catalog and loader
    assert.equal(listWorkflowSkills().length, 9);
    const wfLoaded = readWorkflowSkill('barocss-sheet-metal-to-dxf');
    assert.equal(wfLoaded.ok, true);
    if (wfLoaded.ok) {
      assert.equal(wfLoaded.meta.slug, 'barocss-sheet-metal-to-dxf');
      assert.ok(wfLoaded.markdown.includes('Completion Gate'));
    }
  } finally {
    rmSync(cleanDir, { recursive: true, force: true });
  }
});

test('#4685, #4687, #4892, #4933 & #4824: skill evals harness executes all 9 workflow cases (100% pass) and detects before/after skill regressions', async () => {
  const evalModUrl = pathToFileURL(join(REPO_ROOT, 'evals/run-evals.mjs'));
  const { compareEvalReports, evaluateSingleCase, loadEvalCases } = await import(evalModUrl.href) as {
    loadEvalCases: (f?: string) => Array<{ id: string; skill: string; requiredSkillSections: string[]; requiredToolMentions: string[]; domainTopics: string[]; steps: Array<{ tool: string; args: Record<string, unknown> }>; expectations: Record<string, unknown> }>;
    evaluateSingleCase: (c: unknown, h: unknown, o?: { skillsRoot?: string }) => Promise<{ id: string; skill: string; passed: boolean; skillSha256: string; failures: string[] }>;
    compareEvalReports: (b: unknown, c: unknown) => { passRateDelta: number; regressions: Array<{ id: string }>; skillChanges: Array<{ id: string }>; regressionFree: boolean };
  };

  const cases = loadEvalCases();
  assert.equal(cases.length, 9);
  assert.deepEqual(
    cases.map(c => c.skill).sort(),
    [...WORKFLOW_SKILL_SLUGS].sort(),
  );

  // Reuse in-process modules without re-bundling inside the test
  const cliMod = await import('../src/index.ts');
  const mcpMod = await import('../src/mcp.ts');
  const harness = { cliMod, mcpMod, cleanup() {} };

  const baselineResults = [];
  for (const c of cases) {
    const res = await evaluateSingleCase(c, harness);
    assert.equal(res.passed, true, `Eval case ${c.id} failed: ${JSON.stringify(res.failures)}`);
    baselineResults.push(res);
  }
  const baselineReport = {
    schema: 'barocss-skill-eval-report-v1',
    passRate: 1,
    results: baselineResults,
  };

  // Mutate a temporary copy of skills/ to drop required Completion Gate & tool guidance and confirm regression detection
  const mutatedSkillsDir = mkdtempSync(join(tmpdir(), 'barocss-4685-mutated-skills-'));
  try {
    cpSync(join(REPO_ROOT, 'skills'), mutatedSkillsDir, { recursive: true });
    const targetSkillMd = join(mutatedSkillsDir, 'barocss-enclosure-to-3d-print', 'SKILL.md');
    writeFileSync(targetSkillMd, '---\nname: barocss-enclosure-to-3d-print\n---\n# Broken Skill Without Gates\n', 'utf8');

    const afterResults = [];
    for (const c of cases) {
      afterResults.push(await evaluateSingleCase(c, harness, { skillsRoot: mutatedSkillsDir }));
    }
    const passedCount = afterResults.filter(r => r.passed).length;
    const afterReport = {
      schema: 'barocss-skill-eval-report-v1',
      passRate: Number((passedCount / afterResults.length).toFixed(4)),
      results: afterResults,
    };

    const cmp = compareEvalReports(baselineReport, afterReport);
    assert.equal(cmp.regressionFree, false);
    assert.equal(cmp.passRateDelta, Number(((cases.length - 1) / cases.length - 1).toFixed(4)));
    assert.equal(cmp.skillChanges.length, 1);
    assert.equal(cmp.regressions.length, 1);
    assert.equal(cmp.regressions[0]?.id, 'wf-01-enclosure-to-3d-print');
  } finally {
    rmSync(mutatedSkillsDir, { recursive: true, force: true });
  }
});

test('#4843: mechanical design rules checklist is embedded & synced in assemblies.md + checking.md and measurably improves A/B pass rate', async () => {
  // 1. Verify full recursive parity between root skills/ and packages/barocss-cad-cli/skills/
  const listRelativeFiles = (baseDir: string, relDir = ''): string[] => {
    const out: string[] = [];
    for (const entry of readdirSync(join(baseDir, relDir), { withFileTypes: true })) {
      const rel = relDir ? join(relDir, entry.name) : entry.name;
      if (entry.isDirectory()) out.push(...listRelativeFiles(baseDir, rel));
      else out.push(rel);
    }
    return out.sort();
  };
  const rootSkillFiles = listRelativeFiles(join(REPO_ROOT, 'skills'));
  const pkgSkillFiles = listRelativeFiles(join(PKG_ROOT, 'skills'));
  assert.deepEqual(
    rootSkillFiles,
    pkgSkillFiles,
    'Root skills/ and packages/barocss-cad-cli/skills/ file inventories must match identically',
  );
  for (const rel of rootSkillFiles) {
    const rootPath = join(REPO_ROOT, 'skills', rel);
    const pkgPath = join(PKG_ROOT, 'skills', rel);
    assert.equal(
      readFileSync(rootPath, 'utf8'),
      readFileSync(pkgPath, 'utf8'),
      `Root and package skill file drifted: skills/${rel}`,
    );
  }

  // 2. Verify domain skill loader returns the embedded checklist and executable verification commands
  const asmSkill = readDomainSkill('assemblies');
  const chkSkill = readDomainSkill('checking');
  assert.equal(asmSkill.ok, true);
  assert.equal(chkSkill.ok, true);
  if (asmSkill.ok && chkSkill.ok) {
    assert.ok(asmSkill.markdown.includes('## Mechanical Design Rules Checklist'));
    assert.ok(asmSkill.markdown.includes('check_design_rules'));
    assert.ok(asmSkill.markdown.includes('--design-rules'));
    assert.ok(chkSkill.markdown.includes('Assembly Mechanical Design-Rules Gate'));
    assert.ok(chkSkill.markdown.includes('barocss-cad readiness'));
  }

  // 3. Run deterministic A/B harness against the real evaluateDocDesignRules solver
  const abModUrl = pathToFileURL(join(REPO_ROOT, 'evals/design-rules-ab/run-design-rules-ab.mjs'));
  const { auditSkillDesignRulesChecklist, loadDesignRulesAbScenarios, runDesignRulesAbEval } = await import(abModUrl.href) as {
    loadDesignRulesAbScenarios: () => Array<{ id: string; targetRules: string[] }>;
    auditSkillDesignRulesChecklist: (skillsRoot?: string) => {
      passed: boolean;
      coveredRules: number;
      totalRules: number;
      coverageRate: number;
      hasChecklistHeading: boolean;
      perRule: Array<{ key: string; covered: boolean; missingTokens: string[]; missingTools: string[] }>;
    };
    runDesignRulesAbEval: (options?: {
      skillsRoot?: string;
      runtimeMod?: Record<string, unknown>;
    }) => Promise<{
      schema: string;
      skillChecklist: { passed: boolean; coveredRules: number; totalRules: number; coverageRate: number };
      summary: {
        totalScenarios: number;
        baseline: { passedScenarios: number; scenarioPassRate: number; passedRules: number; totalRules: number; rulePassRate: number };
        checklistGuided: { passedScenarios: number; scenarioPassRate: number; passedRules: number; totalRules: number; rulePassRate: number };
        delta: { scenarioPassRateDelta: number; rulePassRateDelta: number; improvedScenarios: number };
      };
      scenarios: Array<{
        id: string;
        targetRules: string[];
        skillCoversScenario: boolean;
        baseline: { overallVerdict: string; passed: boolean; failedRuleIds: string[] };
        checklistGuided: { overallVerdict: string; passed: boolean; failedRuleIds: string[] };
        improved: boolean;
      }>;
    }>;
  };

  assert.equal(loadDesignRulesAbScenarios().length, 6);
  const pkgAudit = auditSkillDesignRulesChecklist(join(PKG_ROOT, 'skills'));
  assert.equal(pkgAudit.passed, true, `Package checklist audit failed: ${JSON.stringify(pkgAudit.perRule)}`);
  assert.equal(pkgAudit.coveredRules, 6);

  const runtimeMod = { evaluateDocDesignRules, addMate, addPart, cylinderPart, rectanglePart };
  const report = await runDesignRulesAbEval({ runtimeMod });

  assert.equal(report.schema, 'barocss-design-rules-ab-eval-v1');
  assert.equal(report.skillChecklist.passed, true);
  assert.equal(report.skillChecklist.coveredRules, 6);
  assert.equal(report.summary.totalScenarios, 6);
  assert.equal(report.summary.baseline.passedScenarios, 0);
  assert.equal(report.summary.baseline.scenarioPassRate, 0);
  assert.ok(report.summary.baseline.rulePassRate < 0.85, `Expected baseline rulePassRate < 0.85, got ${report.summary.baseline.rulePassRate}`);
  assert.equal(report.summary.checklistGuided.passedScenarios, 6);
  assert.equal(report.summary.checklistGuided.scenarioPassRate, 1);
  assert.equal(report.summary.checklistGuided.rulePassRate, 1);
  assert.equal(report.summary.delta.scenarioPassRateDelta, 1);
  assert.ok(report.summary.delta.rulePassRateDelta >= 0.2, `Expected rulePassRateDelta >= 0.2, got ${report.summary.delta.rulePassRateDelta}`);
  assert.equal(report.summary.delta.improvedScenarios, 6);

  for (const sc of report.scenarios) {
    assert.equal(sc.skillCoversScenario, true, `${sc.id} missing skill coverage`);
    assert.equal(sc.baseline.passed, false, `${sc.id} baseline unexpectedly passed`);
    assert.equal(sc.checklistGuided.passed, true, `${sc.id} checklist arm failed: ${JSON.stringify(sc.checklistGuided.failedRuleIds)}`);
    assert.equal(sc.improved, true, `${sc.id} expected improved=true`);
    for (const targetRule of sc.targetRules) {
      assert.ok(
        sc.baseline.failedRuleIds.includes(targetRule),
        `${sc.id} baseline should fail target rule "${targetRule}", got ${JSON.stringify(sc.baseline.failedRuleIds)}`,
      );
    }
  }

  // 4. Negative A/B mutation: stripping the checklist drops checklist-guided pass rate back to baseline (0/6)
  const strippedDir = mkdtempSync(join(tmpdir(), 'barocss-4843-stripped-skills-'));
  try {
    cpSync(join(REPO_ROOT, 'skills'), strippedDir, { recursive: true });
    writeFileSync(join(strippedDir, 'barocss-cad/domains/assemblies.md'), '# Assemblies\nMinimal legacy docs without checklist.\n', 'utf8');
    writeFileSync(join(strippedDir, 'barocss-cad/domains/checking.md'), '# Checking\nMinimal legacy docs without gate.\n', 'utf8');
    const strippedReport = await runDesignRulesAbEval({ skillsRoot: strippedDir, runtimeMod });
    assert.equal(strippedReport.skillChecklist.passed, false);
    assert.equal(strippedReport.skillChecklist.coveredRules, 0);
    assert.equal(strippedReport.summary.checklistGuided.passedScenarios, 0);
    assert.equal(strippedReport.summary.delta.scenarioPassRateDelta, 0);
    assert.equal(strippedReport.summary.delta.improvedScenarios, 0);
  } finally {
    rmSync(strippedDir, { recursive: true, force: true });
  }

  // 5. Partial omission mutation: removing fastener_accessibility guidance causes only ab-05 to regress
  const partialDir = mkdtempSync(join(tmpdir(), 'barocss-4843-partial-skills-'));
  try {
    cpSync(join(REPO_ROOT, 'skills'), partialDir, { recursive: true });
    for (const rel of ['barocss-cad/domains/assemblies.md', 'barocss-cad/domains/checking.md']) {
      const p = join(partialDir, rel);
      const stripped = readFileSync(p, 'utf8')
        .replace(/fastener_accessibility/gi, 'removed_rule')
        .replace(/clearance cone/gi, 'removed_cone');
      writeFileSync(p, stripped, 'utf8');
    }
    const partialReport = await runDesignRulesAbEval({ skillsRoot: partialDir, runtimeMod });
    assert.equal(partialReport.skillChecklist.passed, false);
    assert.equal(partialReport.skillChecklist.coveredRules, 5);
    assert.equal(partialReport.summary.delta.improvedScenarios, 5);
    const fastenerCase = partialReport.scenarios.find(s => s.id === 'ab-05-blocked-fastener-access');
    assert.equal(fastenerCase?.skillCoversScenario, false);
    assert.equal(fastenerCase?.checklistGuided.passed, false);
    assert.equal(fastenerCase?.improved, false);
  } finally {
    rmSync(partialDir, { recursive: true, force: true });
  }
});
