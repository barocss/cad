import { reduceBalancedUnion } from './builderSharedHelpers.js';
import { featureId, renumber, type ModelNode, type Side } from '@barocss/cad-model/doc';
import type { BarocadMaterialDef } from '../types.js';
import {
  assertAllowedKvKeys,
  evalScalarExpr,
  parseAngleVec3,
  parseIdent,
  parseKvArgs,
  parseQuotedString,
  parseVec3,
  splitTopLevelCommas,
} from './parseHelpers.js';
import {
  extractSubpartMaterialBindings,
  mergeSubpartMaterialDef,
  rebaseTopologyRefStrings,
  type SubpartMaterialBindings,
} from './instancePrefixRemap.js';
import type { BodyRecord, GeometryScopeSpec, SliceEvaluatorContext } from './types.js';

const subpartMaterialCache = new WeakMap<CachedSubpartBuild, SubpartMaterialBindings>();

export const DEFAULT_MAX_IMPORT_DEPTH = 16;
export const DEFAULT_MAX_IMPORT_READS = 1024;

const VALID_IMPORT_KEYS: ReadonlySet<string> = new Set(['params', 'at', 'rot', 'color', 'material']);
const VALID_CUT_IMPORT_KEYS: ReadonlySet<string> = new Set(['target', 'import', 'at', 'rot', 'params', 'as']);
const DISJOINT_CUT_RE = /disjoint|does not intersect|no intersection|do not overlap|empty result/i;

export interface CachedImportedBody {
  readonly name: string;
  readonly nodeIdx: number;
  readonly side?: Side;
  readonly color?: string;
  readonly material?: BarocadMaterialDef;
}

export interface CachedSubpartBuild {
  readonly nodes: readonly ModelNode[];
  readonly bodies: readonly CachedImportedBody[];
}

export interface SubpartImportSession {
  readonly resolveImport?: (specifier: string, fromFile?: string) => string | null | undefined;
  readonly files?: Readonly<Record<string, string>>;
  readonly sourcePath?: string;
  readonly maxImportDepth: number;
  readonly maxImportReads: number;
  readonly importStack: string[];
  readonly counters: { totalReads: number };
  readonly cache: Map<string, CachedSubpartBuild>;
  readonly compileSubSource: (source: string, subPath: string, session: SubpartImportSession) => CachedSubpartBuild;
}

/**
 * Pure POSIX relative path normalizer (browser & Node compatible, zero `node:path` dependency).
 */
export function normalizeImportPath(specifier: string, fromFile?: string): string {
  const cleanSpec = specifier.replace(/\\/g, '/').trim();
  if (!cleanSpec || cleanSpec.includes('\0')) {
    throw new Error(`Invalid import path "${specifier}" (expected non-empty relative path)`);
  }
  const isAbs = cleanSpec.startsWith('/');
  const baseDir = !isAbs && fromFile && fromFile.includes('/')
    ? fromFile.replace(/\\/g, '/').slice(0, fromFile.replace(/\\/g, '/').lastIndexOf('/'))
    : '';
  const combined = isAbs ? cleanSpec : baseDir ? `${baseDir}/${cleanSpec}` : cleanSpec;
  const parts = combined.split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop();
      else if (!isAbs) stack.push('..');
    } else {
      stack.push(part);
    }
  }
  return (isAbs ? '/' : '') + stack.join('/');
}

/**
 * Parses `params={k: v, ...}` (or `params={k=v, ...}`) supporting numeric expressions and quoted strings.
 */
export function parseImportParamsBlock(
  raw: string,
  env: Readonly<Record<string, number>>,
): Record<string, number | string> {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    throw new Error(`Invalid import params "${raw}" (expected {key: value, ...})`);
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return {};
  const entries = splitTopLevelCommas(inner);
  const out: Record<string, number | string> = {};
  for (const entry of entries) {
    const seg = entry.trim();
    if (!seg) throw new Error(`Invalid import params "${raw}" (empty parameter entry)`);
    const m = seg.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*[:=]\s*([\s\S]+)$/);
    if (!m) {
      throw new Error(`Invalid import params entry "${seg}" (expected key: value)`);
    }
    const [, key, valRaw] = m;
    const vTrim = valRaw.trim();
    if ((vTrim.startsWith('"') && vTrim.endsWith('"')) || (vTrim.startsWith("'") && vTrim.endsWith("'"))) {
      const parsedStr = parseQuotedString(vTrim);
      if (parsedStr === undefined) throw new Error(`Invalid string value in import params "${seg}"`);
      out[key] = parsedStr;
    } else {
      const num = evalScalarExpr(vTrim, env, `import params.${key}`);
      if (!Number.isFinite(num)) {
        throw new Error(`Invalid import params "${key}" (expected finite number or quoted string)`);
      }
      out[key] = num;
    }
  }
  return out;
}

/**
 * Applies numeric and string parameter overrides to an imported `.barocad` script before sub-compilation.
 */
export function applyImportParamOverrides(
  source: string,
  overrides: Readonly<Record<string, number | string>>,
): string {
  const keys = Object.keys(overrides);
  if (keys.length === 0) return source;
  const lines = source.split(/\r?\n/);
  const matchedNumeric = new Set<string>();
  const stringKeys = new Map<string, string>();
  const numericOverrides = new Map<string, number>();
  for (const [k, v] of Object.entries(overrides)) {
    if (typeof v === 'string') stringKeys.set(k, v);
    else numericOverrides.set(k, v);
  }

  const outLines: string[] = [];
  for (const rawLine of lines) {
    let line = rawLine;
    // Strip/replace string param or let declarations like `param text = "00"` or `let text = "00"`
    const strDecl = line.match(/^(\s*)(?:param|let)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(["'])(?:\\.|[^\\])*\3\s*(?:#.*)?$/i);
    if (strDecl && stringKeys.has(strDecl[2])) {
      continue;
    }
    // Replace numeric `param <k> = <oldExpr> [min..max] ...` keeping range/type/unit intact
    const numDecl = line.match(/^(\s*param\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*)([^\n#]+?)(\s*(?:\[[^\]]*\]|\b(?:type|unit|label)\s*=|#).*)?$/i);
    if (numDecl && numericOverrides.has(numDecl[2])) {
      matchedNumeric.add(numDecl[2]);
      line = `${numDecl[1]}${numericOverrides.get(numDecl[2])}${numDecl[4] ?? ''}`;
    }
    // Apply string substitutions: `${key}` and `text=key`
    for (const [k, val] of stringKeys) {
      line = line.split(`\${${k}}`).join(val);
      const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      line = line.replace(new RegExp(`\\btext\\s*=\\s*${escaped}\\b`, 'g'), `text=${JSON.stringify(val)}`);
    }
    outLines.push(line);
  }

  const prepended: string[] = [];
  for (const [k, v] of numericOverrides) {
    if (!matchedNumeric.has(k)) prepended.push(`param ${k} = ${v}`);
  }
  return [...prepended, ...outLines].join('\n');
}

/**
 * Clones cached `ModelNode[]` into `ctx.nodes` via canonical `@barocss/cad-model/doc` `renumber()`,
 * shifting every node-index reference by `+baseOffset` and stripping `id` to prevent duplicate IDs (#6079).
 */
export function appendRebasedSubpartNodes(
  srcNodes: readonly ModelNode[],
  ctx: SliceEvaluatorContext,
): number {
  const baseOffset = ctx.nodes.length;
  const idMap = new Map<string, string>();
  for (let idx = 0; idx < srcNodes.length; idx++) {
    const oldId = featureId(srcNodes, idx);
    if (oldId) idMap.set(oldId, `n${idx + baseOffset}`);
  }
  for (const node of srcNodes) {
    const rebased = rebaseTopologyRefStrings(
      renumber(node, (idx) => idx + baseOffset),
      baseOffset,
      idMap,
    ) as ModelNode & { id?: string };
    if ('id' in rebased) {
      const { id: _droppedId, ...rest } = rebased;
      void _droppedId;
      ctx.pushNode(rest as ModelNode);
    } else {
      ctx.pushNode(rebased);
    }
  }
  return baseOffset;
}

function canonicalParamsKey(overrides: Readonly<Record<string, number | string>>): string {
  const sortedKeys = Object.keys(overrides).sort();
  return JSON.stringify(sortedKeys.map((k) => [k, overrides[k]]));
}

function resolveAndBuildSubpart(
  specifier: string,
  overrides: Readonly<Record<string, number | string>>,
  session: SubpartImportSession,
): CachedSubpartBuild {
  const normPath = normalizeImportPath(specifier, session.sourcePath);
  // 1. Cycle check (checked first so direct/indirect cycles always report exact cycle trace)
  const cycleIdx = session.importStack.indexOf(normPath);
  if (cycleIdx >= 0) {
    const trace = [...session.importStack.slice(cycleIdx), normPath].join(' -> ');
    throw new Error(`Circular import detected: ${trace}`);
  }
  // 2. Nesting depth guard (separate from flat read budget)
  if (session.importStack.length >= session.maxImportDepth) {
    throw new Error(
      `Import nesting depth exceeded maximum limit of ${session.maxImportDepth} (at "${normPath}")`,
    );
  }
  // 3. Flat sibling read budget guard
  session.counters.totalReads += 1;
  if (session.counters.totalReads > session.maxImportReads) {
    throw new Error(
      `Import read budget exceeded maximum limit of ${session.maxImportReads} sibling reads (at "${normPath}")`,
    );
  }
  // 4. Per-compile SiblingSolids cache lookup
  const cacheKey = `${normPath}\0${canonicalParamsKey(overrides)}`;
  const cached = session.cache.get(cacheKey);
  if (cached) return cached;

  const rawSource =
    session.resolveImport?.(normPath, session.sourcePath)
    ?? (normPath !== specifier ? session.resolveImport?.(specifier, session.sourcePath) : undefined)
    ?? session.files?.[normPath]
    ?? session.files?.[specifier]
    ?? session.files?.[`./${normPath}`];
  if (typeof rawSource !== 'string') {
    throw new Error(`Unknown import "${specifier}" (resolved "${normPath}"; provide resolveImport or files map)`);
  }

  const overridden = applyImportParamOverrides(rawSource, overrides);
  session.importStack.push(normPath);
  try {
    const built = session.compileSubSource(overridden, normPath, session);
    subpartMaterialCache.set(built, extractSubpartMaterialBindings(overridden));
    session.cache.set(cacheKey, built);
    return built;
  } finally {
    session.importStack.pop();
  }
}

function aabbDisjoint(
  a: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
  b: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
): boolean {
  const eps = 1e-4;
  return (
    a.max[0] < b.min[0] - eps || b.max[0] < a.min[0] - eps
    || a.max[1] < b.min[1] - eps || b.max[1] < a.min[1] - eps
    || a.max[2] < b.min[2] - eps || b.max[2] < a.min[2] - eps
  );
}

/**
 * Handles `import "<path>" as <alias> ...` and `cut [target=]<bodyId> import="<path>" ...` (#6079).
 */
export function tryEmitSubpartImportStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  session: SubpartImportSession | undefined,
): boolean {
  // 1. `import "<path>" as <alias> [params={...}] [at=[x,y,z]] [rot=[rx,ry,rz]] [color=...] [material=...]`
  if (/^import\b/i.test(text)) {
    const m = text.match(/^import\s+((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'))\s+as\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!m) {
      throw new Error(`Invalid import syntax "${text}" (expected import "<path>" as <alias> [params={...}] [at=[x,y,z]] [rot=[rx,ry,rz]])`);
    }
    const [, rawPath, alias, rest] = m;
    const specifier = parseQuotedString(rawPath);
    if (!specifier) throw new Error(`Invalid import path ${rawPath}`);
    const kv = rest.trim() ? parseKvArgs(rest) : {};
    assertAllowedKvKeys(kv, VALID_IMPORT_KEYS, 'import');
    if (localBodies.has(alias)) throw new Error(`Duplicate body name "${alias}" in import`);
    if (!session) throw new Error(`Unknown import "${specifier}" (no import resolver configured)`);

    const overrides = kv.params !== undefined ? parseImportParamsBlock(kv.params, env) : {};
    const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'import at');
    const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'import rot');
    const look = ctx.resolveAppearance(kv, scope);
    const built = resolveAndBuildSubpart(specifier, overrides, session);
    if (built.bodies.length === 0) {
      ctx.warnings.push(`import "${specifier}" as "${alias}" produced 0 solid bodies`);
      return true;
    }
    const matBindings = subpartMaterialCache.get(built);
    const derivedIds = built.bodies.map((b) =>
      built.bodies.length === 1 ? alias : `${alias}_${b.name.replace(/[^A-Za-z0-9_]/g, '_')}`,
    );
    const seenDerived = new Set<string>();
    for (const bid of derivedIds) {
      if (localBodies.has(bid) || seenDerived.has(bid)) {
        throw new Error(`Duplicate body name "${bid}" in import`);
      }
      seenDerived.add(bid);
    }
    const baseOffset = appendRebasedSubpartNodes(built.nodes, ctx);
    for (let bi = 0; bi < built.bodies.length; bi++) {
      const b = built.bodies[bi];
      let childMat = b.material;
      if (!childMat && matBindings) {
        const matKey = matBindings.bodyMaterial.get(b.name);
        const rawDef = matKey ? matBindings.defs.get(matKey) : undefined;
        if (matKey && rawDef) {
          childMat = mergeSubpartMaterialDef(ctx.materialsMap, matKey, rawDef, alias);
        }
      }
      const rebasedIdx = b.nodeIdx + baseOffset;
      const placedIdx = ctx.applyTransforms(rebasedIdx, rot, at, b.side ?? 'solid');
      localBodies.set(derivedIds[bi], {
        nodeIdx: placedIdx,
        rootIdx: placedIdx,
        side: placedIdx === rebasedIdx ? b.side : 'solid',
        color: kv.color !== undefined ? look.color : (b.color ?? childMat?.base ?? look.color),
        material: kv.material !== undefined ? look.material : (childMat ?? look.material),
      });
    }
    return true;
  }

  // 2. `cut [target=]<bodyId> import="<path>" [at=[x,y,z]] [rot=[rx,ry,rz]] [params={...}] [as <outId>]`
  if (/^cut\b/i.test(text)) {
    let rest = text.slice(3).trim();
    let positionalTarget: string | undefined;
    let trailingAs: string | undefined;
    const asMatch = rest.match(/\s+as\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/i);
    if (asMatch) {
      trailingAs = asMatch[1];
      rest = rest.slice(0, asMatch.index).trim();
    }
    const posTargetMatch = rest.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+(?=[A-Za-z_][A-Za-z0-9_]*\s*=)/);
    if (posTargetMatch) {
      positionalTarget = posTargetMatch[1];
      rest = rest.slice(posTargetMatch[0].length).trim();
    }
    const kv = rest ? parseKvArgs(rest) : {};
    assertAllowedKvKeys(kv, VALID_CUT_IMPORT_KEYS, 'cut');
    const targetId = kv.target ? parseIdent(kv.target) : positionalTarget;
    if (!targetId) {
      throw new Error(`Invalid cut syntax "${text}" (expected cut target=<bodyId> import="<path>" [at=[x,y,z]] [rot=[rx,ry,rz]] [params={...}])`);
    }
    if (!kv.import) {
      throw new Error(`Invalid cut syntax "${text}" (expected import="<path>")`);
    }
    const specifier = parseQuotedString(kv.import);
    if (!specifier) throw new Error(`Invalid cut import path "${kv.import}"`);
    const targetRec = localBodies.get(targetId);
    if (!targetRec || targetRec.consumed) throw new Error(`Unknown body "${targetId}" in cut`);
    const outId = kv.as ? parseIdent(kv.as) : (trailingAs ?? targetId);
    if (!outId) throw new Error(`Invalid cut alias "${kv.as}"`);
    if (outId !== targetId && localBodies.has(outId)) {
      throw new Error(`Duplicate body name "${outId}" in cut`);
    }
    if (!session) throw new Error(`Unknown import "${specifier}" (no import resolver configured)`);

    const overrides = kv.params !== undefined ? parseImportParamsBlock(kv.params, env) : {};
    const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'cut at');
    const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'cut rot');
    const built = resolveAndBuildSubpart(specifier, overrides, session);
    const savedNodeCount = ctx.nodes.length;

    const keepStockIntact = (reason: string): true => {
      (ctx.nodes as ModelNode[]).length = savedNodeCount;
      ctx.warnings.push(`cut import "${specifier}" on "${targetId}" at=[${at[0]}, ${at[1]}, ${at[2]}]: ${reason}; keeping stock body intact`);
      if (outId !== targetId) {
        targetRec.consumed = true;
        localBodies.set(outId, { ...targetRec, consumed: false });
      }
      return true;
    };

    if (built.bodies.length === 0) {
      return keepStockIntact('imported tool solid is empty');
    }

    const baseOffset = appendRebasedSubpartNodes(built.nodes, ctx);
    const toolIndices = built.bodies.map((b) => ctx.applyTransforms(b.nodeIdx + baseOffset, rot, at, b.side ?? 'solid'));
    const combinedToolIdx = reduceBalancedUnion(ctx, toolIndices);

    const targetSlice = ctx.evaluateTargetSlice(targetRec.nodeIdx, targetRec.side ?? 'solid');
    const toolSlice = ctx.evaluateTargetSlice(combinedToolIdx, 'solid');
    if (targetSlice.ok && toolSlice.ok && aabbDisjoint(targetSlice.body.mesh.bounds, toolSlice.body.mesh.bounds)) {
      return keepStockIntact('imported cutting tool does not intersect stock body (disjoint bounds)');
    }

    const diffNode: ModelNode = {
      kind: 'difference',
      parent: { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' },
      tool: { node: combinedToolIdx, side: 'solid' },
    };
    const probe = ctx.tryExtraNodeSlice(diffNode);
    if (!probe.ok) {
      if (DISJOINT_CUT_RE.test(probe.errorMessage)) {
        return keepStockIntact('imported cutting tool does not intersect stock body');
      }
      throw new Error(`cut import "${specifier}" failed on "${targetId}": ${probe.errorMessage}`);
    }
    if (
      targetSlice.ok &&
      typeof targetSlice.body.volume === 'number' &&
      typeof probe.body.volume === 'number'
    ) {
      const removedVol = targetSlice.body.volume - probe.body.volume;
      const volTol = Math.max(1e-6, targetSlice.body.volume * 1e-9);
      if (removedVol <= volTol) {
        return keepStockIntact('imported cutting tool does not intersect stock body (zero volume removed)');
      }
    }
    const nextIdx = ctx.pushNode(diffNode);
    if (outId === targetId) {
      targetRec.nodeIdx = nextIdx;
      targetRec.side = 'solid';
      targetRec.loftMeta = undefined;
    } else {
      targetRec.consumed = true;
      localBodies.set(outId, {
        nodeIdx: nextIdx,
        rootIdx: nextIdx,
        consumed: false,
        color: targetRec.color,
        material: targetRec.material,
      });
    }
    return true;
  }

  return false;
}
