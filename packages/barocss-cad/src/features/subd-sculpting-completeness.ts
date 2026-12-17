import type { Brep } from '../brep/brep-core.js';
import { nurbsOf } from '../brep/brep-core.js';
import { evaluateSurface } from '../core/math.js';
import { SpatialVertexIndex27 } from '../core/spatial-vertex-welder.js';
import type { Point, Surface } from '../types.js';
import type { SubdControlCage, SubdControlCageInput, SubdEdgeCrease } from './subd-minimal-nurbs.js';

export interface SubdVertexCrease {
  readonly vertex: number;
  /** Continuous crease sharpness in [0.0, 1.0]. */
  readonly sharpness: number;
}

export interface SubdSculptCage extends SubdControlCage {
  readonly vertexCreases?: readonly SubdVertexCrease[];
  readonly lockedVertices?: readonly number[];
}

/** Input cage accepted by SubD sculpting APIs, including flat-position / tuple-crease `brepToSubdCage` cages. */
export type SubdSculptCageInput =
  | SubdSculptCage
  | (SubdControlCageInput & {
      readonly vertexCreases?: readonly SubdVertexCrease[];
      readonly lockedVertices?: readonly number[];
      readonly weightedCreases?: readonly SubdEdgeCrease[];
    });

export interface BridgeSubdLoopsOptions {
  readonly loopA: readonly number[];
  readonly loopB: readonly number[];
  /** Number of bridge segments along the span (1..32, default: 2). */
  readonly segments?: number;
  /** Integer twist shift applied to loopB alignment (default: auto-aligned + 0). */
  readonly twist?: number;
  /** Hermite curvature tension in [0.0, 2.0] (default: 0.5). */
  readonly tension?: number;
  /** Reverse loopB winding before alignment (default: false). */
  readonly flipLoopB?: boolean;
  /** Auto-align loopB rotation to minimize total bridge chord length (default: true). */
  readonly autoAlign?: boolean;
}

export interface BridgeSubdLoopsResult {
  readonly cage: SubdSculptCage;
  readonly addedVertexIds: readonly number[];
  readonly addedFaceIndices: readonly number[];
  readonly alignedLoopB: readonly number[];
  readonly segments: number;
}

export interface SubdSymmetryPlane {
  readonly origin: Point;
  readonly normal: Point;
  readonly weldToleranceMM?: number;
}

export interface SubdMirrorSymmetryResult {
  readonly cage: SubdSculptCage;
  readonly centerlineVertexIds: readonly number[];
  readonly mirrorVertexPairs: readonly (readonly [number, number])[];
  readonly weldedCount: number;
}

export interface SubdVertexDelta {
  readonly vertex: number;
  readonly delta: Point;
}

export interface CreaseBrushOptions {
  readonly center: Point;
  readonly radiusMM: number;
  readonly targetSharpness: number;
  readonly strength?: number;
  readonly falloff?: 'smooth' | 'linear' | 'constant';
  readonly mode?: 'set' | 'add' | 'smooth';
  readonly affectVertices?: boolean;
}

export interface SubdEdgeShadingSample {
  readonly edge: readonly [number, number];
  readonly sharpness: number;
  readonly colorHex: string;
}

export interface CreaseBrushResult {
  readonly cage: SubdSculptCage;
  readonly affectedEdgeCount: number;
  readonly affectedVertexCount: number;
  readonly edgeShading: readonly SubdEdgeShadingSample[];
}

export interface BrepFacesToSubdOptions {
  readonly brep: Brep;
  readonly faceIds?: readonly string[];
  readonly subdivisionsU?: number;
  readonly subdivisionsV?: number;
  readonly lockBoundaryEdges?: boolean;
  readonly boundaryCreaseSharpness?: number;
  readonly mergeToleranceMM?: number;
}

export interface BrepFacesToSubdResult {
  readonly cage: SubdSculptCage;
  readonly sourceFaceIds: readonly string[];
  readonly lockedBoundaryVertexIds: readonly number[];
  readonly boundaryEdgeCount: number;
  readonly quadCount: number;
}

function failInvalid(detail: string): never {
  throw new Error(`[INVALID_INPUT] ${detail}`);
}

function vAdd(a: Point, b: Point): Point {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function vSub(a: Point, b: Point): Point {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function vScale(a: Point, s: number): Point {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function vDot(a: Point, b: Point): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vLen(a: Point): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function vNorm(a: Point): Point {
  const l = vLen(a);
  if (l <= 1e-15) return [0, 0, 0];
  return [a[0] / l, a[1] / l, a[2] / l];
}

function vDist(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

function isFinitePoint3(p: unknown): p is Point {
  return (
    Array.isArray(p)
    && p.length >= 3
    && typeof p[0] === 'number'
    && typeof p[1] === 'number'
    && typeof p[2] === 'number'
    && Number.isFinite(p[0])
    && Number.isFinite(p[1])
    && Number.isFinite(p[2])
  );
}

function normalizeAndValidateSculptCage(rawCage: SubdSculptCageInput): SubdSculptCage {
  if (!rawCage || typeof rawCage !== 'object') {
    failInvalid('SubD cage must provide positions and faces arrays');
  }
  const rawPos = (rawCage as { readonly positions?: unknown }).positions;
  const isTypedArray = ArrayBuffer.isView(rawPos) && !(rawPos instanceof DataView);
  if (!Array.isArray(rawPos) && !isTypedArray) {
    failInvalid('SubD cage must provide positions and faces arrays');
  }
  if (!Array.isArray(rawCage.faces)) {
    failInvalid('SubD cage must provide positions and faces arrays');
  }

  const positions: Point[] = [];
  const isFlat = isTypedArray || (Array.isArray(rawPos) && rawPos.length > 0 && typeof rawPos[0] === 'number');
  if (isFlat) {
    const arr = rawPos as ArrayLike<number>;
    if (arr.length % 3 !== 0) {
      failInvalid(`SubD cage flat positions length (${arr.length}) must be a multiple of 3`);
    }
    for (let i = 0; i < arr.length; i += 3) {
      const x = arr[i];
      const y = arr[i + 1];
      const z = arr[i + 2];
      if (
        typeof x !== 'number'
        || typeof y !== 'number'
        || typeof z !== 'number'
        || !Number.isFinite(x)
        || !Number.isFinite(y)
        || !Number.isFinite(z)
      ) {
        failInvalid(`SubD cage flat positions vertex ${i / 3} must have finite 3D coordinates`);
      }
      positions.push([x, y, z]);
    }
  } else {
    const pts = rawPos as readonly unknown[];
    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i];
      if (!isFinitePoint3(pt)) {
        failInvalid(`SubD cage positions[${i}] must be a finite 3D [x, y, z] point`);
      }
      positions.push([pt[0], pt[1], pt[2]]);
    }
  }

  const vCount = positions.length;
  const faces: (readonly number[])[] = [];
  for (let fi = 0; fi < rawCage.faces.length; fi++) {
    const f = rawCage.faces[fi];
    if (!Array.isArray(f) || f.length < 3) {
      failInvalid(`SubD cage faces[${fi}] must have at least 3 vertex indices`);
    }
    for (let k = 0; k < f.length; k++) {
      const v = f[k];
      if (!Number.isInteger(v) || v < 0 || v >= vCount) {
        failInvalid(`SubD cage faces[${fi}][${k}] vertex index ${v} out of range [0, ${vCount - 1}]`);
      }
    }
    faces.push([...f]);
  }

  const rawWeighted = (rawCage as { readonly weightedCreases?: unknown }).weightedCreases;
  let creases: SubdEdgeCrease[] | undefined;
  if (rawCage.creases !== undefined || rawWeighted !== undefined) {
    const creaseMap = new Map<string, SubdEdgeCrease>();
    const addCreaseEntry = (entry: unknown, label: string): void => {
      if (Array.isArray(entry)) {
        if (entry.length < 2) {
          failInvalid(`SubD cage ${label} tuple must have at least 2 vertex indices`);
        }
        const a = entry[0];
        const b = entry[1];
        const rawSharp = entry.length >= 3 ? entry[2] : 1;
        if (!Number.isInteger(a) || a < 0 || a >= vCount || !Number.isInteger(b) || b < 0 || b >= vCount) {
          failInvalid(`SubD cage ${label} vertex index out of range [0, ${vCount - 1}]`);
        }
        if (typeof rawSharp !== 'number' || !Number.isFinite(rawSharp)) {
          failInvalid(`SubD cage ${label} sharpness must be a finite number`);
        }
        const k = edgeKey(a, b);
        creaseMap.set(k, { edge: [a, b], sharpness: clamp01(rawSharp) });
        return;
      }
      if (entry && typeof entry === 'object') {
        const obj = entry as { readonly edge?: unknown; readonly sharpness?: unknown };
        if (!Array.isArray(obj.edge) || obj.edge.length < 2) {
          failInvalid(`SubD cage ${label} must provide an edge [a, b] tuple`);
        }
        const a = obj.edge[0];
        const b = obj.edge[1];
        const rawSharp = obj.sharpness;
        if (!Number.isInteger(a) || a < 0 || a >= vCount || !Number.isInteger(b) || b < 0 || b >= vCount) {
          failInvalid(`SubD cage ${label} edge vertex index out of range [0, ${vCount - 1}]`);
        }
        if (typeof rawSharp !== 'number' || !Number.isFinite(rawSharp)) {
          failInvalid(`SubD cage ${label} sharpness must be a finite number`);
        }
        const k = edgeKey(a, b);
        creaseMap.set(k, { edge: [a, b], sharpness: clamp01(rawSharp) });
        return;
      }
      failInvalid(`SubD cage ${label} must be a crease object or [a, b] tuple`);
    };

    if (rawCage.creases !== undefined) {
      if (!Array.isArray(rawCage.creases)) {
        failInvalid('SubD cage creases must be an array when provided');
      }
      for (let i = 0; i < rawCage.creases.length; i++) {
        addCreaseEntry(rawCage.creases[i], `creases[${i}]`);
      }
    }
    if (rawWeighted !== undefined) {
      if (!Array.isArray(rawWeighted)) {
        failInvalid('SubD cage weightedCreases must be an array when provided');
      }
      for (let i = 0; i < rawWeighted.length; i++) {
        addCreaseEntry(rawWeighted[i], `weightedCreases[${i}]`);
      }
    }
    creases = Array.from(creaseMap.values());
  }

  let vertexCreases: SubdVertexCrease[] | undefined;
  if (rawCage.vertexCreases !== undefined) {
    if (!Array.isArray(rawCage.vertexCreases)) {
      failInvalid('SubD cage vertexCreases must be an array when provided');
    }
    vertexCreases = [];
    for (let i = 0; i < rawCage.vertexCreases.length; i++) {
      const vc = rawCage.vertexCreases[i];
      if (
        !vc
        || typeof vc !== 'object'
        || !Number.isInteger(vc.vertex)
        || vc.vertex < 0
        || vc.vertex >= vCount
        || typeof vc.sharpness !== 'number'
        || !Number.isFinite(vc.sharpness)
      ) {
        failInvalid(`SubD cage vertexCreases[${i}] must specify a valid vertex index and finite sharpness`);
      }
      vertexCreases.push({ vertex: vc.vertex, sharpness: clamp01(vc.sharpness) });
    }
  }

  let lockedVertices: number[] | undefined;
  if (rawCage.lockedVertices !== undefined) {
    if (!Array.isArray(rawCage.lockedVertices)) {
      failInvalid('SubD cage lockedVertices must be an array when provided');
    }
    lockedVertices = [];
    for (let i = 0; i < rawCage.lockedVertices.length; i++) {
      const v = rawCage.lockedVertices[i];
      if (!Number.isInteger(v) || v < 0 || v >= vCount) {
        failInvalid(`SubD cage lockedVertices[${i}] vertex index ${v} out of range [0, ${vCount - 1}]`);
      }
      lockedVertices.push(v);
    }
  }

  return {
    ...(rawCage.id !== undefined ? { id: rawCage.id } : {}),
    positions,
    faces,
    ...(creases !== undefined ? { creases } : {}),
    ...(vertexCreases !== undefined ? { vertexCreases } : {}),
    ...(lockedVertices !== undefined ? { lockedVertices } : {}),
  };
}

function computeLoopCentroid(positions: readonly Point[], loop: readonly number[]): Point {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const idx of loop) {
    const p = positions[idx];
    sx += p[0];
    sy += p[1];
    sz += p[2];
  }
  const inv = 1 / Math.max(1, loop.length);
  return [sx * inv, sy * inv, sz * inv];
}

function rotateArray<T>(arr: readonly T[], shift: number): T[] {
  const n = arr.length;
  const s = ((shift % n) + n) % n;
  const out: T[] = new Array(n);
  for (let i = 0; i < n; i++) out[i] = arr[(i + s) % n];
  return out;
}

function findBestLoopShift(positions: readonly Point[], loopA: readonly number[], loopB: readonly number[]): number {
  const n = loopA.length;
  let bestShift = 0;
  let bestDist = Infinity;
  for (let shift = 0; shift < n; shift++) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += vDist(positions[loopA[i]], positions[loopB[(i + shift) % n]]);
    }
    if (sum < bestDist) {
      bestDist = sum;
      bestShift = shift;
    }
  }
  return bestShift;
}

function estimateLoopVertexOutwardTangent(
  cage: SubdSculptCage,
  loopSet: ReadonlySet<number>,
  vertexIdx: number,
  fallbackDir: Point,
): Point {
  const p = cage.positions[vertexIdx];
  let accum: Point = [0, 0, 0];
  let count = 0;
  for (const face of cage.faces) {
    const idx = face.indexOf(vertexIdx);
    if (idx < 0) continue;
    const prev = face[(idx + face.length - 1) % face.length];
    const next = face[(idx + 1) % face.length];
    if (!loopSet.has(prev)) {
      accum = vAdd(accum, vSub(p, cage.positions[prev]));
      count++;
    }
    if (!loopSet.has(next)) {
      accum = vAdd(accum, vSub(p, cage.positions[next]));
      count++;
    }
  }
  if (count > 0 && vLen(accum) > 1e-9) {
    return vNorm(accum);
  }
  return fallbackDir;
}

/**
 * Bridges two open SubD edge loops with controllable segments, twist alignment,
 * and cubic Hermite curvature tension.
 */
export function bridgeSubdLoops(
  rawCage: SubdSculptCageInput,
  options: BridgeSubdLoopsOptions,
): BridgeSubdLoopsResult {
  const cage = normalizeAndValidateSculptCage(rawCage);
  if (!options || !Array.isArray(options.loopA) || !Array.isArray(options.loopB)) {
    failInvalid('bridgeSubdLoops requires loopA and loopB vertex index arrays');
  }
  const n = options.loopA.length;
  if (n < 3 || options.loopB.length !== n) {
    failInvalid('bridgeSubdLoops requires loopA and loopB of equal length >= 3');
  }
  for (let i = 0; i < n; i++) {
    const a = options.loopA[i];
    const b = options.loopB[i];
    if (!Number.isInteger(a) || a < 0 || a >= cage.positions.length) {
      failInvalid(`loopA[${i}] vertex index ${a} out of range`);
    }
    if (!Number.isInteger(b) || b < 0 || b >= cage.positions.length) {
      failInvalid(`loopB[${i}] vertex index ${b} out of range`);
    }
  }

  const segments = Math.round(options.segments ?? 2);
  if (!Number.isInteger(segments) || segments < 1 || segments > 32) {
    failInvalid('bridgeSubdLoops segments must be an integer in [1, 32]');
  }
  const tension = options.tension ?? 0.5;
  if (!Number.isFinite(tension) || tension < 0 || tension > 2) {
    failInvalid('bridgeSubdLoops tension must be in [0, 2]');
  }

  let loopBWork = options.flipLoopB ? [...options.loopB].reverse() : [...options.loopB];
  const baseShift = options.autoAlign === false ? 0 : findBestLoopShift(cage.positions, options.loopA, loopBWork);
  const totalShift = baseShift + Math.round(options.twist ?? 0);
  loopBWork = rotateArray(loopBWork, totalShift);

  const cA = computeLoopCentroid(cage.positions, options.loopA);
  const cB = computeLoopCentroid(cage.positions, loopBWork);
  const dirAB = vNorm(vSub(cB, cA));
  const dirBA = vScale(dirAB, -1);

  const setA = new Set(options.loopA);
  const setB = new Set(loopBWork);

  const positions: Point[] = cage.positions.map((p) => [p[0], p[1], p[2]]);
  const faces: (readonly number[])[] = cage.faces.map((f) => [...f]);
  const addedVertexIds: number[] = [];
  const addedFaceIndices: number[] = [];

  // Build ring table: ring[0] = loopA, ring[segments] = loopBWork, interior rings Hermite-interpolated
  const rings: number[][] = [Array.from(options.loopA)];
  for (let s = 1; s < segments; s++) {
    const t = s / segments;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;

    const ring: number[] = [];
    for (let i = 0; i < n; i++) {
      const p0 = cage.positions[options.loopA[i]];
      const p1 = cage.positions[loopBWork[i]];
      const chord = vDist(p0, p1);
      const t0Dir = estimateLoopVertexOutwardTangent(cage, setA, options.loopA[i], dirAB);
      const t1Dir = estimateLoopVertexOutwardTangent(cage, setB, loopBWork[i], dirBA);
      const m0 = vScale(t0Dir, chord * tension);
      const m1 = vScale(vScale(t1Dir, -1), chord * tension);

      const pt: Point = [
        h00 * p0[0] + h10 * m0[0] + h01 * p1[0] + h11 * m1[0],
        h00 * p0[1] + h10 * m0[1] + h01 * p1[1] + h11 * m1[1],
        h00 * p0[2] + h10 * m0[2] + h01 * p1[2] + h11 * m1[2],
      ];
      const vId = positions.length;
      positions.push(pt);
      addedVertexIds.push(vId);
      ring.push(vId);
    }
    rings.push(ring);
  }
  rings.push(loopBWork);

  for (let s = 0; s < segments; s++) {
    const r0 = rings[s];
    const r1 = rings[s + 1];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      addedFaceIndices.push(faces.length);
      faces.push([r0[i], r0[j], r1[j], r1[i]]);
    }
  }

  return {
    cage: {
      ...cage,
      positions,
      faces,
    },
    addedVertexIds,
    addedFaceIndices,
    alignedLoopB: loopBWork,
    segments,
  };
}

function reflectPointAcrossPlane(p: Point, origin: Point, unitNormal: Point): Point {
  const d = vDot(vSub(p, origin), unitNormal);
  return vSub(p, vScale(unitNormal, 2 * d));
}

function reflectVectorAcrossPlane(v: Point, unitNormal: Point): Point {
  const d = vDot(v, unitNormal);
  return vSub(v, vScale(unitNormal, 2 * d));
}

function projectPointOntoPlane(p: Point, origin: Point, unitNormal: Point): Point {
  const d = vDot(vSub(p, origin), unitNormal);
  return vSub(p, vScale(unitNormal, d));
}

/**
 * Mirrors a SubD cage across a user-defined datum plane and automatically welds
 * centerline vertices within `weldToleranceMM` onto the symmetry plane.
 */
export function applySubdMirrorSymmetry(
  rawCage: SubdSculptCageInput,
  plane: SubdSymmetryPlane,
): SubdMirrorSymmetryResult {
  const cage = normalizeAndValidateSculptCage(rawCage);
  if (!plane || !isFinitePoint3(plane.origin) || !isFinitePoint3(plane.normal)) {
    failInvalid('applySubdMirrorSymmetry requires finite 3D plane origin and normal');
  }
  const nLen = vLen(plane.normal);
  if (!Number.isFinite(nLen) || nLen <= 1e-12) {
    failInvalid('Symmetry plane normal must be a finite non-zero 3D vector');
  }
  const unitN = vScale(plane.normal, 1 / nLen);
  const weldTol = plane.weldToleranceMM ?? 1e-3;
  if (!Number.isFinite(weldTol) || weldTol < 0) {
    failInvalid('weldToleranceMM must be non-negative');
  }

  const origCount = cage.positions.length;
  const positions: Point[] = cage.positions.map((p) => [p[0], p[1], p[2]]);
  const mirrorMap = new Int32Array(origCount);
  const centerlineVertexIds: number[] = [];
  const mirrorVertexPairs: [number, number][] = [];
  let weldedCount = 0;

  for (let i = 0; i < origCount; i++) {
    const p = positions[i];
    const signedDist = vDot(vSub(p, plane.origin), unitN);
    if (Math.abs(signedDist) <= weldTol) {
      // Snap centerline vertex exactly onto the symmetry plane and weld
      positions[i] = projectPointOntoPlane(p, plane.origin, unitN);
      mirrorMap[i] = i;
      centerlineVertexIds.push(i);
      weldedCount++;
    } else {
      const mirroredPt = reflectPointAcrossPlane(p, plane.origin, unitN);
      const mIdx = positions.length;
      positions.push(mirroredPt);
      mirrorMap[i] = mIdx;
      mirrorVertexPairs.push([i, mIdx]);
    }
  }

  const faces: (readonly number[])[] = cage.faces.map((f) => [...f]);
  for (const f of cage.faces) {
    // Reverse winding of mirrored face to preserve consistent outward orientation
    const mf = f.map((vid) => mirrorMap[vid]).reverse();
    faces.push(mf);
  }

  // Mirror creases as well
  const creases: SubdEdgeCrease[] = cage.creases ? cage.creases.map((c) => ({ edge: [c.edge[0], c.edge[1]], sharpness: c.sharpness })) : [];
  if (cage.creases) {
    const seen = new Set(creases.map((c) => edgeKey(c.edge[0], c.edge[1])));
    for (const c of cage.creases) {
      const ma = mirrorMap[c.edge[0]];
      const mb = mirrorMap[c.edge[1]];
      const k = edgeKey(ma, mb);
      if (!seen.has(k)) {
        seen.add(k);
        creases.push({ edge: [ma, mb], sharpness: c.sharpness });
      }
    }
  }

  return {
    cage: {
      ...cage,
      positions,
      faces,
      creases,
    },
    centerlineVertexIds,
    mirrorVertexPairs,
    weldedCount,
  };
}

/**
 * Applies live symmetric vertex sculpting deltas to a mirrored SubD cage:
 * moving a vertex automatically moves its mirror partner across the symmetry plane,
 * while centerline vertices remain constrained to the plane and locked vertices stay fixed.
 */
export function sculptSubdWithSymmetry(
  rawCage: SubdSculptCageInput,
  plane: SubdSymmetryPlane,
  deltas: readonly SubdVertexDelta[],
  mirrorVertexPairs?: readonly (readonly [number, number])[],
): SubdSculptCage {
  const cage = normalizeAndValidateSculptCage(rawCage);
  if (!plane || !isFinitePoint3(plane.origin) || !isFinitePoint3(plane.normal)) {
    failInvalid('sculptSubdWithSymmetry requires finite 3D plane origin and normal');
  }
  if (!Array.isArray(deltas)) {
    failInvalid('sculptSubdWithSymmetry requires a deltas array');
  }
  const nLen = vLen(plane.normal);
  if (!Number.isFinite(nLen) || nLen <= 1e-12) {
    failInvalid('Symmetry plane normal must be non-zero');
  }
  const unitN = vScale(plane.normal, 1 / nLen);
  const weldTol = plane.weldToleranceMM ?? 1e-3;
  const locked = new Set(cage.lockedVertices ?? []);

  // Build symmetric partner lookup
  const partner = new Map<number, number>();
  if (mirrorVertexPairs) {
    for (const [a, b] of mirrorVertexPairs) {
      partner.set(a, b);
      partner.set(b, a);
    }
  } else {
    for (let i = 0; i < cage.positions.length; i++) {
      const ref = reflectPointAcrossPlane(cage.positions[i], plane.origin, unitN);
      for (let j = i + 1; j < cage.positions.length; j++) {
        if (vDist(ref, cage.positions[j]) <= Math.max(weldTol * 2, 1e-3)) {
          partner.set(i, j);
          partner.set(j, i);
          break;
        }
      }
    }
  }

  const positions: Point[] = cage.positions.map((p) => [p[0], p[1], p[2]]);
  for (const item of deltas) {
    if (!item || typeof item !== 'object' || !isFinitePoint3(item.delta)) {
      failInvalid('sculptSubdWithSymmetry delta entries must specify a finite 3D delta vector');
    }
    const vid = item.vertex;
    if (!Number.isInteger(vid) || vid < 0 || vid >= positions.length) {
      failInvalid(`Vertex index ${vid} out of range`);
    }
    if (locked.has(vid)) continue;
    const dPlane = vDot(vSub(positions[vid], plane.origin), unitN);
    if (Math.abs(dPlane) <= weldTol) {
      // Centerline vertex: project delta onto the symmetry plane
      const projectedDelta = vSub(item.delta, vScale(unitN, vDot(item.delta, unitN)));
      positions[vid] = vAdd(positions[vid], projectedDelta);
    } else {
      positions[vid] = vAdd(positions[vid], item.delta);
      const mate = partner.get(vid);
      if (mate !== undefined && !locked.has(mate)) {
        const refDelta = reflectVectorAcrossPlane(item.delta, unitN);
        positions[mate] = vAdd(positions[mate], refDelta);
      }
    }
  }

  return {
    ...cage,
    positions,
  };
}

function brushFalloffWeight(distRatio: number, falloff: 'smooth' | 'linear' | 'constant'): number {
  if (distRatio >= 1) return 0;
  if (falloff === 'constant') return 1;
  if (falloff === 'linear') return 1 - distRatio;
  // Smoothstep falloff: 1 - (3r^2 - 2r^3)
  const r2 = distRatio * distRatio;
  return 1 - (3 * r2 - 2 * r2 * distRatio);
}

function sharpnessToColorHex(s: number): string {
  const v = clamp01(s);
  if (v <= 0.05) return '#3b82f6'; // smooth blue
  if (v < 0.75) return '#f59e0b';  // semi-sharp amber
  return '#ef4444';                // sharp red
}

/**
 * Applies a continuous 3D crease-weight brush (`0.0..1.0`) to cage edges and vertices
 * within `radiusMM` of `center`, returning updated crease weights and sharpness shading colors.
 */
export function paintSubdCreaseWeights(
  rawCage: SubdSculptCageInput,
  options: CreaseBrushOptions,
): CreaseBrushResult {
  const cage = normalizeAndValidateSculptCage(rawCage);
  if (!options || !isFinitePoint3(options.center)) {
    failInvalid('paintSubdCreaseWeights requires a finite 3D brush center');
  }
  if (!Number.isFinite(options.radiusMM) || options.radiusMM <= 0) {
    failInvalid('paintSubdCreaseWeights requires positive radiusMM');
  }
  if (!Number.isFinite(options.targetSharpness) || options.targetSharpness < 0 || options.targetSharpness > 1) {
    failInvalid('targetSharpness must be in [0.0, 1.0]');
  }
  const strength = options.strength ?? 1.0;
  if (!Number.isFinite(strength) || strength <= 0 || strength > 1) {
    failInvalid('brush strength must be in (0, 1]');
  }
  const falloff = options.falloff ?? 'smooth';
  const mode = options.mode ?? 'set';

  // Collect all unique undirected edges from faces
  const allEdges = new Map<string, [number, number]>();
  for (const f of cage.faces) {
    for (let i = 0; i < f.length; i++) {
      const a = f[i];
      const b = f[(i + 1) % f.length];
      const k = edgeKey(a, b);
      if (!allEdges.has(k)) allEdges.set(k, a < b ? [a, b] : [b, a]);
    }
  }

  const edgeSharpness = new Map<string, number>();
  for (const c of cage.creases ?? []) {
    edgeSharpness.set(edgeKey(c.edge[0], c.edge[1]), clamp01(c.sharpness));
  }

  let affectedEdgeCount = 0;
  for (const [k, [a, b]] of allEdges.entries()) {
    const mid = vScale(vAdd(cage.positions[a], cage.positions[b]), 0.5);
    const d = vDist(mid, options.center);
    if (d >= options.radiusMM) continue;
    const w = brushFalloffWeight(d / options.radiusMM, falloff) * strength;
    if (w <= 1e-9) continue;
    const prev = edgeSharpness.get(k) ?? 0;
    let next: number;
    if (mode === 'add') next = clamp01(prev + options.targetSharpness * w);
    else if (mode === 'smooth') next = clamp01(prev * (1 - w));
    else next = clamp01(prev * (1 - w) + options.targetSharpness * w);
    edgeSharpness.set(k, next);
    affectedEdgeCount++;
  }

  const creases: SubdEdgeCrease[] = [];
  const edgeShading: SubdEdgeShadingSample[] = [];
  for (const [k, edge] of allEdges.entries()) {
    const s = edgeSharpness.get(k) ?? 0;
    if (s > 1e-6) creases.push({ edge, sharpness: s });
    edgeShading.push({ edge, sharpness: s, colorHex: sharpnessToColorHex(s) });
  }

  // Optional per-vertex crease weights
  const vSharpMap = new Map<number, number>();
  for (const vc of cage.vertexCreases ?? []) vSharpMap.set(vc.vertex, clamp01(vc.sharpness));
  let affectedVertexCount = 0;
  if (options.affectVertices !== false) {
    for (let i = 0; i < cage.positions.length; i++) {
      const d = vDist(cage.positions[i], options.center);
      if (d >= options.radiusMM) continue;
      const w = brushFalloffWeight(d / options.radiusMM, falloff) * strength;
      if (w <= 1e-9) continue;
      const prev = vSharpMap.get(i) ?? 0;
      let next: number;
      if (mode === 'add') next = clamp01(prev + options.targetSharpness * w);
      else if (mode === 'smooth') next = clamp01(prev * (1 - w));
      else next = clamp01(prev * (1 - w) + options.targetSharpness * w);
      vSharpMap.set(i, next);
      affectedVertexCount++;
    }
  }
  const vertexCreases: SubdVertexCrease[] = [];
  for (const [vertex, sharpness] of vSharpMap.entries()) {
    if (sharpness > 1e-6) vertexCreases.push({ vertex, sharpness });
  }

  return {
    cage: {
      ...cage,
      creases,
      vertexCreases,
    },
    affectedEdgeCount,
    affectedVertexCount,
    edgeShading,
  };
}

function surfaceDomain(surface: Surface): { u0: number; u1: number; v0: number; v1: number } {
  const u0 = surface.knotsU[surface.degreeU];
  const u1 = surface.knotsU[surface.controlPoints.length];
  const v0 = surface.knotsV[surface.degreeV];
  const v1 = surface.knotsV[surface.controlPoints[0].length];
  return { u0, u1, v0, v1 };
}

/**
 * Converts selected B-Rep faces into an editable quad-dominant SubD cage while locking
 * boundary vertices and tagging boundary edges with sharp creases to preserve G1/C0
 * contact with the surrounding B-Rep solid.
 */
export function brepFacesToSubdCage(options: BrepFacesToSubdOptions): BrepFacesToSubdResult {
  if (!options || !options.brep || !Array.isArray(options.brep.faces) || options.brep.faces.length === 0) {
    failInvalid('brepFacesToSubdCage requires a non-empty B-Rep');
  }
  const subU = Math.round(options.subdivisionsU ?? 2);
  const subV = Math.round(options.subdivisionsV ?? 2);
  if (!Number.isInteger(subU) || subU < 1 || subU > 32 || !Number.isInteger(subV) || subV < 1 || subV > 32) {
    failInvalid('subdivisionsU and subdivisionsV must be integers in [1, 32]');
  }
  const mergeTol = options.mergeToleranceMM ?? 1e-3;
  const lockBoundary = options.lockBoundaryEdges ?? true;
  const boundarySharpness = clamp01(options.boundaryCreaseSharpness ?? 1.0);

  const filterSet = options.faceIds ? new Set(options.faceIds) : null;
  const selectedFaces = filterSet
    ? options.brep.faces.filter((f) => filterSet.has(f.id))
    : options.brep.faces;
  if (selectedFaces.length === 0) {
    failInvalid('No matching B-Rep faces found for brepFacesToSubdCage');
  }

  const welder = new SpatialVertexIndex27(Math.max(mergeTol, 1e-6));
  const faces: [number, number, number, number][] = [];
  const sourceFaceIds: string[] = [];

  for (const face of selectedFaces) {
    sourceFaceIds.push(face.id);
    const surf = nurbsOf(face, 'brepFacesToSubdCage');
    const { u0, u1, v0, v1 } = surfaceDomain(surf);
    const rev = face.sense === 'reversed';

    const grid: number[][] = [];
    for (let i = 0; i <= subU; i++) {
      const u = u0 + ((u1 - u0) * i) / subU;
      const row: number[] = [];
      for (let j = 0; j <= subV; j++) {
        const v = v0 + ((v1 - v0) * j) / subV;
        const pt = evaluateSurface(surf, u, v);
        row.push(welder.getOrInsert(pt[0], pt[1], pt[2]));
      }
      grid.push(row);
    }

    for (let i = 0; i < subU; i++) {
      for (let j = 0; j < subV; j++) {
        const v00 = grid[i][j];
        const v10 = grid[i + 1][j];
        const v11 = grid[i + 1][j + 1];
        const v01 = grid[i][j + 1];
        faces.push(rev ? [v00, v01, v11, v10] : [v00, v10, v11, v01]);
      }
    }
  }

  // Detect open boundary edges (used by only 1 quad in the extracted SubD cage)
  const edgeUseCount = new Map<string, { edge: [number, number]; count: number }>();
  for (const q of faces) {
    for (let i = 0; i < 4; i++) {
      const a = q[i];
      const b = q[(i + 1) % 4];
      const k = edgeKey(a, b);
      const rec = edgeUseCount.get(k);
      if (rec) rec.count++;
      else edgeUseCount.set(k, { edge: a < b ? [a, b] : [b, a], count: 1 });
    }
  }

  const lockedBoundarySet = new Set<number>();
  const creases: SubdEdgeCrease[] = [];
  let boundaryEdgeCount = 0;

  for (const rec of edgeUseCount.values()) {
    if (rec.count === 1) {
      boundaryEdgeCount++;
      if (lockBoundary) {
        lockedBoundarySet.add(rec.edge[0]);
        lockedBoundarySet.add(rec.edge[1]);
      }
      if (boundarySharpness > 1e-6) {
        creases.push({ edge: rec.edge, sharpness: boundarySharpness });
      }
    }
  }

  const lockedBoundaryVertexIds = Array.from(lockedBoundarySet).sort((a, b) => a - b);

  return {
    cage: {
      id: `${options.brep.source.id}_subd`,
      positions: welder.getPoints(),
      faces,
      creases,
      lockedVertices: lockedBoundaryVertexIds,
    },
    sourceFaceIds,
    lockedBoundaryVertexIds,
    boundaryEdgeCount,
    quadCount: faces.length,
  };
}
