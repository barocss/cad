#!/usr/bin/env node
/**
 * Kernel Validator Meta-Verification CI Gate CLI (`#3730`).
 *
 * Usage:
 *   node scripts/check-validator-meta.mjs              # run known-bad corpus + self-test, exit non-zero on failure
 *   node scripts/check-validator-meta.mjs --json       # print structured JSON report
 *   node scripts/check-validator-meta.mjs --write-doc  # run suite and regenerate docs/validator-meta.md
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatValidatorMetaMarkdownDoc,
  formatValidatorMetaSummary,
  runValidatorMetaSelfTest,
  runValidatorMetaSuite,
} from './validator-meta-corpus.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOC_PATH = join(ROOT, 'docs/validator-meta.md');

const args = new Set(process.argv.slice(2));
const jsonMode = args.has('--json');
const writeDoc = args.has('--write-doc');
const skipSelfTest = args.has('--no-self-test');

const report = await runValidatorMetaSuite();
const selfTest = skipSelfTest ? null : await runValidatorMetaSelfTest();

if (writeDoc) {
  mkdirSync(dirname(DOC_PATH), { recursive: true });
  writeFileSync(DOC_PATH, formatValidatorMetaMarkdownDoc(report, selfTest), 'utf8');
}

const ok = report.ok && (selfTest ? selfTest.ok : true);

if (jsonMode) {
  process.stdout.write(`${JSON.stringify({ ok, report, ...(selfTest ? { selfTest } : {}) }, null, 2)}\n`);
} else {
  process.stdout.write(`${formatValidatorMetaSummary(report, selfTest)}\n`);
  if (writeDoc) {
    process.stdout.write(`Updated ${DOC_PATH}\n`);
  }
}

if (!ok) {
  process.exit(1);
}
