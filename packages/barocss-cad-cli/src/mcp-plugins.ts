/**
 * Dynamic `@barocss/cad/plugin` v2 tool discovery & execution for `@barocss/cad-cli` MCP server.
 *
 * Supports:
 * - CLI `--plugin <path-or-specifier>` (repeatable)
 * - Environment variable `BAROCSS_CAD_PLUGINS` (comma-separated paths/specifiers)
 * - Programmatic registration via `McpOptions.plugins`, `dispatcher.registerPlugin()`, or
 *   global `CadPluginRegistry`
 */
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  brepMassProperties,
  brepSurfaceArea,
  checkBrep,
  evaluateCadPart,
  outputOf,
  tessellateBrep,
  type Brep,
  type CadPartDocument,
} from '@barocss/cad';
import {
  CadPluginRegistry,
  PartOperationRegistry,
  type DefinedCadPlugin,
  type PluginJsonSchema,
  type PluginMcpToolSchema,
} from '@barocss/cad/plugin';

export interface McpPluginToolDescriptor {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: PluginJsonSchema;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly idempotentHint: boolean;
    readonly openWorldHint: false;
  };
  readonly pluginId: string;
  readonly operationKind: string;
}

export interface McpPluginSolidBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly size: readonly [number, number, number];
}

export interface McpPluginToolPayload {
  readonly ok: boolean;
  readonly pluginId: string;
  readonly operationKind: string;
  readonly toolName: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly brepValid: boolean;
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly volumeMm3: number;
  readonly surfaceAreaMm2: number;
  readonly massGrams: number;
  readonly boundingBoxMm: McpPluginSolidBounds;
  readonly diagnostics: readonly string[];
}

export interface McpPluginCallResult {
  readonly content: Array<{ readonly type: 'text'; readonly text: string }>;
  readonly structuredContent: Record<string, unknown>;
  readonly isError?: boolean;
}

const DEFAULT_DENSITY_G_CM3 = 2.7; // Aluminum 6061 default matching @barocss/cad conventions
const EMPTY_BOUNDS: McpPluginSolidBounds = Object.freeze({
  min: Object.freeze([0, 0, 0] as const),
  max: Object.freeze([0, 0, 0] as const),
  size: Object.freeze([0, 0, 0] as const),
});

/** Parse `BAROCSS_CAD_PLUGINS` env value (comma-separated paths or package specifiers). */
export function parsePluginSpecifiersFromEnv(
  envValue: string | undefined = process.env.BAROCSS_CAD_PLUGINS,
): readonly string[] {
  if (!envValue || typeof envValue !== 'string') return [];
  return envValue
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function isDefinedCadPlugin(value: unknown): value is DefinedCadPlugin {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<DefinedCadPlugin>;
  return (
    typeof candidate.register === 'function' &&
    typeof candidate.validateParams === 'function' &&
    typeof candidate.toMcpToolSchemas === 'function' &&
    typeof candidate.manifest === 'object' &&
    candidate.manifest !== null &&
    candidate.manifest.spiVersion === 2
  );
}

function resolveCadPackageUrls(baseDir: string): {
  readonly cadMainUrl: string;
  readonly cadPluginUrl: string;
} | null {
  const roots = [
    ...(process.env.BAROCSS_CAD_CLI_ROOT ? [process.env.BAROCSS_CAD_CLI_ROOT] : []),
    dirname(fileURLToPath(import.meta.url)),
    process.cwd(),
    baseDir,
  ];
  for (const start of roots) {
    let cur = resolve(start);
    for (let depth = 0; depth < 6; depth++) {
      const wsMain = join(cur, 'packages', 'barocss-cad', 'dist', 'index.js');
      const wsPlugin = join(cur, 'packages', 'barocss-cad', 'dist', 'plugin', 'index.js');
      if (existsSync(wsMain) && existsSync(wsPlugin)) {
        return {
          cadMainUrl: pathToFileURL(wsMain).href,
          cadPluginUrl: pathToFileURL(wsPlugin).href,
        };
      }
      const nmMain = join(cur, 'node_modules', '@barocss', 'cad', 'dist', 'index.js');
      const nmPlugin = join(cur, 'node_modules', '@barocss', 'cad', 'dist', 'plugin', 'index.js');
      if (existsSync(nmMain) && existsSync(nmPlugin)) {
        return {
          cadMainUrl: pathToFileURL(nmMain).href,
          cadPluginUrl: pathToFileURL(nmPlugin).href,
        };
      }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return null;
}

function isInsideRoot(rootReal: string, candidateReal: string): boolean {
  const rel = relative(rootReal, candidateReal);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function resolveEntryInDirectory(dir: string): string | null {
  const dirReal = realpathSync(dir);
  const manifestPath = join(dirReal, 'barocss-plugin.json');
  const candidates: string[] = [];

  if (existsSync(manifestPath)) {
    let manifestReal: string;
    try {
      manifestReal = realpathSync(manifestPath);
    } catch {
      throw new RangeError(`PLUGIN_ENTRY_OUT_OF_BOUNDS: Manifest "${manifestPath}" could not be resolved safely.`);
    }
    if (!isInsideRoot(dirReal, manifestReal) || !statSync(manifestReal).isFile()) {
      throw new RangeError(`PLUGIN_ENTRY_OUT_OF_BOUNDS: Manifest "${manifestPath}" escapes plugin directory "${dirReal}".`);
    }
    let parsed: { entry?: unknown } | null = null;
    try {
      parsed = JSON.parse(readFileSync(manifestReal, 'utf8')) as { entry?: unknown };
    } catch {
      // ignore invalid manifest JSON here
    }
    if (parsed && typeof parsed.entry === 'string' && parsed.entry.trim()) {
      const rawEntry = parsed.entry.trim();
      const entryCandidate = resolve(dirReal, rawEntry);
      if (!isInsideRoot(dirReal, entryCandidate)) {
        throw new RangeError(
          `PLUGIN_ENTRY_OUT_OF_BOUNDS: Plugin manifest entry "${rawEntry}" escapes plugin directory "${dirReal}".`,
        );
      }
      candidates.push(entryCandidate);
    }
  }

  candidates.push(
    join(dirReal, 'dist', 'plugin.mjs'),
    join(dirReal, 'src', 'index.mjs'),
    join(dirReal, 'src', 'index.ts'),
    join(dirReal, 'index.mjs'),
    join(dirReal, 'index.js'),
  );

  for (const candidate of candidates) {
    let entryPresent = false;
    try {
      lstatSync(candidate);
      entryPresent = true;
    } catch {
      entryPresent = false;
    }
    if (!entryPresent) continue;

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

async function importLocalPluginFile(filePath: string): Promise<Record<string, unknown>> {
  const ext = extname(filePath).toLowerCase();
  const cadUrls = resolveCadPackageUrls(dirname(filePath));
  const needsRewrite = ext === '.ts' || ext === '.mts' || cadUrls !== null;

  if (!needsRewrite) {
    return (await import(pathToFileURL(filePath).href)) as Record<string, unknown>;
  }

  let code = readFileSync(filePath, 'utf8');
  if (ext === '.ts' || ext === '.mts') {
    let bundled: string | null = null;
    try {
      const esbuildMod = (await import('esbuild')) as {
        build?: (opts: Record<string, unknown>) => Promise<{
          outputFiles?: Array<{ text: string }>;
        }>;
      };
      if (typeof esbuildMod.build === 'function') {
        const res = await esbuildMod.build({
          entryPoints: [filePath],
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
      const nodeModule = (await import('node:module')) as {
        stripTypeScriptTypes?: (src: string, opts?: Record<string, unknown>) => string;
      };
      if (typeof nodeModule.stripTypeScriptTypes === 'function') {
        code = nodeModule.stripTypeScriptTypes(code, { mode: 'strip' });
      }
    }
  }

  if (cadUrls) {
    code = code
      .replace(/from\s+['"]@barocss\/cad\/plugin['"]/g, `from ${JSON.stringify(cadUrls.cadPluginUrl)}`)
      .replace(/from\s+['"]@barocss\/cad['"]/g, `from ${JSON.stringify(cadUrls.cadMainUrl)}`);
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'barocss-mcp-plugin-'));
  try {
    const tempFile = join(tempDir, 'plugin.mjs');
    writeFileSync(tempFile, code, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return (await import(`${pathToFileURL(tempFile).href}?t=${Date.now()}`)) as Record<string, unknown>;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Dynamically load a `@barocss/cad/plugin` v2 module from a local file path, plugin directory,
 * `file://` URL, or installed npm package specifier.
 */
export async function loadCadPluginFromSpecifier(
  specifier: string,
  baseDir: string = process.cwd(),
): Promise<DefinedCadPlugin> {
  const trimmed = specifier.trim();
  if (!trimmed) {
    throw new RangeError('loadCadPluginFromSpecifier: specifier must be non-empty');
  }

  let mod: Record<string, unknown>;
  if (trimmed.startsWith('file://')) {
    const absPath = fileURLToPath(trimmed);
    mod = await importLocalPluginFile(absPath);
  } else {
    const candidatePath = isAbsolute(trimmed) ? trimmed : resolve(baseDir, trimmed);
    if (existsSync(candidatePath)) {
      const stat = statSync(candidatePath);
      const entryFile = stat.isDirectory() ? resolveEntryInDirectory(candidatePath) : candidatePath;
      if (!entryFile) {
        throw new RangeError(`No plugin entry file found in directory "${candidatePath}"`);
      }
      mod = await importLocalPluginFile(entryFile);
    } else {
      // Bare npm package specifier
      const req = createRequire(join(resolve(baseDir), 'package.json'));
      const resolved = req.resolve(trimmed);
      mod = (await import(pathToFileURL(resolved).href)) as Record<string, unknown>;
    }
  }

  const candidate = mod.default ?? mod.plugin;
  if (!isDefinedCadPlugin(candidate)) {
    throw new TypeError(
      `Plugin "${trimmed}" does not export a valid @barocss/cad/plugin v2 DefinedCadPlugin (expected default or named \`plugin\` export with spiVersion: 2)`,
    );
  }
  return candidate;
}

function collectCandidatePlugins(
  extraPlugins?: Iterable<DefinedCadPlugin>,
): readonly DefinedCadPlugin[] {
  const byId = new Map<string, DefinedCadPlugin>();
  for (const plugin of CadPluginRegistry.list()) {
    byId.set(plugin.manifest.id, plugin);
  }
  if (extraPlugins) {
    for (const plugin of extraPlugins) {
      byId.set(plugin.manifest.id, plugin);
    }
  }
  return Array.from(byId.values());
}

/**
 * Discover all MCP tool definitions currently exposed by registered `@barocss/cad/plugin` v2
 * plugins in `CadPluginRegistry` (plus any dispatcher-local `extraPlugins`).
 */
export function discoverPluginMcpTools(
  reservedToolNames?: ReadonlySet<string>,
  extraPlugins?: Iterable<DefinedCadPlugin>,
): readonly McpPluginToolDescriptor[] {
  const out: McpPluginToolDescriptor[] = [];
  const seen = new Set<string>(reservedToolNames ?? []);

  for (const plugin of collectCandidatePlugins(extraPlugins)) {
    const schemas: readonly PluginMcpToolSchema[] = plugin.toMcpToolSchemas();
    for (const schema of schemas) {
      if (seen.has(schema.name)) continue;
      seen.add(schema.name);
      const op = plugin.operations.find((o) => o.kind === schema.operationKind);
      const title = op?.ui?.label ? `${op.ui.label} (${schema.pluginId})` : schema.name;
      out.push({
        name: schema.name,
        title,
        description: schema.description,
        inputSchema: schema.inputSchema,
        annotations: {
          readOnlyHint: schema.readOnly,
          idempotentHint: schema.idempotent,
          openWorldHint: false,
        },
        pluginId: schema.pluginId,
        operationKind: schema.operationKind,
      });
    }
  }
  return out;
}

function computeBrepBoundsMm(brep: Brep): McpPluginSolidBounds {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 });
  const pos = mesh.positions;
  if (pos.length < 3) return EMPTY_BOUNDS;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i];
    const y = pos[i + 1];
    const z = pos[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const r = (v: number) => Number(v.toFixed(4));
  return {
    min: [r(minX), r(minY), r(minZ)],
    max: [r(maxX), r(maxY), r(maxZ)],
    size: [r(maxX - minX), r(maxY - minY), r(maxZ - minZ)],
  };
}

/**
 * Execute a discovered plugin MCP tool by name: validates params via `validateParams()`,
 * evaluates the B-Rep solid via `evaluateCadPart()`, checks strict B-Rep validity, and returns
 * structured geometry metrics & diagnostics. Returns `null` if no plugin owns `toolName`.
 */
export function executePluginMcpTool(
  toolName: string,
  rawArgs: unknown,
  extraPlugins?: Iterable<DefinedCadPlugin>,
): McpPluginCallResult | null {
  let matchedPlugin: DefinedCadPlugin | null = null;
  let matchedOpKind: string | null = null;
  let matchedHandler: DefinedCadPlugin['operations'][number]['handler'] | null = null;
  let matchedDomain: string | null = null;
  let matchedHostUi = true;

  for (const plugin of collectCandidatePlugins(extraPlugins)) {
    for (const op of plugin.operations) {
      if (op.mcp?.toolName === toolName) {
        matchedPlugin = plugin;
        matchedOpKind = op.kind;
        matchedHandler = op.handler;
        matchedDomain = op.domain;
        matchedHostUi = op.hostUi;
        break;
      }
    }
    if (matchedPlugin) break;
  }

  if (!matchedPlugin || !matchedOpKind || !matchedHandler) {
    return null;
  }

  const safeArgs: Record<string, unknown> =
    rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};

  const validated = matchedPlugin.validateParams(matchedOpKind, safeArgs);
  if (!validated.ok) {
    const errPayload = {
      ok: false,
      pluginId: matchedPlugin.manifest.id,
      operationKind: matchedOpKind,
      toolName,
      refusal: {
        code: 'PLUGIN_PARAM_INVALID',
        message: `Invalid parameters for plugin tool "${toolName}": ${validated.errors.join('; ')}`,
        errors: validated.errors,
      },
    };
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(errPayload, null, 2) }],
      structuredContent: errPayload,
    };
  }

  // Bridge dual-module-graph registrations cleanly when an external ESM plugin imported a
  // different physical copy of `@barocss/cad/plugin` than this CLI host.
  let tempDispose: (() => void) | null = null;
  if (!PartOperationRegistry.has(matchedOpKind)) {
    tempDispose = PartOperationRegistry.register(matchedOpKind, matchedHandler, {
      domain: matchedDomain ?? matchedPlugin.manifest.id,
      hostUi: matchedHostUi,
      replace: true,
    });
  }

  let snap: ReturnType<typeof evaluateCadPart>;
  try {
    const feature = {
      ...validated.values,
      id: 'plugin_op',
      kind: matchedOpKind,
    } as unknown as CadPartDocument['features'][number];
    snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [feature],
    });
  } finally {
    tempDispose?.();
  }
  const out = outputOf(snap, 'plugin_op');
  if (!out || !out.brep) {
    const errPayload = {
      ok: false,
      pluginId: matchedPlugin.manifest.id,
      operationKind: matchedOpKind,
      toolName,
      refusal: {
        code: 'PLUGIN_EMPTY_OUTPUT',
        message: `Plugin operation "${matchedOpKind}" produced no B-Rep solid`,
      },
    };
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(errPayload, null, 2) }],
      structuredContent: errPayload,
    };
  }

  const check = checkBrep(out.brep, { strict: true });
  const brepValid = Boolean(check.valid);
  const diagnostics: string[] = [...(check.issues ?? [])];
  const mass = brepMassProperties(out.brep, DEFAULT_DENSITY_G_CM3);
  const surfaceArea = brepSurfaceArea(out.brep);
  const bounds = computeBrepBoundsMm(out.brep);

  const payload: McpPluginToolPayload = {
    ok: brepValid,
    pluginId: matchedPlugin.manifest.id,
    operationKind: matchedOpKind,
    toolName,
    params: validated.values,
    brepValid,
    faceCount: out.brep.faces.length,
    edgeCount: out.brep.edges.length,
    volumeMm3: Number(mass.volume.toFixed(4)),
    surfaceAreaMm2: Number(surfaceArea.toFixed(4)),
    massGrams: Number(mass.mass.toFixed(4)),
    boundingBoxMm: bounds,
    diagnostics,
  };

  return {
    ...(brepValid ? {} : { isError: true }),
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload as unknown as Record<string, unknown>,
  };
}
