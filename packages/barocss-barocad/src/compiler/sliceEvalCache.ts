import { bodyKey, bodyNodeOf, emptyDoc, prefixDoc, type BodyRef, type ModelNode, type Side, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, partBreps, type Brep, type EvalResult } from '@barocss/cad-model/engine';
import type { BarocadMaterialDef, BarocadSkippedBlend } from '../types.js';
import { formatKernelEvalError, parseColor, parseIdent } from './parseHelpers.js';
import { collectBearingsForNodes, collectDrivesForNodes, collectOringsForNodes, getUpstreamNodeRefs, remapNodeRefs } from './pathAndSweepBuilders.js';
import { collectRingsForNodes } from './wave7bMechanicalBuilders.js';
import { collectConnectorsForNodes } from './sheetAndFrameExtBuilders.js';
import { remapBrepComponent, remapSliceBody, renameFaceAtom, renameNodePersistentRefs } from './sliceMeshRemap.js';
import {
  GRAZING_MICRO_SHIFTS_MM, GRAZING_SUBTRACT_ERROR_RE,
  type NodeOriginRecord, type SliceBody, type SliceEvaluatorContext, type SliceResult,
} from './types.js';

const MAX_STRUCTURAL_CACHE_ENTRIES = 512;

function nowMs(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

interface CachedCanonicalBrep {
  readonly refNode: number;
  readonly side: Side;
  readonly brep: Brep;
}

interface CachedCanonicalComponent {
  readonly bodies: readonly SliceBody[];
  readonly breps?: readonly CachedCanonicalBrep[];
  readonly canonicalFaceNames?: ReadonlySet<string>;
}

const COMPONENT_EVAL_LRU = new Map<string, CachedCanonicalComponent>();
const SLICE_PROBE_LRU = new Map<string, { readonly ok: true } | { readonly ok: false; readonly errorMessage: string }>();

function lruGet<V>(cache: Map<string, V>, key: string): V | undefined {
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

function lruSet<V>(cache: Map<string, V>, key: string, val: V): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, val);
  while (cache.size > MAX_STRUCTURAL_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function collectBrepDataByBodyKey(doc: StudioDoc): {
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

function collectCanonicalBrepsAndFaces(doc: StudioDoc): {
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

function collectReferencedParams(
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

function collectUpstreamIndicesInNodes(allNodes: readonly ModelNode[], rootIdx: number): number[] {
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

function lookupKnownActualFacesForParent(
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

interface CanonicalSubgraphSpec {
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
}

function buildCanonicalSubgraph(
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
  const cacheKey = (paramParts.length > 0 ? `${JSON.stringify(canonNodes)}|${paramParts.join('&')}` : JSON.stringify(canonNodes))
    + (canonBearings ? `|brg=${JSON.stringify(canonBearings.rows)}` : '') + (canonDrives ? `|drv=${JSON.stringify(canonDrives.rows)}` : '') + (canonOrings ? `|org=${JSON.stringify(canonOrings.rows)}` : '') + (canonRings ? `|rng=${JSON.stringify(canonRings.rows)}` : '') + (canonConnectors ? `|con=${JSON.stringify(canonConnectors.rows)}` : '');
  return {
    sortedIndices, canonNodes, canonParams, cacheKey, actualToCanonId, canonToActualId,
    ...(canonBearings ? { canonBearings } : {}), ...(canonDrives ? { canonDrives } : {}), ...(canonOrings ? { canonOrings } : {}), ...(canonRings ? { canonRings } : {}), ...(canonConnectors ? { canonConnectors } : {}), ...(terminalShift ? { terminalShift } : {}),
  };
}

function instantiateComponentBodies(cached: CachedCanonicalComponent, spec: CanonicalSubgraphSpec, docNodes: readonly ModelNode[]): SliceBody[] {
  const effectiveIndices = spec.terminalShift ? spec.sortedIndices.slice(0, -1) : spec.sortedIndices;
  return cached.bodies.map((cb) => {
    const canonNodeIdx = cb.ref?.node;
    const side: Side = cb.ref?.side ?? 'solid';
    if (spec.terminalShift && canonNodeIdx === spec.terminalShift.parentCanonIdx) {
      const trActualIdx = spec.sortedIndices[spec.sortedIndices.length - 1];
      return remapSliceBody(cb, spec.canonToActualId, { node: trActualIdx, side }, docNodes, spec.terminalShift.offset, cached.canonicalFaceNames);
    }
    const actualIdx = canonNodeIdx !== undefined ? effectiveIndices[canonNodeIdx] : undefined;
    return remapSliceBody(cb, spec.canonToActualId, actualIdx !== undefined ? { node: actualIdx, side } : undefined, docNodes, undefined, cached.canonicalFaceNames);
  });
}

function instantiateComponentBreps(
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
        brep: remapBrepComponent(cb.brep, spec.canonToActualId, undefined, cached.canonicalFaceNames),
      });
    }
  }
  return out;
}

function normalizeEvaluatedBodiesToCanonical(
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
    const canonIdx = actualIdx !== undefined ? actualNodeToCanonIdx.get(actualIdx) : undefined;
    if (rawBrep && canonIdx !== undefined) {
      canonBreps.push({
        refNode: canonIdx,
        side,
        brep: remapBrepComponent(rawBrep, spec.actualToCanonId, undefined, actualFaceNames),
      });
    } else {
      brepsComplete = false;
    }
    return remapSliceBody(b, spec.actualToCanonId, canonIdx !== undefined ? { node: canonIdx, side } : undefined, spec.canonNodes, undefined, actualFaceNames);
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
function filterConsumedReplaceFaceSheets(doc: StudioDoc, res: EvalResult): EvalResult {
  if (!res.ok || !doc.bodies || Object.keys(doc.bodies).length === 0) return res;
  const sheetNodes = new Set<number>();
  for (const node of doc.nodes) {
    if (node.kind === 'replace-face' && node.sheet) sheetNodes.add(node.sheet.node);
  }
  if (sheetNodes.size === 0) return res;
  const filtered = res.bodies.filter(
    (b) => !(b.ref !== undefined && sheetNodes.has(b.ref.node) && !doc.bodies![b.key]),
  );
  return filtered.length === res.bodies.length ? res : { ...res, bodies: filtered };
}

function partitionDocumentSpecs(doc: StudioDoc): CanonicalSubgraphSpec[] {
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

function evaluateCanonicalSpecToCache(sp: CanonicalSubgraphSpec): { readonly ok: true; readonly entry: CachedCanonicalComponent } | { readonly ok: false; readonly evalResult: EvalResult } {
  const canonSubDoc = prefixDoc(
    { ...emptyDoc(), parameters: sp.canonParams, nodes: sp.canonNodes, ...(sp.canonBearings ? { bearings: sp.canonBearings } : {}), ...(sp.canonDrives ? { drives: sp.canonDrives } : {}), ...(sp.canonOrings ? { orings: sp.canonOrings } : {}), ...(sp.canonRings ? { rings: sp.canonRings } : {}), ...(sp.canonConnectors ? { connectors: sp.canonConnectors } : {}) },
    sp.canonNodes.length,
  );
  const missRes = evaluateDoc(canonSubDoc, 1);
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

export function evaluateBarocadDocCached(doc: StudioDoc): EvalResult {
  const t0 = nowMs();
  const n = doc.nodes.length;
  if (n === 0) return evaluateDoc(doc, 1);

  const specs = partitionDocumentSpecs(doc);
  if (specs.length === 0) return evaluateDoc(doc, 1);

  const hits = new Array<CachedCanonicalComponent | undefined>(specs.length);
  let hitCount = 0;
  const uniqueMissByKey = new Map<string, number>();
  for (let c = 0; c < specs.length; c++) {
    const cached = lruGet(COMPONENT_EVAL_LRU, specs[c].cacheKey);
    if (cached) {
      hits[c] = cached;
      hitCount++;
    } else if (!uniqueMissByKey.has(specs[c].cacheKey)) {
      uniqueMissByKey.set(specs[c].cacheKey, c);
    }
  }

  // Fast-path 1: 100% cache hit -> zero kernel evaluations
  if (hitCount === specs.length) {
    const allBodies: SliceBody[] = [];
    for (let c = 0; c < specs.length; c++) {
      allBodies.push(...instantiateComponentBodies(hits[c]!, specs[c], doc.nodes));
    }
    allBodies.sort((a, b) => (a.ref?.node ?? 0) - (b.ref?.node ?? 0));
    return filterConsumedReplaceFaceSheets(doc, {
      ok: true,
      revision: 1,
      bodies: allBodies,
      wallTime: (nowMs() - t0) / 1000,
    });
  }

  // Fast-path 2: 0% cache hit AND no duplicate components -> run 1 direct evaluateDoc(doc, 1) and seed LRU
  if (hitCount === 0 && uniqueMissByKey.size === specs.length) {
    const fullRes = evaluateDoc(doc, 1);
    if (!fullRes.ok) return fullRes;
    const { facesByKey, brepByKey } = collectBrepDataByBodyKey(doc);
    const compOfNode = new Int32Array(n).fill(-1);
    const actualToCanonPerComp: Map<number, number>[] = specs.map((sp, cIdx) => {
      const m = new Map<number, number>();
      const eff = sp.terminalShift ? sp.sortedIndices.slice(0, -1) : sp.sortedIndices;
      for (let j = 0; j < eff.length; j++) {
        compOfNode[eff[j]] = cIdx;
        m.set(eff[j], j);
      }
      if (sp.terminalShift) {
        compOfNode[sp.sortedIndices[sp.sortedIndices.length - 1]] = cIdx;
      }
      return m;
    });
    const bodiesPerComp: SliceBody[][] = Array.from({ length: specs.length }, () => []);
    for (const b of fullRes.bodies) {
      const cIdx = b.ref !== undefined && b.ref.node >= 0 && b.ref.node < n ? compOfNode[b.ref.node] : -1;
      if (cIdx >= 0) bodiesPerComp[cIdx].push(b);
    }
    for (let c = 0; c < specs.length; c++) {
      if (bodiesPerComp[c].length > 0) {
        const compActualFaces = new Set<string>();
        for (const b of bodiesPerComp[c]) {
          const bf = facesByKey.get(b.key);
          if (bf) {
            for (const fn of bf) compActualFaces.add(fn);
          }
        }
        lruSet(
          COMPONENT_EVAL_LRU,
          specs[c].cacheKey,
          normalizeEvaluatedBodiesToCanonical(
            bodiesPerComp[c],
            specs[c],
            actualToCanonPerComp[c],
            compActualFaces,
            brepByKey,
          ),
        );
      }
    }
    return filterConsumedReplaceFaceSheets(doc, fullRes);
  }

  // Fast-path 3: Partial cache hit OR duplicate components -> evaluate each unique missing canonical subgraph once in its canonical namespace.
  const evaluatedThisCall = new Map<string, CachedCanonicalComponent>();
  for (const repCompIdx of uniqueMissByKey.values()) {
    const sp = specs[repCompIdx];
    const evalOut = evaluateCanonicalSpecToCache(sp);
    if (!evalOut.ok) return evalOut.evalResult;
    evaluatedThisCall.set(sp.cacheKey, evalOut.entry);
  }

  const allBodies: SliceBody[] = [];
  for (let c = 0; c < specs.length; c++) {
    const cached = hits[c] ?? evaluatedThisCall.get(specs[c].cacheKey) ?? COMPONENT_EVAL_LRU.get(specs[c].cacheKey);
    if (!cached) {
      return {
        ok: false,
        revision: 1,
        error: {
          title: 'Internal component cache miss',
          hint: 'Retry compiling the document so the missing component is evaluated directly.',
          detail: `Internal component cache miss during evaluation (component ${c})`,
        },
        wallTime: (nowMs() - t0) / 1000,
      };
    }
    allBodies.push(...instantiateComponentBodies(cached, specs[c], doc.nodes));
  }
  allBodies.sort((a, b) => (a.ref?.node ?? 0) - (b.ref?.node ?? 0));
  return filterConsumedReplaceFaceSheets(doc, {
    ok: true,
    revision: 1,
    bodies: allBodies,
    wallTime: (nowMs() - t0) / 1000,
  });
}

/**
 * Returns evaluated B-Reps for every solid output of a BaroCAD-compiled `StudioDoc` by reusing
 * per-component canonical B-Reps from `COMPONENT_EVAL_LRU` instead of re-evaluating the entire
 * multi-part assembly through `partBreps(doc)`. Falls back cleanly to `partBreps(doc)` when
 * placed `doc.instances` or non-B-Rep fallback bodies are present (#6248).
 */
export function partBrepsBarocadDocCached(doc: StudioDoc): { key: string; brep: Brep }[] {
  if (doc.nodes.length === 0 || (doc.instances && doc.instances.length > 0)) {
    return partBreps(doc);
  }
  const specs = partitionDocumentSpecs(doc);
  if (specs.length === 0) return partBreps(doc);

  const sheetNodes = new Set<number>();
  if (doc.bodies && Object.keys(doc.bodies).length > 0) {
    for (const node of doc.nodes) {
      if (node.kind === 'replace-face' && node.sheet) sheetNodes.add(node.sheet.node);
    }
  }

  const out: { readonly key: string; readonly refNode: number; readonly brep: Brep }[] = [];
  for (let c = 0; c < specs.length; c++) {
    const sp = specs[c];
    let cached = lruGet(COMPONENT_EVAL_LRU, sp.cacheKey);
    if (!cached || !cached.breps) {
      const evalOut = evaluateCanonicalSpecToCache(sp);
      if (!evalOut.ok || !evalOut.entry.breps) return partBreps(doc);
      cached = evalOut.entry;
    }
    const instBreps = instantiateComponentBreps(cached, sp, doc.nodes);
    if (!instBreps) return partBreps(doc);
    for (const item of instBreps) {
      if (sheetNodes.size > 0 && sheetNodes.has(item.refNode) && !doc.bodies?.[item.key]) continue;
      out.push(item);
    }
  }
  out.sort((a, b) => a.refNode - b.refNode);
  return out.map(({ key, brep }) => ({ key, brep }));
}

function getUpstreamComponentCached(
  doc: StudioDoc,
  nodeIdx: number,
): { readonly spec: CanonicalSubgraphSpec; readonly entry: CachedCanonicalComponent } | undefined {
  if (nodeIdx < 0 || nodeIdx >= doc.nodes.length) return undefined;
  const sorted = collectUpstreamIndicesInNodes(doc.nodes, nodeIdx);
  if (sorted.length === 0) return undefined;
  const spec = buildCanonicalSubgraph(
    doc.nodes, sorted, doc.parameters ?? {}, true,
    doc.bearings, doc.drives, doc.orings, doc.rings, doc.connectors,
  );
  let entry = lruGet(COMPONENT_EVAL_LRU, spec.cacheKey);
  if (!entry) {
    const evalOut = evaluateCanonicalSpecToCache(spec);
    if (!evalOut.ok) return undefined;
    entry = evalOut.entry;
  }
  return { spec, entry };
}

/** O(1)-component cached evaluation of a single parent body ref inside a multi-part `StudioDoc` (#6248). */
export function evaluateNodeParentBodyCached(doc: StudioDoc, parentRef: BodyRef): SliceBody | undefined {
  const hit = getUpstreamComponentCached(doc, parentRef.node);
  if (!hit) return undefined;
  const bodies = instantiateComponentBodies(hit.entry, hit.spec, doc.nodes);
  const targetKey = bodyKey(parentRef, doc.nodes);
  return bodies.find((b) => b.key === targetKey) ?? (bodies.length === 1 ? bodies[0] : undefined);
}

/** O(1)-component cached B-Rep lookup for a single parent body ref inside a multi-part `StudioDoc` (#6248). */
export function getNodeParentBrepCached(doc: StudioDoc, parentRef: BodyRef): Brep | undefined {
  const hit = getUpstreamComponentCached(doc, parentRef.node);
  if (!hit) return undefined;
  let entry = hit.entry;
  if (!entry.breps) {
    const evalOut = evaluateCanonicalSpecToCache(hit.spec);
    if (!evalOut.ok || !evalOut.entry.breps) return undefined;
    entry = evalOut.entry;
  }
  const breps = instantiateComponentBreps(entry, hit.spec, doc.nodes);
  if (!breps) return undefined;
  const targetKey = bodyKey(parentRef, doc.nodes);
  return (breps.find((e) => e.key === targetKey) ?? (breps.length === 1 ? breps[0] : undefined))?.brep;
}

export function createSliceEvaluatorContext(
  nodes: ModelNode[],
  paramEnv: Record<string, number>,
  warnings: string[],
  materialsMap: Map<string, BarocadMaterialDef>,
  bearingRowsMap?: ReadonlyMap<string, NonNullable<StudioDoc['bearings']>['rows'][number]>,
  driveRowsMap?: ReadonlyMap<string, NonNullable<StudioDoc['drives']>['rows'][number]>,
  oringRowsMap?: ReadonlyMap<string, NonNullable<StudioDoc['orings']>['rows'][number]>,
  ringRowsMap?: ReadonlyMap<string, NonNullable<StudioDoc['rings']>['rows'][number]>,
  connectorRowsMap?: ReadonlyMap<string, NonNullable<StudioDoc['connectors']>['rows'][number]>,
  skippedBlends: BarocadSkippedBlend[] = [],
): SliceEvaluatorContext {
  const nodeOrigins = new Map<number, NodeOriginRecord>();
  let currentOrigin: NodeOriginRecord | undefined;
  const setCurrentOrigin = (origin: NodeOriginRecord | undefined): void => {
    currentOrigin = origin;
  };
  const pushNode = (node: ModelNode): number => {
    nodes.push(node);
    const idx = nodes.length - 1;
    if (currentOrigin) nodeOrigins.set(idx, currentOrigin);
    return idx;
  };

  const sliceCache = new Map<string, SliceResult>();

  const collectUpstreamSorted = (rootIndices: readonly number[], extraNode?: ModelNode): number[] => {
    const visited = new Set<number>();
    const stack: number[] = [...rootIndices];
    if (extraNode) {
      for (const ref of getUpstreamNodeRefs(extraNode)) stack.push(ref);
    }
    while (stack.length > 0) {
      const idx = stack.pop()!;
      if (idx < 0 || idx >= nodes.length || visited.has(idx)) continue;
      visited.add(idx);
      for (const ref of getUpstreamNodeRefs(nodes[idx])) {
        if (!visited.has(ref)) stack.push(ref);
      }
    }
    return [...visited].sort((a, b) => a - b);
  };

  const buildNodeSliceDoc = (
    rootIndices: readonly number[],
    extraNode?: ModelNode,
  ): { subDoc: StudioDoc; targetIdx: number; targetKey: string } => {
    const sorted = collectUpstreamSorted(rootIndices, extraNode);
    const oldToNew = new Map<number, number>();
    const subNodes: ModelNode[] = [];
    for (const oldIdx of sorted) {
      oldToNew.set(oldIdx, subNodes.length);
      const remapped = remapNodeRefs(nodes[oldIdx], oldToNew);
      const id = nodes[oldIdx]?.id ?? `n${oldIdx}`;
      subNodes.push({ ...(remapped as Record<string, unknown>), id } as ModelNode);
    }
    let targetIdx: number;
    if (extraNode) {
      const remappedExtra = remapNodeRefs(extraNode, oldToNew);
      const id = extraNode.id ?? `n${nodes.length}`;
      subNodes.push({ ...(remappedExtra as Record<string, unknown>), id } as ModelNode);
      targetIdx = subNodes.length - 1;
    } else {
      targetIdx = oldToNew.get(rootIndices[0])!;
    }
    const subBearings = collectBearingsForNodes(subNodes, bearingRowsMap), subDrives = collectDrivesForNodes(subNodes, driveRowsMap), subOrings = collectOringsForNodes(subNodes, oringRowsMap), subRings = collectRingsForNodes(subNodes, ringRowsMap), subConnectors = collectConnectorsForNodes(subNodes, connectorRowsMap);
    const subDoc = prefixDoc({ ...emptyDoc(), parameters: { ...paramEnv }, nodes: subNodes, ...(subBearings ? { bearings: subBearings } : {}), ...(subDrives ? { drives: subDrives } : {}), ...(subOrings ? { orings: subOrings } : {}), ...(subRings ? { rings: subRings } : {}), ...(subConnectors ? { connectors: subConnectors } : {}) }, subNodes.length);
    const targetKey = bodyKey({ node: targetIdx, side: 'solid' }, subDoc.nodes);
    return { subDoc, targetIdx, targetKey };
  };

  const evaluateCanonicalSlice = (
    sorted: readonly number[],
    targetOldIdx: number,
    tempNodes: readonly ModelNode[],
    side: Side = 'solid',
  ): SliceResult => {
    const sliceNodes = sorted.map((idx) => tempNodes[idx]);
    const spec = buildCanonicalSubgraph(tempNodes, sorted, paramEnv, true, collectBearingsForNodes(sliceNodes, bearingRowsMap), collectDrivesForNodes(sliceNodes, driveRowsMap), collectOringsForNodes(sliceNodes, oringRowsMap), collectRingsForNodes(sliceNodes, ringRowsMap), collectConnectorsForNodes(sliceNodes, connectorRowsMap));
    const cachedProbe = lruGet(SLICE_PROBE_LRU, spec.cacheKey);
    if (cachedProbe) {
      if (!cachedProbe.ok) return cachedProbe;
      const compCached = lruGet(COMPONENT_EVAL_LRU, spec.cacheKey);
      if (compCached) {
        const bodies = instantiateComponentBodies(compCached, spec, tempNodes);
        const expectedKey = bodyKey({ node: targetOldIdx, side }, tempNodes);
        const hitBody = bodies.find((b) => b.key === expectedKey) ?? bodies[0];
        if (hitBody) return { ok: true, body: hitBody };
      }
    }

    const canonSubDoc = prefixDoc(
      { ...emptyDoc(), parameters: spec.canonParams, nodes: spec.canonNodes, ...(spec.canonBearings ? { bearings: spec.canonBearings } : {}), ...(spec.canonDrives ? { drives: spec.canonDrives } : {}), ...(spec.canonOrings ? { orings: spec.canonOrings } : {}), ...(spec.canonRings ? { rings: spec.canonRings } : {}), ...(spec.canonConnectors ? { connectors: spec.canonConnectors } : {}) },
      spec.canonNodes.length,
    );
    const probeEval = evaluateDoc(canonSubDoc, 1);
    if (!probeEval.ok) {
      const fail: SliceResult = { ok: false, errorMessage: formatKernelEvalError(probeEval.error) };
      lruSet(SLICE_PROBE_LRU, spec.cacheKey, fail);
      return fail;
    }
    if (probeEval.bodies.length === 0) {
      const emptyFail: SliceResult = { ok: false, errorMessage: 'Operation produced 0 solid bodies' };
      lruSet(SLICE_PROBE_LRU, spec.cacheKey, emptyFail);
      return emptyFail;
    }

    const { breps, canonicalFaceNames } = collectCanonicalBrepsAndFaces(canonSubDoc);
    const canonComp: CachedCanonicalComponent = { bodies: probeEval.bodies, ...(breps ? { breps } : {}), canonicalFaceNames };
    lruSet(COMPONENT_EVAL_LRU, spec.cacheKey, canonComp);
    lruSet(SLICE_PROBE_LRU, spec.cacheKey, { ok: true });

    const bodies = instantiateComponentBodies(canonComp, spec, tempNodes);
    const expectedKey = bodyKey({ node: targetOldIdx, side }, tempNodes);
    const targetBody = bodies.find((b) => b.key === expectedKey) ?? bodies[0];
    return targetBody
      ? { ok: true, body: targetBody }
      : { ok: false, errorMessage: 'Target body produced 0 solid bodies' };
  };

  const evaluateTargetSlice = (targetNodeIdx: number, side: Side = 'solid'): SliceResult => {
    const cacheKey = `${targetNodeIdx}:${side}`;
    const cached = sliceCache.get(cacheKey);
    if (cached) return cached;
    const sorted = collectUpstreamSorted([targetNodeIdx]);
    const result = evaluateCanonicalSlice(sorted, targetNodeIdx, nodes, side);
    sliceCache.set(cacheKey, result);
    return result;
  };

  const tryExtraNodeSlice = (extraNode: ModelNode): SliceResult => {
    const extraIdx = nodes.length;
    const sorted = [...collectUpstreamSorted([], extraNode), extraIdx];
    const tempNodes = [...nodes, extraNode];
    return evaluateCanonicalSlice(sorted, extraIdx, tempNodes);
  };

  const isWatertightSliceBody = (body: SliceBody): boolean =>
    Boolean(
      body.mesh &&
        body.mesh.positions.length > 0 &&
        (body.volume === null || (Number.isFinite(body.volume) && body.volume > 0)) &&
        body.mesh.edges.every((e) => !e.boundary),
    );

  const pushRobustDifferenceNode = (
    parentNodeIdx: number,
    toolNodeIdx: number,
    toolId: string,
  ): number => {
    const baseDiffNode: ModelNode = {
      kind: 'difference',
      parent: { node: parentNodeIdx, side: 'solid' },
      tool: { node: toolNodeIdx, side: 'solid' },
    };
    const baseProbe = tryExtraNodeSlice(baseDiffNode);
    if (baseProbe.ok && isWatertightSliceBody(baseProbe.body)) {
      const diffIdx = pushNode(baseDiffNode);
      sliceCache.set(`${diffIdx}:solid`, { ok: true, body: baseProbe.body });
      return diffIdx;
    }
    if (!baseProbe.ok && GRAZING_SUBTRACT_ERROR_RE.test(baseProbe.errorMessage)) {
      const parentSlice = evaluateTargetSlice(parentNodeIdx);
      if (parentSlice.ok) {
        for (const delta of GRAZING_MICRO_SHIFTS_MM) {
          const shiftedToolIdx = pushNode({
            kind: 'translate',
            parent: { node: toolNodeIdx, side: 'solid' },
            offset: [delta[0], delta[1], delta[2]],
          });
          const shiftedDiffNode: ModelNode = {
            kind: 'difference',
            parent: { node: parentNodeIdx, side: 'solid' },
            tool: { node: shiftedToolIdx, side: 'solid' },
          };
          const shiftedProbe = tryExtraNodeSlice(shiftedDiffNode);
          if (shiftedProbe.ok && isWatertightSliceBody(shiftedProbe.body)) {
            const diffIdx = pushNode(shiftedDiffNode);
            sliceCache.set(`${diffIdx}:solid`, { ok: true, body: shiftedProbe.body });
            warnings.push(
              `Auto-shifted grazing subtract tool "${toolId}" by 0.025 mm to resolve tangent boundary contact`,
            );
            return diffIdx;
          }
          nodes.pop();
        }
      }
    }
    return pushNode(baseDiffNode);
  };

  const applyTransforms = (
    startIdx: number,
    rot: [number, number, number],
    at: [number, number, number],
    startSide: Side = 'solid',
  ): number => {
    let cur = startIdx;
    let curSide: Side = startSide;
    const axes: readonly ['x' | 'y' | 'z', number][] = [['x', rot[0]], ['y', rot[1]], ['z', rot[2]]];
    for (const [axis, angle] of axes) {
      if (Math.abs(angle) > 1e-6) {
        cur = pushNode({ kind: 'rotate', parent: { node: cur, side: curSide }, axis, angle, pivot: [0, 0, 0] });
        curSide = 'solid';
      }
    }
    if (Math.abs(at[0]) > 1e-6 || Math.abs(at[1]) > 1e-6 || Math.abs(at[2]) > 1e-6) {
      cur = pushNode({ kind: 'translate', parent: { node: cur, side: curSide }, offset: at });
    }
    return cur;
  };

  const resolveAppearance = (
    kv: Record<string, string>,
    scope: { defaultColor?: string; defaultMaterial?: BarocadMaterialDef },
  ): { color?: string; material?: BarocadMaterialDef } => {
    const matName = parseIdent(kv.material);
    const mat = matName ? materialsMap.get(matName) : undefined;
    if (matName && !mat) {
      throw new Error(`Unknown material "${matName}"`);
    }
    const explicitColor = parseColor(kv.color);
    const resolvedMat = mat ?? scope.defaultMaterial;
    const color = explicitColor ?? resolvedMat?.base ?? scope.defaultColor;
    return { color, material: resolvedMat };
  };

  const getTargetBrep = (targetNodeIdx: number, side: Side = 'solid'): Brep | undefined => {
    if (targetNodeIdx < 0 || targetNodeIdx >= nodes.length) return undefined;
    const sorted = collectUpstreamSorted([targetNodeIdx]);
    if (sorted.length === 0) return undefined;
    const sliceNodes = sorted.map((idx) => nodes[idx]);
    const spec = buildCanonicalSubgraph(
      nodes, sorted, paramEnv, true,
      collectBearingsForNodes(sliceNodes, bearingRowsMap),
      collectDrivesForNodes(sliceNodes, driveRowsMap),
      collectOringsForNodes(sliceNodes, oringRowsMap),
      collectRingsForNodes(sliceNodes, ringRowsMap),
      collectConnectorsForNodes(sliceNodes, connectorRowsMap),
    );
    let entry = lruGet(COMPONENT_EVAL_LRU, spec.cacheKey);
    if (!entry || !entry.breps) {
      const evalOut = evaluateCanonicalSpecToCache(spec);
      if (!evalOut.ok || !evalOut.entry.breps) return undefined;
      entry = evalOut.entry;
    }
    const breps = instantiateComponentBreps(entry, spec, nodes);
    if (!breps) return undefined;
    const targetKey = bodyKey({ node: targetNodeIdx, side }, nodes);
    return (breps.find((e) => e.key === targetKey) ?? (breps.length === 1 ? breps[0] : undefined))?.brep;
  };

  return {
    nodes,
    paramEnv,
    warnings,
    skippedBlends,
    materialsMap,
    nodeOrigins,
    setCurrentOrigin,
    pushNode,
    buildNodeSliceDoc,
    evaluateTargetSlice,
    getTargetBrep,
    invalidateSliceCache: (targetNodeIdx: number) => {
      const prefix = `${targetNodeIdx}:`;
      for (const k of [...sliceCache.keys()]) {
        if (k.startsWith(prefix)) sliceCache.delete(k);
      }
    },
    tryExtraNodeSlice,
    pushRobustDifferenceNode,
    applyTransforms,
    resolveAppearance,
  };
}
