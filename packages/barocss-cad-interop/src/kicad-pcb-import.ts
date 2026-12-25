/**
 * Clean-room KiCad `.kicad_pcb` geometry builder:
 * - Parses board outline (`Edge.Cuts`) + `general.thickness` into strict B-rep solid(s)
 * - Resolves internal cutouts, selective drill holes (`thru_hole`, `np_thru_hole`, optional `via`),
 *   and castellated edge half-holes without breaking `checkBrep(..., { strict: true })`
 * - Builds outer & inner copper (`F.Cu`, `In1.Cu`..`In30.Cu`, `B.Cu`), solder mask, silkscreen
 *   (including `${VAR}` text variable expansion), courtyard, and fab stackup overlays
 * - Resolves embedded or companion 3D component STEP / VRML models + parametric package bodies
 */

import { checkBrep, type Brep, type BrepCheckReport } from '@barocss/cad';
import { transformBrep, type BrepAffine } from '@barocss/cad';
import {
  booleanCurveRegions,
  pointInPolygon,
  ringArea,
  sampleRing,
  segAt,
  segEnd,
  segStart,
  type CurveRegion2,
  type CurveSegment2,
  type XY,
} from '@barocss/cad';
import { tessellateBrep, type BrepMesh } from '@barocss/cad';
import { triangulatePolygon } from '@barocss/cad';
import type { ProfileSegmentInput } from '@barocss/cad';
import type { SideTags } from '@barocss/cad';
import { brepFromPrismatic, prismaticFromProfile } from '@barocss/cad';
import { brepFromTriangles } from '@barocss/cad';
import { composeStepPlacement, importStep, importStepAssembly, isStepAssembly, type StepPlacement } from '@barocss/cad';
import { parseVrmlModel, type VrmlTriangleMesh } from './kicad-vrml.js';
import { kicadStrokeTextPolylines } from './kicad-font.js';
import {
  canonicalizeKicadLayerName,
  parseKicadPcbRaw,
  resolveEmbeddedFilesAsync,
  type KicadBoardSide,
  type KicadEmbeddedFile,
  type KicadFootprint,
  type KicadGraphicShape,
  type KicadKeepoutRules,
  type KicadPad,
  type KicadPcbRaw,
  type KicadPoint2,
} from './kicad-pcb-parse.js';

export type {
  KicadBoardSide,
  KicadEmbeddedFile,
  KicadFootprint,
  KicadFootprintModel,
  KicadGraphicShape,
  KicadKeepoutRules,
  KicadLayerDef,
  KicadPad,
  KicadPcbRaw,
  KicadPoint2,
  KicadStackupLayer,
  KicadTitleBlock,
  KicadTrackSegment,
  KicadVia,
  KicadZone,
} from './kicad-pcb-parse.js';
export { canonicalizeKicadLayerName, expandKicadTextVariables, parseKicadPcbRaw } from './kicad-pcb-parse.js';
export { parseVrmlModel, type VrmlParseOptions, type VrmlTriangleMesh } from './kicad-vrml.js';
export { parseKicadSexpr, type KicadSexprList, type KicadSexprNode } from './kicad-sexpr.js';

export type KicadLoopSegment =
  | { readonly kind: 'line'; readonly start: readonly [number, number] }
  | { readonly kind: 'arc'; readonly start: readonly [number, number]; readonly center: readonly [number, number]; readonly direction: 'ccw' | 'cw' };

export interface KicadBoardProfileRegion {
  readonly outer: readonly KicadLoopSegment[];
  readonly holes: readonly (readonly KicadLoopSegment[])[];
  readonly sideTags: {
    readonly outer: readonly string[];
    readonly holes?: readonly (readonly string[])[];
  };
}

export interface KicadPcbHole {
  readonly id: string;
  readonly kind: 'thru_hole' | 'np_thru_hole' | 'via' | 'cutout';
  readonly shape: 'circle' | 'oval' | 'polygon';
  readonly centerMM: readonly [number, number];
  readonly diameterMM: number;
  readonly sizeMM: readonly [number, number];
  readonly angleDeg: number;
  readonly castellated: boolean;
  readonly selected: boolean;
  readonly refdes?: string;
  readonly padNumber?: string;
  readonly footprint?: string;
  readonly net?: string;
  readonly tag: string;
  readonly loop: readonly KicadLoopSegment[];
}

export interface KicadLayerOverlayData {
  readonly name: string;
  readonly kind: 'copper' | 'mask' | 'silkscreen' | 'courtyard' | 'fab' | 'edge' | 'keepout';
  readonly zMM: number;
  readonly color: readonly [number, number, number];
  readonly opacity: number;
  readonly defaultVisible: boolean;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly linePositions: Float32Array;
}

export interface KicadPcbKeepout {
  readonly id: string;
  readonly name?: string;
  readonly layers: readonly string[];
  readonly outlineMM: readonly (readonly [number, number])[];
  readonly rules: KicadKeepoutRules;
  readonly maxHeightMM?: number;
}

export interface KicadComponent3D {
  readonly id: string;
  readonly refdes: string;
  readonly value: string;
  readonly footprint: string;
  readonly side: KicadBoardSide;
  readonly positionMM: readonly [number, number, number];
  readonly angleDeg: number;
  readonly bounds2D: { readonly min: readonly [number, number]; readonly max: readonly [number, number] };
  readonly heightMM: number;
  readonly color: readonly [number, number, number];
  readonly opacity: number;
  readonly sourceKind: 'step' | 'embedded-step' | 'vrml' | 'embedded-vrml' | 'parametric';
  readonly modelPath?: string;
  readonly breps: readonly Brep[];
  readonly previewMesh?: {
    readonly positions: Float32Array;
    readonly normals: Float32Array;
    readonly indices: Uint32Array;
  };
  readonly fallbackMesh?: {
    readonly positions: Float32Array;
    readonly normals: Float32Array;
    readonly indices: Uint32Array;
  };
}

export interface KicadDrillSelectionOptions {
  readonly includeCutouts?: boolean;
  readonly includeCastellations?: boolean;
  readonly includeNpThruHoles?: boolean;
  readonly includeThruHoles?: boolean;
  readonly includeVias?: boolean;
  readonly selectedHoleIds?: readonly string[] | ReadonlySet<string>;
  readonly deselectedHoleIds?: readonly string[] | ReadonlySet<string>;
}

export interface KicadPcbImportOptions {
  readonly id?: string;
  readonly fileName?: string;
  readonly origin?: 'board-center' | 'board-min' | 'aux-axis' | 'raw' | readonly [number, number];
  readonly stitchToleranceMM?: number;
  readonly textVariables?: Readonly<Record<string, string>>;
  readonly drills?: KicadDrillSelectionOptions;
  readonly externalModels?: ReadonlyMap<string, string | Uint8Array> | Readonly<Record<string, string | Uint8Array>>;
  readonly includeHiddenModels?: boolean;
  readonly includeParametricComponents?: boolean;
  readonly vrmlUnitScaleMM?: number;
  readonly validateStrict?: boolean;
}

export interface KicadPcbImportResult {
  readonly raw: KicadPcbRaw;
  readonly originOffsetMM: readonly [number, number];
  readonly thicknessMM: number;
  readonly boundsMM: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  readonly boardBrep: Brep;
  readonly boardRegionsBreps: readonly Brep[];
  readonly boardCheck: BrepCheckReport;
  readonly boardMesh: BrepMesh;
  readonly profileRegions: readonly KicadBoardProfileRegion[];
  readonly holes: readonly KicadPcbHole[];
  readonly keepouts: readonly KicadPcbKeepout[];
  readonly layers: readonly KicadLayerOverlayData[];
  readonly components: readonly KicadComponent3D[];
  readonly diagnostics: readonly string[];
}

const TAU = Math.PI * 2;
const MIN_SEG_LEN = 2e-3;
const SIDE_TAG_REGEX = /^[A-Za-z0-9_-]{1,32}$/;

function sanitizeTagBase(raw: string): string {
  const clean = raw.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'e';
  return clean.slice(0, 24);
}

function allocTag(base: string, used: Set<string>): string {
  const stem = sanitizeTagBase(base);
  if (!used.has(stem) && SIDE_TAG_REGEX.test(stem)) {
    used.add(stem);
    return stem;
  }
  for (let i = 2; i < 100000; i++) {
    const suffix = `_${i}`;
    const candidate = stem.slice(0, 32 - suffix.length) + suffix;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  const fallback = `t_${used.size}`;
  used.add(fallback);
  return fallback;
}

function kicadFpLocalToBoard(fx: number, fy: number, angleDeg: number, lx: number, ly: number): KicadPoint2 {
  if (angleDeg === 0) return { x: fx + lx, y: fy + ly };
  const r = (angleDeg * Math.PI) / 180;
  const c = Math.cos(r), s = Math.sin(r);
  return { x: fx + lx * c + ly * s, y: fy - lx * s + ly * c };
}

function rotateKicadDelta(dx: number, dy: number, angleDeg: number): KicadPoint2 {
  if (angleDeg === 0) return { x: dx, y: dy };
  const r = (angleDeg * Math.PI) / 180;
  const c = Math.cos(r), s = Math.sin(r);
  return { x: dx * c + dy * s, y: -dx * s + dy * c };
}

const toCad = (pt: KicadPoint2, ox: number, oy: number): XY => [pt.x - ox, -(pt.y - oy)];

function segReversed(s: CurveSegment2): CurveSegment2 {
  if (s.kind === 'line') return { kind: 'line', a: s.b, b: s.a, tag: s.tag };
  if (s.kind === 'arc') return { kind: 'arc', c: s.c, r: s.r, t0: s.t0 + s.sweep, sweep: -s.sweep, tag: s.tag };
  return { kind: 'curve', f: (t: number) => s.f(s.t1 - (t - s.t0)), t0: s.t0, t1: s.t1, tag: s.tag };
}

function arcFrom3Points(a: XY, mid: XY, b: XY, tag?: string): CurveSegment2 {
  const ax = a[0], ay = a[1], mx = mid[0], my = mid[1], bx = b[0], by = b[1];
  const d = 2 * (ax * (my - by) + mx * (by - ay) + bx * (ay - my));
  if (Math.abs(d) < 1e-9) return { kind: 'line', a, b, tag };
  const a2 = ax * ax + ay * ay, m2 = mx * mx + my * my, b2 = bx * bx + by * by;
  const cx = (a2 * (my - by) + m2 * (by - ay) + b2 * (ay - my)) / d;
  const cy = (a2 * (bx - mx) + m2 * (ax - bx) + b2 * (mx - ax)) / d;
  const r = Math.hypot(ax - cx, ay - cy);
  if (!(r >= 0.01) || !Number.isFinite(r)) return { kind: 'line', a, b, tag };
  const t0 = Math.atan2(ay - cy, ax - cx);
  const tm = Math.atan2(my - cy, mx - cx);
  const t1 = Math.atan2(by - cy, bx - cx);
  const ccwCross = (mx - ax) * (by - my) - (my - ay) * (bx - mx);
  let sweep = t1 - t0;
  if (ccwCross >= 0) {
    while (sweep <= 0) sweep += TAU;
  } else {
    while (sweep >= 0) sweep -= TAU;
  }
  // Ensure mid lies along chosen sweep direction
  let midOff = tm - t0;
  if (ccwCross >= 0) {
    while (midOff < 0) midOff += TAU;
    if (midOff > sweep + 1e-3) sweep -= TAU;
  } else {
    while (midOff > 0) midOff -= TAU;
    if (midOff < sweep - 1e-3) sweep += TAU;
  }
  if (Math.abs(sweep) < 1e-5) return { kind: 'line', a, b, tag };
  return { kind: 'arc', c: [cx, cy], r, t0, sweep, tag };
}

function circleSegs(cx: number, cy: number, r: number, tag: string): CurveSegment2[] {
  return [
    { kind: 'arc', c: [cx, cy], r, t0: 0, sweep: Math.PI, tag },
    { kind: 'arc', c: [cx, cy], r, t0: Math.PI, sweep: Math.PI, tag },
  ];
}

function rectSegs(x0: number, y0: number, x1: number, y1: number, tag: string): CurveSegment2[] {
  const minX = Math.min(x0, x1), maxX = Math.max(x0, x1);
  const minY = Math.min(y0, y1), maxY = Math.max(y0, y1);
  const pts: XY[] = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]];
  return pts.map((a, i) => ({ kind: 'line', a, b: pts[(i + 1) % 4], tag }));
}

function polySegs(pts: readonly XY[], tag: string): CurveSegment2[] {
  const dedup: XY[] = [];
  for (const p of pts) {
    if (!dedup.length || Math.hypot(p[0] - dedup[dedup.length - 1][0], p[1] - dedup[dedup.length - 1][1]) > 1e-6) {
      dedup.push(p);
    }
  }
  if (dedup.length > 2 && Math.hypot(dedup[0][0] - dedup[dedup.length - 1][0], dedup[0][1] - dedup[dedup.length - 1][1]) <= 1e-6) {
    dedup.pop();
  }
  if (dedup.length < 3) return [];
  return dedup.map((a, i) => ({ kind: 'line', a, b: dedup[(i + 1) % dedup.length], tag }));
}

function stadiumSegs(cx: number, cy: number, w: number, h: number, angleDeg: number, tag: string): CurveSegment2[] {
  const longSide = Math.max(w, h), shortSide = Math.min(w, h);
  if (Math.abs(longSide - shortSide) < 1e-5) return circleSegs(cx, cy, longSide * 0.5, tag);
  const extraDeg = w >= h ? 0 : 90;
  const rad = ((angleDeg + extraDeg) * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const r = shortSide * 0.5;
  const d = longSide * 0.5 - r;
  const tx = (lx: number, ly: number): XY => [cx + lx * cos - ly * sin, cy + lx * sin + ly * cos];
  const cRight = tx(d, 0), cLeft = tx(-d, 0);
  const pBR = tx(d, -r), pTR = tx(d, r), pTL = tx(-d, r), pBL = tx(-d, -r);
  return [
    { kind: 'line', a: pBL, b: pBR, tag },
    { kind: 'arc', c: cRight, r, t0: rad - Math.PI * 0.5, sweep: Math.PI, tag },
    { kind: 'line', a: pTR, b: pTL, tag },
    { kind: 'arc', c: cLeft, r, t0: rad + Math.PI * 0.5, sweep: Math.PI, tag },
  ];
}

function flattenCubicBezier(p0: XY, p1: XY, p2: XY, p3: XY, steps = 16): XY[] {
  const out: XY[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0];
    const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1];
    out.push([x, y]);
  }
  return out;
}

function graphicToCurveSegments(
  g: KicadGraphicShape,
  ox: number,
  oy: number,
  tag: string,
  fp?: KicadFootprint,
): { closed?: CurveSegment2[]; open?: CurveSegment2[] } {
  const mapPt = (p: KicadPoint2): XY => {
    const bp = fp ? kicadFpLocalToBoard(fp.at.x, fp.at.y, fp.at.angle, p.x, p.y) : p;
    return toCad(bp, ox, oy);
  };
  if (g.kind === 'rect' && g.start && g.end) {
    if (fp && fp.at.angle !== 0) {
      const a = g.start, b = g.end;
      const pts = [
        mapPt({ x: a.x, y: a.y }), mapPt({ x: b.x, y: a.y }),
        mapPt({ x: b.x, y: b.y }), mapPt({ x: a.x, y: b.y }),
      ];
      return { closed: ensureCCW(polySegs(pts, tag)) };
    }
    const p0 = mapPt(g.start), p1 = mapPt(g.end);
    return { closed: rectSegs(p0[0], p0[1], p1[0], p1[1], tag) };
  }
  if (g.kind === 'circle' && g.center && g.end) {
    const c = mapPt(g.center), e = mapPt(g.end);
    const r = Math.hypot(e[0] - c[0], e[1] - c[1]);
    if (r >= 0.015) return { closed: circleSegs(c[0], c[1], r, tag) };
    return {};
  }
  if (g.kind === 'poly' && g.pts && g.pts.length >= 3) {
    const segs = polySegs(g.pts.map(mapPt), tag);
    if (segs.length >= 3) return { closed: ensureCCW(segs) };
    return {};
  }
  if (g.kind === 'line' && g.start && g.end) {
    const a = mapPt(g.start), b = mapPt(g.end);
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) >= MIN_SEG_LEN) {
      return { open: [{ kind: 'line', a, b, tag }] };
    }
    return {};
  }
  if (g.kind === 'arc' && g.start && g.end) {
    if (g.mid) {
      const a = mapPt(g.start), m = mapPt(g.mid), b = mapPt(g.end);
      return { open: [arcFrom3Points(a, m, b, tag)] };
    }
    // Legacy KiCad 5 `(start cx cy) (end sx sy) (angle a)` (+angle rotates CW on KiCad screen = -angle in CAD)
    const c = mapPt(g.start), s = mapPt(g.end);
    const r = Math.hypot(s[0] - c[0], s[1] - c[1]);
    if (r < 0.015) return {};
    const sweep = -((g.angleDeg ?? 90) * Math.PI) / 180;
    const t0 = Math.atan2(s[1] - c[1], s[0] - c[0]);
    return { open: [{ kind: 'arc', c, r, t0, sweep, tag }] };
  }
  if (g.kind === 'curve' && g.pts && g.pts.length >= 2) {
    const mapped = g.pts.map(mapPt);
    const pts = mapped.length === 4 ? flattenCubicBezier(mapped[0], mapped[1], mapped[2], mapped[3]) : mapped;
    const segs: CurveSegment2[] = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      if (Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) >= MIN_SEG_LEN) {
        segs.push({ kind: 'line', a: pts[i], b: pts[i + 1], tag });
      }
    }
    return { open: segs };
  }
  return {};
}

function ensureCCW(ring: CurveSegment2[]): CurveSegment2[] {
  if (ringArea(ring) >= 0) return ring;
  return [...ring].reverse().map(segReversed);
}

/** Snap consecutive vertices across ring segments and remove microscopic boolean slivers. */
function sanitizeRing(rawRing: readonly CurveSegment2[]): CurveSegment2[] {
  // Split full circles into 2 half-arcs so every loop stays multi-segment & unambiguous.
  const exploded: CurveSegment2[] = [];
  for (const s of rawRing) {
    if (s.kind === 'arc' && Math.abs(s.sweep) >= TAU - 1e-4) {
      const half = s.sweep * 0.5;
      exploded.push({ kind: 'arc', c: s.c, r: s.r, t0: s.t0, sweep: half, tag: s.tag });
      exploded.push({ kind: 'arc', c: s.c, r: s.r, t0: s.t0 + half, sweep: half, tag: s.tag });
    } else {
      exploded.push(s);
    }
  }
  // Drop micro slivers cleanly while preserving loop closure
  const filtered: CurveSegment2[] = [];
  for (const s of exploded) {
    const a = segStart(s), b = segEnd(s);
    const len = s.kind === 'line'
      ? Math.hypot(b[0] - a[0], b[1] - a[1])
      : s.kind === 'arc'
        ? Math.abs(s.sweep) * s.r
        : Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < MIN_SEG_LEN) continue;
    if (s.kind === 'arc' && s.r < 0.012) {
      filtered.push({ kind: 'line', a, b, tag: s.tag });
    } else {
      filtered.push(s);
    }
  }
  const list = filtered.length >= 2 ? filtered : [...exploded];
  if (list.length < 2) return list;

  // Snap endpoints seamlessly within exact continuity
  const out: CurveSegment2[] = list.map((s, i) => {
    const targetEnd = segStart(list[(i + 1) % list.length]);
    if (s.kind === 'line') {
      return { kind: 'line', a: [s.a[0], s.a[1]], b: [targetEnd[0], targetEnd[1]], tag: s.tag };
    }
    if (s.kind === 'arc') {
      const st = segStart(s);
      const r0 = Math.hypot(st[0] - s.c[0], st[1] - s.c[1]);
      const t0 = Math.atan2(st[1] - s.c[1], st[0] - s.c[0]);
      const t1 = Math.atan2(targetEnd[1] - s.c[1], targetEnd[0] - s.c[0]);
      let sweep = t1 - t0;
      if (s.sweep >= 0) { while (sweep <= 1e-9) sweep += TAU; }
      else { while (sweep >= -1e-9) sweep -= TAU; }
      // Use projected end radius if matched closely, preserving exact circle center when valid
      const r1 = Math.hypot(targetEnd[0] - s.c[0], targetEnd[1] - s.c[1]);
      if (Math.abs(r0 - r1) > Math.max(1e-3, r0 * 1e-3)) {
        // Re-center tiny numeric mismatch along bisector
        const midPt = segAt(s, 0.5);
        return arcFrom3Points(st, midPt, targetEnd, s.tag);
      }
      return { kind: 'arc', c: s.c, r: (r0 + r1) * 0.5, t0, sweep, tag: s.tag };
    }
    return s;
  });

  // Final micro-line guard after snap
  const compact: CurveSegment2[] = [];
  for (let i = 0; i < out.length; i++) {
    const s = out[i];
    const st = segStart(s), en = segEnd(s);
    if (s.kind === 'line' && Math.hypot(en[0] - st[0], en[1] - st[1]) < 5e-4 && out.length > 3) {
      continue;
    }
    compact.push(s);
  }
  if (compact.length >= 2 && compact.length !== out.length) return sanitizeRing(compact);
  return ensureCCW(compact);
}

function stitchOpenChains(openSegs: readonly CurveSegment2[], stitchTol: number): CurveSegment2[][] {
  if (!openSegs.length) return [];
  const unused = openSegs.map((seg, i) => ({ seg, i }));
  const loops: CurveSegment2[][] = [];

  while (unused.length) {
    const seed = unused.shift()!;
    const chain: CurveSegment2[] = [seed.seg];
    let chainStart = segStart(seed.seg);
    let chainEnd = segEnd(seed.seg);

    // Grow forward
    let progressed = true;
    while (progressed) {
      progressed = false;
      if (chain.length >= 2 && Math.hypot(chainEnd[0] - chainStart[0], chainEnd[1] - chainStart[1]) <= stitchTol) {
        break;
      }
      let bestIdx = -1;
      let bestDist = stitchTol;
      let flip = false;
      for (let k = 0; k < unused.length; k++) {
        const cand = unused[k].seg;
        const dStart = Math.hypot(segStart(cand)[0] - chainEnd[0], segStart(cand)[1] - chainEnd[1]);
        if (dStart <= bestDist) { bestDist = dStart; bestIdx = k; flip = false; }
        const dEnd = Math.hypot(segEnd(cand)[0] - chainEnd[0], segEnd(cand)[1] - chainEnd[1]);
        if (dEnd <= bestDist) { bestDist = dEnd; bestIdx = k; flip = true; }
      }
      if (bestIdx >= 0) {
        const picked = unused.splice(bestIdx, 1)[0].seg;
        const nextSeg = flip ? segReversed(picked) : picked;
        chain.push(nextSeg);
        chainEnd = segEnd(nextSeg);
        progressed = true;
      }
    }

    // Also try extending backward if still open
    progressed = true;
    while (progressed && Math.hypot(chainEnd[0] - chainStart[0], chainEnd[1] - chainStart[1]) > stitchTol) {
      progressed = false;
      let bestIdx = -1;
      let bestDist = stitchTol;
      let flip = false;
      for (let k = 0; k < unused.length; k++) {
        const cand = unused[k].seg;
        const dEnd = Math.hypot(segEnd(cand)[0] - chainStart[0], segEnd(cand)[1] - chainStart[1]);
        if (dEnd <= bestDist) { bestDist = dEnd; bestIdx = k; flip = false; }
        const dStart = Math.hypot(segStart(cand)[0] - chainStart[0], segStart(cand)[1] - chainStart[1]);
        if (dStart <= bestDist) { bestDist = dStart; bestIdx = k; flip = true; }
      }
      if (bestIdx >= 0) {
        const picked = unused.splice(bestIdx, 1)[0].seg;
        const prevSeg = flip ? segReversed(picked) : picked;
        chain.unshift(prevSeg);
        chainStart = segStart(prevSeg);
        progressed = true;
      }
    }

    const gap = Math.hypot(chainEnd[0] - chainStart[0], chainEnd[1] - chainStart[1]);
    if (gap > stitchTol) {
      // Close tiny remaining gap only if small (< 2mm), otherwise add explicit bridge line
      chain.push({ kind: 'line', a: chainEnd, b: chainStart, tag: chain[chain.length - 1].tag });
    }
    if (chain.length >= 2 && Math.abs(ringArea(chain)) > 1e-4) {
      loops.push(sanitizeRing(chain));
    }
  }
  return loops;
}

function ringBBox(ring: readonly CurveSegment2[]): { minX: number; minY: number; maxX: number; maxY: number } {
  const pts = sampleRing(ring);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x; if (y < minY) minY = y;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function boxesOverlap(
  a: { minX: number; minY: number; maxX: number; maxY: number },
  b: { minX: number; minY: number; maxX: number; maxY: number },
  margin = 0,
): boolean {
  return !(a.maxX + margin < b.minX || b.maxX + margin < a.minX || a.maxY + margin < b.minY || b.maxY + margin < a.minY);
}

function minDistancePointToPoly(p: XY, poly: readonly XY[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const vx = b[0] - a[0], vy = b[1] - a[1];
    const len2 = vx * vx + vy * vy;
    const t = len2 > 1e-18 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / len2)) : 0;
    const dx = a[0] + t * vx - p[0], dy = a[1] + t * vy - p[1];
    const d = Math.hypot(dx, dy);
    if (d < best) best = d;
  }
  return best;
}

function toLoopSegments(ring: readonly CurveSegment2[]): KicadLoopSegment[] {
  return ring.map(s => {
    if (s.kind === 'line') return { kind: 'line', start: [s.a[0], s.a[1]] };
    if (s.kind === 'arc') {
      const st = segStart(s);
      return { kind: 'arc', start: [st[0], st[1]], center: [s.c[0], s.c[1]], direction: s.sweep >= 0 ? 'ccw' : 'cw' };
    }
    const st = segStart(s);
    return { kind: 'line', start: [st[0], st[1]] };
  });
}

function resolveOriginOffset(raw: KicadPcbRaw, opt: KicadPcbImportOptions['origin']): [number, number] {
  if (Array.isArray(opt) && opt.length === 2) return [opt[0], opt[1]];
  if (opt === 'raw') return [0, 0];
  if (opt === 'aux-axis' && raw.auxAxisOrigin) return [raw.auxAxisOrigin.x, raw.auxAxisOrigin.y];

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const expand = (x: number, y: number) => {
    if (x < minX) minX = x; if (y < minY) minY = y;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  };
  for (const g of raw.graphics) {
    if (g.layer !== 'Edge.Cuts') continue;
    if (g.start) expand(g.start.x, g.start.y);
    if (g.mid) expand(g.mid.x, g.mid.y);
    if (g.end) expand(g.end.x, g.end.y);
    if (g.center && g.end) {
      const r = Math.hypot(g.end.x - g.center.x, g.end.y - g.center.y);
      expand(g.center.x - r, g.center.y - r);
      expand(g.center.x + r, g.center.y + r);
    }
    if (g.pts) for (const p of g.pts) expand(p.x, p.y);
  }
  for (const fp of raw.footprints) {
    for (const g of fp.graphics) {
      if (g.layer !== 'Edge.Cuts') continue;
      if (g.start) { const p = kicadFpLocalToBoard(fp.at.x, fp.at.y, fp.at.angle, g.start.x, g.start.y); expand(p.x, p.y); }
      if (g.end) { const p = kicadFpLocalToBoard(fp.at.x, fp.at.y, fp.at.angle, g.end.x, g.end.y); expand(p.x, p.y); }
      if (g.pts) for (const pt of g.pts) { const p = kicadFpLocalToBoard(fp.at.x, fp.at.y, fp.at.angle, pt.x, pt.y); expand(p.x, p.y); }
    }
  }
  if (!Number.isFinite(minX)) return [0, 0];
  if (opt === 'board-min') return [minX, maxY];
  return [(minX + maxX) * 0.5, (minY + maxY) * 0.5];
}

function buildEdgeCutsLoops(raw: KicadPcbRaw, ox: number, oy: number, stitchTol: number): {
  outers: CurveSegment2[][];
  cutouts: CurveSegment2[][];
} {
  const closedRaw: CurveSegment2[][] = [];
  const openRaw: CurveSegment2[] = [];
  let edgeIdx = 0;

  const consume = (g: KicadGraphicShape, fp?: KicadFootprint) => {
    if (g.layer !== 'Edge.Cuts') return;
    const tag = `edge_${edgeIdx++}`;
    const res = graphicToCurveSegments(g, ox, oy, tag, fp);
    if (res.closed && res.closed.length >= 2) closedRaw.push(sanitizeRing(res.closed));
    if (res.open && res.open.length) openRaw.push(...res.open);
  };

  for (const g of raw.graphics) consume(g);
  for (const fp of raw.footprints) for (const g of fp.graphics) consume(g, fp);

  const stitched = stitchOpenChains(openRaw, stitchTol);
  const allLoops = [...closedRaw, ...stitched].filter(r => Math.abs(ringArea(r)) > 1e-4);

  if (!allLoops.length) {
    throw new Error('KiCad PCB import: no closed outline found on Edge.Cuts');
  }

  // Classify outer vs internal cutout rings by containment depth (sort largest area first)
  const items = allLoops
    .map(ring => {
      const poly = sampleRing(ring);
      return { ring, poly, area: Math.abs(ringArea(ring)), depth: 0 };
    })
    .sort((a, b) => b.area - a.area);

  for (let i = 0; i < items.length; i++) {
    const testPt = items[i].poly[0];
    if (!testPt) continue;
    let d = 0;
    for (let j = 0; j < i; j++) {
      if (pointInPolygon(testPt, items[j].poly)) d++;
    }
    items[i].depth = d;
  }

  const outers: CurveSegment2[][] = [];
  const cutouts: CurveSegment2[][] = [];
  for (const it of items) {
    if (it.depth % 2 === 0) outers.push(it.ring);
    else cutouts.push(it.ring);
  }
  return { outers, cutouts };
}

function padShapePolygon(
  cx: number,
  cy: number,
  pad: KicadPad,
): XY[] {
  const [w, h] = pad.size;
  const hw = w * 0.5, hh = h * 0.5;
  const rad = (pad.boardAngleDeg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const tx = (lx: number, ly: number): XY => [cx + lx * cos - ly * sin, cy + lx * sin + ly * cos];

  if (pad.shape === 'circle') {
    const pts: XY[] = [];
    const segs = 20;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * TAU;
      pts.push([cx + hw * Math.cos(a), cy + hw * Math.sin(a)]);
    }
    return pts;
  }
  if (pad.shape === 'oval') {
    const long = Math.max(w, h), short = Math.min(w, h);
    const r = short * 0.5, d = Math.max(0, long * 0.5 - r);
    const horiz = w >= h;
    const pts: XY[] = [];
    const arcSegs = 10;
    if (horiz) {
      for (let i = 0; i <= arcSegs; i++) {
        const a = -Math.PI * 0.5 + (i / arcSegs) * Math.PI;
        pts.push(tx(d + r * Math.cos(a), r * Math.sin(a)));
      }
      for (let i = 0; i <= arcSegs; i++) {
        const a = Math.PI * 0.5 + (i / arcSegs) * Math.PI;
        pts.push(tx(-d + r * Math.cos(a), r * Math.sin(a)));
      }
    } else {
      for (let i = 0; i <= arcSegs; i++) {
        const a = (i / arcSegs) * Math.PI;
        pts.push(tx(r * Math.cos(a), d + r * Math.sin(a)));
      }
      for (let i = 0; i <= arcSegs; i++) {
        const a = Math.PI + (i / arcSegs) * Math.PI;
        pts.push(tx(r * Math.cos(a), -d + r * Math.sin(a)));
      }
    }
    return pts;
  }
  if (pad.shape === 'roundrect') {
    const rr = Math.min(hw, hh) * Math.max(0.01, Math.min(0.5, pad.roundrectRatio));
    const ix = hw - rr, iy = hh - rr;
    const corners: [number, number, number][] = [
      [ix, -iy, -Math.PI * 0.5],
      [ix, iy, 0],
      [-ix, iy, Math.PI * 0.5],
      [-ix, -iy, Math.PI],
    ];
    const pts: XY[] = [];
    for (const [kx, ky, a0] of corners) {
      for (let i = 0; i <= 4; i++) {
        const a = a0 + (i / 4) * (Math.PI * 0.5);
        pts.push(tx(kx + rr * Math.cos(a), ky + rr * Math.sin(a)));
      }
    }
    return pts;
  }
  return [tx(-hw, -hh), tx(hw, -hh), tx(hw, hh), tx(-hw, hh)];
}

function dedupRingCCW(raw: readonly XY[], ccw = true): XY[] {
  const out: XY[] = [];
  for (const p of raw) {
    if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > 1e-6) {
      out.push([p[0], p[1]]);
    }
  }
  if (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 1e-6) {
    out.pop();
  }
  if (out.length < 3) return [];
  let area2 = 0;
  for (let i = 0; i < out.length; i++) {
    const a = out[i], b = out[(i + 1) % out.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  if (Math.abs(area2) < 1e-8) return [];
  if ((ccw && area2 < 0) || (!ccw && area2 > 0)) out.reverse();
  return out;
}

class LayerGeomBuilder {
  readonly pos: number[] = [];
  readonly norm: number[] = [];
  readonly idx: number[] = [];
  readonly lines: number[] = [];
  constructor(readonly zMM: number) {}

  addTriangle(a: XY, b: XY, c: XY, normalZ = 1): void {
    const base = this.pos.length / 3;
    const z = this.zMM;
    if (normalZ >= 0) {
      this.pos.push(a[0], a[1], z, b[0], b[1], z, c[0], c[1], z);
    } else {
      this.pos.push(a[0], a[1], z, c[0], c[1], z, b[0], b[1], z);
    }
    this.norm.push(0, 0, normalZ, 0, 0, normalZ, 0, 0, normalZ);
    this.idx.push(base, base + 1, base + 2);
  }

  addPolygon(outerRaw: readonly XY[], holesRaw: readonly (readonly XY[])[] = [], normalZ = 1): void {
    const outer = dedupRingCCW(outerRaw, true);
    if (outer.length < 3) return;
    const holes = holesRaw.map(h => dedupRingCCW(h, false)).filter(h => h.length >= 3);
    const tris = triangulatePolygon(outer, holes);
    if (tris) {
      const all = [...outer, ...holes.flat()];
      for (const [i0, i1, i2] of tris) this.addTriangle(all[i0], all[i1], all[i2], normalZ);
      return;
    }
    // Simple fan fallback if triangulatePolygon rejects thin self-touching zone
    for (let i = 1; i + 1 < outer.length; i++) this.addTriangle(outer[0], outer[i], outer[i + 1], normalZ);
  }

  addStrokeSegment(a: XY, b: XY, width: number, normalZ = 1, lineOnly = false): void {
    this.lines.push(a[0], a[1], this.zMM, b[0], b[1], this.zMM);
    if (lineOnly || !(width > 1e-4)) return;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    const hw = width * 0.5;
    if (len < 1e-6) {
      const cap: XY[] = [];
      for (let i = 0; i < 10; i++) { const t = (i / 10) * TAU; cap.push([a[0] + hw * Math.cos(t), a[1] + hw * Math.sin(t)]); }
      this.addPolygon(cap, [], normalZ);
      return;
    }
    const baseAngle = Math.atan2(dy, dx);
    const poly: XY[] = [];
    for (let i = 0; i <= 5; i++) {
      const t = baseAngle + Math.PI * 0.5 + (i / 5) * Math.PI;
      poly.push([a[0] + hw * Math.cos(t), a[1] + hw * Math.sin(t)]);
    }
    for (let i = 0; i <= 5; i++) {
      const t = baseAngle - Math.PI * 0.5 + (i / 5) * Math.PI;
      poly.push([b[0] + hw * Math.cos(t), b[1] + hw * Math.sin(t)]);
    }
    this.addPolygon(poly, [], normalZ);
  }

  addPolyline(pts: readonly XY[], closed = false, width = 0.15, normalZ = 1, lineOnly = false): void {
    if (pts.length < 2) return;
    const count = closed ? pts.length : pts.length - 1;
    for (let i = 0; i < count; i++) {
      this.addStrokeSegment(pts[i], pts[(i + 1) % pts.length], width, normalZ, lineOnly);
    }
  }
}

function layerDefaultVisual(canonicalName: string): {
  kind: KicadLayerOverlayData['kind'];
  color: [number, number, number];
  opacity: number;
  defaultVisible: boolean;
} {
  if (canonicalName === 'F.Cu') return { kind: 'copper', color: [0.88, 0.58, 0.22], opacity: 0.96, defaultVisible: true };
  if (canonicalName === 'B.Cu') return { kind: 'copper', color: [0.80, 0.36, 0.20], opacity: 0.94, defaultVisible: true };
  const innerMatch = /^In(\d+)\.Cu$/.exec(canonicalName);
  if (innerMatch) {
    const idx = Number(innerMatch[1]);
    const palette: [number, number, number][] = [
      [0.98, 0.72, 0.18],
      [0.24, 0.76, 0.96],
      [0.74, 0.45, 0.95],
      [0.34, 0.88, 0.64],
    ];
    return {
      kind: 'copper',
      color: palette[(idx - 1) % palette.length],
      opacity: 0.92,
      defaultVisible: true,
    };
  }
  if (canonicalName === 'F.Mask' || canonicalName === 'B.Mask') {
    return { kind: 'mask', color: [0.06, 0.42, 0.20], opacity: 0.36, defaultVisible: false };
  }
  if (canonicalName === 'F.SilkS' || canonicalName === 'B.SilkS') {
    return { kind: 'silkscreen', color: [0.95, 0.96, 0.97], opacity: 0.98, defaultVisible: true };
  }
  if (canonicalName === 'F.CrtYd' || canonicalName === 'B.CrtYd') {
    return { kind: 'courtyard', color: [0.96, 0.85, 0.25], opacity: 0.75, defaultVisible: false };
  }
  if (canonicalName === 'F.Fab' || canonicalName === 'B.Fab') {
    return { kind: 'fab', color: [0.65, 0.75, 0.88], opacity: 0.75, defaultVisible: false };
  }
  if (canonicalName === 'F.Keepout' || canonicalName === 'B.Keepout' || canonicalName === 'Keepout') {
    return { kind: 'keepout', color: [0.95, 0.28, 0.25], opacity: 0.45, defaultVisible: true };
  }
  return { kind: 'edge', color: [0.98, 0.92, 0.35], opacity: 0.95, defaultVisible: false };
}

function computeLayerZElevations(raw: KicadPcbRaw, thicknessMM: number): Map<string, number> {
  const zMap = new Map<string, number>();
  const inner = raw.copperLayerOrder.filter(l => l !== 'F.Cu' && l !== 'B.Cu');
  // Stackup weights if explicit stackup exists
  const stackThickness = new Map<string, number>();
  let totalDielectric = 0;
  for (const s of raw.stackup) {
    stackThickness.set(s.canonicalName, s.thicknessMM);
    totalDielectric += s.thicknessMM;
  }

  zMap.set('F.Cu', thicknessMM + 0.022);
  zMap.set('B.Cu', -0.022);
  zMap.set('F.Keepout', thicknessMM + 0.048);
  zMap.set('B.Keepout', -0.048);
  zMap.set('Keepout', thicknessMM + 0.048);
  zMap.set('F.Mask', thicknessMM + 0.012);
  zMap.set('B.Mask', -0.012);
  zMap.set('F.SilkS', thicknessMM + 0.036);
  zMap.set('B.SilkS', -0.036);
  zMap.set('F.CrtYd', thicknessMM + 0.048);
  zMap.set('B.CrtYd', -0.048);
  zMap.set('F.Fab', thicknessMM + 0.042);
  zMap.set('B.Fab', -0.042);
  zMap.set('Edge.Cuts', thicknessMM + 0.052);

  if (inner.length) {
    if (totalDielectric > 0.1 && raw.stackup.some(s => /^In\d+\.Cu$/.test(s.canonicalName))) {
      // Trace downward from F.Cu using stackup thicknesses normalized to thicknessMM
      let acc = 0;
      const coreEntries = raw.stackup.filter(s => s.canonicalName !== 'F.SilkS' && s.canonicalName !== 'B.SilkS' && s.canonicalName !== 'F.Mask' && s.canonicalName !== 'B.Mask' && s.canonicalName !== 'F.Paste' && s.canonicalName !== 'B.Paste');
      const sumCore = coreEntries.reduce((a, b) => a + b.thicknessMM, 0) || thicknessMM;
      for (const s of coreEntries) {
        acc += (s.thicknessMM / sumCore) * thicknessMM;
        if (/^In\d+\.Cu$/.test(s.canonicalName)) {
          zMap.set(s.canonicalName, Math.max(0.06, Math.min(thicknessMM - 0.06, thicknessMM - acc)));
        }
      }
    }
    for (let i = 0; i < inner.length; i++) {
      if (!zMap.has(inner[i])) {
        const frac = (i + 1) / (inner.length + 1);
        zMap.set(inner[i], thicknessMM * (1 - frac));
      }
    }
  }
  return zMap;
}

function buildLayerOverlays(
  raw: KicadPcbRaw,
  ox: number,
  oy: number,
  thicknessMM: number,
  outers: readonly (readonly CurveSegment2[])[],
  cutouts: readonly (readonly CurveSegment2[])[],
): KicadLayerOverlayData[] {
  const zMap = computeLayerZElevations(raw, thicknessMM);
  const builders = new Map<string, LayerGeomBuilder>();
  const getBuilder = (layer: string): LayerGeomBuilder => {
    const canon = canonicalizeKicadLayerName(layer);
    let b = builders.get(canon);
    if (!b) {
      b = new LayerGeomBuilder(zMap.get(canon) ?? (canon.startsWith('B.') ? -0.025 : thicknessMM + 0.025));
      builders.set(canon, b);
    }
    return b;
  };
  const normZOf = (layer: string) => (canonicalizeKicadLayerName(layer).startsWith('B.') ? -1 : 1);

  // Edge.Cuts overlay lines
  const edgeBuilder = getBuilder('Edge.Cuts');
  for (const r of [...outers, ...cutouts]) {
    edgeBuilder.addPolyline(sampleRing(r), true, 0.12, 1, true);
  }

  // Zones (keepout zones are routed to dedicated keepout overlays, never electrical copper layers)
  for (const z of raw.zones) {
    if (z.keepout) {
      if (z.outline.length >= 3) {
        const pts = z.outline.map(p => toCad(p, ox, oy));
        const hasFront = z.layers.some(l => l === 'F.Cu' || l.startsWith('F.') || /^In\d+\.Cu$/.test(l));
        const hasBack = z.layers.some(l => l === 'B.Cu' || l.startsWith('B.'));
        if (hasFront || !hasBack) {
          getBuilder('F.Keepout').addPolyline(pts, true, 0.14, 1, true);
        }
        if (hasBack) {
          getBuilder('B.Keepout').addPolyline(pts, true, 0.14, -1, true);
        }
      }
      continue;
    }
    if (z.filledPolygons.length) {
      for (const fp of z.filledPolygons) {
        const b = getBuilder(fp.layer);
        b.addPolygon(fp.pts.map(p => toCad(p, ox, oy)), [], normZOf(fp.layer));
      }
    } else if (z.outline.length >= 3) {
      for (const layer of z.layers) {
        const b = getBuilder(layer);
        b.addPolyline(z.outline.map(p => toCad(p, ox, oy)), true, 0.12, normZOf(layer), true);
      }
    }
  }

  // Tracks & arcs
  for (const t of raw.tracks) {
    const b = getBuilder(t.layer);
    const nz = normZOf(t.layer);
    const a = toCad(t.start, ox, oy), e = toCad(t.end, ox, oy);
    if (t.kind === 'arc' && t.mid) {
      const m = toCad(t.mid, ox, oy);
      const seg = arcFrom3Points(a, m, e);
      const pts = seg.kind === 'arc' ? sampleRing([seg]).concat([e]) : [a, e];
      b.addPolyline(pts, false, t.width, nz, false);
    } else {
      b.addStrokeSegment(a, e, t.width, nz, false);
    }
  }

  // Vias
  for (const v of raw.vias) {
    const [cx, cy] = toCad(v.at, ox, oy);
    const rOut = v.size * 0.5, rIn = v.drill * 0.5;
    const outerPts: XY[] = [], holePts: XY[] = [];
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * TAU;
      outerPts.push([cx + rOut * Math.cos(ang), cy + rOut * Math.sin(ang)]);
      if (rIn > 0.02) holePts.push([cx + rIn * Math.cos(ang), cy + rIn * Math.sin(ang)]);
    }
    const i0 = raw.copperLayerOrder.indexOf(v.layers[0]);
    const i1 = raw.copperLayerOrder.indexOf(v.layers[1]);
    const lo = i0 >= 0 && i1 >= 0 ? Math.min(i0, i1) : 0;
    const hi = i0 >= 0 && i1 >= 0 ? Math.max(i0, i1) : raw.copperLayerOrder.length - 1;
    for (let li = lo; li <= hi; li++) {
      const l = raw.copperLayerOrder[li];
      getBuilder(l).addPolygon(outerPts, holePts.length ? [holePts] : [], normZOf(l));
    }
  }

  // Board-level graphics (Silkscreen, Fab, CrtYd, etc.)
  const drawGraphic = (g: KicadGraphicShape, fp?: KicadFootprint) => {
    if (g.layer === 'Edge.Cuts') return;
    if (g.hidden) return;
    const b = getBuilder(g.layer);
    const nz = normZOf(g.layer);
    const isLineLayer = g.layer.endsWith('.CrtYd') || g.layer.endsWith('.Fab');
    if (g.kind === 'text' && g.text && g.at) {
      const bp = fp ? kicadFpLocalToBoard(fp.at.x, fp.at.y, fp.at.angle, g.at.x, g.at.y) : g.at;
      const [tx, ty] = toCad(bp, ox, oy);
      const strokes = kicadStrokeTextPolylines(g.text, tx, ty, g.fontSizeMM ?? 1.0, g.at.angle, g.layer.startsWith('B.'));
      const strokeW = Math.max(0.08, Math.min(0.24, (g.fontSizeMM ?? 1.0) * 0.14));
      for (const st of strokes) b.addPolyline(st, false, strokeW, nz, false);
      return;
    }
    const segs = graphicToCurveSegments(g, ox, oy, 'g', fp);
    if (segs.closed) {
      const pts = sampleRing(segs.closed);
      if (g.fill) b.addPolygon(pts, [], nz);
      else b.addPolyline(pts, true, Math.max(0.08, g.width), nz, isLineLayer);
    }
    if (segs.open) {
      for (const s of segs.open) {
        if (s.kind === 'line') b.addStrokeSegment(s.a, s.b, Math.max(0.08, g.width), nz, isLineLayer);
        else if (s.kind === 'arc') {
          const pts = sampleRing([s]).concat([segEnd(s)]);
          b.addPolyline(pts, false, Math.max(0.08, g.width), nz, isLineLayer);
        }
      }
    }
  };

  for (const g of raw.graphics) drawGraphic(g);

  for (const fp of raw.footprints) {
    for (const g of fp.graphics) drawGraphic(g, fp);
    for (const pad of fp.pads) {
      const bp = kicadFpLocalToBoard(fp.at.x, fp.at.y, fp.at.angle, pad.localAt.x, pad.localAt.y);
      const [px, py] = toCad(bp, ox, oy);
      const outerPoly = padShapePolygon(px, py, pad);
      const holeLoops: XY[][] = [];
      if (pad.drill && (pad.type === 'thru_hole' || pad.type === 'np_thru_hole')) {
        const dOff = rotateKicadDelta(pad.drill.offset[0], pad.drill.offset[1], pad.boardAngleDeg);
        const [hx, hy] = toCad({ x: bp.x + dOff.x, y: bp.y + dOff.y }, ox, oy);
        const drillDummyPad: KicadPad = {
          ...pad,
          shape: pad.drill.shape === 'oval' ? 'oval' : 'circle',
          size: [pad.drill.width, pad.drill.height],
        };
        holeLoops.push(padShapePolygon(hx, hy, drillDummyPad));
      }
      for (const layer of pad.layers) {
        if (layer.endsWith('.Paste')) continue;
        const b = getBuilder(layer);
        b.addPolygon(outerPoly, pad.type === 'thru_hole' ? holeLoops : [], normZOf(layer));
      }
    }
  }

  // Deterministic ordering: F.Cu -> In1.Cu..InN.Cu -> B.Cu -> Mask -> SilkS -> Edge -> CrtYd -> Fab
  const rank = (name: string): number => {
    if (name === 'F.Cu') return 0;
    const m = /^In(\d+)\.Cu$/.exec(name);
    if (m) return Number(m[1]);
    if (name === 'B.Cu') return 100;
    if (name === 'F.SilkS') return 110;
    if (name === 'B.SilkS') return 111;
    if (name === 'F.Mask') return 120;
    if (name === 'B.Mask') return 121;
    if (name === 'Edge.Cuts') return 130;
    if (name === 'F.CrtYd') return 140;
    if (name === 'B.CrtYd') return 141;
    if (name === 'F.Fab') return 150;
    if (name === 'B.Fab') return 151;
    return 200;
  };

  return [...builders.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
    .map(([name, b]) => {
      const vis = layerDefaultVisual(name);
      return {
        name,
        kind: vis.kind,
        zMM: b.zMM,
        color: vis.color,
        opacity: vis.opacity,
        defaultVisible: vis.defaultVisible,
        positions: new Float32Array(b.pos),
        normals: new Float32Array(b.norm),
        indices: new Uint32Array(b.idx),
        linePositions: new Float32Array(b.lines),
      };
    });
}

function composeKicadModelAffine(
  fpX: number,
  fpY: number,
  fpZ: number,
  fpAngleDeg: number,
  side: KicadBoardSide,
  offsetMM: readonly [number, number, number],
  scale: readonly [number, number, number],
  rotateDeg: readonly [number, number, number],
): BrepAffine {
  // 1. Scale
  let m: number[] = [
    scale[0], 0, 0,
    0, scale[1], 0,
    0, 0, scale[2],
  ];
  let t: [number, number, number] = [0, 0, 0];

  const mulMat = (a: readonly number[], b: readonly number[]) => [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
  const applyRot = (r: readonly number[]) => {
    m = mulMat(r, m);
    t = [
      r[0] * t[0] + r[1] * t[1] + r[2] * t[2],
      r[3] * t[0] + r[4] * t[1] + r[5] * t[2],
      r[6] * t[0] + r[7] * t[1] + r[8] * t[2],
    ];
  };

  // 2. Intrinsic ZYX / extrinsic XYZ rotation (Rx -> Ry -> Rz)
  const rx = (rotateDeg[0] * Math.PI) / 180;
  const ry = (rotateDeg[1] * Math.PI) / 180;
  const rz = (rotateDeg[2] * Math.PI) / 180;
  if (rx !== 0) { const c = Math.cos(rx), s = Math.sin(rx); applyRot([1, 0, 0, 0, c, -s, 0, s, c]); }
  if (ry !== 0) { const c = Math.cos(ry), s = Math.sin(ry); applyRot([c, 0, s, 0, 1, 0, -s, 0, c]); }
  if (rz !== 0) { const c = Math.cos(rz), s = Math.sin(rz); applyRot([c, -s, 0, s, c, 0, 0, 0, 1]); }

  // 3. Model offset in footprint local 3D frame (X right, Y up, Z away from board)
  t = [t[0] + offsetMM[0], t[1] + offsetMM[1], t[2] + offsetMM[2]];

  // 4. B.Cu side flip (180 deg about footprint X axis)
  if (side === 'B.Cu') {
    applyRot([1, 0, 0, 0, -1, 0, 0, 0, -1]);
  }

  // 5. Footprint rotation about board Z (CCW in CAD)
  const fz = (fpAngleDeg * Math.PI) / 180;
  if (fz !== 0) {
    const c = Math.cos(fz), s = Math.sin(fz);
    applyRot([c, -s, 0, s, c, 0, 0, 0, 1]);
  }

  // 6. Footprint position in CAD board frame
  t = [t[0] + fpX, t[1] + fpY, t[2] + fpZ];

  return {
    matrix: m as unknown as BrepAffine['matrix'],
    offset: t,
  };
}

function transformTriangleMesh(mesh: VrmlTriangleMesh, affine: BrepAffine): VrmlTriangleMesh {
  const m = affine.matrix, t = affine.offset ?? [0, 0, 0];
  const nVerts = mesh.positions.length / 3;
  const pos = new Float32Array(mesh.positions.length);
  const norm = new Float32Array(mesh.normals.length);
  for (let i = 0; i < nVerts; i++) {
    const x = mesh.positions[3 * i], y = mesh.positions[3 * i + 1], z = mesh.positions[3 * i + 2];
    pos[3 * i] = m[0] * x + m[1] * y + m[2] * z + t[0];
    pos[3 * i + 1] = m[3] * x + m[4] * y + m[5] * z + t[1];
    pos[3 * i + 2] = m[6] * x + m[7] * y + m[8] * z + t[2];

    const nx = mesh.normals[3 * i], ny = mesh.normals[3 * i + 1], nz = mesh.normals[3 * i + 2];
    const tx = m[0] * nx + m[1] * ny + m[2] * nz;
    const ty = m[3] * nx + m[4] * ny + m[5] * nz;
    const tz = m[6] * nx + m[7] * ny + m[8] * nz;
    const l = Math.hypot(tx, ty, tz) || 1;
    norm[3 * i] = tx / l; norm[3 * i + 1] = ty / l; norm[3 * i + 2] = tz / l;
  }
  return { positions: pos, normals: norm, indices: mesh.indices, color: mesh.color, opacity: mesh.opacity };
}

function lookupModelContent(
  expandedPath: string,
  embeddedMap: ReadonlyMap<string, KicadEmbeddedFile>,
  externalModels: ReadonlyMap<string, string | Uint8Array>,
): { kind: 'embedded' | 'external'; format: 'step' | 'vrml' | 'unknown'; text: string } | null {
  const tryMatch = (pathStr: string, srcMap: ReadonlyMap<string, string | Uint8Array>): string | null => {
    const exact = srcMap.get(pathStr);
    if (exact !== undefined) return typeof exact === 'string' ? exact : new TextDecoder().decode(exact);
    const base = pathStr.split(/[\\/]/).pop()?.toLowerCase();
    if (!base) return null;
    for (const [k, v] of srcMap.entries()) {
      const kBase = k.split(/[\\/]/).pop()?.toLowerCase();
      if (k.toLowerCase() === pathStr.toLowerCase() || kBase === base) {
        return typeof v === 'string' ? v : new TextDecoder().decode(v);
      }
    }
    return null;
  };

  // Embedded KiCad 9 lookup (`kicad-embed://model/<id>` or filename/uuid)
  const embedId = expandedPath.startsWith('kicad-embed://') ? expandedPath.slice('kicad-embed://'.length) : expandedPath;
  const embedBase = embedId.split('/').pop()?.toLowerCase();
  for (const [, ef] of embeddedMap.entries()) {
    if (
      ef.name === expandedPath ||
      ef.name === embedId ||
      ef.uuid === embedId ||
      ef.uuid === embedBase ||
      ef.name.split(/[\\/]/).pop()?.toLowerCase() === embedBase
    ) {
      if (ef.decodedText !== undefined) {
        const t = ef.decodedText;
        const fmt = t.includes('ISO-10303-21') ? 'step' : t.includes('#VRML') ? 'vrml' : 'unknown';
        return { kind: 'embedded', format: fmt, text: t };
      }
    }
  }

  const ext = tryMatch(expandedPath, externalModels);
  if (ext !== null) {
    const fmt = ext.includes('ISO-10303-21') || /\.(step|stp)$/i.test(expandedPath)
      ? 'step'
      : ext.includes('#VRML') || /\.wrl$/i.test(expandedPath)
        ? 'vrml'
        : 'unknown';
    return { kind: 'external', format: fmt, text: ext };
  }
  return null;
}

function footprintLocalBounds(fp: KicadFootprint): { min: [number, number]; max: [number, number] } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const expand = (x: number, y: number) => {
    if (x < minX) minX = x; if (y < minY) minY = y;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  };
  const fabOrCrtYd = fp.graphics.filter(g => g.layer.endsWith('.Fab'));
  const srcGraphics = fabOrCrtYd.length ? fabOrCrtYd : fp.graphics.filter(g => g.layer.endsWith('.CrtYd'));
  for (const g of srcGraphics) {
    if (g.start) expand(g.start.x, -g.start.y);
    if (g.end) expand(g.end.x, -g.end.y);
    if (g.center && g.end) {
      const r = Math.hypot(g.end.x - g.center.x, g.end.y - g.center.y);
      expand(g.center.x - r, -(g.center.y + r));
      expand(g.center.x + r, -(g.center.y - r));
    }
    if (g.pts) for (const p of g.pts) expand(p.x, -p.y);
  }
  if (!Number.isFinite(minX)) {
    for (const p of fp.pads) {
      expand(p.localAt.x - p.size[0] * 0.5, -(p.localAt.y + p.size[1] * 0.5));
      expand(p.localAt.x + p.size[0] * 0.5, -(p.localAt.y - p.size[1] * 0.5));
    }
  }
  if (!Number.isFinite(minX) || maxX - minX < 0.2 || maxY - minY < 0.2) {
    return { min: [-1.0, -0.6], max: [1.0, 0.6] };
  }
  return { min: [minX, minY], max: [maxX, maxY] };
}

function measureComponentHeightMM(
  positions: ArrayLike<number> | undefined,
  side: KicadBoardSide,
  zSurf: number,
): number | undefined {
  if (!positions || positions.length < 3) return undefined;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 2; i < positions.length; i += 3) {
    const z = positions[i];
    if (!Number.isFinite(z)) continue;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minZ) || !Number.isFinite(maxZ)) return undefined;
  const spanFromBoard = side === 'B.Cu' ? zSurf - minZ : maxZ - zSurf;
  const totalSpan = maxZ - minZ;
  const measured = spanFromBoard > 1e-4 ? spanFromBoard : totalSpan;
  return Number.isFinite(measured) && measured > 1e-4 ? measured : undefined;
}

function classifyParametricPackage(fp: KicadFootprint): {
  skip: boolean;
  heightMM: number;
  color: [number, number, number];
} {
  const name = `${fp.libraryName} ${fp.refdes} ${fp.value}`;
  if (/mountinghole|fiducial|testpoint|castellat/i.test(fp.libraryName) || /^H\d+$|^MH\d+$|^TP\d+$/i.test(fp.refdes)) {
    return { skip: true, heightMM: 0, color: [0.3, 0.3, 0.3] };
  }
  const withDeclaredHeight = (heightMM: number, color: [number, number, number]) => ({
    skip: false,
    heightMM: fp.heightMM ?? heightMM,
    color,
  });
  const hasElectricalPad = fp.pads.some(p => p.type === 'smd' || p.type === 'thru_hole' || p.type === 'connect');
  if (!hasElectricalPad) {
    const hasMechanicalOutline = fp.graphics.some(g =>
      !g.hidden && g.kind !== 'text' && (g.layer === 'F.Fab' || g.layer === 'B.Fab' || g.layer === 'F.CrtYd' || g.layer === 'B.CrtYd'),
    );
    const isMechanicalPart = /shield|heatsink|heat_sink|can\b|bracket|stiffener|frame|standoff|spacer|cover/i.test(name)
      || /^(SH|HS)\d+$/i.test(fp.refdes);
    if (!hasMechanicalOutline || (fp.heightMM === undefined && !isMechanicalPart)) {
      return { skip: true, heightMM: 0, color: [0.3, 0.3, 0.3] };
    }
    const defaultMechH = /heatsink|heat_sink/i.test(name) ? 10.0 : 3.1;
    return withDeclaredHeight(defaultMechH, [0.75, 0.77, 0.79]);
  }
  if (/usb|conn|header|jst|rj45|jack|barrel|terminal|pinheader/i.test(name) || /^J\d+$/i.test(fp.refdes)) {
    const h = /usb/i.test(name) ? 3.2 : 5.4;
    const color: [number, number, number] = /usb/i.test(name) ? [0.76, 0.78, 0.80] : [0.22, 0.24, 0.27];
    return withDeclaredHeight(h, color);
  }
  if (/wroom|esp32|module|shield/i.test(name)) {
    return withDeclaredHeight(3.1, [0.75, 0.77, 0.79]);
  }
  if (/^SW\d*|button|switch/i.test(name)) {
    return withDeclaredHeight(3.4, [0.25, 0.26, 0.29]);
  }
  if (/^U\d+|qfp|qfn|bga|soic|tssop|sot|ic\b/i.test(name)) {
    return withDeclaredHeight(1.8, [0.14, 0.15, 0.17]);
  }
  if (/^L\d+|inductor/i.test(name)) {
    return withDeclaredHeight(2.4, [0.28, 0.29, 0.32]);
  }
  if (/^D\d+|led/i.test(name)) {
    return withDeclaredHeight(1.1, /led/i.test(name) ? [0.92, 0.78, 0.22] : [0.16, 0.17, 0.19]);
  }
  if (/^C\d+|cap/i.test(name)) {
    return withDeclaredHeight(0.95, [0.76, 0.56, 0.34]);
  }
  if (/^R\d+|res/i.test(name)) {
    return withDeclaredHeight(0.65, [0.15, 0.22, 0.32]);
  }
  return withDeclaredHeight(1.4, [0.20, 0.21, 0.24]);
}

function buildComponents3D(
  raw: KicadPcbRaw,
  ox: number,
  oy: number,
  thicknessMM: number,
  options: KicadPcbImportOptions,
  diagnostics: string[],
): KicadComponent3D[] {
  const mergeBrepMeshes = (breps: readonly Brep[]) => {
    if (!breps.length) return undefined;
    if (breps.length === 1) {
      const m = tessellateBrep(breps[0]);
      return { positions: new Float32Array(m.positions), normals: new Float32Array(m.normals), indices: new Uint32Array(m.indices) };
    }
    const meshes = breps.map(b => tessellateBrep(b));
    let vLen = 0, iLen = 0;
    for (const m of meshes) { vLen += m.positions.length; iLen += m.indices.length; }
    const positions = new Float32Array(vLen), normals = new Float32Array(vLen), indices = new Uint32Array(iLen);
    let vOff = 0, iOff = 0, vertBase = 0;
    for (const m of meshes) {
      positions.set(m.positions, vOff);
      normals.set(m.normals, vOff);
      for (let k = 0; k < m.indices.length; k++) indices[iOff + k] = m.indices[k] + vertBase;
      vOff += m.positions.length;
      iOff += m.indices.length;
      vertBase += m.positions.length / 3;
    }
    return { positions, normals, indices };
  };
  const embeddedMap = new Map<string, KicadEmbeddedFile>();
  for (const ef of raw.embeddedFiles) embeddedMap.set(ef.name, ef);
  const externalMap = new Map<string, string | Uint8Array>();
  if (options.externalModels instanceof Map) {
    for (const [k, v] of options.externalModels.entries()) externalMap.set(k, v);
  } else if (options.externalModels) {
    for (const [k, v] of Object.entries(options.externalModels)) externalMap.set(k, v);
  }

  const out: KicadComponent3D[] = [];

  for (const fp of raw.footprints) {
    const [cadX, cadY] = toCad({ x: fp.at.x, y: fp.at.y }, ox, oy);
    const zSurf = fp.side === 'B.Cu' ? 0 : thicknessMM;
    const activeModels = fp.models.filter(m => options.includeHiddenModels || !m.hidden);
    let resolved = false;

    for (let mi = 0; mi < activeModels.length; mi++) {
      const m = activeModels[mi];
      const hit = lookupModelContent(m.expandedPath, embeddedMap, externalMap);
      if (!hit) continue;
      const affine = composeKicadModelAffine(cadX, cadY, zSurf, fp.at.angle, fp.side, m.offsetMM, m.scale, m.rotateDeg);
      const compId = activeModels.length > 1 ? `${fp.id}_m${mi + 1}` : fp.id;

      if (hit.format === 'step') {
        try {
          const breps: Brep[] = [];
          if (isStepAssembly(hit.text)) {
            const asm = importStepAssembly(hit.text, { id: compId });
            const byId = new Map(asm.definitions.map(d => [d.id, d]));
            const composeAffine = (a: BrepAffine, b: StepPlacement): BrepAffine => {
              const am = a.matrix, ao = a.offset ?? [0, 0, 0];
              const bm = b.matrix, bo = b.offset;
              return {
                matrix: [
                  am[0] * bm[0] + am[1] * bm[3] + am[2] * bm[6], am[0] * bm[1] + am[1] * bm[4] + am[2] * bm[7], am[0] * bm[2] + am[1] * bm[5] + am[2] * bm[8],
                  am[3] * bm[0] + am[4] * bm[3] + am[5] * bm[6], am[3] * bm[1] + am[4] * bm[4] + am[5] * bm[7], am[3] * bm[2] + am[4] * bm[5] + am[5] * bm[8],
                  am[6] * bm[0] + am[7] * bm[3] + am[8] * bm[6], am[6] * bm[1] + am[7] * bm[4] + am[8] * bm[7], am[6] * bm[2] + am[7] * bm[5] + am[8] * bm[8],
                ],
                offset: [
                  am[0] * bo[0] + am[1] * bo[1] + am[2] * bo[2] + ao[0],
                  am[3] * bo[0] + am[4] * bo[1] + am[5] * bo[2] + ao[1],
                  am[6] * bo[0] + am[7] * bo[1] + am[8] * bo[2] + ao[2],
                ],
              };
            };
            const visit = (defId: string, placement: StepPlacement) => {
              const def = byId.get(defId);
              if (!def) return;
              const worldAffine = composeAffine(affine, placement);
              for (const b of def.breps) breps.push(transformBrep(b, worldAffine));
              for (const occ of def.occurrences) visit(occ.definitionId, composeStepPlacement(placement, occ.placement));
            };
            visit(asm.rootId, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] });
          } else {
            const b = importStep(hit.text, { id: compId });
            breps.push(transformBrep(b, affine));
          }
          if (breps.length) {
            const pkg = classifyParametricPackage(fp);
            const b2 = footprintLocalBounds(fp);
            const previewMesh = mergeBrepMeshes(breps);
            const measuredH = measureComponentHeightMM(previewMesh?.positions, fp.side, zSurf);
            out.push({
              id: compId,
              refdes: fp.refdes,
              value: fp.value,
              footprint: fp.libraryName,
              side: fp.side,
              positionMM: [cadX, cadY, zSurf],
              angleDeg: fp.at.angle,
              bounds2D: b2,
              heightMM: measuredH ?? fp.heightMM ?? (pkg.heightMM || 2.0),
              color: pkg.color,
              opacity: 1,
              sourceKind: hit.kind === 'embedded' ? 'embedded-step' : 'step',
              modelPath: m.expandedPath,
              breps,
              previewMesh,
            });
            resolved = true;
          }
        } catch (err) {
          diagnostics.push(`Component ${fp.refdes} (${m.expandedPath}): STEP load failed (${err instanceof Error ? err.message : String(err)})`);
        }
      } else if (hit.format === 'vrml') {
        try {
          const parsed = parseVrmlModel(hit.text, { unitScaleMM: options.vrmlUnitScaleMM });
          if (parsed) {
            const transformedMesh = transformTriangleMesh(parsed, affine);
            let breps: Brep[] = [];
            try {
              const mb = brepFromTriangles(transformedMesh.positions, transformedMesh.indices, { id: compId });
              if (checkBrep(mb, { strict: false }).valid) breps = [mb];
            } catch {
              breps = [];
            }
            const b2 = footprintLocalBounds(fp);
            const previewMesh = breps.length > 0 ? mergeBrepMeshes(breps) : undefined;
            const measuredH = measureComponentHeightMM(previewMesh?.positions ?? transformedMesh.positions, fp.side, zSurf);
            out.push({
              id: compId,
              refdes: fp.refdes,
              value: fp.value,
              footprint: fp.libraryName,
              side: fp.side,
              positionMM: [cadX, cadY, zSurf],
              angleDeg: fp.at.angle,
              bounds2D: b2,
              heightMM: measuredH ?? fp.heightMM ?? 2.0,
              color: transformedMesh.color,
              opacity: transformedMesh.opacity,
              sourceKind: hit.kind === 'embedded' ? 'embedded-vrml' : 'vrml',
              modelPath: m.expandedPath,
              breps,
              ...(previewMesh ? { previewMesh } : {}),
              ...(breps.length === 0 ? {
                fallbackMesh: {
                  positions: transformedMesh.positions,
                  normals: transformedMesh.normals,
                  indices: transformedMesh.indices,
                },
              } : {}),
            });
            resolved = true;
          }
        } catch (err) {
          diagnostics.push(`Component ${fp.refdes} (${m.expandedPath}): VRML load failed (${err instanceof Error ? err.message : String(err)})`);
        }
      }
    }

    if (!resolved && options.includeParametricComponents !== false) {
      const cls = classifyParametricPackage(fp);
      if (cls.skip) continue;
      const b2 = footprintLocalBounds(fp);
      const outer: ProfileSegmentInput[] = [
        { kind: 'line', start: [b2.min[0], b2.min[1]] },
        { kind: 'line', start: [b2.max[0], b2.min[1]] },
        { kind: 'line', start: [b2.max[0], b2.max[1]] },
        { kind: 'line', start: [b2.min[0], b2.max[1]] },
      ];
      const prismatic = prismaticFromProfile({
        outer,
        height: cls.heightMM,
        from: 0,
        tag: fp.id,
      });
      const localBrep = brepFromPrismatic(prismatic, { id: fp.id });
      const affine = composeKicadModelAffine(
        cadX,
        cadY,
        zSurf,
        fp.at.angle,
        fp.side,
        [0, 0, 0],
        [1, 1, 1],
        [0, 0, 0],
      );
      const worldBrep = transformBrep(localBrep, affine);
      out.push({
        id: fp.id,
        refdes: fp.refdes,
        value: fp.value,
        footprint: fp.libraryName,
        side: fp.side,
        positionMM: [cadX, cadY, zSurf],
        angleDeg: fp.at.angle,
        bounds2D: b2,
        heightMM: cls.heightMM,
        color: cls.color,
        opacity: 1,
        sourceKind: 'parametric',
        ...(activeModels[0] ? { modelPath: activeModels[0].expandedPath } : {}),
        breps: [worldBrep],
        previewMesh: mergeBrepMeshes([worldBrep]),
      });
    }
  }

  return out;
}

function computeBoardImportFromRaw(
  raw: KicadPcbRaw,
  options: KicadPcbImportOptions = {},
): KicadPcbImportResult {
  const diagnostics: string[] = [];
  const [ox, oy] = resolveOriginOffset(raw, options.origin ?? 'board-center');
  if (!Number.isFinite(raw.thicknessMM) || raw.thicknessMM <= 0) {
    throw new RangeError(
      `Invalid KiCad board thickness (${raw.thicknessMM}): thickness must be a positive finite number in mm`,
    );
  }
  let thicknessMM = raw.thicknessMM;
  if (thicknessMM < 0.1) {
    diagnostics.push(`Board thickness ${raw.thicknessMM} mm is below minimum 0.1 mm; clamped to 0.1 mm.`);
    thicknessMM = 0.1;
  }
  const stitchTol = options.stitchToleranceMM ?? 0.02;
  const { outers, cutouts } = buildEdgeCutsLoops(raw, ox, oy, stitchTol);

  const outerPolys = outers.map(r => sampleRing(r));
  const outerBoxes = outers.map(ringBBox);

  const drillOpt = options.drills ?? {};
  const selectedOverride = drillOpt.selectedHoleIds
    ? (drillOpt.selectedHoleIds instanceof Set ? drillOpt.selectedHoleIds : new Set(drillOpt.selectedHoleIds))
    : null;
  const deselectedSet = drillOpt.deselectedHoleIds
    ? (drillOpt.deselectedHoleIds instanceof Set ? drillOpt.deselectedHoleIds : new Set(drillOpt.deselectedHoleIds))
    : new Set<string>();

  const usedHoleTags = new Set<string>();
  const holeEntries: { hole: KicadPcbHole; ring: CurveSegment2[]; poly: XY[]; box: ReturnType<typeof ringBBox> }[] = [];

  const isHoleSelectedByDefault = (kind: KicadPcbHole['kind'], castellated: boolean, id: string): boolean => {
    if (deselectedSet.has(id)) return false;
    if (selectedOverride) return selectedOverride.has(id);
    if (castellated && drillOpt.includeCastellations === false) return false;
    if (kind === 'cutout') return drillOpt.includeCutouts !== false;
    if (kind === 'np_thru_hole') return drillOpt.includeNpThruHoles !== false;
    if (kind === 'thru_hole') return drillOpt.includeThruHoles !== false;
    if (kind === 'via') return drillOpt.includeVias === true;
    return true;
  };

  // Internal cutouts from Edge.Cuts
  for (let i = 0; i < cutouts.length; i++) {
    const ring = ensureCCW(sanitizeRing(cutouts[i]));
    const box = ringBBox(ring);
    const id = `cutout_${i}`;
    const tag = allocTag(`cut_${i}`, usedHoleTags);
    const selected = isHoleSelectedByDefault('cutout', false, id);
    holeEntries.push({
      hole: {
        id,
        kind: 'cutout',
        shape: 'polygon',
        centerMM: [(box.minX + box.maxX) * 0.5, (box.minY + box.maxY) * 0.5],
        diameterMM: Math.min(box.maxX - box.minX, box.maxY - box.minY),
        sizeMM: [box.maxX - box.minX, box.maxY - box.minY],
        angleDeg: 0,
        castellated: false,
        selected,
        tag,
        loop: toLoopSegments(ring),
      },
      ring,
      poly: sampleRing(ring),
      box,
    });
  }

  // Pads (`thru_hole`, `np_thru_hole`)
  const seenHoleIds = new Set<string>();
  for (const fp of raw.footprints) {
    for (let pi = 0; pi < fp.pads.length; pi++) {
      const pad = fp.pads[pi];
      if (!pad.drill || (pad.type !== 'thru_hole' && pad.type !== 'np_thru_hole')) continue;
      const bp = kicadFpLocalToBoard(fp.at.x, fp.at.y, fp.at.angle, pad.localAt.x, pad.localAt.y);
      const dOff = rotateKicadDelta(pad.drill.offset[0], pad.drill.offset[1], pad.boardAngleDeg);
      const [cx, cy] = toCad({ x: bp.x + dOff.x, y: bp.y + dOff.y }, ox, oy);
      const baseHoleId = `${fp.refdes}:${pad.number || pi + 1}`;
      let id = baseHoleId;
      let suf = 2;
      while (seenHoleIds.has(id)) id = `${baseHoleId}#${suf++}`;
      seenHoleIds.add(id);

      const minDia = Math.min(pad.drill.width, pad.drill.height);
      const maxDia = Math.max(pad.drill.width, pad.drill.height);
      const radius = maxDia * 0.5;
      // Detect castellated edge half-hole if drill center sits near/outside Edge.Cuts boundary or touches an edge loop
      let insideOuter = false;
      let edgeDist = Infinity;
      for (let oi = 0; oi < outerPolys.length; oi++) {
        if (pointInPolygon([cx, cy], outerPolys[oi])) insideOuter = true;
        edgeDist = Math.min(edgeDist, minDistancePointToPoly([cx, cy], outerPolys[oi]));
      }
      const castellated = Boolean(pad.castellated) || edgeDist <= radius + 0.03 || !insideOuter;

      const tagPrefix = castellated ? `cast_${fp.refdes}_${pad.number || pi + 1}` : `hole_${fp.refdes}_${pad.number || pi + 1}`;
      const tag = allocTag(tagPrefix, usedHoleTags);
      const ring = pad.drill.shape === 'oval'
        ? stadiumSegs(cx, cy, pad.drill.width, pad.drill.height, pad.boardAngleDeg, tag)
        : circleSegs(cx, cy, radius, tag);
      const selected = isHoleSelectedByDefault(pad.type, castellated, id);
      holeEntries.push({
        hole: {
          id,
          kind: pad.type,
          shape: pad.drill.shape,
          centerMM: [cx, cy],
          diameterMM: minDia,
          sizeMM: [pad.drill.width, pad.drill.height],
          angleDeg: pad.boardAngleDeg,
          castellated,
          selected,
          refdes: fp.refdes,
          padNumber: pad.number,
          footprint: fp.libraryName,
          ...(pad.netName ? { net: pad.netName } : {}),
          tag,
          loop: toLoopSegments(ring),
        },
        ring,
        poly: sampleRing(ring),
        box: ringBBox(ring),
      });
    }
  }

  // Optional Via drills
  for (let vi = 0; vi < raw.vias.length; vi++) {
    const v = raw.vias[vi];
    if (!(v.drill >= 0.05)) continue;
    const [cx, cy] = toCad(v.at, ox, oy);
    const id = `via_${vi}`;
    const tag = allocTag(id, usedHoleTags);
    const ring = circleSegs(cx, cy, v.drill * 0.5, tag);
    const selected = isHoleSelectedByDefault('via', false, id);
    holeEntries.push({
      hole: {
        id,
        kind: 'via',
        shape: 'circle',
        centerMM: [cx, cy],
        diameterMM: v.drill,
        sizeMM: [v.drill, v.drill],
        angleDeg: 0,
        castellated: false,
        selected,
        ...(v.netName ? { net: v.netName } : {}),
        tag,
        loop: toLoopSegments(ring),
      },
      ring,
      poly: sampleRing(ring),
      box: ringBBox(ring),
    });
  }

  // Split selected cutters into:
  // 1. booleanCutters: castellations, cutouts, or overlapping drills -> resolved by 2D booleanCurveRegions
  // 2. cleanInteriorHoles: strictly interior non-overlapping drills -> direct holes preserving exact 2-semicircle arc walls
  const activeEntries = holeEntries.filter(e => e.hole.selected);
  const booleanCutters: typeof holeEntries = [];
  const cleanInterior: typeof holeEntries = [];

  for (let i = 0; i < activeEntries.length; i++) {
    const e = activeEntries[i];
    let overlapsOther = e.hole.castellated || e.hole.kind === 'cutout';
    if (!overlapsOther) {
      for (let oi = 0; oi < outerPolys.length; oi++) {
        if (!boxesOverlap(e.box, outerBoxes[oi], -0.01)) { overlapsOther = true; break; }
        const d = minDistancePointToPoly(e.hole.centerMM as XY, outerPolys[oi]);
        if (d <= Math.max(e.hole.sizeMM[0], e.hole.sizeMM[1]) * 0.5 + 0.02) {
          overlapsOther = true;
          break;
        }
      }
    }
    if (!overlapsOther) {
      for (let j = 0; j < activeEntries.length; j++) {
        if (i === j) continue;
        if (boxesOverlap(e.box, activeEntries[j].box, 0.02)) {
          overlapsOther = true;
          break;
        }
      }
    }
    if (overlapsOther) booleanCutters.push(e);
    else cleanInterior.push(e);
  }

  const subtractedRegions: CurveRegion2[] = booleanCutters.length
    ? booleanCurveRegions(outers, booleanCutters.map(c => c.ring), 'difference', 1e-4)
    : outers.map(outer => ({ outer, holes: [] }));

  const regionEntries = subtractedRegions.map(r => {
    const cleanOuter = sanitizeRing(r.outer);
    return {
      outer: cleanOuter,
      outerPoly: sampleRing(cleanOuter),
      holes: r.holes.map(sanitizeRing).filter(h => h.length >= 2 && Math.abs(ringArea(h)) > 1e-5),
      holeTags: r.holes.map((_, hi) => `cutout_r_${hi}`),
    };
  });

  // Assign non-overlapping strictly interior drills into enclosing board regions
  for (const e of cleanInterior) {
    for (const reg of regionEntries) {
      if (pointInPolygon(e.hole.centerMM as XY, reg.outerPoly)) {
        reg.holes.push(e.ring);
        reg.holeTags.push(e.hole.tag);
        break;
      }
    }
  }

  // Allocate globally unique CAD `SIDE_TAG`s for every outer & hole segment per region
  const profileRegions: KicadBoardProfileRegion[] = [];
  const prismaticBreps: Brep[] = [];
  const baseBoardId = (options.id ?? 'pcb_board').replace(/[^A-Za-z0-9_-]/g, '_');

  for (let ri = 0; ri < regionEntries.length; ri++) {
    const reg = regionEntries[ri];
    const usedRegionTags = new Set<string>();
    const outerSegs = reg.outer;
    const outerSideTags = outerSegs.map((s, si) => allocTag(s.tag ?? `edge_${si}`, usedRegionTags));
    const holeSegsList = reg.holes;
    const holeSideTags = holeSegsList.map((h, hi) => {
      const base = reg.holeTags[hi] ?? `hole_${hi}`;
      return h.map((s, si) => allocTag(`${s.tag ?? base}_${si}`, usedRegionTags));
    });

    const outerLoop = toLoopSegments(outerSegs);
    const holeLoops = holeSegsList.map(toLoopSegments);
    const sideTags: { outer: readonly string[]; holes?: readonly (readonly string[])[] } = {
      outer: outerSideTags,
      ...(holeSideTags.length ? { holes: holeSideTags } : {}),
    };
    profileRegions.push({ outer: outerLoop, holes: holeLoops, sideTags });

    const asProfileLoop = (segs: readonly KicadLoopSegment[]): ProfileSegmentInput[] =>
      segs.map((s): ProfileSegmentInput =>
        s.kind === 'line'
          ? { kind: 'line', start: [s.start[0], s.start[1]] }
          : { kind: 'arc', start: [s.start[0], s.start[1]], center: [s.center[0], s.center[1]], direction: s.direction });
    const prim = prismaticFromProfile({
      outer: asProfileLoop(outerLoop),
      ...(holeLoops.length ? { holes: holeLoops.map(asProfileLoop) } : {}),
      sideTags: sideTags as SideTags,
      height: thicknessMM,
      from: 0,
      tag: ri === 0 ? baseBoardId : `${baseBoardId}_r${ri}`,
    });
    prismaticBreps.push(brepFromPrismatic(prim, { id: ri === 0 ? baseBoardId : `${baseBoardId}_r${ri}` }));
  }

  if (!prismaticBreps.length) {
    throw new Error('KiCad PCB import: subtraction removed entire board geometry');
  }

  const boardBrep = prismaticBreps[0];
  const boardCheck = checkBrep(boardBrep, { strict: options.validateStrict !== false });
  if (!boardCheck.valid) {
    const firstIssue = boardCheck.issues[0];
    throw new Error(`KiCad PCB board B-rep validation failed: ${firstIssue ?? 'invalid solid'}`);
  }

  const boardMesh = tessellateBrep(boardBrep);

  // Bounding box across all board regions
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const reg of regionEntries) {
    for (const [x, y] of reg.outerPoly) {
      if (x < minX) minX = x; if (y < minY) minY = y;
      if (x > maxX) maxX = x; if (y > maxY) maxY = y;
    }
  }
  const layers = buildLayerOverlays(raw, ox, oy, thicknessMM, outers, cutouts);
  const components = buildComponents3D(raw, ox, oy, thicknessMM, options, diagnostics);
  const keepouts: KicadPcbKeepout[] = [];
  let keepoutIdx = 0;
  for (const z of raw.zones) {
    if (!z.keepout || z.outline.length < 3) continue;
    keepoutIdx += 1;
    const rules: KicadKeepoutRules = z.keepoutRules ?? {
      tracks: 'not_allowed',
      vias: 'not_allowed',
      pads: 'not_allowed',
      copperpour: 'not_allowed',
      footprints: 'not_allowed',
    };
    keepouts.push({
      id: `keepout_${keepoutIdx}`,
      ...(z.name ? { name: z.name } : {}),
      layers: [...z.layers],
      outlineMM: z.outline.map(p => toCad(p, ox, oy)),
      rules,
      ...(rules.maxHeightMM !== undefined ? { maxHeightMM: rules.maxHeightMM } : {}),
    });
  }

  return {
    raw,
    originOffsetMM: [ox, oy],
    thicknessMM,
    boundsMM: { min: [minX, minY, 0], max: [maxX, maxY, thicknessMM] },
    boardBrep,
    boardRegionsBreps: prismaticBreps,
    boardCheck,
    boardMesh,
    profileRegions,
    holes: holeEntries.map(e => e.hole),
    keepouts,
    layers,
    components,
    diagnostics,
  };
}

/**
 * Parse and build 3D geometry synchronously from a KiCad `.kicad_pcb` file source.
 */
export function importKicadPcb(
  source: string,
  options: KicadPcbImportOptions = {},
): KicadPcbImportResult {
  const raw = parseKicadPcbRaw(source, {
    textVariables: options.textVariables,
    fileName: options.fileName,
  });
  return computeBoardImportFromRaw(raw, options);
}

/**
 * Parse and build 3D geometry asynchronously from a KiCad `.kicad_pcb` file source,
 * decompressing gzip/zlib KiCad 9 embedded 3D models via `DecompressionStream`.
 */
export async function importKicadPcbAsync(
  source: string,
  options: KicadPcbImportOptions = {},
): Promise<KicadPcbImportResult> {
  const raw = parseKicadPcbRaw(source, {
    textVariables: options.textVariables,
    fileName: options.fileName,
  });
  const embeddedFiles = raw.embeddedFiles.length
    ? await resolveEmbeddedFilesAsync(raw.embeddedFiles)
    : raw.embeddedFiles;
  return computeBoardImportFromRaw({ ...raw, embeddedFiles }, options);
}
