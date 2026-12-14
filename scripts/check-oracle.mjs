#!/usr/bin/env node
/**
 * Closed-Form Analytic Oracle Verification CLI (`#3602`).
 *
 * Usage:
 *   node scripts/check-oracle.mjs              # run suite, print human summary, exit non-zero on failure
 *   node scripts/check-oracle.mjs --json       # print structured JSON report, exit non-zero on failure
 *   node scripts/check-oracle.mjs --write-doc  # run suite and regenerate docs/oracle.md
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatOracleMarkdownDoc,
  formatOracleSummary,
  runOracleSuite,
} from './oracle-suite.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOC_PATH = join(ROOT, 'docs/oracle.md');

const args = new Set(process.argv.slice(2));
const jsonMode = args.has('--json');
const writeDoc = args.has('--write-doc');

const report = runOracleSuite();

if (writeDoc) {
  mkdirSync(dirname(DOC_PATH), { recursive: true });
  writeFileSync(DOC_PATH, formatOracleMarkdownDoc(report), 'utf8');
}

if (jsonMode) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  process.stdout.write(`${formatOracleSummary(report)}\n`);
  if (writeDoc) {
    process.stdout.write(`Updated ${DOC_PATH}\n`);
  }
}

if (!report.ok) {
  process.exit(1);
}
