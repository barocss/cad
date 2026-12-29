#!/usr/bin/env node
/**
 * BaroCSS CAD Skill Regression Evaluation Harness (#4685).
 *
 * Evaluates outcome-oriented workflow skills (#4687) and core domain skill modules against
 * deterministic end-to-end MCP workflow cases (`evals/cases/*.json`), recording pass rate,
 * failure reasons, model/harness version, and skill content SHA-256 digests, and optionally
 * comparing against a prior baseline report (`--compare <baseline.json>`).
 *
 * Usage:
 *   node evals/run-evals.mjs [--case <id-substring>] [--out <report.json>] [--compare <baseline.json>] [--model <id>]
 */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EVALS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(EVALS_DIR, '..');
const CASES_DIR = join(EVALS_DIR, 'cases');

function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function substituteWorkspace(val, workspaceDir) {
  if (typeof val === 'string') {
    return val.replaceAll('$WORKSPACE', workspaceDir);
  }
  if (Array.isArray(val)) {
    return val.map(v => substituteWorkspace(v, workspaceDir));
  }
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = substituteWorkspace(v, workspaceDir);
    }
    return out;
  }
  return val;
}

export async function loadCliHarnessModule() {
  const bundleDir = mkdtempSync(join(tmpdir(), 'barocss-skill-eval-bundle-'));
  const entry = join(REPO_ROOT, 'packages/barocss-cad-cli/src/index.ts');
  const mcpEntry = join(REPO_ROOT, 'packages/barocss-cad-cli/src/mcp.ts');
  await build({
    entryPoints: { index: entry, mcp: mcpEntry },
    outdir: bundleDir,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node18',
    define: {
      'import.meta.dirname': JSON.stringify(join(REPO_ROOT, 'packages/barocss-cad-cli/src')),
    },
    splitting: true,
    outExtension: { '.js': '.mjs' },
    logLevel: 'silent',
  });
  const cliMod = await import(pathToFileURL(join(bundleDir, 'index.mjs')).href);
  const mcpMod = await import(pathToFileURL(join(bundleDir, 'mcp.mjs')).href);
  return {
    bundleDir,
    cliMod,
    mcpMod,
    cleanup() {
      rmSync(bundleDir, { recursive: true, force: true });
    },
  };
}

export function loadEvalCases(filterPattern = '') {
  const files = readdirSync(CASES_DIR)
    .filter(f => f.endsWith('.json'))
    .sort();
  const cases = files.map(f => JSON.parse(readFileSync(join(CASES_DIR, f), 'utf8')));
  if (!filterPattern) return cases;
  return cases.filter(c => c.id.includes(filterPattern) || c.skill.includes(filterPattern));
}

export async function evaluateSingleCase(evalCase, harness, options = {}) {
  const startedAt = Date.now();
  const failures = [];
  const skillsRoot = options.skillsRoot ?? join(REPO_ROOT, 'skills');
  const cliPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'packages/barocss-cad-cli/package.json'), 'utf8'));

  // 1. Validate workflow skill markdown contract & alignment with domain modules
  const skillMdPath = join(skillsRoot, evalCase.skill, 'SKILL.md');
  let skillSha256 = null;
  if (!existsSync(skillMdPath)) {
    failures.push(`Missing workflow SKILL.md at ${skillMdPath}`);
  } else {
    const md = readFileSync(skillMdPath, 'utf8');
    skillSha256 = sha256Text(md);
    if (!md.startsWith('---\n')) {
      failures.push(`Skill ${evalCase.skill} is missing YAML frontmatter`);
    }
    for (const sec of evalCase.requiredSkillSections ?? []) {
      if (!md.includes(sec)) {
        failures.push(`Skill ${evalCase.skill} missing required section "${sec}"`);
      }
    }
    for (const toolName of evalCase.requiredToolMentions ?? []) {
      if (!md.includes(`\`${toolName}\``)) {
        failures.push(`Skill ${evalCase.skill} omits required MCP tool guidance for "${toolName}"`);
      }
    }
    for (const kw of evalCase.requiredSkillKeywords ?? []) {
      if (!md.includes(kw)) {
        failures.push(`Skill ${evalCase.skill} missing required guidance keyword "${kw}"`);
      }
    }
    for (const topic of evalCase.domainTopics ?? []) {
      if (!md.includes(topic)) {
        failures.push(`Skill ${evalCase.skill} does not reference domain module "${topic}"`);
      }
      const domRes = harness.cliMod.readDomainSkill(topic);
      if (!domRes.ok) {
        failures.push(`Referenced domain topic "${topic}" failed to load: ${domRes.refusal.code}`);
      }
    }
  }

  // 2. Execute end-to-end MCP tool sequence in an isolated workspace
  const wsDir = mkdtempSync(join(tmpdir(), `barocss-eval-${evalCase.id}-`));
  let lastCheck = null;
  let lastSnapshot = null;
  const snapshotVolumes = [];
  let lastDfm = null;
  let lastFea = null;
  let lastThermal = null;
  let lastPcbFit = null;
  let lastDesignRules = null;
  let lastBomSourcing = null;
  let lastComparePicture = null;
  const toolTrace = [];

  try {
    // Seed optional workspace fixtures declared by the eval case (strictly contained inside wsDir)
    for (const [relPath, content] of Object.entries(evalCase.fixtures ?? {})) {
      if (typeof relPath !== 'string' || relPath.startsWith('/') || relPath.split(/[\\/]+/).includes('..')) {
        failures.push(`Invalid fixture path "${String(relPath)}"`);
        continue;
      }
      const absFixture = resolve(wsDir, relPath);
      mkdirSync(dirname(absFixture), { recursive: true });
      if (
        content &&
        typeof content === 'object' &&
        !Array.isArray(content) &&
        content.encoding === 'base64' &&
        typeof content.data === 'string'
      ) {
        writeFileSync(absFixture, Buffer.from(content.data, 'base64'));
      } else {
        const text = typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`;
        writeFileSync(absFixture, text, 'utf8');
      }
    }

    const dispatcher = await harness.mcpMod.createMcpDispatcher({ workspaceDir: wsDir, toolExposure: 'full' });

    // Verify @barocss/cad-cli readWorkflowSkill loads this workflow skill cleanly
    const wfRes = harness.cliMod.readWorkflowSkill(evalCase.skill);
    if (!wfRes.ok) {
      failures.push(`readWorkflowSkill failed for "${evalCase.skill}": ${wfRes.refusal.code}`);
    }

    let reqId = 1;
    for (const step of evalCase.steps) {
      const resolvedArgs = substituteWorkspace(step.args ?? {}, wsDir);
      const resp = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: reqId++,
        method: 'tools/call',
        params: { name: step.tool, arguments: resolvedArgs },
      });
      const resObj = resp?.result ?? {};
      const isError = Boolean(resObj.isError);
      const sc = resObj.structuredContent ?? {};
      toolTrace.push({ tool: step.tool, ok: !isError });

      if (isError) {
        failures.push(`Tool "${step.tool}" returned error: ${JSON.stringify(sc.refusal ?? sc)}`);
        break;
      }
      if (step.tool === 'check') lastCheck = sc;
      if (step.tool === 'export_snapshot') {
        lastSnapshot = sc;
        const vol = Number(sc?.totals?.volumeMm3 ?? NaN);
        if (Number.isFinite(vol)) snapshotVolumes.push(vol);
      }
      if (step.tool === 'analyze_dfm') lastDfm = sc;
      if (step.tool === 'analyze_fea') lastFea = sc;
      if (step.tool === 'analyze_thermal') lastThermal = sc;
      if (step.tool === 'pcb_fit_check') lastPcbFit = sc;
      if (step.tool === 'check_design_rules') lastDesignRules = sc;
      if (step.tool === 'bom_sourcing') lastBomSourcing = sc;
      if (step.tool === 'compare_picture') lastComparePicture = sc;
    }

    // 3. Verify expected outcomes (check ok, CAE/DFM gates, volume range, output deliverables)
    const exp = evalCase.expectations ?? {};
    if (exp.checkOk) {
      if (!lastCheck || lastCheck.ok !== true) {
        failures.push(`Expected check.ok === true, got ${JSON.stringify(lastCheck?.ok)}`);
      }
    }
    if (exp.dfmPassed) {
      if (!lastDfm || lastDfm.ok !== true || lastDfm.passed !== true) {
        failures.push(`Expected analyze_dfm passed === true, got ${JSON.stringify(lastDfm)}`);
      }
    }
    if (exp.feaPassed) {
      if (!lastFea || lastFea.ok !== true || lastFea.passed !== true) {
        failures.push(`Expected analyze_fea passed === true, got ${JSON.stringify(lastFea)}`);
      }
    }
    if (exp.feaConverged) {
      if (!lastFea || lastFea.meshConverged !== true) {
        failures.push(`Expected analyze_fea meshConverged === true, got ${JSON.stringify(lastFea?.meshConverged)}`);
      }
    }
    if (exp.thermalPassed) {
      if (!lastThermal || lastThermal.ok !== true || lastThermal.passed !== true) {
        failures.push(`Expected analyze_thermal passed === true, got ${JSON.stringify(lastThermal)}`);
      }
    }
    if (exp.thermalConverged) {
      if (!lastThermal || lastThermal.meshConverged !== true) {
        failures.push(`Expected analyze_thermal meshConverged === true, got ${JSON.stringify(lastThermal?.meshConverged)}`);
      }
    }
    if (typeof exp.pcbThermalDeclaredMin === 'number') {
      const comps = lastThermal?.pcbThermal?.components;
      if (!Array.isArray(comps) || comps.length < exp.pcbThermalDeclaredMin) {
        failures.push(`Expected >= ${exp.pcbThermalDeclaredMin} declared PCB thermal components, got ${JSON.stringify(comps?.length ?? 0)}`);
      }
    }
    if (exp.pcbThermalHasUninspected) {
      const uninsp = lastThermal?.pcbThermal?.uninspected;
      if (!Array.isArray(uninsp) || uninsp.length === 0) {
        failures.push(`Expected non-empty pcbThermal.uninspected list, got ${JSON.stringify(uninsp)}`);
      }
    }
    if (exp.pcbThermalHasEstimatedProvenance) {
      if (lastThermal?.pcbThermal?.provenanceSummary?.hasEstimatedValues !== true) {
        failures.push(`Expected pcbThermal.provenanceSummary.hasEstimatedValues === true`);
      }
    }
    if (exp.pcbFitChecked) {
      if (!lastPcbFit || typeof lastPcbFit.status !== 'string' || !lastPcbFit.counts || !lastPcbFit.untested) {
        failures.push(`Expected structured pcb_fit_check report, got ${JSON.stringify(lastPcbFit)}`);
      }
    }
    if (exp.designRulesChecked) {
      if (!lastDesignRules || typeof lastDesignRules.overallVerdict !== 'string') {
        failures.push(`Expected structured check_design_rules report, got ${JSON.stringify(lastDesignRules)}`);
      }
    }
    if (exp.bomSourcingChecked) {
      if (!lastBomSourcing || lastBomSourcing.approvalPolicy !== 'user_only') {
        failures.push(`Expected structured bom_sourcing report, got ${JSON.stringify(lastBomSourcing)}`);
      }
    }
    if (exp.assemblyZeroInterference) {
      const asm = lastCheck?.assembly;
      if (!asm || asm.ok !== true || !Array.isArray(asm.interferences) || asm.interferences.length !== 0) {
        failures.push(`Expected zero assembly interferences, got ${JSON.stringify(asm)}`);
      }
    }
    if (typeof exp.minBodyCount === 'number') {
      const count = Array.isArray(lastSnapshot?.bodies) ? lastSnapshot.bodies.length : 0;
      if (count < exp.minBodyCount) {
        failures.push(`Expected >= ${exp.minBodyCount} bodies in snapshot, got ${count}`);
      }
    }
    if (typeof exp.minInstanceCount === 'number') {
      const ic = Number(lastSnapshot?.document?.instanceCount ?? 0);
      if (ic < exp.minInstanceCount) {
        failures.push(`Expected >= ${exp.minInstanceCount} assembly instances in snapshot, got ${ic}`);
      }
    }
    if (typeof exp.minSilhouetteIoU === 'number') {
      const iou = Number(lastComparePicture?.metrics?.silhouetteIoU ?? NaN);
      if (!lastComparePicture || lastComparePicture.ok !== true || !Number.isFinite(iou) || iou < exp.minSilhouetteIoU) {
        failures.push(`Expected compare_picture silhouetteIoU >= ${exp.minSilhouetteIoU}, got ${JSON.stringify(iou)}`);
      }
    }
    if (typeof exp.minSnapshotVolumeDeltaMm3 === 'number') {
      const delta = snapshotVolumes.length >= 2
        ? Math.abs(snapshotVolumes[snapshotVolumes.length - 1] - snapshotVolumes[0])
        : NaN;
      if (!Number.isFinite(delta) || delta < exp.minSnapshotVolumeDeltaMm3) {
        failures.push(
          `Expected history-edit volume propagation delta >= ${exp.minSnapshotVolumeDeltaMm3} mm^3 across snapshots, got ${JSON.stringify(delta)} (volumes=${JSON.stringify(snapshotVolumes)})`,
        );
      }
    }
    if (Array.isArray(exp.volumeRangeMm3)) {
      const [minV, maxV] = exp.volumeRangeMm3;
      const actualV = Number(lastSnapshot?.totals?.volumeMm3 ?? NaN);
      if (!Number.isFinite(actualV) || actualV < minV || actualV > maxV) {
        failures.push(`Expected total volume in [${minV}, ${maxV}] mm^3, got ${actualV}`);
      }
    }
    for (const fileExp of exp.files ?? []) {
      const p = substituteWorkspace(fileExp.path, wsDir);
      if (!existsSync(p)) {
        failures.push(`Expected deliverable file missing: ${fileExp.path}`);
        continue;
      }
      const st = statSync(p);
      if (fileExp.minBytes && st.size < fileExp.minBytes) {
        failures.push(`Deliverable ${fileExp.path} too small (${st.size} < ${fileExp.minBytes} bytes)`);
      }
      if (fileExp.magicPrefix) {
        const head = readFileSync(p, 'utf8').slice(0, fileExp.magicPrefix.length);
        if (head !== fileExp.magicPrefix) {
          failures.push(`Deliverable ${fileExp.path} prefix mismatch: expected "${fileExp.magicPrefix}", got "${head}"`);
        }
      }
      if (fileExp.contains) {
        const txt = readFileSync(p, 'utf8');
        if (!txt.includes(fileExp.contains)) {
          failures.push(`Deliverable ${fileExp.path} missing substring "${fileExp.contains}"`);
        }
      }
    }
  } finally {
    rmSync(wsDir, { recursive: true, force: true });
  }

  return {
    id: evalCase.id,
    skill: evalCase.skill,
    passed: failures.length === 0,
    durationMs: Date.now() - startedAt,
    packageVersion: cliPkg.version,
    skillSha256,
    toolCallsExecuted: toolTrace.length,
    measuredVolumeMm3: lastSnapshot?.totals?.volumeMm3 ?? null,
    failures,
  };
}

export function compareEvalReports(baseline, current) {
  const baseById = new Map((baseline.results ?? []).map(r => [r.id, r]));
  const regressions = [];
  const improvements = [];
  const skillChanges = [];

  for (const cur of current.results ?? []) {
    const prev = baseById.get(cur.id);
    if (!prev) continue;
    if (prev.skillSha256 && cur.skillSha256 && prev.skillSha256 !== cur.skillSha256) {
      skillChanges.push({ id: cur.id, skill: cur.skill, beforeSha256: prev.skillSha256, afterSha256: cur.skillSha256 });
    }
    if (prev.passed && !cur.passed) {
      regressions.push({ id: cur.id, skill: cur.skill, failures: cur.failures });
    } else if (!prev.passed && cur.passed) {
      improvements.push({ id: cur.id, skill: cur.skill });
    }
  }

  return {
    baselinePassRate: baseline.passRate ?? 0,
    currentPassRate: current.passRate ?? 0,
    passRateDelta: Number(((current.passRate ?? 0) - (baseline.passRate ?? 0)).toFixed(4)),
    skillChanges,
    regressions,
    improvements,
    regressionFree: regressions.length === 0,
  };
}

export async function runSkillEvals(options = {}) {
  const cases = loadEvalCases(options.caseFilter ?? '');
  if (cases.length === 0) {
    throw new Error(`No skill eval cases matched filter "${options.caseFilter ?? ''}"`);
  }
  const cliPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'packages/barocss-cad-cli/package.json'), 'utf8'));
  const harness = options.harness ?? await loadCliHarnessModule();
  const ownsHarness = !options.harness;

  try {
    const results = [];
    for (const c of cases) {
      results.push(await evaluateSingleCase(c, harness, { skillsRoot: options.skillsRoot }));
    }
    const passedCount = results.filter(r => r.passed).length;
    const passRate = Number((passedCount / results.length).toFixed(4));
    const report = {
      schema: 'barocss-skill-eval-report-v1',
      timestampIso: new Date().toISOString(),
      model: options.model ?? process.env.BAROCSS_EVAL_MODEL ?? 'deterministic-mcp-harness',
      packageVersion: cliPkg.version,
      totalCases: results.length,
      passedCases: passedCount,
      failedCases: results.length - passedCount,
      passRate,
      results,
    };
    if (options.compareBaseline) {
      report.comparison = compareEvalReports(options.compareBaseline, report);
    }
    if (options.outPath) {
      mkdirSync(dirname(resolve(options.outPath)), { recursive: true });
      writeFileSync(resolve(options.outPath), JSON.stringify(report, null, 2) + '\n', 'utf8');
    }
    return report;
  } finally {
    if (ownsHarness) harness.cleanup();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  let caseFilter = '';
  let outPath = '';
  let comparePath = '';
  let model = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--case' && argv[i + 1]) caseFilter = argv[++i];
    else if (argv[i] === '--out' && argv[i + 1]) outPath = argv[++i];
    else if (argv[i] === '--compare' && argv[i + 1]) comparePath = argv[++i];
    else if (argv[i] === '--model' && argv[i + 1]) model = argv[++i];
  }
  const compareBaseline = comparePath ? JSON.parse(readFileSync(resolve(comparePath), 'utf8')) : undefined;
  const report = await runSkillEvals({
    caseFilter,
    outPath: outPath || undefined,
    compareBaseline,
    model: model || undefined,
  });
  console.log(JSON.stringify(report, null, 2));
  const failed = report.failedCases > 0 || (report.comparison && !report.comparison.regressionFree);
  process.exit(failed ? 1 : 0);
}
