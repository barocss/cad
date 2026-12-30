import type { Brep, BrepCheckReport } from '../../brep/brep-core.js';
import type { Point } from '../../types.js';

export type ImprintProjectionMode = 'on-surface' | 'along-direction' | 'closest-point';

export type ImprintRegionPurpose =
  | 'fea-load'
  | 'thermal-pad'
  | 'decal'
  | 'appearance'
  | 'contact-footprint'
  | 'general';

export type ImprintRegionRole = 'interior-island' | 'outer-complement' | 'partition';

export interface ImprintFaceOptions {
  /** Operation identifier used for lineage and generated edge/vertex prefixes (default: `imprint`). */
  readonly id?: string;
  /** Semantic purpose of the imprinted sub-faces (default: `'general'`). */
  readonly purpose?: ImprintRegionPurpose;
  /** Optional semantic tag included in persistent sub-face IDs (e.g. `'fea_load'`, `'thermal_pad'`). */
  readonly imprintTag?: string;
  /** Curve projection mode onto the target face (default: `'on-surface'`). */
  readonly projection?: ImprintProjectionMode;
  /** Required when `projection === 'along-direction'`. */
  readonly direction?: readonly [number, number, number];
  /**
   * When `projection === 'on-surface'` (default) and a curve is off-surface, automatically fall back
   * to `'closest-point'` projection (default: `true`).
   */
  readonly autoProject?: boolean;
  /** Optional explicit piece names passed to cellular face splitting. */
  readonly names?: readonly string[];
  /** Optional appearance colors keyed by role or sub-face index (for decals / two-tone appearances). */
  readonly regionColors?: readonly string[] | Readonly<Partial<Record<ImprintRegionRole, string>>>;
  /** Maximum allowed absolute volume drift in mm^3 (default: max(1e-3, 1e-4 * |V|)). */
  readonly volumeTolerance?: number;
}

export interface ImprintSubFaceRecord {
  readonly faceId: string;
  readonly name: string;
  readonly persistentId: string;
  readonly qualifiedId: string;
  readonly sourceFaceId: string;
  readonly role: ImprintRegionRole;
  readonly purpose: ImprintRegionPurpose;
  readonly area: number;
  readonly centroid: Point;
  readonly loopCount: number;
  readonly hasInnerLoop: boolean;
  readonly adjacentFaces: readonly string[];
  readonly color?: string;
}

export interface ImprintFaceResult {
  readonly brep: Brep;
  readonly sourceFace: string;
  readonly subFaces: readonly ImprintSubFaceRecord[];
  readonly persistentIds: readonly string[];
  readonly regionTags: Readonly<Record<string, ImprintRegionPurpose>>;
  readonly volumeBefore: number;
  readonly volumeAfter: number;
  readonly volumeDelta: number;
  readonly strictCheck: BrepCheckReport;
  readonly lineageAttached: boolean;
  readonly projectedCurvesCount: number;
  readonly cellularPasses: number;
}

export interface ImprintMultiFaceOptions extends ImprintFaceOptions {
  /** When true, skip faces that a curve does not intersect instead of throwing (default: `true`). */
  readonly skipNonIntersectingFaces?: boolean;
}

export interface ImprintMultiFaceResult {
  readonly brep: Brep;
  readonly sourceFaces: readonly string[];
  readonly imprintedFaces: readonly string[];
  readonly subFaces: readonly ImprintSubFaceRecord[];
  readonly persistentIds: readonly string[];
  readonly regionTags: Readonly<Record<string, ImprintRegionPurpose>>;
  readonly volumeBefore: number;
  readonly volumeAfter: number;
  readonly volumeDelta: number;
  readonly strictCheck: BrepCheckReport;
  readonly lineageAttached: boolean;
}

export interface ImprintContactFootprintOptions {
  /** Operation identifier prefix (default: `'contact_imprint'`). */
  readonly id?: string;
  /** Restrict imprinting to specific face IDs/names on `targetBrep`. */
  readonly targetFaces?: readonly string[];
  /** Restrict footprint extraction to specific face IDs/names on `toolBrep`. */
  readonly toolFaces?: readonly string[];
  /** Semantic purpose tag for imprinted contact regions (default: `'contact-footprint'`). */
  readonly purpose?: ImprintRegionPurpose;
  /** Optional semantic tag for persistent sub-face IDs (default: `'contact'`). */
  readonly imprintTag?: string;
  /** Optional appearance colors for imprinted contact regions. */
  readonly regionColors?: readonly string[] | Readonly<Partial<Record<ImprintRegionRole, string>>>;
  /** Geometric proximity tolerance for coplanar / SSI contact detection in mm (default: `0.05`). */
  readonly contactTolerance?: number;
  /** Maximum allowed volume drift in mm^3. */
  readonly volumeTolerance?: number;
}

export interface ImprintContactPairRecord {
  readonly targetFaceId: string;
  readonly toolFaceId: string;
  readonly contactMode: 'coplanar-footprint' | 'ssi-intersection';
  readonly extractedCurveCount: number;
  readonly createdSubFaceIds: readonly string[];
}

export interface ImprintContactFootprintResult {
  readonly brep: Brep;
  readonly contactPairs: readonly ImprintContactPairRecord[];
  readonly subFaces: readonly ImprintSubFaceRecord[];
  readonly persistentIds: readonly string[];
  readonly regionTags: Readonly<Record<string, ImprintRegionPurpose>>;
  readonly volumeBefore: number;
  readonly volumeAfter: number;
  readonly volumeDelta: number;
  readonly strictCheck: BrepCheckReport;
  readonly lineageAttached: boolean;
}

export interface ImprintBBox3 {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

export interface ImprintPlaneInfo {
  readonly origin: Point;
  readonly normal: Point;
}
