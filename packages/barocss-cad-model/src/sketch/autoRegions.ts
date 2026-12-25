// Trim-free Multi-Region Auto-Profile Detection & Source Boundary Identity (#2173 Part 2, #3513).
//
// Builds an exact 2D planar curve arrangement over all non-construction sketch entities (closed shapes,
// open dividing lines/arcs, and quadratic/cubic Bézier curves) without requiring manual Trim:
// - Splits all pairwise intersections (line-line, line-arc, arc-arc, bezier-line, bezier-arc, bezier-bezier)
//   while carrying each originating sketch side ID (`e1`, `e2`, ...) onto every split boundary piece.
// - Prunes dangling open spurs automatically.
// - Assigns each minimal enclosed elementary face a persistent source-boundary identity (`reg[e1,e2,...]`),
//   exact Green's theorem area/centroid, interior pick point, and `LoopSegment[]` + `sideTags`.
// - Supports selecting any subset of elementary regions (uniting adjacent regions via exact 2D Boolean
//   union so internal dividing lines dissolve cleanly while outer walls retain source boundary tags).
import {
  extractMinimalCurveRegions,
  locateInRegion,
  mergeCurveRegions,
  regionInteriorPoint,
  regionMoments,
  restrictNurbs2Interval,
  reverseNurbs2,
  segAt,
  segEnd,
  segStart,
  type CurveRegion2,
  type CurveSegment2,
  type NurbsCurve2,
} from '@barocss/cad';
import type { LoopSegment as DocLoopSegment, SketchNode } from '../doc/types';
import { bezierError, bezierPoint, wellFormedBezierSegment } from './bezier';
import { withIds } from './entityIds';
import { derivedPatternCircles } from './linearPattern';
import { arcOf, slotSegments, type LoopSegment, type P2 } from './profile';
import type { SketchShape } from './types';

export interface DetectedSketchRegion {
  /** Persistent region ID derived from sorted unique source boundary entity IDs (e.g. `reg[e1,e2,e3,e5]`). */
  readonly id: string;
  /** Sorted unique originating sketch entity/side IDs bounding this elementary region. */
  readonly sourceEntityIds: readonly string[];
  /** Exact enclosed area in mm² (Green's theorem, minus any holes). */
  readonly area: number;
  /** Exact area centroid in sketch-plane mm coordinates. */
  readonly centroid: P2;
  /** Point strictly inside the region (for hit-testing, labels, and region picks). */
  readonly interiorPoint: P2;
  /** Closed CCW outer boundary loop ready for extrusion/revolve/loft. */
  readonly outer: LoopSegment[];
  /** Per-segment source tags aligned 1-to-1 with `outer`. */
  readonly outerSideTags: readonly string[];
  /** Closed CW interior hole loops, if any. */
  readonly holes: LoopSegment[][];
  /** Per-hole source tags aligned 1-to-1 with `holes`. */
  readonly holeSideTags: readonly (readonly string[])[];
  /** Exact kernel 2D curve region (for curve-accurate hit-testing & multi-region union). */
  readonly curveRegion: CurveRegion2;
}

export interface AutoRegionProfileResult {
  readonly node: SketchNode;
  readonly regions: readonly DetectedSketchRegion[];
  readonly selectedIds: readonly string[];
}

interface AutoRegDraftRegion {
  readonly baseId: string;
  readonly sourceEntityIds: readonly string[];
  readonly area: number;
  readonly centroid: P2;
  readonly interiorPoint: P2;
  readonly curveRegion: CurveRegion2;
}

/**
 * Converts a 2D quadratic (3 poles) or cubic (4 poles) Bézier curve into an exact tagged
 * kernel `CurveSegment2` backed by a polynomial `NurbsCurve2` so curved-arrangement uses
 * exact analytic derivatives for intersection refinement and Green's theorem moments (#3513).
 */
export function bezierPolesToCurveSegment(
  poles: readonly P2[],
  tag?: string,
): CurveSegment2 | null {
  if (bezierError(poles) !== null) return null;
  const degree = poles.length - 1;
  const controlPoints: readonly (readonly [number, number])[] = poles.map(p => [p[0], p[1]] as const);
  const knots: number[] = [];
  for (let i = 0; i <= degree; i++) knots.push(0);
  for (let i = 0; i <= degree; i++) knots.push(1);
  const weights: number[] = poles.map(() => 1);
  const nurbs: NurbsCurve2 = { degree, knots, controlPoints, weights };
  const evalFn = (t: number): [number, number] => bezierPoint(poles, t);
  return {
    kind: 'curve',
    f: evalFn,
    t0: 0,
    t1: 1,
    nurbs,
    ...(tag ? { tag } : {}),
  };
}

function autoReg_uniqueTag(base: string, usedTags: Set<string>): string {
  let unique = base;
  if (usedTags.has(unique)) {
    let suffix = 1;
    while (usedTags.has(`${base}_${suffix}`)) suffix++;
    unique = `${base}_${suffix}`;
  }
  usedTags.add(unique);
  return unique;
}

function isFiniteP2(p: readonly number[] | undefined): p is P2 {
  return Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

function addCircleSegments(out: CurveSegment2[], c: P2, r: number, tag: string | undefined): void {
  if (!isFiniteP2(c) || !Number.isFinite(r) || !(r > 1e-9)) return;
  out.push({ kind: 'arc', c: [c[0], c[1]], r, t0: 0, sweep: Math.PI, ...(tag ? { tag } : {}) });
  out.push({ kind: 'arc', c: [c[0], c[1]], r, t0: Math.PI, sweep: Math.PI, ...(tag ? { tag } : {}) });
}

/**
 * Converts all non-construction sketch shapes (closed profiles, open dividing lines/arcs/polylines,
 * and quadratic/cubic Bézier curves) into tagged kernel `CurveSegment2[]`, preserving every side's
 * stable `e<k>` ID.
 */
export function sketchShapesToCurveSegments(
  all: readonly SketchShape[],
): CurveSegment2[] {
  const tagged = withIds(all).filter(s => !s.construction && s.kind !== 'text' && s.kind !== 'equation-curve');
  const out: CurveSegment2[] = [];

  for (const s of tagged) {
    if (s.kind === 'bezier') {
      const seg = bezierPolesToCurveSegment(s.poles, s.ids?.[0]);
      if (seg) out.push(seg);
      continue;
    }

    if (s.kind === 'rectangle') {
      if (!isFiniteP2(s.a) || !isFiniteP2(s.b)) continue;
      const x0 = Math.min(s.a[0], s.b[0]), x1 = Math.max(s.a[0], s.b[0]);
      const y0 = Math.min(s.a[1], s.b[1]), y1 = Math.max(s.a[1], s.b[1]);
      if (!Number.isFinite(x1 - x0) || !Number.isFinite(y1 - y0) || !(x1 - x0 > 1e-9) || !(y1 - y0 > 1e-9)) continue;
      // Match rectangle corners order (`a -> (b.x, a.y) -> b -> (a.x, b.y)`) so `s.ids[0..3]` align cleanly.
      const corners: P2[] = [s.a, [s.b[0], s.a[1]], s.b, [s.a[0], s.b[1]]];
      for (let i = 0; i < 4; i++) {
        const a = corners[i], b = corners[(i + 1) % 4];
        if (!(Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-9)) continue;
        out.push({ kind: 'line', a: [a[0], a[1]], b: [b[0], b[1]], ...(s.ids?.[i] ? { tag: s.ids[i] } : {}) });
      }
      continue;
    }

    if (s.kind === 'circle') {
      addCircleSegments(out, s.c, s.r, s.ids?.[0]);
      continue;
    }

    if (s.kind === 'slot') {
      if (!isFiniteP2(s.a) || !isFiniteP2(s.b) || !Number.isFinite(s.r) || !(s.r > 1e-9)) continue;
      const len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
      if (!Number.isFinite(len) || !(len > 1e-9)) continue;
      const segs = slotSegments(s.a, s.b, s.r);
      for (let i = 0; i < segs.length; i++) {
        const cur = segs[i], next = segs[(i + 1) % segs.length];
        const tag = s.ids?.[i];
        if (cur.kind === 'line') {
          if (!isFiniteP2(cur.start) || !isFiniteP2(next.start)) continue;
          out.push({ kind: 'line', a: [cur.start[0], cur.start[1]], b: [next.start[0], next.start[1]], ...(tag ? { tag } : {}) });
        } else if (cur.kind === 'arc') {
          if (!isFiniteP2(cur.start) || !isFiniteP2(cur.center)) continue;
          const r = Math.hypot(cur.start[0] - cur.center[0], cur.start[1] - cur.center[1]);
          if (!Number.isFinite(r) || !(r > 1e-9)) continue;
          const t0 = Math.atan2(cur.start[1] - cur.center[1], cur.start[0] - cur.center[0]);
          const sweep = cur.direction === 'ccw' ? Math.PI : -Math.PI;
          out.push({ kind: 'arc', c: [cur.center[0], cur.center[1]], r, t0, sweep, ...(tag ? { tag } : {}) });
        }
      }
      continue;
    }

    if (s.kind === 'polygon') {
      const pts = s.points;
      if (!pts.length) continue;
      const segCount = s.closed ? pts.length : Math.max(0, pts.length - 1);
      // Validate the entire polygon operand upfront so non-finite vertices, Bézier control points,
      // or arc bulges never silently degrade into straight-line fallbacks (#5352).
      let validPolygon = pts.every(isFiniteP2);
      if (validPolygon) {
        for (let i = 0; i < segCount; i++) {
          const bez = s.beziers?.[i];
          if (bez !== undefined && bez !== null && !wellFormedBezierSegment(bez)) {
            validPolygon = false;
            break;
          }
          const rawBulge = s.bulges?.[i];
          if (rawBulge !== undefined && !Number.isFinite(rawBulge)) {
            validPolygon = false;
            break;
          }
        }
      }
      if (!validPolygon) continue;

      for (let i = 0; i < segCount; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const tag = s.ids?.[i];
        const bez = s.beziers?.[i];
        if (bez) {
          if (!wellFormedBezierSegment(bez)) continue;
          const seg = bezierPolesToCurveSegment([a, bez.cp1, bez.cp2, b], tag);
          if (seg) out.push(seg);
          continue;
        }
        const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (!Number.isFinite(chord) || chord <= 1e-9) continue;
        const bulge = s.bulges?.[i] ?? 0;
        if (!Number.isFinite(bulge)) continue;
        if (Math.abs(bulge) <= 1e-12) {
          out.push({ kind: 'line', a: [a[0], a[1]], b: [b[0], b[1]], ...(tag ? { tag } : {}) });
        } else {
          try {
            const arc = arcOf(a, b, bulge);
            if (Number.isFinite(arc.radius) && arc.radius > 1e-9 && Math.abs(arc.sweep) > 1e-12) {
              out.push({ kind: 'arc', c: [arc.center[0], arc.center[1]], r: arc.radius, t0: arc.start, sweep: arc.sweep, ...(tag ? { tag } : {}) });
            } else {
              out.push({ kind: 'line', a: [a[0], a[1]], b: [b[0], b[1]], ...(tag ? { tag } : {}) });
            }
          } catch {
            // Skip overflow/degenerate arc without poisoning sibling regions.
          }
        }
      }
      if (s.closed) {
        (s.circles ?? []).forEach((c, idx) => addCircleSegments(out, c.c, c.r, s.circleIds?.[idx]));
        for (const dc of derivedPatternCircles(s)) addCircleSegments(out, dc.c, dc.r, dc.sideId);
      }
    }
  }

  return out;
}

function curveRingToLoopSegments(
  ring: readonly CurveSegment2[],
  usedTags: Set<string>,
  fallbackPrefix: string,
): { readonly segments: LoopSegment[]; readonly tags: string[] } {
  const segments: LoopSegment[] = [];
  const tags: string[] = [];
  for (let i = 0; i < ring.length; i++) {
    const seg = ring[i];
    const base = seg.tag || `${fallbackPrefix}_${i}`;
    if (seg.kind === 'line') {
      segments.push({ kind: 'line', start: [seg.a[0], seg.a[1]] });
      tags.push(autoReg_uniqueTag(base, usedTags));
    } else if (seg.kind === 'arc') {
      const sx = seg.c[0] + seg.r * Math.cos(seg.t0);
      const sy = seg.c[1] + seg.r * Math.sin(seg.t0);
      segments.push({
        kind: 'arc',
        start: [sx, sy],
        center: [seg.c[0], seg.c[1]],
        direction: seg.sweep >= 0 ? 'ccw' : 'cw',
      });
      tags.push(autoReg_uniqueTag(base, usedTags));
    } else {
      // Preserve exact NURBS/Bézier curves as 1 single smooth NURBS loop segment (never chop into faceted chords!).
      if (seg.nurbs) {
        const forward = seg.t1 >= seg.t0;
        const uLo = forward ? seg.t0 : seg.t1;
        const uHi = forward ? seg.t1 : seg.t0;
        const chunks = restrictNurbs2Interval(seg.nurbs, uLo, uHi, 16);
        const ordered = forward ? chunks : [...chunks].reverse().map(c => reverseNurbs2(c));
        if (ordered.length > 0 && ordered.every(c => c.controlPoints.length <= 16 && c.degree >= 1 && c.degree <= 5)) {
          const sPt = segStart(seg);
          const ePt = segEnd(seg);
          for (let ci = 0; ci < ordered.length; ci++) {
            const c = ordered[ci];
            const isFirst = ci === 0;
            const isLast = ci === ordered.length - 1;
            const cps: P2[] = c.controlPoints.map((p, k) =>
              isFirst && k === 0
                ? [sPt[0], sPt[1]]
                : isLast && k === c.controlPoints.length - 1
                  ? [ePt[0], ePt[1]]
                  : [p[0], p[1]],
            );
            segments.push({
              kind: 'nurbs',
              start: [cps[0][0], cps[0][1]],
              degree: c.degree,
              knots: [...c.knots],
              controlPoints: cps,
              weights: [...(c.weights ?? cps.map(() => 1))],
            });
            tags.push(autoReg_uniqueTag(base, usedTags));
          }
          continue;
        }
      }
      // Fallback only for non-NURBS opaque parametric callbacks: sample chord-accurate pieces.
      const steps = 16;
      for (let k = 0; k < steps; k++) {
        const p = segAt(seg, k / steps);
        segments.push({ kind: 'line', start: [p[0], p[1]] });
        tags.push(autoReg_uniqueTag(base, usedTags));
      }
    }
  }
  return { segments, tags };
}

function sourceBoundaryIdsOfRegion(region: CurveRegion2): string[] {
  const ids = new Set<string>();
  for (const s of region.outer) if (s.tag) ids.add(s.tag);
  for (const h of region.holes) for (const s of h) if (s.tag) ids.add(s.tag);
  return [...ids].sort();
}

/**
 * Packages raw kernel `CurveRegion2[]` into deterministically ordered, persistently identified
 * `DetectedSketchRegion[]` with exact Green's theorem moments and `LoopSegment[]`.
 */
export function buildDetectedRegionsFromCurveRegions(
  rawRegions: readonly CurveRegion2[],
): readonly DetectedSketchRegion[] {
  if (rawRegions.length === 0) return [];

  const drafts: AutoRegDraftRegion[] = [];
  for (let i = 0; i < rawRegions.length; i++) {
    const cr = rawRegions[i];
    const m = regionMoments(cr);
    const area = m[0];
    if (!(area > 1e-8) || !Number.isFinite(area)) continue;
    const centroid: P2 = [m[1] / area, m[2] / area];
    const interior = regionInteriorPoint(cr);
    const interiorPoint: P2 = interior ? [interior[0], interior[1]] : centroid;
    const sourceEntityIds = sourceBoundaryIdsOfRegion(cr);
    const baseId = sourceEntityIds.length > 0 ? `reg[${sourceEntityIds.join(',')}]` : `reg[${i}]`;
    drafts.push({ baseId, sourceEntityIds, area, centroid, interiorPoint, curveRegion: cr });
  }

  // Group by baseId to deterministically disambiguate ties (e.g. a chord splitting a circle into 2 halves).
  const byBase = new Map<string, AutoRegDraftRegion[]>();
  for (const d of drafts) {
    let list = byBase.get(d.baseId);
    if (!list) { list = []; byBase.set(d.baseId, list); }
    list.push(d);
  }
  const idOfDraft = new Map<AutoRegDraftRegion, string>();
  for (const [baseId, group] of byBase) {
    if (group.length === 1) {
      idOfDraft.set(group[0], baseId);
    } else {
      group.sort((a, b) => a.centroid[0] - b.centroid[0] || a.centroid[1] - b.centroid[1] || b.area - a.area);
      group.forEach((d, idx) => idOfDraft.set(d, `${baseId}#${idx + 1}`));
    }
  }

  // Sort regions deterministically (largest area first, then centroid x/y, then persistent id).
  drafts.sort((a, b) => {
    const da = b.area - a.area;
    if (Math.abs(da) > 1e-6) return da;
    const dx = a.centroid[0] - b.centroid[0];
    if (Math.abs(dx) > 1e-6) return dx;
    const dy = a.centroid[1] - b.centroid[1];
    if (Math.abs(dy) > 1e-6) return dy;
    return (idOfDraft.get(a) ?? '').localeCompare(idOfDraft.get(b) ?? '');
  });

  return drafts.map((d, idx) => {
    const used = new Set<string>();
    const outerBuilt = curveRingToLoopSegments(d.curveRegion.outer, used, `r${idx}`);
    const holes: LoopSegment[][] = [];
    const holeSideTags: string[][] = [];
    d.curveRegion.holes.forEach((h, hi) => {
      const built = curveRingToLoopSegments(h, used, `r${idx}h${hi}`);
      holes.push(built.segments);
      holeSideTags.push(built.tags);
    });
    return {
      id: idOfDraft.get(d)!,
      sourceEntityIds: d.sourceEntityIds,
      area: d.area,
      centroid: d.centroid,
      interiorPoint: d.interiorPoint,
      outer: outerBuilt.segments,
      outerSideTags: outerBuilt.tags,
      holes,
      holeSideTags,
      curveRegion: d.curveRegion,
    };
  });
}

/**
 * Builds a canonical, side-tagged `SketchNode` from one or more kernel `CurveRegion2` faces.
 */
export function curveRegionsToSketchNode(
  regions: readonly CurveRegion2[],
): SketchNode | null {
  if (regions.length === 0) return null;
  const ordered = [...regions].sort((a, b) => regionMoments(b)[0] - regionMoments(a)[0]);
  const usedTags = new Set<string>();
  const built = ordered.map((cr, idx) => {
    const outer = curveRingToLoopSegments(cr.outer, usedTags, `m${idx}`);
    const holes = cr.holes.map((h, hi) => curveRingToLoopSegments(h, usedTags, `m${idx}h${hi}`));
    return { outer, holes };
  });

  const [main, ...rest] = built;
  const regionsLoops: DocLoopSegment[][] = rest.map(r => r.outer.segments as DocLoopSegment[]);
  const regionsTags: string[][] = rest.map(r => r.outer.tags);
  const holesLoops: DocLoopSegment[][] = [];
  const holesTags: string[][] = [];
  for (const item of built) {
    for (const h of item.holes) {
      holesLoops.push(h.segments as DocLoopSegment[]);
      holesTags.push(h.tags);
    }
  }

  return {
    kind: 'sketch',
    profile: 'loop',
    segments: main.outer.segments as DocLoopSegment[],
    ...(regionsLoops.length > 0 ? { regions: regionsLoops } : {}),
    ...(holesLoops.length > 0 ? { holes: holesLoops } : {}),
    sideTags: {
      outer: main.outer.tags,
      ...(regionsTags.length > 0 ? { regions: regionsTags } : {}),
      ...(holesTags.length > 0 ? { holes: holesTags } : {}),
    },
  };
}

/**
 * Automatically detects all minimal enclosed regions from raw tagged `CurveSegment2[]`
 * (lines, arcs, and quadratic/cubic Bézier curves) without requiring manual Trim (#3513).
 */
export function detectCurveRegions(
  segments: readonly CurveSegment2[],
  tolerance?: number,
): readonly DetectedSketchRegion[] {
  if (segments.length === 0) return [];
  const rawRegions = extractMinimalCurveRegions(segments, tolerance);
  return buildDetectedRegionsFromCurveRegions(rawRegions);
}

/**
 * Automatically detects all minimal enclosed regions formed by arbitrary overlapping shapes and
 * dividing lines/arcs/Béziers in a sketch — without requiring manual Trim (#2173 Part 2, #3513).
 */
export function detectSketchRegions(
  shapes: readonly SketchShape[],
  tolerance?: number,
): readonly DetectedSketchRegion[] {
  const segments = sketchShapesToCurveSegments(shapes);
  return detectCurveRegions(segments, tolerance);
}

/**
 * Exact curve-aware hit-test returning the smallest detected enclosed region containing `point`,
 * or `null` if `point` lies outside all enclosed regions.
 */
export function pickSketchRegionAt(
  regions: readonly DetectedSketchRegion[],
  point: P2,
  tolerance = 1e-5,
): DetectedSketchRegion | null {
  let best: DetectedSketchRegion | null = null;
  for (const r of regions) {
    if (locateInRegion(point, r.curveRegion, tolerance) === 'in') {
      if (!best || r.area < best.area) best = r;
    }
  }
  return best;
}

/**
 * Builds a valid, side-tagged `SketchNode` from all or a selected subset of auto-detected enclosed
 * regions, fusing adjacent selected regions via exact 2D Boolean union while preserving originating
 * sketch entity IDs in `sideTags` (#2173 Part 2).
 */
export function profileOfRegions(
  shapes: readonly SketchShape[],
  selectedRegionIds?: readonly string[],
  tolerance?: number,
): AutoRegionProfileResult | { readonly error: string } {
  const detected = detectSketchRegions(shapes, tolerance);
  if (detected.length === 0) {
    return { error: 'No enclosed sketch regions detected. Close at least one loop with lines, arcs, rectangles, circles, slots, or Béziers.' };
  }

  let chosen: readonly DetectedSketchRegion[];
  if (selectedRegionIds && selectedRegionIds.length > 0) {
    const wanted = new Set(selectedRegionIds);
    chosen = detected.filter(r => wanted.has(r.id));
    if (chosen.length === 0) {
      return { error: 'None of the selected sketch regions exist in the current sketch.' };
    }
  } else {
    chosen = detected;
  }

  const merged = mergeCurveRegions(chosen.map(r => r.curveRegion), tolerance);
  const node = curveRegionsToSketchNode(merged);
  if (!node) {
    return { error: 'Selected sketch regions produced an empty profile.' };
  }

  return {
    node,
    regions: detected,
    selectedIds: chosen.map(r => r.id),
  };
}
