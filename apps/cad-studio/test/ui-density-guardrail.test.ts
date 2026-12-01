// CI regression guardrail enforcing the CAD Studio "Show, Don't Tell" UI Density Constitution.
// Prevents long hover tooltips, verbose kernel error hints, and unquarantined disclaimer walls
// from creeping back into primary modeling screens. When a feature needs detailed scope,
// compatibility, or legal provenance text, place it behind <InfoTip /> or <AuditDisclosure />
// and expose machine-readable state via cadContractAttrs (`data-cad-*`).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';
import { UI_COPY_LIMITS } from '../src/ui/cadContract';

const STUDIO_SRC = resolve(import.meta.dirname, '../src');
const MODEL_ERRORS = resolve(import.meta.dirname, '../../../packages/barocss-cad-model/src/engine/errors.ts');

/** Core Studio UI files already audited under P0/P1 — strict <= 60 char literal tooltip cap. */
const CORE_AUDITED_FILES = [
  'ui/drawing/ExportActions.tsx',
  'ui/drawing/IssuesList.tsx',
  'ui/drawing/DrawingBodyScopeControls.tsx',
  'ui/drawing/FitListControls.tsx',
  'ui/NodeEditor.tsx',
  'ui/DirectPanel.tsx',
  'ui/TwoCurveRoles.tsx',
  'ui/SelectionInspector.tsx',
  'files/ModelExportDialogs.tsx',
  'files/StepExportPanel.tsx',
  'ui/ExportMenu.tsx',
  'ui/ViewDisplayControls.tsx',
  'ui/Hud.tsx',
  'ui/SketchPanel.tsx',
  'ui/ChatPanel.tsx',
  'ui/ProposalBrowser.tsx',
  'ui/NoteBaselineStatus.tsx',
  'ui/ReferenceDecisions.tsx',
] as const;

// Ratchet cap for legacy >80-char literal tooltips anywhere under apps/cad-studio/src/ (.tsx files).
const REPO_LONG_TOOLTIP_RATCHET = 28;

function walkTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...walkTsxFiles(full));
    else if (entry.endsWith('.tsx')) out.push(full);
  }
  return out.sort();
}

const LITERAL_TOOLTIP_RX = /(?:data-tip-desc|title)="([^"]*)"/g;

test('guardrail: audited core Studio screens keep literal hover tooltips <= 60 chars', () => {
  const violations: { file: string; len: number; text: string }[] = [];
  for (const rel of CORE_AUDITED_FILES) {
    const src = readFileSync(join(STUDIO_SRC, rel), 'utf8');
    for (const match of src.matchAll(LITERAL_TOOLTIP_RX)) {
      if (match[1].length > UI_COPY_LIMITS.tooltipDescMaxChars) {
        violations.push({ file: rel, len: match[1].length, text: match[1] });
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    'Tooltip copy in audited core files must stay <= 60 chars; move longer guidance into <InfoTip /> or <AuditDisclosure />.',
  );
});

test('guardrail: repo-wide >80-char literal tooltips do not regress past ratchet ceiling', () => {
  const longTips: { file: string; len: number; text: string }[] = [];
  for (const file of walkTsxFiles(STUDIO_SRC)) {
    const rel = relative(STUDIO_SRC, file);
    const src = readFileSync(file, 'utf8');
    for (const match of src.matchAll(LITERAL_TOOLTIP_RX)) {
      if (match[1].length > 80) {
        longTips.push({ file: rel, len: match[1].length, text: match[1].slice(0, 72) });
      }
    }
  }
  assert.ok(
    longTips.length <= REPO_LONG_TOOLTIP_RATCHET,
    `Found ${longTips.length} literal tooltips > 80 chars (ratchet cap ${REPO_LONG_TOOLTIP_RATCHET}). Trim new tooltips to <= 60 chars:\n` +
      longTips.map(t => `  ${t.len}ch ${t.file}: ${t.text}`).join('\n'),
  );
});

test('guardrail: packages/barocss-cad-model errors.ts keeps all hints <= 120 rendered chars', () => {
  const src = readFileSync(MODEL_ERRORS, 'utf8');
  const rx = /hint:\s*(["'`])((?:\\.|(?!\1).)*)\1/g;
  const violations: { line: number; len: number; text: string }[] = [];
  src.split('\n').forEach((lineText, idx) => {
    for (const match of lineText.matchAll(rx)) {
      const rendered = match[2].replace(/\$\{[^}]+\}/g, 'value');
      if (rendered.length > 120) {
        violations.push({ line: idx + 1, len: rendered.length, text: rendered });
      }
    }
  });
  assert.deepEqual(
    violations,
    [],
    'Kernel error hints in errors.ts must stay <= 120 chars; keep hints to 1 actionable sentence.',
  );
});

test('guardrail: quarantined panels keep using AuditDisclosure instead of stacking inline prose', () => {
  for (const rel of [
    'ui/drawing/ExportActions.tsx',
    'files/ModelExportDialogs.tsx',
    'files/StepExportPanel.tsx',
    'ui/NodeEditor.tsx',
    'ui/DirectPanel.tsx',
    'ui/TwoCurveRoles.tsx',
    'ui/Hud.tsx',
    'ui/NoteBaselineStatus.tsx',
  ]) {
    const src = readFileSync(join(STUDIO_SRC, rel), 'utf8');
    assert.match(src, /<AuditDisclosure\b/, `${rel} must keep verification/compatibility notes behind <AuditDisclosure />`);
  }
  const exportActions = readFileSync(join(STUDIO_SRC, 'ui/drawing/ExportActions.tsx'), 'utf8');
  const beforeDisclosure = exportActions.slice(0, exportActions.indexOf('<AuditDisclosure'));
  assert.doesNotMatch(
    beforeDisclosure,
    /role="note"/,
    'ExportActions.tsx must not render role="note" disclaimers outside <AuditDisclosure />',
  );
});
