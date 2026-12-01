// Pure types, tool catalog, and view helpers shared by DrawingWorkspace and its drawing subcomponents.
import type { ProjectedEdge } from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { DrawingFrame } from '@barocss/cad-model/drawing/controls';
import type { DrawingDatumTarget } from '@barocss/cad-model/drawing/datumTargets';
import type { DetailParent, DrawingDetail } from '@barocss/cad-model/drawing/detail';
import type { SnapPoint } from '@barocss/cad-model/drawing/dimensions';
import { detailLetter, isDetailRef, isSectionRef, sectionLetter, type CentreRef, type CircleSeparationMode, type CylinderFaceRef, type DetailShape, type DimPoint, type DimView, type DrawingDimension, type DrawingHoleTableMember, type DrawingSettings, type DrawingViews, type EdgeConditionDirection, type EdgeConditionSign, type EdgeRef, type PictorialViewId, type SectionViewId, type Vec3, type ViewId, type XY } from '@barocss/cad-model/drawing/types';
import { allViewsFor } from '@barocss/cad-model/drawing/views';
import type { DrawingDimensionPair } from '../../app/drawingDimensionGroup';

export type Tool = 'select' | 'linear' | 'diameter' | 'radius' | 'arc-length' | 'chamfer' | 'radial-thickness' | 'cylinder-diameter' | 'circle-separation' | 'arc-centerline' | 'center-mark-group' | 'bisector-centerline' | 'virtual-sharp' | 'center-of-mass' | 'ordinate' | 'baseline' | 'hole-table' | 'revision-marker' | 'edge-condition' | 'angle' | 'reflex-angle' | 'note' | 'detail' | 'datum-target';
export type DimensionGroup = { owner: object; pair: DrawingDimensionPair };
export type DimensionGroupDrag = { dimensionGroup: DimensionGroup; pointer: number; start: XY; scale: number; paperDelta: number };

export const TOOLS: { tool: Tool; label: string; icon: string; key: string; hint: string }[] = [
  { tool: 'select', label: 'Select', icon: 'arrow_selector_tool', key: 'V', hint: 'Drag a dimension to move it · Shift-click a second parallel dimension in the same view to move both · Delete removes one selected annotation · drag the paper to pan, scroll to zoom' },
  { tool: 'linear', label: 'Linear dimension', icon: 'straighten', key: 'D', hint: 'Click two points (edge ends, circle centres) or one straight edge, then where the dimension goes' },
  { tool: 'diameter', label: 'Diameter', icon: 'radio_button_unchecked', key: 'O', hint: 'Click a circle, then where its diameter goes' },
  { tool: 'radius', label: 'Radius', icon: 'line_end_circle', key: 'R', hint: 'Click a circle or an arc, then where its radius goes' },
  { tool: 'arc-length', label: 'Arc length', icon: 'rounded_corner', key: 'L', hint: 'Click a partial circular arc, then where its arc length goes' },
  { tool: 'chamfer', label: '45° Chamfer', icon: 'slash', key: 'C', hint: 'Click a 45° chamfer bevel edge, then an adjacent straight wall, then where the callout goes' },
  { tool: 'radial-thickness', label: 'Wall thickness', icon: 'radio_button_checked', key: 'W', hint: 'Click two concentric full circles, then where the radial thickness goes' },
  { tool: 'cylinder-diameter', label: 'Side diameter', icon: 'swap_horiz', key: 'Y', hint: 'Click a visible cylinder side silhouette, then where its diameter goes' },
  { tool: 'circle-separation', label: 'Circle gap', icon: 'adjust', key: 'K', hint: 'Click two disjoint full circles, choose Min or Max, then click where the gap goes' },
  { tool: 'arc-centerline', label: 'Curved centerline', icon: 'conversion_path', key: 'M', hint: 'Click two concentric partial circular arcs to add a curved centerline' },
  { tool: 'center-mark-group', label: 'Hole row', icon: 'polyline', key: 'H', hint: 'Click 3 to 32 collinear equal-radius circular holes, then click Create row' },
  { tool: 'bisector-centerline', label: 'Centerline', icon: 'tune', key: 'B', hint: 'Click two parallel equal-span straight edges to add a centerline' },
  { tool: 'virtual-sharp', label: 'Virtual sharp', icon: 'add', key: 'X', hint: 'Click two non-parallel straight edges to mark their theoretical intersection' },
  { tool: 'center-of-mass', label: 'Center of mass', icon: 'filter_center_focus', key: 'Q', hint: 'Click an unbroken front, top, or right view to place a live center-of-mass symbol' },
  { tool: 'ordinate', label: 'Ordinate', icon: 'square_foot', key: 'U', hint: 'Click an origin point, click where the baseline sits, then click points to add ordinate members · Esc finishes' },
  { tool: 'baseline', label: 'Baseline', icon: 'format_line_spacing', key: 'Z', hint: 'Click a datum origin point, click where the first dimension line sits, then click points to add stacked baseline dimensions · Esc finishes' },
  { tool: 'hole-table', label: 'Hole table', icon: 'texture', key: 'J', hint: 'Click a datum origin point, then click 1–3 plain through-hole rims and click Create hole table · Esc cancels' },
  { tool: 'revision-marker', label: 'Revision marker', icon: 'history', key: 'I', hint: 'Click inside the sheet frame to place a revision change marker for a recorded revision' },
  { tool: 'edge-condition', label: 'Edge condition', icon: 'crop_square', key: 'P', hint: 'Click a visible edge in front, top, or right view, then click where the edge-condition symbol goes · Esc cancels' },
  { tool: 'angle', label: 'Angle', icon: 'architecture', key: 'A', hint: 'Click two straight edges, then the side of their corner the angle goes on' },
  { tool: 'reflex-angle', label: 'Reflex angle', icon: 'restart_alt', key: 'G', hint: 'Pick two straight edges that share a corner in the Top view' },
  { tool: 'note', label: 'Note', icon: 'sticky_note_2', key: 'N', hint: 'Click on the paper for a note, or on a view for a leader and then where its text goes' },
  { tool: 'detail', label: 'Detail view', icon: 'zoom_in', key: 'E', hint: 'Click the centre of what to enlarge on a view or a section, then how far its circle reaches' },
  { tool: 'datum-target', label: 'Datum target', icon: 'my_location', key: 'T', hint: 'Place a datum target using the kind selected under Datum targets.' },
];

export type DiameterReattachment = {
  original: Extract<DrawingDimension, { kind: 'diameter' | 'radius' }>;
  settings: DrawingSettings;
  projection: DrawingViews;
  detailOwner?: object;
  candidate?: { edge: string; near: Vec3; label: string; diameter: number };
};

export type DetailMove = { detail: DrawingDetail; owner: DrawingSettings; model: StudioDoc; parentSheet: number };

export type Pending =
  | { kind: 'standalone-frame'; view: DimView; frame: Extract<DrawingFrame, { view: DimView }>; moving: boolean; settings: DrawingSettings; sourceDoc: StudioDoc; model: StudioDoc }
  | { kind: 'datum-target'; view: ViewId; target: DrawingDatumTarget; moving: boolean }
  /** A target line's first end, picked in its view (view mm). */
  | { kind: 'datum-line'; view: ViewId; from: XY }
  | { kind: 'linear'; view: DimView; a: DimPoint; b?: DimPoint }
  | { kind: 'diameter' | 'radius'; view: DimView; edge: string; near: Vec3; source?: { projection: DrawingViews; settings: DrawingSettings }; owner?: string }
  | { kind: 'arc-length'; view: DimView; arc: EdgeRef; source: { projection: DrawingViews; settings: DrawingSettings } }
  | { kind: 'chamfer'; view: DimView; chamfer?: EdgeRef; adjacent?: EdgeRef; reselect?: Extract<DrawingDimension, { kind: 'chamfer' }>; source: { projection: DrawingViews; settings: DrawingSettings } }
  | { kind: 'radial-thickness'; view: DimView; first?: EdgeRef; second?: EdgeRef; reselect?: Extract<DrawingDimension, { kind: 'radial-thickness' }>; source: { projection: DrawingViews; settings: DrawingSettings } }
  | { kind: 'cylinder-diameter'; view: DimView; cylinder?: CylinderFaceRef; reselect?: Extract<DrawingDimension, { kind: 'cylinder-diameter' }>; source: { projection: DrawingViews; settings: DrawingSettings } }
  | { kind: 'circle-separation'; view: DimView; first?: EdgeRef; second?: EdgeRef; mode: CircleSeparationMode; reselect?: Extract<DrawingDimension, { kind: 'circle-separation' }>; source: { projection: DrawingViews; settings: DrawingSettings } }
  | { kind: 'arc-centerline'; view: SectionViewId; first: EdgeRef; source: { projection: DrawingViews; settings: DrawingSettings } }
  | { kind: 'center-mark-group'; view: SectionViewId; members: CentreRef[]; source: { projection: DrawingViews; settings: DrawingSettings } }
  | { kind: 'bisector-centerline'; view: SectionViewId; first: EdgeRef; source: { projection: DrawingViews; settings: DrawingSettings } }
  | { kind: 'virtual-sharp'; view: SectionViewId; first: EdgeRef; source: { projection: DrawingViews; settings: DrawingSettings } }
  | { kind: 'ordinate-origin'; view: SectionViewId; origin: DimPoint; source: { projection: DrawingViews; settings: DrawingSettings } }
  | { kind: 'ordinate-members'; view: SectionViewId; groupId: string }
  | { kind: 'baseline-origin'; view: SectionViewId; origin: DimPoint; source: { projection: DrawingViews; settings: DrawingSettings } }
  | { kind: 'baseline-members'; view: SectionViewId; groupId: string }
  | { kind: 'hole-table'; view: SectionViewId; origin: DimPoint; members: DrawingHoleTableMember[]; source: { projection: DrawingViews; settings: DrawingSettings } }
  | { kind: 'edge-condition'; view: SectionViewId; edge: EdgeRef; source: { projection: DrawingViews; settings: DrawingSettings } }
  | { kind: 'angle'; view: DimView; a: EdgeRef; b?: EdgeRef; mode?: 'reflex'; owner?: object }
  | { kind: 'note'; leader: { view: ViewId; at: XY } }
  /** DR-1: a detail's circle or rectangle, its centre picked on its parent. */
  | { kind: 'detail-center'; view: DetailParent; moving: DetailMove }
  | { kind: 'detail'; view: DetailParent; center: XY; shape?: DetailShape; moving?: DetailMove };

/** `q`: the pointer on the sheet (mm); `at`: in the view under it (model mm). */
/** `view` (O148 X2): a view, or a section the sheet placed (`section:B`). */
export interface Hover { q: XY; view: DimView; at: XY; snap: SnapPoint | null; edge: ProjectedEdge | null; visibleRimOnly?: boolean; rims?: readonly ProjectedEdge[] }

export interface EdgeConditionDraft {
  sign: EdgeConditionSign;
  direction: EdgeConditionDirection;
  upper: string;
  lower: string;
  allAround: boolean;
}

const ALL_VIEWS_LABELS = allViewsFor();
export const viewLabel = (v: DimView | PictorialViewId) => isSectionRef(v) ? `section ${sectionLetter(v)}–${sectionLetter(v)}` : isDetailRef(v) ? `detail ${detailLetter(v)}` : `${ALL_VIEWS_LABELS[v].label.toLowerCase()} view`;
export const detailFor = (settings: DrawingSettings, view: DimView) => isDetailRef(view) ? settings.details?.find(d => d.id === detailLetter(view)) : undefined;
export const showDetailHidden = (settings: DrawingSettings, view: DimView) => {
  const detail = detailFor(settings, view);
  return !!(settings.hidden && detail && !isSectionRef(detail.view));
};

export interface DrawingReferencePreview { dimensionId: string; edge?: string; candidateNumber?: number }
export interface DrawingReferenceLabel { dimensionId: string; view: DimView; text: string | null; reason?: string }

const isJsonOmitted = (value: unknown): boolean =>
  value === undefined || typeof value === 'function' || typeof value === 'symbol';

/**
 * Structural equality for JSON-serializable drawing settings and values without JSON.stringify.
 * Short-circuits in O(1) on reference identity and on the first mismatched property/element.
 */
export function sameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  const na = typeof a === 'number' && !Number.isFinite(a) ? null : a;
  const nb = typeof b === 'number' && !Number.isFinite(b) ? null : b;
  if (na === nb) return true;
  if (na === null || nb === null || typeof na !== 'object' || typeof nb !== 'object') return false;
  if (Array.isArray(na)) {
    if (!Array.isArray(nb) || na.length !== nb.length) return false;
    for (let i = 0; i < na.length; i++) {
      const va = isJsonOmitted(na[i]) ? null : na[i];
      const vb = isJsonOmitted(nb[i]) ? null : nb[i];
      if (!sameJsonValue(va, vb)) return false;
    }
    return true;
  }
  if (Array.isArray(nb)) return false;
  const objA = na as Record<string, unknown>, objB = nb as Record<string, unknown>;
  let countA = 0;
  for (const key in objA) {
    if (!Object.prototype.hasOwnProperty.call(objA, key)) continue;
    const va = objA[key];
    if (isJsonOmitted(va)) continue;
    countA++;
    if (!Object.prototype.hasOwnProperty.call(objB, key) || !sameJsonValue(va, objB[key])) return false;
  }
  let countB = 0;
  for (const key in objB) {
    if (!Object.prototype.hasOwnProperty.call(objB, key)) continue;
    if (isJsonOmitted(objB[key])) continue;
    countB++;
  }
  return countA === countB;
}

/** Stable, injective React key for the sheet-scoped ToleranceStack without JSON.stringify. */
export function toleranceStackKey(wholeSettings: DrawingSettings, current: number, scopeKey: string): string {
  const sheetId = current > 0 ? wholeSettings.sheets?.[current - 1]?.id : undefined;
  const sheetPart = current > 0 ? (sheetId !== undefined ? `id:${sheetId}` : `idx:${current}`) : 'main';
  return `${sheetPart.length}:${sheetPart}:${scopeKey}`;
}
