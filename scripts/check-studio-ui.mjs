#!/usr/bin/env node
/**
 * BaroCSS Studio UI Design System Guard (`Precision Graphite & Cobalt`).
 *
 * Enforces:
 *   1. `@barocss/studio-ui/tokens.css` & `inspector.tsx` exist as single sources of truth.
 *   2. `apps/cad-studio/src/tailwind.css` imports `@barocss/studio-ui/tokens.css`.
 *   3. Zero legacy mustard-amber hex regressions in `apps/cad-studio/src/**\/*.css`.
 *   4. Reports non-blocking telemetry on raw HTML controls / inline styles for incremental migration.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const errors = [];

const requiredFiles = [
  'packages/barocss-studio-ui/src/tokens.css',
  'packages/barocss-studio-ui/src/inspector.tsx',
  'packages/barocss-studio-ui/src/fields.tsx',
  'packages/barocss-studio-ui/src/panel.tsx',
  'packages/barocss-studio-ui/src/kpi.tsx',
  'packages/barocss-studio-ui/src/select.tsx',
  'packages/barocss-studio-ui/src/popover.tsx',
  'packages/barocss-studio-ui/src/textarea.tsx',
  'packages/barocss-studio-ui/src/kbd.tsx',
  'packages/barocss-studio-ui/src/search-input.tsx',
  'packages/barocss-studio-ui/src/empty-state.tsx',
  'packages/barocss-studio-ui/src/status-pill.tsx',
  'packages/barocss-studio-ui/src/vec3-input.tsx',
  'packages/barocss-studio-ui/src/tree-row.tsx',
  'packages/barocss-studio-ui/src/color-swatch-grid.tsx',
  'packages/barocss-studio-ui/src/floating-bar.tsx',
  'packages/barocss-studio-ui/DESIGN_SYSTEM.md',
  'apps/cad-studio/src/tailwind.css',
  'apps/cad-viewer/tailwind.css',
];

for (const rel of requiredFiles) {
  if (!existsSync(join(root, rel))) {
    errors.push(`Missing required design-system file: ${rel}`);
  }
}

for (const rel of ['apps/cad-studio/src/tailwind.css', 'apps/cad-viewer/tailwind.css']) {
  const fullPath = join(root, rel);
  if (existsSync(fullPath)) {
    const css = readFileSync(fullPath, 'utf8');
    if (!css.includes('@barocss/studio-ui/tokens.css')) {
      errors.push(`${rel} must import "@barocss/studio-ui/tokens.css"`);
    }
  }
}

function walk(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, exts, out);
    else if (exts.some(ext => entry.endsWith(ext))) out.push(full);
  }
  return out;
}

const FORBIDDEN_LEGACY_AMBER = [
  /#e8c25a\b/i,
  /#f3d98f\b/i,
  /#b9a57c\b/i,
  /rgba\(\s*232\s*,\s*194\s*,\s*90\b/i,
];

const cssFiles = walk(join(root, 'apps/cad-studio/src'), ['.css']);
for (const file of cssFiles) {
  const content = readFileSync(file, 'utf8');
  const lines = content.split('\n');
  lines.forEach((line, idx) => {
    for (const pattern of FORBIDDEN_LEGACY_AMBER) {
      if (pattern.test(line)) {
        errors.push(`Legacy amber token regression in ${relative(root, file)}:${idx + 1}: ${line.trim()}`);
      }
    }
  });
}

// Informational telemetry (non-blocking) for ongoing @barocss/studio-ui migration
const tsxFiles = walk(join(root, 'apps/cad-studio/src'), ['.tsx']).filter(
  f => !f.includes('/components/ui/'),
);
let rawButtons = 0;
let rawInputs = 0;
let rawSelects = 0;
let inlineStyles = 0;
for (const file of tsxFiles) {
  const text = readFileSync(file, 'utf8');
  rawButtons += (text.match(/<button\b/g) ?? []).length;
  rawInputs += (text.match(/<input\b/g) ?? []).length;
  rawSelects += (text.match(/<select\b/g) ?? []).length;
  inlineStyles += (text.match(/style=\{\{/g) ?? []).length;
}

const MAX_RAW_SELECTS = 0;
const MAX_RAW_BUTTONS = 340;
const MAX_INLINE_STYLES = 755;

if (rawSelects > MAX_RAW_SELECTS) {
  errors.push(
    `Raw <select> count regressed (${rawSelects} > ${MAX_RAW_SELECTS}). Use <Select> from @/components/ui/select (Radix) or <NativeSelect> from @/components/ui/native-select (see packages/barocss-studio-ui/DESIGN_SYSTEM.md).`,
  );
}
if (rawButtons > MAX_RAW_BUTTONS) {
  errors.push(
    `Raw <button> count regressed (${rawButtons} > ${MAX_RAW_BUTTONS}). Use <Button> from @/components/ui/button or <ToolIconButton> from @/components/ui/tool-button.`,
  );
}
if (inlineStyles > MAX_INLINE_STYLES) {
  errors.push(
    `Inline style={{}} count regressed (${inlineStyles} > ${MAX_INLINE_STYLES}). Prefer @barocss/studio-ui primitives (@/components/ui/fields, /panel, /inspector, /kpi) or Tailwind classes.`,
  );
}

if (errors.length > 0) {
  console.error('[check-studio-ui] FAILED:');
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(
  `[check-studio-ui] OK · ${cssFiles.length} CSS files checked (0 legacy amber regressions) · ` +
  `telemetry (${tsxFiles.length} tsx): raw <button>=${rawButtons}, <input>=${rawInputs}, <select>=${rawSelects}, inline style={{}}=${inlineStyles}`,
);
