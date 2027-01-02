import { nowMs } from '../sharedHelpers.js';
import { bodyKey, emptyDoc, prefixDoc, type BodyRef, type ModelNode, type Side, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, partBreps, type Brep, type EvalResult } from '@barocss/cad-model/engine';
import type { BarocadMaterialDef, BarocadSkippedBlend } from '../types.js';
import { formatKernelEvalError, parseColor, parseIdent } from './parseHelpers.js';
import { collectBearingsForNodes, collectDrivesForNodes, collectOringsForNodes, getUpstreamNodeRefs, remapNodeRefs } from './pathAndSweepBuilders.js';
import { collectRingsForNodes } from './retainingHardwareBuilders.js';
import { collectConnectorsForNodes } from './sheetAndFrameExtBuilders.js';
import { renameNodePersistentRefs } from './sliceMeshRemap.js';
import {
  COMPONENT_EVAL_LRU,
  SLICE_PROBE_LRU,
  buildCanonicalSubgraph,
  collectBrepDataByBodyKey,
  collectCanonicalBrepsAndFaces,
  collectReferencedParams,
  collectUpstreamIndicesInNodes,
  ensureComponentMassesHydrated,
  evaluateCanonicalSpecToCache,
  evaluateProbeDocDeferred,
  filterConsumedReplaceFaceSheets,
  instantiateComponentBodies,
  instantiateComponentBreps,
  lookupKnownActualFacesForParent,
  lruGet,
  lruSet,
  normalizeCanonicalTranslation,
  normalizeEvaluatedBodiesToCanonical,
  partitionDocumentSpecs,
  type CachedCanonicalComponent,
  type CanonicalSubgraphSpec,
} from './sliceCanonicalSubgraph.js';
import {
  GRAZING_MICRO_SHIFTS_MM, GRAZING_SUBTRACT_ERROR_RE,
  type NodeOriginRecord, type SliceBody, type SliceEvaluatorContext, type SliceResult,
} from './types.js';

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
      ensureComponentMassesHydrated(hits[c]!);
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
    ensureComponentMassesHydrated(cached);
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
      if (node.kind === 'replace-face' && node.sheet && node.consume !== false) sheetNodes.add(node.sheet.node);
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
  let pendingPromotableProbe: {
    readonly expectedIdx: number;
    readonly extraNode: ModelNode;
    readonly extraNodeJson: string;
    readonly body: SliceBody;
  } | undefined;

  const sliceCache = new Map<string, SliceResult>();

  const pushNode = (node: ModelNode): number => {
    const promotable = pendingPromotableProbe;
    pendingPromotableProbe = undefined;
    nodes.push(node);
    const idx = nodes.length - 1;
    if (currentOrigin) nodeOrigins.set(idx, currentOrigin);
    if (
      promotable
      && promotable.expectedIdx === idx
      && (promotable.extraNode === node || JSON.stringify(node) === promotable.extraNodeJson)
    ) {
      const expectedKey = bodyKey({ node: idx, side: 'solid' }, nodes);
      const promotedBody = promotable.body.key === expectedKey
        ? promotable.body
        : { ...promotable.body, key: expectedKey, ref: { node: idx, side: 'solid' as const } };
      sliceCache.set(`${idx}:solid`, { ok: true, body: promotedBody });
    }
    return idx;
  };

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

  interface PreparedExtraPrefix {
    readonly nodesLen: number;
    readonly refsKey: string;
    readonly extraIdx: number;
    readonly prefixSorted: readonly number[];
    readonly sortedWithExtra: readonly number[];
    readonly oldToNew: Map<number, number>;
    readonly actualToCanonId: Map<string, string>;
    readonly canonToActualId: Map<string, string>;
    readonly prefixCanonNodes: readonly ModelNode[];
    readonly prefixJsonHead: string;
    readonly prefixRefParams: ReadonlySet<string>;
    readonly knownFacesByParentIdx: Map<number, ReadonlySet<string> | undefined>;
    readonly prefixSliceNodes: readonly ModelNode[];
    seededParamSig: string | null;
    failedProbeCount: number;
  }

  let cachedExtraPrefix: PreparedExtraPrefix | null = null;
  const hasAnyCatalogues = (): boolean => Boolean(
    (bearingRowsMap && bearingRowsMap.size > 0)
    || (driveRowsMap && driveRowsMap.size > 0)
    || (oringRowsMap && oringRowsMap.size > 0)
    || (ringRowsMap && ringRowsMap.size > 0)
    || (connectorRowsMap && connectorRowsMap.size > 0),
  );

  const getOrPrepareExtraPrefix = (extraNode: ModelNode): PreparedExtraPrefix => {
    const extraIdx = nodes.length;
    const directRefs = getUpstreamNodeRefs(extraNode);
    const refsKey = `${directRefs.join(',')}|${extraNode.id ?? ''}`;
    if (
      cachedExtraPrefix
      && cachedExtraPrefix.nodesLen === extraIdx
      && cachedExtraPrefix.refsKey === refsKey
      && cachedExtraPrefix.prefixSorted.every((idx, k) => nodes[idx] === cachedExtraPrefix!.prefixSliceNodes[k])
    ) {
      return cachedExtraPrefix;
    }

    const prefixSorted = collectUpstreamSorted([], extraNode);
    const sortedWithExtra = [...prefixSorted, extraIdx];
    const prefixSliceNodes = prefixSorted.map((idx) => nodes[idx]);
    const docBearings = hasAnyCatalogues() ? collectBearingsForNodes(prefixSliceNodes, bearingRowsMap) : undefined;
    const docDrives = hasAnyCatalogues() ? collectDrivesForNodes(prefixSliceNodes, driveRowsMap) : undefined;
    const docOrings = hasAnyCatalogues() ? collectOringsForNodes(prefixSliceNodes, oringRowsMap) : undefined;
    const docRings = hasAnyCatalogues() ? collectRingsForNodes(prefixSliceNodes, ringRowsMap) : undefined;
    const docConnectors = hasAnyCatalogues() ? collectConnectorsForNodes(prefixSliceNodes, connectorRowsMap) : undefined;

    const oldToNew = new Map<number, number>();
    const actualToCanonId = new Map<string, string>();
    const canonToActualId = new Map<string, string>();
    for (let j = 0; j < prefixSorted.length; j++) {
      const oldIdx = prefixSorted[j];
      oldToNew.set(oldIdx, j);
      const actualId = nodes[oldIdx]?.id ?? `n${oldIdx}`;
      const canonId = `n${j}`;
      actualToCanonId.set(actualId, canonId);
      canonToActualId.set(canonId, actualId);
    }
    const extraActualId = extraNode.id ?? `n${extraIdx}`;
    const extraCanonId = `n${prefixSorted.length}`;
    oldToNew.set(extraIdx, prefixSorted.length);
    actualToCanonId.set(extraActualId, extraCanonId);
    canonToActualId.set(extraCanonId, extraActualId);

    const knownFacesByParentIdx = new Map<number, ReadonlySet<string> | undefined>();
    const lookupParentFacesCached = (parentActualIdx: number): ReadonlySet<string> | undefined => {
      if (knownFacesByParentIdx.has(parentActualIdx)) {
        return knownFacesByParentIdx.get(parentActualIdx);
      }
      const res = lookupKnownActualFacesForParent(
        nodes, parentActualIdx, paramEnv,
        docBearings, docDrives, docOrings, docRings, docConnectors,
      );
      knownFacesByParentIdx.set(parentActualIdx, res);
      return res;
    };

    const prefixCanonNodes: ModelNode[] = [];
    for (let j = 0; j < prefixSorted.length; j++) {
      const origNode = nodes[prefixSorted[j]];
      const knownParentFaces =
        origNode.kind === 'fillet' || origNode.kind === 'chamfer' || origNode.kind === 'offset-surface'
          ? lookupParentFacesCached(origNode.parent.node)
          : undefined;
      const remapped = renameNodePersistentRefs(
        remapNodeRefs(origNode, oldToNew),
        actualToCanonId,
        knownParentFaces,
      );
      prefixCanonNodes.push({ ...(remapped as Record<string, unknown>), id: `n${j}` } as ModelNode);
    }

    const prefixRefParams = new Set<string>();
    collectReferencedParams(prefixCanonNodes, paramEnv, prefixRefParams);
    const prefixJsonHead = prefixCanonNodes.length === 0
      ? '['
      : `${JSON.stringify(prefixCanonNodes).slice(0, -1)},`;

    cachedExtraPrefix = {
      nodesLen: extraIdx,
      refsKey,
      extraIdx,
      prefixSorted,
      sortedWithExtra,
      oldToNew,
      actualToCanonId,
      canonToActualId,
      prefixCanonNodes,
      prefixJsonHead,
      prefixRefParams,
      knownFacesByParentIdx,
      prefixSliceNodes,
      seededParamSig: null,
      failedProbeCount: 0,
    };
    return cachedExtraPrefix;
  };

  const evaluateCanonicalSlice = (
    sorted: readonly number[],
    targetOldIdx: number,
    tempNodes: readonly ModelNode[],
    side: Side = 'solid',
  ): SliceResult => {
    const sliceNodes = sorted.map((idx) => tempNodes[idx]);
    const spec = buildCanonicalSubgraph(
      tempNodes,
      sorted,
      paramEnv,
      true,
      hasAnyCatalogues() ? collectBearingsForNodes(sliceNodes, bearingRowsMap) : undefined,
      hasAnyCatalogues() ? collectDrivesForNodes(sliceNodes, driveRowsMap) : undefined,
      hasAnyCatalogues() ? collectOringsForNodes(sliceNodes, oringRowsMap) : undefined,
      hasAnyCatalogues() ? collectRingsForNodes(sliceNodes, ringRowsMap) : undefined,
      hasAnyCatalogues() ? collectConnectorsForNodes(sliceNodes, connectorRowsMap) : undefined,
    );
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
    const probeEval = evaluateProbeDocDeferred(canonSubDoc);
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
    pendingPromotableProbe = undefined;
    const extraIdx = nodes.length;
    if (extraNode.kind === 'translate' || hasAnyCatalogues()) {
      const sorted = [...collectUpstreamSorted([], extraNode), extraIdx];
      const tempNodes = [...nodes, extraNode];
      const fallbackRes = evaluateCanonicalSlice(sorted, extraIdx, tempNodes);
      if (fallbackRes.ok) {
        pendingPromotableProbe = {
          expectedIdx: extraIdx,
          extraNode,
          extraNodeJson: JSON.stringify(extraNode),
          body: fallbackRes.body,
        };
      }
      return fallbackRes;
    }

    const prep = getOrPrepareExtraPrefix(extraNode);
    const m = prep.prefixCanonNodes.length;
    let knownParentFaces: ReadonlySet<string> | undefined;
    if (extraNode.kind === 'fillet' || extraNode.kind === 'chamfer' || extraNode.kind === 'offset-surface') {
      const pIdx = extraNode.parent.node;
      if (prep.knownFacesByParentIdx.has(pIdx)) {
        knownParentFaces = prep.knownFacesByParentIdx.get(pIdx);
      } else {
        knownParentFaces = lookupKnownActualFacesForParent(nodes, pIdx, paramEnv);
        prep.knownFacesByParentIdx.set(pIdx, knownParentFaces);
      }
    }
    const remappedExtra = renameNodePersistentRefs(
      remapNodeRefs(extraNode, prep.oldToNew),
      prep.actualToCanonId,
      knownParentFaces,
    );
    const canonExtra = { ...(remappedExtra as Record<string, unknown>), id: `n${m}` } as ModelNode;

    const extraParams = new Set<string>(prep.prefixRefParams);
    collectReferencedParams(canonExtra, paramEnv, extraParams);
    const canonParams: Record<string, number> = {};
    const paramParts: string[] = [];
    if (extraParams.size > 0) {
      for (const k of [...extraParams].sort()) {
        if (Object.prototype.hasOwnProperty.call(paramEnv, k)) {
          canonParams[k] = paramEnv[k];
          paramParts.push(`${k}=${paramEnv[k]}`);
        }
      }
    }
    const paramSig = paramParts.join('&');
    const canonNodes = [...prep.prefixCanonNodes, canonExtra];
    const originShift = normalizeCanonicalTranslation(canonNodes);
    const nodesJson = originShift
      ? JSON.stringify(canonNodes)
      : `${prep.prefixJsonHead}${JSON.stringify(canonExtra)}]`;
    const cacheKey = paramParts.length > 0 ? `${nodesJson}|${paramSig}` : nodesJson;
    const spec: CanonicalSubgraphSpec = {
      sortedIndices: prep.sortedWithExtra,
      canonNodes,
      canonParams,
      cacheKey,
      actualToCanonId: prep.actualToCanonId,
      canonToActualId: prep.canonToActualId,
      ...(originShift ? { originShift } : {}),
    };

    const cachedProbe = lruGet(SLICE_PROBE_LRU, cacheKey);
    if (cachedProbe) {
      if (!cachedProbe.ok) return cachedProbe;
      const compCached = lruGet(COMPONENT_EVAL_LRU, cacheKey);
      if (compCached) {
        const tempNodes = [...nodes, extraNode];
        const bodies = instantiateComponentBodies(compCached, spec, tempNodes);
        const expectedKey = bodyKey({ node: extraIdx, side: 'solid' }, tempNodes);
        const hitBody = bodies.find((b) => b.key === expectedKey) ?? bodies[0];
        if (hitBody) {
          pendingPromotableProbe = {
            expectedIdx: extraIdx,
            extraNode,
            extraNodeJson: JSON.stringify(extraNode),
            body: hitBody,
          };
          return { ok: true, body: hitBody };
        }
      }
    }

    // Only materialize the M-node parent snapshot seed once a probe on this prefix has failed
    // and triggered a multi-probe fallback loop (#6484). 1-shot passing probes evaluate canonSubDoc
    // directly without double-tessellating the M-node prefix, and still seed probeSeedRing for followers.
    if (m >= 2 && prep.failedProbeCount > 0 && prep.seededParamSig !== paramSig) {
      const prefixCanonDoc: StudioDoc = {
        ...emptyDoc(),
        parameters: canonParams,
        nodes: canonNodes.slice(0, m),
      };
      evaluateProbeDocDeferred(prefixCanonDoc);
      prep.seededParamSig = paramSig;
    }

    const canonSubDoc: StudioDoc = {
      ...emptyDoc(),
      parameters: canonParams,
      nodes: canonNodes,
    };
    const probeEval = evaluateProbeDocDeferred(canonSubDoc);
    if (!probeEval.ok) {
      prep.failedProbeCount++;
      const fail: SliceResult = { ok: false, errorMessage: formatKernelEvalError(probeEval.error) };
      lruSet(SLICE_PROBE_LRU, cacheKey, fail);
      return fail;
    }
    if (probeEval.bodies.length === 0) {
      const emptyFail: SliceResult = { ok: false, errorMessage: 'Operation produced 0 solid bodies' };
      lruSet(SLICE_PROBE_LRU, cacheKey, emptyFail);
      return emptyFail;
    }

    const { breps, canonicalFaceNames } = collectCanonicalBrepsAndFaces(canonSubDoc);
    const canonComp: CachedCanonicalComponent = { bodies: probeEval.bodies, ...(breps ? { breps } : {}), canonicalFaceNames };
    lruSet(COMPONENT_EVAL_LRU, cacheKey, canonComp);
    lruSet(SLICE_PROBE_LRU, cacheKey, { ok: true });

    const tempNodes = [...nodes, extraNode];
    const bodies = instantiateComponentBodies(canonComp, spec, tempNodes);
    const expectedKey = bodyKey({ node: extraIdx, side: 'solid' }, tempNodes);
    const targetBody = bodies.find((b) => b.key === expectedKey) ?? bodies[0];
    if (!targetBody) {
      return { ok: false, errorMessage: 'Target body produced 0 solid bodies' };
    }
    pendingPromotableProbe = {
      expectedIdx: extraIdx,
      extraNode,
      extraNodeJson: JSON.stringify(extraNode),
      body: targetBody,
    };
    return { ok: true, body: targetBody };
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
          cachedExtraPrefix = null;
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
