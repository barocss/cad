import { registerDefaultCliExtensions } from './extensions.ts';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EXTENSION_KEYS, hasExtension, registerExtension } from '@barocss/cad-model/util/extensions';
import { runCli as runBaseCli, CLI_USAGE } from './cli.ts';

let vcarveInitPromise: Promise<void> | null = null;

function resolveCliRoot(): string {
  return process.env.BAROCSS_CAD_CLI_ROOT ?? resolve(import.meta.dirname, '..');
}

async function importVcarveExplodeTextModule(): Promise<Record<string, unknown> | null> {
  try {
    const pkgSpecifier = '@barocss/plugin-vcarve-text/explode-text';
    return (await import(pkgSpecifier)) as Record<string, unknown>;
  } catch {
    // Fall through to monorepo sibling resolution when package is not directly installed.
  }

  const cliRoot = resolveCliRoot();
  const distEntry = resolve(cliRoot, '../barocss-plugin-vcarve-text/dist/explode-text.js');
  if (existsSync(distEntry)) {
    try {
      return (await import(pathToFileURL(distEntry).href)) as Record<string, unknown>;
    } catch {
      // Fall through to source bundling.
    }
  }

  const srcEntry = resolve(cliRoot, '../barocss-plugin-vcarve-text/src/explode-text.ts');
  if (existsSync(srcEntry)) {
    try {
      const req = createRequire(join(cliRoot, 'package.json'));
      const esbuildPath = req.resolve('esbuild');
      const esbuildMod = (await import(pathToFileURL(esbuildPath).href)) as {
        build?: (opts: Record<string, unknown>) => Promise<{
          outputFiles?: Array<{ text: string }>;
        }>;
        default?: {
          build?: (opts: Record<string, unknown>) => Promise<{
            outputFiles?: Array<{ text: string }>;
          }>;
        };
      };
      const buildFn = esbuildMod.build ?? esbuildMod.default?.build;
      if (typeof buildFn === 'function') {
        const res = await buildFn({
          entryPoints: [srcEntry],
          bundle: true,
          write: false,
          format: 'esm',
          platform: 'node',
          target: 'node22',
          logLevel: 'silent',
        });
        const code = res.outputFiles?.[0]?.text;
        if (code) {
          const tempDir = mkdtempSync(join(tmpdir(), 'barocss-vcarve-text-'));
          try {
            const tempFile = join(tempDir, 'explode-text.mjs');
            writeFileSync(tempFile, code, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
            return (await import(pathToFileURL(tempFile).href)) as Record<string, unknown>;
          } finally {
            rmSync(tempDir, { recursive: true, force: true });
          }
        }
      }
    } catch {
      // Leave unregistered if optional plugin cannot be loaded; callers report FONT_EXPLODE_PLUGIN_MISSING.
    }
  }

  return null;
}

async function ensureVcarveTextExtension(): Promise<void> {
  if (hasExtension(EXTENSION_KEYS.vcarveText)) return;
  if (!vcarveInitPromise) {
    vcarveInitPromise = (async () => {
      const mod = await importVcarveExplodeTextModule();
      if (typeof mod?.explodeTextContours === 'function') {
        registerExtension(EXTENSION_KEYS.vcarveText, {
          explodeTextContours: mod.explodeTextContours,
        });
      }
    })();
  }
  await vcarveInitPromise;
}

export async function runCli(argv: readonly string[]): Promise<number> {
  registerDefaultCliExtensions();
  await ensureVcarveTextExtension();
  return runBaseCli(argv);
}

export { CLI_USAGE };
