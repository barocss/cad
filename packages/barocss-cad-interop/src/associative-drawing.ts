// #1557: Associative 2D Engineering Drawings, Multi-View HLR Layout, GD&T Feature Control Frames,
// Section Hatching, BOM Tables, and Native DXF / SVG Sheet Export.
import type { Brep } from '@barocss/cad';
import {
  projectBrepHiddenLines,
  type BrepProjection,
  type HiddenLineOptions,
  type HiddenLineView,
  type ProjectedCurve,
  type ProjectedEdge,
  type ProjectedXY,
} from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad';
import { cross3 as cross, dot3 as dot, sub3 as sub, norm3 as unit } from '@barocss/cad';
import type { Point } from '@barocss/cad';
import {
  dxfHatchLines,
  writeDxf,
  type DxfDocument,
  type DxfEntity,
  type DxfHatchLoop,
  type DxfWriteOptions,
  type DxfWriteResult,
  type DxfXY,
} from '@barocss/cad';
import {
  distanceToVisiblePartOutlineSheetMM,
  explodedBalloonsToDxfEntities,
  prepareExplodedDrawingBreps,
  projectExplodeTrailsToViews,
  renderExplodedBalloonsSvg,
  resolveDrawingBalloons,
  type DrawingBalloonSpec,
  type ExplodedDrawingPartSnapshot,
  type ExplodedDrawingViewSnapshot,
  type ProjectedExplodeTrail2D,
  type ResolvedDrawingBalloon,
} from './exploded-drawing-balloons.js';

export {
  distanceToVisiblePartOutlineSheetMM,
  prepareExplodedDrawingBreps,
  projectExplodeTrailsToViews,
  resolveDrawingBalloons,
  type DrawingBalloonSpec,
  type ExplodedDrawingPartSnapshot,
  type ExplodedDrawingViewSnapshot,
  type ProjectedExplodeTrail2D,
  type ResolvedDrawingBalloon,
};

export type DrawingSheetSizeId = 'A4' | 'A3' | 'A2' | 'A1' | 'A0' | 'ANSI-A' | 'ANSI-B' | 'ANSI-C' | 'ANSI-D';

export interface DrawingSheetSpec {
  readonly id: DrawingSheetSizeId;
  readonly widthMM: number;
  readonly heightMM: number;
  readonly marginMM: number;
}

export const DRAWING_SHEET_SIZES: Readonly<Record<DrawingSheetSizeId, DrawingSheetSpec>> = {
  A4: { id: 'A4', widthMM: 297, heightMM: 210, marginMM: 10 },
  A3: { id: 'A3', widthMM: 420, heightMM: 297, marginMM: 10 },
  A2: { id: 'A2', widthMM: 594, heightMM: 420, marginMM: 10 },
  A1: { id: 'A1', widthMM: 841, heightMM: 594, marginMM: 15 },
  A0: { id: 'A0', widthMM: 1189, heightMM: 841, marginMM: 15 },
  'ANSI-A': { id: 'ANSI-A', widthMM: 279.4, heightMM: 215.9, marginMM: 10 },
  'ANSI-B': { id: 'ANSI-B', widthMM: 431.8, heightMM: 279.4, marginMM: 10 },
  'ANSI-C': { id: 'ANSI-C', widthMM: 558.8, heightMM: 431.8, marginMM: 12 },
  'ANSI-D': { id: 'ANSI-D', widthMM: 863.6, heightMM: 558.8, marginMM: 15 },
};

export type DrawingViewKind = 'front' | 'top' | 'right' | 'left' | 'back' | 'bottom' | 'iso';

export type DrawingProjectionStandard = 'third-angle' | 'first-angle';

export const STANDARD_VIEW_DIRECTIONS: Readonly<Record<DrawingViewKind, HiddenLineView>> = {
  front: { toward: [0, -1, 0], up: [0, 0, 1] },
  back: { toward: [0, 1, 0], up: [0, 0, 1] },
  top: { toward: [0, 0, 1], up: [0, 1, 0] },
  bottom: { toward: [0, 0, -1], up: [0, -1, 0] },
  right: { toward: [1, 0, 0], up: [0, 0, 1] },
  left: { toward: [-1, 0, 0], up: [0, 0, 1] },
  iso: { toward: [1, -1, 1], up: [0, 0, 1] },
};

export interface DrawingTitleBlock {
  readonly title: string;
  readonly partNumber?: string;
  readonly revision?: string;
  readonly material?: string;
  readonly drawnBy?: string;
  readonly date?: string;
  readonly unitsLabel?: string;
}

export interface DrawingBomEntry {
  readonly itemNumber: number;
  readonly partNumber: string;
  readonly description: string;
  readonly material?: string;
  readonly quantity: number;
}

export type DrawingDimensionSpec =
  | {
      readonly id: string;
      readonly view: DrawingViewKind;
      readonly kind: 'overall-width' | 'overall-height';
      readonly offsetMM?: number;
      readonly labelPrefix?: string;
      readonly tolerancePlusMM?: number;
      readonly toleranceMinusMM?: number;
    }
  | {
      readonly id: string;
      readonly view: DrawingViewKind;
      readonly kind: 'linear-x' | 'linear-y' | 'aligned';
      /** Persistent B-rep edge name (unique exact match or unique substring) for point A and point B. */
      readonly edgeA: string;
      readonly edgeB: string;
      readonly offsetMM?: number;
      readonly tolerancePlusMM?: number;
      readonly toleranceMinusMM?: number;
    }
  | {
      readonly id: string;
      readonly view: DrawingViewKind;
      readonly kind: 'diameter' | 'radius';
      /** Persistent B-rep circular edge name (unique exact match or unique substring). */
      readonly edge: string;
      readonly leaderAngleDeg?: number;
      readonly leaderLengthMM?: number;
      readonly tolerancePlusMM?: number;
      readonly toleranceMinusMM?: number;
    };

export interface ResolvedDrawingDimension {
  readonly id: string;
  readonly view: DrawingViewKind;
  readonly kind: DrawingDimensionSpec['kind'];
  readonly status: 'resolved' | 'dangling';
  readonly valueMM: number;
  readonly formattedText: string;
  readonly p1: ProjectedXY;
  readonly p2: ProjectedXY;
  readonly textAt: ProjectedXY;
  readonly lineAt: ProjectedXY;
  readonly diagnostic?: string;
}

export type GdtFcfCharacteristic =
  | 'flatness'
  | 'straightness'
  | 'circularity'
  | 'cylindricity'
  | 'profile-line'
  | 'profile-surface'
  | 'perpendicularity'
  | 'angularity'
  | 'parallelism'
  | 'position'
  | 'concentricity'
  | 'symmetry'
  | 'circular-runout'
  | 'total-runout';

export type GdtFcfModifier = 'MMC' | 'LMC' | 'RFS';

export interface GdtFcfDatumRef {
  readonly datum: string;
  readonly modifier?: GdtFcfModifier;
}

export interface GdtFeatureControlFrame {
  readonly id: string;
  readonly view: DrawingViewKind;
  readonly characteristic: GdtFcfCharacteristic;
  readonly toleranceMM: number;
  readonly diameterZone?: boolean;
  readonly materialCondition?: GdtFcfModifier;
  readonly datums?: readonly GdtFcfDatumRef[];
  /** Target point in view-local model coordinates (or edge name substring to attach leader). */
  readonly targetEdge?: string;
  readonly anchorOffsetMM?: ProjectedXY;
}

export interface DrawingDatumSymbol {
  readonly datum: string;
  readonly view: DrawingViewKind;
  readonly targetEdge?: string;
  readonly anchorOffsetMM?: ProjectedXY;
}

export interface DrawingSectionSpec {
  readonly id: string;
  readonly label: string;
  /** 3D point on the cutting plane. */
  readonly planeOrigin: Point;
  /** 3D outward unit normal of the cutting plane (viewer looks along +normal). */
  readonly planeNormal: Point;
  /** Up vector in the section view plane (default: [0, 0, 1] or [0, 1, 0]). */
  readonly up?: Point;
  /** Hatch angle in degrees (default: 45). */
  readonly hatchAngleDeg?: number;
  /** Hatch spacing in sheet mm (default: 3.0). */
  readonly hatchSpacingMM?: number;
}

export interface PlacedDrawingView {
  readonly kind: DrawingViewKind;
  readonly label: string;
  readonly scale: number;
  /** Sheet-space origin offset for projected 2D point p: sheetPt = [origin[0] + p[0]*scale, origin[1] + p[1]*scale]. */
  readonly originSheetMM: ProjectedXY;
  /** Bounding box in sheet coordinates [minX, minY, maxX, maxY]. */
  readonly boundsSheetMM: readonly [number, number, number, number];
  readonly projection: BrepProjection;
}

export interface PlacedSectionView {
  readonly id: string;
  readonly label: string;
  readonly scale: number;
  readonly originSheetMM: ProjectedXY;
  readonly boundsSheetMM: readonly [number, number, number, number];
  readonly loopsSheetMM: readonly (readonly ProjectedXY[])[];
  readonly hatchLinesSheetMM: readonly (readonly [ProjectedXY, ProjectedXY])[];
  readonly sectionAreaMM2: number;
}

export interface ResolvedGdtFrame {
  readonly id: string;
  readonly view: DrawingViewKind;
  readonly symbolUnicode: string;
  readonly cells: readonly string[];
  readonly leaderStartSheetMM: ProjectedXY;
  readonly boxOriginSheetMM: ProjectedXY;
  readonly boxWidthMM: number;
  readonly boxHeightMM: number;
}

export interface DrawingSheetInput {
  readonly breps: readonly Brep[];
  readonly sheetSize?: DrawingSheetSizeId;
  readonly projectionStandard?: DrawingProjectionStandard;
  /** Views to include (default: ['front', 'top', 'right', 'iso']). */
  readonly views?: readonly DrawingViewKind[];
  /** Explicit uniform drawing scale (e.g. 0.5 for 1:2); if omitted, auto-fits to standard engineering scale. */
  readonly scale?: number;
  readonly titleBlock?: DrawingTitleBlock;
  readonly dimensions?: readonly DrawingDimensionSpec[];
  readonly gdtFrames?: readonly GdtFeatureControlFrame[];
  readonly datums?: readonly DrawingDatumSymbol[];
  readonly sections?: readonly DrawingSectionSpec[];
  readonly bom?: readonly DrawingBomEntry[];
  /** Saved exploded view transform snapshot applied consistently to 2D HLR, sections, trails, and balloons (#4416). */
  readonly explodedSnapshot?: ExplodedDrawingViewSnapshot;
  /** Optional BOM item balloon specs (or `true` to auto-generate one balloon per `explodedSnapshot.parts` item). */
  readonly balloons?: boolean | readonly DrawingBalloonSpec[];
  readonly hiddenLineOptions?: HiddenLineOptions;
  /** Include hidden lines on orthographic views (default: true). */
  readonly showHiddenLines?: boolean;
}

export interface DrawingSheetResult {
  readonly sheet: DrawingSheetSpec;
  readonly projectionStandard: DrawingProjectionStandard;
  readonly scale: number;
  readonly scaleLabel: string;
  readonly titleBlock?: DrawingTitleBlock;
  readonly views: readonly PlacedDrawingView[];
  readonly sections: readonly PlacedSectionView[];
  readonly dimensions: readonly ResolvedDrawingDimension[];
  readonly gdtFrames: readonly ResolvedGdtFrame[];
  readonly datums: readonly { readonly datum: string; readonly atSheetMM: ProjectedXY; readonly leaderToSheetMM: ProjectedXY }[];
  readonly bom: readonly DrawingBomEntry[];
  readonly balloons?: readonly ResolvedDrawingBalloon[];
  readonly explodeTrails?: readonly ProjectedExplodeTrail2D[];
  readonly danglingDimensionCount: number;
  readonly danglingAnnotations: readonly { readonly kind: 'gdt' | 'datum'; readonly id: string; readonly view: DrawingViewKind; readonly targetEdge?: string }[];
}

const GDT_UNICODE: Readonly<Record<GdtFcfCharacteristic, string>> = {
  flatness: '⏥',
  straightness: '⏤',
  circularity: '○',
  cylindricity: '⌭',
  'profile-line': '⌒',
  'profile-surface': '⌓',
  perpendicularity: '⊥',
  angularity: '∠',
  parallelism: '∥',
  position: '⌖',
  concentricity: '◎',
  symmetry: '⌯',
  'circular-runout': '↗',
  'total-runout': '⌰',
};

const MODIFIER_SYMBOL: Readonly<Record<GdtFcfModifier, string>> = {
  MMC: 'Ⓜ',
  LMC: 'Ⓛ',
  RFS: '',
};

const STANDARD_SCALES = [10, 5, 2, 1, 0.5, 0.25, 0.2, 0.1, 0.05, 0.02, 0.01];

function formatScaleLabel(scale: number): string {
  if (scale >= 1) {
    const r = Math.round(scale * 100) / 100;
    return `${r}:1`;
  }
  const inv = Math.round((1 / scale) * 100) / 100;
  return `1:${inv}`;
}

function chooseStandardScale(rawScale: number): number {
  for (const s of STANDARD_SCALES) {
    if (s <= rawScale) return s;
  }
  return Math.max(0.001, rawScale);
}

function edgeMidpoint2D(edge: ProjectedEdge): ProjectedXY | null {
  for (const p of edge.pieces) {
    const c = p.curve;
    if (c.kind === 'line') return [0.5 * (c.a[0] + c.b[0]), 0.5 * (c.a[1] + c.b[1])];
    if (c.kind === 'arc') {
      const tm = 0.5 * (c.t0 + c.t1);
      return [
        c.center[0] + c.u[0] * Math.cos(tm) + c.v[0] * Math.sin(tm),
        c.center[1] + c.u[1] * Math.cos(tm) + c.v[1] * Math.sin(tm),
      ];
    }
    if (c.kind === 'polyline' && c.points.length > 0) {
      return c.points[Math.floor(c.points.length / 2)];
    }
  }
  return null;
}

function findMatchingEdge(proj: BrepProjection, query: string): ProjectedEdge | null {
  if (!query) return null;
  const exact = proj.edges.filter(e => e.name === query);
  const matches = exact.length ? exact : proj.edges.filter(e => e.name.includes(query));
  return matches.length === 1 ? matches[0] : null;
}

function toSheet(view: PlacedDrawingView, pt: ProjectedXY): ProjectedXY {
  return [view.originSheetMM[0] + pt[0] * view.scale, view.originSheetMM[1] + pt[1] * view.scale];
}

function formatDimValue(valueMM: number, prefix = '', plus?: number, minus?: number): string {
  const base = `${prefix}${valueMM.toFixed(2)}`;
  if (plus !== undefined && minus !== undefined) {
    if (Math.abs(plus - minus) < 1e-6) return `${base} ±${plus.toFixed(2)}`;
    return `${base} +${plus.toFixed(2)}/-${minus.toFixed(2)}`;
  }
  return base;
}

/**
 * Slices a set of B-rep solids with a 3D plane (origin, normal) by intersecting tessellated triangles
 * and chaining intersection segments into closed 2D section loops in the plane's local (u, v) frame.
 */
function sliceBrepsWithPlane(
  breps: readonly Brep[],
  origin: Point,
  normalIn: Point,
  upHint?: Point,
): { readonly loops2D: readonly (readonly ProjectedXY[])[]; readonly areaMM2: number } {
  const n = unit(normalIn);
  const upRef: Point = upHint ?? (Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0]);
  const right = unit(cross(upRef, n));
  const up = cross(n, right);

  const project2 = (p: Point): ProjectedXY => {
    const d = sub(p, origin);
    return [dot(d, right), dot(d, up)];
  };

  const segments: [ProjectedXY, ProjectedXY][] = [];
  for (const b of breps) {
    const mesh = tessellateBrep(b);
    const pos = mesh.positions;
    const idx = mesh.indices;
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
      const p0: Point = [pos[i0], pos[i0 + 1], pos[i0 + 2]];
      const p1: Point = [pos[i1], pos[i1 + 1], pos[i1 + 2]];
      const p2: Point = [pos[i2], pos[i2 + 1], pos[i2 + 2]];
      const d0 = dot(sub(p0, origin), n);
      const d1 = dot(sub(p1, origin), n);
      const d2 = dot(sub(p2, origin), n);

      // Strict half-space partitioning (d >= 0 vs d < 0) eliminates duplicate/missing
      // crossings when mesh vertices lie exactly on the cutting plane (e.g. bore centerlines).
      const s0 = d0 >= 0;
      const s1 = d1 >= 0;
      const s2 = d2 >= 0;
      if (s0 === s1 && s1 === s2) continue;

      const hits: Point[] = [];
      const interp = (a: Point, da: number, bPt: Point, db: number): Point => {
        const denom = da - db;
        const f = Math.abs(denom) > 1e-15 ? da / denom : 0.5;
        return [a[0] + f * (bPt[0] - a[0]), a[1] + f * (bPt[1] - a[1]), a[2] + f * (bPt[2] - a[2])];
      };
      if (s0 !== s1) hits.push(interp(p0, d0, p1, d1));
      if (s1 !== s2) hits.push(interp(p1, d1, p2, d2));
      if (s2 !== s0) hits.push(interp(p2, d2, p0, d0));
      if (hits.length === 2) {
        const a2 = project2(hits[0]);
        const b2 = project2(hits[1]);
        if (Math.hypot(b2[0] - a2[0], b2[1] - a2[1]) > 1e-6) {
          segments.push([a2, b2]);
        }
      }
    }
  }

  // Chain 2D segments into closed loops using distance-based endpoint matching (avoids grid-boundary splits)
  const stitchTol = 2e-2;
  const stitchTol2 = stitchTol * stitchTol;
  const dist2 = (a: ProjectedXY, b: ProjectedXY) => {
    const dx = a[0] - b[0], dy = a[1] - b[1];
    return dx * dx + dy * dy;
  };
  const used = new Uint8Array(segments.length);
  const loops2D: ProjectedXY[][] = [];
  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const chain: ProjectedXY[] = [segments[i][0], segments[i][1]];
    let guard = 0;
    while (guard++ < segments.length) {
      const tail = chain[chain.length - 1];
      if (chain.length >= 4 && dist2(chain[0], tail) <= stitchTol2) break;
      let bestIdx = -1;
      let bestD2 = stitchTol2;
      let bestPickB = true;
      for (let j = 0; j < segments.length; j++) {
        if (used[j]) continue;
        const [sa, sb] = segments[j];
        const da = dist2(sa, tail);
        if (da <= bestD2) { bestD2 = da; bestIdx = j; bestPickB = true; }
        const db = dist2(sb, tail);
        if (db <= bestD2) { bestD2 = db; bestIdx = j; bestPickB = false; }
      }
      if (bestIdx < 0) break;
      used[bestIdx] = 1;
      chain.push(bestPickB ? segments[bestIdx][1] : segments[bestIdx][0]);
    }
    if (chain.length >= 4 && dist2(chain[0], chain[chain.length - 1]) <= stitchTol2) {
      chain.pop();
      loops2D.push(chain);
    }
  }

  // Total section area (even-odd signed area sum)
  let totalArea = 0;
  const signedAreas = loops2D.map(loop => {
    let s = 0;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return 0.5 * s;
  });
  // Use the same even–odd nesting rule as the hatch. Disjoint material islands each add
  // area; only a loop inside an odd number of other loops removes material.
  const inside = ([x, y]: ProjectedXY, loop: readonly ProjectedXY[]): boolean => {
    let hit = false;
    for (let i = 0; i < loop.length; i++) {
      const [ax, ay] = loop[i], [bx, by] = loop[(i + 1) % loop.length];
      if ((ay > y) !== (by > y) && x < ax + (y - ay) * (bx - ax) / (by - ay)) hit = !hit;
    }
    return hit;
  };
  for (let i = 0; i < loops2D.length; i++) {
    const area = Math.abs(signedAreas[i]);
    const depth = loops2D.filter((loop, j) => i !== j && Math.abs(signedAreas[j]) > area && inside(loops2D[i][0], loop)).length;
    totalArea += depth % 2 === 0 ? area : -area;
  }

  return { loops2D, areaMM2: totalArea };
}

/**
 * Generates a complete associative 2D engineering drawing sheet from one or more 3D B-rep solids:
 * multi-view HLR projections (third-angle / first-angle), auto-scaled sheet layout, associative
 * dimensions, ASME Y14.5 / ISO 1101 GD&T feature control frames, cross-section hatching, and BOM.
 */
export function buildDrawingSheet(input: DrawingSheetInput): DrawingSheetResult {
  const sheet = DRAWING_SHEET_SIZES[input.sheetSize ?? 'A3'];
  const standard: DrawingProjectionStandard = input.projectionStandard ?? 'third-angle';
  const viewKinds: readonly DrawingViewKind[] = input.views && input.views.length > 0
    ? input.views
    : ['front', 'top', 'right', 'iso'];

  // 1. Project every requested view with exact B-rep HLR (applying saved exploded snapshot when present)
  const explodedPrep = input.explodedSnapshot ? prepareExplodedDrawingBreps(input.explodedSnapshot) : null;
  const effectiveBreps: readonly Brep[] = explodedPrep ? explodedPrep.breps : input.breps;
  const effectiveHlrOptions: HiddenLineOptions | undefined = explodedPrep
    ? { ...input.hiddenLineOptions, prefixes: explodedPrep.prefixes }
    : input.hiddenLineOptions;
  const rawProjs = new Map<DrawingViewKind, BrepProjection>();
  for (const kind of viewKinds) {
    rawProjs.set(kind, projectBrepHiddenLines(effectiveBreps, STANDARD_VIEW_DIRECTIONS[kind], effectiveHlrOptions));
  }

  // 2. Compute usable drawing area (excluding border and bottom-right title block)
  const m = sheet.marginMM;
  const usableW = sheet.widthMM - 2 * m;
  const usableH = sheet.heightMM - 2 * m;
  const titleBlockH = 38;
  const layoutMinX = m + 12;
  const layoutMinY = m + titleBlockH + 10;
  const layoutW = usableW - 24;
  const layoutH = usableH - titleBlockH - 22;

  // Estimate model extents across primary orthographic views
  const dimsOf = (k: DrawingViewKind) => {
    const p = rawProjs.get(k);
    if (!p) return { w: 0, h: 0 };
    return { w: Math.max(1e-3, p.max[0] - p.min[0]), h: Math.max(1e-3, p.max[1] - p.min[1]) };
  };
  const frontD = dimsOf('front');
  const topD = dimsOf('top');
  const sideD = rawProjs.has('right') ? dimsOf('right') : dimsOf('left');
  const isoD = dimsOf('iso');

  const colsW = Math.max(frontD.w, topD.w) + Math.max(sideD.w, isoD.w) + 1e-3;
  const rowsH = Math.max(frontD.h, sideD.h) + Math.max(topD.h, isoD.h) + 1e-3;

  const gapMM = 28;
  const rawScale = Math.min(
    (layoutW - gapMM) / Math.max(1e-3, colsW),
    (layoutH - gapMM) / Math.max(1e-3, rowsH),
  );
  const scale = input.scale ?? chooseStandardScale(rawScale * 0.85);

  // 3. Place views in canonical third-angle or first-angle orthographic alignment
  const views: PlacedDrawingView[] = [];
  const placedMap = new Map<DrawingViewKind, PlacedDrawingView>();

  const col0W = Math.max(frontD.w, topD.w) * scale;
  const row0H = Math.max(frontD.h, sideD.h) * scale;
  const topH = topD.h * scale;

  const placeView = (kind: DrawingViewKind, centerSheetX: number, centerSheetY: number) => {
    const proj = rawProjs.get(kind);
    if (!proj) return;
    const midX = 0.5 * (proj.min[0] + proj.max[0]);
    const midY = 0.5 * (proj.min[1] + proj.max[1]);
    const originX = centerSheetX - midX * scale;
    const originY = centerSheetY - midY * scale;
    const b: [number, number, number, number] = [
      originX + proj.min[0] * scale,
      originY + proj.min[1] * scale,
      originX + proj.max[0] * scale,
      originY + proj.max[1] * scale,
    ];
    const placed: PlacedDrawingView = {
      kind,
      label: kind.toUpperCase(),
      scale,
      originSheetMM: [originX, originY],
      boundsSheetMM: b,
      projection: proj,
    };
    views.push(placed);
    placedMap.set(kind, placed);
  };

  // Third-angle: Top above Front, Right to right of Front.
  // First-angle: Top below Front, Right to left of Front.
  const frontCX = layoutMinX + col0W * 0.5 + 10;
  const frontCY = standard === 'third-angle'
    ? layoutMinY + row0H * 0.5 + 8
    : layoutMinY + topH + gapMM + row0H * 0.5 + 8;

  for (const kind of viewKinds) {
    if (kind === 'front') {
      placeView('front', frontCX, frontCY);
    } else if (kind === 'top') {
      const cy = standard === 'third-angle'
        ? frontCY + row0H * 0.5 + gapMM + topH * 0.5
        : frontCY - row0H * 0.5 - gapMM - topH * 0.5;
      placeView('top', frontCX, cy);
    } else if (kind === 'right') {
      const d = dimsOf('right');
      const cx = standard === 'third-angle'
        ? frontCX + col0W * 0.5 + gapMM + d.w * scale * 0.5
        : frontCX - col0W * 0.5 - gapMM - d.w * scale * 0.5;
      placeView('right', cx, frontCY);
    } else if (kind === 'left') {
      const d = dimsOf('left');
      const cx = standard === 'third-angle'
        ? frontCX - col0W * 0.5 - gapMM - d.w * scale * 0.5
        : frontCX + col0W * 0.5 + gapMM + d.w * scale * 0.5;
      placeView('left', cx, frontCY);
    } else if (kind === 'iso') {
      const d = dimsOf('iso');
      const cx = frontCX + col0W * 0.5 + gapMM + Math.max(sideD.w, d.w) * scale * 0.5;
      const cy = frontCY + row0H * 0.5 + gapMM + Math.max(topD.h, d.h) * scale * 0.5;
      placeView('iso', cx, cy);
    } else if (kind === 'bottom') {
      const d = dimsOf('bottom');
      placeView('bottom', frontCX, frontCY - row0H * 0.5 - gapMM - d.h * scale * 0.5);
    } else if (kind === 'back') {
      const d = dimsOf('back');
      placeView('back', frontCX + col0W + 2 * gapMM + d.w * scale * 0.5, frontCY);
    }
  }

  // 4. Cross-section views with ANSI31 hatching
  const sections: PlacedSectionView[] = [];
  const sectionGap = 16;
  const occupied = views.map(v => v.boundsSheetMM);
  // Reserve the title/BOM row even when current views leave that corner empty.
  const sectionFloor = Math.max(layoutMinY, m + 38 + (input.bom?.length ? 4 + 6 * (1 + input.bom.length) : 0) + sectionGap);
  const sectionRight = sheet.widthMM - m - 12;
  const sectionTop = sheet.heightMM - m - 12;
  for (const sec of input.sections ?? []) {
    const sliced = sliceBrepsWithPlane(effectiveBreps, sec.planeOrigin, sec.planeNormal, sec.up);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const lp of sliced.loops2D) {
      for (const [x, y] of lp) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 0; maxY = 0; }
    const w = (maxX - minX) * scale, h = (maxY - minY) * scale;
    const preferredX = layoutMinX + layoutW * 0.72 - w / 2;
    const preferredY = Math.max(sectionFloor, layoutMinY + layoutH * 0.35 - h / 2);
    const xs = [preferredX, layoutMinX, sectionRight - w, ...occupied.map(b => b[2] + sectionGap)];
    const ys = [preferredY, sectionFloor, ...occupied.map(b => b[3] + sectionGap)];
    const spots = ys.flatMap(y => xs.map(x => [x, y] as const));
    const spot = spots.find(([x, y]) =>
      x >= layoutMinX && y >= sectionFloor && x + w <= sectionRight && y + h <= sectionTop
      && occupied.every(b => x + w + sectionGap <= b[0] || x >= b[2] + sectionGap
        || y + h + sectionGap <= b[1] || y >= b[3] + sectionGap));
    if (!spot) throw new RangeError(`Section '${sec.id}' does not fit; use a larger sheet or smaller scale`);
    const ox = spot[0] - minX * scale;
    const oy = spot[1] - minY * scale;
    const loopsSheet: ProjectedXY[][] = sliced.loops2D.map(lp =>
      lp.map(([x, y]): ProjectedXY => [ox + x * scale, oy + y * scale]),
    );
    const dxfLoops: DxfHatchLoop[] = loopsSheet.map(pts => ({ points: pts }));
    const hatchAngle = sec.hatchAngleDeg ?? 45, hatchSpacing = sec.hatchSpacingMM ?? 3;
    if (!Number.isFinite(hatchAngle) || !Number.isFinite(hatchSpacing) || hatchSpacing <= 0) {
      throw new RangeError(`Section '${sec.id}' needs a finite hatch angle and positive finite spacing`);
    }
    // Bound synchronous work, including spacing values so small that the scan index stalls.
    if (4 * scale * Math.max(Math.abs(minX), Math.abs(maxX), Math.abs(minY), Math.abs(maxY)) / hatchSpacing > 100_000) {
      throw new RangeError(`Section '${sec.id}' exceeds the hatch density limit`);
    }
    const hatchLines = dxfLoops.length > 0
      ? dxfHatchLines(dxfLoops, hatchAngle, hatchSpacing, [ox, oy])
      : [];
    const bounds: [number, number, number, number] = [
      ox + minX * scale,
      oy + minY * scale,
      ox + maxX * scale,
      oy + maxY * scale,
    ];
    sections.push({
      id: sec.id,
      label: `SECTION ${sec.label}-${sec.label}`,
      scale,
      originSheetMM: [ox, oy],
      boundsSheetMM: bounds,
      loopsSheetMM: loopsSheet,
      hatchLinesSheetMM: hatchLines,
      sectionAreaMM2: sliced.areaMM2,
    });
    occupied.push(bounds);
  }

  // 5. Resolve associative dimensions against projected HLR geometry
  const dimensions: ResolvedDrawingDimension[] = [];
  for (const dim of input.dimensions ?? []) {
    const pv = placedMap.get(dim.view);
    if (!pv) {
      dimensions.push({
        id: dim.id, view: dim.view, kind: dim.kind, status: 'dangling',
        valueMM: 0, formattedText: '?', p1: [0, 0], p2: [0, 0], textAt: [0, 0], lineAt: [0, 0],
        diagnostic: `View '${dim.view}' is not present on sheet`,
      });
      continue;
    }
    if (dim.kind === 'overall-width') {
      const off = dim.offsetMM ?? 10;
      const val = pv.projection.max[0] - pv.projection.min[0];
      const p1: ProjectedXY = [pv.boundsSheetMM[0], pv.boundsSheetMM[3]];
      const p2: ProjectedXY = [pv.boundsSheetMM[2], pv.boundsSheetMM[3]];
      const ly = pv.boundsSheetMM[3] + off;
      dimensions.push({
        id: dim.id, view: dim.view, kind: dim.kind, status: 'resolved',
        valueMM: val,
        formattedText: formatDimValue(val, dim.labelPrefix ?? '', dim.tolerancePlusMM, dim.toleranceMinusMM),
        p1, p2, lineAt: [0.5 * (p1[0] + p2[0]), ly], textAt: [0.5 * (p1[0] + p2[0]), ly + 2.5],
      });
    } else if (dim.kind === 'overall-height') {
      const off = dim.offsetMM ?? 10;
      const val = pv.projection.max[1] - pv.projection.min[1];
      const p1: ProjectedXY = [pv.boundsSheetMM[2], pv.boundsSheetMM[1]];
      const p2: ProjectedXY = [pv.boundsSheetMM[2], pv.boundsSheetMM[3]];
      const lx = pv.boundsSheetMM[2] + off;
      dimensions.push({
        id: dim.id, view: dim.view, kind: dim.kind, status: 'resolved',
        valueMM: val,
        formattedText: formatDimValue(val, dim.labelPrefix ?? '', dim.tolerancePlusMM, dim.toleranceMinusMM),
        p1, p2, lineAt: [lx, 0.5 * (p1[1] + p2[1])], textAt: [lx + 3, 0.5 * (p1[1] + p2[1])],
      });
    } else if (dim.kind === 'diameter' || dim.kind === 'radius') {
      const edge = findMatchingEdge(pv.projection, dim.edge);
      if (!edge || !edge.circle) {
        dimensions.push({
          id: dim.id, view: dim.view, kind: dim.kind, status: 'dangling',
          valueMM: 0, formattedText: '?', p1: [0, 0], p2: [0, 0], textAt: [0, 0], lineAt: [0, 0],
          diagnostic: `Circular edge '${dim.edge}' not found in '${dim.view}' view`,
        });
        continue;
      }
      const r = edge.circle.nominalRadius ?? edge.circle.radius;
      const val = dim.kind === 'diameter' ? 2 * r : r;
      const cProj: ProjectedXY = [
        dot(edge.circle.center, pv.projection.right),
        dot(edge.circle.center, pv.projection.up),
      ];
      const cSheet = toSheet(pv, cProj);
      const ang = ((dim.leaderAngleDeg ?? 45) * Math.PI) / 180;
      const rSheet = r * pv.scale;
      const rim: ProjectedXY = [cSheet[0] + rSheet * Math.cos(ang), cSheet[1] + rSheet * Math.sin(ang)];
      const opp: ProjectedXY = [cSheet[0] - rSheet * Math.cos(ang), cSheet[1] - rSheet * Math.sin(ang)];
      const leaderLen = dim.leaderLengthMM ?? 12;
      const textAt: ProjectedXY = [rim[0] + leaderLen * Math.cos(ang), rim[1] + leaderLen * Math.sin(ang)];
      dimensions.push({
        id: dim.id, view: dim.view, kind: dim.kind, status: 'resolved',
        valueMM: val,
        formattedText: formatDimValue(val, dim.kind === 'diameter' ? 'Ø' : 'R', dim.tolerancePlusMM, dim.toleranceMinusMM),
        p1: dim.kind === 'diameter' ? opp : cSheet,
        p2: rim,
        lineAt: rim,
        textAt,
      });
    } else if (dim.kind === 'linear-x' || dim.kind === 'linear-y' || dim.kind === 'aligned') {
      const off = dim.offsetMM ?? 10;
      const eA = findMatchingEdge(pv.projection, dim.edgeA);
      const eB = findMatchingEdge(pv.projection, dim.edgeB);
      const mA = eA ? edgeMidpoint2D(eA) : null;
      const mB = eB ? edgeMidpoint2D(eB) : null;
      if (!mA || !mB) {
        dimensions.push({
          id: dim.id, view: dim.view, kind: dim.kind, status: 'dangling',
          valueMM: 0, formattedText: '?', p1: [0, 0], p2: [0, 0], textAt: [0, 0], lineAt: [0, 0],
          diagnostic: `Edge reference '${!mA ? dim.edgeA : dim.edgeB}' not found in '${dim.view}' view`,
        });
        continue;
      }
      const val = dim.kind === 'linear-x'
        ? Math.abs(mB[0] - mA[0])
        : dim.kind === 'linear-y'
          ? Math.abs(mB[1] - mA[1])
          : Math.hypot(mB[0] - mA[0], mB[1] - mA[1]);
      const p1 = toSheet(pv, mA);
      const p2 = toSheet(pv, mB);
      const lineAt: ProjectedXY = dim.kind === 'linear-x'
        ? [0.5 * (p1[0] + p2[0]), Math.max(p1[1], p2[1]) + off]
        : dim.kind === 'linear-y'
          ? [Math.max(p1[0], p2[0]) + off, 0.5 * (p1[1] + p2[1])]
          : [0.5 * (p1[0] + p2[0]), 0.5 * (p1[1] + p2[1]) + off];
      dimensions.push({
        id: dim.id, view: dim.view, kind: dim.kind, status: 'resolved',
        valueMM: val,
        formattedText: formatDimValue(val, '', dim.tolerancePlusMM, dim.toleranceMinusMM),
        p1, p2, lineAt, textAt: [lineAt[0], lineAt[1] + 2.5],
      });
    }
  }

  // 6. Resolve GD&T Feature Control Frames
  const gdtFrames: ResolvedGdtFrame[] = [];
  const danglingAnnotations: DrawingSheetResult['danglingAnnotations'][number][] = [];
  const targetsOn = (view: DrawingViewKind, target: string | undefined, fallback: (p: PlacedDrawingView) => ProjectedXY): ProjectedXY | null => {
    const placed = placedMap.get(view);
    if (!placed) return null;
    if (target === undefined) return fallback(placed);
    const edge = findMatchingEdge(placed.projection, target);
    const midpoint = edge ? edgeMidpoint2D(edge) : null;
    return midpoint ? toSheet(placed, midpoint) : null;
  };
  for (let i = 0; i < (input.gdtFrames ?? []).length; i++) {
    const f = input.gdtFrames![i];

    const sym = GDT_UNICODE[f.characteristic];
    const tolStr = `${f.diameterZone ? 'Ø' : ''}${f.toleranceMM.toFixed(3)}${f.materialCondition ? MODIFIER_SYMBOL[f.materialCondition] : ''}`;
    const cells: string[] = [sym, tolStr];
    for (const d of f.datums ?? []) {
      cells.push(`${d.datum}${d.modifier ? MODIFIER_SYMBOL[d.modifier] : ''}`);
    }
    const anchor = targetsOn(f.view, f.targetEdge, pv => [pv.boundsSheetMM[2], pv.boundsSheetMM[3] - 6 * i]);
    if (!anchor) {
      danglingAnnotations.push({ kind: 'gdt', id: f.id, view: f.view, targetEdge: f.targetEdge });
      continue;
    }
    const off = f.anchorOffsetMM ?? [14, 10 + i * 9];
    const boxOrigin: ProjectedXY = [anchor[0] + off[0], anchor[1] + off[1]];
    const boxHeightMM = 7;
    const boxWidthMM = cells.reduce((s, c, ci) => s + (ci === 0 ? 8 : Math.max(10, c.length * 2.8 + 4)), 0);
    gdtFrames.push({
      id: f.id,
      view: f.view,
      symbolUnicode: sym,
      cells,
      leaderStartSheetMM: anchor,
      boxOriginSheetMM: boxOrigin,
      boxWidthMM,
      boxHeightMM,
    });
  }

  // 7. Resolve Datum Feature Symbols
  const datums: { readonly datum: string; readonly atSheetMM: ProjectedXY; readonly leaderToSheetMM: ProjectedXY }[] = [];
  for (let i = 0; i < (input.datums ?? []).length; i++) {
    const d = input.datums![i];
    const anchor = targetsOn(d.view, d.targetEdge, pv => [pv.boundsSheetMM[0], pv.boundsSheetMM[1]]);
    if (!anchor) {
      danglingAnnotations.push({ kind: 'datum', id: d.datum, view: d.view, targetEdge: d.targetEdge });
      continue;
    }
    const off = d.anchorOffsetMM ?? [0, -10];
    datums.push({
      datum: d.datum,
      leaderToSheetMM: anchor,
      atSheetMM: [anchor[0] + off[0], anchor[1] + off[1]],
    });
  }

  const balloonSpecs: readonly DrawingBalloonSpec[] =
    Array.isArray(input.balloons)
      ? input.balloons
      : input.balloons === true && input.explodedSnapshot
        ? input.explodedSnapshot.parts.map((p, idx) => ({
            itemNumber: p.itemNumber ?? idx + 1,
            partId: p.partId,
          }))
        : [];
  const balloons = resolveDrawingBalloons({ specs: balloonSpecs, views, sheet });
  const explodeTrails = explodedPrep
    ? projectExplodeTrailsToViews(explodedPrep.trailEndpoints3D, views, STANDARD_VIEW_DIRECTIONS)
    : [];

  return {
    sheet,
    projectionStandard: standard,
    scale,
    scaleLabel: formatScaleLabel(scale),
    titleBlock: input.titleBlock ?? { title: '' },
    views,
    sections,
    dimensions,
    gdtFrames,
    datums,
    bom: input.bom ?? [],
    balloons,
    explodeTrails,
    danglingDimensionCount: dimensions.filter(d => d.status === 'dangling').length,
    danglingAnnotations,
  };
}

// Use the same dimension segments for both formats. The old two converging
// lines implied a triangular distance instead of projecting onto a dimension line.
function drawingDimensionSegments(d: ResolvedDrawingDimension): readonly (readonly [ProjectedXY, ProjectedXY])[] {
  let a: ProjectedXY, b: ProjectedXY;
  if (d.kind === 'radius' || d.kind === 'diameter') return [[d.p1, d.p2], [d.p2, d.textAt]];
  if (d.kind === 'overall-width' || d.kind === 'linear-x') {
    a = [d.p1[0], d.lineAt[1]]; b = [d.p2[0], d.lineAt[1]];
  } else if (d.kind === 'overall-height' || d.kind === 'linear-y') {
    a = [d.lineAt[0], d.p1[1]]; b = [d.lineAt[0], d.p2[1]];
  } else {
    const x = d.p2[0] - d.p1[0], y = d.p2[1] - d.p1[1], length = Math.hypot(x, y);
    if (length === 0) return [];
    const nx = -y / length, ny = x / length;
    const offset = (d.lineAt[0] - d.p1[0]) * nx + (d.lineAt[1] - d.p1[1]) * ny;
    a = [d.p1[0] + offset * nx, d.p1[1] + offset * ny];
    b = [d.p2[0] + offset * nx, d.p2[1] + offset * ny];
  }
  return [[d.p1, a], [d.p2, b], [a, b]];
}

/** Converts a projected 2D curve into DXF entities on the target layer in sheet space. */
function projectedCurveToDxf(curve: ProjectedCurve, view: PlacedDrawingView, layer: string): DxfEntity[] {
  const s = view.scale;
  const ox = view.originSheetMM[0], oy = view.originSheetMM[1];
  const mapPt = (p: ProjectedXY): DxfXY => [ox + p[0] * s, oy + p[1] * s];

  if (curve.kind === 'line') {
    return [{ type: 'line', a: mapPt(curve.a), b: mapPt(curve.b), layer }];
  }
  if (curve.kind === 'polyline') {
    if (curve.points.length < 2) return [];
    return [{ type: 'lwpolyline', points: curve.points.map(mapPt), layer }];
  }
  // Arc / Ellipse: sample cleanly into an LWPOLYLINE (or CIRCLE when full orthogonal circle)
  const lu = Math.hypot(curve.u[0], curve.u[1]) * s;
  const lv = Math.hypot(curve.v[0], curve.v[1]) * s;
  const dotUV = (curve.u[0] * curve.v[0] + curve.u[1] * curve.v[1]) * s * s;
  const full = Math.abs(curve.t1 - curve.t0) >= 2 * Math.PI - 1e-4;
  if (full && Math.abs(lu - lv) <= 1e-4 * Math.max(1, lu) && Math.abs(dotUV) <= 1e-4 * lu * lv) {
    return [{ type: 'circle', center: mapPt(curve.center), radius: 0.5 * (lu + lv), layer }];
  }
  const nSegs = Math.max(8, Math.min(96, Math.ceil(Math.abs(curve.t1 - curve.t0) / (Math.PI / 18))));
  const pts: DxfXY[] = [];
  for (let i = 0; i <= nSegs; i++) {
    const t = curve.t0 + ((curve.t1 - curve.t0) * i) / nSegs;
    const x = ox + (curve.center[0] + curve.u[0] * Math.cos(t) + curve.v[0] * Math.sin(t)) * s;
    const y = oy + (curve.center[1] + curve.u[1] * Math.cos(t) + curve.v[1] * Math.sin(t)) * s;
    pts.push([x, y]);
  }
  return [{ type: 'lwpolyline', points: pts, closed: full, layer }];
}

type DrawingAnnotationMark = Extract<DxfEntity, { type: 'line' | 'text' | 'lwpolyline' }>;

function drawingDatumMarks(d: DrawingSheetResult['datums'][number]): readonly DrawingAnnotationMark[] {
  const [x, y] = d.atSheetMM;
  return [
    { type: 'line', a: d.leaderToSheetMM, b: d.atSheetMM, layer: 'GDT' },
    { type: 'lwpolyline', points: [[x - 3.5, y - 3.5], [x + 3.5, y - 3.5], [x + 3.5, y + 3.5], [x - 3.5, y + 3.5]],
      closed: true, layer: 'GDT' },
    { type: 'text', at: [x, y - 1.5], height: 2.8, text: d.datum, align: 'center', layer: 'GDT' },
  ];
}

function drawingTitleBlockBounds(sheet: DrawingSheetSpec) {
  const { widthMM, marginMM } = sheet;
  const tbW = Math.min(130, (widthMM - 2 * marginMM) * 0.45);
  return { tbW, tbH: 34, tbX: widthMM - marginMM - tbW, tbY: marginMM };
}

function drawingBomMarks(drawing: DrawingSheetResult): readonly DrawingAnnotationMark[] {
  const { tbX, tbY, tbW, tbH } = drawingTitleBlockBounds(drawing.sheet);
  const entities: DrawingAnnotationMark[] = [];
  if (drawing.bom.length > 0) {
    const rowH = 6;
    const bomY0 = tbY + tbH + 4;
    const bomH = (drawing.bom.length + 1) * rowH;
    entities.push({
      type: 'lwpolyline',
      points: [[tbX, bomY0], [tbX + tbW, bomY0], [tbX + tbW, bomY0 + bomH], [tbX, bomY0 + bomH]],
      closed: true,
      layer: 'BOM',
    });
    entities.push({
      type: 'text',
      at: [tbX + 2, bomY0 + bomH - 4.2],
      height: 2.4,
      text: 'ITEM | PART NO | DESCRIPTION | QTY',
      layer: 'BOM',
    });
    drawing.bom.forEach((row, ri) => {
      const ry = bomY0 + bomH - (ri + 2) * rowH;
      entities.push({ type: 'line', a: [tbX, ry + rowH], b: [tbX + tbW, ry + rowH], layer: 'BOM' });
      entities.push({
        type: 'text',
        at: [tbX + 2, ry + 1.8],
        height: 2.2,
        text: `${row.itemNumber} | ${row.partNumber} | ${row.description} | ${row.quantity}`,
        layer: 'BOM',
      });
    });
  }
  return entities;
}

/**
 * Converts a `DrawingSheetResult` into a standards-compliant `DxfDocument` with dedicated CAD layers
 * (VISIBLE, HIDDEN, DIM, GDT, HATCH, BORDER, TITLEBLOCK, BOM).
 */
export function drawingSheetToDxfDocument(drawing: DrawingSheetResult, showHiddenLines = true): DxfDocument {
  const entities: DxfEntity[] = [];
  const { widthMM: W, heightMM: H, marginMM: M } = drawing.sheet;

  // 1. Sheet border
  entities.push({
    type: 'lwpolyline',
    points: [[M, M], [W - M, M], [W - M, H - M], [M, H - M]],
    closed: true,
    layer: 'BORDER',
  });

  // 2. Title block (bottom-right)
  const { tbX, tbY, tbW, tbH } = drawingTitleBlockBounds(drawing.sheet);
  entities.push({
    type: 'lwpolyline',
    points: [[tbX, tbY], [tbX + tbW, tbY], [tbX + tbW, tbY + tbH], [tbX, tbY + tbH]],
    closed: true,
    layer: 'TITLEBLOCK',
  });
  entities.push({ type: 'line', a: [tbX, tbY + 12], b: [tbX + tbW, tbY + 12], layer: 'TITLEBLOCK' });
  entities.push({ type: 'line', a: [tbX, tbY + 23], b: [tbX + tbW, tbY + 23], layer: 'TITLEBLOCK' });
  const tb = drawing.titleBlock ?? { title: '' };
  entities.push({ type: 'text', at: [tbX + 4, tbY + 26], height: 4.0, text: tb.title ?? '', layer: 'TITLEBLOCK' });
  entities.push({
    type: 'text',
    at: [tbX + 4, tbY + 15],
    height: 2.8,
    text: `P/N: ${tb.partNumber ?? '-'}  REV: ${tb.revision ?? 'A'}`,
    layer: 'TITLEBLOCK',
  });
  entities.push({
    type: 'text',
    at: [tbX + 4, tbY + 4],
    height: 2.5,
    text: `SCALE ${drawing.scaleLabel} | ${drawing.projectionStandard.toUpperCase()} | ${tb.unitsLabel ?? 'MM'}`,
    layer: 'TITLEBLOCK',
  });

  // 3. Projected HLR views
  for (const v of drawing.views) {
    for (const edge of v.projection.edges) {
      for (const piece of edge.pieces) {
        if (piece.ink === false) continue;
        if (!piece.visible && !showHiddenLines) continue;
        const layer = piece.visible ? 'VISIBLE' : 'HIDDEN';
        entities.push(...projectedCurveToDxf(piece.curve, v, layer));
      }
    }
    // View label
    entities.push({
      type: 'text',
      at: [0.5 * (v.boundsSheetMM[0] + v.boundsSheetMM[2]), v.boundsSheetMM[1] - 6],
      height: 3.0,
      text: v.label,
      align: 'center',
      layer: 'TITLEBLOCK',
    });
  }

  // 4. Cross-section views + hatching
  for (const sec of drawing.sections) {
    for (const loop of sec.loopsSheetMM) {
      if (loop.length >= 2) {
        entities.push({ type: 'lwpolyline', points: loop, closed: true, layer: 'VISIBLE' });
      }
    }
    for (const [a, b] of sec.hatchLinesSheetMM) {
      entities.push({ type: 'line', a, b, layer: 'HATCH' });
    }
    entities.push({
      type: 'text',
      at: [0.5 * (sec.boundsSheetMM[0] + sec.boundsSheetMM[2]), sec.boundsSheetMM[1] - 6],
      height: 3.0,
      text: sec.label,
      align: 'center',
      layer: 'TITLEBLOCK',
    });
  }

  // 5. Associative dimensions
  for (const dim of drawing.dimensions) {
    if (dim.status !== 'resolved') continue;
    for (const [a, b] of drawingDimensionSegments(dim)) entities.push({ type: 'line', a, b, layer: 'DIM' });
    entities.push({ type: 'text', at: dim.textAt, height: 2.8, text: dim.formattedText, align: 'center', layer: 'DIM' });
  }

  // 6. GD&T Feature Control Frames
  for (const g of drawing.gdtFrames) {
    entities.push({ type: 'line', a: g.leaderStartSheetMM, b: [g.boxOriginSheetMM[0], g.boxOriginSheetMM[1] + g.boxHeightMM * 0.5], layer: 'GDT' });
    const [bx, by] = g.boxOriginSheetMM;
    entities.push({
      type: 'lwpolyline',
      points: [[bx, by], [bx + g.boxWidthMM, by], [bx + g.boxWidthMM, by + g.boxHeightMM], [bx, by + g.boxHeightMM]],
      closed: true,
      layer: 'GDT',
    });
    entities.push({
      type: 'text',
      at: [bx + 2, by + 2],
      height: 2.6,
      text: g.cells.join(' | '),
      layer: 'GDT',
    });
  }

  // 7–9. Shared datum, bill-of-materials, explode trails, and item balloons
  for (const d of drawing.datums) entities.push(...drawingDatumMarks(d));
  entities.push(...drawingBomMarks(drawing));
  if (drawing.balloons?.length || drawing.explodeTrails?.length) {
    entities.push(
      ...explodedBalloonsToDxfEntities({
        balloons: drawing.balloons ?? [],
        explodeTrails: drawing.explodeTrails ?? [],
        layer: 'BOM',
      }),
    );
  }

  return {
    units: 'mm',
    linetypes: [
      { name: 'HIDDEN', description: 'Hidden __ __ __', pattern: [2.5, -1.25] },
      { name: 'CENTER', description: 'Center ____ _ ____', pattern: [6.0, -1.5, 1.5, -1.5] },
    ],
    layers: [
      { name: 'VISIBLE', color: 7, linetype: 'Continuous', lineweight: 35 },
      { name: 'HIDDEN', color: 8, linetype: 'HIDDEN', lineweight: 18 },
      { name: 'DIM', color: 4, linetype: 'Continuous', lineweight: 18 },
      { name: 'GDT', color: 3, linetype: 'Continuous', lineweight: 18 },
      { name: 'HATCH', color: 9, linetype: 'Continuous', lineweight: 13 },
      { name: 'BORDER', color: 7, linetype: 'Continuous', lineweight: 50 },
      { name: 'TITLEBLOCK', color: 7, linetype: 'Continuous', lineweight: 25 },
      { name: 'BOM', color: 7, linetype: 'Continuous', lineweight: 18 },
    ],
    entities,
  };
}

/** Exports a `DrawingSheetResult` directly to ASCII DXF (AC1015 by default) via the native DXF writer. */
export function exportDrawingSheetDxf(
  drawing: DrawingSheetResult,
  options: DxfWriteOptions & { readonly showHiddenLines?: boolean } = {},
): DxfWriteResult {
  const doc = drawingSheetToDxfDocument(drawing, options.showHiddenLines ?? true);
  return writeDxf(doc, options);
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Exports a `DrawingSheetResult` to a crisp, scale-accurate SVG string (Y-flipped to SVG screen space). */
export function exportDrawingSheetSvg(drawing: DrawingSheetResult, showHiddenLines = true): string {
  const { widthMM: W, heightMM: H, marginMM: M } = drawing.sheet;
  const sy = (y: number) => +(H - y).toFixed(3);
  const sx = (x: number) => +x.toFixed(3);
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}">`,
    `<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`,
    `<rect x="${M}" y="${M}" width="${W - 2 * M}" height="${H - 2 * M}" fill="none" stroke="#111" stroke-width="0.5"/>`,
  ];

  // Views
  for (const v of drawing.views) {
    parts.push(`<g data-view="${v.kind}">`);
    for (const edge of v.projection.edges) {
      for (const piece of edge.pieces) {
        if (piece.ink === false) continue;
        if (!piece.visible && !showHiddenLines) continue;
        const stroke = piece.visible ? '#111111' : '#777777';
        const sw = piece.visible ? '0.35' : '0.20';
        const dash = piece.visible ? '' : ' stroke-dasharray="2.5,1.25"';
        const c = piece.curve;
        const map = (p: ProjectedXY): [number, number] => [
          sx(v.originSheetMM[0] + p[0] * v.scale),
          sy(v.originSheetMM[1] + p[1] * v.scale),
        ];
        if (c.kind === 'line') {
          const [x1, y1] = map(c.a), [x2, y2] = map(c.b);
          parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`);
        } else if (c.kind === 'polyline' && c.points.length >= 2) {
          const pts = c.points.map(p => map(p).join(',')).join(' ');
          parts.push(`<polyline points="${pts}" fill="none" stroke="${stroke}" stroke-width="${sw}"${dash}/>`);
        } else if (c.kind === 'arc') {
          const n = 24;
          const pts: string[] = [];
          for (let i = 0; i <= n; i++) {
            const t = c.t0 + ((c.t1 - c.t0) * i) / n;
            const px = c.center[0] + c.u[0] * Math.cos(t) + c.v[0] * Math.sin(t);
            const py = c.center[1] + c.u[1] * Math.cos(t) + c.v[1] * Math.sin(t);
            pts.push(map([px, py]).join(','));
          }
          parts.push(`<polyline points="${pts.join(' ')}" fill="none" stroke="${stroke}" stroke-width="${sw}"${dash}/>`);
        }
      }
    }
    const lx = sx(0.5 * (v.boundsSheetMM[0] + v.boundsSheetMM[2]));
    const ly = sy(v.boundsSheetMM[1] - 6);
    parts.push(`<text x="${lx}" y="${ly}" font-family="sans-serif" font-size="3.2" text-anchor="middle" fill="#222">${escapeXml(v.label)}</text>`);
    parts.push(`</g>`);
  }

  // Sections
  for (const sec of drawing.sections) {
    parts.push(`<g data-section="${escapeXml(sec.id)}">`);
    for (const lp of sec.loopsSheetMM) {
      const pts = lp.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ');
      parts.push(`<polygon points="${pts}" fill="none" stroke="#111" stroke-width="0.35"/>`);
    }
    for (const [a, b] of sec.hatchLinesSheetMM) {
      parts.push(`<line x1="${sx(a[0])}" y1="${sy(a[1])}" x2="${sx(b[0])}" y2="${sy(b[1])}" stroke="#666" stroke-width="0.15"/>`);
    }
    parts.push(`<text x="${sx((sec.boundsSheetMM[0] + sec.boundsSheetMM[2]) / 2)}" y="${sy(sec.boundsSheetMM[1] - 6)}" font-family="sans-serif" font-size="3.2" text-anchor="middle" fill="#222">${escapeXml(sec.label)}</text>`);
    parts.push(`</g>`);
  }

  // Dimensions
  for (const d of drawing.dimensions) {
    if (d.status !== 'resolved') continue;
    parts.push(`<g data-dim="${escapeXml(d.id)}" stroke="#0066aa" stroke-width="0.2" fill="#0066aa">`);
    for (const [a, b] of drawingDimensionSegments(d)) {
      parts.push(`<line x1="${sx(a[0])}" y1="${sy(a[1])}" x2="${sx(b[0])}" y2="${sy(b[1])}"/>`);
    }
    parts.push(`<text x="${sx(d.textAt[0])}" y="${sy(d.textAt[1])}" font-family="sans-serif" font-size="3.0" text-anchor="middle" stroke="none">${escapeXml(d.formattedText)}</text>`);
    parts.push(`</g>`);
  }

  // GD&T Frames
  for (const g of drawing.gdtFrames) {
    const [bx, by] = g.boxOriginSheetMM;
    parts.push(`<g data-gdt="${escapeXml(g.id)}">`);
    parts.push(`<line x1="${sx(g.leaderStartSheetMM[0])}" y1="${sy(g.leaderStartSheetMM[1])}" x2="${sx(bx)}" y2="${sy(by + g.boxHeightMM * 0.5)}" stroke="#007744" stroke-width="0.2"/>`);
    parts.push(`<rect x="${sx(bx)}" y="${sy(by + g.boxHeightMM)}" width="${g.boxWidthMM.toFixed(2)}" height="${g.boxHeightMM.toFixed(2)}" fill="#ffffff" stroke="#007744" stroke-width="0.25"/>`);
    parts.push(`<text x="${sx(bx + 2)}" y="${sy(by + 2)}" font-family="sans-serif" font-size="2.8" fill="#007744">${escapeXml(g.cells.join(' | '))}</text>`);
    parts.push(`</g>`);
  }

  const pushAnnotation = (mark: DrawingAnnotationMark) => {
    if (mark.type === 'line') {
      parts.push(`<line x1="${sx(mark.a[0])}" y1="${sy(mark.a[1])}" x2="${sx(mark.b[0])}" y2="${sy(mark.b[1])}"/>`);
    } else if (mark.type === 'lwpolyline') {
      const points = mark.points.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ');
      parts.push(`<polygon points="${points}" fill="#fff"/>`);
    } else {
      parts.push(`<text x="${sx(mark.at[0])}" y="${sy(mark.at[1])}" font-size="${mark.height}" text-anchor="${mark.align === 'center' ? 'middle' : 'start'}" stroke="none">${escapeXml(mark.text)}</text>`);
    }
  };
  for (const d of drawing.datums) {
    parts.push(`<g stroke="#007744" fill="#007744" stroke-width="0.25" font-family="sans-serif" data-datum="${escapeXml(d.datum)}">`);
    drawingDatumMarks(d).forEach(pushAnnotation);
    parts.push('</g>');
  }
  if (drawing.bom.length) {
    parts.push('<g stroke="#333" fill="#222" stroke-width="0.2" font-family="sans-serif" data-bom="true">');
    drawingBomMarks(drawing).forEach(pushAnnotation);
    parts.push('</g>');
  }
  if (drawing.balloons?.length || drawing.explodeTrails?.length) {
    parts.push(
      ...renderExplodedBalloonsSvg({
        balloons: drawing.balloons ?? [],
        explodeTrails: drawing.explodeTrails ?? [],
        sheetHeightMM: H,
        escapeXml,
      }),
    );
  }

  // Title Block
  const tb = drawing.titleBlock ?? { title: '' };
  const { tbX, tbY, tbW, tbH } = drawingTitleBlockBounds(drawing.sheet);
  parts.push(`<rect x="${sx(tbX)}" y="${sy(tbY + tbH)}" width="${tbW.toFixed(2)}" height="${tbH}" fill="#fafafa" stroke="#111" stroke-width="0.35"/>`);
  parts.push(`<text x="${sx(tbX + 4)}" y="${sy(tbY + 25)}" font-family="sans-serif" font-size="4.0" font-weight="bold" fill="#111">${escapeXml(tb.title ?? '')}</text>`);
  parts.push(`<text x="${sx(tbX + 4)}" y="${sy(tbY + 15)}" font-family="sans-serif" font-size="2.8" fill="#333">P/N: ${escapeXml(tb.partNumber ?? '-')} | REV: ${escapeXml(tb.revision ?? 'A')}</text>`);
  parts.push(`<text x="${sx(tbX + 4)}" y="${sy(tbY + 6)}" font-family="sans-serif" font-size="2.6" fill="#333">SCALE ${escapeXml(drawing.scaleLabel)} | ${escapeXml(drawing.projectionStandard.toUpperCase())} | ${escapeXml(tb.unitsLabel ?? 'MM')}</text>`);
  parts.push(`</svg>`);
  return parts.join('\n');
}
