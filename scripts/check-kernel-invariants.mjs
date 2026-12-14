#!/usr/bin/env node
/**
 * Industrial B-Rep Kernel Invariants & Torture Verification CLI (`pnpm check:kernel-invariants`).
 *
 * Usage:
 *   node scripts/check-kernel-invariants.mjs           # run all 4 pillars, exit non-zero on failure
 *   node scripts/check-kernel-invariants.mjs --json    # emit structured JSON report
 */
import {
  formatKernelInvariantsSummary,
  runKernelInvariantsSuite,
} from './kernel-invariants-suite.mjs';

const args = new Set(process.argv.slice(2));
const jsonMode = args.has('--json');

const report = runKernelInvariantsSuite();

if (jsonMode) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  process.stdout.write(`${formatKernelInvariantsSummary(report)}\n`);
}

if (!report.ok) {
  process.exit(1);
}
