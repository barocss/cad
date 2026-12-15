// Core sheet display-list types, pen styles, vector primitives, and view/section placement helpers.
import type { BrepProjection, ProjectedCurve } from '@barocss/cad';
import type { ResolvedArcCenterline } from './arcCenterline';
import type { BalloonPlaced } from './balloons';
import type { ResolvedBaselineGroup } from './baseline';
import type { ResolvedBisectorCenterline } from './bisectorCenterline';
import type { ResolvedCenterMarkGroup } from './centerMarkGroup';
import type { ResolvedCenterOfMass } from './centerOfMass';
import type { CrossingBreakEvaluation } from './crossingBreak';
import type { DetailParent } from './detail';
import type { Resolved } from './dimensions';
import type { ResolvedEdgeCondition } from './edgeCondition';
import type { ResolvedHoleTable } from './holeTable';
import type { ResolvedInspectionItem } from './inspectionItems';
import type { ResolvedOrdinateGroup } from './ordinate';
import type { ResolvedRevisionMarker } from './revisionMarkers';
import type { SectionCircleHatch } from './sectionCircleHatch';
import type { DrawingStandard, DrawingUnits, InchFractionDenominator, StandardPreset, UnitPrecision } from './standard';
import { textCorners } from './text';
import type { ResolvedFlatBendLine, SheetFlatPatternInput, SheetFlatPatternMissing } from './flatPatternView';
import {
  detailLetter, flatPatternId, isDetailRef, isFlatPatternRef, isSectionRef, sameSection, sectionHatchVisibilitySupported,
  sectionLetter, sectionsOf, type DimView, type DrawingSection, type DrawingSettings,
  type DrawingViews, type FlatPatternRotationDeg, type PictorialViewId, type SectionViewId, type ViewId, type XY,
} from './types';
import { sectionDepth, toSheet, type Orientation, type SectionExtent, type SectionPlacement, type SheetLayout, type ViewPlacement } from './views';
import type { ResolvedVirtualSharp } from './virtualSharp';
import type { WeldPlaced } from './welds';

/** visible 0.5, hidden 0.35 dashed, thin 0.25 (dimensions, title block rules), centre 0.25 chain, phantom 0.25 two-dot chain (datum target lines and areas), frame 0.7. */
export type Pen = 'visible' | 'hidden' | 'thin' | 'center' | 'phantom' | 'frame';
export const PENS: Record<Pen, { width: number; dash?: number[] }> = {
  visible: { width: 0.5 }, hidden: { width: 0.35, dash: [3, 1.5] }, thin: { width: 0.25 }, center: { width: 0.25, dash: [8, 1.5, 1.5, 1.5] }, phantom: { width: 0.25, dash: [10, 1.5, 1.5, 1.5, 1.5, 1.5] }, frame: { width: 0.7 },
};
/** G24 (the drawing's annotations on the model): what a line of an annotation is, for the 3D display's styles. */
export type LineRole = 'dimension' | 'extension' | 'leader' | 'frame' | 'weld';
/** G24: an arrowhead (or a dot, a datum's triangle) as a head, sheet mm: its tip, its direction (unit), length and width. */
export interface Head { style: 'filled' | 'open' | 'dot' | 'tick'; tip: XY; dir: XY; length: number; width: number }
export interface CrossingBreakSplitInfo {
  readonly origin: readonly [XY, XY];
  readonly part: 0 | 1;
}
export type Mark =
  | { kind: 'line'; a: XY; b: XY; pen: Pen; role?: LineRole; crossingBreak?: CrossingBreakSplitInfo }
  | { kind: 'arc'; center: XY; u: XY; v: XY; t0: number; t1: number; pen: Pen; role?: LineRole }
  | { kind: 'polyline'; points: XY[]; pen: Pen; role?: LineRole }
  | { kind: 'fill'; points: XY[]; head?: Head }
  | { kind: 'hatch'; rings: XY[][]; spacing: number; angle: number; pen: Pen; svgCircleHatch?: SectionCircleHatch; svgTextExclusions?: XY[][] }
  | { kind: 'text'; at: XY; text: string; size: number; anchor: 'start' | 'middle' | 'end'; angle?: number; bold?: boolean };

export interface SheetSection extends DrawingSection { projection: BrepProjection; rings: XY[][]; ringBodies?: number[]; circleHatch?: SectionCircleHatch }
export const HATCH_ANGLES: readonly number[] = [45, 135, 30, 120, 60, 150];
export const HATCH_SPACING = 2.5;
/** The plain sheet's lettering height; a drawing standard sets another (`p.text`, standard.ts). */
export const TEXT = 3.5;
export const GAP = 1;
export const OVER = 2;
/** The views that may show a section's cutting plane edge-on, in the order tried. */
export const CUT_SHOWN: Record<SectionViewId, readonly ViewId[]> = { front: ['top', 'right'], top: ['front', 'right'], right: ['front', 'top'] };

export function ordinaryTextHeight(p: StandardPreset): number { return p.dimensionText === 'unidirectional' ? 3 : 2.5; }

export function hatchGroups(rings: readonly XY[][], bodies?: readonly number[]): { body: number; rings: XY[][]; angle: number; spacing: number }[] {
  const by = new Map<number, XY[][]>();
  rings.forEach((r, k) => { const b = bodies?.[k] ?? 0; (by.get(b) ?? by.set(b, []).get(b)!).push(r); });
  return [...by].sort((a, b) => a[0] - b[0]).map(([body, rs]) => ({ body, rings: rs, angle: HATCH_ANGLES[body % HATCH_ANGLES.length], spacing: HATCH_SPACING * (1 + 0.4 * Math.floor(body / HATCH_ANGLES.length)) }));
}

export const sheetSections = (cuts: readonly (DrawingSection & { result: { ok: true; projection: BrepProjection; rings: XY[][]; ringBodies?: number[]; circleHatch?: SectionCircleHatch } | { ok: false; error: string } })[]): SheetSection[] =>
  cuts.flatMap(c => c.result.ok ? [{ id: c.id, view: c.view, at: c.at, ...(c.dir ? { dir: c.dir } : {}), ...(c.half ? { half: c.half } : {}), ...(c.steps ? { steps: c.steps, ...(c.along ? { along: c.along } : {}) } : {}), ...(c.removed ? { removed: c.removed } : {}), ...(c.revolved ? { revolved: true as const } : {}), projection: c.result.projection, rings: c.result.rings, ...(c.result.ringBodies ? { ringBodies: c.result.ringBodies } : {}), ...(c.result.circleHatch && sectionHatchVisibilitySupported(c) ? { circleHatch: c.result.circleHatch } : {}) }] : []);

export function sectionMiddle(views: DrawingViews, view: SectionViewId, orientation?: Orientation): number | null {
  const { k, sign } = sectionDepth(view, orientation);
  for (const id of CUT_SHOWN[view]) {
    const pr = views[id], across = Math.abs(pr.up[k]) > 0.5, along = Math.abs(pr.right[k]) > 0.5;
    if (!across && !along) continue;
    const mid = across ? (pr.min[1] + pr.max[1]) / 2 * pr.up[k] : (pr.min[0] + pr.max[0]) / 2 * pr.right[k];
    return Math.round(sign * mid * 100) / 100 + 0;
  }
  return null;
}

export function placementOf(layout: SheetLayout, sheet: Pick<Sheet, 'sections' | 'details' | 'flatPatterns'> | undefined, v: DimView): ViewPlacement | undefined {
  if (isFlatPatternRef(v)) return sheet?.flatPatterns?.find(x => x.id === flatPatternId(v))?.placement;
  if (isDetailRef(v)) return sheet?.details?.find(x => x.id === detailLetter(v))?.placement;
  if (!isSectionRef(v)) return layout.views[v];
  const id = sectionLetter(v);
  return sheet?.sections?.find(x => x.id === id)?.placement ?? layout.sections?.find(x => x.section === id);
}

export function projectionOf(views: DrawingViews, sheet: Pick<Sheet, 'sections' | 'details' | 'flatPatterns'> | undefined, v: DimView): BrepProjection | undefined {
  if (isFlatPatternRef(v)) return sheet?.flatPatterns?.find(x => x.id === flatPatternId(v))?.projection;
  if (isDetailRef(v)) return sheet?.details?.find(x => x.id === detailLetter(v))?.projection;
  if (!isSectionRef(v)) return views[v];
  const id = sectionLetter(v);
  return sheet?.sections?.find(x => x.id === id)?.projection;
}

export function sectionExtents(settings: DrawingSettings, sections?: readonly SheetSection[]): SectionExtent[] {
  const out: SectionExtent[] = [];
  for (const x of sectionsOf(settings)) { if (x.removed || x.revolved) continue; const c = sections?.find(y => sameSection(y, x)); if (c) out.push({ id: x.id, view: x.view, min: c.projection.min, max: c.projection.max, ...(x.dir ? { aligned: true as const } : {}) }); }
  return out;
}

export interface MarkGroup { role: 'frame' | 'title' | 'view' | 'label' | 'dimension' | 'section' | 'note' | 'datum' | 'control' | 'table' | 'weld' | 'balloon' | 'detail'; id?: string; view?: DimView | PictorialViewId; datumTarget?: true; standaloneFrame?: true; arcCenterline?: true; centerMarkGroup?: true; bisectorCenterline?: true; virtualSharp?: true; centerOfMass?: true; ordinateGroup?: true; baselineGroup?: true; holeTable?: true; revisionMarker?: true; inspectionItem?: true; edgeCondition?: true; flatPattern?: true; bendLine?: 'up' | 'down'; bendNote?: true; marks: Mark[] }
export interface SheetSectionPlaced { id: string; view: SectionViewId; placement: SectionPlacement; projection: BrepProjection; form?: 'removed' | 'revolved'; on?: ViewId }
export interface SheetDetail { id: string; view: DetailParent; scale: number; placement: ViewPlacement; projection: BrepProjection }
export interface SheetFlatPatternPlaced {
  readonly id: string;
  readonly bodyKey: string;
  readonly scale: number;
  readonly rotationDeg: FlatPatternRotationDeg;
  readonly widthMM: number;
  readonly heightMM: number;
  readonly placement: ViewPlacement;
  readonly projection: BrepProjection;
  readonly bendLines: readonly ResolvedFlatBendLine[];
}
export type { SheetFlatPatternInput, SheetFlatPatternMissing };
export interface Sheet {
  standard?: DrawingStandard;
  size: [number, number];
  groups: MarkGroup[];
  dimensions: Resolved[];
  arcCenterlines?: readonly ResolvedArcCenterline[];
  centerMarkGroups?: readonly ResolvedCenterMarkGroup[];
  bisectorCenterlines?: readonly ResolvedBisectorCenterline[];
  virtualSharps?: readonly ResolvedVirtualSharp[];
  centerOfMass?: readonly ResolvedCenterOfMass[];
  ordinateGroups?: readonly ResolvedOrdinateGroup[];
  baselineGroups?: readonly ResolvedBaselineGroup[];
  holeTables?: readonly ResolvedHoleTable[];
  revisionMarkers?: readonly ResolvedRevisionMarker[];
  inspectionItems?: readonly ResolvedInspectionItem[];
  edgeConditions?: readonly ResolvedEdgeCondition[];
  crossingBreaks?: readonly CrossingBreakEvaluation[];
  units?: { units: DrawingUnits; dual: boolean; precision: UnitPrecision; inchFraction?: InchFractionDenominator };
  tables?: { id: string; box: [number, number, number, number]; error?: string; part?: [number, number] }[];
  welds?: { placed: readonly WeldPlaced[]; unshown: readonly string[] };
  balloons?: { placed: readonly BalloonPlaced[]; unclear: readonly number[]; noEdge: readonly number[] };
  sections?: SheetSectionPlaced[];
  sectionsMissing?: { id: string; why: 'room' | 'view' }[];
  details?: SheetDetail[];
  detailsMissing?: { id: string; why: 'parent' | 'room' | 'empty' }[];
  flatPatterns?: SheetFlatPatternPlaced[];
  flatPatternsMissing?: SheetFlatPatternMissing[];
}

export const unit = (v: XY): XY => { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };
export const add = (a: XY, b: XY, k = 1): XY => [a[0] + b[0] * k, a[1] + b[1] * k];
export const sub = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];
export const dot2 = (a: XY, b: XY) => a[0] * b[0] + a[1] * b[1];
export const dot3 = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** Project a 3D model point onto a drawing view's 2D plane (`[p · right, p · up]`). */
export const projectToViewPlane = (pr: { readonly right: readonly number[]; readonly up: readonly number[] }, p: readonly number[]): XY => [dot3(p, pr.right), dot3(p, pr.up)];
export const circlePoints = (c: XY, r: number): XY[] => Array.from({ length: 12 }, (_, k) => [c[0] + r * Math.cos(k * Math.PI / 6), c[1] + r * Math.sin(k * Math.PI / 6)] as XY);
export const circleMark = (c: XY, r: number, pen: Pen): Mark => ({ kind: 'arc', center: c, u: [r, 0], v: [0, r], t0: 0, t1: 2 * Math.PI, pen });

export const rect = ([x0, y0, x1, y1]: readonly number[], pen: Pen): Mark[] => [
  { kind: 'line', a: [x0, y0], b: [x1, y0], pen }, { kind: 'line', a: [x1, y0], b: [x1, y1], pen },
  { kind: 'line', a: [x1, y1], b: [x0, y1], pen }, { kind: 'line', a: [x0, y1], b: [x0, y0], pen },
];

export function curveMark(v: ViewPlacement, c: ProjectedCurve, pen: Pen): Mark {
  if (c.kind === 'line') return { kind: 'line', a: toSheet(v, c.a), b: toSheet(v, c.b), pen };
  if (c.kind === 'polyline') return { kind: 'polyline', points: c.points.map(p => toSheet(v, p)), pen };
  return { kind: 'arc', center: toSheet(v, c.center), u: [v.scale * c.u[0], -v.scale * c.u[1]], v: [v.scale * c.v[0], -v.scale * c.v[1]], t0: c.t0, t1: c.t1, pen };
}

export function markPoints(m: Mark): XY[] {
  switch (m.kind) {
    case 'line': return [m.a, m.b];
    case 'polyline': case 'fill': return m.points;
    case 'hatch': return m.rings.flat();
    case 'text': return [m.at];
    case 'arc': return Array.from({ length: 9 }, (_, k) => { const t = m.t0 + (m.t1 - m.t0) * k / 8; return [m.center[0] + m.u[0] * Math.cos(t) + m.v[0] * Math.sin(t), m.center[1] + m.u[1] * Math.cos(t) + m.v[1] * Math.sin(t)] as XY; });
  }
}

/** A filled arrowhead with its tip at `tip`, pointing along `dir`. */
export function arrow(tip: XY, dir: XY, p: StandardPreset): Mark {
  const d = unit(dir), n: XY = [-d[1], d[0]], base = add(tip, d, -p.arrowLength);
  return { kind: 'fill', points: [tip, add(base, n, p.arrowHalf), add(base, n, -p.arrowHalf)], head: { style: 'filled', tip, dir: d, length: p.arrowLength, width: 2 * p.arrowHalf } };
}

/** A centre's dot as a head (G24). */
export const dot = (c: XY): Mark => ({ kind: 'fill', points: circlePoints(c, 0.4), head: { style: 'dot', tip: c, dir: [1, 0], length: 0.8, width: 0.8 } });

/** A box round a dimension's text (its first text): a basic (theoretically exact) dimension. */
export function basicBox(marks: readonly Mark[]): Mark[] {
  const t = marks.find((m): m is Extract<Mark, { kind: 'text' }> => m.kind === 'text');
  if (!t) return [];
  const q = textCorners(t.at, t.text, t.size, t.anchor, t.angle ?? 0, !!t.bold), pad = 0.8;
  const ux = unit(sub(q[1], q[0])), uy = unit(sub(q[3], q[0]));
  const p0 = add(add(q[0], ux, -pad), uy, -pad), p1 = add(add(q[1], ux, pad), uy, -pad), p2 = add(add(q[2], ux, pad), uy, pad), p3 = add(add(q[3], ux, -pad), uy, pad);
  return [{ kind: 'polyline', points: [p0, p1, p2, p3, p0], pen: 'thin', role: 'frame' }];
}
