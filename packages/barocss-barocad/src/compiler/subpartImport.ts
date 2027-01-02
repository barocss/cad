import { parsePrepositionIdTail, parseQuotedArgHead } from './astDispatch.js';
import { reduceBalancedUnion } from './builderSharedHelpers.js';
import { featureId, renumber, type ModelNode, type Side } from '@barocss/cad-model/doc';
import type { BarocadFlexPipeSpec, BarocadMaterialDef } from '../types.js';
import type { BarocadBearingRow } from './mechanicalElementBuilders.js';
import type { BarocadDriveRow } from './driveHardwareBuilders.js';
import type { BarocadOringRow } from './linkageHardwareBuilders.js';
import type { BarocadRingRow } from './retainingHardwareBuilders.js';
import type { BarocadConnectorRow } from './enclosureJoineryBuilders.js';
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
import type {
  BodyRecord,
  DecalScaleTicksMeta,
  DecalTextMeta,
  GeometryScopeSpec,
  SliceEvaluatorContext,
} from './types.js';

const subpartMaterialCache = new WeakMap<CachedSubpartBuild, SubpartMaterialBindings>();

export const DEFAULT_MAX_IMPORT_DEPTH = 16;
export const DEFAULT_MAX_IMPORT_READS = 1024;

const VALID_IMPORT_KEYS: ReadonlySet<string> = new Set(['params', 'at', 'rot', 'color', 'material']);
const VALID_CUT_IMPORT_KEYS: ReadonlySet<string> = new Set(['target', 'import', 'at', 'rot', 'params', 'as']);
const DISJOINT_CUT_RE = /disjoint|does not intersect|no intersection|do not overlap|empty result/i;
const DECAL_BODY_NAME_RE = /^(?:([A-Za-z_][A-Za-z0-9_.]*)\.)?(__text_decal_|__scale_ticks_)(.+)$/;

export interface CachedImportedBody {
  readonly name: string;
  readonly nodeIdx: number;
  readonly side?: Side;
  readonly color?: string;
  readonly material?: BarocadMaterialDef;
  readonly faceColors?: Record<string, string>;
  readonly faceMaterials?: Record<string, string>;
  readonly partCount?: number;
  readonly decalOf?: string;
  readonly decalScaleTicks?: DecalScaleTicksMeta;
  readonly decalText?: DecalTextMeta;
}

export interface CachedSubpartBuild {
  readonly nodes: readonly ModelNode[];
  readonly bodies: readonly CachedImportedBody[];
  readonly bearingRows?: readonly BarocadBearingRow[];
  readonly driveRows?: readonly BarocadDriveRow[];
  readonly oringRows?: readonly BarocadOringRow[];
  readonly ringRows?: readonly BarocadRingRow[];
  readonly connectorRows?: readonly BarocadConnectorRow[];
  readonly rawFlexPipes?: readonly BarocadFlexPipeSpec[];
}

export interface SubpartMetadataSinks {
  readonly bearingRowsMap: Map<string, BarocadBearingRow>;
  readonly driveRowsMap: Map<string, BarocadDriveRow>;
  readonly oringRowsMap: Map<string, BarocadOringRow>;
  readonly ringRowsMap: Map<string, BarocadRingRow>;
  readonly connectorRowsMap: Map<string, BarocadConnectorRow>;
  readonly flexPipesList: BarocadFlexPipeSpec[];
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
    const strDecl = line.match(/^(\s*)(?:param|let)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(["'])(?:\\.|[^\\])*\3\s*(?:#.*)?$/i);
    if (strDecl && stringKeys.has(strDecl[2])) {
      continue;
    }
    const numDecl = line.match(/^(\s*param\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*)([^\n#]+?)(\s*(?:\[[^\]]*\]|\b(?:type|unit|label)\s*=|#).*)?$/i);
    if (numDecl && numericOverrides.has(numDecl[2])) {
      matchedNumeric.add(numDecl[2]);
      line = `${numDecl[1]}${numericOverrides.get(numDecl[2])}${numDecl[4] ?? ''}`;
    }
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
  const cycleIdx = session.importStack.indexOf(normPath);
  if (cycleIdx >= 0) {
    const trace = [...session.importStack.slice(cycleIdx), normPath].join(' -> ');
    throw new Error(`Circular import detected: ${trace}`);
  }
  if (session.importStack.length >= session.maxImportDepth) {
    throw new Error(
      `Import nesting depth exceeded maximum limit of ${session.maxImportDepth} (at "${normPath}")`,
    );
  }
  session.counters.totalReads += 1;
  if (session.counters.totalReads > session.maxImportReads) {
    throw new Error(
      `Import read budget exceeded maximum limit of ${session.maxImportReads} sibling reads (at "${normPath}")`,
    );
  }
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

function mergeImportedCotsTables(built: CachedSubpartBuild, sinks?: SubpartMetadataSinks, alias?: string): void {
  if (!sinks) return;
  const insertRow = <T extends { readonly id: string }>(map: Map<string, T>, row: T): void => {
    if (!map.has(row.id)) {
      map.set(row.id, row);
      return;
    }
    if (!alias) return;
    const namespaced = `${alias}_${row.id}`;
    if (!map.has(namespaced)) {
      map.set(namespaced, { ...row, id: namespaced });
    }
  };
  if (built.bearingRows) for (const row of built.bearingRows) insertRow(sinks.bearingRowsMap, row);
  if (built.driveRows) for (const row of built.driveRows) insertRow(sinks.driveRowsMap, row);
  if (built.oringRows) for (const row of built.oringRows) insertRow(sinks.oringRowsMap, row);
  if (built.ringRows) for (const row of built.ringRows) insertRow(sinks.ringRowsMap, row);
  if (built.connectorRows) for (const row of built.connectorRows) insertRow(sinks.connectorRowsMap, row);
}

function isImportedDecalBody(b: CachedImportedBody): boolean {
  return Boolean(b.decalOf || DECAL_BODY_NAME_RE.test(b.name));
}

function formatImportedDerivedBodyId(
  alias: string,
  b: CachedImportedBody,
  structuralCount: number,
  totalCount: number,
): string {
  const decalMatch = b.name.match(DECAL_BODY_NAME_RE);
  if (decalMatch) {
    const [, prefixPart, decalTag, tail] = decalMatch;
    const cleanPrefix = prefixPart ? `${prefixPart.replace(/[^A-Za-z0-9_]/g, '_')}_` : '';
    const cleanTail = tail.replace(/[^A-Za-z0-9_]/g, '_');
    return `${decalTag}${alias}_${cleanPrefix}${cleanTail}`;
  }
  if (b.decalOf) {
    return `__text_decal_${alias}_${b.name.replace(/[^A-Za-z0-9_]/g, '_')}`;
  }
  if (structuralCount === 1 || totalCount === 1) {
    return alias;
  }
  return `${alias}_${b.name.replace(/[^A-Za-z0-9_]/g, '_')}`;
}

function remapImportedEndpointPart(
  rawPart: string | undefined,
  alias: string,
  scopePrefix: string | undefined,
  origIdToDerivedId: ReadonlyMap<string, string>,
): string | undefined {
  if (!rawPart) return undefined;
  const mapped = origIdToDerivedId.get(rawPart) ?? `${alias}_${rawPart.replace(/[^A-Za-z0-9_]/g, '_')}`;
  return scopePrefix ? `${scopePrefix}.${mapped}` : mapped;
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

function keepStockIntactOnDisjointCut(
  ctx: SliceEvaluatorContext,
  savedNodeCount: number,
  specifier: string,
  targetId: string,
  outId: string,
  at: readonly [number, number, number],
  reason: string,
  targetRec: BodyRecord,
  localBodies: Map<string, BodyRecord>,
): true {
  (ctx.nodes as ModelNode[]).length = savedNodeCount;
  ctx.warnings.push(`cut import "${specifier}" on "${targetId}" at=[${at[0]}, ${at[1]}, ${at[2]}]: ${reason}; keeping stock body intact`);
  if (outId !== targetId) {
    targetRec.consumed = true;
    localBodies.set(outId, { ...targetRec, consumed: false });
  }
  return true;
}

/**
 * Handles `import "<path>" as <alias> ...` and `cut [target=]<bodyId> import="<path>" ...` (#6079, #6477, #6512, #6523).
 */
export function tryEmitSubpartImportStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  session: SubpartImportSession | undefined,
  sinks?: SubpartMetadataSinks,
): boolean {
  // 1. `import "<path>" as <alias> [params={...}] [at=[x,y,z]] [rot=[rx,ry,rz]] [color=...] [material=...]`
  if (/^import\b/i.test(text)) {
    const quoted = parseQuotedArgHead(text, 'import');
    const asTail = quoted ? parsePrepositionIdTail(quoted.after, 'as') : null;
    if (!quoted || !asTail) {
      throw new Error(`Invalid import syntax "${text}" (expected import "<path>" as <alias> [params={...}] [at=[x,y,z]] [rot=[rx,ry,rz]])`);
    }
    const rawPath = quoted.rawQuoted;
    const alias = asTail.refId;
    const rest = asTail.rest;
    const specifier = parseQuotedString(rawPath);
    if (!specifier) throw new Error(`Invalid import path ${rawPath}`);
    const kv = rest.trim() ? parseKvArgs(rest) : {};
    assertAllowedKvKeys(kv, VALID_IMPORT_KEYS, 'import');
    const fullAlias = scope.prefix ? `${scope.prefix}.${alias}` : alias;
    if (localBodies.has(alias)) {
      throw new Error(`Duplicate body name "${alias}" in import`);
    }
    if (!session) throw new Error(`Unknown import "${specifier}" (no import resolver configured)`);

    const overrides = kv.params !== undefined ? parseImportParamsBlock(kv.params, env) : {};
    const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'import at');
    const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'import rot');
    const hasImportRot = Math.abs(rot[0]) > 1e-9 || Math.abs(rot[1]) > 1e-9 || Math.abs(rot[2]) > 1e-9;
    const look = ctx.resolveAppearance(kv, scope);
    const built = resolveAndBuildSubpart(specifier, overrides, session);
    mergeImportedCotsTables(built, sinks, fullAlias);
    if (built.bodies.length === 0) {
      ctx.warnings.push(`import "${specifier}" as "${alias}" produced 0 solid bodies`);
      return true;
    }
    const matBindings = subpartMaterialCache.get(built);
    const structuralCount = built.bodies.reduce((acc, b) => acc + (isImportedDecalBody(b) ? 0 : 1), 0);
    const derivedIds = built.bodies.map((b) =>
      formatImportedDerivedBodyId(alias, b, structuralCount, built.bodies.length),
    );
    const seenDerived = new Set<string>();
    for (const bid of derivedIds) {
      if (localBodies.has(bid) || seenDerived.has(bid)) {
        throw new Error(`Duplicate body name "${bid}" in import`);
      }
      seenDerived.add(bid);
    }

    const origIdToDerivedId = new Map<string, string>();
    const origIdToIndex = new Map<string, number>();
    for (let bi = 0; bi < built.bodies.length; bi++) {
      origIdToDerivedId.set(built.bodies[bi].name, derivedIds[bi]);
      origIdToIndex.set(built.bodies[bi].name, bi);
    }

    const baseOffset = appendRebasedSubpartNodes(built.nodes, ctx);
    const placedIndices = new Array<number>(built.bodies.length);
    const rebasedIndices = new Array<number>(built.bodies.length);
    const childMats = new Array<(BarocadMaterialDef | undefined)>(built.bodies.length);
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
      childMats[bi] = childMat;
      const rebasedIdx = b.nodeIdx + baseOffset;
      rebasedIndices[bi] = rebasedIdx;
      placedIndices[bi] = ctx.applyTransforms(rebasedIdx, rot, at, b.side ?? 'solid');
    }

    for (let bi = 0; bi < built.bodies.length; bi++) {
      const b = built.bodies[bi];
      const placedIdx = placedIndices[bi];
      const rebasedIdx = rebasedIndices[bi];
      const mappedHostLocalId = b.decalOf ? origIdToDerivedId.get(b.decalOf) : undefined;
      const fullMappedDecalOf = mappedHostLocalId
        ? (scope.prefix ? `${scope.prefix}.${mappedHostLocalId}` : mappedHostLocalId)
        : undefined;
      const hostBi = b.decalOf ? origIdToIndex.get(b.decalOf) : undefined;
      const hostPlacedIdx = hostBi !== undefined ? placedIndices[hostBi] : undefined;
      const decalScaleTicks = b.decalScaleTicks
        ? (hasImportRot && b.decalScaleTicks.face === 'planar'
            ? undefined
            : hasImportRot && b.decalScaleTicks.axis
              ? { ...b.decalScaleTicks, axis: undefined }
              : b.decalScaleTicks)
        : undefined;
      const decalText = !hasImportRot ? b.decalText : undefined;

      const childMat = childMats[bi];
      localBodies.set(derivedIds[bi], {
        nodeIdx: placedIdx,
        rootIdx: placedIdx,
        side: placedIdx === rebasedIdx ? b.side : 'solid',
        color: kv.color !== undefined ? look.color : (b.color ?? childMat?.base ?? look.color),
        material: kv.material !== undefined ? look.material : (childMat ?? look.material),
        ...(!hasImportRot && b.faceColors ? { faceColors: { ...b.faceColors } } : {}),
        ...(!hasImportRot && b.faceMaterials ? { faceMaterials: { ...b.faceMaterials } } : {}),
        ...(b.partCount ? { partCount: b.partCount } : {}),
        ...(fullMappedDecalOf ? { decalOf: fullMappedDecalOf } : {}),
        ...(hostPlacedIdx !== undefined ? { decalTargetNodeIdx: hostPlacedIdx } : {}),
        ...(decalScaleTicks ? { decalScaleTicks } : {}),
        ...(decalText ? { decalText } : {}),
        importAlias: fullAlias,
      });
    }

    if (sinks && built.rawFlexPipes && built.rawFlexPipes.length > 0) {
      for (const fp of built.rawFlexPipes) {
        const mappedLocalId = origIdToDerivedId.get(fp.id);
        if (!mappedLocalId) continue;
        const fullId = scope.prefix ? `${scope.prefix}.${mappedLocalId}` : mappedLocalId;
        const nextPartA = remapImportedEndpointPart(fp.partA, alias, scope.prefix, origIdToDerivedId);
        const nextPartB = remapImportedEndpointPart(fp.partB, alias, scope.prefix, origIdToDerivedId);
        sinks.flexPipesList.push({
          ...fp,
          id: fullId,
          nodeIndex: fp.nodeIndex + baseOffset,
          ...(nextPartA ? { partA: nextPartA } : {}),
          ...(nextPartB ? { partB: nextPartB } : {}),
        });
      }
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

    const structuralBodies = built.bodies.filter((b) => !isImportedDecalBody(b));
    const toolPool = structuralBodies.length > 0 ? structuralBodies : built.bodies;
    if (toolPool.length === 0) {
      return keepStockIntactOnDisjointCut(
        ctx, savedNodeCount, specifier, targetId, outId, at, 'imported tool solid is empty', targetRec, localBodies,
      );
    }

    const baseOffset = appendRebasedSubpartNodes(built.nodes, ctx);
    const toolIndices = toolPool.map((b) => ctx.applyTransforms(b.nodeIdx + baseOffset, rot, at, b.side ?? 'solid'));
    const combinedToolIdx = reduceBalancedUnion(ctx, toolIndices);

    const targetSlice = ctx.evaluateTargetSlice(targetRec.nodeIdx, targetRec.side ?? 'solid');
    const toolSlice = ctx.evaluateTargetSlice(combinedToolIdx, 'solid');
    if (targetSlice.ok && toolSlice.ok && aabbDisjoint(targetSlice.body.mesh.bounds, toolSlice.body.mesh.bounds)) {
      return keepStockIntactOnDisjointCut(
        ctx, savedNodeCount, specifier, targetId, outId, at,
        'imported cutting tool does not intersect stock body (disjoint bounds)', targetRec, localBodies,
      );
    }

    const diffNode: ModelNode = {
      kind: 'difference',
      parent: { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' },
      tool: { node: combinedToolIdx, side: 'solid' },
    };
    const probe = ctx.tryExtraNodeSlice(diffNode);
    if (!probe.ok) {
      if (DISJOINT_CUT_RE.test(probe.errorMessage)) {
        return keepStockIntactOnDisjointCut(
          ctx, savedNodeCount, specifier, targetId, outId, at,
          'imported cutting tool does not intersect stock body', targetRec, localBodies,
        );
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
        return keepStockIntactOnDisjointCut(
          ctx, savedNodeCount, specifier, targetId, outId, at,
          'imported cutting tool does not intersect stock body (zero volume removed)', targetRec, localBodies,
        );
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
