// Pure document-level 2D drawing schema types (zero upward dependencies).
import type { DrawingScope } from './drawingScopeTypes';
import type { Sig, Vec3 } from './refTypes';
import type { TableCell, TableColumn } from './tableTypes';

export type XY = [number, number];
export type ViewId = 'front' | 'top' | 'right' | 'iso';
export type StandardViewId = ViewId;
export type PictorialViewId = 'iso' | 'dimetric' | 'trimetric';
export type SheetViewId = ViewId | PictorialViewId;
export type SectionViewId = 'front' | 'top' | 'right';
export type SectionRef = `section:${string}`;
export type DetailRef = `detail:${string}`;
export type FlatPatternRef = `flat_pattern:${string}`;
export type DimView = ViewId | SectionRef | DetailRef | FlatPatternRef;
export type DetailParent = 'front' | 'top' | 'right' | `section:${string}`;

/** Discrete 90° sheet-metal flat-pattern view rotation in degrees (#3859). */
export type FlatPatternRotationDeg = 0 | 90 | 180 | 270;

/** First-class sheet-metal Flat Pattern drawing view placed on a drawing sheet (#3859). */
export interface DrawingFlatPatternView {
  /** Stable view ID (e.g. `'FP1'`); referenced in dimensions as `flat_pattern:${id}`. */
  readonly id: string;
  /** Optional target sheet-metal body key in the document (defaults to the first sheet-metal body). */
  readonly bodyKey?: string;
  /** Independent view scale (defaults to sheet scale). */
  readonly scale?: number;
  /** Discrete 90° CCW rotation in degrees (`0 | 90 | 180 | 270`, default `0`). */
  readonly rotationDeg?: FlatPatternRotationDeg;
  /** Optional sheet center placement `[x, y]` in sheet mm (auto-packed when omitted). */
  readonly at?: XY;
  /** Optional stationary fixed face name override passed to `flatPattern`. */
  readonly fixedFace?: string;
  /** Show ISO 128 bend centerlines (UP = Type 04 chain, DOWN = Type 05 double-dot chain; default `true`). */
  readonly showBendLines?: boolean;
  /** Show bend notes beside each bend line (e.g. `UP 90° R2.0`; default `true`). */
  readonly showBendNotes?: boolean;
  /** Show circular hole center marks on the flat pattern (default `true`). */
  readonly showCenterMarks?: boolean;
  /** Automatically place a synchronized sheet Bend Table (`from: 'bends'`) when none is authored (default `false`). */
  readonly includeBendTable?: boolean;
  /** Optional view title label override (default `'FLAT PATTERN'`). */
  readonly label?: string;
}

export type DrawingStandard = 'iso' | 'asme';
export type DrawingUnits = 'mm' | 'inch';
export interface UnitPrecision { mm?: number; inch?: number }
export const INCH_FRACTION_DENOMINATORS = [2, 4, 8, 16, 32, 64] as const;
export type InchFractionDenominator = (typeof INCH_FRACTION_DENOMINATORS)[number];
export interface UnitSettings {
  standard?: DrawingStandard;
  units?: DrawingUnits;
  dual?: boolean;
  precision?: UnitPrecision;
  inchFraction?: InchFractionDenominator;
}

export type DetailShape = 'circle' | 'rect';
export interface DrawingDetail { id: string; view: DetailParent; center: XY; radius: number; shape?: DetailShape; width?: number; height?: number; scale?: number; at?: XY }
export interface DrawingBreak { axis: 'x' | 'y' | 'z'; from: number; to: number }
export interface ForeshortenedRadius { origin: XY }

export interface NoteTarget { edge: string; at: 'end'; near: Vec3; endpoint: 'min' | 'max'; sig: Sig; was?: string }
export interface DrawingFace { name: string; points: Vec3[] }
export interface DrawingFaceRef { face: string; near: Vec3 }

export type DatumTargetKind = 'point' | 'line' | 'area';
export type DatumTargetArea = { shape: 'circle'; at: XY; d: number } | { shape: 'rect'; at: XY; w: number; h: number };
export type DatumTargetPoint = { edge: string; at: 'end'; near: Vec3; endpoint?: 'min' | 'max'; sig?: Sig; was?: string };
interface DatumTargetBase { id: string; letter: string; number: number; view: ViewId; place: XY; moveable?: true }
export type DrawingPointDatumTarget = DatumTargetBase & { kind?: 'point'; point: DatumTargetPoint; line?: never; area?: never };
export type DrawingLineDatumTarget = DatumTargetBase & { kind: 'line'; line: { from: XY; to: XY }; point?: never; area?: never };
export type DrawingAreaDatumTarget = DatumTargetBase & { kind: 'area'; area: DatumTargetArea; point?: never; line?: never };
export type DrawingDatumTarget = DrawingPointDatumTarget | DrawingLineDatumTarget | DrawingAreaDatumTarget;

export const CHARACTERISTICS = [
  'position', 'straightness', 'flatness', 'circularity', 'cylindricity',
  'profile-line', 'profile-surface', 'parallelism', 'perpendicularity',
  'angularity', 'concentricity', 'symmetry', 'circular-runout', 'total-runout',
] as const;
export type Characteristic = typeof CHARACTERISTICS[number];
export type MaterialModifier = 'maximum' | 'least';
export type AroundModifier = 'all-around' | 'all-over';

export interface DrawingFrameComposite {
  value: number;
  datums: string[];
  diameter?: boolean;
  material?: MaterialModifier;
  datumModifiers?: Record<string, MaterialModifier>;
}

interface DrawingFrameFields {
  id: string;
  characteristic: Characteristic;
  value: number;
  datums: string[];
  diameter?: boolean;
  material?: MaterialModifier;
  datumModifiers?: Record<string, MaterialModifier>;
  projected?: number;
  freeState?: boolean;
  tangentPlane?: boolean;
  composite?: DrawingFrameComposite;
  stacked?: DrawingFrameComposite;
  sphere?: boolean;
  statistical?: boolean;
  unequal?: number;
  around?: AroundModifier;
}

export type DrawingFrame = DrawingFrameFields & (
  | { dim: string; view?: never; place?: never }
  | { dim?: never; view: DimView; place: XY }
);

export const TITLE_FIELDS = [
  ['organization', 'Organization'], ['number', 'Drawing number'], ['drawnBy', 'Drawn by'],
  ['checkedBy', 'Checked by'], ['material', 'Material'], ['finish', 'Finish'],
] as const;
export type TitleField = typeof TITLE_FIELDS[number][0];
export type DrawingTitleBlock = { template: 'basic' | 'extended' } & Partial<Record<TitleField, string>>;

export interface DrawingRevision {
  revision: string;
  date: string;
  description: string;
  by?: string;
  eco?: string;
  autoSheets?: boolean;
  autoZones?: boolean;
  manualSheets?: string;
  manualZones?: string;
}

export interface RevisionMarkerSheetEntry {
  readonly id: string;
  readonly number: number;
  readonly size: 'A4' | 'A3';
}

/** Alternate assembly position overlay projected onto a drawing view in ISO 128 PHANTOM line style (#3890). */
export interface DrawingOverlayPosition {
  readonly assemblyPositionId: string;
  readonly lineStyle?: 'phantom';
}

/** Per-view independent evaluation state binding that never mutates active document state (#3890). */
export interface DrawingViewState {
  readonly configRowId?: string;
  readonly assemblyPositionId?: string;
  readonly explodedViewId?: string;
  readonly showExplodeTrails?: boolean;
  readonly displayStateId?: string;
  readonly overlayPositions?: readonly DrawingOverlayPosition[];
}

export interface DrawingSheet { id: string; name?: string; size?: 'A4' | 'A3'; scale?: number; views: string[]; /** Immutable configuration rowId bound to this sheet (#3872). */ configurationRowId?: string; /** Optional configuration ID/name fallback bound to this sheet (#3872). */ configuration?: string; /** Optional sheet-level default view state binding (#3890). */ viewState?: DrawingViewState }

export interface CentreRef { edge: string; near: Vec3; sig?: Sig; was?: string }
export interface EdgeRef { edge: string; near: Vec3; sig?: Sig; was?: string }

export interface DimPoint {
  edge: string;
  at: 'end' | 'center' | 'pcd' | 'virtual-sharp' | 'com';
  near: Vec3;
  sig?: Sig;
  was?: string;
  ring?: CentreRef[];
  second?: EdgeRef;
  virtualSharpId?: string;
  bodyKey?: string;
  comId?: string;
}

export type Tolerance =
  | { kind: 'symmetric'; value: number }
  | { kind: 'deviation'; upper: number; lower: number }
  | { kind: 'fit'; code: string };

export type LinearArrowSide = 'inside' | 'outside';
export type LinearArrowPlacement = Partial<Record<'a' | 'b', LinearArrowSide>>;

export interface LinearExtensionJog {
  readonly side: 'a' | 'b';
  readonly offset: number;
  readonly at?: number;
}

export interface LinearCrossingBreakTarget {
  readonly id: string;
  readonly orient: 'horizontal' | 'vertical' | 'aligned';
  readonly aEdge: string;
  readonly bEdge: string;
}

export interface LinearCrossingBreak {
  readonly over: string;
  readonly gap: number;
  readonly target: LinearCrossingBreakTarget;
}

export interface ArcLengthDimensionData { id: string; view: DimView; kind: 'arc-length'; arc: EdgeRef; place: XY }
export interface ChamferDimensionData { id: string; view: DimView; kind: 'chamfer'; chamfer: EdgeRef; adjacent: EdgeRef; place: XY }
export interface RadialThicknessDimensionData { id: string; view: DimView; kind: 'radial-thickness'; first: EdgeRef; second: EdgeRef; place: XY }
export interface CylinderFaceRef { face: string; near: Vec3; sig?: Sig; was?: string }
export interface CylinderDiameterDimensionData { id: string; view: DimView; kind: 'cylinder-diameter'; cylinder: CylinderFaceRef; place: XY }
export type CircleSeparationMode = 'min' | 'max';
export interface CircleSeparationDimensionData { id: string; view: DimView; kind: 'circle-separation'; first: EdgeRef; second: EdgeRef; mode: CircleSeparationMode; place: XY }

export type DrawingDimension = ({
  tol?: Tolerance;
  count?: number;
  auto?: true;
  basic?: true;
  displayDecimals?: number;
  template?: string;
}) & (
  | { id: string; view: DimView; kind: 'linear'; a: DimPoint; b: DimPoint; orient: 'horizontal' | 'vertical' | 'aligned'; place: XY; hideExtension?: 'a' | 'b'; arrowPlacement?: LinearArrowPlacement; crossingBreak?: LinearCrossingBreak; extensionJog?: LinearExtensionJog }
  | { id: string; view: DimView; kind: 'diameter'; edge: string; near: Vec3; place: XY; sig?: Sig; was?: string }
  | { id: string; view: DimView; kind: 'radius'; edge: string; near: Vec3; place: XY; sig?: Sig; was?: string; foreshorten?: ForeshortenedRadius }
  | ArcLengthDimensionData
  | ChamferDimensionData
  | RadialThicknessDimensionData
  | CylinderDiameterDimensionData
  | CircleSeparationDimensionData
  | { id: string; view: DimView; kind: 'pcd'; ring: CentreRef[]; place: XY }
  | { id: string; view: DimView; kind: 'angle'; a: EdgeRef; b: EdgeRef; place: XY; mode?: 'reflex' }
);

export type DrawingDatum = { id: string; letter: string; view: ViewId; place: XY } & ({ edge: EdgeRef; face?: never } | { face: DrawingFaceRef; edge?: never });
export interface DrawingNote { id: string; text: string; at: XY; leader?: { view: ViewId; at: XY; target?: NoteTarget }; sheet?: string }
export type TableCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/** Configuration options for an auto-synchronized Drawing Family Table (`from: 'family'`, #3872). */
export interface FamilyTableConfig {
  /** Parameter names to display as dimension columns (default: all overridden parameters across rows, sorted). */
  parameters?: string[];
  /** Feature keys to display as suppression state columns (`S` / `U`). */
  suppressedFeatures?: string[];
  /** Optional subset of configuration `rowId` / `id` selectors to include (default: all rows in order). */
  rowIds?: string[];
  /** Display immutable `rowId` column (default: false). */
  includeRowId?: boolean;
  /** Display BOM `partNumber` column when any row defines one (default: true). */
  includePartNumber?: boolean;
  /** Display `description` column when any row defines one (default: false). */
  includeDescription?: boolean;
  /** Optional fixed decimal precision for parameter columns (0..6; default adapts up to 6 decimals for <= 1e-6 mm accuracy). */
  digits?: number;
  /** Optional unit label for parameter columns (default: `'mm'`). */
  unit?: string;
}

/** Configuration options for a CSV-linked Drawing General Table (`from: 'csv'`, #3872). */
export interface CsvTableSource {
  /** Raw RFC-4180 CSV text (header + data rows). */
  content: string;
  /** Optional source filename/label shown in table notes. */
  sourceName?: string;
  /** Optional delimiter character (default: `','`). */
  delimiter?: ',' | ';' | '\t';
  /** Whether the first non-empty row contains column headers (default: `true`). */
  hasHeader?: boolean;
  /** Optional per-header unit labels (e.g. `{ Length: 'mm' }`). */
  units?: Record<string, string>;
  /** Optional decimal digits for numeric columns (0..6). */
  digits?: number;
}

export interface DrawingTable {
  id: string;
  title?: string;
  columns?: TableColumn[];
  rows?: TableCell[][];
  from?: string;
  /** Options when `from === 'family'` (#3872). */
  family?: FamilyTableConfig;
  /** Options when `from === 'csv'` (#3872). */
  csv?: CsvTableSource;
  at?: XY;
  corner?: TableCorner;
  whole?: boolean;
}

export interface DrawingArcCenterline { id: string; view: SectionViewId; first: EdgeRef; second: EdgeRef }
export interface DrawingCenterMarkGroup { id: string; kind: 'linear'; view: SectionViewId; members: CentreRef[]; connectingLines: boolean }
export interface DrawingBisectorCenterline { id: string; view: SectionViewId; first: EdgeRef; second: EdgeRef }
export interface DrawingVirtualSharp { id: string; view: SectionViewId; first: EdgeRef; second: EdgeRef }
export interface DrawingCenterOfMass { id: string; view: SectionViewId; bodyKey: string; hidden?: true; diameter?: number }
export type OrdinateAxis = 'horizontal' | 'vertical';
export interface DrawingOrdinateMember { id: string; point: DimPoint; jog?: number; template?: string }
export interface DrawingOrdinateGroup { id: string; view: SectionViewId; axis: OrdinateAxis; origin: DimPoint; lineCoord: number; autoSpace?: boolean; members: DrawingOrdinateMember[] }

export type BaselineAxis = 'horizontal' | 'vertical';
export interface DrawingBaselineMember { id: string; point: DimPoint; template?: string }
export interface DrawingBaselineGroup { id: string; view: SectionViewId; axis: BaselineAxis; origin: DimPoint; lineCoord: number; spacing?: number; members: DrawingBaselineMember[] }
export interface DrawingHoleTableMember { id: string; tag: string; owner: string; rim: EdgeRef }
export interface DrawingHoleTable { id: string; title?: string; view: SectionViewId; origin: DimPoint; members: DrawingHoleTableMember[]; at?: XY; corner?: TableCorner }
export interface DrawingRevisionMarker { id: string; revision: string; sheet: string; at: XY; hidden?: true }
export interface DrawingInspectionItem { id: string; number: number; dim: string; targetKey: string; offset?: XY }

export interface DrawingInspectionSnapshotEntry {
  readonly id: string;
  readonly number: number;
  readonly dim: string;
  readonly targetKey: string;
  readonly nominalMm: number | null;
  readonly text: string | null;
  readonly toleranceSummary: string | null;
}

export interface DrawingInspectionBaseline {
  readonly revision: string;
  readonly entries: readonly DrawingInspectionSnapshotEntry[];
}

export type EdgeConditionSign = '+' | '-' | '±' | 'unspecified';
export type EdgeConditionDirection = 'any' | 'horizontal' | 'vertical';

export interface DrawingEdgeCondition {
  id: string;
  view: SectionViewId;
  edge: EdgeRef;
  place: XY;
  sign: EdgeConditionSign;
  upperMm?: number;
  lowerMm?: number;
  direction: EdgeConditionDirection;
  allAround?: true;
}

export interface SectionHalf { line: 'vertical' | 'horizontal'; at: number; cut: 'after' | 'before' }
export interface SectionStep { past: number; at: number }
export interface SectionRemoved { at?: XY; scale?: number }
export interface DrawingSection {
  id: string;
  view: SectionViewId;
  at: number;
  dir?: [number, number, number];
  half?: SectionHalf;
  steps?: SectionStep[];
  along?: 'horizontal' | 'vertical';
  removed?: SectionRemoved;
  revolved?: true;
  hideHatch?: true;
}

export type RoomSide = 'above' | 'below' | 'left' | 'right';
export type ViewRoom = Partial<Record<SheetViewId, Partial<Record<RoomSide, number>>>>;

export interface SheetContext {
  n: number;
  of: number;
  sheets: { name: string; size: 'A4' | 'A3' }[];
  where: Record<string, number>;
  allViews: SheetViewId[];
  dimensionIdsOnOtherSheets?: readonly string[];
  heldDimensionIds?: readonly string[];
  circleOnly: string[];
  viewOnly: string[];
  lineOnly: string[];
  sectionViewOnly: string[];
  stale: string[];
  balloonsHere: boolean;
  datumIds?: readonly string[];
  noteIds?: readonly string[];
  frameIds?: readonly string[];
  sectionLetters?: readonly string[];
  datumLetters: string[];
  datumFirst: Record<string, string>;
  sheetEntries?: readonly RevisionMarkerSheetEntry[];
  allRevisionMarkers?: readonly DrawingRevisionMarker[];
  allDimensions?: readonly DrawingDimension[];
  allDatumTargets?: readonly { readonly id: string; readonly letter: string; readonly number: number }[];
  allInspectionItems?: readonly DrawingInspectionItem[];
}

export interface DrawingSettings {
  scope?: DrawingScope;
  /** Immutable configuration rowId bound to this drawing's projected views (survives renames, #3872). */
  configurationRowId?: string;
  /** Optional configuration ID/name fallback bound to this drawing's projected views (#3872). */
  configuration?: string;
  sheet: 'A4' | 'A3';
  sheets?: DrawingSheet[];
  scale?: number;
  projection: 'third' | 'first';
  standard?: DrawingStandard;
  units?: DrawingUnits;
  dual?: boolean;
  precision?: UnitPrecision;
  inchFraction?: InchFractionDenominator;
  hidden: boolean;
  centers?: boolean;
  tangent?: boolean;
  weldSymbols?: boolean;
  balloons?: boolean;
  section?: { y: number };
  sections?: DrawingSection[];
  details?: DrawingDetail[];
  /** First-class sheet-metal Flat Pattern drawing views placed on the sheet (#3859). */
  flatPatterns?: DrawingFlatPatternView[];
  breaks?: DrawingBreak[];
  title?: string;
  titleBlock?: DrawingTitleBlock;
  revisions?: DrawingRevision[];
  revision?: string;
  revisedModel?: string;
  dimensions: DrawingDimension[];
  notes?: DrawingNote[];
  tables?: DrawingTable[];
  views?: SheetViewId[];
  /** Per-view independent state bindings (configuration row, assembly position, exploded view, phantom overlays, display state, #3890). */
  viewStates?: Partial<Record<SheetViewId, DrawingViewState>>;
  room?: ViewRoom;
  viewOffsets?: Partial<Record<SheetViewId, XY>>;
  orientation?: 'x+' | 'y+' | 'x-';
  tolerancing?: 'plus-minus' | 'geometric';
  datums?: DrawingDatum[];
  datumTargets?: DrawingDatumTarget[];
  frames?: DrawingFrame[];
  arcCenterlines?: DrawingArcCenterline[];
  centerMarkGroups?: DrawingCenterMarkGroup[];
  bisectorCenterlines?: DrawingBisectorCenterline[];
  virtualSharps?: DrawingVirtualSharp[];
  centerOfMass?: DrawingCenterOfMass[];
  ordinateGroups?: DrawingOrdinateGroup[];
  baselineGroups?: DrawingBaselineGroup[];
  holeTables?: DrawingHoleTable[];
  revisionMarkers?: DrawingRevisionMarker[];
  inspectionItems?: DrawingInspectionItem[];
  inspectionBaselines?: DrawingInspectionBaseline[];
  edgeConditions?: DrawingEdgeCondition[];
  sheetContext?: SheetContext;
}
