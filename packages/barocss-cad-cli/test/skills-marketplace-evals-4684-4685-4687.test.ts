import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installCadSkillAndMcp, parseInitClients } from '../src/init.ts';
import {
  WORKFLOW_SKILL_CATALOG,
  WORKFLOW_SKILL_SLUGS,
  listWorkflowSkills,
  readWorkflowSkill,
} from '../src/skills.ts';

const PKG_ROOT = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(PKG_ROOT, '../..');

test('#4684 & #4687: plugin manifests, root skills/ mirror, and 5 outcome workflow skills align cleanly across 3 agents', () => {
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
  assert.equal(rootPlugin.skills.length, 6);
  assert.ok(rootPlugin.plannedSkills.length >= 3);
  assert.ok(rootPlugin.mcpServers['barocss-cad']);

  const market = JSON.parse(readFileSync(claudeMarketPath, 'utf8')) as { plugins: Array<{ name: string; source: string }> };
  assert.equal(market.plugins[0]?.name, 'barocss-cad');

  // Verify all 5 workflow skills exist in both root skills/ (for npx skills / plugin marketplaces) and packages/barocss-cad-cli/skills/ (for npm tarball)
  assert.equal(WORKFLOW_SKILL_CATALOG.length, 5);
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
    // 3 agents * (6 skills + 1 mcp-config) = 21 installed files
    assert.equal(report.files.length, 21);

    for (const slug of ['barocss-cad', ...WORKFLOW_SKILL_SLUGS]) {
      assert.ok(existsSync(join(projDir, '.claude/skills', slug, 'SKILL.md')), `Claude missing ${slug}`);
      assert.ok(existsSync(join(projDir, '.agents/skills', slug, 'SKILL.md')), `Codex missing ${slug}`);
      assert.ok(existsSync(join(projDir, '.github/skills', slug, 'SKILL.md')), `Copilot missing ${slug}`);
    }
    assert.ok(existsSync(join(projDir, '.mcp.json')));
    assert.ok(existsSync(join(projDir, '.codex/config.toml')));
    assert.ok(existsSync(join(projDir, '.vscode/mcp.json')));

    // Verify programmatic workflow skill catalog and loader
    assert.equal(listWorkflowSkills().length, 5);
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

test('#4685 & #4687: skill evals harness executes all 5 workflow cases (100% pass) and detects before/after skill regressions', async () => {
  const evalModUrl = pathToFileURL(join(REPO_ROOT, 'evals/run-evals.mjs'));
  const { compareEvalReports, evaluateSingleCase, loadEvalCases } = await import(evalModUrl.href) as {
    loadEvalCases: (f?: string) => Array<{ id: string; skill: string; requiredSkillSections: string[]; requiredToolMentions: string[]; domainTopics: string[]; steps: Array<{ tool: string; args: Record<string, unknown> }>; expectations: Record<string, unknown> }>;
    evaluateSingleCase: (c: unknown, h: unknown, o?: { skillsRoot?: string }) => Promise<{ id: string; skill: string; passed: boolean; skillSha256: string; failures: string[] }>;
    compareEvalReports: (b: unknown, c: unknown) => { passRateDelta: number; regressions: Array<{ id: string }>; skillChanges: Array<{ id: string }>; regressionFree: boolean };
  };

  const cases = loadEvalCases();
  assert.equal(cases.length, 5);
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
    assert.equal(cmp.passRateDelta, -0.2);
    assert.equal(cmp.skillChanges.length, 1);
    assert.equal(cmp.regressions.length, 1);
    assert.equal(cmp.regressions[0]?.id, 'wf-01-enclosure-to-3d-print');
  } finally {
    rmSync(mutatedSkillsDir, { recursive: true, force: true });
  }
});
