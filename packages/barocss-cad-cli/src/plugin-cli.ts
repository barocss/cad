/**
 * Zero-clone external plugin developer CLI (`barocss-cad plugin init | verify | dev`).
 *
 * Single-source-of-truth verifier & dev tooling for `@barocss/cad/plugin` v2:
 * - `initCadPlugin`: scaffolds a standalone plugin repository with manifest, SPI v2 feature,
 *   preview B-Rep generator, test suite, and GitHub Actions verification workflow.
 * - `verifyCadPlugin`: validates manifest, OSI license, exact-domain HTTPS `catalog:fetch:*`
 *   permissions, static security rules, `<= 250 KB` bundle budget, `sha384` SRI, and runs
 *   generic SPI v2 checks in an isolated child process (`env: {}`, 5s timeout).
 * - `startPluginDevServer`: CORS + Private-Network-Access enabled local ESM server serving
 *   live `/plugin.mjs` & `/manifest.json` for `https://cad.barocss.com/?devPlugin=...`.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PLUGIN_STATIC_SCAN_DISCLAIMER,
  PLUGIN_STATIC_SCAN_MODE,
  createWorkerRealmHardeningPrelude,
  extractAllowedFetchOrigins,
} from '@barocss/cad/plugin';
import { isAllowedLoopbackHostHeader, isAllowedLoopbackOriginHeader } from './mcpHttpSession.ts';
import { writeAtomicBytes } from './refusal.ts';

// ── Frozen Policy Constants ──

export const PLUGIN_MAX_BUNDLE_BYTES = 250 * 1024;
export const PLUGIN_EXEC_TIMEOUT_MS = 5_000;

export const PLUGIN_ALLOWED_LICENSES: ReadonlySet<string> = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'MPL-2.0',
]);

export const PLUGIN_ALLOWED_CATEGORIES: ReadonlySet<string> = new Set([
  'features',
  'parts',
  'frames',
  'sheet-metal',
  'dfm',
  'drawings',
]);

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const HOSTNAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

interface ForbiddenRule {
  readonly code: string;
  readonly pattern: RegExp;
  readonly message: string;
}

/**
 * Heuristic static lint rules for CAD plugin JS/TS/ESM bundles (#3601).
 *
 * IMPORTANT: Regex static scanning is **heuristic lint only** and MUST NOT be treated as a
 * security guarantee (computed property access, dynamic indirection, and prototype chains can
 * evade regex checks). Actual isolation is enforced at runtime inside the hardened isolated
 * child process / dedicated Web Worker realm + capability bridge.
 */
const STATIC_FORBIDDEN_RULES: readonly ForbiddenRule[] = Object.freeze([
  {
    code: 'FORBIDDEN_WINDOW',
    pattern: /\bwindow\b/,
    message: '[heuristic lint] Access to global `window` is disallowed in CAD plugins',
  },
  {
    code: 'FORBIDDEN_DOCUMENT',
    pattern: /\bdocument\b/,
    message: '[heuristic lint] Access to global `document` is disallowed in CAD plugins',
  },
  {
    code: 'FORBIDDEN_GLOBAL_THIS',
    pattern: /\bglobalThis\b/,
    message: '[heuristic lint] Direct `globalThis` access is disallowed in CAD plugins (enforced at runtime via isolated realm)',
  },
  {
    code: 'FORBIDDEN_SELF',
    pattern: /\bself\b/,
    message: '[heuristic lint] Direct global `self` access is disallowed in CAD plugins (enforced at runtime via isolated realm)',
  },
  {
    code: 'FORBIDDEN_LOCAL_STORAGE',
    pattern: /\blocalStorage\b/,
    message: '[heuristic lint] Access to `localStorage` is disallowed in CAD plugins',
  },
  {
    code: 'FORBIDDEN_SESSION_STORAGE',
    pattern: /\bsessionStorage\b/,
    message: '[heuristic lint] Access to `sessionStorage` is disallowed in CAD plugins',
  },
  {
    code: 'FORBIDDEN_INDEXED_DB',
    pattern: /\bindexedDB\b/,
    message: '[heuristic lint] Access to `indexedDB` is disallowed in CAD plugins',
  },
  {
    code: 'FORBIDDEN_XML_HTTP_REQUEST',
    pattern: /\bXMLHttpRequest\b/,
    message: '[heuristic lint] Access to `XMLHttpRequest` is disallowed in CAD plugins',
  },
  {
    code: 'FORBIDDEN_WEB_SOCKET',
    pattern: /\bWebSocket\b/,
    message: '[heuristic lint] Access to `WebSocket` is disallowed in CAD plugins',
  },
  {
    code: 'FORBIDDEN_IMPORT_SCRIPTS',
    pattern: /\bimportScripts\b/,
    message: '[heuristic lint] Dynamic `importScripts` is disallowed in CAD plugins',
  },
  {
    code: 'FORBIDDEN_PROCESS',
    pattern: /\bprocess\b/,
    message: '[heuristic lint] Access to Node `process` is disallowed in CAD plugins',
  },
  {
    code: 'FORBIDDEN_EVAL',
    pattern: /\beval\s*\(/,
    message: '[heuristic lint] Dynamic `eval()` execution is disallowed in CAD plugins',
  },
  {
    code: 'FORBIDDEN_NEW_FUNCTION',
    pattern: /\bnew\s+Function\s*\(/,
    message: '[heuristic lint] Dynamic `new Function()` execution is disallowed in CAD plugins',
  },
  {
    code: 'FORBIDDEN_CONSTRUCTOR_CHAIN',
    pattern: /\.constructor\s*(?:\.\s*constructor|\[\s*['"]constructor['"]\s*\])/,
    message: '[heuristic lint] Prototype `.constructor.constructor` code-generation chain is disallowed in CAD plugins',
  },
  {
    code: 'FORBIDDEN_DYNAMIC_GLOBAL_BRACKET',
    pattern: /\b(?:globalThis|self|window)\s*\[/,
    message: '[heuristic lint] Computed bracket lookup on global object is disallowed in CAD plugins',
  },
  {
    code: 'FORBIDDEN_NODE_BUILTIN',
    pattern: /['"]node:[a-z0-9_/-]+['"]/i,
    message: '[heuristic lint] Importing Node built-in `node:*` modules is disallowed in CAD plugins',
  },
  {
    code: 'FORBIDDEN_CHILD_PROCESS',
    pattern: /['"]child_process['"]/,
    message: '[heuristic lint] Importing `child_process` is disallowed in CAD plugins',
  },
]);

// ── Public Interfaces ──

export interface PluginManifestFile {
  readonly spiVersion: 2;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly sdkRange?: string;
  readonly category?: string;
  readonly license?: string;
  readonly description?: string;
  readonly author?: string;
  readonly repo?: string;
  readonly entry?: string;
  readonly permissions?: readonly string[];
}

export interface PluginSecurityIssue {
  readonly code: string;
  readonly message: string;
}

export interface PluginInitOptions {
  readonly name: string;
  readonly targetDir?: string;
  readonly category?: string;
  readonly force?: boolean;
}

export interface PluginInitReport {
  readonly ok: boolean;
  readonly pluginId: string;
  readonly pluginName: string;
  readonly targetDir: string;
  readonly files: readonly string[];
}

export interface PluginVerifyOptions {
  readonly dir?: string;
  readonly manifestOut?: string;
  readonly entryUrl?: string;
  readonly timeoutMs?: number;
}

export interface PluginOperationCheckSummary {
  readonly kind: string;
  readonly brepValid: boolean;
  readonly faceCount: number;
  readonly edgeCount: number;
}

export interface PluginRuntimeCheckReport {
  readonly ok: boolean;
  readonly spiVersion: number | null;
  readonly manifestId: string | null;
  readonly operations: readonly PluginOperationCheckSummary[];
  readonly mcpToolNames: readonly string[];
  readonly catalogCounts: {
    readonly partCatalogs: number;
    readonly profileCatalogs: number;
    readonly sheetBendTables: number;
    readonly dfmRulePacks: number;
  };
  readonly previewBrepValid: boolean | null;
  readonly disposerCleanedUp: boolean;
  readonly errors: readonly string[];
}

export interface CommunityRegistryManifest {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly category: string;
  readonly license: string;
  readonly sdkRange: string;
  readonly runtime: 'esm';
  readonly entryUrl: string;
  readonly sha384: string;
  readonly bundleBytes: number;
  readonly permissions: readonly string[];
  readonly operations: readonly string[];
  readonly mcpTools: readonly string[];
  readonly verified: false;
  readonly trust: 'community';
}

export interface PluginVerifyReport {
  readonly ok: boolean;
  readonly dir: string;
  readonly pluginId: string | null;
  readonly version: string | null;
  readonly entryPath: string | null;
  readonly bundleBytes: number;
  readonly sha384: string | null;
  /** Explicitly marks static scanning as heuristic lint (never a trust boundary). */
  readonly staticScanMode: typeof PLUGIN_STATIC_SCAN_MODE;
  /** Human-readable honesty notice clarifying runtime isolation is the real security boundary. */
  readonly staticScanNotice: string;
  readonly securityIssues: readonly PluginSecurityIssue[];
  readonly runtimeChecks: PluginRuntimeCheckReport | null;
  readonly errors: readonly string[];
  readonly manifestOutPath: string | null;
  readonly communityManifest: CommunityRegistryManifest | null;
}

export interface PluginDevOptions {
  readonly dir?: string;
  readonly port?: number;
  readonly host?: string;
}

export interface PluginDevServerHandle {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly pluginUrl: string;
  readonly manifestUrl: string;
  readonly studioDevUrl: string;
  readonly close: () => Promise<void>;
}

// ── Internal Helpers ──

function slugifyPluginId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned || !PLUGIN_ID_RE.test(cleaned)) {
    throw new RangeError(
      `Invalid plugin name "${raw}". Use 2–64 lowercase letters, digits, '.', '_', or '-'.`,
    );
  }
  return cleaned;
}

function toDisplayName(slug: string): string {
  return slug
    .split(/[-_.]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function toOperationKind(slug: string): string {
  return `plugin-${slug.replace(/[^a-z0-9]+/g, '-')}`;
}

function toMcpToolName(slug: string): string {
  const body = slug.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return `add_${body || 'custom_part'}`.slice(0, 64);
}

/** Strip JS/TS comments while preserving string literals so security scan avoids comment noise. */
function stripCommentsPreservingStrings(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : '';
    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        out += c;
        if (c === '\\' && i + 1 < n) {
          i++;
          out += source[i];
        } else if (c === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function validatePluginPermissions(permissions: readonly string[]): readonly string[] {
  const errors: string[] = [];
  const allowedStatic = new Set([
    'brep:read',
    'brep:write',
    'catalog:read',
    'dfm:evaluate',
    'drawing:template',
  ]);
  for (const perm of permissions) {
    if (allowedStatic.has(perm)) continue;
    if (perm.startsWith('catalog:fetch:')) {
      const target = perm.slice('catalog:fetch:'.length);
      if (target.includes('*')) {
        errors.push(`Permission "${perm}" must use an exact HTTPS domain (wildcards are forbidden)`);
        continue;
      }
      let parsed: URL;
      try {
        parsed = new URL(target.startsWith('https://') ? target : `https://${target}`);
      } catch {
        errors.push(`Permission "${perm}" is not a valid HTTPS domain`);
        continue;
      }
      if (parsed.protocol !== 'https:') {
        errors.push(`Permission "${perm}" must use https://`);
        continue;
      }
      const host = parsed.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host.endsWith('.local') ||
        host.endsWith('.localhost') ||
        IPV4_RE.test(host) ||
        host.includes(':') ||
        !HOSTNAME_RE.test(host)
      ) {
        errors.push(`Permission "${perm}" must target a public domain (got "${host}")`);
      }
      continue;
    }
    errors.push(`Unsupported plugin permission "${perm}"`);
  }
  return errors;
}

/**
 * Heuristic static lint scanner for CAD plugin JS/TS/ESM bundles (#3601).
 *
 * NOTE: Regex matching is an early heuristic lint signal only — it is NOT a security boundary.
 * Runtime isolation (dedicated Web Worker / hardened child process + capability bridge) enforces
 * actual permission boundaries.
 */
export function scanPluginSourceSecurity(
  source: string,
  permissions: readonly string[] = [],
): readonly PluginSecurityIssue[] {
  const cleaned = stripCommentsPreservingStrings(source);
  const issues: PluginSecurityIssue[] = [];

  for (const rule of STATIC_FORBIDDEN_RULES) {
    if (rule.pattern.test(cleaned)) {
      issues.push({ code: rule.code, message: rule.message });
    }
  }

  const hasDeclaredFetch = permissions.some((p) => p.startsWith('catalog:fetch:'));
  if (!hasDeclaredFetch && (/\bfetch\s*\(/.test(cleaned) || /\.\s*fetch\s*\(/.test(cleaned))) {
    issues.push({
      code: 'UNDECLARED_FETCH',
      message:
        '[heuristic lint] Network `fetch()` requires an explicit exact-domain `catalog:fetch:https://<domain>` permission in barocss-plugin.json',
    });
  }

  return issues;
}

const ALLOWED_PLUGIN_DEV_STUDIO_ORIGINS: ReadonlySet<string> = new Set([
  'https://cad.barocss.com',
]);

function isInsideRoot(rootReal: string, candidateReal: string): boolean {
  const rel = relative(rootReal, candidateReal);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function isAllowedPluginDevOrigin(originHeader: string | undefined): boolean {
  if (originHeader === undefined) return true;
  const trimmed = originHeader.trim();
  if (!trimmed) return false;
  if (ALLOWED_PLUGIN_DEV_STUDIO_ORIGINS.has(trimmed)) return true;
  return isAllowedLoopbackOriginHeader(trimmed);
}

function readPluginManifest(pluginDir: string): {
  readonly manifest: PluginManifestFile | null;
  readonly errors: string[];
} {
  const errors: string[] = [];
  if (!existsSync(pluginDir)) {
    return { manifest: null, errors: [`Missing plugin directory: ${pluginDir}`] };
  }
  const dirReal = realpathSync(pluginDir);
  const manifestPath = join(dirReal, 'barocss-plugin.json');
  let manifestPresent = false;
  try {
    lstatSync(manifestPath);
    manifestPresent = true;
  } catch {
    manifestPresent = false;
  }
  if (!manifestPresent) {
    return { manifest: null, errors: [`Missing barocss-plugin.json in ${pluginDir}`] };
  }
  let manifestReal: string;
  try {
    manifestReal = realpathSync(manifestPath);
  } catch {
    return {
      manifest: null,
      errors: [`PLUGIN_ENTRY_OUT_OF_BOUNDS: barocss-plugin.json could not be resolved safely inside ${dirReal}`],
    };
  }
  if (!isInsideRoot(dirReal, manifestReal) || !statSync(manifestReal).isFile()) {
    return {
      manifest: null,
      errors: [`PLUGIN_ENTRY_OUT_OF_BOUNDS: barocss-plugin.json escapes plugin directory ${dirReal}`],
    };
  }
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(manifestReal, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    return {
      manifest: null,
      errors: [`Invalid JSON in barocss-plugin.json: ${err instanceof Error ? err.message : String(err)}`],
    };
  }

  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || !PLUGIN_ID_RE.test(id)) {
    errors.push(`manifest.id must match ${PLUGIN_ID_RE.source}, got "${String(raw.id ?? '')}"`);
  }
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) {
    errors.push('manifest.name must be a non-empty string');
  }
  const version = typeof raw.version === 'string' ? raw.version.trim() : '';
  if (!version || !SEMVER_RE.test(version)) {
    errors.push(`manifest.version must be valid SemVer, got "${String(raw.version ?? '')}"`);
  }
  if (raw.spiVersion !== 2) {
    errors.push(`manifest.spiVersion must be 2, got ${String(raw.spiVersion)}`);
  }

  let license = typeof raw.license === 'string' ? raw.license.trim() : '';
  if (!license) {
    const pkgPath = join(dirReal, 'package.json');
    if (existsSync(pkgPath)) {
      try {
        const pkgReal = realpathSync(pkgPath);
        if (isInsideRoot(dirReal, pkgReal) && statSync(pkgReal).isFile()) {
          const pkg = JSON.parse(readFileSync(pkgReal, 'utf8')) as { license?: unknown };
          if (typeof pkg.license === 'string') license = pkg.license.trim();
        }
      } catch {
        // ignore invalid package.json here
      }
    }
  }
  if (!license || !PLUGIN_ALLOWED_LICENSES.has(license)) {
    errors.push(
      `manifest.license must be an allowed OSI license (${Array.from(PLUGIN_ALLOWED_LICENSES).join(', ')}), got "${license}"`,
    );
  }

  const category = typeof raw.category === 'string' ? raw.category.trim() : 'features';
  if (!PLUGIN_ALLOWED_CATEGORIES.has(category)) {
    errors.push(
      `manifest.category must be one of [${Array.from(PLUGIN_ALLOWED_CATEGORIES).join(', ')}], got "${category}"`,
    );
  }

  const permissions = Array.isArray(raw.permissions)
    ? raw.permissions.filter((p): p is string => typeof p === 'string')
    : [];
  errors.push(...validatePluginPermissions(permissions));

  return {
    manifest: {
      spiVersion: 2,
      id,
      name,
      version,
      sdkRange: typeof raw.sdkRange === 'string' ? raw.sdkRange : '^0.3.1',
      category,
      license,
      description: typeof raw.description === 'string' ? raw.description : '',
      author: typeof raw.author === 'string' ? raw.author : undefined,
      repo: typeof raw.repo === 'string' ? raw.repo : undefined,
      entry: typeof raw.entry === 'string' ? raw.entry : undefined,
      permissions,
    },
    errors,
  };
}

function resolvePluginEntryPath(pluginDir: string, manifestEntry?: string): string | null {
  if (!existsSync(pluginDir)) return null;
  const dirReal = realpathSync(pluginDir);
  const candidates: string[] = [];

  if (typeof manifestEntry === 'string' && manifestEntry.trim()) {
    const rawEntry = manifestEntry.trim();
    const entryCandidate = resolve(dirReal, rawEntry);
    if (!isInsideRoot(dirReal, entryCandidate)) {
      throw new RangeError(
        `PLUGIN_ENTRY_OUT_OF_BOUNDS: Plugin manifest entry "${rawEntry}" escapes plugin directory "${dirReal}".`,
      );
    }
    candidates.push(entryCandidate);
  }

  candidates.push(
    join(dirReal, 'dist', 'plugin.mjs'),
    join(dirReal, 'src', 'index.mjs'),
    join(dirReal, 'src', 'index.ts'),
    join(dirReal, 'index.mjs'),
    join(dirReal, 'index.js'),
  );

  for (const candidate of candidates) {
    let present = false;
    try {
      lstatSync(candidate);
      present = true;
    } catch {
      present = false;
    }
    if (!present) continue;

    let candidateReal: string;
    try {
      candidateReal = realpathSync(candidate);
    } catch {
      throw new RangeError(
        `PLUGIN_ENTRY_OUT_OF_BOUNDS: Plugin entry "${candidate}" could not be resolved inside "${dirReal}".`,
      );
    }
    if (!isInsideRoot(dirReal, candidateReal)) {
      throw new RangeError(
        `PLUGIN_ENTRY_OUT_OF_BOUNDS: Plugin entry "${candidate}" resolves outside plugin directory "${dirReal}".`,
      );
    }
    if (statSync(candidateReal).isFile()) {
      return candidateReal;
    }
  }
  return null;
}

async function buildPluginBundleCode(entryPath: string): Promise<{
  readonly code: string;
  readonly bytes: Buffer;
  readonly sha384: string;
}> {
  const ext = extname(entryPath).toLowerCase();
  let code: string;

  if (ext === '.ts' || ext === '.mts') {
    // Prefer esbuild when available (dev / repo environments); otherwise fall back to Node 22 stripTypeScriptTypes
    // so packed `@barocss/cad-cli` tarballs keep zero hard runtime `esbuild` dependency.
    let bundled: string | null = null;
    try {
      const esbuildMod = (await import('esbuild')) as {
        build?: (opts: Record<string, unknown>) => Promise<{
          outputFiles?: Array<{ text: string }>;
        }>;
      };
      if (typeof esbuildMod.build === 'function') {
        const res = await esbuildMod.build({
          entryPoints: [entryPath],
          bundle: true,
          write: false,
          format: 'esm',
          platform: 'neutral',
          target: 'es2022',
          external: ['@barocss/cad', '@barocss/cad/*'],
          logLevel: 'silent',
        });
        bundled = res.outputFiles?.[0]?.text ?? null;
      }
    } catch {
      bundled = null;
    }

    if (bundled !== null) {
      code = bundled;
    } else {
      const rawTs = readFileSync(entryPath, 'utf8');
      const nodeModule = (await import('node:module')) as {
        stripTypeScriptTypes?: (src: string, opts?: Record<string, unknown>) => string;
      };
      if (typeof nodeModule.stripTypeScriptTypes === 'function') {
        code = nodeModule.stripTypeScriptTypes(rawTs, { mode: 'strip' });
      } else {
        code = rawTs;
      }
    }
  } else {
    code = readFileSync(entryPath, 'utf8');
  }

  const bytes = Buffer.from(code, 'utf8');
  const sha384 = `sha384-${createHash('sha384').update(bytes).digest('base64')}`;
  return { code, bytes, sha384 };
}

function resolveCadPackagePaths(pluginDir: string): {
  readonly cadMainUrl: string;
  readonly cadPluginUrl: string;
  readonly cadSpiUrl: string;
} {
  // 1. Check built workspace dist/ walking up from CLI root, module location, pluginDir, and process.cwd()
  const roots = [
    ...(process.env.BAROCSS_CAD_CLI_ROOT ? [process.env.BAROCSS_CAD_CLI_ROOT] : []),
    dirname(fileURLToPath(import.meta.url)),
    process.cwd(),
    pluginDir,
  ];
  for (const start of roots) {
    let cur = resolve(start);
    for (let depth = 0; depth < 6; depth++) {
      const wsMain = join(cur, 'packages', 'barocss-cad', 'dist', 'index.js');
      const wsPlugin = join(cur, 'packages', 'barocss-cad', 'dist', 'plugin', 'index.js');
      const wsSpi = join(cur, 'packages', 'barocss-cad', 'dist', 'spi', 'index.js');
      if (existsSync(wsMain) && existsSync(wsPlugin)) {
        return {
          cadMainUrl: pathToFileURL(wsMain).href,
          cadPluginUrl: pathToFileURL(wsPlugin).href,
          cadSpiUrl: pathToFileURL(existsSync(wsSpi) ? wsSpi : wsPlugin).href,
        };
      }
      const nmMain = join(cur, 'node_modules', '@barocss', 'cad', 'dist', 'index.js');
      const nmPlugin = join(cur, 'node_modules', '@barocss', 'cad', 'dist', 'plugin', 'index.js');
      const nmSpi = join(cur, 'node_modules', '@barocss', 'cad', 'dist', 'spi', 'index.js');
      if (existsSync(nmMain) && existsSync(nmPlugin)) {
        return {
          cadMainUrl: pathToFileURL(nmMain).href,
          cadPluginUrl: pathToFileURL(nmPlugin).href,
          cadSpiUrl: pathToFileURL(existsSync(nmSpi) ? nmSpi : nmPlugin).href,
        };
      }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  // 2. Fallback to Node module resolution from CLI module, pluginDir, or cwd
  const resolvers = [
    createRequire(import.meta.url),
    createRequire(join(resolve(pluginDir), 'package.json')),
    createRequire(join(process.cwd(), 'package.json')),
  ];
  for (const req of resolvers) {
    try {
      const pkgJsonPath = req.resolve('@barocss/cad/package.json');
      const pkgRoot = dirname(pkgJsonPath);
      const distMain = join(pkgRoot, 'dist', 'index.js');
      const distPlugin = join(pkgRoot, 'dist', 'plugin', 'index.js');
      const distSpi = join(pkgRoot, 'dist', 'spi', 'index.js');
      if (existsSync(distMain) && existsSync(distPlugin)) {
        return {
          cadMainUrl: pathToFileURL(distMain).href,
          cadPluginUrl: pathToFileURL(distPlugin).href,
          cadSpiUrl: pathToFileURL(existsSync(distSpi) ? distSpi : distPlugin).href,
        };
      }
      const resolvedPlugin = req.resolve('@barocss/cad/plugin');
      let resolvedSpi = resolvedPlugin;
      try {
        resolvedSpi = req.resolve('@barocss/cad/spi');
      } catch {
        // fallback to plugin surface
      }
      return {
        cadMainUrl: pathToFileURL(req.resolve('@barocss/cad')).href,
        cadPluginUrl: pathToFileURL(resolvedPlugin).href,
        cadSpiUrl: pathToFileURL(resolvedSpi).href,
      };
    } catch {
      // try next resolver
    }
  }
  throw new Error('Could not resolve @barocss/cad and @barocss/cad/plugin for isolated plugin verification');
}

function rewriteCadImportsForSandbox(
  code: string,
  cadMainUrl: string,
  cadPluginUrl: string,
  cadSpiUrl: string,
): string {
  return code
    .replace(/from\s+['"]@barocss\/cad\/spi['"]/g, `from ${JSON.stringify(cadSpiUrl)}`)
    .replace(/from\s+['"]@barocss\/cad\/plugin['"]/g, `from ${JSON.stringify(cadPluginUrl)}`)
    .replace(/from\s+['"]@barocss\/cad['"]/g, `from ${JSON.stringify(cadMainUrl)}`);
}

function executePluginInIsolatedChild(
  bundleCode: string,
  expectedManifestId: string,
  pluginDir: string,
  timeoutMs: number,
  permissions: readonly string[] = [],
): PluginRuntimeCheckReport {
  const tempDir = mkdtempSync(join(tmpdir(), 'barocss-plugin-verify-'));
  try {
    const { cadMainUrl, cadPluginUrl, cadSpiUrl } = resolveCadPackagePaths(pluginDir);
    const sandboxPluginPath = join(tempDir, 'plugin.mjs');
    const runnerPath = join(tempDir, 'runner.mjs');
    const allowedFetchOrigins = extractAllowedFetchOrigins(permissions);
    const hardeningPrelude = createWorkerRealmHardeningPrelude({
      pluginId: expectedManifestId,
      allowedFetchOrigins,
      shadowNodeProcess: true,
    });

    writeFileSync(
      sandboxPluginPath,
      rewriteCadImportsForSandbox(bundleCode, cadMainUrl, cadPluginUrl, cadSpiUrl),
      { encoding: 'utf8', mode: 0o600, flag: 'wx' },
    );

    const runnerSource = `
import { checkBrep, evaluateCadPart, outputOf } from ${JSON.stringify(cadMainUrl)};
import { CadPluginRegistry, PartOperationRegistry } from ${JSON.stringify(cadPluginUrl)};

const __writeOut = process.stdout.write.bind(process.stdout);

// Runtime realm hardening runs BEFORE dynamically importing untrusted plugin code (#3601),
// blocking network/storage/host globals even if static regex lint was bypassed.
${hardeningPrelude}

const report = {
  ok: false,
  spiVersion: null,
  manifestId: null,
  operations: [],
  mcpToolNames: [],
  catalogCounts: {
    partCatalogs: 0,
    profileCatalogs: 0,
    sheetBendTables: 0,
    dfmRulePacks: 0,
  },
  previewBrepValid: null,
  disposerCleanedUp: false,
  errors: [],
};

try {
  const pluginMod = await import(${JSON.stringify(pathToFileURL(sandboxPluginPath).href)});
  const plugin = pluginMod.default ?? pluginMod.plugin;
  if (!plugin || typeof plugin !== 'object' || typeof plugin.register !== 'function') {
    throw new Error('Plugin module must export a DefinedCadPlugin as default or named \`plugin\`');
  }

  report.spiVersion = plugin.manifest?.spiVersion ?? null;
  report.manifestId = plugin.manifest?.id ?? null;

  if (report.spiVersion !== 2) {
    report.errors.push(\`Expected manifest.spiVersion === 2, got \${String(report.spiVersion)}\`);
  }
  if (report.manifestId !== ${JSON.stringify(expectedManifestId)}) {
    report.errors.push(\`Runtime manifest.id ("\${String(report.manifestId)}") does not match barocss-plugin.json ("${expectedManifestId}")\`);
  }

  const dispose = plugin.register();
  try {
    if (!CadPluginRegistry.has(plugin.manifest.id)) {
      report.errors.push('CadPluginRegistry.has(id) returned false after register()');
    }

    const mcpSchemas = typeof plugin.toMcpToolSchemas === 'function' ? plugin.toMcpToolSchemas() : [];
    report.mcpToolNames = mcpSchemas.map((s) => s.name);

    for (const op of plugin.operations ?? []) {
      const validated = plugin.validateParams(op.kind, {});
      if (!validated.ok) {
        report.errors.push(\`Operation "\${op.kind}" default params failed validation: \${validated.errors.join('; ')}\`);
        continue;
      }
      const snap = evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [{ ...validated.values, id: 'verify_op', kind: op.kind }],
      });
      const out = outputOf(snap, 'verify_op');
      if (!out || !out.brep) {
        report.errors.push(\`Operation "\${op.kind}" did not produce a B-Rep solid\`);
        continue;
      }
      const check = checkBrep(out.brep, { strict: true });
      const isValid = Boolean(check.valid ?? check.ok);
      report.operations.push({
        kind: op.kind,
        brepValid: isValid,
        faceCount: out.brep.faces.length,
        edgeCount: out.brep.edges.length,
      });
      if (!isValid) {
        report.errors.push(\`Operation "\${op.kind}" produced invalid B-Rep: \${JSON.stringify(check.errors ?? check.issues ?? [])}\`);
      }
    }

    report.catalogCounts = {
      partCatalogs: (plugin.partCatalogs ?? []).length,
      profileCatalogs: (plugin.profileCatalogs ?? []).length,
      sheetBendTables: (plugin.sheetBendTables ?? []).length,
      dfmRulePacks: (plugin.dfmRulePacks ?? []).length,
    };

    for (const prof of plugin.profileCatalogs ?? []) {
      const items = await prof.listProfiles();
      if (!Array.isArray(items) || items.length === 0) {
        report.errors.push(\`ProfileCatalogProvider "\${prof.id}" returned empty listProfiles()\`);
      }
    }
    for (const bend of plugin.sheetBendTables ?? []) {
      const res = await bend.lookupBendAllowance({
        material: bend.materials?.[0] ?? 'AL5052',
        thicknessMm: 2,
        innerRadiusMm: 2,
        bendAngleDeg: 90,
      });
      if (res && !(res.kFactor > 0 && res.kFactor < 1)) {
        report.errors.push(\`SheetBendTableProvider "\${bend.id}" returned invalid kFactor \${res.kFactor}\`);
      }
    }

    if (typeof pluginMod.createPreviewBrep === 'function') {
      const previewBrep = await pluginMod.createPreviewBrep();
      const previewCheck = checkBrep(previewBrep, { strict: true });
      const previewValid = Boolean(previewCheck.valid ?? previewCheck.ok);
      report.previewBrepValid = previewValid;
      if (!previewValid) {
        report.errors.push(\`createPreviewBrep() failed strict checkBrep: \${JSON.stringify(previewCheck.errors ?? previewCheck.issues ?? [])}\`);
      }
    }
  } finally {
    dispose();
  }

  const stillRegistered =
    CadPluginRegistry.has(plugin.manifest.id) ||
    (plugin.operations ?? []).some((op) => PartOperationRegistry.has(op.kind));
  report.disposerCleanedUp = !stillRegistered;
  if (stillRegistered) {
    report.errors.push('Plugin disposer did not cleanly unregister plugin and operations');
  }

  report.ok = report.errors.length === 0;
} catch (err) {
  report.errors.push(err instanceof Error ? err.message : String(err));
  report.ok = false;
}

__writeOut(JSON.stringify(report));
`;

    writeFileSync(runnerPath, runnerSource, { encoding: 'utf8', mode: 0o600, flag: 'wx' });

    // Strictly isolated child process: empty env (`env: {}`) and bounded timeout (`5s`).
    const res = spawnSync(process.execPath, ['--no-warnings', runnerPath], {
      cwd: tempDir,
      env: {},
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'utf8',
    });

    if (res.error) {
      return {
        ok: false,
        spiVersion: null,
        manifestId: null,
        operations: [],
        mcpToolNames: [],
        catalogCounts: { partCatalogs: 0, profileCatalogs: 0, sheetBendTables: 0, dfmRulePacks: 0 },
        previewBrepValid: null,
        disposerCleanedUp: false,
        errors: [`Isolated execution failed: ${res.error.message}`],
      };
    }

    const stdout = (res.stdout ?? '').trim();
    if (!stdout) {
      return {
        ok: false,
        spiVersion: null,
        manifestId: null,
        operations: [],
        mcpToolNames: [],
        catalogCounts: { partCatalogs: 0, profileCatalogs: 0, sheetBendTables: 0, dfmRulePacks: 0 },
        previewBrepValid: null,
        disposerCleanedUp: false,
        errors: [
          `Isolated plugin process exited with status ${String(res.status)}: ${(res.stderr ?? '').trim() || 'no output'}`,
        ],
      };
    }

    return JSON.parse(stdout) as PluginRuntimeCheckReport;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

// ── 1. initCadPlugin (`barocss-cad plugin init <name>`) ──

export function initCadPlugin(options: PluginInitOptions): PluginInitReport {
  const pluginId = slugifyPluginId(options.name);
  const pluginName = toDisplayName(pluginId);
  const category = options.category?.trim() || 'features';
  if (!PLUGIN_ALLOWED_CATEGORIES.has(category)) {
    throw new RangeError(
      `Unsupported category "${category}". Allowed: ${Array.from(PLUGIN_ALLOWED_CATEGORIES).join(', ')}.`,
    );
  }
  const targetDir = resolve(options.targetDir ?? pluginId);
  if (existsSync(targetDir) && !options.force) {
    throw new RangeError(
      `Target directory already exists: ${targetDir} (pass --force to overwrite files)`,
    );
  }

  const opKind = toOperationKind(pluginId);
  const mcpToolName = toMcpToolName(pluginId);

  const pkgJson = {
    name: `barocss-plugin-${pluginId}`,
    version: '0.1.0',
    private: false,
    type: 'module',
    license: 'MIT',
    description: `${pluginName} — BaroCSS CAD plugin (SPI v2)`,
    keywords: ['barocss-cad-plugin', 'cad', 'parametric', category],
    exports: {
      '.': './dist/plugin.mjs',
    },
    scripts: {
      build: 'esbuild src/index.ts --bundle --format=esm --platform=neutral --target=es2022 --external:@barocss/cad --external:@barocss/cad/* --outfile=dist/plugin.mjs',
      verify: 'barocss-cad plugin verify .',
      dev: 'barocss-cad plugin dev . --port 4173',
      test: 'node --test test/plugin.test.mjs',
    },
    peerDependencies: {
      '@barocss/cad': '^0.3.1',
    },
    devDependencies: {
      '@barocss/cad': '^0.3.1',
      '@barocss/cad-cli': '^0.3.1',
      esbuild: '^0.25.0',
    },
  };

  const manifestJson: PluginManifestFile = {
    spiVersion: 2,
    id: pluginId,
    name: pluginName,
    version: '0.1.0',
    sdkRange: '^0.3.1',
    category,
    license: 'MIT',
    description: `Parametric ${pluginName} plugin built with @barocss/cad/plugin v2`,
    entry: 'src/index.ts',
    permissions: ['brep:read', 'brep:write'],
  };

  const pluginSource = `import {
  brepFromPrismatic,
  defineCadPlugin,
  prismaticFromProfile,
} from '@barocss/cad/plugin';

function buildParametricBlock(width: number, depth: number, height: number, tag: string) {
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0], end: [width, 0] },
      { kind: 'line', start: [width, 0], end: [width, depth] },
      { kind: 'line', start: [width, depth], end: [0, depth] },
      { kind: 'line', start: [0, depth], end: [0, 0] },
    ],
    height,
    tag,
  });
  return brepFromPrismatic(prism);
}

export const plugin = defineCadPlugin({
  manifest: {
    spiVersion: 2,
    id: ${JSON.stringify(pluginId)},
    name: ${JSON.stringify(pluginName)},
    version: '0.1.0',
    sdkRange: '^0.3.1',
    description: ${JSON.stringify(manifestJson.description)},
    license: 'MIT',
    permissions: ['brep:read', 'brep:write'],
  },
  operations: [
    {
      kind: ${JSON.stringify(opKind)},
      ui: {
        label: ${JSON.stringify(pluginName)},
        ribbonTab: 'Plugins',
        ribbonGroup: 'Custom',
      },
      mcp: {
        toolName: ${JSON.stringify(mcpToolName)},
        description: ${JSON.stringify(`Insert a parametric ${pluginName} solid`)},
      },
      params: {
        width: {
          kind: 'length',
          label: 'Width',
          defaultMm: 40,
          minMm: 5,
          maxMm: 500,
          gizmo: { kind: 'linear', axis: 'x', anchor: 'origin' },
        },
        depth: {
          kind: 'length',
          label: 'Depth',
          defaultMm: 28,
          minMm: 5,
          maxMm: 500,
          gizmo: { kind: 'linear', axis: 'y', anchor: 'origin' },
        },
        height: {
          kind: 'length',
          label: 'Height',
          defaultMm: 16,
          minMm: 2,
          maxMm: 300,
          gizmo: { kind: 'linear', axis: 'z', anchor: 'origin' },
        },
      },
      handler: (feature, ctx) => {
        const w = ctx.dim(feature.width ?? 40, 'width', true);
        const d = ctx.dim(feature.depth ?? 28, 'depth', true);
        const h = ctx.dim(feature.height ?? 16, 'height', true);
        return () => ({ kind: 'solid', brep: buildParametricBlock(w, d, h, ctx.at) });
      },
    },
  ],
});

/** Deterministic 3D preview B-Rep used by the marketplace thumbnail renderer. */
export function createPreviewBrep() {
  return buildParametricBlock(40, 28, 16, 'preview');
}

export default plugin;
`;

  const testSource = `import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, outputOf } from '@barocss/cad';
import plugin, { createPreviewBrep } from '../dist/plugin.mjs';

test('${pluginId} registers, builds a strict B-Rep solid, exposes MCP schema, and disposes cleanly', () => {
  const dispose = plugin.register();
  try {
    const mcp = plugin.toMcpToolSchemas();
    assert.equal(mcp.length, 1);
    assert.equal(mcp[0].name, ${JSON.stringify(mcpToolName)});

    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [{ id: 'p1', kind: ${JSON.stringify(opKind)}, width: 48, depth: 32, height: 18 }],
    });
    const out = outputOf(snap, 'p1');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(checkBrep(createPreviewBrep(), { strict: true }).valid, true);
  } finally {
    dispose();
  }
});
`;

  const workflowYml = `name: Verify BaroCSS CAD Plugin

on:
  push:
    branches: [main]
  pull_request:

jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm install
      - run: npm run build
      - run: npx barocss-cad plugin verify . --json
`;

  const readmeMd = `# ${pluginName}

Standalone BaroCSS CAD Plugin (\`@barocss/cad/plugin\` v2).

## Local Development (Zero-Clone)

\`\`\`bash
npm install
npx barocss-cad plugin dev . --port 4173
\`\`\`

Then open the printed URL directly in **BaroCSS CAD Studio**:
\`https://cad.barocss.com/?devPlugin=http://127.0.0.1:4173/plugin.mjs\`

## Verification & Marketplace Submission

\`\`\`bash
npm run build
npx barocss-cad plugin verify . --manifest-out ${pluginId}.json
\`\`\`

Submit your published HTTPS ESM URL & \`sha384\` hash via the **Submit Plugin** form on
[barocss/cad-plugins](https://github.com/barocss/cad-plugins).
`;

  const filesToWrite: ReadonlyArray<readonly [string, string]> = [
    ['package.json', `${JSON.stringify(pkgJson, null, 2)}\n`],
    ['barocss-plugin.json', `${JSON.stringify(manifestJson, null, 2)}\n`],
    ['src/index.ts', pluginSource],
    ['test/plugin.test.mjs', testSource],
    ['.github/workflows/verify.yml', workflowYml],
    ['README.md', readmeMd],
  ];

  const createdFiles: string[] = [];
  for (const [rel, content] of filesToWrite) {
    const abs = join(targetDir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeAtomicBytes(abs, content);
    createdFiles.push(rel);
  }

  return {
    ok: true,
    pluginId,
    pluginName,
    targetDir,
    files: createdFiles,
  };
}

// ── 2. verifyCadPlugin (`barocss-cad plugin verify [dir]`) ──

export async function verifyCadPlugin(options: PluginVerifyOptions = {}): Promise<PluginVerifyReport> {
  const dir = resolve(options.dir ?? '.');
  const timeoutMs = options.timeoutMs ?? PLUGIN_EXEC_TIMEOUT_MS;
  const { manifest, errors } = readPluginManifest(dir);

  let entryPath: string | null = null;
  try {
    entryPath = resolvePluginEntryPath(dir, manifest?.entry);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }
  if (!entryPath && !errors.some((e) => e.includes('PLUGIN_ENTRY_OUT_OF_BOUNDS'))) {
    errors.push(
      `Could not locate plugin entry file in ${dir} (checked manifest.entry, dist/plugin.mjs, src/index.mjs, src/index.ts)`,
    );
  }

  if (!manifest || !entryPath) {
    return {
      ok: false,
      dir,
      pluginId: manifest?.id ?? null,
      version: manifest?.version ?? null,
      entryPath,
      bundleBytes: 0,
      sha384: null,
      staticScanMode: PLUGIN_STATIC_SCAN_MODE,
      staticScanNotice: PLUGIN_STATIC_SCAN_DISCLAIMER,
      securityIssues: [],
      runtimeChecks: null,
      errors,
      manifestOutPath: null,
      communityManifest: null,
    };
  }

  const { code, bytes, sha384 } = await buildPluginBundleCode(entryPath);
  const bundleBytes = bytes.byteLength;
  if (bundleBytes > PLUGIN_MAX_BUNDLE_BYTES) {
    errors.push(
      `Bundle size ${bundleBytes} bytes exceeds maximum allowed ${PLUGIN_MAX_BUNDLE_BYTES} bytes (250 KB)`,
    );
  }

  const securityIssues = scanPluginSourceSecurity(code, manifest.permissions ?? []);
  for (const issue of securityIssues) {
    errors.push(`[${issue.code}] ${issue.message}`);
  }

  let runtimeChecks: PluginRuntimeCheckReport | null = null;
  if (securityIssues.length === 0) {
    runtimeChecks = executePluginInIsolatedChild(
      code,
      manifest.id,
      dir,
      timeoutMs,
      manifest.permissions ?? [],
    );
    if (!runtimeChecks.ok) {
      errors.push(...runtimeChecks.errors);
    }
  }

  const ok = errors.length === 0;
  let communityManifest: CommunityRegistryManifest | null = null;
  let manifestOutPath: string | null = null;

  if (ok && runtimeChecks) {
    communityManifest = {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description ?? '',
      category: manifest.category ?? 'features',
      license: manifest.license ?? 'MIT',
      sdkRange: manifest.sdkRange ?? '^0.3.1',
      runtime: 'esm',
      entryUrl:
        options.entryUrl ??
        `https://cdn.jsdelivr.net/npm/barocss-plugin-${manifest.id}@${manifest.version}/dist/plugin.mjs`,
      sha384,
      bundleBytes,
      permissions: [...(manifest.permissions ?? [])],
      operations: runtimeChecks.operations.map((o) => o.kind),
      mcpTools: [...runtimeChecks.mcpToolNames],
      verified: false,
      trust: 'community',
    };

    if (options.manifestOut) {
      manifestOutPath = writeAtomicBytes(
        resolve(options.manifestOut),
        `${JSON.stringify(communityManifest, null, 2)}\n`,
      ).path;
    }
  }

  return {
    ok,
    dir,
    pluginId: manifest.id,
    version: manifest.version,
    entryPath,
    bundleBytes,
    sha384,
    staticScanMode: PLUGIN_STATIC_SCAN_MODE,
    staticScanNotice: PLUGIN_STATIC_SCAN_DISCLAIMER,
    securityIssues,
    runtimeChecks,
    errors,
    manifestOutPath,
    communityManifest,
  };
}

// ── 3. startPluginDevServer (`barocss-cad plugin dev [dir] [--port 4173]`) ──

export async function startPluginDevServer(
  options: PluginDevOptions = {},
): Promise<PluginDevServerHandle> {
  const dir = resolve(options.dir ?? '.');
  const host = options.host ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new RangeError(
      `plugin dev server must bind strictly to loopback (127.0.0.1 / localhost / ::1), got "${host}"`,
    );
  }
  const requestedPort = options.port ?? 4173;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new RangeError(`Invalid --port "${String(requestedPort)}" (expected integer 0..65535)`);
  }

  const { manifest, errors } = readPluginManifest(dir);
  if (!manifest || errors.length > 0) {
    throw new RangeError(`Cannot start plugin dev server: ${errors.join('; ')}`);
  }
  const entryPath = resolvePluginEntryPath(dir, manifest.entry);
  if (!entryPath) {
    throw new RangeError(`Cannot start plugin dev server: no entry file found in ${dir}`);
  }

  let baseUrl = '';

  const applyCors = (res: ServerResponse, origin: string | undefined): void => {
    res.setHeader('Vary', 'Origin');
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Cache-Control', 'no-store');
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (!isAllowedLoopbackHostHeader(req.headers.host)) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          ok: false,
          code: 'FORBIDDEN_HOST',
          error: 'Plugin dev server accepts loopback Host headers only.',
        }),
      );
      return;
    }

    const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : undefined;
    if (rawOrigin !== undefined && !isAllowedPluginDevOrigin(rawOrigin)) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          ok: false,
          code: 'FORBIDDEN_ORIGIN',
          error: 'Plugin dev server accepts loopback or https://cad.barocss.com Origin headers only.',
        }),
      );
      return;
    }

    applyCors(res, rawOrigin);
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/plugin.mjs') {
      let freshEntry: string;
      try {
        freshEntry = resolvePluginEntryPath(dir, readPluginManifest(dir).manifest?.entry) ?? entryPath;
      } catch (err) {
        res.statusCode = 403;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            ok: false,
            code: 'PLUGIN_ENTRY_OUT_OF_BOUNDS',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        return;
      }
      void buildPluginBundleCode(freshEntry)
        .then(({ code, sha384 }) => {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
          res.setHeader('X-Barocss-Plugin-Sha384', sha384);
          res.end(code);
        })
        .catch((err) => {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        });
      return;
    }

    if (reqUrl.pathname === '/manifest.json') {
      const fresh = readPluginManifest(dir);
      let freshEntry: string;
      try {
        freshEntry = resolvePluginEntryPath(dir, fresh.manifest?.entry) ?? entryPath;
      } catch (err) {
        res.statusCode = 403;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            ok: false,
            code: 'PLUGIN_ENTRY_OUT_OF_BOUNDS',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        return;
      }
      void buildPluginBundleCode(freshEntry)
        .then(({ bytes, sha384 }) => {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify(
              {
                ...(fresh.manifest ?? manifest),
                entryUrl: `${baseUrl}/plugin.mjs`,
                sha384,
                bundleBytes: bytes.byteLength,
                devMode: true,
              },
              null,
              2,
            ),
          );
        })
        .catch((err) => {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        });
      return;
    }

    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: 'Not found. Use /plugin.mjs or /manifest.json' }));
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(requestedPort, host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  const hostDisplay = host === '::1' ? '[::1]' : host;
  baseUrl = `http://${hostDisplay}:${actualPort}`;
  const pluginUrl = `${baseUrl}/plugin.mjs`;
  const manifestUrl = `${baseUrl}/manifest.json`;
  const studioDevUrl = `https://cad.barocss.com/?devPlugin=${pluginUrl}`;

  return {
    host,
    port: actualPort,
    url: baseUrl,
    pluginUrl,
    manifestUrl,
    studioDevUrl,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => {
          if (err) rejectClose(err);
          else resolveClose();
        });
      }),
  };
}
