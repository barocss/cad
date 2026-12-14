#!/usr/bin/env node
/**
 * CI Promotion Gate for Experimental Kernel Operations (`#3596`).
 *
 * Evaluates accumulated `ShadowDiffReport[]` JSON artifacts (from `harness.exportReportsJson()`)
 * against strict promotion criteria (100% manifold validity, volume parity, topology parity,
 * vertex Hausdorff bound, TopoKey stability, and optional speedup ratio).
 *
 * Usage:
 *   node packages/barocss-cad/scripts/check-shadow-promotion.mjs <reports.json> [--candidate <id>] [--min-speedup <ratio>]
 */
import { readFileSync } from 'node:fs';
import { KernelOpShadowHarness } from '../dist/plugin/index.js';

function parseArgs(argv) {
  let file = null;
  let candidate = null;
  let minRuns = 1;
  let minSpeedup;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--candidate' && argv[i + 1]) candidate = argv[++i];
    else if (a === '--min-runs' && argv[i + 1]) minRuns = Number(argv[++i]);
    else if (a === '--min-speedup' && argv[i + 1]) minSpeedup = Number(argv[++i]);
    else if (a === '--json') json = true;
    else if (!a.startsWith('-')) file = a;
  }
  return { file, candidate, minRuns, minSpeedup, json };
}

const args = parseArgs(process.argv.slice(2));
if (!args.file) {
  console.error('Usage: check-shadow-promotion.mjs <reports.json> [--candidate <id>] [--min-runs <n>] [--min-speedup <ratio>] [--json]');
  process.exit(2);
}

const raw = readFileSync(args.file, 'utf8');
const harness = new KernelOpShadowHarness({ mode: 'shadow-compare', maxHistory: 4096 });
const loaded = harness.importReportsJson(raw);
if (loaded === 0) {
  console.error(`No ShadowDiffReport entries found in ${args.file}`);
  process.exit(1);
}

const candidateIds = args.candidate
  ? [args.candidate]
  : Array.from(new Set(harness.getReports().map((r) => r.candidateId)));

const decisions = candidateIds.map((id) =>
  harness.evaluatePromotionGate(id, {
    minRuns: args.minRuns,
    ...(args.minSpeedup !== undefined ? { minSpeedupRatio: args.minSpeedup } : {}),
  }),
);

const allPromoted = decisions.every((d) => d.promoted);
if (args.json) {
  console.log(JSON.stringify({ ok: allPromoted, decisions }, null, 2));
} else {
  for (const d of decisions) {
    console.log(
      `[shadow-gate] ${d.verdict.padEnd(7)} ${d.candidateId} | runs=${d.metrics.runCount} | manifold=${(d.metrics.manifoldPassRate * 100).toFixed(0)}% | maxΔV=${d.metrics.maxAbsVolumeDeltaMm3.toFixed(4)}mm³ | p50Speedup=${d.metrics.p50SpeedupRatio.toFixed(2)}x`,
    );
    for (const reason of d.reasons) {
      console.log(`  - ${reason}`);
    }
  }
}

if (!allPromoted) process.exit(1);
