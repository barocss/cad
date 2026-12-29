// Developable surface unrolling, G1 tangent face-chain expansion, 2D placement transform,
// and exact trimmed-boundary + inner-hole containment validation for curved Emboss/Deboss (#3909).
//
// Layer 2 (brep/) pure analytic geometry module — zero upward imports from features/ or part/.
import { curveDomain, curveEvaluator } from '../core/math.js';
import { add, dist, dot, len, scale, sub, unit, addScaled, subScaled, dotSub, dist2, clamp, neg, unitCross, div3, lenSq, reject3 } from '../core/vec3.js';
import type { Point } from '../types.js';
import type { AnalyticConeDescriptor } from './analytic-descriptor.js';
import { facesOf, regionRings } from './analytic-boolean.js';
import { normalOut, to2, to3, type GFace } from './analytic-surface.js';
import type { Brep } from './brep-core.js';
import { sampleNurbsSurface, tryFitCone } from './brep-heal-fit.js';

type Edge = Brep['edges'][number];
type Face = Brep['faces'][number];
import {
  locateInRegion, regionBox, regionInteriorPoint, segAt,
  type CurveRegion2, type CurveSegment2, type XY,
} from './curved-arrangement.js';

import { addToMapSet } from '../core/kernel-ssot-utils.js';

import { isNurbsFace } from './brep-core.js';

export type EmbossWrapRefusalCode =
  | 'EMBOSS_WRAP_INVALID_INPUT'
  | 'EMBOSS_WRAP_UNSUPPORTED_FACE'
  | 'EMBOSS_WRAP_OUT_OF_BOUNDS'
  | 'EMBOSS_WRAP_HOLE_COLLISION'
  | 'EMBOSS_WRAP_TANGENT_CHAIN_BROKEN';

export interface EmbossWrapPlacement {
  /** 2D translation along developed arc-length / chart X axis (mm, default 0). */
  readonly offsetX?: number;
  /** 2D translation along ruling / chart Y axis (mm, default 0). */
  readonly offsetY?: number;
  /** 2D counterclockwise rotation angle in chart plane before translation (degrees, default 0). */
  readonly rotationDeg?: number;
}

export interface NormalizedEmbossWrapPlacement {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly rotationDeg: number;
  readonly cosR: number;
  readonly sinR: number;
  readonly isIdentity: boolean;
}

export interface EmbossWrapSketchPlaneHint {
  readonly origin: Point;
  readonly normal: Point;
  readonly xAxis?: Point;
}

export interface EmbossWrapResolveOptions {
  /** Expand seed face(s) across G1-continuous tangent ruling seams (`planar <-> cylindrical <-> planar` or coaxial cones). */
  readonly tangentChain?: boolean;
  /** Optional sketch plane used for deterministic unique face inference when `faces` is omitted/empty. */
  readonly sketchPlane?: EmbossWrapSketchPlaneHint;
  /** Optional geometric tolerance (mm). */
  readonly tolerance?: number;
}

export interface EmbossWrapResolvedFaces {
  readonly faceIndices: readonly number[];
  readonly faceNames: readonly string[];
  readonly inferred: boolean;
  readonly tangentChainExpanded: boolean;
}

export interface EmbossWrapStripEval {
  readonly point: Point;
  readonly normal: Point;
  readonly brepFaceIndex: number;
  readonly stripIndex: number;
}

export interface EmbossWrapFaceStrip {
  readonly stripIndex: number;
  readonly brepFaceIndex: number;
  readonly faceId: string;
  readonly faceName: string;
  readonly surfaceKind: 'plane' | 'cylinder' | 'cone';
  readonly sMin: number;
  readonly sMax: number;
  readonly vMin: number;
  readonly vMax: number;
  /** Exact isometric map from chart `(s, v)` (in mm relative to chart origin) to 3D point and outward unit normal. */
  readonly to3D: (s: number, v: number) => { readonly point: Point; readonly normal: Point };
  /** Exact inverse map from a 3D point on this face to chart `(s, v)` (or null if outside strip). */
  readonly from3D: (p: Point) => XY | null;
}

export interface EmbossWrapChart {
  readonly kind: 'chain' | 'cone';
  readonly strips: readonly EmbossWrapFaceStrip[];
  /** Shared G1 seam edge IDs connecting adjacent strips in this chart (crossing them is permitted). */
  readonly internalSeamEdgeIds: ReadonlySet<string>;
  /** Shared internal seam `s` coordinates for fast seam-splitting in chain charts. */
  readonly internalSeamS: readonly number[];
  /** Non-null when a closed cylindrical chain wraps a full 360 deg loop of circumference `periodicS`. */
  readonly periodicS: number | null;
  readonly sMin: number;
  readonly sMax: number;
  readonly vMin: number;
  readonly vMax: number;
  readonly evaluate: (s: number, v: number, preferredStripIndex?: number) => EmbossWrapStripEval | null;
  readonly findStripIndex: (s: number, v: number, tol?: number, preferredStripIndex?: number) => number;
}

export interface EmbossWrapProfileRing2D {
  readonly id: string;
  readonly role: 'outer' | 'hole';
  readonly domain: readonly [number, number];
  readonly evaluate2D: (t: number) => XY;
  readonly inwardPointAt2D?: (t: number) => XY;
}

export interface EmbossWrapValidationFailure {
  readonly code: EmbossWrapRefusalCode;
  readonly profileId: string;
  readonly faceName?: string;
  readonly detail: string;
  readonly hint: string;
  readonly samplePoint2D?: XY;
}

export type EmbossWrapValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly failure: EmbossWrapValidationFailure };

const G1_NORMAL_DOT_TOL = 0.995; // ~5.7 deg max normal jump across G1 tangent seams
const AXIS_ALIGN_DOT_TOL = 1 - 1e-4;
const PERP_DOT_TOL = 1e-4;

function baseFaceName(name: string): string {
  const idx = name.indexOf('#');
  return idx >= 0 ? name.slice(0, idx) : name;
}

function wrapAngleNear(angle: number, reference: number): number {
  const twoPi = 2 * Math.PI;
  let delta = (angle - reference) % twoPi;
  if (delta > Math.PI) delta -= twoPi;
  if (delta < -Math.PI) delta += twoPi;
  return reference + delta;
}

function buildOrthonormalPerp(axis: Point): { readonly e1: Point; readonly e2: Point } {
  const a = unit(axis);
  const seed: Point = Math.abs(a[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const e1 = unit(reject3(seed, a));
  const e2 = unitCross(a, e1);
  return { e1, e2 };
}

/** Validate and normalize 2D placement parameters (`offsetX`, `offsetY`, `rotationDeg`). */
export function validateEmbossWrapPlacement(
  placement: EmbossWrapPlacement = {},
): { readonly ok: true; readonly value: NormalizedEmbossWrapPlacement } | { readonly ok: false; readonly code: EmbossWrapRefusalCode; readonly message: string } {
  const rawX: unknown = placement.offsetX === undefined ? 0 : placement.offsetX;
  const rawY: unknown = placement.offsetY === undefined ? 0 : placement.offsetY;
  const rawR: unknown = placement.rotationDeg === undefined ? 0 : placement.rotationDeg;
  if (typeof rawX !== 'number' || !Number.isFinite(rawX)) {
    return { ok: false, code: 'EMBOSS_WRAP_INVALID_INPUT', message: `offsetX must be a finite number (got ${String(rawX)}).` };
  }
  if (typeof rawY !== 'number' || !Number.isFinite(rawY)) {
    return { ok: false, code: 'EMBOSS_WRAP_INVALID_INPUT', message: `offsetY must be a finite number (got ${String(rawY)}).` };
  }
  if (typeof rawR !== 'number' || !Number.isFinite(rawR)) {
    return { ok: false, code: 'EMBOSS_WRAP_INVALID_INPUT', message: `rotationDeg must be a finite number (got ${String(rawR)}).` };
  }
  const offsetX = Object.is(rawX, -0) ? 0 : rawX;
  const offsetY = Object.is(rawY, -0) ? 0 : rawY;
  const rotationDeg = Object.is(rawR, -0) ? 0 : rawR;
  const rad = (rotationDeg * Math.PI) / 180;
  const isIdentity = offsetX === 0 && offsetY === 0 && rotationDeg === 0;
  return {
    ok: true,
    value: {
      offsetX,
      offsetY,
      rotationDeg,
      cosR: isIdentity ? 1 : Math.cos(rad),
      sinR: isIdentity ? 0 : Math.sin(rad),
      isIdentity,
    },
  };
}

/** Apply exact 2D rigid placement (`rotationDeg` CCW around origin, then `+ [offsetX, offsetY]`). */
export function transformWrapPoint2D(pt: XY, placement: NormalizedEmbossWrapPlacement): XY {
  if (placement.isIdentity) return [pt[0], pt[1]];
  return [
    pt[0] * placement.cosR - pt[1] * placement.sinR + placement.offsetX,
    pt[0] * placement.sinR + pt[1] * placement.cosR + placement.offsetY,
  ];
}

interface FaceAdjacencyEdge {
  readonly edge: Edge;
  readonly faceA: number;
  readonly faceB: number;
  readonly isStraight: boolean;
  readonly start: Point;
  readonly end: Point;
  readonly midpoint: Point;
  readonly dir: Point;
}

function buildFaceAdjacency(brep: Brep, tol: number): FaceAdjacencyEdge[] {
  const faceIndexById = new Map<string, number>();
  brep.faces.forEach((f, idx) => faceIndexById.set(f.id, idx));
  const loopFace = new Map<string, number>();
  for (const l of brep.loops) {
    const idx = faceIndexById.get(l.face);
    if (idx !== undefined) loopFace.set(l.id, idx);
  }
  const edgeFaces = new Map<string, Set<number>>();
  for (const ce of brep.coedges) {
    const fi = loopFace.get(ce.loop);
    if (fi === undefined) continue;
    addToMapSet(edgeFaces, ce.edge, fi);
  }

  const out: FaceAdjacencyEdge[] = [];
  for (const edge of brep.edges) {
    const set = edgeFaces.get(edge.id);
    if (!set || set.size !== 2) continue;
    const [faceA, faceB] = [...set].sort((a, b) => a - b);
    const [u0, u1] = curveDomain(edge.curve);
    const ev = curveEvaluator(edge.curve);
    const p0 = ev(u0);
    const p1 = ev(u1);
    const pm = ev(0.5 * (u0 + u1));
    const chord = sub(p1, p0);
    const chordLen = len(chord);
    let isStraight = false;
    let dir: Point = [0, 0, 1];
    if (chordLen > tol * 10) {
      dir = div3(chord, chordLen);
      isStraight = true;
      for (const f of [0.25, 0.5, 0.75]) {
        const q = ev(u0 + (u1 - u0) * f);
        const rel = sub(q, p0);
        const proj = scale(dir, dot(rel, dir));
        if (dist(rel, proj) > Math.max(tol * 10, 1e-4 * chordLen)) {
          isStraight = false;
          break;
        }
      }
    }
    out.push({ edge, faceA, faceB, isStraight, start: p0, end: p1, midpoint: pm, dir });
  }
  return out;
}

const inferredConeCache = new WeakMap<Face, AnalyticConeDescriptor | null>();

function coneDescriptorOf(face: Face, tol = 1e-4): AnalyticConeDescriptor | null {
  if (face.analytic?.kind === 'cone') return face.analytic;
  if (face.analytic || !isNurbsFace(face)) return null;
  if (inferredConeCache.has(face)) return inferredConeCache.get(face) ?? null;
  const samples = sampleNurbsSurface(face.surface, face.sense, 7);
  const fit = tryFitCone(samples, Math.max(tol, 1e-4));
  const desc = fit?.descriptor.kind === 'cone' ? fit.descriptor : null;
  inferredConeCache.set(face, desc);
  return desc;
}

function faceKindOf(face: Face, gf: GFace): 'plane' | 'cylinder' | 'cone' | 'other' {
  if (gf.surf.kind === 'plane') return 'plane';
  if (gf.surf.kind === 'cylinder') return 'cylinder';
  if (coneDescriptorOf(face) !== null) return 'cone';
  return 'other';
}

function outwardNormalAtFacePoint(face: Face, gf: GFace, pt: Point): Point {
  if (gf.surf.kind === 'plane') {
    return normalOut(gf, pt);
  }
  if (gf.surf.kind === 'cylinder') {
    return normalOut(gf, pt);
  }
  const coneAn = coneDescriptorOf(face);
  if (coneAn) {
    const rel = sub(pt, coneAn.origin);
    const perp = subScaled(rel, coneAn.axis, dot(rel, coneAn.axis));
    const rLen = len(perp);
    if (rLen > 1e-12) {
      const rHat = div3(perp, rLen);
      return unit(scale(subScaled(scale(rHat, Math.cos(coneAn.halfAngle)), coneAn.axis, Math.sin(coneAn.halfAngle)), coneAn.outward));
    }
  }
  return normalOut(gf, pt);
}

function sameCoaxialCone(a: AnalyticConeDescriptor, b: AnalyticConeDescriptor, tol: number): boolean {
  if (a.outward !== b.outward) return false;
  if (Math.abs(dot(a.axis, b.axis) - 1) > 1e-4) return false;
  if (Math.abs(a.halfAngle - b.halfAngle) > 1e-4) return false;
  const apexA = subScaled(a.origin, a.axis, a.radius / Math.tan(a.halfAngle));
  const apexB = subScaled(b.origin, b.axis, b.radius / Math.tan(b.halfAngle));
  return dist(apexA, apexB) <= Math.max(tol * 20, 1e-3);
}

/**
 * Resolve seed face names (or infer a unique developable target face from `sketchPlane` when
 * `faces` is omitted/empty) and optionally expand across G1-continuous tangent seams.
 * Both explicit selection and inferred selection pass through this single deterministic path.
 */
export function resolveEmbossWrapFaces(
  brep: Brep,
  faces: readonly string[] | undefined,
  options: EmbossWrapResolveOptions = {},
  precomputedBaseFaces?: readonly GFace[],
): { readonly ok: true; readonly resolved: EmbossWrapResolvedFaces } | { readonly ok: false; readonly code: EmbossWrapRefusalCode; readonly message: string } {
  if (!brep.faces.length) {
    return { ok: false, code: 'EMBOSS_WRAP_INVALID_INPUT', message: 'Target body has no faces.' };
  }
  const tol = options.tolerance ?? 1e-4;
  if (!Number.isFinite(tol) || tol <= 0) {
    return { ok: false, code: 'EMBOSS_WRAP_INVALID_INPUT', message: `tolerance must be positive finite (got ${String(tol)}).` };
  }
  const allBaseFaces = precomputedBaseFaces ?? facesOf(brep, 0, Math.min(tol, 1e-5));

  const seedIndices: number[] = [];
  let inferred = false;

  if (faces && faces.length > 0) {
    const seen = new Set<number>();
    for (const ref of faces) {
      if (typeof ref !== 'string' || !ref.trim()) {
        return { ok: false, code: 'EMBOSS_WRAP_INVALID_INPUT', message: 'Target face name must be a non-empty string.' };
      }
      const matches: number[] = [];
      for (let i = 0; i < brep.faces.length; i++) {
        const bf = brep.faces[i];
        if (bf.id === ref || bf.name === ref || (bf.name && baseFaceName(bf.name) === ref)) {
          matches.push(i);
        }
      }
      if (matches.length === 0) {
        return { ok: false, code: 'EMBOSS_WRAP_INVALID_INPUT', message: `Target face "${ref}" was not found on the body.` };
      }
      for (const m of matches) {
        if (!seen.has(m)) {
          seen.add(m);
          seedIndices.push(m);
        }
      }
    }
  } else {
    // Deterministic unique inference from sketchPlane
    const sk = options.sketchPlane;
    if (!sk) {
      return {
        ok: false,
        code: 'EMBOSS_WRAP_INVALID_INPUT',
        message: 'No target faces specified and no sketchPlane available to infer a unique target face.',
      };
    }
    const nLen = len(sk.normal);
    if (!Number.isFinite(nLen) || nLen <= 1e-9) {
      return { ok: false, code: 'EMBOSS_WRAP_INVALID_INPUT', message: 'sketchPlane normal must be non-zero finite.' };
    }
    const skN = scale(sk.normal, 1 / nLen);
    const candidates: { readonly idx: number; readonly distScore: number }[] = [];
    for (let i = 0; i < brep.faces.length; i++) {
      const gf = allBaseFaces[i];
      const fk = faceKindOf(brep.faces[i], gf);
      if (fk === 'other') continue;
      const pin = regionInteriorPoint(gf.region);
      if (!pin) continue;
      const p3 = to3(gf, pin);
      const nOut = outwardNormalAtFacePoint(brep.faces[i], gf, p3);
      // Prefer faces whose outward normal faces toward the sketch (or aligns with sketch normal)
      const rel = sub(sk.origin, p3);
      const relDist = len(rel);
      const align = dot(nOut, skN);
      const facing = relDist > 1e-6 ? dot(nOut, div3(rel, relDist)) : align;
      if (facing > 0.25 || (relDist <= 1e-4 && Math.abs(align) > 0.7)) {
        const perp = reject3(rel, skN);
        candidates.push({ idx: i, distScore: len(perp) + 0.05 * relDist });
      }
    }
    candidates.sort((a, b) => a.distScore - b.distScore || a.idx - b.idx);
    if (candidates.length === 0) {
      return {
        ok: false,
        code: 'EMBOSS_WRAP_INVALID_INPUT',
        message: 'Could not infer a developable target face from the sketch plane; select target face(s) explicitly.',
      };
    }
    if (candidates.length >= 2 && Math.abs(candidates[0].distScore - candidates[1].distScore) <= 1e-3) {
      return {
        ok: false,
        code: 'EMBOSS_WRAP_INVALID_INPUT',
        message: 'Multiple target faces are equally close to the sketch plane; select target face(s) explicitly.',
      };
    }
    seedIndices.push(candidates[0].idx);
    inferred = true;
  }

  for (const idx of seedIndices) {
    const fk = faceKindOf(brep.faces[idx], allBaseFaces[idx]);
    if (fk === 'other') {
      return {
        ok: false,
        code: 'EMBOSS_WRAP_UNSUPPORTED_FACE',
        message: `Face "${brep.faces[idx].name ?? brep.faces[idx].id}" is not a developable plane, cylinder, or cone.`,
      };
    }
  }

  const finalSet = new Set<number>(seedIndices);
  const finalOrder: number[] = [...seedIndices];
  let expanded = false;

  if (options.tangentChain) {
    const adj = buildFaceAdjacency(brep, tol);
    const seedKinds = seedIndices.map(i => faceKindOf(brep.faces[i], allBaseFaces[i]));
    const hasCone = seedKinds.includes('cone');

    if (hasCone) {
      // Expand across coaxial half-cone meridian seams
      const seedCone = coneDescriptorOf(brep.faces[seedIndices.find(i => faceKindOf(brep.faces[i], allBaseFaces[i]) === 'cone')!], tol)!;
      const queue = [...seedIndices];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const e of adj) {
          const other = e.faceA === cur ? e.faceB : e.faceB === cur ? e.faceA : -1;
          if (other < 0 || finalSet.has(other)) continue;
          const anOther = coneDescriptorOf(brep.faces[other], tol);
          if (anOther && sameCoaxialCone(seedCone, anOther, tol)) {
            const nA = outwardNormalAtFacePoint(brep.faces[cur], allBaseFaces[cur], e.midpoint);
            const nB = outwardNormalAtFacePoint(brep.faces[other], allBaseFaces[other], e.midpoint);
            if (dot(nA, nB) >= G1_NORMAL_DOT_TOL) {
              finalSet.add(other);
              finalOrder.push(other);
              queue.push(other);
              expanded = true;
            }
          }
        }
      }
    } else {
      // Determine shared ruling axis for plane <-> cylinder <-> plane tangent chain
      let rulingAxis: Point | null = null;
      for (const idx of seedIndices) {
        const gf = allBaseFaces[idx];
        if (gf.surf.kind === 'cylinder') {
          rulingAxis = unit(gf.surf.a);
          break;
        }
      }
      if (!rulingAxis) {
        // Seed is planar: discover ruling axis from an adjacent G1-tangent cylinder
        for (const idx of seedIndices) {
          for (const e of adj) {
            if (!e.isStraight) continue;
            const other = e.faceA === idx ? e.faceB : e.faceB === idx ? e.faceA : -1;
            if (other < 0) continue;
            const gfOther = allBaseFaces[other];
            if (gfOther.surf.kind !== 'cylinder') continue;
            const a = unit(gfOther.surf.a);
            if (Math.abs(dot(e.dir, a)) < AXIS_ALIGN_DOT_TOL) continue;
            const nA = outwardNormalAtFacePoint(brep.faces[idx], allBaseFaces[idx], e.midpoint);
            const nB = outwardNormalAtFacePoint(brep.faces[other], allBaseFaces[other], e.midpoint);
            if (dot(nA, nB) >= G1_NORMAL_DOT_TOL) {
              rulingAxis = a;
              break;
            }
          }
          if (rulingAxis) break;
        }
      }

      if (rulingAxis) {
        const queue = [...seedIndices];
        while (queue.length > 0) {
          const cur = queue.shift()!;
          for (const e of adj) {
            if (!e.isStraight) continue;
            const other = e.faceA === cur ? e.faceB : e.faceB === cur ? e.faceA : -1;
            if (other < 0 || finalSet.has(other)) continue;
            if (Math.abs(dot(e.dir, rulingAxis)) < AXIS_ALIGN_DOT_TOL) continue;
            const gfOther = allBaseFaces[other];
            if (gfOther.surf.kind === 'cylinder') {
              if (Math.abs(dot(unit(gfOther.surf.a), rulingAxis)) < AXIS_ALIGN_DOT_TOL) continue;
            } else if (gfOther.surf.kind === 'plane') {
              if (Math.abs(dot(gfOther.surf.n, rulingAxis)) > PERP_DOT_TOL) continue;
            } else {
              continue;
            }
            const nA = outwardNormalAtFacePoint(brep.faces[cur], allBaseFaces[cur], e.midpoint);
            const nB = outwardNormalAtFacePoint(brep.faces[other], allBaseFaces[other], e.midpoint);
            if (dot(nA, nB) >= G1_NORMAL_DOT_TOL) {
              finalSet.add(other);
              finalOrder.push(other);
              queue.push(other);
              expanded = true;
            }
          }
        }
      }
    }
  }

  return {
    ok: true,
    resolved: {
      faceIndices: finalOrder,
      faceNames: finalOrder.map(i => brep.faces[i].name ?? brep.faces[i].id),
      inferred,
      tangentChainExpanded: expanded,
    },
  };
}

function sampleRegionWorldPoints(gf: GFace, maxStepsPerSeg = 16): Point[] {
  const pts: Point[] = [];
  for (const ring of regionRings(gf.region)) {
    for (const seg of ring) {
      const n = seg.kind === 'line' ? 2 : maxStepsPerSeg;
      for (let k = 0; k < n; k++) {
        pts.push(to3(gf, segAt(seg, k / n)));
      }
    }
  }
  return pts;
}

/**
 * Construct an exact isometric `(s, v)` unroll chart covering either:
 * - A single plane, partial/full cylinder, or G1-continuous `plane <-> cylinder <-> plane` chain; or
 * - A single cone (or coaxial split half-cones).
 * The primary seed face's trimmed center sits at `(s = 0, v = 0)`.
 */
export function buildEmbossWrapChart(
  brep: Brep,
  faceIndices: readonly number[],
  allBaseFaces: readonly GFace[],
  options: { readonly tolerance?: number; readonly sketchPlane?: EmbossWrapSketchPlaneHint } = {},
): { readonly ok: true; readonly chart: EmbossWrapChart } | { readonly ok: false; readonly code: EmbossWrapRefusalCode; readonly message: string } {
  if (!faceIndices.length) {
    return { ok: false, code: 'EMBOSS_WRAP_INVALID_INPUT', message: 'At least one target face is required to build a wrap chart.' };
  }
  const tol = options.tolerance ?? 1e-4;
  const kinds = faceIndices.map(i => faceKindOf(brep.faces[i], allBaseFaces[i]));
  if (kinds.some(k => k === 'other')) {
    const badIdx = faceIndices[kinds.indexOf('other')];
    return {
      ok: false,
      code: 'EMBOSS_WRAP_UNSUPPORTED_FACE',
      message: `Face "${brep.faces[badIdx].name ?? brep.faces[badIdx].id}" cannot be isometrically unrolled (only plane, cylinder, and cone faces are developable).`,
    };
  }

  // Case A: Conical sector chart (single cone or coaxial half-cones)
  if (kinds.includes('cone')) {
    if (!kinds.every(k => k === 'cone')) {
      return {
        ok: false,
        code: 'EMBOSS_WRAP_TANGENT_CHAIN_BROKEN',
        message: 'Cannot mix conical faces with cylindrical/planar faces in one continuous wrap chart.',
      };
    }
    const seedAn = coneDescriptorOf(brep.faces[faceIndices[0]], tol)!;
    for (let i = 1; i < faceIndices.length; i++) {
      const an = coneDescriptorOf(brep.faces[faceIndices[i]], tol)!;
      if (!sameCoaxialCone(seedAn, an, tol)) {
        return {
          ok: false,
          code: 'EMBOSS_WRAP_TANGENT_CHAIN_BROKEN',
          message: 'All conical faces in a wrap chart must be coaxial with identical apex and half-angle.',
        };
      }
    }
    const axis = unit(seedAn.axis);
    const alpha = seedAn.halfAngle;
    const sinA = Math.sin(alpha);
    const cosA = Math.cos(alpha);
    const tanA = Math.tan(alpha);
    const apex = subScaled(seedAn.origin, axis, seedAn.radius / tanA);
    const { e1, e2 } = buildOrthonormalPerp(axis);

    // Orient +v upward when axis is vertical (so narrow-at-top cones still have +v pointing +Y/+Z)
    const upRef: Point = Math.abs(axis[2]) > 0.5 ? [0, 0, 1] : Math.abs(axis[1]) > 0.5 ? [0, 1, 0] : [1, 0, 0];
    const vSign = dot(axis, upRef) >= 0 ? 1 : -1;
    const uSign = seedAn.outward * vSign;

    // Choose seed face facing sketchPlane.origin when multiple coaxial half-cones are present (#6023)
    const coneSkFacing = Boolean(options.sketchPlane && Math.abs(dot(unit(options.sketchPlane.normal), axis)) < 0.9);
    let coneSeedIdx = 0;
    if (coneSkFacing && faceIndices.length > 1) {
      const relSkAll = sub(options.sketchPlane!.origin, apex);
      const rvSkAll = reject3(relSkAll, axis);
      if (len(rvSkAll) > 1e-6) {
        const thSkAll = Math.atan2(dot(rvSkAll, e2), dot(rvSkAll, e1));
        let bestErr = Infinity;
        for (let si = 0; si < faceIndices.length; si++) {
          const gf = allBaseFaces[faceIndices[si]];
          const pts = sampleRegionWorldPoints(gf, 12);
          const pin = regionInteriorPoint(gf.region);
          const pRef = pin ? to3(gf, pin) : pts[0];
          if (!pRef) continue;
          const thRef = Math.atan2(dot(reject3(sub(pRef, apex), axis), e2), dot(reject3(sub(pRef, apex), axis), e1));
          let tLo = Infinity, tHi = -Infinity;
          for (const p of pts) {
            const rv = reject3(sub(p, apex), axis);
            const t = wrapAngleNear(Math.atan2(dot(rv, e2), dot(rv, e1)), thRef);
            if (t < tLo) tLo = t;
            if (t > tHi) tHi = t;
          }
          const thNear = wrapAngleNear(thSkAll, thRef);
          const err = thNear < tLo ? tLo - thNear : thNear > tHi ? thNear - tHi : 0;
          if (err < bestErr) {
            bestErr = err;
            coneSeedIdx = si;
          }
        }
      }
    }

    // Anchor (rho0, theta0) at seed face's trimmed midpoint
    const seedGf = allBaseFaces[faceIndices[coneSeedIdx]];
    const seedPin = regionInteriorPoint(seedGf.region);
    const seedPts = sampleRegionWorldPoints(seedGf, 24);
    const anchorPt = seedPin ? to3(seedGf, seedPin) : seedPts[0];
    if (!anchorPt) {
      return {
        ok: false,
        code: 'EMBOSS_WRAP_UNSUPPORTED_FACE',
        message: `Conical face "${brep.faces[faceIndices[coneSeedIdx]].name ?? brep.faces[faceIndices[coneSeedIdx]].id}" has an empty or degenerate trimmed boundary.`,
      };
    }
    const relAnchor = sub(anchorPt, apex);
    const zAnchor = dot(relAnchor, axis);
    const rVecAnchor = subScaled(relAnchor, axis, zAnchor);
    let theta0 = Math.atan2(dot(rVecAnchor, e2), dot(rVecAnchor, e1));

    // Compute exact unwrapped (rho, theta) range of seed face so anchor sits at exact center
    let seedRhoMin = Infinity, seedRhoMax = -Infinity;
    let seedThMin = Infinity, seedThMax = -Infinity;
    for (const p of seedPts) {
      const rel = sub(p, apex);
      const z = dot(rel, axis);
      const rv = subScaled(rel, axis, z);
      const rho = Math.hypot(z, len(rv));
      const th = wrapAngleNear(Math.atan2(dot(rv, e2), dot(rv, e1)), theta0);
      if (rho < seedRhoMin) seedRhoMin = rho;
      if (rho > seedRhoMax) seedRhoMax = rho;
      if (th < seedThMin) seedThMin = th;
      if (th > seedThMax) seedThMax = th;
    }
    let rho0 = 0.5 * (seedRhoMin + seedRhoMax);
    theta0 = 0.5 * (seedThMin + seedThMax);
    // Align chart origin with an explicit facing 3D sketchPlane (#5409) so along-direction and wrap share coordinates.
    if (options.sketchPlane && Math.abs(dot(unit(options.sketchPlane.normal), axis)) < 0.9) {
      const relSk = sub(options.sketchPlane.origin, apex);
      const zSk = dot(relSk, axis);
      const rhoSk = zSk / cosA;
      if (Number.isFinite(rhoSk) && rhoSk > 1e-4) rho0 = rhoSk;
      const rvSk = subScaled(relSk, axis, zSk);
      if (len(rvSk) > 1e-6) {
        const thSk = wrapAngleNear(Math.atan2(dot(rvSk, e2), dot(rvSk, e1)), theta0);
        if (thSk >= seedThMin - 1e-3 && thSk <= seedThMax + 1e-3) theta0 = thSk;
      }
    }

    const coneTo3D = (s: number, v: number): { readonly point: Point; readonly normal: Point } => {
      const dRho = rho0 + vSign * v;
      const rho = Math.hypot(s, dRho);
      const dPsi = Math.atan2(uSign * s, dRho);
      const theta = theta0 + dPsi / sinA;
      const rHat = addScaled(scale(e1, Math.cos(theta)), e2, Math.sin(theta));
      const point = add(apex, addScaled(scale(axis, rho * cosA), rHat, rho * sinA));
      const normal = unit(scale(subScaled(scale(rHat, cosA), axis, sinA), seedAn.outward));
      return { point, normal };
    };

    const coneFrom3D = (p: Point, refTheta: number): XY | null => {
      const rel = sub(p, apex);
      const z = dot(rel, axis);
      const rv = subScaled(rel, axis, z);
      const rho = Math.hypot(z, len(rv));
      if (!(rho > 1e-6)) return null;
      const th = wrapAngleNear(Math.atan2(dot(rv, e2), dot(rv, e1)), refTheta);
      const dPsi = (th - theta0) * sinA;
      if (Math.abs(dPsi) >= Math.PI - 1e-6) return null;
      return [uSign * rho * Math.sin(dPsi), vSign * (rho * Math.cos(dPsi) - rho0)];
    };

    const strips: EmbossWrapFaceStrip[] = [];
    let gSMin = Infinity, gSMax = -Infinity, gVMin = Infinity, gVMax = -Infinity;
    const stripThetaRanges: { readonly thMin: number; readonly thMax: number; readonly thRef: number; readonly rhoMin: number; readonly rhoMax: number }[] = [];

    for (let si = 0; si < faceIndices.length; si++) {
      const bi = faceIndices[si];
      const gf = allBaseFaces[bi];
      const pts = sampleRegionWorldPoints(gf, 24);
      const pin = regionInteriorPoint(gf.region);
      const pRef = pin ? to3(gf, pin) : pts[0];
      const relRef = sub(pRef, apex);
      const rvRef = reject3(relRef, axis);
      const thRef = wrapAngleNear(Math.atan2(dot(rvRef, e2), dot(rvRef, e1)), theta0);

      let sMin = Infinity, sMax = -Infinity, vMin = Infinity, vMax = -Infinity;
      let thMin = Infinity, thMax = -Infinity;
      let rhoMin = Infinity, rhoMax = -Infinity;
      for (const p of pts) {
        const rel = sub(p, apex);
        const z = dot(rel, axis);
        const rv = subScaled(rel, axis, z);
        const rho = Math.hypot(z, len(rv));
        if (rho < rhoMin) rhoMin = rho;
        if (rho > rhoMax) rhoMax = rho;
        const th = wrapAngleNear(Math.atan2(dot(rv, e2), dot(rv, e1)), thRef);
        if (th < thMin) thMin = th;
        if (th > thMax) thMax = th;
        const uv = coneFrom3D(p, theta0);
        if (!uv) continue;
        if (uv[0] < sMin) sMin = uv[0];
        if (uv[0] > sMax) sMax = uv[0];
        if (uv[1] < vMin) vMin = uv[1];
        if (uv[1] > vMax) vMax = uv[1];
      }
      stripThetaRanges.push({ thMin, thMax, thRef, rhoMin, rhoMax });
      gSMin = Math.min(gSMin, sMin);
      gSMax = Math.max(gSMax, sMax);
      gVMin = Math.min(gVMin, vMin);
      gVMax = Math.max(gVMax, vMax);
      strips.push({
        stripIndex: si,
        brepFaceIndex: bi,
        faceId: brep.faces[bi].id,
        faceName: brep.faces[bi].name ?? brep.faces[bi].id,
        surfaceKind: 'cone',
        sMin,
        sMax,
        vMin,
        vMax,
        to3D: coneTo3D,
        from3D: (p: Point) => coneFrom3D(p, theta0),
      });
    }

    const adj = buildFaceAdjacency(brep, tol);
    const setIdx = new Set(faceIndices);
    const internalSeamEdgeIds = new Set<string>();
    for (const e of adj) {
      if (setIdx.has(e.faceA) && setIdx.has(e.faceB)) internalSeamEdgeIds.add(e.edge.id);
    }

    const findStripIndex = (s: number, v: number, searchTol = tol, preferred = -1): number => {
      const dRho = rho0 + vSign * v;
      const rho = Math.hypot(s, dRho);
      if (rho <= 1e-4) return -1;
      const dPsi = Math.atan2(uSign * s, dRho);
      const th = theta0 + dPsi / sinA;
      const thTol = searchTol / Math.max(1e-3, rho * sinA);
      if (preferred >= 0 && preferred < strips.length) {
        const r = stripThetaRanges[preferred];
        const thN = wrapAngleNear(th, r.thRef);
        if (rho >= r.rhoMin - searchTol && rho <= r.rhoMax + searchTol && thN >= r.thMin - thTol && thN <= r.thMax + thTol) return preferred;
      }
      for (let i = 0; i < strips.length; i++) {
        const r = stripThetaRanges[i];
        const thN = wrapAngleNear(th, r.thRef);
        if (rho >= r.rhoMin - searchTol && rho <= r.rhoMax + searchTol && thN >= r.thMin - thTol && thN <= r.thMax + thTol) return i;
      }
      return -1;
    };

    return {
      ok: true,
      chart: {
        kind: 'cone',
        strips,
        internalSeamEdgeIds,
        internalSeamS: [],
        periodicS: null,
        sMin: gSMin,
        sMax: gSMax,
        vMin: gVMin,
        vMax: gVMax,
        findStripIndex,
        evaluate: (s, v, pref) => {
          const si = findStripIndex(s, v, tol * 20, pref);
          if (si < 0) return null;
          const st = strips[si];
          const res = st.to3D(s, v);
          return { ...res, brepFaceIndex: st.brepFaceIndex, stripIndex: si };
        },
      },
    };
  }

  // Case B: Planar, Cylindrical, or G1 Plane <-> Cylinder <-> Plane Chain
  let vAxis: Point | null = null;
  for (const bi of faceIndices) {
    const gf = allBaseFaces[bi];
    if (gf.surf.kind === 'cylinder') {
      vAxis = unit(gf.surf.a);
      break;
    }
  }
  if (!vAxis) {
    // Pure planar target: align chart axes with sketchPlane if perpendicular, otherwise canonical face frame
    const seedGf = allBaseFaces[faceIndices[0]];
    const nOut = outwardNormalAtFacePoint(brep.faces[faceIndices[0]], seedGf, to3(seedGf, regionInteriorPoint(seedGf.region) ?? [0, 0]));
    if (options.sketchPlane?.xAxis) {
      const sx = subScaled(options.sketchPlane.xAxis, nOut, dot(options.sketchPlane.xAxis, nOut));
      if (len(sx) > 1e-6) {
        vAxis = unitCross(nOut, unit(sx));
      }
    }
    if (!vAxis) {
      vAxis = Math.abs(nOut[2]) < 0.9
        ? unit(subScaled([0, 0, 1], nOut, nOut[2]))
        : unit(subScaled([0, 1, 0], nOut, nOut[1]));
    }
  } else {
    // Canonicalize ruling direction upward when vertical so +v matches world +Z / +Y naturally
    if (Math.abs(vAxis[2]) > 0.5 && vAxis[2] < 0) vAxis = neg(vAxis);
    else if (Math.abs(vAxis[2]) <= 0.5 && Math.abs(vAxis[1]) > 0.5 && vAxis[1] < 0) vAxis = neg(vAxis);
  }

  // Validate all faces are compatible with vAxis
  for (const bi of faceIndices) {
    const gf = allBaseFaces[bi];
    if (gf.surf.kind === 'cylinder') {
      if (Math.abs(dot(unit(gf.surf.a), vAxis)) < AXIS_ALIGN_DOT_TOL) {
        return {
          ok: false,
          code: 'EMBOSS_WRAP_TANGENT_CHAIN_BROKEN',
          message: `Cylindrical face "${brep.faces[bi].name ?? brep.faces[bi].id}" has a non-parallel axis and cannot join the wrap chain.`,
        };
      }
    } else if (gf.surf.kind === 'plane') {
      if (Math.abs(dot(gf.surf.n, vAxis)) > PERP_DOT_TOL) {
        return {
          ok: false,
          code: 'EMBOSS_WRAP_TANGENT_CHAIN_BROKEN',
          message: `Planar face "${brep.faces[bi].name ?? brep.faces[bi].id}" is not parallel to the chain ruling axis.`,
        };
      }
    }
  }

  const adj = buildFaceAdjacency(brep, tol);
  const faceSet = new Set(faceIndices);

  // Build adjacency graph limited to G1-tangent straight seams parallel to vAxis among selected faces
  const chainNeighbors = new Map<number, { readonly other: number; readonly edge: FaceAdjacencyEdge }[]>();
  for (const bi of faceIndices) chainNeighbors.set(bi, []);
  const internalSeamEdgeIds = new Set<string>();

  for (const e of adj) {
    if (!faceSet.has(e.faceA) || !faceSet.has(e.faceB)) continue;
    if (!e.isStraight || Math.abs(dot(e.dir, vAxis)) < AXIS_ALIGN_DOT_TOL) continue;
    const nA = outwardNormalAtFacePoint(brep.faces[e.faceA], allBaseFaces[e.faceA], e.midpoint);
    const nB = outwardNormalAtFacePoint(brep.faces[e.faceB], allBaseFaces[e.faceB], e.midpoint);
    if (dot(nA, nB) < G1_NORMAL_DOT_TOL) continue;
    chainNeighbors.get(e.faceA)!.push({ other: e.faceB, edge: e });
    chainNeighbors.get(e.faceB)!.push({ other: e.faceA, edge: e });
    internalSeamEdgeIds.add(e.edge.id);
  }

  // Reference v = 0 origin: align with an explicit facing 3D sketchPlane (#5409), else seed face's trimmed v-center.
  // When multiple faces are selected (e.g. a 2-half 360-deg cylinder) and a facing sketchPlane is given, pick the
  // face closest to / containing sketchPlane.origin as seedBi so s=0 anchors on the sketch's side (#6023).
  const skFacing = Boolean(options.sketchPlane && Math.abs(dot(unit(options.sketchPlane.normal), vAxis)) < 0.5);
  let seedBi = faceIndices[0];
  if (skFacing && faceIndices.length > 1) {
    const skO = options.sketchPlane!.origin;
    const { e1: selE1, e2: selE2 } = buildOrthonormalPerp(vAxis);
    let bestKey = Infinity;
    for (const bi of faceIndices) {
      const gf = allBaseFaces[bi];
      const pts = sampleRegionWorldPoints(gf, 12);
      if (pts.length === 0) continue;
      if (gf.surf.kind === 'cylinder') {
        const cs = gf.surf;
        const relSk = reject3(sub(skO, cs.c), vAxis);
        if (len(relSk) <= 1e-6) continue;
        const thSk = Math.atan2(dot(relSk, selE2), dot(relSk, selE1));
        const pin = regionInteriorPoint(gf.region);
        const pInt = pin ? to3(gf, pin) : pts[0];
        const relInt = reject3(sub(pInt, cs.c), vAxis);
        const thInt = Math.atan2(dot(relInt, selE2), dot(relInt, selE1));
        let tLo = Infinity, tHi = -Infinity;
        for (const p of pts) {
          const r = reject3(sub(p, cs.c), vAxis);
          const th = wrapAngleNear(Math.atan2(dot(r, selE2), dot(r, selE1)), thInt);
          if (th < tLo) tLo = th;
          if (th > tHi) tHi = th;
        }
        const thNear = wrapAngleNear(thSk, thInt);
        const thClamped = clamp(thNear, tLo, tHi);
        const rHat = addScaled(scale(selE1, Math.cos(thClamped)), selE2, Math.sin(thClamped));
        const cAtSk = addScaled(cs.c, vAxis, dotSub(skO, cs.c, vAxis));
        const closestSurf = addScaled(cAtSk, rHat, cs.r);
        const angOut = thNear < tLo ? tLo - thNear : thNear > tHi ? thNear - tHi : 0;
        const d3 = dist(skO, closestSurf) + angOut * cs.r * 2;
        if (d3 < bestKey) {
          bestKey = d3;
          seedBi = bi;
        }
      } else if (gf.surf.kind === 'plane') {
        let minD = Infinity;
        for (const p of pts) {
          const d3 = dist(skO, p);
          if (d3 < minD) minD = d3;
        }
        if (minD < bestKey) {
          bestKey = minD;
          seedBi = bi;
        }
      }
    }
  }
  const seedPts = sampleRegionWorldPoints(allBaseFaces[seedBi], 24);
  let seedVMin = Infinity, seedVMax = -Infinity;
  for (const p of seedPts) {
    const vp = dot(p, vAxis);
    if (vp < seedVMin) seedVMin = vp;
    if (vp > seedVMax) seedVMax = vp;
  }
  const vOriginDot = skFacing ? dot(options.sketchPlane!.origin, vAxis) : 0.5 * (seedVMin + seedVMax);
  const projectToV0 = (p: Point): Point => addScaled(p, vAxis!, vOriginDot - dot(p, vAxis!));

  interface RawStrip {
    readonly brepFaceIndex: number;
    readonly surfaceKind: 'plane' | 'cylinder';
    readonly sMin: number;
    readonly sMax: number;
    readonly vMin: number;
    readonly vMax: number;
    readonly to3D: (s: number, v: number) => { readonly point: Point; readonly normal: Point };
    readonly from3D: (p: Point) => XY | null;
  }

  const buildStripAnchoredAt = (
    bi: number,
    anchorPointOnFace: Point | null,
    anchorS: number,
  ): RawStrip => {
    const gf = allBaseFaces[bi];
    const pts = sampleRegionWorldPoints(gf, 24);
    let vMin = Infinity, vMax = -Infinity;
    for (const p of pts) {
      const vp = dot(p, vAxis!) - vOriginDot;
      if (vp < vMin) vMin = vp;
      if (vp > vMax) vMax = vp;
    }

    if (gf.surf.kind === 'plane') {
      const nOut = outwardNormalAtFacePoint(brep.faces[bi], gf, anchorPointOnFace ?? pts[0]);
      const uAxis = unitCross(vAxis!, nOut);
      let originV0: Point;
      let s0 = anchorS;
      if (anchorPointOnFace) {
        originV0 = projectToV0(anchorPointOnFace);
      } else if (skFacing) {
        const p0 = projectToV0(pts[0]);
        const skOnPlane = subScaled(options.sketchPlane!.origin, nOut, dotSub(options.sketchPlane!.origin, p0, nOut));
        originV0 = projectToV0(skOnPlane);
        s0 = 0;
      } else {
        // Center seed plane at s = 0
        let uLo = Infinity, uHi = -Infinity;
        const p0 = projectToV0(pts[0]);
        for (const p of pts) {
          const u = dotSub(p, p0, uAxis);
          if (u < uLo) uLo = u;
          if (u > uHi) uHi = u;
        }
        originV0 = addScaled(p0, uAxis, 0.5 * (uLo + uHi));
        s0 = 0;
      }
      let sMin = Infinity, sMax = -Infinity;
      for (const p of pts) {
        const sVal = s0 + dotSub(p, originV0, uAxis);
        if (sVal < sMin) sMin = sVal;
        if (sVal > sMax) sMax = sVal;
      }
      return {
        brepFaceIndex: bi,
        surfaceKind: 'plane',
        sMin,
        sMax,
        vMin,
        vMax,
        to3D: (s: number, v: number) => ({
          point: add(originV0, addScaled(scale(uAxis, s - s0), vAxis!, v)),
          normal: nOut,
        }),
        from3D: (p: Point) => [s0 + dotSub(p, originV0, uAxis), dot(p, vAxis!) - vOriginDot],
      };
    }

    // Cylinder strip
    const cs = gf.surf as Extract<GFace['surf'], { kind: 'cylinder' }>;
    const R = cs.r;
    const sigma = cs.s; // +1 outward, -1 inward bore
    const c0 = projectToV0(cs.c);
    const { e1, e2 } = buildOrthonormalPerp(vAxis!);
    const angleOf = (p: Point): number => {
      const rel = sub(p, c0);
      const perp = subScaled(rel, vAxis!, dot(rel, vAxis!));
      return Math.atan2(dot(perp, e2), dot(perp, e1));
    };

    // Use an interior point as angle unwrap center so partial & 180-deg half cylinders unwrap cleanly
    const pin = regionInteriorPoint(gf.region);
    const interiorPt = pin ? to3(gf, pin) : pts[0];
    const thInterior = angleOf(interiorPt);
    let thMin = Infinity, thMax = -Infinity;
    for (const p of pts) {
      const th = wrapAngleNear(angleOf(p), thInterior);
      if (th < thMin) thMin = th;
      if (th > thMax) thMax = th;
    }

    let th0: number;
    let s0: number;
    if (anchorPointOnFace) {
      th0 = wrapAngleNear(angleOf(anchorPointOnFace), thInterior);
      s0 = anchorS;
    } else {
      th0 = 0.5 * (thMin + thMax);
      if (skFacing) {
        const relSk = sub(options.sketchPlane!.origin, c0);
        if (len(subScaled(relSk, vAxis!, dot(relSk, vAxis!))) > 1e-6) {
          const thSk = wrapAngleNear(angleOf(options.sketchPlane!.origin), thInterior);
          if (thSk >= thMin - 1e-3 && thSk <= thMax + 1e-3) th0 = thSk;
        }
      }
      s0 = 0;
    }

    const sA = s0 + sigma * R * (thMin - th0);
    const sB = s0 + sigma * R * (thMax - th0);
    const sMin = Math.min(sA, sB);
    const sMax = Math.max(sA, sB);
    const thMid = 0.5 * (thMin + thMax);

    return {
      brepFaceIndex: bi,
      surfaceKind: 'cylinder',
      sMin,
      sMax,
      vMin,
      vMax,
      to3D: (s: number, v: number) => {
        const th = th0 + (sigma * (s - s0)) / R;
        const rHat = addScaled(scale(e1, Math.cos(th)), e2, Math.sin(th));
        return {
          point: add(c0, addScaled(scale(vAxis!, v), rHat, R)),
          normal: scale(rHat, sigma),
        };
      },
      from3D: (p: Point) => {
        const th = wrapAngleNear(angleOf(p), thMid);
        return [s0 + sigma * R * (th - th0), dot(p, vAxis!) - vOriginDot];
      },
    };
  };

  // BFS attach all faces connected by G1 seams starting from seedBi
  const placed = new Map<number, RawStrip>();
  const seamSCoords: number[] = [];
  const seedStrip = buildStripAnchoredAt(seedBi, null, 0);
  placed.set(seedBi, seedStrip);
  const queue: number[] = [seedBi];

  while (queue.length > 0) {
    const curBi = queue.shift()!;
    const curStrip = placed.get(curBi)!;
    const nbrs = chainNeighbors.get(curBi) ?? [];
    for (const { other, edge } of nbrs) {
      const seamSV = curStrip.from3D(edge.midpoint);
      if (!seamSV) continue;
      // Snap seamS strictly to curStrip boundary (sMin or sMax) if within tolerance
      const sSeam = Math.abs(seamSV[0] - curStrip.sMin) <= Math.abs(seamSV[0] - curStrip.sMax)
        ? (Math.abs(seamSV[0] - curStrip.sMin) <= Math.max(tol * 20, 1e-2) ? curStrip.sMin : seamSV[0])
        : (Math.abs(seamSV[0] - curStrip.sMax) <= Math.max(tol * 20, 1e-2) ? curStrip.sMax : seamSV[0]);

      if (placed.has(other)) {
        // Closing loop seam (e.g. 360-deg two-half cylinder): record seamS
        if (!seamSCoords.some(x => Math.abs(x - sSeam) <= tol * 10)) seamSCoords.push(sSeam);
        continue;
      }
      const nextStrip = buildStripAnchoredAt(other, edge.midpoint, sSeam);
      placed.set(other, nextStrip);
      if (!seamSCoords.some(x => Math.abs(x - sSeam) <= tol * 10)) seamSCoords.push(sSeam);
      queue.push(other);
    }
  }

  if (placed.size < faceIndices.length) {
    const missing = faceIndices.find(bi => !placed.has(bi))!;
    return {
      ok: false,
      code: 'EMBOSS_WRAP_TANGENT_CHAIN_BROKEN',
      message: `Face "${brep.faces[missing].name ?? brep.faces[missing].id}" is not connected via a G1-tangent ruling seam to the seed face.`,
    };
  }

  const orderedRaw = [...placed.values()].sort((a, b) => a.sMin - b.sMin || a.brepFaceIndex - b.brepFaceIndex);
  const strips: EmbossWrapFaceStrip[] = orderedRaw.map((r, idx) => ({
    stripIndex: idx,
    brepFaceIndex: r.brepFaceIndex,
    faceId: brep.faces[r.brepFaceIndex].id,
    faceName: brep.faces[r.brepFaceIndex].name ?? brep.faces[r.brepFaceIndex].id,
    surfaceKind: r.surfaceKind,
    sMin: r.sMin,
    sMax: r.sMax,
    vMin: r.vMin,
    vMax: r.vMax,
    to3D: r.to3D,
    from3D: r.from3D,
  }));

  const gSMin = strips[0].sMin;
  const gSMax = strips[strips.length - 1].sMax;
  const gVMin = Math.min(...strips.map(s => s.vMin));
  const gVMax = Math.max(...strips.map(s => s.vMax));

  // Detect closed periodic chain (ends meet in 3D with matching G1 normals!)
  let periodicS: number | null = null;
  if (strips.length >= 2) {
    const pStart = strips[0].to3D(gSMin, 0);
    const pEnd = strips[strips.length - 1].to3D(gSMax, 0);
    if (dist(pStart.point, pEnd.point) <= Math.max(tol * 20, 1e-2) && dot(pStart.normal, pEnd.normal) >= G1_NORMAL_DOT_TOL) {
      periodicS = gSMax - gSMin;
    }
  }

  const wrapS = (s: number): number => {
    if (periodicS === null || !(periodicS > 1e-9)) return s;
    if (s >= gSMin - tol * 10 && s <= gSMax + tol * 10) return s;
    const offset = (((s - gSMin) % periodicS) + periodicS) % periodicS;
    return gSMin + offset;
  };

  // Internal seams strictly inside (gSMin, gSMax) (plus boundary seam if periodic)
  const internalSeamS: number[] = [];
  for (let i = 0; i < strips.length - 1; i++) {
    const seam = 0.5 * (strips[i].sMax + strips[i + 1].sMin);
    if (Math.abs(strips[i].sMax - strips[i + 1].sMin) <= Math.max(tol * 20, 1e-2)) {
      internalSeamS.push(seam);
    }
  }
  if (periodicS !== null) {
    internalSeamS.push(gSMin, gSMax);
  }
  internalSeamS.sort((a, b) => a - b);

  const findStripIndex = (sRaw: number, _v: number, searchTol = tol, preferred = -1): number => {
    const s = wrapS(sRaw);
    if (preferred >= 0 && preferred < strips.length) {
      const st = strips[preferred];
      if (s >= st.sMin - searchTol && s <= st.sMax + searchTol) return preferred;
    }
    let bestIdx = -1;
    let bestMargin = -Infinity;
    for (let i = 0; i < strips.length; i++) {
      const st = strips[i];
      const margin = Math.min(s - st.sMin, st.sMax - s);
      if (margin >= -searchTol && margin > bestMargin) {
        bestMargin = margin;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  return {
    ok: true,
    chart: {
      kind: 'chain',
      strips,
      internalSeamEdgeIds,
      internalSeamS,
      periodicS,
      sMin: gSMin,
      sMax: gSMax,
      vMin: gVMin,
      vMax: gVMax,
      findStripIndex,
      evaluate: (sRaw, v, pref) => {
        const s = wrapS(sRaw);
        const si = findStripIndex(s, v, Math.max(tol * 20, 1e-3), pref);
        if (si < 0) return null;
        const st = strips[si];
        const res = st.to3D(s, v);
        return { ...res, brepFaceIndex: st.brepFaceIndex, stripIndex: si };
      },
    },
  };
}

function segsIntersectStrict2D(a0: XY, a1: XY, b0: XY, b1: XY): boolean {
  const cross2 = (o: XY, p: XY, q: XY) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross2(a0, a1, b0), d2 = cross2(a0, a1, b1);
  const d3 = cross2(b0, b1, a0), d4 = cross2(b0, b1, a1);
  return ((d1 > 1e-10 && d2 < -1e-10) || (d1 < -1e-10 && d2 > 1e-10))
    && ((d3 > 1e-10 && d4 < -1e-10) || (d3 < -1e-10 && d4 > 1e-10));
}

function pointInPolyline2D(pt: XY, poly: readonly XY[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = ((yi > pt[1]) !== (yj > pt[1]))
      && (pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi + 1e-30) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInLoop2D(uv: XY, loop: readonly CurveSegment2[], tol: number): 'in' | 'boundary' | 'out' {
  // Use kernel `locateInRegion` on a single-loop region (reversing CW hole loops if negative area).
  const singleRegion: CurveRegion2 = { outer: loop, holes: [] };
  const loc = locateInRegion(uv, singleRegion, tol);
  if (loc !== 'out') return loc;
  // Also test reversed orientation in case `loop` is a CW inner hole ring
  const pts: XY[] = [];
  for (const seg of loop) {
    const n = seg.kind === 'line' ? 2 : 16;
    for (let k = 0; k < n; k++) pts.push(segAt(seg, k / n));
  }
  return pointInPolyline2D(uv, pts) ? 'in' : 'out';
}

function unwrapCylinderUvToRegion(gf: GFace, uv: XY): XY {
  if (gf.surf.kind !== 'cylinder') return uv;
  const period = 2 * Math.PI * gf.surf.r;
  if (!(period > 1e-9)) return uv;
  const [xMin, , xMax] = regionBox(gf.region);
  const mid = 0.5 * (xMin + xMax);
  const x = uv[0] - Math.round((uv[0] - mid) / period) * period;
  return [x, uv[1]];
}

function collectInternalSeamPolylines3D(brep: Brep, internalSeamEdgeIds: ReadonlySet<string>): Point[][] {
  const out: Point[][] = [];
  for (const e of brep.edges) {
    if (!internalSeamEdgeIds.has(e.id)) continue;
    const [u0, u1] = curveDomain(e.curve);
    const ev = curveEvaluator(e.curve);
    const pts: Point[] = [];
    for (let k = 0; k <= 16; k++) pts.push(ev(u0 + ((u1 - u0) * k) / 16));
    out.push(pts);
  }
  return out;
}

function pointNearAnyPolyline3D(p: Point, polylines: readonly (readonly Point[])[], tol: number): boolean {
  const tolSq = tol * tol;
  for (const poly of polylines) {
    for (let i = 0; i < poly.length - 1; i++) {
      const a = poly[i], b = poly[i + 1];
      const ab = sub(b, a);
      const vv = lenSq(ab);
      const t = vv > 1e-24 ? clamp(dotSub(p, a, ab) / vv, 0, 1) : 0;
      const proj = addScaled(a, ab, t);
      const d = sub(p, proj);
      if (lenSq(d) <= tolSq) return true;
    }
  }
  return false;
}

/**
 * True trimmed-boundary + inner-hole containment validation (zero AABB shortcuts!).
 * Verifies every wrapped profile ring (after applying `placement`):
 * 1. Every boundary point lies strictly inside the target face / tangent chain's trimmed outer boundary,
 * 2. No boundary point or segment enters or crosses any inner hole (`gf.region.holes`),
 * 3. No profile filled interior engulfs an inner hole on a target face.
 * Rejects atomically with offending `profileId`, `faceName`, exact refusal code, and actionable hint.
 */
export function validateWrappedProfilesInTrimmedFaces(
  brep: Brep,
  chart: EmbossWrapChart,
  rings2D: readonly EmbossWrapProfileRing2D[],
  allBaseFaces: readonly GFace[],
  placement: NormalizedEmbossWrapPlacement,
  options: { readonly tolerance?: number } = {},
): EmbossWrapValidationResult {
  const tol = options.tolerance ?? 1e-4;
  const effectivePlacement: NormalizedEmbossWrapPlacement =
    chart.periodicS !== null && chart.periodicS > 1e-9 && Math.abs(placement.offsetX) >= chart.periodicS
      ? {
          ...placement,
          offsetX: placement.offsetX - Math.round(placement.offsetX / chart.periodicS) * chart.periodicS,
          isIdentity: false,
        }
      : placement;
  const seamPolys3D = collectInternalSeamPolylines3D(brep, chart.internalSeamEdgeIds);

  // Pre-sample every strip's non-seam external boundary edges AND inner hole loops in chart (s, v) space
  interface ChartEdgePoly {
    readonly faceName: string;
    readonly kind: 'outer' | 'hole';
    readonly pts: XY[];
  }
  const chartBoundaries: ChartEdgePoly[] = [];
  const holeSamplePoints: { readonly faceName: string; readonly uv2D: XY }[] = [];

  // For conical charts (#3992), reconstruct exact cone apex & unwrapped angular frame so boundary & hole loops
  // are projected continuously without ±π branch splitting AND replicated across ±2π·sin(α) wrap sheets.
  let coneFrame: {
    readonly apex: Point;
    readonly axis: Point;
    readonly e1: Point;
    readonly e2: Point;
    readonly sinA: number;
    readonly rho0: number;
    readonly theta0: number;
    readonly uSign: number;
    readonly vSign: number;
    readonly periodPsi: number;
  } | null = null;
  if (chart.kind === 'cone' && chart.strips.length > 0) {
    const seedFace = brep.faces[chart.strips[0].brepFaceIndex];
    const an = coneDescriptorOf(seedFace, tol);
    if (an) {
      const axis = unit(an.axis);
      const sinA = Math.sin(an.halfAngle);
      const tanA = Math.tan(an.halfAngle);
      const apex = subScaled(an.origin, axis, an.radius / tanA);
      const { e1, e2 } = buildOrthonormalPerp(axis);
      const upRef: Point = Math.abs(axis[2]) > 0.5 ? [0, 0, 1] : Math.abs(axis[1]) > 0.5 ? [0, 1, 0] : [1, 0, 0];
      const vSign = dot(axis, upRef) >= 0 ? 1 : -1;
      const uSign = an.outward * vSign;
      const p0 = chart.strips[0].to3D(0, 0).point;
      const rel0 = sub(p0, apex);
      const z0 = dot(rel0, axis);
      const rv0 = subScaled(rel0, axis, z0);
      const rho0 = Math.hypot(z0, len(rv0));
      const theta0 = Math.atan2(dot(rv0, e2), dot(rv0, e1));
      coneFrame = {
        apex, axis, e1, e2, sinA, rho0, theta0, uSign, vSign,
        periodPsi: 2 * Math.PI * sinA,
      };
    }
  }

  const projectConePolylineSheets = (pts3: readonly Point[]): XY[][] => {
    if (!coneFrame || pts3.length === 0) return [];
    const cf = coneFrame;
    const midPt = pts3[Math.floor(pts3.length / 2)];
    const relMid = sub(midPt, cf.apex);
    const rvMid = subScaled(relMid, cf.axis, dot(relMid, cf.axis));
    const thMid = wrapAngleNear(Math.atan2(dot(rvMid, cf.e2), dot(rvMid, cf.e1)), cf.theta0);

    const rhoList: number[] = [];
    const dPsiBaseList: number[] = [];
    let prevTh = thMid;
    // Unwrap backward from midPt then forward so long segments never jump across ±π
    const thArr = new Array<number>(pts3.length);
    const midIdx = Math.floor(pts3.length / 2);
    thArr[midIdx] = thMid;
    for (let k = midIdx - 1; k >= 0; k--) {
      const rel = sub(pts3[k], cf.apex);
      const rv = subScaled(rel, cf.axis, dot(rel, cf.axis));
      thArr[k] = wrapAngleNear(Math.atan2(dot(rv, cf.e2), dot(rv, cf.e1)), prevTh);
      prevTh = thArr[k];
    }
    prevTh = thMid;
    for (let k = midIdx + 1; k < pts3.length; k++) {
      const rel = sub(pts3[k], cf.apex);
      const rv = subScaled(rel, cf.axis, dot(rel, cf.axis));
      thArr[k] = wrapAngleNear(Math.atan2(dot(rv, cf.e2), dot(rv, cf.e1)), prevTh);
      prevTh = thArr[k];
    }
    for (let k = 0; k < pts3.length; k++) {
      const rel = sub(pts3[k], cf.apex);
      const z = dot(rel, cf.axis);
      const rv = subScaled(rel, cf.axis, z);
      const rho = Math.hypot(z, len(rv));
      if (!(rho > 1e-6)) continue;
      rhoList.push(rho);
      dPsiBaseList.push((thArr[k] - cf.theta0) * cf.sinA);
    }
    if (rhoList.length === 0) return [];

    const sheets: XY[][] = [];
    const maxK = Math.min(4, Math.ceil(Math.PI / Math.max(0.25, cf.periodPsi)));
    for (let shiftK = -maxK; shiftK <= maxK; shiftK++) {
      const shiftPsi = shiftK * cf.periodPsi;
      let run: XY[] = [];
      for (let k = 0; k < rhoList.length; k++) {
        const dPsi = dPsiBaseList[k] + shiftPsi;
        if (Math.abs(dPsi) >= Math.PI - 1e-6) {
          if (run.length >= 2) sheets.push(run);
          run = [];
          continue;
        }
        run.push([cf.uSign * rhoList[k] * Math.sin(dPsi), cf.vSign * (rhoList[k] * Math.cos(dPsi) - cf.rho0)]);
      }
      if (run.length >= 2) sheets.push(run);
    }
    return sheets;
  };

  for (const strip of chart.strips) {
    const gf = allBaseFaces[strip.brepFaceIndex];
    const pushLoop = (segs: readonly CurveSegment2[], kind: 'outer' | 'hole') => {
      for (const seg of segs) {
        const steps = seg.kind === 'line' ? 4 : 24;
        const pts3: Point[] = [];
        for (let k = 0; k <= steps; k++) {
          pts3.push(to3(gf, segAt(seg, k / steps)));
        }
        if (kind === 'outer' && seamPolys3D.length > 0) {
          // Skip edges lying on internal G1 seams connecting faces within the chain
          const mid3 = pts3[Math.floor(pts3.length / 2)];
          if (pointNearAnyPolyline3D(mid3, seamPolys3D, Math.max(tol * 25, 1e-2))) continue;
        }
        if (coneFrame) {
          for (const poly of projectConePolylineSheets(pts3)) {
            chartBoundaries.push({ faceName: strip.faceName, kind, pts: poly });
          }
        } else {
          const pts2: XY[] = [];
          for (const p3 of pts3) {
            const sv = strip.from3D(p3);
            if (sv) pts2.push(sv);
          }
          if (pts2.length >= 2) {
            chartBoundaries.push({ faceName: strip.faceName, kind, pts: pts2 });
          }
        }
      }
    };
    pushLoop(gf.region.outer, 'outer');
    for (const h of gf.region.holes) {
      pushLoop(h, 'hole');
      // Capture a representative boundary midpoint AND interior centroid of the hole for engulfment checks
      const hPts3: Point[] = [];
      for (const seg of h) {
        const n = seg.kind === 'line' ? 2 : 12;
        for (let k = 0; k < n; k++) {
          hPts3.push(to3(gf, segAt(seg, k / n)));
        }
      }
      if (coneFrame) {
        for (const hPoly of projectConePolylineSheets(hPts3)) {
          if (hPoly.length >= 3) {
            let cx = 0, cy = 0;
            for (const p of hPoly) { cx += p[0]; cy += p[1]; }
            holeSamplePoints.push({ faceName: strip.faceName, uv2D: [cx / hPoly.length, cy / hPoly.length] });
            holeSamplePoints.push({ faceName: strip.faceName, uv2D: hPoly[0] });
          }
        }
      } else {
        const hPts: XY[] = [];
        for (const p3 of hPts3) {
          const sv = strip.from3D(p3);
          if (sv) hPts.push(sv);
        }
        if (hPts.length >= 3) {
          let cx = 0, cy = 0;
          for (const p of hPts) { cx += p[0]; cy += p[1]; }
          holeSamplePoints.push({ faceName: strip.faceName, uv2D: [cx / hPts.length, cy / hPts.length] });
          holeSamplePoints.push({ faceName: strip.faceName, uv2D: hPts[0] });
        }
      }
    }
  }

  // Sample all transformed profile rings into dense chart polylines
  const sampledRings: { readonly ring: EmbossWrapProfileRing2D; readonly pts: XY[] }[] = [];

  for (const ring of rings2D) {
    const [t0, t1] = ring.domain;
    // Estimate length with coarse pass to guarantee <= 0.5 mm sampling spacing
    let approxLen = 0;
    let prevCoarse = transformWrapPoint2D(ring.evaluate2D(t0), effectivePlacement);
    for (let k = 1; k <= 32; k++) {
      const cur = transformWrapPoint2D(ring.evaluate2D(t0 + ((t1 - t0) * k) / 32), effectivePlacement);
      approxLen += dist2(cur, prevCoarse);
      prevCoarse = cur;
    }
    const samples = clamp(Math.ceil(approxLen / 0.4), 96, 512);
    const pts: XY[] = [];

    for (let k = 0; k <= samples; k++) {
      const t = k === samples ? t1 : t0 + ((t1 - t0) * k) / samples;
      const sv = transformWrapPoint2D(ring.evaluate2D(t), effectivePlacement);
      if (!Number.isFinite(sv[0]) || !Number.isFinite(sv[1])) {
        return {
          ok: false,
          failure: {
            code: 'EMBOSS_WRAP_INVALID_INPUT',
            profileId: ring.id,
            detail: `Profile "${ring.id}" evaluates to non-finite coordinates.`,
            hint: 'Ensure sketch geometry and offsetX/offsetY/rotationDeg are finite.',
          },
        };
      }
      pts.push(sv);

      // 1. Verify point lands on a valid strip inside chart extent
      const ev = chart.evaluate(sv[0], sv[1]);
      if (!ev) {
        return {
          ok: false,
          failure: {
            code: 'EMBOSS_WRAP_OUT_OF_BOUNDS',
            profileId: ring.id,
            detail: `Profile "${ring.id}" extends outside the target face/chain boundary at chart (${sv[0].toFixed(2)}, ${sv[1].toFixed(2)}) mm.`,
            hint: `Move or scale profile "${ring.id}" (adjust offsetX/offsetY/rotationDeg), enable tangentChain: true, or select additional adjacent target faces.`,
            samplePoint2D: sv,
          },
        };
      }
      const strip = chart.strips[ev.stripIndex];
      const gf = allBaseFaces[ev.brepFaceIndex];
      const uv = unwrapCylinderUvToRegion(gf, to2(gf, ev.point));

      // 2. Verify point lies inside the TRUE outer trim loop (never AABB!)
      const outerLoc = locateInRegion(uv, { outer: gf.region.outer, holes: [] }, Math.max(tol * 10, 5e-4));
      if (outerLoc === 'out') {
        return {
          ok: false,
          failure: {
            code: 'EMBOSS_WRAP_OUT_OF_BOUNDS',
            profileId: ring.id,
            faceName: strip.faceName,
            detail: `Profile "${ring.id}" exits the trimmed outer boundary of face "${strip.faceName}" at (${sv[0].toFixed(2)}, ${sv[1].toFixed(2)}) mm.`,
            hint: `Translate or scale profile "${ring.id}" inward using offsetX/offsetY/rotationDeg or select an unobstructed target face.`,
            samplePoint2D: sv,
          },
        };
      }

      // 3. Verify point does NOT enter any inner hole loop on that face
      if (gf.region.holes.length > 0) {
        const fullLoc = locateInRegion(uv, gf.region, Math.max(tol * 5, 2e-4));
        if (fullLoc === 'out') {
          return {
            ok: false,
            failure: {
              code: 'EMBOSS_WRAP_HOLE_COLLISION',
              profileId: ring.id,
              faceName: strip.faceName,
              detail: `Profile "${ring.id}" enters an inner hole cutout on face "${strip.faceName}" at (${sv[0].toFixed(2)}, ${sv[1].toFixed(2)}) mm.`,
              hint: `Move or resize profile "${ring.id}" (via offsetX/offsetY/rotationDeg) so it clears all holes on face "${strip.faceName}".`,
              samplePoint2D: sv,
            },
          };
        }
        for (const holeLoop of gf.region.holes) {
          if (pointInLoop2D(uv, holeLoop, Math.max(tol * 2, 1e-4)) === 'in') {
            return {
              ok: false,
              failure: {
                code: 'EMBOSS_WRAP_HOLE_COLLISION',
                profileId: ring.id,
                faceName: strip.faceName,
                detail: `Profile "${ring.id}" overlaps an inner hole loop on face "${strip.faceName}" at (${sv[0].toFixed(2)}, ${sv[1].toFixed(2)}) mm.`,
                hint: `Move or resize profile "${ring.id}" (via offsetX/offsetY/rotationDeg) so it clears all holes on face "${strip.faceName}".`,
                samplePoint2D: sv,
              },
            };
          }
        }
      }
    }

    // Normalize periodic ring polyline into chart [sMin, sMax] via O(1) modular shift so large finite offsetX
    // (e.g. 1e12 on a closed 360-deg cylinder) aligns cleanly with boundary & hole checks in O(1) time.
    let normPts = pts;
    if (chart.periodicS !== null && chart.periodicS > 1e-9 && pts.length > 0) {
      const chartMid = 0.5 * (chart.sMin + chart.sMax);
      const ringShift = Math.round((pts[0][0] - chartMid) / chart.periodicS) * chart.periodicS;
      if (ringShift !== 0) {
        normPts = pts.map(p => [p[0] - ringShift, p[1]] as XY);
      }
    }

    // 4. Segment-crossing check against every inner hole boundary and every non-seam outer trim boundary
    const crossingShifts = chart.periodicS !== null && chart.periodicS > 1e-9 ? [0, -chart.periodicS, chart.periodicS] : [0];
    for (const bnd of chartBoundaries) {
      for (const shift of crossingShifts) {
        for (let i = 0; i < normPts.length - 1; i++) {
          const a0 = normPts[i], a1 = normPts[i + 1];
          for (let j = 0; j < bnd.pts.length - 1; j++) {
            const b0: XY = shift === 0 ? bnd.pts[j] : [bnd.pts[j][0] + shift, bnd.pts[j][1]];
            const b1: XY = shift === 0 ? bnd.pts[j + 1] : [bnd.pts[j + 1][0] + shift, bnd.pts[j + 1][1]];
            if (segsIntersectStrict2D(a0, a1, b0, b1)) {
              const isHole = bnd.kind === 'hole';
              return {
                ok: false,
                failure: {
                  code: isHole ? 'EMBOSS_WRAP_HOLE_COLLISION' : 'EMBOSS_WRAP_OUT_OF_BOUNDS',
                  profileId: ring.id,
                  faceName: bnd.faceName,
                  detail: isHole
                    ? `Profile "${ring.id}" crosses an inner hole boundary on face "${bnd.faceName}".`
                    : `Profile "${ring.id}" crosses the trimmed outer boundary of face "${bnd.faceName}".`,
                  hint: `Move or scale profile "${ring.id}" (adjust offsetX/offsetY/rotationDeg) to stay completely inside valid face material.`,
                  samplePoint2D: a0,
                },
              };
            }
          }
        }
      }
    }

    sampledRings.push({ ring, pts: normPts });
  }

  // 5. Hole-engulfment check: ensure NO inner hole on a target face sits inside the filled interior of a profile!
  if (holeSamplePoints.length > 0) {
    const outerRings = sampledRings.filter(r => r.ring.role === 'outer');
    const holeRings = sampledRings.filter(r => r.ring.role === 'hole');
    for (const hs of holeSamplePoints) {
      const testShifts = chart.periodicS !== null ? [0, -chart.periodicS, chart.periodicS] : [0];
      for (const shift of testShifts) {
        const q: XY = [hs.uv2D[0] + shift, hs.uv2D[1]];
        for (const outR of outerRings) {
          if (!pointInPolyline2D(q, outR.pts)) continue;
          const insideProfileHole = holeRings.some(hR => pointInPolyline2D(q, hR.pts));
          if (!insideProfileHole) {
            return {
              ok: false,
              failure: {
                code: 'EMBOSS_WRAP_HOLE_COLLISION',
                profileId: outR.ring.id,
                faceName: hs.faceName,
                detail: `Profile "${outR.ring.id}" encloses an inner hole cutout on face "${hs.faceName}".`,
                hint: `Move or shrink profile "${outR.ring.id}" (via offsetX/offsetY/rotationDeg) so its filled area avoids holes on face "${hs.faceName}".`,
                samplePoint2D: q,
              },
            };
          }
        }
      }
    }
  }

  return { ok: true };
}
