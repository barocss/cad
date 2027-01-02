import { bodyKey, bodyNodeOf, emptyDoc, prefixDoc, type ModelNode, type Side, type StudioDoc } from '@barocss/cad-model/doc';
import { deferMasses, evaluatePart, partBreps, type Brep, type EvalResult } from '@barocss/cad-model/engine';
import { collectBearingsForNodes, collectDrivesForNodes, collectOringsForNodes, getUpstreamNodeRefs, remapNodeRefs } from './pathAndSweepBuilders.js';
import { collectRingsForNodes } from './retainingHardwareBuilders.js';
import { collectConnectorsForNodes } from './sheetAndFrameExtBuilders.js';
import { hydrateDeferredBodyMass, remapBrepComponent, remapSliceBody, renameFaceAtom, renameNodePersistentRefs } from './sliceMeshRemap.js';
import type { SliceBody } from './types.js';

const MAX_STRUCTURAL_CACHE_ENTRIES = 512;

export interface CachedCanonicalBrep {
  readonly refNode: number;
  readonly side: Side;
  readonly brep: Brep;
}

export interface CachedCanonicalComponent {
  readonly bodies: readonly SliceBody[];
  readonly breps?: readonly CachedCanonicalBrep[];
  readonly canonicalFaceNames?: ReadonlySet<string>;
}

export const COMPONENT_EVAL_LRU = new Map<string, CachedCanonicalComponent>();
export const SLICE_PROBE_LRU = new Map<string, { readonly ok: true } | { readonly ok: false; readonly errorMessage: string }>();

export function lruGet<V>(cache: Map<string, V>, key: string): V | undefined {
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

export function lruSet<V>(cache: Map<string, V>, key: string, val: V): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, val);
  while (cache.size > MAX_STRUCTURAL_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function collectBrepDataByBodyKey(doc: StudioDoc): {
  readonly facesByKey: Map<string, Set<string>>;
  readonly brepByKey: Map<string, Brep>;
} {
  const facesByKey = new Map<string, Set<string>>();
  const brepByKey = new Map<string, Brep>();
  try {
    for (const entry of partBreps(doc)) {
      brepByKey.set(entry.key, entry.brep);
      let set = facesByKey.get(entry.key);
      if (!set) { set = new Set<string>(); facesByKey.set(entry.key, set); }
      for (const f of entry.brep.faces) if (f.name) set.add(f.name);
    }
  } catch { /* Non-B-Rep fallback bodies carry no kernel Brep snapshot. */ }
  return { facesByKey, brepByKey };
}

export function collectCanonicalBrepsAndFaces(doc: StudioDoc): {
  readonly breps?: readonly CachedCanonicalBrep[];
  readonly canonicalFaceNames: Set<string>;
} {
  const canonicalFaceNames = new Set<string>();
  const breps: CachedCanonicalBrep[] = [];
  let complete = true;
  try {
    const entries = partBreps(doc);
    for (const entry of entries) {
      for (const f of entry.brep.faces) if (f.name) canonicalFaceNames.add(f.name);
      const ref = bodyNodeOf(doc.nodes, entry.key);
      if (ref) {
        breps.push({ refNode: ref.node, side: ref.side as Side, brep: entry.brep });
      } else {
        complete = false;
      }
    }
    return { ...(complete && breps.length > 0 ? { breps } : {}), canonicalFaceNames };
  } catch {
    return { canonicalFaceNames };
  }
}

function collectExprParams(
  expr: string,
  paramEnv: Readonly<Record<string, number>>,
  out: Set<string>,
  boundVar?: string,
): void {
  const re = /\b[A-Za-z_][A-Za-z0-9_]*\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(expr)) !== null) {
    const ident = m[0];
    if (ident === boundVar) continue;
    if (Object.prototype.hasOwnProperty.call(paramEnv, ident)) {
      out.add(ident);
    }
  }
}

export function collectReferencedParams(
  value: unknown,
  paramEnv: Readonly<Record<string, number>>,
  out: Set<string>,
): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectReferencedParams(item, paramEnv, out);
    return;
  }
  const rec = value as Record<string, unknown>;
  if (typeof rec.parameter === 'string' && Object.keys(rec).length === 1) {
    out.add(rec.parameter);
    return;
  }
  if (typeof rec.expr === 'string' && Object.keys(rec).length === 1) {
    collectExprParams(rec.expr, paramEnv, out);
    return;
  }
  if (
    rec.kind === 'sketch' &&
    rec.profile === 'equation-curve' &&
    (rec.mode === 'parametric' || rec.mode === 'explicit')
  ) {
    const boundVar = rec.mode === 'parametric' ? 't' : 'x';
    if (typeof rec.xExpr === 'string') collectExprParams(rec.xExpr, paramEnv, out, boundVar);
    if (typeof rec.yExpr === 'string') collectExprParams(rec.yExpr, paramEnv, out, boundVar);
  }
  for (const v of Object.values(rec)) collectReferencedParams(v, paramEnv, out);
}

export function collectUpstreamIndicesInNodes(allNodes: readonly ModelNode[], rootIdx: number): number[] {
  const visited = new Set<number>();
  const stack: number[] = [rootIdx];
  while (stack.length > 0) {
    const idx = stack.pop()!;
    if (idx < 0 || idx >= allNodes.length || visited.has(idx)) continue;
    visited.add(idx);
    for (const ref of getUpstreamNodeRefs(allNodes[idx])) {
      if (!visited.has(ref)) stack.push(ref);
    }
  }
  return [...visited].sort((a, b) => a - b);
}

export function lookupKnownActualFacesForParent(
  allNodes: readonly ModelNode[],
  parentActualIdx: number,
  paramEnv: Readonly<Record<string, number>>,
  docBearings?: StudioDoc['bearings'],
  docDrives?: StudioDoc['drives'],
  docOrings?: StudioDoc['orings'],
  docRings?: StudioDoc['rings'],
  docConnectors?: StudioDoc['connectors'],
): ReadonlySet<string> | undefined {
  if (parentActualIdx < 0 || parentActualIdx >= allNodes.length) return undefined;
  const parentSorted = collectUpstreamIndicesInNodes(allNodes, parentActualIdx);
  if (parentSorted.length === 0) return undefined;
  const parentSpec = buildCanonicalSubgraph(
    allNodes,
    parentSorted,
    paramEnv,
    true,
    docBearings,
    docDrives,
    docOrings,
    docRings,
    docConnectors,
  );
  const cached = COMPONENT_EVAL_LRU.get(parentSpec.cacheKey);
  if (!cached?.canonicalFaceNames || cached.canonicalFaceNames.size === 0) return undefined;
  const actualFaces = new Set<string>();
  for (const fn of cached.canonicalFaceNames) {
    actualFaces.add(renameFaceAtom(fn, parentSpec.canonToActualId));
  }
  return actualFaces;
}

export interface CanonicalSubgraphSpec {
  readonly sortedIndices: readonly number[];
  readonly canonNodes: ModelNode[];
  readonly canonParams: Record<string, number>;
  readonly canonBearings?: StudioDoc['bearings'];
  readonly canonDrives?: StudioDoc['drives'];
  readonly canonOrings?: StudioDoc['orings'];
  readonly canonRings?: StudioDoc['rings'];
  readonly canonConnectors?: StudioDoc['connectors'];
  readonly cacheKey: string;
  readonly actualToCanonId: Map<string, string>;
  readonly canonToActualId: Map<string, string>;
  readonly terminalShift?: {
    readonly translateCanonIdx: number;
    readonly parentCanonIdx: number;
    readonly offset: [number, number, number];
  };
  readonly originShift?: [number, number, number];
}

function isFiniteNum3(v: unknown): v is readonly [number, number, number] {
  return (
    Array.isArray(v)
    && v.length === 3
    && typeof v[0] === 'number' && Number.isFinite(v[0])
    && typeof v[1] === 'number' && Number.isFinite(v[1])
    && typeof v[2] === 'number' && Number.isFinite(v[2])
  );
}

function subShiftCoord(a: number, s: number): number {
  const d = a - s;
  return Math.abs(d) <= 1e-12 ? 0 : d;
}

/**
 * Factors out a pure rigid world translation from a canonical subgraph when every node is strictly
 * Euclidean translation-equivariant, so placed part instances at distinct world offsets (and
 * measureTemplateRotatedAabb vs. final seated placement, or decompiled [sketch, extrude, translate, fillet])
 * hit the exact same canonical cache entry (#6484).
 */

export function normalizeCanonicalTranslation(canonNodes: ModelNode[]): [number, number, number] | undefined {
  if (canonNodes.length === 0) return undefined;

  // Case A: 4-node linear decompiled chain [sketch(origin=0), extrude(0), translate(1, T), fillet|chamfer(2)]
  if (canonNodes.length === 4) {
    const n0 = canonNodes[0] as unknown as Record<string, unknown>;
    const n1 = canonNodes[1] as unknown as Record<string, unknown>;
    const n2 = canonNodes[2] as unknown as Record<string, unknown>;
    const n3 = canonNodes[3] as unknown as Record<string, unknown>;
    const p0 = n0.plane as Record<string, unknown> | undefined;
    const p2Parent = n2.parent as { node?: number; side?: string } | undefined;
    const p3Parent = n3.parent as { node?: number; side?: string } | undefined;
    if (
      n0.kind === 'sketch' && p0 && isFiniteNum3(p0.origin)
      && Math.abs(p0.origin[0]) <= 1e-9 && Math.abs(p0.origin[1]) <= 1e-9 && Math.abs(p0.origin[2]) <= 1e-9
      && n1.kind === 'extrude' && n1.sketch === 0 && n1.to === undefined && n1.from === undefined
      && n2.kind === 'translate' && !n2.suppressed && !n2.made
      && p2Parent?.node === 1 && p2Parent.side === 'solid' && isFiniteNum3(n2.offset)
      && (Math.abs(n2.offset[0]) > 1e-9 || Math.abs(n2.offset[1]) > 1e-9 || Math.abs(n2.offset[2]) > 1e-9)
      && (n3.kind === 'fillet' || n3.kind === 'chamfer')
      && p3Parent?.node === 2 && p3Parent.side === 'solid'
    ) {
      const shift: [number, number, number] = [n2.offset[0], n2.offset[1], n2.offset[2]];
      canonNodes[2] = { ...(n2 as unknown as ModelNode), offset: [0, 0, 0] } as ModelNode;
      return shift;
    }
  }

  // Case B: General translation-equivariant sketch-rooted subgraph
  let firstOrigin: readonly [number, number, number] | undefined;
  for (let i = 0; i < canonNodes.length; i++) {
    const rec = canonNodes[i] as unknown as Record<string, unknown>;
    const kind = rec.kind;
    if (kind === 'sketch') {
      if (rec.planeRef !== undefined || rec.association !== undefined) return undefined;
      const pl = rec.plane as Record<string, unknown> | undefined;
      if (!pl || typeof pl !== 'object' || !isFiniteNum3(pl.origin)) return undefined;
      if (!firstOrigin) firstOrigin = pl.origin;
    } else if (kind === 'extrude') {
      if (rec.to !== undefined || rec.from !== undefined) return undefined;
    } else if (kind === 'union' || kind === 'difference' || kind === 'intersect') {
      // pure Boolean is translation-equivariant
    } else if (kind === 'fillet' || kind === 'chamfer') {
      // edge blends are translation-equivariant
    } else if (kind === 'translate') {
      if (!isFiniteNum3(rec.offset)) return undefined;
    } else if (kind === 'rotate') {
      if (!isFiniteNum3(rec.pivot)) return undefined;
    } else {
      return undefined;
    }
  }

  if (
    !firstOrigin
    || (Math.abs(firstOrigin[0]) <= 1e-9 && Math.abs(firstOrigin[1]) <= 1e-9 && Math.abs(firstOrigin[2]) <= 1e-9)
  ) {
    return undefined;
  }

  const sx = firstOrigin[0];
  const sy = firstOrigin[1];
  const sz = firstOrigin[2];
  for (let i = 0; i < canonNodes.length; i++) {
    const rec = canonNodes[i] as unknown as Record<string, unknown>;
    if (rec.kind === 'sketch') {
      const pl = rec.plane as Record<string, unknown>;
      const orig = pl.origin as readonly [number, number, number];
      canonNodes[i] = {
        ...rec,
        plane: {
          ...pl,
          origin: [subShiftCoord(orig[0], sx), subShiftCoord(orig[1], sy), subShiftCoord(orig[2], sz)],
        },
      } as unknown as ModelNode;
    } else if (rec.kind === 'rotate') {
      const piv = rec.pivot as readonly [number, number, number];
      canonNodes[i] = {
        ...rec,
        pivot: [subShiftCoord(piv[0], sx), subShiftCoord(piv[1], sy), subShiftCoord(piv[2], sz)],
      } as unknown as ModelNode;
    }
  }
  return [sx, sy, sz];
}

const snapF = (v: number): number => { if (!Number.isFinite(v)) return v; if (Math.abs(v) <= 1e-12) return 0; const q = Math.round(v * 1e12) / 1e12; return Math.abs(q - v) <= 1e-12 ? (Object.is(q, -0) ? 0 : q) : v; };
const canonicalizeCacheValue = (val: unknown, env?: Readonly<Record<string, number>>): unknown => {
  if (typeof val === 'number') return snapF(val); if (val === null || typeof val !== 'object') return val; if (Array.isArray(val)) return val.map((x) => canonicalizeCacheValue(x, env));
  const r = val as Record<string, unknown>, keys = Object.keys(r); if (env && keys.length === 1 && keys[0] === 'parameter' && typeof r.parameter === 'string' && Object.prototype.hasOwnProperty.call(env, r.parameter)) return snapF(env[r.parameter]);
  const out: Record<string, unknown> = {}; for (const k of keys.sort()) { const kv = r[k]; if (kv !== undefined && !(k === 'made' && kv && typeof kv === 'object' && ((kv as Record<string, unknown>).command === 'emboss' || (kv as Record<string, unknown>).command === 'engrave'))) out[k] = canonicalizeCacheValue(kv, env); } return out;
};

export function buildCanonicalSubgraph(
  allNodes: readonly ModelNode[],
  sortedIndices: readonly number[],
  paramEnv: Readonly<Record<string, number>>,
  allowTerminalTranslateFactor: boolean,
  docBearings?: StudioDoc['bearings'],
  docDrives?: StudioDoc['drives'],
  docOrings?: StudioDoc['orings'],
  docRings?: StudioDoc['rings'],
  docConnectors?: StudioDoc['connectors'],
): CanonicalSubgraphSpec {
  let effectiveIndices = sortedIndices;
  let terminalShift: CanonicalSubgraphSpec['terminalShift'];

  if (allowTerminalTranslateFactor && sortedIndices.length >= 2) {
    const lastActualIdx = sortedIndices[sortedIndices.length - 1];
    const lastNode = allNodes[lastActualIdx];
    if (
      lastNode?.kind === 'translate' &&
      !lastNode.suppressed &&
      !lastNode.made &&
      lastNode.parent.side === 'solid' &&
      typeof lastNode.offset[0] === 'number' &&
      typeof lastNode.offset[1] === 'number' &&
      typeof lastNode.offset[2] === 'number' &&
      Number.isFinite(lastNode.offset[0]) &&
      Number.isFinite(lastNode.offset[1]) &&
      Number.isFinite(lastNode.offset[2])
    ) {
      const parentActualIdx = lastNode.parent.node;
      const parentPos = sortedIndices.indexOf(parentActualIdx);
      const parentNode = allNodes[parentActualIdx];
      if (parentPos >= 0 && parentNode?.kind !== 'linear-pattern') {
        // Verify no other unconsumed solid sink exists in sortedIndices[:-1]
        const consumedInBase = new Set<number>();
        for (let k = 0; k < sortedIndices.length - 1; k++) {
          const n = allNodes[sortedIndices[k]];
          for (const u of getUpstreamNodeRefs(n)) consumedInBase.add(u);
        }
        let otherSolidSinks = 0;
        for (let k = 0; k < sortedIndices.length - 1; k++) {
          const idx = sortedIndices[k];
          if (idx === parentActualIdx) continue;
          if (allNodes[idx].kind !== 'sketch' && !consumedInBase.has(idx)) {
            otherSolidSinks++;
          }
        }
        if (otherSolidSinks === 0) {
          effectiveIndices = sortedIndices.slice(0, -1);
          terminalShift = {
            translateCanonIdx: effectiveIndices.length,
            parentCanonIdx: parentPos,
            offset: [lastNode.offset[0], lastNode.offset[1], lastNode.offset[2]],
          };
        }
      }
    }
  }

  const oldToNew = new Map<number, number>();
  const actualToCanonId = new Map<string, string>();
  const canonToActualId = new Map<string, string>();

  for (let j = 0; j < effectiveIndices.length; j++) {
    const oldIdx = effectiveIndices[j];
    oldToNew.set(oldIdx, j);
    const actualId = allNodes[oldIdx]?.id ?? `n${oldIdx}`;
    const canonId = `n${j}`;
    actualToCanonId.set(actualId, canonId);
    canonToActualId.set(canonId, actualId);
  }
  if (terminalShift) {
    const trActualIdx = sortedIndices[sortedIndices.length - 1];
    const trActualId = allNodes[trActualIdx]?.id ?? `n${trActualIdx}`;
    const trCanonId = `n${terminalShift.translateCanonIdx}`;
    actualToCanonId.set(trActualId, trCanonId);
    canonToActualId.set(trCanonId, trActualId);
  }

  const canonNodes: ModelNode[] = [];
  for (let j = 0; j < effectiveIndices.length; j++) {
    const oldIdx = effectiveIndices[j];
    const origNode = allNodes[oldIdx];
    const knownParentFaces =
      origNode.kind === 'fillet' || origNode.kind === 'chamfer' || origNode.kind === 'offset-surface'
        ? lookupKnownActualFacesForParent(allNodes, origNode.parent.node, paramEnv, docBearings, docDrives, docOrings, docRings, docConnectors)
        : undefined;
    const remapped = renameNodePersistentRefs(
      remapNodeRefs(origNode, oldToNew),
      actualToCanonId,
      knownParentFaces,
    );
    canonNodes.push({ ...(remapped as Record<string, unknown>), id: `n${j}` } as ModelNode);
  }

  const originShift = !terminalShift ? normalizeCanonicalTranslation(canonNodes) : undefined;

  const refParams = new Set<string>();
  collectReferencedParams(canonNodes, paramEnv, refParams);
  const canonParams: Record<string, number> = {};
  const paramParts: string[] = [];
  if (refParams.size > 0) {
    for (const k of [...refParams].sort()) {
      if (Object.prototype.hasOwnProperty.call(paramEnv, k)) {
        canonParams[k] = paramEnv[k];
        paramParts.push(`${k}=${paramEnv[k]}`);
      }
    }
  }

  const canonBearings = collectBearingsForNodes(canonNodes, docBearings?.rows);
  const canonDrives = collectDrivesForNodes(canonNodes, docDrives?.rows);
  const canonOrings = collectOringsForNodes(canonNodes, docOrings?.rows);
  const canonRings = collectRingsForNodes(canonNodes, docRings?.rows);
  const canonConnectors = collectConnectorsForNodes(canonNodes, docConnectors?.rows);
  const canonNodesJson = JSON.stringify(canonicalizeCacheValue(canonNodes, paramEnv));
  const cacheKey = (paramParts.length > 0 ? `${canonNodesJson}|${paramParts.join('&')}` : canonNodesJson)
    + (canonBearings ? `|brg=${JSON.stringify(canonBearings.rows)}` : '') + (canonDrives ? `|drv=${JSON.stringify(canonDrives.rows)}` : '') + (canonOrings ? `|org=${JSON.stringify(canonOrings.rows)}` : '') + (canonRings ? `|rng=${JSON.stringify(canonRings.rows)}` : '') + (canonConnectors ? `|con=${JSON.stringify(canonConnectors.rows)}` : '');
  return {
    sortedIndices, canonNodes, canonParams, cacheKey, actualToCanonId, canonToActualId,
    ...(canonBearings ? { canonBearings } : {}), ...(canonDrives ? { canonDrives } : {}), ...(canonOrings ? { canonOrings } : {}), ...(canonRings ? { canonRings } : {}), ...(canonConnectors ? { canonConnectors } : {}), ...(terminalShift ? { terminalShift } : {}), ...(originShift ? { originShift } : {}),
  };
}

export function ensureComponentMassesHydrated(cached: CachedCanonicalComponent): void {
  for (const cb of cached.bodies) {
    hydrateDeferredBodyMass(cb);
  }
}

export function evaluateProbeDocDeferred(doc: StudioDoc): EvalResult {
  deferMasses(true);
  try {
    return evaluatePart(doc, 1, 8, 'probe');
  } finally {
    deferMasses(false);
  }
}

export function instantiateComponentBodies(cached: CachedCanonicalComponent, spec: CanonicalSubgraphSpec, docNodes: readonly ModelNode[]): SliceBody[] {
  const effectiveIndices = spec.terminalShift ? spec.sortedIndices.slice(0, -1) : spec.sortedIndices;
  return cached.bodies.map((cb) => {
    const canonNodeIdx = cb.ref?.node;
    const side: Side = cb.ref?.side ?? 'solid';
    if (spec.terminalShift && canonNodeIdx === spec.terminalShift.parentCanonIdx) {
      const trActualIdx = spec.sortedIndices[spec.sortedIndices.length - 1];
      return remapSliceBody(cb, spec.canonToActualId, { node: trActualIdx, side }, docNodes, spec.terminalShift.offset, cached.canonicalFaceNames);
    }
    const actualIdx = canonNodeIdx !== undefined ? effectiveIndices[canonNodeIdx] : undefined;
    return remapSliceBody(cb, spec.canonToActualId, actualIdx !== undefined ? { node: actualIdx, side } : undefined, docNodes, spec.originShift, cached.canonicalFaceNames);
  });
}

export function instantiateComponentBreps(
  cached: CachedCanonicalComponent,
  spec: CanonicalSubgraphSpec,
  docNodes: readonly ModelNode[],
): { readonly key: string; readonly refNode: number; readonly brep: Brep }[] | null {
  if (!cached.breps || cached.breps.length === 0) return null;
  const effectiveIndices = spec.terminalShift ? spec.sortedIndices.slice(0, -1) : spec.sortedIndices;
  const out: { readonly key: string; readonly refNode: number; readonly brep: Brep }[] = [];
  for (const cb of cached.breps) {
    if (spec.terminalShift && cb.refNode === spec.terminalShift.parentCanonIdx) {
      const trActualIdx = spec.sortedIndices[spec.sortedIndices.length - 1];
      out.push({
        key: bodyKey({ node: trActualIdx, side: cb.side }, docNodes),
        refNode: trActualIdx,
        brep: remapBrepComponent(cb.brep, spec.canonToActualId, spec.terminalShift.offset, cached.canonicalFaceNames),
      });
    } else {
      const actualIdx = effectiveIndices[cb.refNode];
      if (actualIdx === undefined) return null;
      out.push({
        key: bodyKey({ node: actualIdx, side: cb.side }, docNodes),
        refNode: actualIdx,
        brep: remapBrepComponent(cb.brep, spec.canonToActualId, spec.originShift, cached.canonicalFaceNames),
      });
    }
  }
  return out;
}

export function normalizeEvaluatedBodiesToCanonical(
  bodies: readonly SliceBody[],
  spec: CanonicalSubgraphSpec,
  actualNodeToCanonIdx: ReadonlyMap<number, number>,
  actualFaceNames: ReadonlySet<string>,
  actualBrepsByKey?: ReadonlyMap<string, Brep>,
): CachedCanonicalComponent {
  const canonicalFaceNames = new Set<string>();
  for (const fn of actualFaceNames) canonicalFaceNames.add(renameFaceAtom(fn, spec.actualToCanonId));
  const canonBreps: CachedCanonicalBrep[] = [];
  let brepsComplete = Boolean(actualBrepsByKey && actualBrepsByKey.size > 0);
  const canonBodies = bodies.map((b) => {
    const actualIdx = b.ref?.node;
    const side: Side = b.ref?.side ?? 'solid';
    const rawBrep = actualBrepsByKey?.get(b.key);
    if (spec.terminalShift && actualIdx === spec.sortedIndices[spec.sortedIndices.length - 1]) {
      const negOffset: [number, number, number] = [-spec.terminalShift.offset[0], -spec.terminalShift.offset[1], -spec.terminalShift.offset[2]];
      if (rawBrep) {
        canonBreps.push({
          refNode: spec.terminalShift.parentCanonIdx,
          side,
          brep: remapBrepComponent(rawBrep, spec.actualToCanonId, negOffset, actualFaceNames),
        });
      } else {
        brepsComplete = false;
      }
      return remapSliceBody(b, spec.actualToCanonId, { node: spec.terminalShift.parentCanonIdx, side }, spec.canonNodes, negOffset, actualFaceNames);
    }
    const negOriginShift: [number, number, number] | undefined = spec.originShift
      ? [-spec.originShift[0], -spec.originShift[1], -spec.originShift[2]]
      : undefined;
    const canonIdx = actualIdx !== undefined ? actualNodeToCanonIdx.get(actualIdx) : undefined;
    if (rawBrep && canonIdx !== undefined) {
      canonBreps.push({
        refNode: canonIdx,
        side,
        brep: remapBrepComponent(rawBrep, spec.actualToCanonId, negOriginShift, actualFaceNames),
      });
    } else {
      brepsComplete = false;
    }
    return remapSliceBody(b, spec.actualToCanonId, canonIdx !== undefined ? { node: canonIdx, side } : undefined, spec.canonNodes, negOriginShift, actualFaceNames);
  });
  return { bodies: canonBodies, ...(brepsComplete && canonBreps.length > 0 ? { breps: canonBreps } : {}), canonicalFaceNames };
}

/**
 * Evaluates a BaroCAD-compiled `StudioDoc` by partitioning its independent node DAG components
 * and reusing structurally identical components from `COMPONENT_EVAL_LRU` (#5553).
 */
/**
 * Excludes tool sheets consumed by `replace-face` (`consume=true` default, #5866)
 * from evaluated body output without mutating cached component arrays.
 */
export function filterConsumedReplaceFaceSheets(doc: StudioDoc, res: EvalResult): EvalResult {
  if (!res.ok || !doc.bodies || Object.keys(doc.bodies).length === 0) return res;
  const sheetNodes = new Set<number>();
  for (const node of doc.nodes) {
    if (node.kind === 'replace-face' && node.sheet && node.consume !== false) sheetNodes.add(node.sheet.node);
  }
  if (sheetNodes.size === 0) return res;
  const filtered = res.bodies.filter(
    (b) => !(b.ref !== undefined && sheetNodes.has(b.ref.node) && !doc.bodies![b.key]),
  );
  return filtered.length === res.bodies.length ? res : { ...res, bodies: filtered };
}

export function partitionDocumentSpecs(doc: StudioDoc): CanonicalSubgraphSpec[] {
  const n = doc.nodes.length;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let c = x;
    while (c !== r) {
      const nxt = parent[c];
      parent[c] = r;
      c = nxt;
    }
    return r;
  };
  for (let i = 0; i < n; i++) {
    for (const u of getUpstreamNodeRefs(doc.nodes[i])) {
      if (u >= 0 && u < n) {
        const ri = find(i);
        const ru = find(u);
        if (ri !== ru) parent[Math.max(ri, ru)] = Math.min(ri, ru);
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let arr = groups.get(r);
    if (!arr) { arr = []; groups.set(r, arr); }
    arr.push(i);
  }
  const specs: CanonicalSubgraphSpec[] = [];
  for (const indices of groups.values()) {
    if (!indices.some((idx) => doc.nodes[idx].kind !== 'sketch')) continue;
    specs.push(buildCanonicalSubgraph(doc.nodes, indices, doc.parameters ?? {}, true, doc.bearings, doc.drives, doc.orings, doc.rings, doc.connectors));
  }
  return specs;
}

export function evaluateCanonicalSpecToCache(sp: CanonicalSubgraphSpec): { readonly ok: true; readonly entry: CachedCanonicalComponent } | { readonly ok: false; readonly evalResult: EvalResult } {
  const canonSubDoc = prefixDoc(
    { ...emptyDoc(), parameters: sp.canonParams, nodes: sp.canonNodes, ...(sp.canonBearings ? { bearings: sp.canonBearings } : {}), ...(sp.canonDrives ? { drives: sp.canonDrives } : {}), ...(sp.canonOrings ? { orings: sp.canonOrings } : {}), ...(sp.canonRings ? { rings: sp.canonRings } : {}), ...(sp.canonConnectors ? { connectors: sp.canonConnectors } : {}) },
    sp.canonNodes.length,
  );
  const missRes = evaluateProbeDocDeferred(canonSubDoc);
  if (!missRes.ok) {
    const feat = (missRes.error as { feature?: unknown })?.feature;
    const mapped = typeof feat === 'string' ? sp.canonToActualId.get(feat) : undefined;
    return { ok: false, evalResult: mapped ? { ...missRes, error: { ...missRes.error, feature: mapped } } : missRes };
  }
  const { breps, canonicalFaceNames } = collectCanonicalBrepsAndFaces(canonSubDoc);
  const entry: CachedCanonicalComponent = { bodies: missRes.bodies, ...(breps ? { breps } : {}), canonicalFaceNames };
  lruSet(COMPONENT_EVAL_LRU, sp.cacheKey, entry);
  return { ok: true, entry };
}
