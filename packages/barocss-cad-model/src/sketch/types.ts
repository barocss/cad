import type { PocketFloorBinding } from '../engine/pocketFloor';
// The sketch's state types (PKG-b, B1): the shapes a sketch is drawn with, the tool, the anchor and the state — the
// model's (sketch/*), not the viewport's. viewport/Viewport.tsx re-exports them for the UI.
import type { FontSource } from '../doc/fontSource';
import type {
  PlanarFaceOutlineInsetAssociation,
  Sketch3DConstraint,
  Sketch3DDimension,
  Sketch3DEntity,
  SketchBand,
  SketchOffsetSpec,
  SketchParametricProfileMeta,
  SketchPatternGroup,
} from '../doc/types';
import type { PlaneKind, SketchPlane } from './plane';
import type { SketchRule } from './terms';
import type { SketchLinearPattern } from './linearPattern';
import type { SketchReferenceDimension } from './referenceDimensions';
import type { SketchPick } from './rules';
import type { SplineDef } from './spline';
import type { EllipseDef } from './ellipse';

/** `select` picks outline points and edges for constraints; `dimension` adds and edits dimensions. */
export type SketchTool = 'rectangle' | 'circle' | 'polygon' | 'arc' | 'carc' | 'slot' | 'spline' | 'bezier' | 'ellipse' | 'equation-curve' | 'text' | 'trim' | 'extend' | 'split' | 'select' | 'dimension' | 'band';
/** Temporary inline parameter assignments created inside an active sketch session until Finish (#1328). */
export type SketchPendingParam = { value: number; expr: string | null };

/** Cubic Bézier control handles for one segment of a `Polygon` outline (segment `i` runs from `points[i]` to `points[(i+1)%n]`). */
export interface SketchBezierSegment {
  readonly cp1: [number, number];
  readonly cp2: [number, number];
}

/** Polygon segment i runs from point i to i+1; `beziers[i]` makes it an exact cubic Bézier, `bulges[i] ≠ 0` makes it a circular arc. `pending`: the newest arc follows the cursor. */
/** `construction`: a reference drawn in the sketch (dashed): snapped to, but not part of the profile. */
export type SketchShape = (
  | { kind: 'rectangle'; a: [number, number]; b: [number, number]; expressions?: Record<string, string> }
  | { kind: 'circle'; c: [number, number]; r: number; expressions?: Record<string, string> }
  | { kind: 'polygon'; points: [number, number][]; closed: boolean; bulges?: number[];
      /** Optional per-segment exact cubic Bézier handles (parallel to `points`/`bulges`; `null` = line or circular arc). */
      beziers?: readonly (SketchBezierSegment | null)[];
      pending?: boolean;
      /** Locked edge lengths and arc radii by segment index; tangent joints by point index. */
      lengths?: Record<number, number>; radii?: Record<number, number>; tangents?: number[];
      /** Optional parameter/formula expressions keyed by outline dimension key (#1328). */
      expressions?: Record<string, string>;
      /** Arc pairs [lower, higher segment index] with the same radius / the same centre. */
      equalRadii?: [number, number][]; concentric?: [number, number][];
      /** Horizontal / vertical edges (kept from closing on), explicit constraints and point distances (sketch/rules.ts). */
      hv?: { h: number[]; v: number[] }; rules?: SketchRule[];
      /** Read-only persistent reference dimensions bound by stable side IDs (never emit solver equations). */
      references?: SketchReferenceDimension[];
      /** Drawn with the Rectangle tool: saved as a rectangle again while it still is one (see sketch/loops.ts). */
      fromRectangle?: true;
      /** Drawn with the Spline tool: closing infers only tangency at its joints, never equal radii or shared centres between its arcs. */
      fromSpline?: true;
      /** A Spline-tool outline's fit points and handle directions (sketch/spline.ts): kept while the points still are what it makes; any other edit drops it. */
      spline?: SplineDef;
      /** Drawn with the Ellipse tool: closing infers nothing (its tangent arcs are exact as generated). */
      fromEllipse?: true;
      /** An Ellipse-tool outline's definition (sketch/ellipse.ts): kept while the points still are what it makes; any other edit drops it. */
      ellipse?: EllipseDef;
      /** Circles attached to the outline: dimensioned from its points and solved with it (holes or bosses of the profile). */
      circles?: { c: [number, number]; r: number }[];
      /** The attached circles' side ids (R10a, D86), one a circle. */
      circleIds?: string[];
      /** 1D linear circle patterns derived from attached seed circles (#223). */
      patterns?: SketchLinearPattern[];
      /** Monotonic pattern ID counter so deleted pattern IDs are never reused. */
      patternSeq?: number }
  | { kind: 'slot'; a: [number, number]; b: [number, number]; r: number; expressions?: { length?: string; width?: string } }
  /** A Bézier curve from its control points (3 = quadratic, 4 = cubic): open, never part of a profile (sketch/bezier.ts). */
  | { kind: 'bezier'; poles: [number, number][] }
  /** An Equation Curve (parametric x(t), y(t) or explicit y = f(x)), evaluated to exact cubic B-spline / NURBS segments (#1325). */
  | {
      kind: 'equation-curve';
      mode: 'parametric' | 'explicit';
      xExpr?: string;
      yExpr: string;
      tMin?: number;
      tMax?: number;
      xMin?: number;
      xMax?: number;
      rangeUnit?: 'mm' | 'cm' | 'm' | 'in' | 'ft' | 'deg' | 'rad';
      samples?: number;
      close?: 'none' | 'chord' | 'x-axis' | 'y-axis';
    }
  /** A TrueType text entity inside a sketch; Explode Text converts it into editable closed curves (sketch/explodeText.ts). */
  | { kind: 'text'; text: string; font: FontSource; size: number; at: [number, number]; angle?: number; tracking?: number; tolerance?: number }
) & {
  construction?: true;
  /** Temporary inline parameter assignments created inside an active sketch session until Finish (#1328). */
  pendingParams?: Record<string, SketchPendingParam>;
  /** Read-only reopened dimension expression hints so untouched bindings still flow through rebindDims (#1328). */
  dimHints?: Record<string, string>;
  /**
   * Its sides' ids (R10a, D86; sketch/entityIds.ts): a rectangle's four and a slot's four in the order its sketch
   * node's loop runs them, a circle's one, a polygon's one a point (point i's is segment i's).
   */
  ids?: string[];
  /** When derived by a parametric sketch offset relation, references `SketchOffsetSpec.id`. */
  offsetOf?: string;
  /** Parametric standard profile metadata for associative creation and re-editing. */
  parametricProfile?: SketchParametricProfileMeta;
};

/** What a sketch plane is placed from: the face it was started on or a coordinate plane, moved by `offset` along its normal. */
export interface SketchAnchor { kind: 'face' | 'vertices' | 'midpoint' | 'construction' | PlaneKind; offset: number; vertexPlane?: SketchPlane; midpointPlane?: SketchPlane; planeRef?: number; constructionPlane?: SketchPlane; /** Degrees tipped about the plane's X axis (before the offset). */ angle?: number; face?: { plane: SketchPlane; base: { node: number; side: string } | null; /** The face's own outline and holes as sketch shapes (to use, or to snap to). */ outline?: SketchShape[]; pocketFloor?: PocketFloorBinding; /** Validated on explicit linked use; no mesh index is persisted. */ linkSource?: Omit<PlanarFaceOutlineInsetAssociation, 'insetMM'>; linkSourceHint?: string } }
export interface SketchState { plane: SketchPlane; anchor?: SketchAnchor; /** Closed shapes drawn before the current one. */ done?: SketchShape[]; tool: SketchTool; shape: SketchShape | null; base?: { node: number; side: string } | null; /** What the finished profile makes by default. */ make?: Make;
  /** Outline points and edges picked with the Select tool; the dimension open in the viewport editor (len<i>, rad<i>, dist<a>_<b>). */
  picked?: SketchPick[]; editDim?: string | null;
  /** The active outline's original order when a diagnostic activates an earlier shape. */
  activeOutlineIndex?: number;
  /** Set when a finished sketch is reopened: Finish replaces this node instead of adding a feature. */
  editNode?: number;
  /** A reopened sketch: the side ids of its stored main profile, so Finish keeps that shape first even when Select edits another one. */
  mainIds?: string[];
  /** Transient Clear-profile reservation; never serialized into the model. Undo restores it with the draft. */
  clearedSideIds?: string[];
  /** Selected auto-detected enclosed region IDs for trim-free multi-region extrusion (#2173 Part 2). */
  selectedRegionIds?: string[];
  /** Explicit linked profile; manual geometry or plane edits detach it. */
  association?: PlanarFaceOutlineInsetAssociation;
  associationDetached?: boolean;
  /** B1: the sketch's band (sketch/band.ts): its sources are construction shapes of `done`/`shape`; Finish stores it as the sketch's profile. */
  band?: SketchBand;
  /** B1: side ids (`ids[0]`) of the closed shapes picked with the Band tool, not yet made a band. */
  bandPicks?: string[];
  /**
   * A reopened sketch from before R10a (no side ids): its walls' positional names to the ids its shapes took in that
   * order (`side2` → `side[e3]`), so Finish names the later features' references by them (D86).
   */
  positional?: Record<string, string>;
  /** New shapes are drawn as construction (references) while this is on (X). */
  construct?: boolean;
  /** Construction shapes hidden (not drawn, not snapped to); they stay with the sketch. */
  hideConstruction?: boolean;
  /** Associative parametric sketch offset relations active in this draft. */
  offsets?: SketchOffsetSpec[];
  /** Monotonic offset ID counter so removed offset relation IDs are never reused. */
  offsetSeq?: number;
  /** Associative 2D sketch linear/circular pattern groups active in this draft. */
  patterns?: readonly SketchPatternGroup[];
  /** Plane-free 3D sketch mode flag (#3895). When absent, existing 2D planar sketch behavior is 100% unchanged. */
  sketch3d?: true;
  /** 3D sketch entities (`point3d`, `line3d`, `arc3d`, `spline3d`) with optional associative snap refs. */
  entities3d?: Sketch3DEntity[];
  /** 3D geometric constraints solved in Stage 2 after 2D planar constraints. */
  constraints3d?: Sketch3DConstraint[];
  /** 3D parametric dimensions (supporting `Dim` expressions) solved in Stage 2. */
  dimensions3d?: Sketch3DDimension[];
}
export type Make = 'extrude' | 'revolve-y' | 'revolve-x' | 'pipe' | 'loft';
