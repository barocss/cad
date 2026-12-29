#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Generate & drift-check `docs/commands-reference.md` directly from the single-source-of-truth
 * `CadCommandRegistry` (`packages/barocss-cad-model/src/commands/commandRegistry.ts`, `#3604`).
 *
 * Usage:
 *   node scripts/generate-command-reference.mjs --write   # write docs/commands-reference.md
 *   node scripts/generate-command-reference.mjs --check   # fail non-zero if docs/commands-reference.md drifted
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOC_PATH = join(ROOT, 'docs/commands-reference.md');
const ENTRY_TS = join(ROOT, 'packages/barocss-cad-model/src/commands/commandRegistry.ts');

const req = createRequire(join(process.env.REPO_DEPS_ROOT ?? ROOT, 'package.json'));
const esbuild = req('esbuild');

async function loadRegistryCatalog() {
  const scratch = mkdtempSync(join(tmpdir(), 'barocss-cmd-ref-'));
  const outFile = join(scratch, 'commandRegistry.mjs');
  try {
    await esbuild.build({
      entryPoints: [ENTRY_TS],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node22',
      logLevel: 'silent',
    });
    const mod = await import(pathToFileURL(outFile).href);
    return mod.cadCommandRegistry.list();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function formatType(prop) {
  const t = Array.isArray(prop.type) ? prop.type.join(' \\| ') : String(prop.type ?? 'any');
  if (Array.isArray(prop.enum) && prop.enum.length > 0) {
    return `${t} (${prop.enum.map(v => `\`${String(v)}\``).join(', ')})`;
  }
  return `\`${t}\``;
}

function formatConstraints(prop) {
  const parts = [];
  if (prop.minimum !== undefined) parts.push(`>= ${prop.minimum}`);
  if (prop.exclusiveMinimum !== undefined) parts.push(`> ${prop.exclusiveMinimum}`);
  if (prop.maximum !== undefined) parts.push(`<= ${prop.maximum}`);
  if (prop.minItems !== undefined) parts.push(`minItems: ${prop.minItems}`);
  if (prop.maxItems !== undefined) parts.push(`maxItems: ${prop.maxItems}`);
  if (prop.minLength !== undefined) parts.push(`minLength: ${prop.minLength}`);
  if (prop.maxLength !== undefined) parts.push(`maxLength: ${prop.maxLength}`);
  return parts.length > 0 ? parts.join(', ') : '—';
}

const BYPASS_MIGRATION_LEDGER = [
  {
    entrypoint: 'MCP `run_command_script` / `export_command_script` / `list_registered_commands`',
    location: '`packages/barocss-cad-cli/src/mcp.ts`',
    status: 'Migrated',
    notes: 'Dispatches directly through `cadCommandRegistry` (`runCommandScript` / `exportDocumentToCommandScript`).',
  },
  {
    entrypoint: 'CLI `barocss-cad run-script` & `export-command-script`',
    location: '`packages/barocss-cad-cli/src/cli.ts`',
    status: 'Migrated',
    notes: 'Executes declarative JSON Command Scripts (`schemaVersion: 1`) through `cadCommandRegistry` with atomic artifact output.',
  },
  {
    entrypoint: 'V-E-F-B Typed Agent Actions (`promote`, `inverse_edit`, `delete_face_heal`)',
    location: '`packages/barocss-cad-model/src/app/vefbAgentActions.ts`',
    status: 'Migrated',
    notes: 'Shared executor invoked by `cadCommandRegistry`, `chat/part/vefbActions.ts`, and MCP tools.',
  },
  {
    entrypoint: 'Mesh-to-CAD Analytic Conversion (`mesh.convert`)',
    location: '`packages/barocss-cad/src/mesh/mesh-to-cad.ts`',
    status: 'Migrated',
    notes: 'Registered directly in `cadCommandRegistry` as `mesh.convert` alongside `@barocss/cad` public export.',
  },
  {
    entrypoint: 'Legacy Chat v2 Consolidated Handlers (`features`, `query`, `assembly`, `drawing`, `subd`)',
    location: '`packages/barocss-cad-model/src/chat/tools.ts`',
    status: 'Bypass (Planned Phase 1)',
    notes: '132 consolidated v2 chat actions still route via `PART_HANDLERS`; `promote`, `inverse_edit`, `delete_face_heal` share executors and remaining handlers will migrate behind `cadCommandRegistry` incrementally without breaking `tools-v2.json`.',
  },
  {
    entrypoint: 'Studio Interactive Command Palette & Ribbon Commands',
    location: '`packages/barocss-cad-model/src/app/commands.ts`',
    status: 'Bypass (Planned Phase 1)',
    notes: 'Selection-driven HUD commands (`box`, `extrude`, `fillet`, `delete-face`, etc.) retain `Ctx`-based availability checks; Studio actions will delegate execution through `cadCommandRegistry.execute()` as command schemas reach 100% parity.',
  },
  {
    entrypoint: 'Legacy CLI Subcommands (`check`, `export`, `export-snapshot`, `replay-script`)',
    location: '`packages/barocss-cad-cli/src/cli.ts`',
    status: 'Bypass (Planned Phase 2)',
    notes: 'Standalone file-level CLI utilities; `export.step` and `export.stl` are already registered in `cadCommandRegistry` and remaining drawing/snapshot exporters will follow.',
  },
];

function renderMarkdown(commands) {
  const lines = [
    '<!-- AUTO-GENERATED by scripts/generate-command-reference.mjs — DO NOT EDIT MANUALLY. -->',
    '<!-- Regenerate with: pnpm generate:commands | Verify in CI with: pnpm check:commands -->',
    '',
    '# BaroCSS CAD Unified Command Reference',
    '',
    'Single-source-of-truth command catalog generated directly from `CadCommandRegistry` (`packages/barocss-cad-model/src/commands/commandRegistry.ts`).',
    '',
    `- **Registered Commands**: \`${commands.length}\``,
    '- **Parameter Validation**: Strict JSON Schema (`additionalProperties: false`) with Levenshtein typo suggestions (e.g., `operaton` → `operation`, `raduis` → `radius`).',
    '- **Script Runner**: `runCommandScript({ schemaVersion: 1, commands: [...] })` / `barocss-cad run-script <script.json>` / MCP `run_command_script`.',
    '- **Timeline Reverse Export**: `exportDocumentToCommandScript(doc)` / `barocss-cad export-command-script <file.bcad>` / MCP `export_command_script`.',
    '',
    '## Command Index',
    '',
    '| Command ID | Category | Side Effects | Description |',
    '| --- | --- | --- | --- |',
  ];

  for (const cmd of commands) {
    lines.push(`| \`${cmd.id}\` | \`${cmd.category}\` | \`${cmd.sideEffects}\` | ${cmd.description} |`);
  }

  lines.push('', '## Command Schemas', '');

  for (const cmd of commands) {
    lines.push(`### \`${cmd.id}\``, '');
    lines.push(`${cmd.description}`, '');
    lines.push(`- **Category**: \`${cmd.category}\` · **Side Effects**: \`${cmd.sideEffects}\` · **Additional Properties**: \`false\``);
    lines.push('');

    const reqSet = new Set(cmd.inputSchema.required ?? []);
    const entries = Object.entries(cmd.inputSchema.properties ?? {});
    if (entries.length === 0) {
      lines.push('_No parameters._', '');
    } else {
      lines.push('| Parameter | Type | Required | Constraints | Description |');
      lines.push('| --- | --- | --- | --- | --- |');
      for (const [key, prop] of entries) {
        const desc = (prop.description ?? '').replace(/\|/g, '\\|');
        lines.push(`| \`${key}\` | ${formatType(prop)} | ${reqSet.has(key) ? 'Yes' : 'No'} | ${formatConstraints(prop)} | ${desc || '—'} |`);
      }
      lines.push('');
    }
  }

  lines.push('## Direct-Bypass Entrypoint & Migration Ledger', '');
  lines.push('Tracks all entrypoints relative to the `"Everything is a Command"` single-source-of-truth invariant (`#3604`):', '');
  lines.push('| Entrypoint | Location | Status | Notes |');
  lines.push('| --- | --- | --- | --- |');
  for (const row of BYPASS_MIGRATION_LEDGER) {
    lines.push(`| ${row.entrypoint} | ${row.location} | **${row.status}** | ${row.notes} |`);
  }
  lines.push('');

  return `${lines.join('\n')}`;
}

async function verifySpecAlignment(commands) {
  const helpFile = resolve(ROOT, 'packages/barocss-cad-cli/src/scriptApiHelp.ts');
  const scratch = mkdtempSync(join(tmpdir(), 'barocss-spec-align-'));
  const tmpOut = join(scratch, 'scriptApiHelp.mjs');
  try {
    await esbuild.build({
      entryPoints: [helpFile],
      outfile: tmpOut,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      logLevel: 'silent',
    });
    const mod = await import(`${pathToFileURL(tmpOut).href}?t=${Date.now()}`);
    const refSpecs = commands.map(cmd => ({
      id: cmd.id,
      domain: cmd.category,
      summary: cmd.description,
      params: Object.entries(cmd.inputSchema?.properties ?? {}).map(([name, prop]) => ({
        name,
        type: Array.isArray(prop.type) ? prop.type.join('|') : String(prop.type ?? 'unknown'),
        required: (cmd.inputSchema?.required ?? []).includes(name),
      })),
      returnsHandle: cmd.category === 'sketch' ? 'sk_' : cmd.category === 'solid' || cmd.category === 'modify' ? 'body_' : 'doc_',
      example: `${cmd.id}({})`,
    }));
    const ref = mod.buildScriptApiReference(refSpecs);
    const liveIds = commands.map(c => c.id);
    const report = mod.verifyScriptApiReferenceAlignment(ref, liveIds);
    if (!report.aligned) {
      throw new Error(
        `DSL spec alignment drift detected: missing=${report.missingFromReference.join(',')} stale=${report.staleInReference.join(',')}`,
      );
    }
    return report;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const checkMode = args.has('--check');
  const writeMode = args.has('--write') || !checkMode;

  const commands = await loadRegistryCatalog();
  const rendered = renderMarkdown(commands);

  if (checkMode) {
    if (!existsSync(DOC_PATH)) {
      console.error(`Command reference missing: ${DOC_PATH}. Run "pnpm generate:commands".`);
      process.exit(1);
    }
    const existing = readFileSync(DOC_PATH, 'utf8');
    if (existing !== rendered) {
      console.error(
        `Command reference drift detected in ${DOC_PATH} (${commands.length} registered commands). Run "pnpm generate:commands" to update.`,
      );
      process.exit(1);
    }
    await verifySpecAlignment(commands);
    console.log(`check:commands PASSED: ${commands.length} registered commands match docs/commands-reference.md & scriptApiHelp alignment`);
    return;
  }

  if (writeMode) {
    mkdirSync(dirname(DOC_PATH), { recursive: true });
    writeFileSync(DOC_PATH, rendered, 'utf8');
    console.log(`Generated ${DOC_PATH} (${commands.length} registered commands)`);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
