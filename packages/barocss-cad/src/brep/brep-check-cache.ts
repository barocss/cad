// Incremental digest and per-entity geometric validation caches for `checkBrep` and `strictGeometry`.
// Keys encode full geometric definitions, boundary topology, endpoint coordinates, tolerances, sample counts,
// and model size scale so any tolerance or geometry change invalidates and forces exact re-validation.
import type { Curve, FacetPatch, Point, Surface } from '../types.js';
import type { Brep, BrepCoedge, BrepEdge, BrepFace, BrepLoop, BrepVertex } from './brep-core.js';

const MAX_CACHE_ENTRIES = 8192;

const hashBuf = new ArrayBuffer(8);
const hashF64 = new Float64Array(hashBuf);
const hashU32 = new Uint32Array(hashBuf);

function mixHash(h: number, word: number): number {
  h ^= word >>> 0;
  return Math.imul(h, 0x01000193) >>> 0;
}

class DigestHasher {
  h1 = 0x811c9dc5;
  h2 = 0x9e3779b1;
  h3 = 0x85ebca6b;

  reset(): void {
    this.h1 = 0x811c9dc5;
    this.h2 = 0x9e3779b1;
    this.h3 = 0x85ebca6b;
  }

  int(v: number): void {
    const x = v | 0;
    this.h1 = mixHash(this.h1, x);
    this.h2 = mixHash(this.h2, (x ^ 0x517cc1b7) >>> 0);
    this.h3 = Math.imul(this.h3 ^ x, 0xc2b2ae35) >>> 0;
  }

  num(v: number): void {
    if (Number.isNaN(v)) {
      this.int(0x7ff80001);
      return;
    }
    hashF64[0] = v === 0 ? 0 : v;
    const lo = hashU32[0];
    const hi = hashU32[1];
    this.h1 = mixHash(mixHash(this.h1, lo), hi);
    this.h2 = mixHash(mixHash(this.h2, hi ^ 0x27d4eb2f), lo);
    this.h3 = Math.imul(this.h3 ^ lo ^ Math.imul(hi, 0x9e3779b9), 0x165667b1) >>> 0;
  }

  str(s: string): void {
    this.int(s.length);
    for (let i = 0; i < s.length; i++) this.int(s.charCodeAt(i));
  }

  point(p: readonly number[]): void {
    this.num(p[0]);
    this.num(p[1]);
    this.num(p[2]);
  }

  numArray(arr: ArrayLike<number>): void {
    const n = arr.length;
    this.int(n);
    for (let i = 0; i < n; i++) this.num(arr[i]);
  }

  digest(): string {
    return `${this.h1.toString(36)}_${this.h2.toString(36)}_${this.h3.toString(36)}`;
  }
}

const scratchHasher = new DigestHasher();
const arrayHasher = new DigestHasher();
const surfaceHasher = new DigestHasher();
const compositeHasher = new DigestHasher();
const lensHasher = new DigestHasher();
let facetArrayHashes = new WeakMap<object, string>();

function hashArrayOnce(arr: ArrayLike<number> & object): string {
  const existing = facetArrayHashes.get(arr);
  if (existing !== undefined) return existing;
  arrayHasher.reset();
  arrayHasher.numArray(arr);
  const d = arrayHasher.digest();
  facetArrayHashes.set(arr, d);
  return d;
}

export function curveDigest(curve: Curve): string {
  scratchHasher.reset();
  scratchHasher.str(curve.kind);
  scratchHasher.int(curve.degree);
  scratchHasher.numArray(curve.knots);
  scratchHasher.numArray(curve.weights);
  scratchHasher.int(curve.controlPoints.length);
  for (let i = 0; i < curve.controlPoints.length; i++) {
    scratchHasher.point(curve.controlPoints[i]);
  }
  return scratchHasher.digest();
}

export function pcurveDigest(curve: Curve): string {
  scratchHasher.reset();
  scratchHasher.str(curve.kind);
  scratchHasher.int(curve.degree);
  scratchHasher.numArray(curve.knots);
  scratchHasher.numArray(curve.weights);
  scratchHasher.int(curve.controlPoints.length);
  for (let i = 0; i < curve.controlPoints.length; i++) {
    const pt = curve.controlPoints[i];
    scratchHasher.num(pt[0]);
    scratchHasher.num(pt[1]);
  }
  return scratchHasher.digest();
}

export function brepSurfaceDigest(surface: Surface | FacetPatch): string {
  if (surface.kind === 'facets') {
    const posHash = hashArrayOnce(surface.positions);
    const idxHash = hashArrayOnce(surface.indices);
    surfaceHasher.reset();
    surfaceHasher.str('facets');
    surfaceHasher.int(surface.bounds.length);
    for (let i = 0; i < surface.bounds.length; i++) surfaceHasher.num(surface.bounds[i]);
    surfaceHasher.str(posHash);
    surfaceHasher.str(idxHash);
    return surfaceHasher.digest();
  }
  surfaceHasher.reset();
  surfaceHasher.str(surface.kind);
  surfaceHasher.int(surface.degreeU);
  surfaceHasher.int(surface.degreeV);
  surfaceHasher.numArray(surface.knotsU);
  surfaceHasher.numArray(surface.knotsV);
  surfaceHasher.int(surface.controlPoints.length);
  for (let i = 0; i < surface.controlPoints.length; i++) {
    const row = surface.controlPoints[i];
    surfaceHasher.int(row.length);
    for (let j = 0; j < row.length; j++) surfaceHasher.point(row[j]);
  }
  surfaceHasher.int(surface.weights.length);
  for (let i = 0; i < surface.weights.length; i++) surfaceHasher.numArray(surface.weights[i]);
  return surfaceHasher.digest();
}

function boundedSet<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.size >= MAX_CACHE_ENTRIES) map.clear();
  map.set(key, value);
}

// 1. Edge curve validity + vertex endpoint distances (independent of tolerances so tolerance tightening re-tests in O(1))
export interface CachedEdgeEndpointGap {
  readonly g0: number;
  readonly g1: number;
}
const edgeEndpointCache = new Map<string, CachedEdgeEndpointGap>();

export function edgeEndpointKey(curveHash: string, p0: Point, p1: Point): string {
  compositeHasher.reset();
  compositeHasher.str(curveHash);
  compositeHasher.point(p0);
  compositeHasher.point(p1);
  return compositeHasher.digest();
}

export function getCachedEdgeEndpointGap(key: string): CachedEdgeEndpointGap | undefined {
  return edgeEndpointCache.get(key);
}

export function setCachedEdgeEndpointGap(key: string, g0: number, g1: number): void {
  boundedSet(edgeEndpointCache, key, { g0, g1 });
}

// 2. Coedge pcurve sampling (stores raw maxGap across pcurveSamples, checked against e.tolerance at lookup)
const pcurveSampleCache = new Map<string, number>();

export function pcurveSampleKey(surfaceDigest: string, coedge: BrepCoedge, curveHash: string, samples: number, cachedPcurveHash?: string): string {
  const pcurveHash = cachedPcurveHash ?? pcurveDigest(coedge.pcurve!);
  compositeHasher.reset();
  compositeHasher.str(surfaceDigest);
  compositeHasher.str(coedge.sense);
  compositeHasher.str(pcurveHash);
  compositeHasher.str(curveHash);
  compositeHasher.int(samples);
  return compositeHasher.digest();
}

export function getCachedPcurveGap(key: string): number | undefined {
  return pcurveSampleCache.get(key);
}

export function setCachedPcurveGap(key: string, maxGap: number): void {
  boundedSet(pcurveSampleCache, key, maxGap);
}

// 3. Per-face loop winding & orientation check (`loopVectorAreaWith` + `loopWindsInDomain`)
const faceWindingCache = new Set<string>();

export function faceWindingKey(
  face: BrepFace,
  surfaceHash: string,
  outer: BrepLoop,
  coedges: ReadonlyMap<string, BrepCoedge>,
  edges: ReadonlyMap<string, BrepEdge>,
  reach: number,
  curveHashFn: (curve: Curve) => string,
): string {
  const h = compositeHasher;
  h.reset();
  h.str(surfaceHash);
  h.str(face.sense);
  h.num(reach);
  h.int(outer.coedges.length);
  for (let ci = 0; ci < outer.coedges.length; ci++) {
    const co = coedges.get(outer.coedges[ci]);
    if (!co) { h.int(-2); continue; }
    const edge = edges.get(co.edge);
    if (!edge) { h.int(-3); continue; }
    h.str(co.sense);
    h.str(curveHashFn(edge.curve));
  }
  return h.digest();
}

export function hasCachedFaceWinding(key: string): boolean {
  return faceWindingCache.has(key);
}

export function setCachedFaceWinding(key: string): void {
  if (faceWindingCache.size >= MAX_CACHE_ENTRIES) faceWindingCache.clear();
  faceWindingCache.add(key);
}

// 4. `strictGeometry` per-face valid result cache
// Keyed purely on geometry + canonical loop/vertex incidence (tolerance/size thresholds checked at lookup)
export interface CachedStrictFaceResult {
  readonly faceMaxGap: number;
  readonly planarWidth: number;
}
const strictFaceCache = new Map<string, CachedStrictFaceResult>();

export function strictFaceKey(
  face: BrepFace,
  surfaceHash: string,
  loops: ReadonlyMap<string, BrepLoop>,
  coedges: ReadonlyMap<string, BrepCoedge>,
  edges: ReadonlyMap<string, BrepEdge>,
  vertices: ReadonlyMap<string, BrepVertex>,
  curveHashFn: (curve: Curve) => string,
): string {
  const h = compositeHasher;
  h.reset();
  h.str(surfaceHash);
  h.str(face.sense);
  const vSlots = new Map<string, number>();
  let nextSlot = 0;
  h.int(face.loops.length);
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loops.get(face.loops[li]);
    if (!loop) { h.int(-1); continue; }
    h.str(loop.kind);
    h.int(loop.coedges.length);
    for (let ci = 0; ci < loop.coedges.length; ci++) {
      const co = coedges.get(loop.coedges[ci]);
      if (!co) { h.int(-2); continue; }
      const edge = edges.get(co.edge);
      if (!edge) { h.int(-3); continue; }
      h.str(co.sense);
      h.str(curveHashFn(edge.curve));
      for (let vi = 0; vi < 2; vi++) {
        const vid = edge.vertices[vi];
        let slot = vSlots.get(vid);
        if (slot === undefined) { slot = nextSlot++; vSlots.set(vid, slot); }
        h.int(slot);
        const v = vertices.get(vid);
        if (v) h.point(v.point); else h.int(-4);
      }
    }
  }
  return h.digest();
}

export function getCachedStrictFace(key: string): CachedStrictFaceResult | undefined {
  return strictFaceCache.get(key);
}

export function setCachedStrictFace(key: string, faceMaxGap: number, planarWidth: number): void {
  boundedSet(strictFaceCache, key, { faceMaxGap, planarWidth });
}

// 5. `strictGeometry` `lensGap` 2-edge face cache (valid-only; includes adjacent face surfaces on both edges)
const strictLensCache = new Set<string>();

export function beginStrictLensKey(faceSurfaceHash: string, faceSense: string, curve1Hash: string, curve2Hash: string): void {
  lensHasher.reset();
  lensHasher.str(faceSurfaceHash);
  lensHasher.str(faceSense);
  lensHasher.str(curve1Hash);
  lensHasher.str(curve2Hash);
}

export function feedStrictLensNeighbor(neighborSurfaceHash: string | null): void {
  if (neighborSurfaceHash === null) lensHasher.int(-1);
  else lensHasher.str(neighborSurfaceHash);
}

export function endStrictLensKey(): string {
  return lensHasher.digest();
}

export function hasCachedStrictLens(key: string): boolean {
  return strictLensCache.has(key);
}

export function setCachedStrictLens(key: string): void {
  if (strictLensCache.size >= MAX_CACHE_ENTRIES) strictLensCache.clear();
  strictLensCache.add(key);
}

export function clearBrepCheckCache(): void {
  facetArrayHashes = new WeakMap<object, string>();
  edgeEndpointCache.clear();
  pcurveSampleCache.clear();
  faceWindingCache.clear();
  strictFaceCache.clear();
  strictLensCache.clear();
}

export function brepVertexPointMap(brep: Brep): Map<string, BrepVertex> {
  const map = new Map<string, BrepVertex>();
  for (let i = 0; i < brep.vertices.length; i++) {
    const v = brep.vertices[i];
    map.set(v.id, v);
  }
  return map;
}
