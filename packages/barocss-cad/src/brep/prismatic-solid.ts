// Prismatic solids: stacks of Z slabs, each a set of line + arc regions (brep-core step 5).
// Every face of such a solid is a horizontal plane, a vertical plane or a vertical cylinder, so
// Booleans reduce exactly to slab-wise 2D Booleans of the sections (curved-arrangement), and the
// solid becomes a B-rep with curved faces and pcurves:
//
//   1. levels       every distinct slab bottom / top height; at each level the section below and
//                   the section above are arranged together, and all their vertices form one global
//                   point set
//   2. pieces       every ring is split at every global point lying on it, so each boundary piece
//                   is shared exactly by the faces meeting along it (one canonical curve per piece)
//   3. faces        walls: one face per piece per vertical run of slabs that carry it, on the piece's
//                   vertical extrusion; caps: up faces (below − above) and down faces (above − below)
//   4. topology     edges used by four faces (two solids touching along a horizontal line) are split
//                   into two wedges; vertices are split per disc of faces; vertical edges meeting only
//                   each other are joined; components become shells; negative shells are cavities of
//                   the smallest shell around them
//
// Persistent names: ring segments carry tags (kept through every 2D Boolean) that name the walls on
// them, and a solid carries its cap sources (the authored tops and bottoms) that name the caps. Face
// names are the tag, or `tag#k` when one tag names several faces (k by position); edge names join
// the names of their two faces.
import { authoredPrismaticCircles, authoredBrepEdgeRadii } from './authored-circle-nominal.js';
import {
  booleanCurveRegions, curveArrangementVertices, intersectSegments, locateInRegion, pointInPolygon, curveTolerance, paramOf, regionArea, regionInteriorPoint, sampleRing, segAt, segDistance, segEnd, segReverse, segStart, segmentsApart,
  type CurveRegion2, type CurveSegment2, type XY,
} from './curved-arrangement.js';
import { BrepError, buildBrep, lineCurve, type AnalyticSurfaceDescriptor, type Brep, type BrepFaceInput, type BrepLoopInput } from './brep-core.js';
import { analyticCylinder, analyticPlane, planeDescriptorFromBilinear } from './analytic-descriptor.js';
import { buildProfileLoop, capSurface, extrudedSurface, segmentCurve, type ProfileSegment, type ProfileSegmentInput } from './profile-loop-core.js';
import {
  evaluateNurbs2,
  nurbs2Domain,
  nurbs2LengthAndMoments,
  nurbs2Weights,
  restrictNurbs2Interval,
  transformNurbs2,
  type NurbsCurve2,
} from '../nurbs/curves/nurbs-subcurve-2d.js';
import type { Curve, Point, Surface } from '../types.js';
import { sideName, type SideTags } from '../document/side-names.js';
import { isFrom, kernelRefusal, type KernelError } from '../core/barocss-error.js';

export interface PrismaticSlab { readonly z0: number; readonly z1: number; readonly regions: readonly CurveRegion2[] }
/** An authored top or bottom: caps of the solid at height z inside these regions take its tag. */
export interface PrismaticCapSource { readonly z: number; readonly regions: readonly CurveRegion2[]; readonly tag: string }
/** Slabs sorted by height, disjoint in Z; adjacent slabs with equal sections are merged. */
export interface PrismaticSolid { readonly kind: 'prismatic-solid'; readonly slabs: readonly PrismaticSlab[]; readonly caps?: readonly PrismaticCapSource[] }
export type PrismaticBooleanOperation = 'union' | 'intersection' | 'difference';
/** This module's refusal (R7.3a batch 2: the PrismaticSolidError class folded, D279): a BarocssError, `details.source` 'prismatic-solid'. */
export const prismaticSolidError = (detail: string) => kernelRefusal('prismatic-solid', 'PRISMATIC_SOLID', 'Prismatic solid: ' + detail) as KernelError & { readonly code: 'PRISMATIC_SOLID' };
/** Whether something thrown is this module's refusal. */
export const isPrismaticSolidError = (e: unknown): e is KernelError & { readonly code: 'PRISMATIC_SOLID' } => isFrom<'PRISMATIC_SOLID'>(e, 'prismatic-solid');

const ringsOf = (regions: readonly CurveRegion2[]) => regions.flatMap(r => [r.outer, ...r.holes]);
const allRings = (slabs: readonly PrismaticSlab[]) => slabs.flatMap(s => ringsOf(s.regions));

function normalize(slabs: readonly PrismaticSlab[], tolerance: number, caps: readonly PrismaticCapSource[] = [], merged = false): PrismaticSolid {
  const sorted = slabs.filter(s => s.regions.length).sort((a, b) => a.z0 - b.z0), out: PrismaticSlab[] = [];
  for (const s of sorted) {
    if (!(Number.isFinite(s.z0) && Number.isFinite(s.z1) && s.z1 > s.z0)) throw prismaticSolidError('every slab needs finite z0 < z1');
    const prev = out[out.length - 1];
    if (prev && s.z0 < prev.z1) throw prismaticSolidError('slabs overlap in Z');
    if (!merged && prev && prev.z1 === s.z0 && !booleanCurveRegions(ringsOf(prev.regions), ringsOf(s.regions), 'xor', tolerance).length) { out[out.length - 1] = { ...prev, z1: s.z1 }; continue; }
    out.push(s);
  }
  const levels = new Set(out.flatMap(x => [x.z0, x.z1])), kept = caps.filter(c => levels.has(c.z));
  return { kind: 'prismatic-solid', slabs: out, ...(kept.length ? { caps: kept } : {}) };
}

/** Closed rings (material on the left; self-overlap counts once) swept from z0 to z1. */
export function prismaticExtrude(rings: readonly (readonly CurveSegment2[])[], z0: number, z1: number): PrismaticSolid {
  const tol = curveTolerance(rings);
  return normalize([{ z0, z1, regions: booleanCurveRegions(rings, [], 'union', tol) }], tol);
}

const toCurve2 = (s: ProfileSegment, tag?: string): CurveSegment2 => {
  const t = tag === undefined ? {} : { tag };
  if (s.kind === 'line') return { kind: 'line', a: s.start, b: s.end, ...t };
  if (s.kind === 'arc') return { kind: 'arc', c: s.center, r: s.radius, t0: s.startAngle, sweep: s.sweep, ...t };
  const nurbs: NurbsCurve2 = {
    degree: s.degree,
    knots: s.knots,
    controlPoints: s.controlPoints,
    weights: s.weights,
  };
  const [t0, t1] = nurbs2Domain(nurbs);
  return { kind: 'curve', f: (u: number) => evaluateNurbs2(nurbs, u), t0, t1, nurbs, ...t };
};
const reverseRing = (ring: readonly CurveSegment2[]) => [...ring].reverse().map(segReverse);

/**
 * A line + arc profile with holes (the extruded-profile input format) extruded upward. With a `tag`,
 * walls are named `tag.side<i>` (i: the authored segment) and `tag.hole<h>.side<i>`, caps `tag.top`
 * and `tag.bottom`.
 */
export function prismaticFromProfile(input: { readonly outer: readonly ProfileSegmentInput[]; readonly regions?: readonly (readonly ProfileSegmentInput[])[]; readonly holes?: readonly (readonly ProfileSegmentInput[])[]; readonly height: number; readonly from?: number; readonly tag?: string; readonly sideTags?: SideTags;
  /**
   * Whole names for the outer loop's walls (one an authored segment) and the caps, in place of the tag's (R12.1 sheet roles,
   * D116); the holes' walls too, each hole's list in its order (FR1 section roles, D123). A loop left out is named by the tag.
   */
  readonly names?: { readonly outer?: readonly string[]; readonly holes?: readonly (readonly string[])[]; readonly bottom: string; readonly top: string } }): PrismaticSolid {
  const budget = { maximumSegments: 1024 }, z0 = input.from ?? 0, z1 = z0 + input.height, tag = input.tag, tags = input.sideTags, names = input.names;
  // A clockwise authored loop is reversed; segment k then runs along authored segment n − 1 − k.
  const loop = (segments: readonly ProfileSegmentInput[], prefix: string, own?: readonly string[], whole?: readonly string[]) => {
    const built = buildProfileLoop(segments, budget), n = built.segments.length;
    return built.segments.map((s, k) => { const i = built.reversed ? n - 1 - k : k; return toCurve2(s, whole ? whole[i] : tag === undefined ? undefined : sideName(prefix, i, own)); });
  };
  // More outer loops (`regions`) join the first; their walls are named `${tag}.region${i}.side${k}` — with tags,
  // every wall is `${tag}.side[t]`, its segment's tag (unique in the sketch).
  const outers = [loop(input.outer, String(tag), tags?.outer, names?.outer), ...(input.regions ?? []).map((r, i) => loop(r, tags ? String(tag) : `${tag}.region${i}`, tags?.regions?.[i]))];
  const holes = (input.holes ?? []).map((h, i) => loop(h, tags ? String(tag) : `${tag}.hole${i}`, tags?.holes?.[i], names?.holes?.[i]));
  // The outer boundaries minus the holes (holes may touch or cross them; the difference is exact either way).
  // When nested islands sit inside holes (e.g. concentric multi-instance sketch offsets), pair each nesting depth
  // with only the holes directly inside that outer level so inner islands survive as separate shells/regions.
  const tol = curveTolerance([...outers, ...holes]);
  const regions = differenceCurveLoopsByNesting(outers, holes, tol);
  const caps = names ? [{ z: z0, regions, tag: names.bottom }, { z: z1, regions, tag: names.top }] : tag === undefined ? [] : [{ z: z0, regions, tag: tag + '.bottom' }, { z: z1, regions, tag: tag + '.top' }];
  return normalize([{ z0, z1, regions }], tol, caps);
}

function ringContains(
  container: readonly CurveSegment2[],
  candidate: readonly CurveSegment2[],
  containerArea: number,
  candidateArea: number,
  tol: number,
): boolean {
  if (!(containerArea > candidateArea)) return false;
  const region = { outer: container, holes: [] };
  for (const seg of candidate) {
    for (const u of [0.5, 0.25, 0.75]) {
      const where = locateInRegion(segAt(seg, u), region, tol);
      if (where === 'in') return true;
      if (where === 'out') return false;
    }
  }
  const interior = regionInteriorPoint({ outer: candidate, holes: [] });
  return interior ? locateInRegion(interior, region, tol) === 'in' : false;
}

function ringsDisjoint(
  a: readonly CurveSegment2[],
  b: readonly CurveSegment2[],
  tol: number,
): boolean {
  for (const sa of a) {
    for (const sb of b) {
      if (!segmentsApart(sa, sb, tol) && intersectSegments(sa, sb, tol, true).length > 0) return false;
    }
  }
  return true;
}

function ringStrictlyContains(
  container: readonly CurveSegment2[],
  candidate: readonly CurveSegment2[],
  containerArea: number,
  candidateArea: number,
  tol: number,
): boolean {
  return containerArea > candidateArea
    && ringsDisjoint(container, candidate, tol)
    && ringContains(container, candidate, containerArea, candidateArea, tol);
}

function differenceCurveLoopsByNesting(
  outers: readonly (readonly CurveSegment2[])[],
  holes: readonly (readonly CurveSegment2[])[],
  tol: number,
): CurveRegion2[] {
  if (!holes.length) return booleanCurveRegions(outers, holes, 'difference', tol);

  // Promote any hole loop strictly nested inside an odd number of enclosing holes (even-odd parity:
  // outer -> hole -> nested island -> island hole -> ...) so concentric rings passed via `holes`
  // survive as independent solid islands alongside explicit `regions`.
  const allOuters: (readonly CurveSegment2[])[] = [...outers];
  const remainingHoles: (readonly CurveSegment2[])[] = [];
  if (holes.length > 1) {
    const holeAreas = holes.map(ring => Math.abs(regionArea({ outer: ring, holes: [] })));
    const outerAreas0 = outers.map(ring => Math.abs(regionArea({ outer: ring, holes: [] })));
    const holeEnclosingOuterCount = holes.map((h, hi) => {
      let c = 0;
      for (let oi = 0; oi < outers.length; oi++) {
        if (ringStrictlyContains(outers[oi], h, outerAreas0[oi], holeAreas[hi], tol)) c++;
      }
      return c;
    });
    for (let i = 0; i < holes.length; i++) {
      let containingHoles = 0;
      for (let j = 0; j < holes.length; j++) {
        if (j === i) continue;
        // Only count enclosing holes that lie inside the exact same set of explicit outer loops.
        if (holeEnclosingOuterCount[j] === holeEnclosingOuterCount[i]
          && ringStrictlyContains(holes[j], holes[i], holeAreas[j], holeAreas[i], tol)) {
          containingHoles++;
        }
      }
      if (containingHoles % 2 === 1) allOuters.push(holes[i]);
      else remainingHoles.push(holes[i]);
    }
  } else {
    remainingHoles.push(holes[0]);
  }

  if (allOuters.length <= 1 || !remainingHoles.length) {
    return booleanCurveRegions(allOuters, remainingHoles, 'difference', tol);
  }
  const outerAreas = allOuters.map(ring => Math.abs(regionArea({ outer: ring, holes: [] })));
  const outerDepth = allOuters.map((candidate, i) => {
    let d = 0;
    for (let j = 0; j < allOuters.length; j++) {
      if (j !== i && ringContains(allOuters[j], candidate, outerAreas[j], outerAreas[i], tol)) d++;
    }
    return d;
  });
  const maxDepth = Math.max(...outerDepth);
  if (maxDepth === 0) return booleanCurveRegions(allOuters, remainingHoles, 'difference', tol);
  const holesByDepth = new Map<number, (readonly CurveSegment2[])[]>();
  for (const h of remainingHoles) {
    const hArea = Math.abs(regionArea({ outer: h, holes: [] }));
    let assigned = 0;
    for (let j = 0; j < allOuters.length; j++) {
      if (outerDepth[j] > assigned && ringContains(allOuters[j], h, outerAreas[j], hArea, tol)) assigned = outerDepth[j];
    }
    let list = holesByDepth.get(assigned);
    if (!list) holesByDepth.set(assigned, list = []);
    list.push(h);
  }
  const combined: CurveRegion2[] = [];
  for (let d = 0; d <= maxDepth; d++) {
    const levelOuters = allOuters.filter((_, i) => outerDepth[i] === d);
    if (!levelOuters.length) continue;
    const levelHoles = holesByDepth.get(d) ?? [];
    combined.push(...booleanCurveRegions(levelOuters, levelHoles, 'difference', tol));
  }
  return combined;
}

/**
 * The solid under x' = M·x + t (M a similarity: rotation or reflection times a scale s), z' = zScale·z
 * + zOffset (|zScale| = s keeps cylinders round; any nonzero value is accepted for planar walls).
 * `retag` renames every tag (pattern copies); a string appends a suffix.
 */
export function transformPrismatic(solid: PrismaticSolid, transform: { readonly matrix: readonly [number, number, number, number]; readonly offset?: readonly [number, number]; readonly zScale?: number; readonly zOffset?: number; readonly retag?: ((tag: string) => string) | string }): PrismaticSolid {
  const [a, b, c, d] = transform.matrix, [tx, ty] = transform.offset ?? [0, 0], zs = transform.zScale ?? 1, zo = transform.zOffset ?? 0, det = a * d - b * c;
  const scale = Math.sqrt(Math.abs(det));
  if (!(scale > 0) || Math.abs(a * a + c * c - scale * scale) > 1e-12 * scale * scale || Math.abs(b * b + d * d - scale * scale) > 1e-12 * scale * scale || Math.abs(a * b + c * d) > 1e-12 * scale * scale || !(zs !== 0 && Number.isFinite(zs)))
    throw prismaticSolidError('the transform must be a similarity in XY with a nonzero Z scale');
  const map = (p: XY): XY => [a * p[0] + b * p[1] + tx, c * p[0] + d * p[1] + ty];
  const retag = <T extends { tag?: string }>(x: T): T => transform.retag && x.tag !== undefined ? { ...x, tag: typeof transform.retag === 'string' ? x.tag + transform.retag : transform.retag(x.tag) } : x;
  const seg = (s: CurveSegment2): CurveSegment2 => {
    if (s.kind === 'curve') {
      if (!s.nurbs) return noCurves();
      const mapped = transformNurbs2(s.nurbs, q => map([q[0], q[1]]), false);
      return retag({ ...s, nurbs: mapped, f: (u: number) => evaluateNurbs2(mapped, u) });
    }
    return retag(s.kind === 'line' ? { ...s, a: map(s.a), b: map(s.b) }
      : { ...s, c: map(s.c), r: s.r * scale, t0: Math.atan2(c * Math.cos(s.t0) + d * Math.sin(s.t0), a * Math.cos(s.t0) + b * Math.sin(s.t0)), sweep: s.sweep * Math.sign(det) });
  };
  // A reflection reverses ring orientation; reverse the rings so material stays on the left.
  const ring = (r: readonly CurveSegment2[]) => det > 0 ? r.map(seg) : reverseRing(r.map(seg));
  const region = (r: CurveRegion2): CurveRegion2 => ({ outer: ring(r.outer), holes: r.holes.map(ring) });
  const z = (v: number) => zs * v + zo;
  const slabs = solid.slabs.map(s => ({ z0: Math.min(z(s.z0), z(s.z1)), z1: Math.max(z(s.z0), z(s.z1)), regions: s.regions.map(region) }));
  const caps = (solid.caps ?? []).map(cp => ({ z: z(cp.z), regions: cp.regions.map(region), tag: typeof transform.retag === 'string' ? cp.tag + transform.retag : transform.retag ? transform.retag(cp.tag) : cp.tag }));
  // (A similarity keeps distinct neighbouring sections distinct: they need no merging check.)
  return normalize(slabs, 0, caps, true);
}

const fastDisjointDifferenceSolids = new WeakSet<PrismaticSolid>();

/** True when `solid` was produced by subtracting a strictly interior disjoint hole from an already-valid solid (#4373). */
export function isFastDisjointDifferenceSolid(solid: PrismaticSolid): boolean {
  return fastDisjointDifferenceSolids.has(solid);
}

function segmentBox(s: CurveSegment2): readonly [number, number, number, number] | null {
  if (s.kind === 'line') {
    return [
      s.a[0] < s.b[0] ? s.a[0] : s.b[0],
      s.a[1] < s.b[1] ? s.a[1] : s.b[1],
      s.a[0] > s.b[0] ? s.a[0] : s.b[0],
      s.a[1] > s.b[1] ? s.a[1] : s.b[1],
    ];
  }
  if (s.kind === 'arc') {
    const cx = s.c[0], cy = s.c[1], r = s.r;
    return [cx - r, cy - r, cx + r, cy + r];
  }
  return null;
}

/**
 * Exact O(H) fast path for subtracting a single simple hole ring that lies strictly inside one region of `aRegions`
 * with positive clearance from `outer`, all existing holes, and all other regions (#4373).
 */
function tryFastDisjointDifferenceSlab(
  aRegions: readonly CurveRegion2[],
  bRegions: readonly CurveRegion2[],
  tol: number,
): CurveRegion2[] | null {
  if (aRegions.length === 0 || bRegions.length !== 1 || bRegions[0].holes.length !== 0) return null;
  const bRing = bRegions[0].outer;
  if (bRing.length === 0) return null;
  const bCache = ringCacheOf(bRing);
  if (!Number.isFinite(bCache.minX)) return null;
  const margin = Math.max(1e-5, 16 * tol);
  let targetIdx = -1;
  for (let ri = 0; ri < aRegions.length; ri++) {
    const oCache = ringCacheOf(aRegions[ri].outer);
    if (!Number.isFinite(oCache.minX)) return null;
    const overlapsOuterBox = !(
      bCache.maxX + margin < oCache.minX || bCache.minX - margin > oCache.maxX ||
      bCache.maxY + margin < oCache.minY || bCache.minY - margin > oCache.maxY
    );
    if (!overlapsOuterBox) continue;
    if (targetIdx !== -1) return null; // Overlaps multiple outer bboxes: fall back to general arrangement.
    targetIdx = ri;
  }
  if (targetIdx === -1) return null;
  const target = aRegions[targetIdx];
  // Only activate once a region already carries multiple holes so single-cavity/small-hole conformance hashes stay byte-identical.
  if (target.holes.length < 4) return null;
  // Require bRing's bbox to be strictly disjoint from every outer segment bbox and every existing hole bbox.
  for (let i = 0; i < target.outer.length; i++) {
    const sb = segmentBox(target.outer[i]);
    if (!sb) return null;
    if (!(bCache.maxX + margin < sb[0] || bCache.minX - margin > sb[2] || bCache.maxY + margin < sb[1] || bCache.minY - margin > sb[3])) {
      return null;
    }
  }
  for (let hi = 0; hi < target.holes.length; hi++) {
    const hCache = ringCacheOf(target.holes[hi]);
    if (!Number.isFinite(hCache.minX)) return null;
    if (!(bCache.maxX + margin < hCache.minX || bCache.minX - margin > hCache.maxX || bCache.maxY + margin < hCache.minY || bCache.minY - margin > hCache.maxY)) {
      return null;
    }
  }
  // Verify bRing lies strictly inside target.outer (since its bbox is disjoint from all outer segments and holes,
  // one interior point proves the entire ring lies strictly inside target without enclosing any existing hole).
  const probePt = segStart(bRing[0]);
  if (locateInRegion(probePt, { outer: target.outer, holes: [] }, tol) !== 'in') return null;
  const bArea = regionArea({ outer: bRing, holes: [] });
  if (!(Math.abs(bArea) > tol * tol)) return null;
  const holeRing: CurveSegment2[] = bArea > 0 ? reverseRing(bRing) : [...bRing];
  return aRegions.map((reg, idx) => idx === targetIdx ? { outer: reg.outer, holes: [...reg.holes, holeRing] } : reg);
}

/** Slab-wise Boolean: split at every level of either solid, 2D Boolean of each pair of sections. */
export function booleanPrismatic(a: PrismaticSolid, b: PrismaticSolid, operation: PrismaticBooleanOperation): PrismaticSolid {
  const tol = curveTolerance([...allRings(a.slabs), ...allRings(b.slabs)]);
  const levels = [...new Set([...a.slabs, ...b.slabs].flatMap(s => [s.z0, s.z1]))].sort((x, y) => x - y), out: PrismaticSlab[] = [];
  const regionsAt = (s: PrismaticSolid, lo: number, hi: number) => s.slabs.find(x => x.z0 <= lo && x.z1 >= hi)?.regions ?? [];
  let usedFastDisjoint = operation === 'difference' && a.slabs.length > 0 && b.slabs.length > 0;
  let fastHits = 0;
  for (let i = 0; i + 1 < levels.length; i++) {
    const aRegs = regionsAt(a, levels[i], levels[i + 1]), bRegs = regionsAt(b, levels[i], levels[i + 1]);
    if (!aRegs.length && !bRegs.length) continue;
    if (operation === 'difference' && !bRegs.length) {
      if (aRegs.length) out.push({ z0: levels[i], z1: levels[i + 1], regions: aRegs });
      continue;
    }
    if (operation === 'difference' && !aRegs.length) continue;
    if (operation === 'difference') {
      const fast = tryFastDisjointDifferenceSlab(aRegs, bRegs, tol);
      if (fast) {
        fastHits++;
        out.push({ z0: levels[i], z1: levels[i + 1], regions: fast });
        continue;
      }
      usedFastDisjoint = false;
    }
    const A = ringsOf(aRegs), B = ringsOf(bRegs);
    const regions = booleanCurveRegions(A, B, operation, tol);
    if (regions.length) out.push({ z0: levels[i], z1: levels[i + 1], regions });
  }
  // Drop detached IEEE-754 ULP dust slabs (e.g. 1.78e-15 mm floating sliver from 9.998 + 0.001 vs 9.999)
  // when at least one non-degenerate slab exists, without disturbing intentional single-slab micro-differences (#4313).
  const zSpan = levels.length >= 2 ? Math.max(1, levels[levels.length - 1] - levels[0]) : 1;
  const dustTol = Math.max(1e-11, 1e-12 * zSpan);
  const filtered = out.some(s => s.z1 - s.z0 > dustTol)
    ? out.filter(s => s.z1 - s.z0 > dustTol)
    : out;
  const result = normalize(filtered, tol, [...(a.caps ?? []), ...(b.caps ?? [])]);
  if (usedFastDisjoint && fastHits > 0) fastDisjointDifferenceSolids.add(result);
  return result;
}

export const prismaticVolume = (s: PrismaticSolid) => s.slabs.reduce((v, x) => v + x.regions.reduce((a, r) => a + regionArea(r), 0) * (x.z1 - x.z0), 0);

interface RingInCache {
  minX: number; minY: number; maxX: number; maxY: number;
  circle?: { cx: number; cy: number; rIn2: number; rOut2: number };
  poly?: XY[];
}
const ringInCache = new WeakMap<readonly CurveSegment2[], RingInCache>();
function ringCacheOf(ring: readonly CurveSegment2[]): RingInCache {
  let cached = ringInCache.get(ring);
  if (cached) return cached;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let poly: XY[] | undefined;
  let circle: { cx: number; cy: number; rIn2: number; rOut2: number } | undefined;
  let hasCurve = false;
  if (ring.length === 1 || ring.length === 2) {
    const s0 = ring[0];
    if (s0.kind === 'arc') {
      let ok = true, sweepSum = s0.sweep;
      const cx = s0.c[0], cy = s0.c[1], r = s0.r;
      for (let i = 1; i < ring.length; i++) {
        const si = ring[i];
        if (si.kind !== 'arc' || si.c[0] !== cx || si.c[1] !== cy || si.r !== r) { ok = false; break; }
        sweepSum += si.sweep;
      }
      if (ok && r > 0 && Math.abs(Math.abs(sweepSum) - 2 * Math.PI) < 1e-9) {
        // Inscribed 1,440-gon apothem is r * cos(pi / 1440) = 0.99999762 * r;
        // points strictly inside r * 0.99999 or strictly outside r * 1.00001 are exact without sampling.
        const rIn = r * 0.99999, rOut = r * 1.00001;
        circle = { cx, cy, rIn2: rIn * rIn, rOut2: rOut * rOut };
      }
    }
  }
  for (let i = 0; i < ring.length; i++) {
    const s = ring[i];
    if (s.kind === 'line') {
      const ax = s.a[0], ay = s.a[1], bx = s.b[0], by = s.b[1];
      if (ax < minX) minX = ax; if (ax > maxX) maxX = ax;
      if (bx < minX) minX = bx; if (bx > maxX) maxX = bx;
      if (ay < minY) minY = ay; if (ay > maxY) maxY = ay;
      if (by < minY) minY = by; if (by > maxY) maxY = by;
    } else if (s.kind === 'arc') {
      const cx = s.c[0], cy = s.c[1], r = s.r;
      if (cx - r < minX) minX = cx - r; if (cx + r > maxX) maxX = cx + r;
      if (cy - r < minY) minY = cy - r; if (cy + r > maxY) maxY = cy + r;
    } else {
      hasCurve = true;
      break;
    }
  }
  if (hasCurve) {
    poly = sampleRing(ring, Math.PI / 720);
    minX = Infinity; minY = Infinity; maxX = -Infinity; maxY = -Infinity;
    for (let i = 0; i < poly.length; i++) {
      const x = poly[i][0], y = poly[i][1];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  cached = { minX, minY, maxX, maxY, circle, poly };
  ringInCache.set(ring, cached);
  return cached;
}
function pointInCachedRing(p: XY, ring: readonly CurveSegment2[]): boolean {
  const c = ringCacheOf(ring);
  const px = p[0], py = p[1];
  if (px < c.minX || px > c.maxX || py < c.minY || py > c.maxY) return false;
  const circ = c.circle;
  if (circ) {
    const dx = px - circ.cx, dy = py - circ.cy, d2 = dx * dx + dy * dy;
    if (d2 < circ.rIn2) return true;
    if (d2 > circ.rOut2) return false;
  }
  return pointInPolygon(p, c.poly ??= sampleRing(ring, Math.PI / 720));
}

export const inRegion = (p: XY, r: CurveRegion2) => pointInCachedRing(p, r.outer) && !r.holes.some(h => pointInCachedRing(p, h));
/** Whether a point is inside the solid (boundary points either way). */
export function prismaticContains(s: PrismaticSolid, p: Point): boolean {
  const slab = s.slabs.find(x => x.z0 <= p[2] && p[2] <= x.z1);
  return !!slab && slab.regions.some(r => inRegion([p[0], p[1]], r));
}

const PS_GRID_BIAS = 33554432;
const PS_GRID_STRIDE = 67108864;
function hypotWithin2(dx: number, dy: number, eps: number): boolean {
  if (dx === 0 && dy === 0) return eps >= 0;
  const ax = dx < 0 ? -dx : dx, ay = dy < 0 ? -dy : dy;
  if (ax > eps || ay > eps) return false;
  if (eps > 1e-100 && eps < 1e100) {
    const d2 = dx * dx + dy * dy, eps2 = eps * eps;
    if (d2 < eps2 * 0.9999999999) return true;
    if (d2 > eps2 * 1.0000000001) return false;
  }
  return Math.hypot(dx, dy) <= eps;
}
const PS_SMI_BIAS = 16384;
class PointSet {
  readonly points: XY[] = [];
  private readonly smiGrid = new Map<number, number>();
  private readonly grid = new Map<number, number>();
  private readonly fallbackGrid = new Map<string, number>();
  private readonly overflow: number[][] = [];
  private readonly cell: number;
  constructor(readonly eps: number) { this.cell = eps * 64; }
  private findRaw(raw: number | undefined, px: number, py: number): number {
    if (raw === undefined) return -1;
    const pts = this.points, eps = this.eps;
    if (raw >= 0) {
      const q = pts[raw];
      return hypotWithin2(q[0] - px, q[1] - py, eps) ? raw : -1;
    }
    const g = this.overflow[-raw - 1];
    for (let k = 0; k < g.length; k++) {
      const v = g[k], q = pts[v];
      if (hypotWithin2(q[0] - px, q[1] - py, eps)) return v;
    }
    return -1;
  }
  private putSmi(key: number, v: number): void {
    const prev = this.smiGrid.get(key);
    if (prev === undefined) { this.smiGrid.set(key, v); return; }
    if (prev >= 0) { this.smiGrid.set(key, -(this.overflow.length + 1)); this.overflow.push([prev, v]); }
    else this.overflow[-prev - 1].push(v);
  }
  private putBig(key: number, v: number): void {
    const prev = this.grid.get(key);
    if (prev === undefined) { this.grid.set(key, v); return; }
    if (prev >= 0) { this.grid.set(key, -(this.overflow.length + 1)); this.overflow.push([prev, v]); }
    else this.overflow[-prev - 1].push(v);
  }
  private putFallback(key: string, v: number): void {
    const prev = this.fallbackGrid.get(key);
    if (prev === undefined) { this.fallbackGrid.set(key, v); return; }
    if (prev >= 0) { this.fallbackGrid.set(key, -(this.overflow.length + 1)); this.overflow.push([prev, v]); }
    else this.overflow[-prev - 1].push(v);
  }
  find(p: XY): number {
    const px = p[0], py = p[1], cell = this.cell, r = 2 * this.eps;
    const gx = Math.floor(px / cell), gy = Math.floor(py / cell);
    const x0 = px - gx * cell <= r ? -1 : 0, x1 = (gx + 1) * cell - px <= r ? 1 : 0;
    const y0 = py - gy * cell <= r ? -1 : 0, y1 = (gy + 1) * cell - py <= r ? 1 : 0;
    if (x0 === 0 && x1 === 0 && y0 === 0 && y1 === 0 && gx >= -PS_SMI_BIAS && gx < PS_SMI_BIAS && gy >= -PS_SMI_BIAS && gy < PS_SMI_BIAS) {
      return this.findRaw(this.smiGrid.get(((gx + PS_SMI_BIAS) << 15) | (gy + PS_SMI_BIAS)), px, py);
    }
    if (gx + x0 >= -PS_SMI_BIAS && gx + x1 < PS_SMI_BIAS && gy + y0 >= -PS_SMI_BIAS && gy + y1 < PS_SMI_BIAS) {
      for (let i = x0; i <= x1; i++) {
        const bx = (gx + i + PS_SMI_BIAS) << 15;
        for (let j = y0; j <= y1; j++) {
          const hit = this.findRaw(this.smiGrid.get(bx | (gy + j + PS_SMI_BIAS)), px, py);
          if (hit >= 0) return hit;
        }
      }
      return -1;
    }
    for (let i = x0; i <= x1; i++) {
      const cx = gx + i;
      for (let j = y0; j <= y1; j++) {
        const cy = gy + j;
        const raw = (cx >= -PS_SMI_BIAS && cx < PS_SMI_BIAS && cy >= -PS_SMI_BIAS && cy < PS_SMI_BIAS)
          ? this.smiGrid.get(((cx + PS_SMI_BIAS) << 15) | (cy + PS_SMI_BIAS))
          : (cx >= -PS_GRID_BIAS && cx < PS_GRID_BIAS && cy >= -PS_GRID_BIAS && cy < PS_GRID_BIAS)
            ? this.grid.get((cx + PS_GRID_BIAS) * PS_GRID_STRIDE + (cy + PS_GRID_BIAS))
            : this.fallbackGrid.get(cx + ',' + cy);
        const hit = this.findRaw(raw, px, py);
        if (hit >= 0) return hit;
      }
    }
    return -1;
  }
  add(p: XY): number {
    const px = p[0], py = p[1], cell = this.cell, r = 2 * this.eps;
    const gx = Math.floor(px / cell), gy = Math.floor(py / cell);
    const x0 = px - gx * cell <= r ? -1 : 0, x1 = (gx + 1) * cell - px <= r ? 1 : 0;
    const y0 = py - gy * cell <= r ? -1 : 0, y1 = (gy + 1) * cell - py <= r ? 1 : 0;
    const pts = this.points;
    if (x0 === 0 && x1 === 0 && y0 === 0 && y1 === 0 && gx >= -PS_SMI_BIAS && gx < PS_SMI_BIAS && gy >= -PS_SMI_BIAS && gy < PS_SMI_BIAS) {
      const key = ((gx + PS_SMI_BIAS) << 15) | (gy + PS_SMI_BIAS);
      const raw = this.smiGrid.get(key);
      if (raw !== undefined) {
        const hit = this.findRaw(raw, px, py);
        if (hit >= 0) return hit;
        const v = pts.length; pts.push([px, py]);
        if (raw >= 0) { this.smiGrid.set(key, -(this.overflow.length + 1)); this.overflow.push([raw, v]); }
        else this.overflow[-raw - 1].push(v);
        return v;
      }
      const v = pts.length; pts.push([px, py]); this.smiGrid.set(key, v); return v;
    }
    const f = this.find(p); if (f >= 0) return f;
    const v = pts.length;
    pts.push([px, py]);
    if (gx >= -PS_SMI_BIAS && gx < PS_SMI_BIAS && gy >= -PS_SMI_BIAS && gy < PS_SMI_BIAS) {
      this.putSmi(((gx + PS_SMI_BIAS) << 15) | (gy + PS_SMI_BIAS), v);
    } else if (gx >= -PS_GRID_BIAS && gx < PS_GRID_BIAS && gy >= -PS_GRID_BIAS && gy < PS_GRID_BIAS) {
      this.putBig((gx + PS_GRID_BIAS) * PS_GRID_STRIDE + (gy + PS_GRID_BIAS), v);
    } else {
      this.putFallback(gx + ',' + gy, v);
    }
    return v;
  }
}

/** Prismatic sections are lines, arcs, and NURBS curves. */
const noCurves = (): never => { throw prismaticSolidError('prismatic sections are made of lines and arcs'); };
const profileSegment = (s: CurveSegment2, start: XY, end: XY): ProfileSegment => {
  if (s.kind === 'line') return { kind: 'line', start, end, length: Math.hypot(end[0] - start[0], end[1] - start[1]) };
  if (s.kind === 'arc') return { kind: 'arc', start, end, center: s.c, radius: s.r, startAngle: s.t0, sweep: s.sweep, length: Math.abs(s.sweep) * s.r };
  if (!s.nurbs) return noCurves();
  const chunks = restrictNurbs2Interval(s.nurbs, s.t0, s.t1, 16);
  const c = chunks[0];
  if (!c || chunks.length !== 1) throw prismaticSolidError('NURBS curve chunk exceeds surface pole budget');
  const cp: [number, number][] = c.controlPoints.map((p, idx) =>
    idx === 0 ? [start[0], start[1]] : idx === c.controlPoints.length - 1 ? [end[0], end[1]] : [p[0], p[1]]
  );
  const weights = nurbs2Weights({ controlPoints: cp, weights: c.weights });
  const { length } = nurbs2LengthAndMoments({ degree: c.degree, knots: c.knots, controlPoints: cp, weights });
  return { kind: 'nurbs', start, end, degree: c.degree, knots: c.knots, controlPoints: cp, weights, length };
};

type Tag = 'lowerWall' | 'upperWall' | 'upFace' | 'downFace' | 'strut';
/** pcurve is null for struts until their final extent is known (u is their wall parameter). */
interface Use { key: string; sense: 'forward' | 'reversed'; pcurve: Curve | null; u?: number; face: number; tag: Tag; start: string; end: string; startRoot?: string; endRoot?: string }
interface FaceDraft { id: string; surface: Surface; sense: 'forward' | 'reversed'; analytic?: AnalyticSurfaceDescriptor; loops: { kind: 'outer' | 'inner'; uses: Use[] }[]; volume: number; cap?: { region: CurveRegion2; z: number }; wall?: { za: number; zb: number }; base: string; key: Point; name?: string }

/** The solid as a B-rep: walls on extruded lines and arcs, planar caps, pcurves on every coedge. */
export function brepFromPrismatic(solid: PrismaticSolid, options: { readonly id?: string } = {}): Brep {
  const id = options.id ?? 'prismatic', slabs = solid.slabs;
  if (!slabs.length) throw new BrepError('INPUT', 'a prismatic solid without slabs has no B-rep');
  const tol = curveTolerance(allRings(slabs));
  const levels = [...new Set(slabs.flatMap(s => [s.z0, s.z1]))].sort((x, y) => x - y);
  const ringsAt = (z: number, side: 'below' | 'above') => ringsOf(slabs.find(s => (side === 'below' ? s.z1 : s.z0) === z)?.regions ?? []);

  // 1. Global points: every vertex of the arrangement at every level, and every cap ring vertex.
  const set = new PointSet(tol);
  const caps = levels.map(z => {
    const below = ringsAt(z, 'below'), above = ringsAt(z, 'above');
    for (const p of curveArrangementVertices([...below, ...above], tol)) set.add(p);
    return { up: below.length ? booleanCurveRegions(below, above, 'difference', tol) : [], down: above.length ? booleanCurveRegions(above, below, 'difference', tol) : [] };
  });
  for (const c of caps) for (const ring of ringsOf([...c.up, ...c.down])) for (const s of ring) { set.add(segStart(s)); set.add(segEnd(s)); }
  const P = set.points;

  // 2. Pieces: rings split at every global point on them; one canonical (lo → hi) curve per piece.
  // Pre-sort P by x for O(log V) range queries in split() when P is large enough to amortize sorting.
  const pCount = P.length;
  const useSorted = pCount >= 24;
  let pOrder: Int32Array | null = null;
  let pxSorted: Float64Array | null = null;
  let pySorted: Float64Array | null = null;
  if (useSorted) {
    pOrder = new Int32Array(pCount);
    for (let i = 0; i < pCount; i++) pOrder[i] = i;
    pOrder.sort((a, b) => P[a][0] - P[b][0] || a - b);
    pxSorted = new Float64Array(pCount);
    pySorted = new Float64Array(pCount);
    for (let i = 0; i < pCount; i++) { const pt = P[pOrder[i]]; pxSorted[i] = pt[0]; pySorted[i] = pt[1]; }
  }

  const pieces: { seg: CurveSegment2; lo: number; hi: number }[] = [], between = new Map<number, number[]>();
  const tol4 = 4 * tol;
  const piece = (seg: CurveSegment2, a: number, b: number) => {
    const lo = a < b ? a : b, hi = a < b ? b : a, key = lo * PS_GRID_STRIDE + hi, list = between.get(key);
    let k = -1;
    if (list !== undefined) {
      let mid: XY | undefined;
      for (let li = 0; li < list.length; li++) {
        const idx = list[li], existing = pieces[idx].seg;
        if (seg.kind === 'line' && existing.kind === 'line') { k = idx; break; }
        if (mid === undefined) mid = segAt(seg, 0.5);
        if (segDistance(existing, mid) <= tol4) { k = idx; break; }
      }
    }
    if (k < 0) {
      k = pieces.length;
      pieces.push({ seg: a === lo ? seg : segReverse(seg), lo, hi });
      if (list) list.push(k); else between.set(key, [k]);
    }
    return { piece: k, forward: a === lo };
  };
  const split = (ring: readonly CurveSegment2[]) => {
    const out: { piece: number; forward: boolean; tag?: string }[] = [];
    for (let si = 0; si < ring.length; si++) {
      const s = ring[si];
      const a = set.find(segStart(s)), b = set.find(segEnd(s));
      if (a < 0 || b < 0) throw new BrepError('GEOMETRY', 'a ring vertex is missing from the arrangement');
      let sMinX = -Infinity, sMinY = -Infinity, sMaxX = Infinity, sMaxY = Infinity;
      if (s.kind === 'line') {
        sMinX = (s.a[0] < s.b[0] ? s.a[0] : s.b[0]) - tol;
        sMaxX = (s.a[0] > s.b[0] ? s.a[0] : s.b[0]) + tol;
        sMinY = (s.a[1] < s.b[1] ? s.a[1] : s.b[1]) - tol;
        sMaxY = (s.a[1] > s.b[1] ? s.a[1] : s.b[1]) + tol;
      } else if (s.kind === 'arc') {
        sMinX = s.c[0] - s.r - tol; sMaxX = s.c[0] + s.r + tol;
        sMinY = s.c[1] - s.r - tol; sMaxY = s.c[1] + s.r + tol;
      } else if (s.nurbs) {
        sMinX = Infinity; sMaxX = -Infinity; sMinY = Infinity; sMaxY = -Infinity;
        for (const p of s.nurbs.controlPoints) {
          if (p[0] < sMinX) sMinX = p[0];
          if (p[0] > sMaxX) sMaxX = p[0];
          if (p[1] < sMinY) sMinY = p[1];
          if (p[1] > sMaxY) sMaxY = p[1];
        }
        sMinX -= tol; sMaxX += tol; sMinY -= tol; sMaxY += tol;
      }
      let stops: { u: number; v: number }[] | null = null;
      if (useSorted) {
        const pxS = pxSorted!, pyS = pySorted!, ord = pOrder!;
        let loIdx = 0, hiIdx = pCount;
        while (loIdx < hiIdx) {
          const mid = (loIdx + hiIdx) >>> 1;
          if (pxS[mid] < sMinX) loIdx = mid + 1; else hiIdx = mid;
        }
        for (let i = loIdx; i < pCount; i++) {
          if (pxS[i] > sMaxX) break;
          const py = pyS[i];
          if (py < sMinY || py > sMaxY) continue;
          const v = ord[i];
          if (v === a || v === b) continue;
          const p = P[v];
          if (segDistance(s, p) > tol) continue;
          const u = paramOf(s, p);
          if (u > 0 && u < 1) {
            if (stops === null) stops = [{ u: 0, v: a }];
            stops.push({ u, v });
          }
        }
      } else {
        for (let v = 0; v < pCount; v++) {
          if (v === a || v === b) continue;
          const p = P[v];
          if (p[0] < sMinX || p[0] > sMaxX || p[1] < sMinY || p[1] > sMaxY) continue;
          if (segDistance(s, p) > tol) continue;
          const u = paramOf(s, p);
          if (u > 0 && u < 1) {
            if (stops === null) stops = [{ u: 0, v: a }];
            stops.push({ u, v });
          }
        }
      }
      if (stops === null) {
        if (a !== b) {
          const sub: CurveSegment2 = s.kind === 'line' ? { ...s, a: P[a], b: P[b] } : s.kind === 'arc' ? { ...s } : s.nurbs ? { ...s } : noCurves();
          const pcRes = piece(sub, a, b);
          out.push({ piece: pcRes.piece, forward: pcRes.forward, tag: s.tag });
        }
      } else {
        stops.sort((x, y) => x.u - y.u);
        stops.push({ u: 1, v: b });
        for (let k = 0; k + 1 < stops.length; k++) {
          const s0 = stops[k], s1 = stops[k + 1]; if (s0.v === s1.v) continue;
          const sub: CurveSegment2 = s.kind === 'line'
            ? { ...s, a: P[s0.v], b: P[s1.v] }
            : s.kind === 'arc'
              ? { ...s, t0: s.t0 + s.sweep * s0.u, sweep: s.sweep * (s1.u - s0.u) }
              : s.nurbs
                ? { ...s, t0: s.t0 + (s.t1 - s.t0) * s0.u, t1: s.t0 + (s.t1 - s.t0) * s1.u }
                : noCurves();
          const pcRes = piece(sub, s0.v, s1.v);
          out.push({ piece: pcRes.piece, forward: pcRes.forward, tag: s.tag });
        }
      }
    }
    return out;
  };
  const curveCache = new Map<number, Curve>();
  const levelCount = levels.length;
  const cachedCurveAt = (k: number, level: number): Curve => {
    const ck = k * levelCount + level;
    let c = curveCache.get(ck);
    if (!c) {
      const pc = pieces[k];
      c = segmentCurve(profileSegment(pc.seg, P[pc.lo], P[pc.hi]), levels[level], 'c');
      curveCache.set(ck, c);
    }
    return c;
  };
  const cloneCurve = (c: Curve, cid: string): Curve => ({
    kind: 'curve',
    id: cid,
    degree: c.degree,
    knots: c.knots.slice(),
    controlPoints: c.controlPoints.map((q): Point => [q[0], q[1], q[2]]),
    weights: c.weights.slice(),
  });
  const curveOf = (k: number, z: number, cid: string) => { const pc = pieces[k]; return segmentCurve(profileSegment(pc.seg, P[pc.lo], P[pc.hi]), z, cid); };

  // 3. Faces.
  const faces: FaceDraft[] = [], pc = (a: Point, b: Point) => lineCurve('pcurve', a, b);
  const hKey = (k: number, level: number) => `h${k}_${level}`, vtx = (p: number, level: number) => `${p}_${level}`;
  const hUse = (k: number, forward: boolean, level: number, face: number, tag: Tag, pcurve: Curve): Use => {
    const s = vtx(pieces[k].lo, level), e = vtx(pieces[k].hi, level);
    return { key: hKey(k, level), sense: forward ? 'forward' : 'reversed', pcurve, face, tag, start: forward ? s : e, end: forward ? e : s };
  };
  // Walls: one cell per piece per slab; cells of one piece and side in adjacent slabs form one face.
  const struts = new Map<string, { p: number; lo: number; hi: number }>();
  const cells = new Map<string, { si: number; k: number; forward: boolean; sStart: string; sEnd: string; pStart: number; pEnd: number; cell: string; tag?: string }[]>();
  slabs.forEach((slab, si) => {
    const iLo = levels.indexOf(slab.z0), iHi = levels.indexOf(slab.z1);
    slab.regions.forEach((region, ri) => [region.outer, ...region.holes].forEach((ring, gi) => {
      const parts = split(ring), n = parts.length;
      const startOf = (j: number) => parts[j % n].forward ? pieces[parts[j % n].piece].lo : pieces[parts[j % n].piece].hi;
      const strut = (j: number) => { const key = `s${si}_${ri}_${gi}_${j % n}`; struts.set(key, { p: startOf(j), lo: iLo, hi: iHi }); return key; };
      parts.forEach(({ piece: k, forward, tag }, j) => {
        const list = cells.get(k + ':' + forward) ?? [];
        list.push({ si, k, forward, sStart: strut(j), sEnd: strut(j + 1), pStart: startOf(j), pEnd: startOf(j + 1), cell: `${si}_${ri}_${gi}_${j}`, tag });
        cells.set(k + ':' + forward, list);
      });
    }));
  });
  for (const list of cells.values()) {
    list.sort((a, b) => a.si - b.si);
    const runs: (typeof list)[] = [];
    for (const c of list) { const last = runs[runs.length - 1]; if (last && last[last.length - 1].si === c.si - 1 && slabs[c.si - 1].z1 === slabs[c.si].z0) last.push(c); else runs.push([c]); }
    for (const run of runs) {
      const { k, forward } = run[0], za = slabs[run[0].si].z0, zb = slabs[run[run.length - 1].si].z1, iLo = levels.indexOf(za), iHi = levels.indexOf(zb);
      const f = faces.length, uEnd = forward ? 1 : 0, uStart = 1 - uEnd, fid = `${id}_w${run[0].cell}`, mid = segAt(pieces[k].seg, 0.5);
      const strutUse = (key: string, up: boolean, u: number): Use => { const st = struts.get(key)!, lo = vtx(st.p, st.lo), hi = vtx(st.p, st.hi); return { key, sense: up ? 'forward' : 'reversed', pcurve: null, u, face: f, tag: 'strut', start: up ? lo : hi, end: up ? hi : lo }; };
      const loop: Use[] = [
        hUse(k, forward, iLo, f, 'upperWall', pc([0, 0, 0], [1, 0, 0])),
        ...run.map(c => strutUse(c.sEnd, true, uEnd)),
        hUse(k, !forward, iHi, f, 'lowerWall', pc([0, 1, 0], [1, 1, 0])),
        ...[...run].reverse().map(c => strutUse(c.sStart, false, uStart)),
      ];
      const wallSurface = extrudedSurface(curveOf(k, za, fid), za, zb, fid);
      const wallSense = forward ? 'forward' as const : 'reversed' as const;
      const seg = pieces[k].seg;
      const wallAnalytic = seg.kind === 'line'
        ? planeDescriptorFromBilinear(wallSurface, wallSense)
        : seg.kind === 'arc'
          ? analyticCylinder([seg.c[0], seg.c[1], za], [0, 0, 1], seg.r, (seg.sweep > 0) === forward ? 1 : -1)
          : undefined;
      faces.push({ id: fid, surface: wallSurface, sense: wallSense, ...(wallAnalytic ? { analytic: wallAnalytic } : {}), loops: [{ kind: 'outer', uses: loop }], volume: 0, wall: { za, zb },
        base: run[0].tag ?? `${id}.wall`, key: [mid[0], mid[1], (za + zb) / 2] });
    }
  }
  const capsByZ = new Map<number, NonNullable<PrismaticSolid['caps']>[number][]>();
  for (const cp of solid.caps ?? []) {
    let list = capsByZ.get(cp.z);
    if (!list) capsByZ.set(cp.z, list = []);
    list.push(cp);
  }
  caps.forEach((c, level) => {
    const z = levels[level], capsAtZ = capsByZ.get(z);
    for (const [up, regions] of [[true, c.up], [false, c.down]] as const) regions.forEach((region, n) => {
      const f = faces.length, fid = `${id}_${up ? 'u' : 'd'}${level}_${n}`;
      const rings = [region.outer, ...region.holes].map(r => { const parts = split(r); return up ? parts : [...parts].reverse().map(x => ({ piece: x.piece, forward: !x.forward })); });
      // Bounds from the control points (each curve lies in their hull), so pcurves stay in [0, 1]².
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const ring of rings) for (const { piece: k } of ring) for (const q of cachedCurveAt(k, level).controlPoints) { if (q[0] < x0) x0 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[0] > x1) x1 = q[0]; if (q[1] > y1) y1 = q[1]; }
      const uv = (q: Point): Point => up ? [(q[0] - x0) / (x1 - x0), (q[1] - y0) / (y1 - y0), 0] : [(q[1] - y0) / (y1 - y0), (q[0] - x0) / (x1 - x0), 0];
      const loops = rings.map((ring, g) => ({ kind: (g === 0 ? 'outer' : 'inner') as 'outer' | 'inner', uses: ring.map(({ piece: k, forward }) => {
        const e = cachedCurveAt(k, level);
        return hUse(k, forward, level, f, up ? 'upFace' : 'downFace', {
          kind: 'curve',
          id: 'pcurve',
          degree: e.degree,
          knots: e.knots.slice(),
          controlPoints: e.controlPoints.map(uv),
          weights: e.weights.slice(),
        });
      }) }));
      // Naming uses the authored stored height, not geometric proximity to another cap.
      const q = interiorPoint(region), source = capsAtZ?.find(cp => cp.regions.some(r => inRegion(q, r)));
      faces.push({ id: fid, surface: capSurface({ min: [x0, y0], max: [x1, y1] }, z, fid, up), sense: 'forward', analytic: analyticPlane([x0, y0, z], [0, 0, up ? 1 : -1], up ? [1, 0, 0] : [0, 1, 0], up ? [0, 1, 0] : [1, 0, 0]), loops, volume: (up ? 1 : -1) * regionArea(region) * z, cap: { region, z },
        base: source?.tag ?? `${id}.${up ? 'top' : 'bottom'}`, key: [q[0], q[1], z] });
    });
  });

  // 4a. Edges: two uses each; a horizontal line where two solids touch (four uses) becomes two wedges.
  const uses = faces.flatMap(f => f.loops.flatMap(l => l.uses)), byKey = new Map<string, Use[]>();
  for (const u of uses) { let list = byKey.get(u.key); if (!list) byKey.set(u.key, list = []); list.push(u); }
  for (const [key, list] of byKey) {
    if (list.length === 4) {
      const tags = new Set(list.map(u => u.tag));
      if (tags.size !== 4) throw new BrepError('TOPOLOGY', `edge ${key} has four uses that are not two wedges`);
      for (const u of list) u.key = key + (u.tag === 'lowerWall' || u.tag === 'upFace' ? 'a' : 'b');
    } else if (list.length !== 2) throw new BrepError('TOPOLOGY', `edge ${key} has ${list.length} uses`);
  }
  const edgeUses = new Map<string, Use[]>();
  for (const u of uses) { let list = edgeUses.get(u.key); if (!list) edgeUses.set(u.key, list = []); list.push(u); }
  for (const [key, list] of edgeUses) if (list.length !== 2 || list[0].sense === list[1].sense) throw new BrepError('TOPOLOGY', `edge ${key} is not used once in each direction`);

  // 4b. Vertices: one per disc of faces around a point (edges consecutive in a loop share a disc).
  const parent = new Map<string, string>(), find = (x: string): string => { let r = x; while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!; parent.set(x, r); return r; };
  const at = (v: string, e: string) => v + '|' + e, unite = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const f of faces) for (const l of f.loops) l.uses.forEach((u, k) => { const n = l.uses[(k + 1) % l.uses.length]; unite(at(u.end, u.key), at(n.start, n.key)); });
  const discEdges = new Map<string, Set<string>>();
  for (const u of uses) {
    u.startRoot = find(at(u.start, u.key)); u.endRoot = find(at(u.end, u.key));
    for (const r of [u.startRoot, u.endRoot]) discEdges.set(r, (discEdges.get(r) ?? new Set()).add(u.key));
  }
  // 4c. Vertical edges meeting only each other (both walls continue past the level) become one edge.
  const sroot = new Map<string, string>(), sfind = (x: string): string => { let r = x; while (sroot.has(r) && sroot.get(r) !== r) r = sroot.get(r)!; return r; };
  for (const keys of discEdges.values()) {
    const [a, b] = [...keys];
    if (keys.size !== 2 || !a.startsWith('s') || !b.startsWith('s')) continue;
    const ra = sfind(a), rb = sfind(b); if (ra === rb) continue;
    sroot.set(ra, rb); const A = struts.get(ra)!, B = struts.get(rb)!; struts.set(rb, { p: B.p, lo: Math.min(A.lo, B.lo), hi: Math.max(A.hi, B.hi) });
  }
  for (const f of faces) for (const l of f.loops) {
    const out: Use[] = [];
    for (const u of l.uses) {
      const key = u.key.startsWith('s') ? sfind(u.key) : u.key, prev = out[out.length - 1];
      if (prev && prev.key === key && key.startsWith('s')) { prev.end = u.end; prev.endRoot = u.endRoot; continue; }
      out.push({ ...u, key });
    }
    l.uses = out;
  }
  for (const f of faces) for (const l of f.loops) for (const u of l.uses) if (u.tag === 'strut') {
    const st = struts.get(u.key)!, w = f.wall!, v = (level: number) => (levels[level] - w.za) / (w.zb - w.za);
    u.pcurve = pc([u.u!, v(st.lo), 0], [u.u!, v(st.hi), 0]);
  }
  const finalUses = new Map<string, Use[]>();
  for (let fi = 0; fi < faces.length; fi++) {
    const fLoops = faces[fi].loops;
    for (let li = 0; li < fLoops.length; li++) {
      const fUses = fLoops[li].uses;
      for (let ui = 0; ui < fUses.length; ui++) {
        const u = fUses[ui];
        let list = finalUses.get(u.key);
        if (!list) finalUses.set(u.key, list = []);
        list.push(u);
      }
    }
  }
  const vertexIds = new Map<string, string>(), vertices: { id: string; point: Point }[] = [];
  const vertexOf = (v: string, root: string) => {
    let vid = vertexIds.get(root);
    if (!vid) { vid = `${id}_v${vertices.length}`; vertexIds.set(root, vid); const [p, level] = v.split('_').map(Number); vertices.push({ id: vid, point: [P[p][0], P[p][1], levels[level]] }); }
    return vid;
  };
  nameFaces(faces);
  const edgeIds = new Map<string, string>(), edges: { id: string; curve: Curve; vertices: [string, string]; name?: string }[] = [];
  const authoredCircle = authoredPrismaticCircles.get(solid);
  const authoredEdges = authoredCircle ? new Map<string, number>() : undefined;
  const edgeBase = (list: Use[]) => {
    if (list.length === 2) {
      const n0 = faces[list[0].face].name!, n1 = faces[list[1].face].name!;
      return n0 === n1 ? n0 : n0 < n1 ? `${n0}|${n1}` : `${n1}|${n0}`;
    }
    return [...new Set(list.map(u => faces[u.face].name!))].sort().join('|');
  };
  for (const [key, list] of finalUses) {
    const fwd = list.find(u => u.sense === 'forward')!, eid = `${id}_e${edges.length}`;
    edgeIds.set(key, eid);
    let curve: Curve;
    if (key.startsWith('s')) { const s = struts.get(key)!; curve = lineCurve(eid, [P[s.p][0], P[s.p][1], levels[s.lo]], [P[s.p][0], P[s.p][1], levels[s.hi]]); }
    else {
      const [k, level] = key.slice(1).replace(/[ab]$/, '').split('_').map(Number);
      const cached = curveCache.get(k * levelCount + level);
      curve = cached ? cloneCurve(cached, eid) : curveOf(k, levels[level], eid);
      const segment = pieces[k].seg;
      if (authoredCircle && segment.kind === 'arc' && segment.r === authoredCircle.radius
        && segment.c[0] === authoredCircle.center[0] && segment.c[1] === authoredCircle.center[1]) authoredEdges?.set(eid, segment.r);
    }
    edges.push({ id: eid, curve, vertices: [vertexOf(fwd.start, fwd.startRoot!), vertexOf(fwd.end, fwd.endRoot!)], name: edgeBase(list) });
  }
  nameEdges(edges);
  // (A cap whose boundary passes one point at two vertices: two walls tangent there along a vertical line. Where the
  // solid lies on both sides of the line — two discs touching from outside, a figure eight — its parts touch along it:
  // not a manifold solid, refused. Where it lies on neither — a disc tangent inside a disc, a wall tangent inside a hole
  // — it is the crescent, kept as one body (D195). The commutativity check's 20261024 #51, D275.)
  const extent = P.reduce((m, q) => Math.max(m, Math.abs(q[0]), Math.abs(q[1])), 1), rho = Math.max(1e-4 * extent, 1e3 * tol);
  for (const f of faces) {
    if (!f.cap) continue;
    const at = new Map<number, Set<string>>(), innerHits = new Map<number, number>();
    for (const l of f.loops) for (const u of l.uses) {
      const p = Number(u.start.split('_')[0]), ids = at.get(p) ?? new Set<string>();
      ids.add(vertexOf(u.start, u.startRoot!));
      at.set(p, ids);
      if (l.kind === 'inner') innerHits.set(p, (innerHits.get(p) ?? 0) + 1);
    }
    // Opposite right-angle sectors occupy half the probe circle (D482); two inner holes tangent at one point pinch
    // even when circular curvature leaves < 0.5 solid fraction in the probe circle, while D195 crescent has innerHits=0.
    for (const [p, ids] of at) if (ids.size > 1 && (materialAround(f.cap.region, P[p], rho) >= 0.5 || (innerHits.get(p) ?? 0) >= 2))
      throw new BrepError('GEOMETRY', `the solid touches itself along the vertical line at (${P[p].map(x => +x.toFixed(4))}): two of its walls meet there from outside each other`);
  }

  // 4d. Shells: faces connected through edges. Positive shells are bodies; negative ones are cavities.
  const froot = new Int32Array(faces.length);
  for (let i = 0; i < faces.length; i++) froot[i] = i;
  const ff = (i: number): number => { while (froot[i] !== i) i = froot[i] = froot[froot[i]]; return i; };
  for (const list of finalUses.values()) froot[ff(list[0].face)] = ff(list[1].face);
  const shells = new Map<number, number[]>();
  for (let i = 0; i < faces.length; i++) {
    const r = ff(i);
    let list = shells.get(r);
    if (!list) shells.set(r, list = []);
    list.push(i);
  }
  const groups = [...shells.values()].map(fs => ({ faces: fs, volume: fs.reduce((v, i) => v + faces[i].volume, 0) }));
  const outers = groups.filter(g => g.volume > 0), bodies = outers.map(g => ({ outer: g, cavities: [] as typeof groups }));
  for (const cavity of groups.filter(g => g.volume <= 0)) {
    const cap = faces[cavity.faces.find(i => faces[i].cap)!].cap!, q = interiorPoint(cap.region);
    let best = -1;
    bodies.forEach((b, k) => {
      const crossings = b.outer.faces.filter(i => { const c = faces[i].cap; return c && c.z > cap.z && inRegion(q, c.region); }).length;
      if (crossings % 2 === 1 && (best < 0 || b.outer.volume < bodies[best].outer.volume)) best = k;
    });
    if (best < 0) throw new BrepError('TOPOLOGY', 'a cavity shell lies in no body');
    bodies[best].cavities.push(cavity);
  }
  const faceInput = (i: number): BrepFaceInput => ({ id: faces[i].id, name: faces[i].name, surface: faces[i].surface, sense: faces[i].sense, ...(faces[i].analytic ? { analytic: faces[i].analytic } : {}),
    loops: faces[i].loops.map((l): BrepLoopInput => ({ kind: l.kind, uses: l.uses.map(u => ({ edge: edgeIds.get(u.key)!, sense: u.sense, pcurve: u.pcurve! })) })) });
  const brep = buildBrep({
    source: { family: 'prismatic-solid', id }, vertices, edges,
    bodies: bodies.map((b, k) => ({ id: `${id}_b${k}`, kind: 'solid' as const, shells: [b.outer, ...b.cavities].map((g, s) => ({ id: `${id}_b${k}_s${s}`, faces: g.faces.map(faceInput), closed: true })) })),
    tolerance: Math.max(tol, 1e-9),
  });
  if (authoredEdges?.size) authoredBrepEdgeRadii.set(brep, authoredEdges);
  return brep;
}

const byPosition = (a: Point, b: Point) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
/** Unique names: a base used once is the name; a base used k > 1 times is `base#1` … `base#k` by position. */
function nameFaces(faces: { base: string; key: Point; name?: string }[]): void {
  const groups = new Map<string, typeof faces>();
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    let list = groups.get(f.base);
    if (!list) groups.set(f.base, list = []);
    list.push(f);
  }
  for (const [base, list] of groups) {
    if (list.length === 1) { list[0].name = base; continue; }
    list.sort((a, b) => byPosition(a.key, b.key));
    for (let k = 0; k < list.length; k++) list[k].name = `${base}#${k + 1}`;
  }
}
/** Edge names from their face names; several edges between the same two faces are numbered by midpoint. */
export function nameEdges(edges: { curve: Curve; name?: string }[]): void {
  const groups = new Map<string, typeof edges>();
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i], name = e.name!;
    let list = groups.get(name);
    if (!list) groups.set(name, list = []);
    list.push(e);
  }
  const mid = (c: Curve): Point => { const p = c.controlPoints, a = p[0], b = p[p.length - 1], m = p[Math.floor(p.length / 2)]; return [(a[0] + b[0] + m[0]) / 3, (a[1] + b[1] + m[1]) / 3, (a[2] + b[2] + m[2]) / 3]; };
  for (const [base, list] of groups) {
    if (list.length <= 1) continue;
    list.sort((a, b) => byPosition(mid(a.curve), mid(b.curve)));
    for (let k = 0; k < list.length; k++) list[k].name = `${base}#${k + 1}`;
  }
}

/** The share of 16 points on a circle of radius rho about p that lie in the region. */
function materialAround(region: CurveRegion2, p: XY, rho: number): number {
  let n = 0;
  for (let k = 0; k < 16; k++) { const a = (k + 0.5) * Math.PI / 8; if (inRegion([p[0] + rho * Math.cos(a), p[1] + rho * Math.sin(a)], region)) n++; }
  return n / 16;
}

function interiorPoint(region: CurveRegion2): XY {
  const p = regionInteriorPoint(region);
  if (!p) throw new BrepError('GEOMETRY', 'a region has no interior');
  return p;
}
