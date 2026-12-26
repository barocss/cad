// Non-Destructive B-Rep Face Imprinting (imprintCurvesOnFace Cellular Co-Refinement, #3473).
// Partitions planar, cylindrical, and NURBS B-Rep faces along projected curves or mating contact
// footprints without altering solid volume, while preserving persistent sub-face IDs, lineage,
// and strict B-Rep manifold validity for FEA loads, thermal pads, decals, and two-tone appearances.
import { curveDomain, curveEvaluator, evaluateSurface, surfaceDomain, validateCurve } from '../core/math.js';
import { dot, sub, dist, dotSub, unit } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import {
  BrepError,
  checkBrep,
  isFacetFace,
  isLineCurve,
  type Brep,
  type BrepCheckReport,
  type BrepEdge,
  type BrepFace,
  type BrepLoop,
} from '../brep/brep-core.js';
import {
  attachOperationLineage,
  formatSplitQualifiedFaceId,
  qualifySplitFaceNeighborhoods,
  stripPieceSuffix,
} from '../brep/brep-lineage.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import {
  buildAnalyticFaces,
  curve2,
  regionRings,
  splitFaceAlongCurve,
  splitFaceAlongCurvesPartial,
  type FaceSplit,
} from '../brep/analytic-boolean.js';
import { curve3Of } from '../brep/boolean-geometry.js';
import {
  booleanCurveRegions,
  regionArea,
  ringArea,
  segReverse,
  type CurveSegment2,
} from '../brep/curved-arrangement.js';
import type { Curve3, GFace, P3 } from '../brep/analytic-surface.js';
import { solveFacePairSSI } from '../brep/tolerant-ssi-boolean.js';
import { projectCurvesOntoFaces } from './project-curve.js';
import type { Curve, Point, Surface } from '../types.js';

import { isFiniteNum } from '../core/kernel-ssot-utils.js';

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

interface ImprintBBox3 {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

interface ImprintPlaneInfo {
  readonly origin: Point;
  readonly normal: Point;
}

function imprintInputError(detail: string): BrepError {
  return new BrepError('INPUT', `[INVALID_INPUT] face imprint: ${detail}`);
}

function imprintSafeTag(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.length > 0 ? cleaned : 'imprint';
}

function imprintNormalizeVec3(v: readonly number[] | undefined): readonly [number, number, number] | null {
  if (!v || v.length !== 3) return null;
  const x = v[0];
  const y = v[1];
  const z = v[2];
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  const m = Math.hypot(x, y, z);
  if (!(m > 1e-12)) return null;
  return [x / m, y / m, z / m];
}

function imprintResolveTargetFace(brep: Brep, selector: string): BrepFace {
  const trimmed = typeof selector === 'string' ? selector.trim() : '';
  if (!trimmed) throw imprintInputError('face selector must be a non-empty string');
  for (let i = 0; i < brep.faces.length; i++) {
    if (brep.faces[i].id === trimmed) return brep.faces[i];
  }
  const byName: BrepFace[] = [];
  for (let i = 0; i < brep.faces.length; i++) {
    if (brep.faces[i].name === trimmed) byName.push(brep.faces[i]);
  }
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) {
    throw imprintInputError(`face selector "${trimmed}" matched ${byName.length} faces; specify an exact face id`);
  }
  const byBase: BrepFace[] = [];
  for (let i = 0; i < brep.faces.length; i++) {
    const face = brep.faces[i];
    const base = stripPieceSuffix(face.name ?? face.id);
    if (base === trimmed) byBase.push(face);
  }
  if (byBase.length === 1) return byBase[0];
  if (byBase.length > 1) {
    throw imprintInputError(`face selector "${trimmed}" matched ${byBase.length} split faces; specify an exact face id`);
  }
  throw imprintInputError(`target face "${trimmed}" not found in B-Rep`);
}

function imprintAssertSolidBrep(brep: Brep): void {
  if (!brep || brep.format !== 'barocss-brep' || !Array.isArray(brep.faces) || brep.faces.length === 0) {
    throw imprintInputError('brep must be a valid non-empty barocss-brep');
  }
  const hasSolid = brep.bodies.some((b) => b.kind === 'solid');
  if (!hasSolid) {
    throw imprintInputError('face imprinting requires a closed solid B-Rep body');
  }
}

function imprintValidateCurves(curves: Curve | readonly Curve[]): readonly Curve[] {
  const list: readonly Curve[] = Array.isArray(curves) ? curves : [curves as Curve];
  if (list.length === 0 || list.length > 64) {
    throw imprintInputError('provide between 1 and 64 imprint curves');
  }
  for (let i = 0; i < list.length; i++) {
    try {
      validateCurve(list[i]);
    } catch (cause) {
      throw imprintInputError(`curve[${i}] is invalid: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  return list;
}

function imprintBuildMaps(brep: Brep): {
  readonly faceMap: Map<string, BrepFace>;
  readonly loopMap: Map<string, BrepLoop>;
  readonly edgeMap: Map<string, BrepEdge>;
  readonly coedgeEdgeMap: Map<string, string>;
} {
  const faceMap = new Map<string, BrepFace>();
  for (let i = 0; i < brep.faces.length; i++) faceMap.set(brep.faces[i].id, brep.faces[i]);
  const loopMap = new Map<string, BrepLoop>();
  for (let i = 0; i < brep.loops.length; i++) loopMap.set(brep.loops[i].id, brep.loops[i]);
  const edgeMap = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeMap.set(brep.edges[i].id, brep.edges[i]);
  const coedgeEdgeMap = new Map<string, string>();
  for (let i = 0; i < brep.coedges.length; i++) coedgeEdgeMap.set(brep.coedges[i].id, brep.coedges[i].edge);
  return { faceMap, loopMap, edgeMap, coedgeEdgeMap };
}

function imprintFaceEdgeIds(
  face: BrepFace,
  loopMap: Map<string, BrepLoop>,
  coedgeEdgeMap: Map<string, string>,
): Set<string> {
  const edges = new Set<string>();
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopMap.get(face.loops[li]);
    if (!loop) continue;
    for (let ci = 0; ci < loop.coedges.length; ci++) {
      const edgeId = coedgeEdgeMap.get(loop.coedges[ci]);
      if (edgeId) edges.add(edgeId);
    }
  }
  return edges;
}

function imprintSampleLoopPoints(
  brep: Brep,
  loop: BrepLoop,
  curvedSamplesPerEdge: number,
): Point[] {
  const coedgeMap = new Map<string, (typeof brep.coedges)[number]>();
  for (let i = 0; i < brep.coedges.length; i++) coedgeMap.set(brep.coedges[i].id, brep.coedges[i]);
  const edgeMap = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeMap.set(brep.edges[i].id, brep.edges[i]);
  const pts: Point[] = [];
  for (let ci = 0; ci < loop.coedges.length; ci++) {
    const co = coedgeMap.get(loop.coedges[ci]);
    if (!co) continue;
    const edge = edgeMap.get(co.edge);
    if (!edge) continue;
    const [t0, t1] = curveDomain(edge.curve);
    const evalCurve = curveEvaluator(edge.curve);
    const count = isLineCurve(edge.curve) ? 1 : curvedSamplesPerEdge;
    for (let s = 0; s < count; s++) {
      const frac = s / count;
      const t = co.sense === 'forward' ? t0 + (t1 - t0) * frac : t1 - (t1 - t0) * frac;
      pts.push(evalCurve(t));
    }
  }
  return pts;
}

function imprintPolygonArea3D(pts: readonly Point[]): { readonly area: number; readonly centroid: Point } {
  if (pts.length < 3) {
    const p = pts[0] ?? ([0, 0, 0] as Point);
    return { area: 0, centroid: p };
  }
  const p0 = pts[0];
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const ux = a[0] - p0[0];
    const uy = a[1] - p0[1];
    const uz = a[2] - p0[2];
    const vx = b[0] - p0[0];
    const vy = b[1] - p0[1];
    const vz = b[2] - p0[2];
    nx += uy * vz - uz * vy;
    ny += uz * vx - ux * vz;
    nz += ux * vy - uy * vx;
  }
  const normLen = Math.hypot(nx, ny, nz);
  const area = 0.5 * normLen;
  if (normLen > 1e-12) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const ux = a[0] - p0[0];
      const uy = a[1] - p0[1];
      const uz = a[2] - p0[2];
      const vx = b[0] - p0[0];
      const vy = b[1] - p0[1];
      const vz = b[2] - p0[2];
      const tx = uy * vz - uz * vy;
      const ty = uz * vx - ux * vz;
      const tz = ux * vy - uy * vx;
      const signedTri2 = (tx * nx + ty * ny + tz * nz) / normLen;
      cx += ((p0[0] + a[0] + b[0]) / 3) * signedTri2;
      cy += ((p0[1] + a[1] + b[1]) / 3) * signedTri2;
      cz += ((p0[2] + a[2] + b[2]) / 3) * signedTri2;
    }
    return { area, centroid: [cx / normLen, cy / normLen, cz / normLen] };
  }
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < pts.length; i++) {
    sx += pts[i][0];
    sy += pts[i][1];
    sz += pts[i][2];
  }
  return { area, centroid: [sx / pts.length, sy / pts.length, sz / pts.length] };
}

function imprintFaceAreaAndCentroid(
  brep: Brep,
  face: BrepFace,
  loopMap: Map<string, BrepLoop>,
): { readonly area: number; readonly centroid: Point; readonly hasInnerLoop: boolean } {
  let outerArea = 0;
  let innerArea = 0;
  let mx = 0;
  let my = 0;
  let mz = 0;
  let fallbackCentroid: Point = [0, 0, 0];
  let hasOuter = false;
  let hasInnerLoop = false;
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopMap.get(face.loops[li]);
    if (!loop) continue;
    const pts = imprintSampleLoopPoints(brep, loop, 32);
    const poly = imprintPolygonArea3D(pts);
    if (loop.kind === 'inner') {
      hasInnerLoop = true;
      innerArea += poly.area;
      mx -= poly.area * poly.centroid[0];
      my -= poly.area * poly.centroid[1];
      mz -= poly.area * poly.centroid[2];
    } else {
      outerArea += poly.area;
      mx += poly.area * poly.centroid[0];
      my += poly.area * poly.centroid[1];
      mz += poly.area * poly.centroid[2];
      if (!hasOuter) {
        fallbackCentroid = poly.centroid;
        hasOuter = true;
      }
    }
  }
  const netArea = Math.max(0, outerArea - innerArea);
  const centroid: Point = netArea > 1e-12 ? [mx / netArea, my / netArea, mz / netArea] : fallbackCentroid;
  return { area: netArea, centroid, hasInnerLoop };
}

function imprintResolveColorForSubFace(
  regionColors: ImprintFaceOptions['regionColors'],
  role: ImprintRegionRole,
  index: number,
): string | undefined {
  if (!regionColors) return undefined;
  if (Array.isArray(regionColors)) {
    return typeof regionColors[index] === 'string' ? regionColors[index] : undefined;
  }
  const map = regionColors as Readonly<Partial<Record<ImprintRegionRole, string>>>;
  return typeof map[role] === 'string' ? map[role] : undefined;
}

function imprintApplyColors(
  brep: Brep,
  colorByFaceId: ReadonlyMap<string, string>,
): Brep {
  if (colorByFaceId.size === 0) return brep;
  const faces = brep.faces.map((f) => {
    const color = colorByFaceId.get(f.id);
    return color ? { ...f, color } : f;
  });
  return { ...brep, faces };
}

function imprintIsOffSurfaceError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('OFF_SURFACE');
}

function imprintIsOffFaceError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('OFF_FACE');
}

function imprintValidatePositiveTolerance(value: number | undefined, label: string): void {
  if (value !== undefined && !(isFiniteNum(value) && value > 0)) {
    throw imprintInputError(`${label} must be a finite positive number`);
  }
}

function imprintProjectToFace(
  brep: Brep,
  faceId: string,
  curves: readonly Curve[],
  mode: 'along-direction' | 'closest-point',
  direction?: readonly [number, number, number],
): readonly Curve[] {
  const projected = projectCurvesOntoFaces({
    brep,
    faces: [faceId],
    curves,
    mode,
    direction,
    tolerance: 1e-7,
  });
  if (!projected.curves || projected.curves.length === 0) {
    throw new BrepError('GEOMETRY', 'face imprint: curve projection produced no curves on target face');
  }
  return projected.curves;
}

function imprintTrySequentialCellularSplit(
  brep: Brep,
  initialFaceId: string,
  curves: readonly Curve[],
  opId: string,
): { readonly brep: Brep; readonly pieceFaceIds: readonly string[]; readonly passes: number } {
  let workingBrep = brep;
  let activeFaces: string[] = [initialFaceId];
  let passes = 0;

  for (let ci = 0; ci < curves.length; ci++) {
    const curve = curves[ci];
    const nextActive: string[] = [];
    let splitApplied = false;

    for (let fi = 0; fi < activeFaces.length; fi++) {
      const candidateFaceId = activeFaces[fi];
      try {
        const res = splitFaceAlongCurve(workingBrep, candidateFaceId, [curve], {
          id: `${opId}_c${ci}_f${fi}`,
        });
        workingBrep = res.brep;
        for (let pi = 0; pi < res.pieces.length; pi++) {
          for (let k = 0; k < res.pieces[pi].faces.length; k++) {
            nextActive.push(res.pieces[pi].faces[k]);
          }
        }
        splitApplied = true;
        passes++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('OFF_FACE') ||
          msg.includes('NO_SPLIT') ||
          msg.includes('ON_BOUNDARY')
        ) {
          nextActive.push(candidateFaceId);
          continue;
        }
        throw err;
      }
    }

    if (!splitApplied) {
      throw new BrepError(
        'GEOMETRY',
        `face imprint: curve[${ci}] did not partition any active sub-face of "${initialFaceId}"`,
      );
    }
    activeFaces = nextActive;
  }

  return { brep: workingBrep, pieceFaceIds: activeFaces, passes };
}

function imprintResolvePieceFace(
  brep: Brep,
  pieceRef: string,
  faceMap: ReadonlyMap<string, BrepFace>,
): BrepFace | undefined {
  const direct = faceMap.get(pieceRef);
  if (direct) return direct;
  for (let i = 0; i < brep.faces.length; i++) {
    if (brep.faces[i].name === pieceRef) return brep.faces[i];
  }
  return undefined;
}

function imprintClassifySubFaces(
  brep: Brep,
  pieceFaceRefs: readonly string[],
  sourceFaceId: string,
  basePersistentPrefix: string,
  purpose: ImprintRegionPurpose,
  regionColors: ImprintFaceOptions['regionColors'],
): {
  readonly records: readonly ImprintSubFaceRecord[];
  readonly colorByFaceId: ReadonlyMap<string, string>;
} {
  const { faceMap, loopMap, coedgeEdgeMap } = imprintBuildMaps(brep);
  const neighborhoods = qualifySplitFaceNeighborhoods(brep);

  const resolvedFaces: BrepFace[] = [];
  const seenFaceIds = new Set<string>();
  for (let i = 0; i < pieceFaceRefs.length; i++) {
    const face = imprintResolvePieceFace(brep, pieceFaceRefs[i], faceMap);
    if (face && !seenFaceIds.has(face.id)) {
      seenFaceIds.add(face.id);
      resolvedFaces.push(face);
    }
  }

  const edgeSets = new Map<string, Set<string>>();
  const innerLoopFlags = new Map<string, boolean>();
  const metricsMap = new Map<string, { readonly area: number; readonly centroid: Point; readonly hasInnerLoop: boolean }>();

  for (let i = 0; i < resolvedFaces.length; i++) {
    const face = resolvedFaces[i];
    edgeSets.set(face.id, imprintFaceEdgeIds(face, loopMap, coedgeEdgeMap));
    const metrics = imprintFaceAreaAndCentroid(brep, face, loopMap);
    metricsMap.set(face.id, metrics);
    innerLoopFlags.set(face.id, metrics.hasInnerLoop);
  }

  const outerComplements = new Set<string>();
  for (let i = 0; i < resolvedFaces.length; i++) {
    const fid = resolvedFaces[i].id;
    if (innerLoopFlags.get(fid)) outerComplements.add(fid);
  }

  const records: ImprintSubFaceRecord[] = [];
  const colorByFaceId = new Map<string, string>();

  for (let i = 0; i < resolvedFaces.length; i++) {
    const face = resolvedFaces[i];
    const fid = face.id;
    const metrics = metricsMap.get(fid) ?? { area: 0, centroid: [0, 0, 0] as Point, hasInnerLoop: false };
    const myEdges = edgeSets.get(fid) ?? new Set<string>();

    let role: ImprintRegionRole = 'partition';
    if (outerComplements.has(fid)) {
      role = 'outer-complement';
    } else if (outerComplements.size > 0 && myEdges.size > 0) {
      let allSharedWithOuter = true;
      for (const eid of myEdges) {
        let shared = false;
        for (const outerId of outerComplements) {
          const outerEdges = edgeSets.get(outerId);
          if (outerEdges && outerEdges.has(eid)) {
            shared = true;
            break;
          }
        }
        if (!shared) {
          allSharedWithOuter = false;
          break;
        }
      }
      if (allSharedWithOuter) role = 'interior-island';
    }

    const nb = neighborhoods.get(fid);
    const adjacentFaces = nb ? nb.adjacentFaces : [];
    const qualifiedId = nb ? nb.qualifiedId : formatSplitQualifiedFaceId(fid, adjacentFaces);
    const persistentId = `${basePersistentPrefix}_${i + 1}`;
    const color = imprintResolveColorForSubFace(regionColors, role, i);
    if (color) colorByFaceId.set(fid, color);

    records.push({
      faceId: fid,
      name: face.name ?? fid,
      persistentId,
      qualifiedId,
      sourceFaceId,
      role,
      purpose,
      area: metrics.area,
      centroid: metrics.centroid,
      loopCount: face.loops.length,
      hasInnerLoop: metrics.hasInnerLoop,
      adjacentFaces,
      ...(color ? { color } : {}),
    });
  }

  return { records, colorByFaceId };
}

function imprintVerifyVolumeAndStrict(
  resultBrep: Brep,
  volumeBefore: number,
  volumeTolerance?: number,
): { readonly volumeAfter: number; readonly volumeDelta: number; readonly strictCheck: BrepCheckReport } {
  const strictCheck = checkBrep(resultBrep, { strict: true });
  if (!strictCheck.valid) {
    throw new BrepError(
      'TOPOLOGY',
      `face imprint: strict B-Rep validation failed: ${strictCheck.issues.slice(0, 3).join('; ')}`,
    );
  }
  const volumeAfter = brepMassProperties(resultBrep, 1).volume;
  const volumeDelta = Math.abs(volumeAfter - volumeBefore);
  const tol =
    isFiniteNum(volumeTolerance) && volumeTolerance > 0
      ? volumeTolerance
      : Math.max(1e-3, Math.abs(volumeBefore) * 1e-4);
  if (volumeDelta > tol) {
    throw new BrepError(
      'GEOMETRY',
      `face imprint: non-destructive volume check failed (ΔV=${volumeDelta.toExponential(3)} mm^3 > tol=${tol.toExponential(3)} mm^3)`,
    );
  }
  return { volumeAfter, volumeDelta, strictCheck };
}

/**
 * Non-destructively partitions a B-Rep face (planar, cylindrical, or NURBS) along one or more curves
 * via cellular co-refinement without changing solid volume.
 *
 * Preserves deterministic persistent sub-face IDs, operation lineage, neighborhood qualification,
 * and strict `checkBrep({ strict: true })` manifold validity for FEA boundary loads, thermal pads,
 * decals, and two-tone appearances.
 */
export function imprintCurvesOnFace(
  brep: Brep,
  face: string,
  curves: Curve | readonly Curve[],
  options: ImprintFaceOptions = {},
): ImprintFaceResult {
  imprintAssertSolidBrep(brep);
  imprintValidatePositiveTolerance(options.volumeTolerance, 'volumeTolerance');
  const targetFace = imprintResolveTargetFace(brep, face);
  const validatedCurves = imprintValidateCurves(curves);

  const opId = imprintSafeTag(options.id ?? 'imprint');
  const purpose: ImprintRegionPurpose = options.purpose ?? 'general';
  const projection: ImprintProjectionMode = options.projection ?? 'on-surface';
  const autoProject = options.autoProject ?? true;

  let normalizedDir: readonly [number, number, number] | undefined;
  if (projection === 'along-direction') {
    const d = imprintNormalizeVec3(options.direction);
    if (!d) {
      throw imprintInputError('projection="along-direction" requires a finite nonzero direction [dx, dy, dz]');
    }
    normalizedDir = d;
  }

  const volumeBefore = brepMassProperties(brep, 1).volume;

  let preparedCurves: readonly Curve[] = validatedCurves;
  let projectedCurvesCount = 0;

  if (projection === 'along-direction') {
    preparedCurves = imprintProjectToFace(brep, targetFace.id, validatedCurves, 'along-direction', normalizedDir);
    projectedCurvesCount = preparedCurves.length;
  } else if (projection === 'closest-point') {
    preparedCurves = imprintProjectToFace(brep, targetFace.id, validatedCurves, 'closest-point');
    projectedCurvesCount = preparedCurves.length;
  }

  const applySplitWithFallbacks = (curvesToSplit: readonly Curve[]): { readonly brep: Brep; readonly pieceFaceIds: readonly string[]; readonly passes: number } => {
    try {
      const splitRes: FaceSplit = splitFaceAlongCurve(brep, targetFace.id, curvesToSplit, {
        id: opId,
        names: options.names,
      });
      return { brep: splitRes.brep, pieceFaceIds: splitRes.pieces.flatMap((p) => p.faces), passes: 1 };
    } catch (splitErr) {
      if (curvesToSplit.length > 1 && imprintIsOffFaceError(splitErr)) {
        try {
          const partialRes: FaceSplit = splitFaceAlongCurvesPartial(brep, targetFace.id, curvesToSplit, {
            id: opId,
            names: options.names,
          });
          return { brep: partialRes.brep, pieceFaceIds: partialRes.pieces.flatMap((p) => p.faces), passes: 1 };
        } catch (partialErr) {
          if (imprintIsOffFaceError(partialErr)) throw partialErr;
          const seq = imprintTrySequentialCellularSplit(brep, targetFace.id, curvesToSplit, opId);
          return { brep: seq.brep, pieceFaceIds: seq.pieceFaceIds, passes: seq.passes };
        }
      }
      if (curvesToSplit.length > 1 && !imprintIsOffSurfaceError(splitErr)) {
        const seq = imprintTrySequentialCellularSplit(brep, targetFace.id, curvesToSplit, opId);
        return { brep: seq.brep, pieceFaceIds: seq.pieceFaceIds, passes: seq.passes };
      }
      throw splitErr;
    }
  };

  let workingBrep: Brep;
  let pieceFaceIds: readonly string[];
  let cellularPasses = 1;

  try {
    const firstTry = applySplitWithFallbacks(preparedCurves);
    workingBrep = firstTry.brep;
    pieceFaceIds = firstTry.pieceFaceIds;
    cellularPasses = firstTry.passes;
  } catch (err) {
    if (projection === 'on-surface' && autoProject && imprintIsOffSurfaceError(err)) {
      preparedCurves = imprintProjectToFace(brep, targetFace.id, validatedCurves, 'closest-point');
      projectedCurvesCount = preparedCurves.length;
      const retryTry = applySplitWithFallbacks(preparedCurves);
      workingBrep = retryTry.brep;
      pieceFaceIds = retryTry.pieceFaceIds;
      cellularPasses = retryTry.passes;
    } else {
      throw err;
    }
  }

  const baseName = stripPieceSuffix(targetFace.name ?? targetFace.id);
  const tag = imprintSafeTag(options.imprintTag ?? (purpose === 'general' ? 'imprint' : purpose));
  const basePersistentPrefix = `${baseName}#${tag}`;

  const { records, colorByFaceId } = imprintClassifySubFaces(
    workingBrep,
    pieceFaceIds,
    targetFace.id,
    basePersistentPrefix,
    purpose,
    options.regionColors,
  );

  const coloredBrep = imprintApplyColors(workingBrep, colorByFaceId);
  const finalBrep = attachOperationLineage(coloredBrep, [brep], opId, 'imprint-face');
  const { volumeAfter, volumeDelta, strictCheck } = imprintVerifyVolumeAndStrict(
    finalBrep,
    volumeBefore,
    options.volumeTolerance,
  );

  const persistentIds: string[] = [];
  const regionTags: Record<string, ImprintRegionPurpose> = {};
  for (let i = 0; i < records.length; i++) {
    persistentIds.push(records[i].persistentId);
    regionTags[records[i].faceId] = records[i].purpose;
  }

  return {
    brep: finalBrep,
    sourceFace: targetFace.id,
    subFaces: records,
    persistentIds,
    regionTags,
    volumeBefore,
    volumeAfter,
    volumeDelta,
    strictCheck,
    lineageAttached: Boolean(finalBrep.lineage && finalBrep.lineage.entries.length > 0),
    projectedCurvesCount,
    cellularPasses,
  };
}

/**
 * Non-destructively imprints curves across multiple target B-Rep faces in sequence,
 * accumulating persistent sub-face IDs, lineage, and volume/strict-validity checks.
 */
export function imprintCurvesOnFaces(
  brep: Brep,
  faces: readonly string[],
  curves: Curve | readonly Curve[],
  options: ImprintMultiFaceOptions = {},
): ImprintMultiFaceResult {
  imprintAssertSolidBrep(brep);
  imprintValidatePositiveTolerance(options.volumeTolerance, 'volumeTolerance');
  if (!Array.isArray(faces) || faces.length === 0) {
    throw imprintInputError('faces must be a non-empty list of face selectors');
  }
  const validatedCurves = imprintValidateCurves(curves);
  const skipNonIntersecting = options.skipNonIntersectingFaces ?? true;
  const baseOpId = imprintSafeTag(options.id ?? 'imprint_multi');
  const volumeBefore = brepMassProperties(brep, 1).volume;

  const stableSelectors: string[] = [];
  for (let i = 0; i < faces.length; i++) {
    const initialTarget = imprintResolveTargetFace(brep, faces[i]);
    stableSelectors.push(initialTarget.name ?? initialTarget.id);
  }

  let workingBrep = brep;
  const resolvedSourceFaces: string[] = [];
  const imprintedFaces: string[] = [];
  const allSubFaces: ImprintSubFaceRecord[] = [];
  const allPersistentIds: string[] = [];
  const allRegionTags: Record<string, ImprintRegionPurpose> = {};

  for (let i = 0; i < stableSelectors.length; i++) {
    const target = imprintResolveTargetFace(workingBrep, stableSelectors[i]);
    resolvedSourceFaces.push(target.id);
    try {
      const res = imprintCurvesOnFace(workingBrep, target.id, validatedCurves, {
        ...options,
        id: `${baseOpId}_f${i}`,
      });
      workingBrep = res.brep;
      imprintedFaces.push(target.id);
      for (let k = 0; k < res.subFaces.length; k++) {
        allSubFaces.push(res.subFaces[k]);
        allPersistentIds.push(res.subFaces[k].persistentId);
        allRegionTags[res.subFaces[k].faceId] = res.subFaces[k].purpose;
      }
    } catch (err) {
      if (skipNonIntersecting) {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('OFF_FACE') ||
          msg.includes('NO_SPLIT') ||
          msg.includes('PROJECT_CURVE_MISS') ||
          msg.includes('PROJECT_CURVE_OFF_FACE')
        ) {
          continue;
        }
      }
      throw err;
    }
  }

  if (imprintedFaces.length === 0) {
    throw new BrepError('GEOMETRY', 'face imprint: none of the target faces were partitioned by the input curves');
  }

  const { volumeAfter, volumeDelta, strictCheck } = imprintVerifyVolumeAndStrict(
    workingBrep,
    volumeBefore,
    options.volumeTolerance,
  );

  return {
    brep: workingBrep,
    sourceFaces: resolvedSourceFaces,
    imprintedFaces,
    subFaces: allSubFaces,
    persistentIds: allPersistentIds,
    regionTags: allRegionTags,
    volumeBefore,
    volumeAfter,
    volumeDelta,
    strictCheck,
    lineageAttached: Boolean(workingBrep.lineage && workingBrep.lineage.entries.length > 0),
  };
}

function imprintFaceBBox(brep: Brep, face: BrepFace, loopMap: Map<string, BrepLoop>): ImprintBBox3 {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopMap.get(face.loops[li]);
    if (!loop) continue;
    const pts = imprintSampleLoopPoints(brep, loop, 8);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] > maxZ) maxZ = p[2];
    }
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function imprintBBoxesOverlap(a: ImprintBBox3, b: ImprintBBox3, tol: number): boolean {
  if (!Number.isFinite(a.minX) || !Number.isFinite(b.minX)) return false;
  return (
    a.minX <= b.maxX + tol &&
    a.maxX >= b.minX - tol &&
    a.minY <= b.maxY + tol &&
    a.maxY >= b.minY - tol &&
    a.minZ <= b.maxZ + tol &&
    a.maxZ >= b.minZ - tol
  );
}

function imprintTryPlaneInfo(face: BrepFace): ImprintPlaneInfo | null {
  if (face.analytic && face.analytic.kind === 'plane') {
    const n = imprintNormalizeVec3(face.analytic.normal);
    if (n) {
      return {
        origin: [face.analytic.origin[0], face.analytic.origin[1], face.analytic.origin[2]],
        normal: [n[0], n[1], n[2]],
      };
    }
  }
  if (isFacetFace(face)) return null;
  const surf = face.surface as Surface;
  const dom = surfaceDomain(surf);
  const u0 = dom.u[0];
  const u1 = dom.u[1];
  const v0 = dom.v[0];
  const v1 = dom.v[1];
  const p00 = evaluateSurface(surf, u0, v0);
  const p10 = evaluateSurface(surf, u1, v0);
  const p01 = evaluateSurface(surf, u0, v1);
  const du = sub(p10, p00);
  const dv = sub(p01, p00);
  const nx = du[1] * dv[2] - du[2] * dv[1];
  const ny = du[2] * dv[0] - du[0] * dv[2];
  const nz = du[0] * dv[1] - du[1] * dv[0];
  const norm = imprintNormalizeVec3([nx, ny, nz]);
  if (!norm) return null;
  const nPt: Point = [norm[0], norm[1], norm[2]];
  const pMid = evaluateSurface(surf, 0.5 * (u0 + u1), 0.5 * (v0 + v1));
  const p11 = evaluateSurface(surf, u1, v1);
  if (
    Math.abs(dotSub(pMid, p00, nPt)) > 1e-4 ||
    Math.abs(dotSub(p11, p00, nPt)) > 1e-4
  ) {
    return null;
  }
  return { origin: p00, normal: nPt };
}

function imprintPlanesCoplanar(a: ImprintPlaneInfo, b: ImprintPlaneInfo, tol: number): boolean {
  const align = Math.abs(dot(a.normal, b.normal));
  if (align < 1 - 1e-4) return false;
  const distPlane = Math.abs(dotSub(b.origin, a.origin, a.normal));
  return distPlane <= tol;
}

function imprintProjectPointToPlane(p: readonly number[], plane: ImprintPlaneInfo): Point {
  const d = (p[0] - plane.origin[0]) * plane.normal[0]
    + (p[1] - plane.origin[1]) * plane.normal[1]
    + (p[2] - plane.origin[2]) * plane.normal[2];
  if (Math.abs(d) <= 1e-14) return [p[0], p[1], p[2]];
  return [
    p[0] - d * plane.normal[0],
    p[1] - d * plane.normal[1],
    p[2] - d * plane.normal[2],
  ];
}

function imprintProjectCurveToPlane(curve: Curve, plane: ImprintPlaneInfo): Curve {
  return {
    ...curve,
    controlPoints: curve.controlPoints.map((p) => imprintProjectPointToPlane(p, plane)),
  };
}

function imprintExtractProjectedLoopCurves(
  brep: Brep,
  face: BrepFace,
  loopMap: Map<string, BrepLoop>,
  edgeMap: Map<string, BrepEdge>,
  coedgeEdgeMap: Map<string, string>,
  targetPlane: ImprintPlaneInfo,
): readonly Curve[] {
  const curves: Curve[] = [];
  const seenEdges = new Set<string>();
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopMap.get(face.loops[li]);
    if (!loop) continue;
    for (let ci = 0; ci < loop.coedges.length; ci++) {
      const edgeId = coedgeEdgeMap.get(loop.coedges[ci]);
      if (!edgeId || seenEdges.has(edgeId)) continue;
      const edge = edgeMap.get(edgeId);
      if (!edge) continue;
      seenEdges.add(edgeId);
      curves.push(imprintProjectCurveToPlane(edge.curve, targetPlane));
    }
  }
  return curves;
}

function imprintProjectCurve3ToPlane(k: Curve3, plane: ImprintPlaneInfo, targetNormal: P3): Curve3 {
  if (k.kind === 'line') {
    return {
      kind: 'line',
      p: imprintProjectPointToPlane(k.p, plane),
      q: imprintProjectPointToPlane(k.q, plane),
    };
  }
  if (k.kind === 'arc') {
    const uDotN = k.u[0] * plane.normal[0] + k.u[1] * plane.normal[1] + k.u[2] * plane.normal[2];
    const uProj: P3 = unit([
      k.u[0] - uDotN * plane.normal[0],
      k.u[1] - uDotN * plane.normal[1],
      k.u[2] - uDotN * plane.normal[2],
    ]);
    const sign = dot(k.n, targetNormal) >= 0 ? 1 : -1;
    return {
      kind: 'arc',
      c: imprintProjectPointToPlane(k.c, plane),
      n: [targetNormal[0] * sign, targetNormal[1] * sign, targetNormal[2] * sign],
      r: k.r,
      u: uProj,
      sweep: k.sweep,
    };
  }
  return {
    ...k,
    at: (t: number): P3 => imprintProjectPointToPlane(k.at(t), plane),
  };
}

function imprintCoplanarOverlapArea(
  targetGFace: GFace,
  toolGFace: GFace,
  targetPlane: ImprintPlaneInfo,
  tol: number,
): number {
  if (targetGFace.surf.kind !== 'plane') return 0;
  const targetNormal = targetGFace.surf.n;
  const mapRing = (ring: readonly CurveSegment2[]): CurveSegment2[] =>
    ring.map((seg) => curve2(targetGFace, imprintProjectCurve3ToPlane(curve3Of(toolGFace, seg, tol), targetPlane, targetNormal), tol));

  const rawOuter = mapRing(toolGFace.region.outer);
  const flip = ringArea(rawOuter) < 0;
  const orient = (ring: CurveSegment2[]): CurveSegment2[] => (flip ? [...ring].reverse().map(segReverse) : ring);
  const mappedToolRings: CurveSegment2[][] = [orient(rawOuter)];
  for (let hi = 0; hi < toolGFace.region.holes.length; hi++) {
    mappedToolRings.push(orient(mapRing(toolGFace.region.holes[hi])));
  }

  const overlap = booleanCurveRegions(regionRings(targetGFace.region), mappedToolRings, 'intersection', tol, true);
  let totalArea = 0;
  for (let i = 0; i < overlap.length; i++) {
    totalArea += Math.abs(regionArea(overlap[i]));
  }
  return totalArea;
}

function imprintBrepScaleTol(...breps: readonly Brep[]): number {
  let scaleMM = 1;
  for (let bi = 0; bi < breps.length; bi++) {
    const verts = breps[bi].vertices;
    for (let vi = 0; vi < verts.length; vi++) {
      const pt = verts[vi].point;
      for (let k = 0; k < 3; k++) {
        const a = Math.abs(pt[k]);
        if (a > scaleMM) scaleMM = a;
      }
    }
  }
  return Math.max(1e-6, 10 * linearToleranceMM(scaleMM));
}

function imprintSelectFaces(brep: Brep, selectors: readonly string[] | undefined): readonly BrepFace[] {
  if (!selectors || selectors.length === 0) return brep.faces;
  const out: BrepFace[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < selectors.length; i++) {
    const f = imprintResolveTargetFace(brep, selectors[i]);
    if (!seen.has(f.id)) {
      seen.add(f.id);
      out.push(f);
    }
  }
  return out;
}

/**
 * Non-destructively imprints the mating contact footprint of `toolBrep` onto `targetBrep`
 * (coplanar resting faces or analytic/NURBS surface-surface intersection curves), without
 * adding or removing solid volume.
 */
export function imprintContactFootprint(
  targetBrep: Brep,
  toolBrep: Brep,
  options: ImprintContactFootprintOptions = {},
): ImprintContactFootprintResult {
  imprintAssertSolidBrep(targetBrep);
  imprintAssertSolidBrep(toolBrep);
  imprintValidatePositiveTolerance(options.contactTolerance, 'contactTolerance');
  imprintValidatePositiveTolerance(options.volumeTolerance, 'volumeTolerance');

  const opId = imprintSafeTag(options.id ?? 'contact_imprint');
  const purpose: ImprintRegionPurpose = options.purpose ?? 'contact-footprint';
  const imprintTag = imprintSafeTag(options.imprintTag ?? 'contact');
  const contactTol =
    options.contactTolerance !== undefined
      ? options.contactTolerance
      : Math.max(0.05, 10 * linearToleranceMM(100));

  const gTol = imprintBrepScaleTol(targetBrep, toolBrep);
  const overlapAreaMin = Math.max(gTol * gTol * 100, 1e-6);
  const targetGFaces = !targetBrep.faces.some(isFacetFace) ? buildAnalyticFaces(targetBrep, gTol) : null;
  const toolGFaces = !toolBrep.faces.some(isFacetFace) ? buildAnalyticFaces(toolBrep, gTol) : null;
  const targetGFaceById = new Map<string, GFace>();
  if (targetGFaces) {
    for (let i = 0; i < targetBrep.faces.length; i++) targetGFaceById.set(targetBrep.faces[i].id, targetGFaces[i]);
  }
  const toolGFaceById = new Map<string, GFace>();
  if (toolGFaces) {
    for (let i = 0; i < toolBrep.faces.length; i++) toolGFaceById.set(toolBrep.faces[i].id, toolGFaces[i]);
  }

  const volumeBefore = brepMassProperties(targetBrep, 1).volume;
  const targetCandidates = imprintSelectFaces(targetBrep, options.targetFaces);
  const toolCandidates = imprintSelectFaces(toolBrep, options.toolFaces);

  const targetMaps = imprintBuildMaps(targetBrep);
  const toolMaps = imprintBuildMaps(toolBrep);

  const toolBoxes = new Map<string, ImprintBBox3>();
  const toolPlanes = new Map<string, ImprintPlaneInfo | null>();
  for (let i = 0; i < toolCandidates.length; i++) {
    const tf = toolCandidates[i];
    toolBoxes.set(tf.id, imprintFaceBBox(toolBrep, tf, toolMaps.loopMap));
    toolPlanes.set(tf.id, imprintTryPlaneInfo(tf));
  }

  let workingBrep = targetBrep;
  const contactPairs: ImprintContactPairRecord[] = [];
  const allSubFaces: ImprintSubFaceRecord[] = [];
  const allPersistentIds: string[] = [];
  const allRegionTags: Record<string, ImprintRegionPurpose> = {};
  let pairIndex = 0;

  for (let ti = 0; ti < targetCandidates.length; ti++) {
    const targetFace = targetCandidates[ti];
    if (isFacetFace(targetFace)) continue;
    const targetBox = imprintFaceBBox(targetBrep, targetFace, targetMaps.loopMap);
    const targetPlane = imprintTryPlaneInfo(targetFace);

    const extractedCurves: Curve[] = [];
    const matchedTools: { readonly toolFaceId: string; readonly mode: 'coplanar-footprint' | 'ssi-intersection'; readonly count: number }[] = [];
    const targetGFace = targetGFaceById.get(targetFace.id);
    const targetFaceArea = targetGFace ? Math.abs(regionArea(targetGFace.region)) : 0;
    let coplanarOverlapAreaSum = 0;

    const coplanarToolEdges = new Set<string>();
    if (targetPlane) {
      for (let ji = 0; ji < toolCandidates.length; ji++) {
        const tf = toolCandidates[ji];
        const tp = toolPlanes.get(tf.id) ?? null;
        if (tp && imprintPlanesCoplanar(targetPlane, tp, contactTol)) {
          const fEdges = imprintFaceEdgeIds(tf, toolMaps.loopMap, toolMaps.coedgeEdgeMap);
          for (const eid of fEdges) coplanarToolEdges.add(eid);
        }
      }
    }

    for (let ji = 0; ji < toolCandidates.length; ji++) {
      const toolFace = toolCandidates[ji];
      if (isFacetFace(toolFace)) continue;
      const toolBox = toolBoxes.get(toolFace.id);
      if (!toolBox || !imprintBBoxesOverlap(targetBox, toolBox, contactTol)) continue;

      const toolPlane = toolPlanes.get(toolFace.id) ?? null;
      if (targetPlane && toolPlane && imprintPlanesCoplanar(targetPlane, toolPlane, contactTol)) {
        const toolGFace = toolGFaceById.get(toolFace.id);
        if (targetGFace && toolGFace) {
          const overlapArea = imprintCoplanarOverlapArea(targetGFace, toolGFace, targetPlane, gTol);
          if (!(overlapArea > overlapAreaMin)) continue;
          coplanarOverlapAreaSum += overlapArea;
        }
        const loopCurves = imprintExtractProjectedLoopCurves(
          toolBrep,
          toolFace,
          toolMaps.loopMap,
          toolMaps.edgeMap,
          toolMaps.coedgeEdgeMap,
          targetPlane,
        );
        if (loopCurves.length > 0) {
          for (let k = 0; k < loopCurves.length; k++) extractedCurves.push(loopCurves[k]);
          matchedTools.push({
            toolFaceId: toolFace.id,
            mode: 'coplanar-footprint',
            count: loopCurves.length,
          });
        }
        continue;
      }

      if (!targetPlane || !toolPlane) {
        if (coplanarToolEdges.size > 0) {
          const tfEdges = imprintFaceEdgeIds(toolFace, toolMaps.loopMap, toolMaps.coedgeEdgeMap);
          let bordersCoplanarCap = false;
          for (const eid of tfEdges) {
            if (coplanarToolEdges.has(eid)) {
              bordersCoplanarCap = true;
              break;
            }
          }
          if (bordersCoplanarCap) continue;
        }
        try {
          const ssi = solveFacePairSSI(targetFace, toolFace, {
            tolerance: Math.min(contactTol, 1e-2),
          });
          let added = 0;
          for (let bi = 0; bi < ssi.branches.length; bi++) {
            const br = ssi.branches[bi];
            const raw3d = br.synchronizedCurve?.curve3d;
            if (!raw3d) continue;
            const ssiCurve: Curve = {
              kind: 'curve',
              id: `${opId}_ssi_${pairIndex}_${bi}`,
              degree: raw3d.degree,
              knots: [...raw3d.knots],
              controlPoints: raw3d.controlPoints.map((p) => [p[0], p[1], p[2]] as Point),
              weights: raw3d.weights ? [...raw3d.weights] : raw3d.controlPoints.map(() => 1),
            };
            const [t0, t1] = curveDomain(ssiCurve);
            const ev = curveEvaluator(ssiCurve);
            if (dist(ev(t1), ev(t0)) > contactTol || dist(ev(0.5 * (t0 + t1)), ev(t0)) > contactTol) {
              extractedCurves.push(ssiCurve);
              added++;
            }
          }
          if (added > 0) {
            matchedTools.push({
              toolFaceId: toolFace.id,
              mode: 'ssi-intersection',
              count: added,
            });
          }
        } catch {
          // Non-intersecting or degenerate pair: skip cleanly.
        }
      }
    }

    if (extractedCurves.length === 0) continue;

    const liveTargetSelector = targetFace.name ?? targetFace.id;
    const stepOpId = `${opId}_p${pairIndex}`;
    try {
      const res = imprintCurvesOnFace(workingBrep, liveTargetSelector, extractedCurves, {
        id: stepOpId,
        purpose,
        imprintTag,
        projection: 'on-surface',
        autoProject: true,
        regionColors: options.regionColors,
        volumeTolerance: options.volumeTolerance,
      });
      workingBrep = res.brep;
      pairIndex++;
      const createdIds = res.subFaces.map((sf) => sf.faceId);
      for (let m = 0; m < matchedTools.length; m++) {
        contactPairs.push({
          targetFaceId: targetFace.id,
          toolFaceId: matchedTools[m].toolFaceId,
          contactMode: matchedTools[m].mode,
          extractedCurveCount: matchedTools[m].count,
          createdSubFaceIds: createdIds,
        });
      }
      for (let k = 0; k < res.subFaces.length; k++) {
        allSubFaces.push(res.subFaces[k]);
        allPersistentIds.push(res.subFaces[k].persistentId);
        allRegionTags[res.subFaces[k].faceId] = res.subFaces[k].purpose;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isNoInteriorSplit =
        msg.includes('OFF_FACE') ||
        msg.includes('ON_BOUNDARY') ||
        msg.includes('NO_SPLIT') ||
        msg.includes('did not partition any active sub-face');
      const fullCoverTol = Math.max(overlapAreaMin, 1e-3 * Math.max(1, targetFaceArea));
      if (
        isNoInteriorSplit &&
        targetFaceArea > overlapAreaMin &&
        coplanarOverlapAreaSum >= targetFaceArea - fullCoverTol
      ) {
        const liveFace = imprintResolveTargetFace(workingBrep, liveTargetSelector);
        const baseName = stripPieceSuffix(liveFace.name ?? liveFace.id);
        const { records, colorByFaceId } = imprintClassifySubFaces(
          workingBrep,
          [liveFace.id],
          targetFace.id,
          `${baseName}#${imprintTag}`,
          purpose,
          options.regionColors,
        );
        workingBrep = attachOperationLineage(
          imprintApplyColors(workingBrep, colorByFaceId),
          [workingBrep],
          stepOpId,
          'imprint-face',
        );
        pairIndex++;
        const createdIds = records.map((sf) => sf.faceId);
        for (let m = 0; m < matchedTools.length; m++) {
          if (matchedTools[m].mode !== 'coplanar-footprint') continue;
          contactPairs.push({
            targetFaceId: targetFace.id,
            toolFaceId: matchedTools[m].toolFaceId,
            contactMode: matchedTools[m].mode,
            extractedCurveCount: matchedTools[m].count,
            createdSubFaceIds: createdIds,
          });
        }
        for (let k = 0; k < records.length; k++) {
          allSubFaces.push(records[k]);
          allPersistentIds.push(records[k].persistentId);
          allRegionTags[records[k].faceId] = records[k].purpose;
        }
      }
    }
  }

  if (contactPairs.length === 0) {
    throw new BrepError(
      'GEOMETRY',
      'face imprint: no mating contact footprint was found between targetBrep and toolBrep',
    );
  }

  const { volumeAfter, volumeDelta, strictCheck } = imprintVerifyVolumeAndStrict(
    workingBrep,
    volumeBefore,
    options.volumeTolerance,
  );

  return {
    brep: workingBrep,
    contactPairs,
    subFaces: allSubFaces,
    persistentIds: allPersistentIds,
    regionTags: allRegionTags,
    volumeBefore,
    volumeAfter,
    volumeDelta,
    strictCheck,
    lineageAttached: Boolean(workingBrep.lineage && workingBrep.lineage.entries.length > 0),
  };
}
