import { bodyKey, emptyDoc, prefixDoc, unwrapTransformNodeIndex, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { brepMassProperties, partBreps, type Brep, type EvalResult } from '@barocss/cad-model/engine';
import {
  collectBearingsForNodes,
  collectDrivesForNodes,
  collectOringsForNodes,
  getUpstreamNodeRefs,
  remapNodeRefs,
} from './compiler/pathAndSweepBuilders.js';
import { collectRingsForNodes } from './compiler/wave7bMechanicalBuilders.js';
import {
  getNodeParentBrepCached,
  partBrepsBarocadDocCached,
} from './compiler/sliceEvalCache.js';
import { buildMeshBvh, type Aabb3, type MeshBvh } from './clearanceMeshBvh.js';

export interface PreparedBody {
  readonly id: string;
  readonly key: string;
  readonly nodeIdx?: number;
  readonly getBrep: () => Brep | null;
  readonly aabb: Aabb3;
  readonly bvh: MeshBvh | null;
  readonly mesh?: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number>; readonly normals?: ArrayLike<number> };
  readonly isClosed: boolean;
  readonly volumeMm3: number;
  readonly isTransmissive: boolean;
  readonly transmission: number;
  readonly decalOfKey?: string;
  readonly frameRootIdx?: number;
  readonly isHollowContainer?: boolean;
  readonly isOpenSheet?: boolean;
}

function isNodeHollowContainer(nodes: readonly ModelNode[], startIdx: number | undefined): boolean {
  if (startIdx === undefined || startIdx < 0 || startIdx >= nodes.length) return false;
  const visited = new Set<number>();
  let cur = startIdx;
  while (cur >= 0 && cur < nodes.length && !visited.has(cur)) {
    visited.add(cur);
    const n = nodes[cur];
    if (!n) break;
    if (n.kind === 'shell') return true;
    if (
      n.kind === 'translate' ||
      n.kind === 'rotate' ||
      n.kind === 'scale' ||
      n.kind === 'fillet' ||
      n.kind === 'chamfer' ||
      n.kind === 'draft' ||
      n.kind === 'mirror' ||
      n.kind === 'hole'
    ) {
      cur = n.parent.node;
      continue;
    }
    if (n.kind === 'boolean' && (n.op === 'subtract' || n.op === 'union' || n.op === 'intersect')) {
      cur = n.target.node;
      continue;
    }
    break;
  }
  return false;
}

export function isSurfaceDecalBody(body: PreparedBody): boolean {
  return Boolean(
    body.decalOfKey ||
    /(?:^|\.)(?:__text_decal_|__scale_ticks_)/.test(body.id),
  );
}

export function aabbStrictlyEncloses(outer: Aabb3, inner: Aabb3, tol: number): boolean {
  return (
    outer.minX < inner.minX - tol &&
    outer.maxX > inner.maxX + tol &&
    outer.minY < inner.minY - tol &&
    outer.maxY > inner.maxY + tol &&
    outer.minZ < inner.minZ - tol &&
    outer.maxZ > inner.maxZ + tol
  );
}

function getBodyTransmission(
  doc: StudioDoc,
  key: string,
  bodyAppearances?: Readonly<Record<string, { readonly transmission?: number; readonly opacity?: number }>>,
): number {
  const app = bodyAppearances?.[key] ?? doc.render?.appearances?.[key];
  if (!app) return 0;
  return typeof app.transmission === 'number' && Number.isFinite(app.transmission) ? app.transmission : 0;
}

function isBodyTransmissive(
  doc: StudioDoc,
  key: string,
  bodyAppearances?: Readonly<Record<string, { readonly transmission?: number; readonly opacity?: number }>>,
): boolean {
  const app = bodyAppearances?.[key] ?? doc.render?.appearances?.[key];
  if (!app) return false;
  return (
    (typeof app.transmission === 'number' && Number.isFinite(app.transmission) && app.transmission >= 0.2) ||
    (typeof app.opacity === 'number' && Number.isFinite(app.opacity) && app.opacity <= 0.75)
  );
}

function computeBodyAabbFromMesh(mesh: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> }): Aabb3 | null {
  if (!mesh || mesh.indices.length < 3 || mesh.positions.length < 9) return null;
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  const pos = mesh.positions;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const x = pos[i];
    const y = pos[i + 1];
    const z = pos[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new RangeError('Assembly clearance encountered non-finite mesh vertex coordinates');
    }
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function computeBodyAabbFromBrep(brep: Brep): Aabb3 | null {
  if (!brep || !Array.isArray(brep.faces) || brep.faces.length === 0) return null;
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  let hasPt = false;
  for (const v of brep.vertices) {
    const [x, y, z] = v.point;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new RangeError('Assembly clearance encountered non-finite B-Rep vertex coordinates');
    }
    hasPt = true;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  for (const f of brep.faces) {
    const surf = f.surface as { controlPoints?: readonly (readonly (readonly [number, number, number])[])[] } | undefined;
    const cps = surf?.controlPoints;
    if (!Array.isArray(cps)) continue;
    for (const row of cps) {
      if (!Array.isArray(row)) continue;
      for (const pt of row) {
        const [x, y, z] = pt;
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          throw new RangeError('Assembly clearance encountered non-finite B-Rep control point');
        }
        hasPt = true;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    }
  }
  return hasPt ? { minX, minY, minZ, maxX, maxY, maxZ } : null;
}

export function brepHasCurvedFace(brep: Brep): boolean {
  for (let i = 0; i < brep.faces.length; i++) {
    const f = brep.faces[i];
    if (f.analytic?.kind === 'plane') continue;
    if (f.surface.kind === 'surface' && f.surface.degreeU === 1 && f.surface.degreeV === 1) continue;
    return true;
  }
  return false;
}

export function pairSetKey(a: string, b: string): string {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

function unionAabb(a: Aabb3, b: Aabb3): Aabb3 {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    minZ: Math.min(a.minZ, b.minZ),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
    maxZ: Math.max(a.maxZ, b.maxZ),
  };
}

function resolveConservativeAabb(
  brep: Brep,
  evalBody: { readonly mesh: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> } } | undefined,
): Aabb3 | null {
  const meshBox = evalBody ? computeBodyAabbFromMesh(evalBody.mesh) : null;
  if (evalBody && !meshBox) return null;
  const brepBox = computeBodyAabbFromBrep(brep);
  if (meshBox && brepBox) return unionAabb(meshBox, brepBox);
  return brepBox ?? meshBox;
}

function buildFrameRootByBodyKey(doc: StudioDoc, candidateKeys: readonly string[]): Map<string, number> {
  const map = new Map<string, number>();
  const nodes = doc.nodes ?? [];
  const matchers: { baseKey: string; partPrefix: string; rootIdx: number }[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const rootIdx = unwrapTransformNodeIndex(nodes, i);
    if (nodes[rootIdx]?.kind !== 'frame') continue;
    const baseKey = bodyKey({ node: i, side: 'solid' }, nodes);
    const part0Key = bodyKey({ node: i, side: 'part0' }, nodes);
    const partPrefix = part0Key.endsWith('0') ? part0Key.slice(0, -1) : `${baseKey}_part`;
    matchers.push({ baseKey, partPrefix, rootIdx });
  }
  if (matchers.length === 0) return map;
  for (const k of candidateKeys) {
    for (const m of matchers) {
      if (k === m.baseKey || (k.startsWith(m.partPrefix) && /^\d+$/.test(k.slice(m.partPrefix.length)))) {
        map.set(k, m.rootIdx);
        break;
      }
    }
  }
  return map;
}

function extractSingleNodeBrep(doc: StudioDoc, nodeIdx: number, targetSide: string, targetKey: string): Brep | null {
  const nodes = doc.nodes ?? [];
  if (nodeIdx < 0 || nodeIdx >= nodes.length) return null;
  const visited = new Set<number>();
  const stack: number[] = [nodeIdx];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur < 0 || cur >= nodes.length || visited.has(cur)) continue;
    visited.add(cur);
    for (const ref of getUpstreamNodeRefs(nodes[cur])) {
      if (!visited.has(ref)) stack.push(ref);
    }
  }
  const sorted = [...visited].sort((x, y) => x - y);
  const oldToNew = new Map<number, number>();
  const subNodes: ModelNode[] = [];
  for (const oldIdx of sorted) {
    oldToNew.set(oldIdx, subNodes.length);
    const remapped = remapNodeRefs(nodes[oldIdx], oldToNew);
    subNodes.push({ ...(remapped as Record<string, unknown>), id: nodes[oldIdx]?.id ?? `n${oldIdx}` } as ModelNode);
  }
  const subBearings = collectBearingsForNodes(subNodes, doc.bearings?.rows);
  const subDrives = collectDrivesForNodes(subNodes, doc.drives?.rows);
  const subOrings = collectOringsForNodes(subNodes, doc.orings?.rows);
  const subRings = collectRingsForNodes(subNodes, doc.rings?.rows);
  const subDoc = prefixDoc({
    ...emptyDoc(),
    parameters: { ...(doc.parameters ?? {}) },
    nodes: subNodes,
    ...(subBearings ? { bearings: subBearings } : {}),
    ...(subDrives ? { drives: subDrives } : {}),
    ...(subOrings ? { orings: subOrings } : {}),
    ...(subRings ? { rings: subRings } : {}),
    ...(doc.connectors ? { connectors: doc.connectors } : {}),
  }, subNodes.length);
  const cachedHit = getNodeParentBrepCached(doc, { node: nodeIdx, side: targetSide as 'solid' });
  if (cachedHit) return cachedHit;
  const entries = partBreps(subDoc);
  const hit = entries.find((e) => e.key === targetKey);
  if (hit) return hit.brep;
  const lastNewIdx = oldToNew.get(nodeIdx);
  if (lastNewIdx !== undefined) {
    const side = targetSide as 'solid' | 'negative' | 'positive' | `part${number}`;
    const fallbackKey = bodyKey({ node: lastNewIdx, side }, subDoc.nodes);
    const fallback = entries.find((e) => e.key === fallbackKey);
    if (fallback) return fallback.brep;
  }
  return entries.length === 1 ? entries[0].brep : null;
}

function resolveEvalBodyConservativeAabb(
  evalBody: {
    readonly mesh: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> };
    readonly nativeBounds?: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  },
): Aabb3 | null {
  const meshBox = computeBodyAabbFromMesh(evalBody.mesh);
  const nb = evalBody.nativeBounds;
  if (
    nb
    && Number.isFinite(nb.min[0]) && Number.isFinite(nb.min[1]) && Number.isFinite(nb.min[2])
    && Number.isFinite(nb.max[0]) && Number.isFinite(nb.max[1]) && Number.isFinite(nb.max[2])
  ) {
    const nativeBox: Aabb3 = {
      minX: nb.min[0],
      minY: nb.min[1],
      minZ: nb.min[2],
      maxX: nb.max[0],
      maxY: nb.max[1],
      maxZ: nb.max[2],
    };
    return meshBox ? unionAabb(meshBox, nativeBox) : nativeBox;
  }
  return meshBox;
}

interface PreparedBodiesLoaderState {
  readonly doc: StudioDoc;
  readonly lazyBrepCache: Map<string, Brep | null>;
  eagerBrepByKey: Map<string, Brep> | null;
}

function ensureDocEagerBrepMap(state: PreparedBodiesLoaderState): Map<string, Brep> {
  if (!state.eagerBrepByKey) {
    const map = new Map<string, Brep>();
    for (const entry of partBrepsBarocadDocCached(state.doc)) {
      map.set(entry.key, entry.brep);
    }
    state.eagerBrepByKey = map;
  }
  return state.eagerBrepByKey;
}

function resolvePreparedLazyBodyBrep(
  state: PreparedBodiesLoaderState,
  key: string,
  nodeIdx: number | undefined,
  targetSide: string,
): Brep | null {
  if (state.lazyBrepCache.has(key)) return state.lazyBrepCache.get(key)!;
  if (state.eagerBrepByKey) {
    const hit = state.eagerBrepByKey.get(key) ?? null;
    state.lazyBrepCache.set(key, hit);
    return hit;
  }
  let brep: Brep | null = null;
  if (nodeIdx !== undefined) {
    brep = extractSingleNodeBrep(state.doc, nodeIdx, targetSide, key);
  }
  if (!brep) {
    brep = ensureDocEagerBrepMap(state).get(key) ?? null;
  }
  state.lazyBrepCache.set(key, brep);
  return brep;
}

type EvaluatedDocBodyItem = Extract<EvalResult, { ok: true }>['bodies'][number];

function appendLazyPreparedAssemblyBody(
  out: PreparedBody[],
  state: PreparedBodiesLoaderState,
  needNarrowphase: boolean,
  frameRootByKey: ReadonlyMap<string, number>,
  bodyAppearances: Readonly<Record<string, { readonly transmission?: number; readonly opacity?: number }>> | undefined,
  key: string,
  id: string,
  evalBody: EvaluatedDocBodyItem,
): void {
  const aabb = resolveEvalBodyConservativeAabb(evalBody);
  if (!aabb) return;
  const bvh = needNarrowphase ? buildMeshBvh(evalBody.mesh.positions, evalBody.mesh.indices) : null;
  const volumeMm3 = typeof evalBody.volume === 'number' && Number.isFinite(evalBody.volume) && evalBody.volume > 0 ? evalBody.volume : 0;
  const isClosed = volumeMm3 > 0;
  const isOpenSheet = (evalBody as { readonly topology?: { readonly kind?: string } }).topology?.kind === 'sheet';
  const frameRootIdx = frameRootByKey.get(key);
  const nodeIdx = evalBody.ref?.node;
  const targetSide = evalBody.ref?.side ?? 'solid';
  const decalOfKey = state.doc.render?.materials?.[`barocad:decal:${key}`];
  const isHollowContainer = isNodeHollowContainer(state.doc.nodes ?? [], nodeIdx);
  out.push({
    id,
    key,
    ...(nodeIdx !== undefined ? { nodeIdx } : {}),
    getBrep: () => resolvePreparedLazyBodyBrep(state, key, nodeIdx, targetSide),
    aabb,
    bvh,
    mesh: evalBody.mesh,
    isClosed,
    volumeMm3,
    isTransmissive: isBodyTransmissive(state.doc, key, bodyAppearances),
    transmission: getBodyTransmission(state.doc, key, bodyAppearances),
    ...(decalOfKey ? { decalOfKey } : {}),
    ...(frameRootIdx !== undefined ? { frameRootIdx } : {}),
    ...(isHollowContainer ? { isHollowContainer: true } : {}),
    ...(isOpenSheet ? { isOpenSheet: true } : {}),
  });
}

function appendEagerPreparedAssemblyBody(
  out: PreparedBody[],
  doc: StudioDoc,
  bodyByKey: ReadonlyMap<string, { readonly ref?: { readonly node?: number }; readonly volume?: number | null; readonly mesh: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> } }>,
  frameRootByKey: ReadonlyMap<string, number>,
  bodyAppearances: Readonly<Record<string, { readonly transmission?: number; readonly opacity?: number }>> | undefined,
  key: string,
  id: string,
  brep: Brep,
): void {
  const evalBody = bodyByKey.get(key);
  const aabb = resolveConservativeAabb(brep, evalBody);
  if (!aabb) return;
  const bvh = evalBody ? buildMeshBvh(evalBody.mesh.positions, evalBody.mesh.indices) : null;
  let volumeMm3 = typeof evalBody?.volume === 'number' && Number.isFinite(evalBody.volume) && evalBody.volume > 0 ? evalBody.volume : 0;
  if (volumeMm3 <= 0 && brep.shells.some((s) => s.closed)) {
    const mpVol = brepMassProperties(brep, 1).volume;
    if (Number.isFinite(mpVol) && mpVol > 0) volumeMm3 = mpVol;
  }
  const isClosed = volumeMm3 > 0;
  const isOpenSheet = (evalBody as { readonly topology?: { readonly kind?: string } } | undefined)?.topology?.kind === 'sheet'
    || (brep.shells.length > 0 && brep.shells.every((s) => !s.closed) && volumeMm3 <= 0);
  const frameRootIdx = frameRootByKey.get(key);
  const decalOfKey = doc.render?.materials?.[`barocad:decal:${key}`];
  const nodeIdx = evalBody?.ref?.node;
  const isHollowContainer = isNodeHollowContainer(doc.nodes ?? [], nodeIdx);
  out.push({
    id,
    key,
    ...(nodeIdx !== undefined ? { nodeIdx } : {}),
    getBrep: () => brep,
    aabb,
    bvh,
    ...(evalBody ? { mesh: evalBody.mesh } : {}),
    isClosed,
    volumeMm3,
    isTransmissive: isBodyTransmissive(doc, key, bodyAppearances),
    transmission: getBodyTransmission(doc, key, bodyAppearances),
    ...(decalOfKey ? { decalOfKey } : {}),
    ...(frameRootIdx !== undefined ? { frameRootIdx } : {}),
    ...(isHollowContainer ? { isHollowContainer: true } : {}),
    ...(isOpenSheet ? { isOpenSheet: true } : {}),
  });
}

export function buildPreparedBodiesFromDoc(
  doc: StudioDoc,
  evalRes: EvalResult | undefined,
  lazyOptions: boolean | { readonly lazyBreps?: boolean; readonly needNarrowphase?: boolean } = false,
  bodyAppearances?: Readonly<Record<string, { readonly transmission?: number; readonly opacity?: number }>>,
): PreparedBody[] {
  const lazyBreps = typeof lazyOptions === 'boolean' ? lazyOptions : Boolean(lazyOptions.lazyBreps);
  const needNarrowphase = typeof lazyOptions === 'boolean' ? true : lazyOptions.needNarrowphase !== false;
  const docBodies = doc.bodies ?? {};
  const loaderState: PreparedBodiesLoaderState = {
    doc,
    lazyBrepCache: new Map<string, Brep | null>(),
    eagerBrepByKey: null,
  };

  if ((!needNarrowphase || lazyBreps) && evalRes?.ok && evalRes.bodies.length > 0) {
    const bodyByKey = new Map<string, EvaluatedDocBodyItem>();
    for (const b of evalRes.bodies) bodyByKey.set(b.key, b);
    const frameRootByKey = needNarrowphase
      ? buildFrameRootByBodyKey(doc, [...Object.keys(docBodies), ...bodyByKey.keys()])
      : new Map<string, number>();
    const out: PreparedBody[] = [];
    const seenKeys = new Set<string>();
    for (const [key, meta] of Object.entries(docBodies)) {
      const evalBody = bodyByKey.get(key);
      if (!evalBody) continue;
      seenKeys.add(key);
      appendLazyPreparedAssemblyBody(out, loaderState, needNarrowphase, frameRootByKey, bodyAppearances, key, meta.name || key, evalBody);
    }
    for (const [key, evalBody] of bodyByKey) {
      if (seenKeys.has(key)) continue;
      appendLazyPreparedAssemblyBody(out, loaderState, needNarrowphase, frameRootByKey, bodyAppearances, key, key, evalBody);
    }
    return out;
  }

  const brepByKey = ensureDocEagerBrepMap(loaderState);
  const bodyByKey = new Map<string, { readonly ref?: { readonly node?: number }; readonly volume?: number | null; readonly mesh: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> } }>();
  if (evalRes?.ok) {
    for (const b of evalRes.bodies) {
      bodyByKey.set(b.key, b);
    }
  }
  const frameRootByKey = buildFrameRootByBodyKey(doc, [...Object.keys(docBodies), ...brepByKey.keys()]);
  const out: PreparedBody[] = [];
  const seenKeys = new Set<string>();
  for (const [key, meta] of Object.entries(docBodies)) {
    const brep = brepByKey.get(key);
    if (!brep) continue;
    seenKeys.add(key);
    appendEagerPreparedAssemblyBody(out, doc, bodyByKey, frameRootByKey, bodyAppearances, key, meta.name || key, brep);
  }
  for (const [key, brep] of brepByKey) {
    if (seenKeys.has(key)) continue;
    appendEagerPreparedAssemblyBody(out, doc, bodyByKey, frameRootByKey, bodyAppearances, key, key, brep);
  }
  return out;
}
