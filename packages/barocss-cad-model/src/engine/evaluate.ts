import type { BodyLook } from '../doc/types';
import { lookKey } from '../doc/lookKey';
import { printBedTransformOf, printFaceDirection } from './printBed';
import { bearingContextOf } from './bearingContext';
import { checkDrawingBodyOwner } from './drawingScopeCheck';
import type { DrawingBodySelector } from '../doc/drawingScopeTypes';
import { sewGapLocation } from './sewGapLocation';
import { holeMissLocation } from './holeMissLocation';
import { requireStepGeometry } from './stepOutputAdmission';
import { bodyLookRef } from '../doc/lookKey';
import { nativeSectionCaps, type SectionCapEvidence } from '../app/sectionSketchProfile';
import { nativeBodyTopology, type NativeBodyTopology } from './bodyTopology';
import { provenanceOfTree, type ShopTreeProvenance } from './shopRows';
import { resolveSkeletons } from '../frames/skeleton';
import { faceTableFrom, rememberFaceTable, withDocCurves } from '../assembly/faces';
import { fitNotes } from './fits';
import { boughtOf, elementOf, type BodyElement } from './elements';
import type { FaceTable } from '../assembly/mates';
import { BarocssError, CadOperationAbortError, brepEnclosingBounds, checkOutput, isAbortError, massPropertiesOf, queryBrepDisplayMetadata, queryFaceEditCapabilities, reevaluate, reevaluateAsync, exportStl, type CadOperationProgress, type CadPartEvaluationOptions, type CadPartOutput, brepSurfaceArea, cutPiece, evaluateCadPart, evaluateCadPartAsync, transformBrep, FACET_PREVIEW_TRIANGLES, type Brep, type BrepLineageTable, type CadPartFeatureProfile, type CadPartSnapshot, type FlatPattern, type GearPlacement, type HalfRingFilletReferenceRim, type RackPlacement, type SubdSummary, type CutPiece, exportStep, exportStepAssembly, stepProductNameHasLoss, type StepAssemblyDefinition, type StepAssemblyOccurrence, type StepFlatnessPmiSpec, type StepNamedCoordinateSystemSpec, type StepSchema } from '@barocss/cad';
import { pairNativeBounds } from './bounds';

export interface EvalOperationOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: CadOperationProgress) => void;
}
import { bodyMesh, canonicalSweepCapSamples, withoutNativeFaces, type DisplayEdge, type DisplayMesh } from './mesh';
import { evaluatePointCloudBodies, type PointCloudBodyData } from './pointCloud';
import { cylinderDisplayMesh, draftedSectorDisplayMesh, steppedShaftDisplayMesh } from './cylinderDisplay';
import { arcSweepDisplayMesh } from './arcSweepDisplay';
import { arcSweepMixedDisplayMesh, mixedSweepFilletExterior } from './arcSweepMixedDisplay';
import { bandRailDisplayMesh } from './bandRailDisplay';
import { loftDisplayMesh, smoothTurnDisplayMesh } from './loftDisplay';
import { hasExternalScrewSections, smoothScrewWindingRule } from '../app/smoothLoftTurn';
import { lumpTouches } from './lumps';
import { friendlyCause, type FriendlyError } from './errors';
import type { Datum } from './schema/references';
import { bodyKeyOf, partSnapshot, partSnapshotAsync } from './part';
import { bodyKey } from '../doc/graph';
import { isAnnularReplacementSource } from '../doc/validateFaceEditSources';
import { effectiveInstanceDoc, placedBase, placedDoc } from './placedDoc';
import type { BodyRef, ModelNode, PartInstance, Side, StudioDoc } from '../doc/types';
import { placementOf, rotationMatrix } from './placement';
import { bodyKeyFor, bodyNodeOf, featureId, nodeIndexOf, serialOf } from '../doc/ids';
import { cutsOf, registerPartBox, type PartBox } from './assemblyCut';
import { boundsOf } from './bounds';
import { evaluationKey } from './evalMemo';
import { fastenerLinkNotes } from './fastenerLinks';
import { fastenerSizesOf } from './fastenerSizeRows';
import { revisionOf } from '../util/revision';
import { beadNotes, bearingNotes, bevelGearNotes, bevelMeshNotes, camNotes, connectorNotes, decimateNotes, driveNotes, endCapNotes, gearNotes, glandNotes, gussetNotes, internalGearNotes, memberNotes, meshNotes, rackMeshNotes, rackNotes, recognitionNotes, shaftNotes, shaftPartNotes, sheetOf, springNotes, staleOf, subdNotes, wormMeshNotes, wormNotes, wormWheelNotes } from './bodyNotes';
import { circularPatternOverlapDiagnostic } from './circularPatternSpan';
import { refusal } from './refusal';
import { stableNames } from './occurrences';
import { rememberNativeMass, placeNativeMass } from './nativeMassWire';
import { nativeClosedFilletTorusOf, nativeClosedFilletTorusPairOf, nativeFilletTorusOf, nativeFilletTorusPairOf, type NativeClosedFilletTorus, type NativeFilletTorus, type NativeFilletTorusPair } from './nativeFilletTorus';
import { nativeFilletPairOf, type NativeFilletPair } from './nativeFilletPair';
import { nativeBoxTopFilletsOf, type NativeBoxTopFillet } from './nativeBoxTopFillets';
import { angledTopFilletSource, nativeAngledTopFilletOf, type NativeAngledTopFillet } from './nativeAngledTopFillet';
import { nativeVerticalFilletsOf, type NativeVerticalFillet } from './nativeVerticalFillets';
import { curveToSweepPath, projectedCurveDisplay, type ProjectedCurveResult } from './projectCurve';
export type { ProjectedCurveResult } from './projectCurve';

/** A kernel output's body key and the node and side it is now. */
/** A body's role, from the node that made it (O60: 'infill' on a print infill's mesh node). */
const roleOf = (n: ModelNode | undefined): 'infill' | undefined => n && (n as { role?: string }).role === 'infill' ? 'infill' : undefined;
function keyed(outputId: string, nodes: readonly ModelNode[]): { key: string; ref?: BodyRef } {
  const key = bodyKeyOf(outputId, nodes), at = bodyNodeOf(nodes, key);
  return at ? { key, ref: { node: at.node, side: at.side as Side } } : { key };
}

/** A tessellated volume and its error estimate in mm³ (O179), not a certified bound. */
export interface VolumeBasis { method: 'tessellated'; bound: number | null }
/** The reported tessellation estimate; other or unknown methods supply no volume basis. */
export function volumeBasisOf(m: { readonly method?: string; readonly volumeBound?: number }): VolumeBasis | undefined {
  return m.method === 'tessellated' ? { method: 'tessellated', bound: m.volumeBound ?? null } : undefined;
}
function importedSurfaceLook(brep: Brep): BodyLook | undefined {
  const color = brep.bodies[0]?.color;
  const faces = Object.fromEntries(brep.faces.flatMap(f => f.color && f.name ? [[f.name, f.color]] : []));
  if (!color && !Object.keys(faces).length) return undefined;
  return { ...(color ? { color } : {}), ...(Object.keys(faces).length ? { faces } : {}) };
}

export interface BodyResult {
  importedLook?: BodyLook;
  /** Native body/shell metadata; absent on legacy/custom results means unknown, never inferred from mass. */
  topology?: NativeBodyTopology;
  /** Serializable B-Rep topology lineage table (TNP v2) propagated from kernel operations. */
  lineage?: BrepLineageTable;
  /** `b<k>` by the stable id of the feature that made it (engine/ids.ts); `ref`: that feature's node and side now. */
  key: string;
  ref?: BodyRef;
  /** 'upright' (Z-prismatic: holes, fillets, curved Booleans), 'planar' or 'curved' (general B-rep), or 'point-cloud'. */
  family: string; mesh: DisplayMesh;
  /** Present on `family: 'point-cloud'` bodies: GPU-ready points, colors, scalar ranges, and spatial snapping data. */
  pointCloud?: PointCloudBodyData;
  /** Original cut-face trim evidence for a body in the exact Section result. */
  sectionCaps?: readonly SectionCapEvidence[];
  /** The successful circular Edge Fillet preview's original native edge targets. */
  filletTargets?: readonly string[];
  /** Verified single-edge toroidal finish in the accepted native body frame. */
  nativeFilletTorus?: NativeFilletTorus;
  /** Independent resolved curved targets and separate native toroidal faces, before placement. */
  nativeFilletTorusPair?: NativeFilletTorusPair;
  /** Two adjacent half charts of one complete original circular rim. */
  nativeClosedFilletTorus?: NativeClosedFilletTorus;
  /** Verified upper and lower complete rim rounds of one cylinder, before placement. */
  nativeClosedFilletTorusPair?: readonly [NativeClosedFilletTorus, NativeClosedFilletTorus];
  /** Resolved targets and verified outward cylinders of a two-edge finish on the original body. */
  nativeFilletPair?: NativeFilletPair;
  /** Exact original upper-rim Fillets on an unplaced rectangular Extrude. */
  nativeBoxTopFillets?: NativeBoxTopFillet[];
  /** Exact native round on one original non-cardinal top rim. */
  nativeAngledTopFillet?: NativeAngledTopFillet;
  /** Three original convex vertical rounds on one unplaced body. */
  nativeVerticalFillets?: NativeVerticalFillet[];
  /** Whole native cap rims certified on the original, unplaced half ring. */
  halfRingFilletRims?: readonly HalfRingFilletReferenceRim[];
  /** The successful Chamfer preview's original native edge targets. */
  chamferTargets?: readonly string[];
  /** Mass belongs to the closed radial reference; literal stored coefficient closure is not asserted. */
  cylindricalWrap?: CadPartOutput['cylindricalWrap'];
  /** B2: a band surface's report — exact ruled patches, closed or open, the measured boundary deviation, and the sentence shown (kernel `band`). */
  band?: CadPartOutput['band'];
  sweepFit?: CadPartOutput['sweepFit'];
  /** G1 setback corner patch deviation and declared angular bound from native FilletReport corners. */
  filletFit?: {
    readonly cornerCount: number;
    readonly maxNormalDevDeg: number;
    readonly angularBoundDeg: number;
    readonly maxEdgeGapMM: number;
    readonly poleGrid: readonly [number, number];
  };
  /** 'infill' (O60): a print infill body (its node's role) — in the mass and 3MF, left out of STEP. */
  role?: 'infill';
  volume: number | null; mass: number | null;
  /**
   * O18: the mass properties were deferred (deferMasses on): volume and mass are null until they are worked out —
   * `massOfRef(massRef)` gives the fields this body would have carried. Absent: they are here (or the body has no volume).
   */
  massRef?: number;
  /** O18: the placements a deferred body was moved by (placeBody), applied to its mass fields when they are worked out. */
  massPlace?: { m: number[]; t: number[] }[];
  /**
   * Its surface area (mm²): the kernel's, over the exact surfaces as mass properties integrate them (`areaBasis`
   * 'exact'); the display mesh's triangles only where the kernel cannot (labelled 'display mesh', a little low on curves).
   */
  area?: number; areaBasis?: 'exact' | 'display mesh';
  /** Native enclosing axis-aligned bounding box (mm) via `brepEnclosingBounds`; `'display mesh'` on mesh fallbacks or oblique placements. */
  nativeBounds?: { min: [number, number, number]; max: [number, number, number] };
  boundsBasis?: 'native' | 'display mesh';
  /** Source-frame bounds of one rigid placement, not a native world AABB. */
  nativeSourceFrame?: { bounds: NonNullable<BodyResult['nativeBounds']>; m: readonly number[]; t: readonly number[] };
  /**
   * O179 (the kernel's D200): a tessellated volume's reported change from a mesh of half the segments.
   * `bound` is an error estimate in mm³, not a certified bound. An absent basis alone does not establish exactness.
   */
  volumeBasis?: VolumeBasis;
  /** The actual native mass producer method; absent while pending or for legacy/custom bodies. */
  massMethod?: MassProps['method'];
  /** Centre of mass (mm), with the volume (uniform density). */
  centroid?: [number, number, number];
  /** Inertia about the centre of mass (g·mm², aluminium at 2.7 g/cm³; scale by density for another material). */
  inertia?: number[][];
  /** A body in several separate pieces (a cut right through it): how many. */
  pieces?: number;
  /**
   * O8 (the kernel's D204): the pieces that touch only along a line or at a point, as pairs of lump numbers (0 first,
   * the kernel's order) — one body to the model, a lump at a time to the exports and the print checks, and a warning on
   * the manufacturability result. Absent when no two touch (pieces apart, or one piece).
   */
  lumpTouch?: [number, number][];
  /** What a generator says of the body (a gear: its dimensions, its flank fit, its root). */
  notes?: { text: string; warning?: boolean }[];
  /** A machine element's kernel report as plain data, with the user's row it was checked against (O142; a stable shape). */
  element?: BodyElement;
  /** Enclosed voids, exactly: the B-rep's inner shells (a solid's shells past its first; AM3 cavities). */
  innerShells?: number;
  /** A spur gear as made: its spec and where it stands (the gear queries, A3; a meshing gear's other gear with it). */
  gear?: GearPlacement;
  /** An ideal model's flag (R12b.4: a spiral bevel gear, the ideal conjugate): what it is not, in words — the panel, the agent's results. */
  idealModel?: string;
  /** A rack as made: its spec and where it stands (and the gear it meshes with). */
  rack?: RackPlacement;
  /** A SubD body with caps: their distance from the limit surface (the subd_deviation query, A3; D79). */
  subd?: SubdSummary;
  /** A sheet-metal body's flat pattern (R12.2, D117), or why it has none (its refusal). */
  flat?: FlatPattern; flatRefused?: string;
  /** Advisory only on an explicitly requested Flange preview, never an accepted Flat pattern. */
  flangePreviewFlat?: { status: 'available' } | { status: 'refused'; reason: string };
  /** Ephemeral current native provenance, independent of cached flat display names. */
  sheetBendOwners?: readonly { readonly featureId: string; readonly faces: readonly string[] }[];
  /** A frame member as a piece to cut (FR4a, D127): its axis length, long point, end cuts, volume. */
  cutPiece?: CutPiece;
  /** A sheet-metal body's rules (R12.3, D119: the studio writes them into a flange's relief, the kernel defaulting none). */
  sheet?: { thickness: number; bendRadius: number; kFactor?: number; bendTable?: string };
}
/** Elapsed seconds for the evaluation's measured interval, before worker transfer. */
export type EvalResult =
  // (`faceTable`: the part's flat and round faces from the B-rep just built — the face table the requirement checks,
  // print rules and mates read, kept so they do not evaluate the part again; PERF3 A1.)
  // (`rebuild`: the part's own evaluation as the kernel profiled it — evaluateDoc only; O10.)
  | { ok: true; revision: number; bodies: BodyResult[]; projectedCurves?: ProjectedCurveResult[]; wallTime: number; faceTable?: FaceTable; shopRows?: readonly ShopTreeProvenance[]; rebuild?: RebuildData; checkedScrewWinding?: number }
  | { ok: false; revision: number; error: FriendlyError; wallTime: number };

/** The main evaluation's rebuild (O10): the features built again and those reused, and each one's own cost (D228). */
export interface RebuildData { evaluated: readonly string[]; reused: readonly string[]; profile: Readonly<Record<string, CadPartFeatureProfile>> }

// Density in g/cm³, matching app/mass.ts and the kernel MMGS boundary.
const ALUMINIUM = 2.7;
// The last successful evaluation: unchanged features are reused by the next one.
let last: CadPartSnapshot | null = null;
const PART_SNAPSHOT_CACHE_LIMIT = 8;
const partSnapshotCache = new Map<string, CadPartSnapshot>();
function rememberPartSnapshot(key: string, snapshot: CadPartSnapshot): void {
  partSnapshotCache.delete(key);
  partSnapshotCache.set(key, snapshot);
  while (partSnapshotCache.size > PART_SNAPSHOT_CACHE_LIMIT) {
    const oldest = partSnapshotCache.keys().next().value;
    if (oldest === undefined) break;
    partSnapshotCache.delete(oldest);
  }
}
function snapshotForDoc(doc: StudioDoc, build: () => CadPartSnapshot, options?: EvalOperationOptions): CadPartSnapshot {
  if (options?.signal?.aborted) throw new CadOperationAbortError();
  if (bearingContextOf(doc) || options?.onProgress) return build();
  const key = evaluationKey(doc);
  const hit = partSnapshotCache.get(key);
  if (hit) {
    partSnapshotCache.delete(key);
    partSnapshotCache.set(key, hit);
    return hit;
  }
  const built = build();
  rememberPartSnapshot(key, built);
  return built;
}
async function snapshotForDocAsync(
  doc: StudioDoc,
  seed: CadPartSnapshot | null,
  evalOpts: CadPartEvaluationOptions | undefined,
  options?: EvalOperationOptions,
  yieldTick?: () => Promise<void>,
  requireProfile = false,
): Promise<CadPartSnapshot> {
  if (options?.signal?.aborted) throw new CadOperationAbortError();
  const build = () => partSnapshotAsync(
    doc,
    part => seed ? reevaluateAsync(seed, { document: part }, evalOpts, yieldTick) : evaluateCadPartAsync(part, undefined, evalOpts, yieldTick),
    yieldTick,
  );
  if (bearingContextOf(doc) || options?.onProgress) return build();
  const key = evaluationKey(doc);
  const hit = partSnapshotCache.get(key);
  if (hit && (!requireProfile || hit.profile)) {
    partSnapshotCache.delete(key);
    partSnapshotCache.set(key, hit);
    return hit;
  }
  const built = await build();
  rememberPartSnapshot(key, built);
  return built;
}

// Unchanged features keep their B-rep objects from one evaluation to the next: their tessellation (per
// quality) and mass properties are worked out once. The meshes handed out are copies (the worker
// transfers their buffers away) — unless the worker shares them (PERF3 B12): it then copies only the meshes
// it has not sent in that slot's last reply, and names the others by a token.
const meshes = new WeakMap<Brep, Map<number, DisplayMesh>>();
let sharing = false;
/** The kept meshes handed out as they are (the worker's MeshSender copies what it sends); off: a copy each time. */
export function shareMeshes(on: boolean): void { sharing = on; }
const masses = new WeakMap<Brep, ReturnType<typeof massPropertiesOf> | null>();
// O18: deferred mass. With deferMasses on (the studio's worker) a body whose mass is not yet known carries a `massRef`
// in place of its mass fields; massOfRef works them out on request, from the same cache, so they are the eager ones
// byte for byte. A ref names its B-rep weakly: once nothing holds the B-rep (a later evaluation replaced it) it is gone.
let deferring = false;
/** Mass properties left out of each body until asked for (massOfRef); off: worked out with the body, as before. */
export function deferMasses(on: boolean): void { deferring = on; }
const massRefs = new Map<number, WeakRef<Brep>>(), refOfBrep = new WeakMap<Brep, number>();
let nextMassRef = 1;
type MassProps = NonNullable<ReturnType<typeof massPropertiesOf>>;
// Native file exports need the original Kernel result's private provenance. Body copies used for notes retain
// their inertia-array identity; worker transfers and placements use the separate private nativeMassWire boundary.
const nativeMasses = new WeakMap<object, MassProps>();
/** Internal native-export lookup only: no evaluation, integration, public body field or inferred provenance. */
export const nativeMassPropertiesOfBody = (body: Pick<BodyResult, 'inertia'>): MassProps | undefined => body.inertia ? nativeMasses.get(body.inertia) : undefined;
/** The body's mass fields from its mass properties (null: no positive volume). */
function massFields(m: MassProps | null): Pick<BodyResult, 'volume' | 'mass' | 'centroid' | 'inertia' | 'volumeBasis' | 'massMethod'> {
  const basis = m ? volumeBasisOf(m) : undefined;
  const fields: Pick<BodyResult, 'volume' | 'mass' | 'centroid' | 'inertia' | 'volumeBasis' | 'massMethod'> = m ? { volume: m.volume, mass: m.mass, massMethod: m.method, centroid: [m.centroid[0], m.centroid[1], m.centroid[2]] as [number, number, number], inertia: m.inertia.map(r => [...r]), ...(basis ? { volumeBasis: basis } : {}) } : { volume: null, mass: null };
  if (m && fields.inertia) { nativeMasses.set(fields.inertia, m); rememberNativeMass(fields, m); }
  return fields;
}
/** A B-rep's mass properties, once (null: no positive volume). */
function massOfBrep(o: CadPartOutput): MassProps | null {
  let m = masses.get(o.brep);
  if (m === undefined) { try { m = massPropertiesOf(o, ALUMINIUM); } catch { m = null; /* no positive volume */ } masses.set(o.brep, m); }
  return m;
}
/** The pending kernel outputs by B-rep (the free mass function reads each output). */
const pendingOutputs = new WeakMap<Brep, CadPartOutput>();
function deferredRef(o: CadPartOutput): number {
  let r = refOfBrep.get(o.brep);
  if (r === undefined) { r = nextMassRef++; refOfBrep.set(o.brep, r); massRefs.set(r, new WeakRef(o.brep)); pendingOutputs.set(o.brep, o); }
  // (Refs whose B-rep is gone are dropped now and then, not on every body.)
  if ((r & 255) === 0) for (const [k, w] of massRefs) if (!w.deref()) massRefs.delete(k);
  return r;
}
/**
 * A deferred body's mass fields, as the evaluation would have given them (its placements applied, `massPlace`), or
 * undefined when its B-rep is gone.
 */
export function massOfRef(ref: number, place: readonly { m: readonly number[]; t: readonly number[] }[] = []): Pick<BodyResult, 'volume' | 'mass' | 'centroid' | 'inertia' | 'volumeBasis' | 'massMethod'> | undefined {
  const brep = massRefs.get(ref)?.deref(), o = brep && pendingOutputs.get(brep);
  return o ? placedMassFields(massFields(massOfBrep(o)), place) : undefined;
}
/** Mass fields worked out unplaced (massOfRef with no placements), moved by a deferred body's `massPlace` (the studio's patch). */
export function placedMassFields<T extends Pick<BodyResult, 'centroid' | 'inertia'>>(f: T, place: readonly { m: readonly number[]; t: readonly number[] }[]): T {
  let out = f;
  for (const p of place) out = { ...out, ...placedMass(out, p.m, p.t) };
  return out;
}
// (The surface area, once a B-rep: the kernel's over its exact surfaces, null where it cannot.)
const areas = new WeakMap<Brep, number | null>();
const enclosingBounds = new WeakMap<Brep, { min: [number, number, number]; max: [number, number, number] } | null>();
function boundsFieldsOf(brep: Brep, mesh: DisplayMesh): { nativeBounds?: { min: [number, number, number]; max: [number, number, number] }; boundsBasis: 'native' | 'display mesh' } {
  if (brep.source?.family === 'mesh') return { boundsBasis: 'display mesh' };
  let nb = enclosingBounds.get(brep);
  if (nb === undefined) {
    try {
      const box = brepEnclosingBounds(brep);
      const valid = box && box.min.length === 3 && box.max.length === 3
        && box.min.every(Number.isFinite) && box.max.every(Number.isFinite)
        && box.min.every((v, k) => v <= box.max[k]);
      nb = valid ? {
        min: [box.min[0], box.min[1], box.min[2]],
        max: [box.max[0], box.max[1], box.max[2]],
      } : null;
    } catch {
      nb = null;
    }
    enclosingBounds.set(brep, nb);
  }
  if (!nb) return { boundsBasis: 'display mesh' };
  const nativeBounds = { min: [...nb.min] as [number, number, number], max: [...nb.max] as [number, number, number] };
  pairNativeBounds(mesh, nativeBounds);
  return { nativeBounds, boundsBasis: 'native' };
}
function meshOf(brep: Brep, revision: number, quality: number): DisplayMesh {
  let byQuality = meshes.get(brep); if (!byQuality) meshes.set(brep, byQuality = new Map());
  let m = byQuality.get(quality); if (!m) byQuality.set(quality, m = bodyMesh(brep, revision, quality));
  if (sharing) return m;
  return { ...m, positions: m.positions.slice(), normals: m.normals.slice(), faceOfVertex: m.faceOfVertex.slice(), indices: m.indices.slice(), edgeLines: m.edgeLines.slice(), edgeOfSegment: m.edgeOfSegment.slice() };
}
/** The body's area fields: the kernel's exact area, else the display mesh's triangles, labelled. */
function areaOf(A: number | null, brep: Brep, revision: number, quality: number): { area: number; areaBasis: 'exact' | 'display mesh' } {
  if (A !== null) return { area: A, areaBasis: 'exact' };
  return { area: meshOf(brep, revision, quality).faces.reduce((t, f) => t + f.area, 0), areaBasis: 'display mesh' };
}
/** A sheet body's fields but its notes (those go in the body's one list). */
function sheetFields(s: ReturnType<typeof sheetOf>): Omit<ReturnType<typeof sheetOf>, 'notes'> { const out = { ...s }; delete out.notes; return out; }
/** The lumps that touch, once a B-rep (O8), found on its display mesh: the field, or nothing when none do. */
const touches = new WeakMap<Brep, { lumpTouch?: [number, number][] }>();
function touchField(brep: Brep, mesh: DisplayMesh): { lumpTouch?: [number, number][] } {
  let t = touches.get(brep);
  if (!t) { const pairs = lumpTouches(mesh); t = pairs.length ? { lumpTouch: pairs } : {}; touches.set(brep, t); }
  return t;
}
/** A body's evaluated result: its mesh, and its volume, mass, centroid and inertia when it has a volume. */
function bodyOf(o: CadPartSnapshot['outputs'][number], doc: StudioDoc, revision: number, quality: number, counts?: Map<ModelNode, number>): BodyResult {
  //Tessellate/cache the display mesh first so downstream area/mass quadrature shares the q=8 tessellation pass.
  const mesh = meshOf(o.brep, revision, quality);
  // (O18: a member's cut piece needs its volume, so a member's mass is never deferred.)
  const known = masses.get(o.brep), defer = deferring && known === undefined && !o.member;
  const m = defer ? null : massOfBrep(o);
  let A = areas.get(o.brep);
  if (A === undefined) { try { A = brepSurfaceArea(o.brep); if (!Number.isFinite(A)) A = null; } catch { A = null; } areas.set(o.brep, A); }
  const mass = defer ? { volume: null, mass: null, massRef: deferredRef(o) } : massFields(m);
  const at = keyed(o.id, doc.nodes), lib = at.ref ? doc.nodes[at.ref.node] : undefined;
  // (A library part: where it comes from, and its estimates and caveats, on the body.)
  const libNotes = lib?.kind === 'library' ? [{ text: `From ${lib.library.library} ${lib.library.version}: ${lib.library.part}${lib.library.variant ? ` (${lib.library.variant})` : ''}` }, ...lib.warnings.map(text => ({ text, warning: true })), ...fastenerLinkNotes(lib.library, fastenerSizesOf(doc)).map(text => ({ text, warning: true }))] : null;
  const inner = o.brep.bodies.reduce((n, body) => n + (body.kind === 'solid' ? Math.max(0, body.shells.length - 1) : 0), 0);
  // (Every source's notes, in one list: a library part's and a member's, a gear's and its mesh's … — O142: before, a later
  // source's replaced an earlier one's.)
  const node = at.ref ? doc.nodes[at.ref.node] : undefined, sheet = o.sheet ? sheetOf(o) : null;
  const filletCorners = o.fillet?.flatMap(r => r.corners ?? []) ?? [];
  const filletFit = filletCorners.length ? {
    cornerCount: filletCorners.length,
    maxNormalDevDeg: filletCorners.reduce((m, c) => Math.max(m, c.maxNormalDevDeg), 0),
    angularBoundDeg: filletCorners[0].angularBoundDeg,
    maxEdgeGapMM: filletCorners.reduce((m, c) => Math.max(m, c.maxEdgeGapMM), 0),
    poleGrid: filletCorners[0].poleGrid,
  } : undefined;
  const notes: NonNullable<BodyResult['notes']> = [
    ...(libNotes ?? []),
    ...(o.cylindricalWrap ? [{ text: 'Wrap mass uses the closed reference. Surface joins follow the model tolerance.' }] : []),
    ...(o.band ? [{ text: o.band.note }] : []),
    ...(o.gear ? [...gearNotes(o.gear), ...meshNotes(o.gearPlacement)] : []),
    ...(o.internalGear ? internalGearNotes(o.internalGear, node) : []),
    ...(o.worm ? [...wormNotes(o.worm), ...wormMeshNotes(o.wormPlacement)] : []),
    ...(o.wormWheel ? wormWheelNotes(o.wormWheel) : []),
    ...(o.spring ? springNotes(o.spring) : []),
    ...(o.cam ? camNotes(o.cam) : []),
    ...(o.sprocket || o.pulley || o.belt || o.coupling ? driveNotes(o) : []),
    ...(o.connector ? connectorNotes(o.connector) : []),
    ...(o.gusset ? gussetNotes(o.gusset) : []),
    ...(o.endCap ? endCapNotes(o.endCap) : []),
    ...(o.bead ? beadNotes(o.bead) : []),
    ...(o.connectorBody ? [{ text: `Connector body for ${o.connectorBody.row}: seated in its opening, touching nothing of the panel (overlap ${+o.connectorBody.overlap.toFixed(6)} mm³, by the Boolean); an envelope only` }] : []),
    ...(o.shaft ? shaftNotes(o.shaft) : []),
    ...(o.key || o.keyway || o.ring || o.pin ? shaftPartNotes(o) : []),
    ...(o.bearing ? bearingNotes(o.bearing) : []),
    ...(o.gland ? glandNotes(o.gland) : []),
    ...(o.oring ? [{ text: `O-ring ${o.oring.ring}, its section ${+o.oring.stretchedCrossSection.toFixed(4)} stretched; the free ring overlaps what squeezes it by ${+o.oring.overlap.toFixed(4)} mm³ (the squeeze's displaced volume, by the Boolean); its squeezed shape is not modelled`, warning: false }] : []),
    ...(o.bevelGear ? [...bevelGearNotes(o.bevelGear, node), ...bevelMeshNotes(o.bevelGearPlacement)] : []),
    ...(o.rack ? [...rackNotes(o.rack), ...rackMeshNotes(o.rackPlacement)] : []),
    ...(o.subd && o.subd.caps ? subdNotes(o.subd) : []),
    ...(o.decimate ? decimateNotes(o.decimate) : []),
    ...(o.recognition ? recognitionNotes(o.recognition) : []),
    ...(node?.kind === 'circular-pattern' ? (() => { const diag = circularPatternOverlapDiagnostic(node); return diag ? [{ text: diag.text, warning: true }] : []; })() : []),
    ...(o.diagnostics?.length ? o.diagnostics.map(d => ({ text: d.message, warning: d.warning })) : []),
    ...(sheet?.notes ?? []),
    ...(filletFit ? [{ text: `Setback corners (${filletFit.cornerCount}, ${filletFit.poleGrid[0]}x${filletFit.poleGrid[1]} poles): G1 deviation ${+filletFit.maxNormalDevDeg.toFixed(3)}° / ${+filletFit.angularBoundDeg.toFixed(2)}° bound (edge gap ${+filletFit.maxEdgeGapMM.toExponential(2)} mm).` }] : []),
    ...(o.member ? memberNotes(o.member, lib ?? node, doc.frames?.sections, doc.nodes, at.ref ? staleOf(doc).get(at.ref.node) : undefined, counts) : []),
  ];
  const element = elementOf(o, node);
  const nativeFilletTorus = node?.kind === 'fillet' && !node.radii && !node.section && node.sigs?.[node.edges[0]]?.k === 'curve'
    ? nativeFilletTorusOf(o) : undefined;
  const nativeFilletTorusPair = node?.kind === 'fillet' && !node.radii && !node.section && node.edges.length === 2 &&
    node.edges[0] !== node.edges[1] && node.edges.every(edge => node.sigs?.[edge]?.k === 'curve' &&
      node.sigs[edge].n === undefined && o.filletTargets?.includes(edge))
    ? nativeFilletTorusPairOf(o) : undefined;
  const closedRimCount = node?.kind === 'fillet' && !node.radii && !node.section && (node.edges.length === 2 || node.edges.length === 4) &&
    new Set(node.edges).size === node.edges.length && node.edges.every(edge => node.sigs?.[edge]?.k === 'curve' &&
      node.sigs[edge].n === 2 && node.sigs[edge].d === undefined && node.sigs[edge].r === undefined && o.filletTargets?.includes(edge))
    ? node.edges.length / 2 : 0;
  const nativeClosedFilletTorus = closedRimCount === 1 ? nativeClosedFilletTorusOf(o) : undefined;
  const nativeClosedFilletTorusPair = closedRimCount === 2 ? nativeClosedFilletTorusPairOf(o) : undefined;
  const nativeFilletPair = node?.kind === 'fillet' && !node.radii && !node.section && node.edges.length === 2 &&
    node.edges.every(edge => node.sigs?.[edge]?.k === 'line') ? nativeFilletPairOf(o) : undefined;
  const nativeBoxTopFillets = node?.kind === 'fillet' && typeof node.radius === 'number' && !node.radii && !node.section &&
    node.edges.length === 4 && node.edges.every(edge => node.sigs?.[edge]?.k === 'line') ? nativeBoxTopFilletsOf(o) : undefined;
  const angledSource = node?.kind === 'fillet' && at.ref && angledTopFilletSource(doc.nodes, at.ref.node);
  const nativeAngledTopFillet = angledSource ? nativeAngledTopFilletOf(o, angledSource) : undefined;
  const nativeVerticalFillets = node?.kind === 'fillet' && typeof node.radius === 'number' && !node.radii && !node.section &&
    node.edges.length === 3 && node.edges.every(edge => node.sigs?.[edge]?.k === 'line') ? nativeVerticalFilletsOf(o) : undefined;
  const halfRingFilletRims = node?.kind === 'intersect' ? queryBrepDisplayMetadata(o.brep, { includeCompactTurn: false }).halfRingFilletRims : undefined;
  const lineage = o.lineage ?? o.brep.lineage;
  const importedLook = node?.kind === 'import' ? importedSurfaceLook(o.brep) : undefined;
  return { ...at, ...(importedLook ? { importedLook } : {}), topology: nativeBodyTopology(o.brep), ...(lineage ? { lineage } : {}), ...(o.cylindricalWrap ? { cylindricalWrap: o.cylindricalWrap } : {}), ...(o.band ? { band: o.band } : {}), ...(o.sweepFit ? { sweepFit: o.sweepFit } : {}), ...(filletFit ? { filletFit } : {}), ...(notes.length ? { notes } : {}), ...(roleOf(lib) ? { role: roleOf(lib) } : {}), innerShells: inner, family: o.representation, mesh, ...mass, ...areaOf(A, o.brep, revision, quality), ...boundsFieldsOf(o.brep, mesh), ...(o.bodyCount > 1 ? { pieces: o.bodyCount, ...touchField(o.brep, mesh) } : {}),
    ...(o.gearPlacement ? { gear: o.gearPlacement } : {}), ...(o.bevelGear?.idealModel ? { idealModel: o.bevelGear.diagnostics.find(x => x.code === 'IDEAL_MODEL')?.message ?? 'an ideal model' } : {}), ...(o.rackPlacement ? { rack: o.rackPlacement } : {}),
    ...(o.subd && o.subd.caps ? { subd: o.subd } : {}), ...(sheet ? sheetFields(sheet) : {}), ...(o.member && m ? { cutPiece: cutPiece(o, { volume: m.volume }) } : {}), ...(element ? { element } : {}), ...(nativeFilletTorus ? { nativeFilletTorus } : {}), ...(nativeFilletTorusPair ? { nativeFilletTorusPair } : {}), ...(nativeClosedFilletTorus ? { nativeClosedFilletTorus } : {}), ...(nativeFilletPair ? { nativeFilletPair } : {}),
    ...(nativeClosedFilletTorusPair ? { nativeClosedFilletTorusPair } : {}), ...(nativeVerticalFillets ? { nativeVerticalFillets } : {}), ...(nativeBoxTopFillets ? { nativeBoxTopFillets } : {}), ...(nativeAngledTopFillet ? { nativeAngledTopFillet } : {}), ...(halfRingFilletRims ? { halfRingFilletRims } : {}) };
}

/** The main part's evaluation profiles its features (O10; a reused snapshot keeps the option). */
const PROFILED = { profile: true } as const;
export function snapshotOf(doc: StudioDoc, options?: EvalOperationOptions): CadPartSnapshot {
  if (options?.signal?.aborted) throw new CadOperationAbortError();
  const evalOpts = options ? { ...PROFILED, ...options } : PROFILED;
  if (bearingContextOf(doc) || options?.onProgress) {
    const seed = last ?? lastPreview.preview ?? lastParts.get('refs') ?? lastParts.get('part') ?? null;
    return partSnapshot(doc, part => seed ? reevaluate(seed, { document: part }, evalOpts) : evaluateCadPart(part, undefined, evalOpts));
  }
  const key = evaluationKey(doc);
  const hit = partSnapshotCache.get(key);
  if (hit?.profile) {
    partSnapshotCache.delete(key);
    partSnapshotCache.set(key, hit);
    return hit;
  }
  const seed = last ?? lastPreview.preview ?? lastParts.get('refs') ?? lastParts.get('part') ?? null;
  const built = partSnapshot(doc, part => seed ? reevaluate(seed, { document: part }, evalOpts) : evaluateCadPart(part, undefined, evalOpts));
  rememberPartSnapshot(key, built);
  return built;
}
export function snapshotOfAsync(doc: StudioDoc, options?: EvalOperationOptions, yieldTick?: () => Promise<void>): Promise<CadPartSnapshot> {
  const evalOpts = options ? { ...PROFILED, ...options } : PROFILED;
  const seed = last ?? lastPreview.preview ?? lastParts.get('refs') ?? lastParts.get('part') ?? null;
  return snapshotForDocAsync(doc, seed, evalOpts, options, yieldTick, true);
}
const rebuildOf = (s: CadPartSnapshot): RebuildData | undefined => s.profile && { evaluated: s.recomputation.evaluated, reused: s.recomputation.reused, profile: s.profile };

/** A failed evaluation: its refusal in words, and the time it took (every evaluation's catch). */
function failed(revision: number, cause: unknown, t0: number, doc?: StudioDoc): EvalResult {
  let error = friendlyCause(cause);
  if (doc) {
    if (error.code === 'GEOMETRY' && error.feature && doc.nodes[nodeIndexOf(doc.nodes, error.feature)]?.kind === 'intersect'
      && /^B-rep: analytic Boolean: the result is not a manifold solid \(edge \d+ (?:from [^\n]+ )?has \d+ uses\b/.test(error.detail)) {
      error = { ...error, title: 'Intersect could not form a solid',
        hint: 'The attempted intersection contains an edge with an invalid number of adjacent faces.' };
    }
    error = sewGapLocation(doc, cause, holeMissLocation(doc, cause, error));
  }
  return { ok: false, revision, error, wallTime: (performance.now() - t0) / 1000 };
}
function projectedCurvesOf(doc: StudioDoc, snapshot: CadPartSnapshot): ProjectedCurveResult[] | undefined {
  if (!snapshot.curves?.length) return undefined;
  return snapshot.curves.map(entry => {
    const nodeIdx = nodeIndexOf(doc.nodes, entry.feature);
    const node = nodeIdx >= 0 ? doc.nodes[nodeIdx] : undefined;
    const label = node?.kind === 'project-curve' && node.name ? node.name : `Projected ${entry.feature}`;
    return {
      id: entry.id,
      node: nodeIdx,
      name: label,
      curves: entry.curves.map(curveToSweepPath),
      report: entry.report,
      display: projectedCurveDisplay(entry.id, label, entry.curves),
    };
  });
}
function buildPartResult(doc: StudioDoc, snapshot: CadPartSnapshot, revision: number, rawBodies: BodyResult[], shopRows: readonly ShopTreeProvenance[], t0: number): Extract<EvalResult, { ok: true }> {
  const bodies = [...withFitNotes(rawBodies, doc, snapshot.outputs), ...(evaluatePointCloudBodies(doc) as unknown as BodyResult[])];
  const projectedCurves = projectedCurvesOf(doc, snapshot);
  const faceTable = withDocCurves(faceTableFrom(snapshot.outputs), doc); rememberFaceTable(doc, faceTable);
  return { ok: true, revision, bodies, ...(projectedCurves ? { projectedCurves } : {}), wallTime: (performance.now() - t0) / 1000, faceTable, shopRows };
}
/** A part's bodies from its snapshot, its face table remembered (evaluateDoc's and evaluatePart's one path; R4 C3). */
function partResult(doc: StudioDoc, snapshot: CadPartSnapshot, revision: number, quality: number, shopRows: readonly ShopTreeProvenance[], t0: number, options?: EvalOperationOptions): Extract<EvalResult, { ok: true }> {
  const counts = new Map<ModelNode, number>(); // (each frame's member count once this evaluation)
  const outList = snapshot.outputs;
  const total = Math.max(1, outList.length);
  const rawBodies: BodyResult[] = outList.map((o, idx) => {
    if (options?.signal?.aborted) throw new CadOperationAbortError();
    if (outList.length > 0) options?.onProgress?.({ stage: 'Tessellating', completed: idx, total, fraction: idx / total, detail: o.id });
    return bodyOf(o, doc, revision, quality, counts);
  });
  return buildPartResult(doc, snapshot, revision, rawBodies, shopRows, t0);
}
async function partResultAsync(
  doc: StudioDoc,
  snapshot: CadPartSnapshot,
  revision: number,
  quality: number,
  shopRows: readonly ShopTreeProvenance[],
  t0: number,
  options?: EvalOperationOptions,
  yieldTick: () => Promise<void> = () => Promise.resolve(),
): Promise<Extract<EvalResult, { ok: true }>> {
  const counts = new Map<ModelNode, number>();
  const outList = snapshot.outputs;
  const total = Math.max(1, outList.length);
  const rawBodies: BodyResult[] = [];
  for (let idx = 0; idx < outList.length; idx++) {
    const o = outList[idx];
    if (options?.signal?.aborted) throw new CadOperationAbortError();
    options?.onProgress?.({ stage: 'Tessellating', completed: idx, total, fraction: idx / total, detail: o.id });
    await yieldTick();
    if (options?.signal?.aborted) throw new CadOperationAbortError();
    rawBodies.push(bodyOf(o, doc, revision, quality, counts));
  }
  return buildPartResult(doc, snapshot, revision, rawBodies, shopRows, t0);
}
function refineSmoothTurns(bodies: BodyResult[], snapshot: CadPartSnapshot, doc: StudioDoc, scope?: number | 'screw'): void {
  for (const [i, body] of bodies.entries()) {
    const ref = body.ref;
    if (!ref || (typeof scope === 'number' && ref.node !== scope)) continue;
    const node = doc.nodes[ref.node];
    const structured = node?.kind === 'loft' && hasExternalScrewSections(doc.nodes, ref.node);
    if (scope === 'screw' && !structured) continue;
    const sections = node?.kind === 'loft' && node.smooth && !node.guide && !node.guides
      && node.sections.every(section => !section.frame) ? node.sections.length : undefined;
    if (node?.kind !== 'import' && sections === undefined) continue;
    const mesh = smoothTurnDisplayMesh(body.mesh, snapshot.outputs[i].brep, sections, structured);
    if (mesh !== body.mesh) bodies[i] = { ...body, mesh };
  }
}
function refineLoftBody(bodies: BodyResult[], snapshot: CadPartSnapshot, doc: StudioDoc): void {
  if (bodies.length !== 1 || snapshot.outputs.length !== 1) return;
  const body = bodies[0], node = body.ref && doc.nodes[body.ref.node];
  if (node?.kind !== 'import' && (node?.kind !== 'loft' || !node.guides)) return;
  const mesh = loftDisplayMesh(body.mesh, snapshot.outputs[0].brep);
  if (mesh !== body.mesh) bodies[0] = { ...body, mesh };
}
const filletExteriorMeshes = new WeakMap<DisplayMesh, DisplayMesh>();
function refineSweepFillet(base: DisplayMesh, output: CadPartOutput, doc: StudioDoc, node: Extract<ModelNode, { kind: 'fillet' }>): DisplayMesh {
  const parent = doc.nodes[node.parent.node], reports = output.fillet;
  if (parent?.kind !== 'sweep-curve' || parent.mode !== 'exact' || node.radii || node.section
    || reports?.length !== 1) return base;
  const report = reports[0], sweepId = featureId(doc.nodes, node.parent.node);
  if (report.edges.length !== 2 || !report.edges.every(edge => edge.split('|').includes(`${sweepId}.start`))) return base;
  // Only the qualified circular start-rim blend, with a bounded number of native fitted patches.
  if (report.patches < 2 || report.patches > 16) return base;
  const capSamples = canonicalSweepCapSamples(output.brep);
  if (!capSamples) return base;
  const cached = filletExteriorMeshes.get(base);
  if (cached) return cached;
  const detail = mixedSweepFilletExterior(base, output.brep, { sweepId, capSamples, patchCount: report.patches });
  const mesh = detail ? { ...base, arcSweepExteriorDetail: detail } : base;
  filletExteriorMeshes.set(base, mesh);
  return mesh;
}
/** The document with its parameter-bound skeletons solved for its parameters now (O140; the same document when none moved); their refusal thrown. */
function skeletonsNow(doc: StudioDoc): StudioDoc { return resolveSkeletons(doc).doc; }
function uprightTubeDisplaySource(nodes: readonly ModelNode[], index: number, brep: Brep): boolean {
  const node = nodes[index];
  if (!node || node.suppressed || node.held) return false;
  const offset = node.kind === 'offset-face' ? node : undefined;
  if (offset && (offset.target !== undefined || offset.faces.length !== 1 || offset.parent.side !== 'solid'
    || !(typeof offset.distance === 'number' && Number.isFinite(offset.distance) && offset.distance !== 0)
    || !queryFaceEditCapabilities(brep, offset.faces[0], { mode: 'offset', families: ['bore-wall'] }).offset)) return false;
  const holeIndex = offset ? offset.parent.node : index, hole = nodes[holeIndex];
  if (hole?.kind !== 'hole' || !isAnnularReplacementSource(nodes, holeIndex) || hole.suppressed || hole.held) return false;
  const stock = nodes[hole.parent.node];
  if (stock?.kind !== 'extrude' || stock.cutDepth !== undefined) return false;
  const sketch = nodes[stock.sketch];
  return sketch?.kind === 'sketch' && sketch.profile === 'circle' && !sketch.plane && !sketch.on;
}
function requireScrewWindingOutput(doc: StudioDoc, snapshot: CadPartSnapshot, index: number): void {
  const feature = featureId(doc.nodes, index);
  const output = snapshot.outputs.find(candidate => candidate.feature === feature && candidate.brep.bodies.length === 1
    && candidate.brep.bodies[0].kind === 'solid' && candidate.brep.shells.length === 1 && candidate.brep.shells[0].closed);
  if (!smoothScrewWindingRule(doc.nodes, index) || !output || !checkOutput(output).valid)
    throw new BarocssError('GEOMETRY', `The Screw winding did not produce a valid external-axis solid for ${feature}.`, 'evaluate', { feature });
}

function finalizeDocResult(
  doc: StudioDoc,
  snapshot: CadPartSnapshot,
  result: Extract<EvalResult, { ok: true }>,
  revision: number,
  quality: number,
  refineDisplay: boolean,
  screwWinding?: number,
): EvalResult {
  if (refineDisplay && quality === 8 && result.bodies.length === 1 && snapshot.outputs.length === 1) {
    const body = result.bodies[0], node = body.ref && doc.nodes[body.ref.node];
    const source = node && node.kind === 'extrude' ? doc.nodes[node.sketch] : undefined;
    if ((source?.kind === 'sketch' && source.profile === 'circle' && !source.plane)
      || (node?.kind === 'sweep-curve' && node.mode === 'exact-straight')
      || (body.ref && uprightTubeDisplaySource(doc.nodes, body.ref.node, snapshot.outputs[0].brep))) {
      const mesh = cylinderDisplayMesh(body.mesh, snapshot.outputs[0].brep, revision);
      if (mesh !== body.mesh) result.bodies[0] = { ...body, mesh };
    } else if (node?.kind === 'extrude' && node.draft && source?.kind === 'sketch' && source.profile === 'loop') {
      const mesh = draftedSectorDisplayMesh(body.mesh, snapshot.outputs[0].brep, revision);
      if (mesh !== body.mesh) result.bodies[0] = { ...body, mesh };
    } else if (node?.kind === 'sweep-curve' && node.mode === 'exact') {
      const { brep } = snapshot.outputs[0];
      const mesh = arcSweepMixedDisplayMesh(arcSweepDisplayMesh(body.mesh, brep), brep);
      if (mesh !== body.mesh) result.bodies[0] = { ...body, mesh };
    } else if (node?.kind === 'import' || (node?.kind === 'shaft' && node.steps.length === 2
      && !node.rotation && !node.from && node.center.every(value => value === 0)
      && !node.holes?.length && !node.chamfers?.some(Boolean)
      && node.steps.every(step => !step.fillet && !step.undercut && !step.grooves?.length && !step.keyseats?.length))) {
      const mesh = steppedShaftDisplayMesh(body.mesh, snapshot.outputs[0].brep, revision, node.kind === 'import' ? node.step : undefined);
      if (mesh !== body.mesh) result.bodies[0] = { ...body, mesh };
    } else if (node?.kind === 'fillet') {
      const mesh = refineSweepFillet(body.mesh, snapshot.outputs[0], doc, node);
      if (mesh !== body.mesh) result.bodies[0] = { ...body, mesh };
    }
  }
  if (refineDisplay && quality === 8) {
    refineLoftBody(result.bodies, snapshot, doc);
    refineSmoothTurns(result.bodies, snapshot, doc);
    const band = result.bodies.findIndex(body => body.band?.closed && body.band.exact && body.band.pairs === 2);
    const body = result.bodies[band];
    if (body && snapshot.outputs[band]) {
      const mesh = bandRailDisplayMesh(body.mesh, snapshot.outputs[band].brep, revision);
      if (mesh !== body.mesh) result.bodies[band] = { ...body, mesh };
    }
  }
  return { ...result, rebuild: rebuildOf(snapshot), ...(screwWinding === undefined ? {} : { checkedScrewWinding: screwWinding }) };
}

export function evaluateDoc(doc: StudioDoc, revision: number, quality = 8, refineDisplay = false, screwWinding?: number, options?: EvalOperationOptions): EvalResult {
  const shopRows = provenanceOfTree(doc);
  const t0 = performance.now();
  try {
    if (options?.signal?.aborted) throw new CadOperationAbortError();
    doc = skeletonsNow(doc);
    const snapshot = snapshotOf(doc, options);
    if (screwWinding !== undefined) requireScrewWindingOutput(doc, snapshot, screwWinding);
    last = snapshot;
    const result = partResult(doc, snapshot, revision, quality, shopRows, t0, options);
    return finalizeDocResult(doc, snapshot, result, revision, quality, refineDisplay, screwWinding);
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    return failed(revision, cause, t0, doc);
  }
}

/** Asynchronous counterpart to `evaluateDoc` that yields between feature and tessellation steps. */
export async function evaluateDocAsync(
  doc: StudioDoc,
  revision: number,
  quality = 8,
  refineDisplay = false,
  screwWinding?: number,
  options?: EvalOperationOptions,
  yieldTick?: () => Promise<void>,
): Promise<EvalResult> {
  const shopRows = provenanceOfTree(doc);
  const t0 = performance.now();
  try {
    if (options?.signal?.aborted) throw new CadOperationAbortError();
    doc = skeletonsNow(doc);
    const snapshot = await snapshotOfAsync(doc, options, yieldTick);
    if (screwWinding !== undefined) requireScrewWindingOutput(doc, snapshot, screwWinding);
    last = snapshot;
    const result = await partResultAsync(doc, snapshot, revision, quality, shopRows, t0, options, yieldTick);
    return finalizeDocResult(doc, snapshot, result, revision, quality, refineDisplay, screwWinding);
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    return failed(revision, cause, t0, doc);
  }
}
/**
 * The part built from nothing with its features profiled (O10, query.rebuild): no snapshot reused, the main one left as
 * it is — each feature's whole cost. Only the rebuild comes back (no bodies are worked out).
 */
export function rebuildFromScratch(doc: StudioDoc, revision: number): EvalResult {
  const t0 = performance.now();
  try {
    const snapshot = partSnapshot(skeletonsNow(doc), part => evaluateCadPart(part, undefined, PROFILED));
    return { ok: true, revision, bodies: [], wallTime: (performance.now() - t0) / 1000, rebuild: rebuildOf(snapshot) };
  } catch (cause) {
    return failed(revision, cause, t0, doc);
  }
}
/** The bodies with their fits' notes (R12c.2, D155; throws a fit's refusal). */
function withFitNotes(bodies: BodyResult[], doc: StudioDoc, outputs: CadPartSnapshot['outputs']): BodyResult[] {
  if (!doc.fits?.faces?.length) return bodies;
  const notes = fitNotes(doc, outputs);
  return bodies.map((b, i) => { const n = notes.get(outputs[i].id); return n ? { ...b, notes: [...(b.notes ?? []), ...n] } : b; });
}

/** A preview's planar-path limit for meshes (F0, D42): about a second, so it stays live; applying runs up to the committed limit. */
const PREVIEW = { facetExplodeTriangles: FACET_PREVIEW_TRIANGLES };
/** The previews' caches: a command's, and the section view's (each reuses its own last snapshot). */
const lastPreview: Record<'preview' | 'section', CadPartSnapshot | null> = { preview: null, section: null };

/** Test the transient Cut's native intersection. Its operands are reused from the current preview. */
function emptyExtrudeCut(snapshot: CadPartSnapshot, doc: StudioDoc, cutFeature: string): boolean {
  const cut = doc.nodes.at(-1);
  const tool = cut?.kind === 'difference' ? doc.nodes[cut.tool.node] : undefined;
  if (cut?.kind !== 'difference' || cut.id !== cutFeature || tool?.kind !== 'extrude') return false;
  const stock = doc.nodes[cut.parent.node];
  const profile = doc.nodes[tool.sketch];
  if (cut.parent.side !== 'solid' || cut.tool.side !== 'solid' || !stock?.id || profile?.kind !== 'sketch') return false;
  const native = snapshot.document.features.at(-1);
  if (native?.kind !== 'difference' || native.id !== cutFeature || native.target !== stock.id || native.tool !== tool.id) return false;
  // A whole-stock cut has no Difference body and can still have a positive intersection.
  const result = snapshot.outputs.find(output => output.feature === cutFeature);
  const upright = !tool.draft && result?.representation === 'upright';
  const stockProfile = stock.kind === 'extrude' ? doc.nodes[stock.sketch] : undefined;
  const planarRectangle = result?.representation === 'planar' && result.bodyCount === 1
    && result.brep.bodies[0].kind === 'solid'
    && stock.kind === 'extrude' && stockProfile?.kind === 'sketch'
    && [stockProfile, profile].every(sketch => sketch.profile === 'rectangle'
      && !sketch.regions?.length && !sketch.holes?.length && !sketch.association);
  if (!upright && !planarRectangle) return false;
  try {
    const intersection = reevaluate(snapshot, { document: { ...snapshot.document,
      features: [...snapshot.document.features.slice(0, -1), { ...native, kind: 'intersect' }] } });
    const verified = intersection.features.at(-1);
    return verified?.id === cutFeature && verified.kind === 'intersect'
      && !intersection.outputs.some(output => output.feature === cutFeature);
  } catch {
    // An unqualified probe does not certify an empty cut.
    return false;
  }
}

function previewBodyOf(o: CadPartSnapshot['outputs'][number], doc: StudioDoc, revision: number, quality: number, slot: 'preview' | 'section'): BodyResult {
  const owner = keyed(o.id, doc.nodes);
  const at = owner.ref?.node;
  const mesh = meshOf(o.brep, revision, quality);
  const caps = slot === 'section' && at !== undefined && doc.nodes[at]?.kind === 'split'
    ? nativeSectionCaps(o.brep, mesh, serialOf(featureId(doc.nodes, at))) : [];
  const lineage = o.lineage ?? o.brep.lineage;
  return { ...owner, topology: nativeBodyTopology(o.brep), ...(lineage ? { lineage } : {}), family: o.representation, mesh,
    ...(caps.length ? { sectionCaps: caps } : {}),
    ...(slot === 'preview' && o.filletTargets ? { filletTargets: o.filletTargets } : {}),
    ...(slot === 'preview' && o.chamferTargets ? { chamferTargets: o.chamferTargets } : {}),
    ...(o.bodyCount > 1 ? { pieces: o.bodyCount } : {}), volume: null, mass: null };
}

function finalizePreviewResult(
  doc: StudioDoc,
  snapshot: CadPartSnapshot,
  bodies: BodyResult[],
  revision: number,
  quality: number,
  slot: 'preview' | 'section',
  flangeFeature: string | undefined,
  t0: number,
): EvalResult {
  // Ordinary previews do not calculate a flat. The caller must opt in for the exact final
  // Flange and the worker returns only an advisory for its unique native solid output.
  const tail = doc.nodes.length - 1, node = doc.nodes[tail];
  if (slot === 'preview' && flangeFeature && node?.kind === 'sheet-flange'
      && !node.suppressed && !node.held && featureId(doc.nodes, tail) === flangeFeature) {
    const outputKey = bodyKeyFor(doc.nodes, tail, 'solid');
    const matches = bodies.map((body, i) => ({body, i})).filter(({body}) => body.ref?.node === tail);
    const match = matches.length === 1 ? matches[0] : undefined;
    const out = match ? snapshot.outputs[match.i] : undefined;
    if (match && match.body.key === outputKey && match.body.ref?.side === 'solid'
        && doc.outputs[outputKey]?.node === tail && doc.outputs[outputKey]?.side === 'solid' && out?.sheet) {
      try {
        const flat = sheetOf(out);
        if (flat.flat) match.body.flangePreviewFlat = { status: 'available' };
        else if (flat.flatRefused) match.body.flangePreviewFlat = { status: 'refused', reason: flat.flatRefused };
      } catch {
        // Unexpected advisory failures must not turn a valid constructive preview into a refusal.
      }
    }
  }
  if (slot === 'preview' && quality === 8) {
    refineLoftBody(bodies, snapshot, doc);
    if (node?.kind === 'loft' && node.smooth) refineSmoothTurns(bodies, snapshot, doc, tail);
  }
  const pointClouds = evaluatePointCloudBodies(doc) as unknown as BodyResult[];
  return { ok: true, revision, bodies: pointClouds.length ? [...bodies, ...pointClouds] : bodies, wallTime: (performance.now() - t0) / 1000 };
}

function emptyExtrudeCutRefusal(revision: number, t0: number, cutFeature: string): EvalResult {
  return { ok: false, revision, wallTime: (performance.now() - t0) / 1000,
    error: { code: 'CUT_NO_MATERIAL', feature: cutFeature, title: 'Cut does not remove any material',
      hint: 'Move the profile or change the distance so the cutter intersects the target.', detail: '' } };
}

/**
 * A command's preview: through its own cache (the features it leaves alone are not built again while
 * it is dragged) and without mass properties (worked out when the part is evaluated).
 */
export function evaluatePreview(doc: StudioDoc, revision: number, quality = 8, slot: 'preview' | 'section' = 'preview', cutFeature?: string, flangeFeature?: string, options?: EvalOperationOptions): EvalResult {
  const t0 = performance.now();
  try {
    if (options?.signal?.aborted) throw new CadOperationAbortError();
    const evalOpts = options ? { ...PREVIEW, ...options } : PREVIEW;
    const slotLast = lastPreview[slot];
    const snapshot = snapshotForDoc(doc, () => {
      const seed = slotLast ?? last ?? lastParts.get('refs') ?? null;
      return partSnapshot(doc, part => seed ? reevaluate(seed, { document: part }, evalOpts) : evaluateCadPart(part, undefined, evalOpts));
    }, options);
    lastPreview[slot] = snapshot;
    if (slot === 'preview' && cutFeature && emptyExtrudeCut(snapshot, doc, cutFeature)) {
      return emptyExtrudeCutRefusal(revision, t0, cutFeature);
    }
    const bodies: BodyResult[] = snapshot.outputs.map(o => previewBodyOf(o, doc, revision, quality, slot));
    return finalizePreviewResult(doc, snapshot, bodies, revision, quality, slot, flangeFeature, t0);
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    lastPreview[slot] = null;
    return failed(revision, cause, t0, doc);
  }
}

/** Asynchronous counterpart to `evaluatePreview` that yields between feature and mesh steps. */
export async function evaluatePreviewAsync(
  doc: StudioDoc,
  revision: number,
  quality = 8,
  slot: 'preview' | 'section' = 'preview',
  cutFeature?: string,
  flangeFeature?: string,
  options?: EvalOperationOptions,
  yieldTick: () => Promise<void> = () => Promise.resolve(),
): Promise<EvalResult> {
  const t0 = performance.now();
  try {
    if (options?.signal?.aborted) throw new CadOperationAbortError();
    const evalOpts = options ? { ...PREVIEW, ...options } : PREVIEW;
    const slotLast = lastPreview[slot];
    const seed = slotLast ?? last ?? lastParts.get('refs') ?? null;
    const snapshot = await snapshotForDocAsync(doc, seed, evalOpts, options, yieldTick);
    lastPreview[slot] = snapshot;
    if (slot === 'preview' && cutFeature && emptyExtrudeCut(snapshot, doc, cutFeature)) {
      return emptyExtrudeCutRefusal(revision, t0, cutFeature);
    }
    const bodies: BodyResult[] = [];
    for (const o of snapshot.outputs) {
      if (options?.signal?.aborted) throw new CadOperationAbortError();
      await yieldTick();
      if (options?.signal?.aborted) throw new CadOperationAbortError();
      bodies.push(previewBodyOf(o, doc, revision, quality, slot));
    }
    return finalizePreviewResult(doc, snapshot, bodies, revision, quality, slot, flangeFeature, t0);
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    lastPreview[slot] = null;
    return failed(revision, cause, t0, doc);
  }
}

/**
 * What another part's evaluation is for: each purpose keeps its own last snapshot (PERF3 B12), so a requirement
 * check, a reference check, an agent's proposal or a file read in between does not throw away what the others reuse.
 */
export type PartSlot = 'part' | 'check' | 'refs' | 'agent' | 'proposal-display' | 'read' | 'probe';
/** Another part's bodies on their own (instances: not through the main part's cache). */
const lastParts = new Map<PartSlot, CadPartSnapshot>();
function finalizePartResult(doc: StudioDoc, snapshot: CadPartSnapshot, result: Extract<EvalResult, { ok: true }>, slot: PartSlot, screwWinding?: number): EvalResult {
  if (screwWinding !== undefined) result.checkedScrewWinding = screwWinding;
  if (slot === 'proposal-display' && result.bodies.length === 1) refineSmoothTurns(result.bodies, snapshot, doc, 'screw');
  return result;
}
export function evaluatePart(doc: StudioDoc, revision: number, quality = 8, slot: PartSlot = 'part', screwWinding?: number, options?: EvalOperationOptions): EvalResult {
  const shopRows = provenanceOfTree(doc);
  const t0 = performance.now();
  try {
    if (options?.signal?.aborted) throw new CadOperationAbortError();
    doc = skeletonsNow(doc);
    const slotLast = lastParts.get(slot);
    const snapshot = snapshotForDoc(doc, () => {
      const seed = slotLast ?? last ?? lastPreview.preview ?? null;
      return partSnapshot(doc, part => seed ? reevaluate(seed, { document: part }, options) : evaluateCadPart(part, undefined, options));
    }, options);
    if (screwWinding !== undefined) requireScrewWindingOutput(doc, snapshot, screwWinding);
    lastParts.set(slot, snapshot);
    const result = partResult(doc, snapshot, revision, quality, shopRows, t0, options);
    return finalizePartResult(doc, snapshot, result, slot, screwWinding);
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    return failed(revision, cause, t0, doc);
  }
}

/** Asynchronous counterpart to `evaluatePart` that yields between feature and tessellation steps. */
export async function evaluatePartAsync(
  doc: StudioDoc,
  revision: number,
  quality = 8,
  slot: PartSlot = 'part',
  screwWinding?: number,
  options?: EvalOperationOptions,
  yieldTick?: () => Promise<void>,
): Promise<EvalResult> {
  const shopRows = provenanceOfTree(doc);
  const t0 = performance.now();
  try {
    if (options?.signal?.aborted) throw new CadOperationAbortError();
    doc = skeletonsNow(doc);
    const slotLast = lastParts.get(slot);
    const seed = slotLast ?? last ?? lastPreview.preview ?? null;
    const snapshot = await snapshotForDocAsync(doc, seed, options, options, yieldTick);
    if (screwWinding !== undefined) requireScrewWindingOutput(doc, snapshot, screwWinding);
    lastParts.set(slot, snapshot);
    const result = await partResultAsync(doc, snapshot, revision, quality, shopRows, t0, options, yieldTick);
    return finalizePartResult(doc, snapshot, result, slot, screwWinding);
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    return failed(revision, cause, t0, doc);
  }
}
export type VolumeEvaluation = { ok: true; volumes: { key: string; volume: number | null }[]; emptyIntersection?: string }
  | { ok: false; error: FriendlyError };
/** A part's bodies' volumes only (a clash probe's intersection): no mesh worked out or sent (PERF3 B12). */
export function evaluateVolumes(doc: StudioDoc, slot: PartSlot = 'probe', intersection?: number): VolumeEvaluation {
  try {
    doc = skeletonsNow(doc);
    const slotLast = lastParts.get(slot);
    const snapshot = snapshotForDoc(doc, () => {
      const seed = slotLast ?? last ?? lastPreview.preview ?? null;
      return partSnapshot(doc, part => seed ? reevaluate(seed, { document: part }) : evaluateCadPart(part));
    }); lastParts.set(slot, snapshot);
    const terminal = doc.nodes.length - 1;
    const expected = intersection === terminal && doc.nodes[terminal]?.kind === 'intersect' ? featureId(doc.nodes, terminal) : null;
    // Empty solids are omitted from outputs. Confirm the requested terminal feature ran before reporting empty.
    const emptyIntersection = expected && snapshot.features.some(feature => feature.id === expected && feature.kind === 'intersect') &&
      !snapshot.outputs.some(output => output.feature === expected) ? bodyKeyFor(doc.nodes, terminal) : undefined;
    return { ok: true, ...(emptyIntersection ? { emptyIntersection } : {}), volumes: snapshot.outputs.map(o => {
      let m = masses.get(o.brep);
      if (m === undefined) { try { m = massPropertiesOf(o, ALUMINIUM); } catch { m = null; } masses.set(o.brep, m); }
      return { key: bodyKeyOf(o.id, doc.nodes), volume: m ? m.volume : null };
    }) };
  } catch (cause) { return { ok: false, error: friendlyCause(cause) }; }
}

const ORIGIN_SNAPSHOT_LIMIT = 128;
const originSnapshots = new Map<string, CadPartSnapshot>();
/** Cached origin snapshot for a part definition (LRU by evaluationKey), avoiding redundant B-Rep evaluation across repeated instances. */
function cachedOriginSnapshot(base: StudioDoc): { snapshot: CadPartSnapshot; key: string } {
  const key = evaluationKey(base);
  const hit = originSnapshots.get(key);
  if (hit) {
    originSnapshots.delete(key);
    originSnapshots.set(key, hit);
    return { snapshot: hit, key };
  }
  const snapshot = partSnapshot(base, part => lastBase ? reevaluate(lastBase, { document: part }) : evaluateCadPart(part));
  lastBase = snapshot;
  originSnapshots.set(key, snapshot);
  if (originSnapshots.size > ORIGIN_SNAPSHOT_LIMIT) originSnapshots.delete(originSnapshots.keys().next().value!);
  return { snapshot, key };
}

function rigidTurn(axis: 'x' | 'y' | 'z', deg: number): number[] {
  const k = Math.round(deg / 90);
  if (k * 90 === deg) {
    const turns = ((k % 4) + 4) % 4, c = [1, 0, -1, 0][turns], s = [0, 1, 0, -1][turns];
    return axis === 'x' ? [1, 0, 0, 0, c, -s, 0, s, c] : axis === 'y' ? [c, 0, s, 0, 1, 0, -s, 0, c] : [c, -s, 0, s, c, 0, 0, 0, 1];
  }
  const r = deg * Math.PI / 180, c = Math.cos(r), sn = Math.sin(r);
  return axis === 'z' ? [c, -sn, 0, sn, c, 0, 0, 0, 1] : axis === 'x' ? [1, 0, 0, 0, c, -sn, 0, sn, c] : [c, 0, sn, 0, 1, 0, -sn, 0, c];
}
function mulMat3(a: readonly number[], b: readonly number[]): number[] {
  const out = Array<number>(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) out[3 * i + j] = a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j];
  return out;
}

/**
 * Whether `placed` is purely `base` followed by rigid `rotate`/`translate` tail chains on every base output
 * composing to the exact rigid placement `(place.m, place.t)` — as `placedDoc(inst, parent)` always produces.
 */
function isPureRigidPlacement(placed: StudioDoc, base: StudioDoc, baseKey: string, place: { m: readonly number[]; t: readonly number[] }): boolean {
  const baseLen = base.nodes.length;
  if (placed.nodes.length < baseLen) return false;
  const baseOuts = Object.values(base.outputs), placedOuts = Object.values(placed.outputs);
  if (placedOuts.length !== baseOuts.length) return false;
  // Prefix nodes must match base nodes (reference-equal in-process; structural fallback across worker clones).
  const prefixNodes = placed.nodes.length === baseLen ? placed.nodes : placed.nodes.slice(0, baseLen);
  let sameRefs = true;
  for (let i = 0; i < baseLen; i++) if (prefixNodes[i] !== base.nodes[i]) { sameRefs = false; break; }
  if (!sameRefs) {
    const prefixDoc: StudioDoc = { ...placed, nodes: prefixNodes, outputs: base.outputs };
    if (evaluationKey(prefixDoc) !== baseKey) return false;
  } else if (placed !== base) {
    // Same node refs, still verify parameters/catalogues match base.
    const prefixDoc: StudioDoc = { ...placed, nodes: base.nodes, outputs: base.outputs };
    if (evaluationKey(prefixDoc) !== baseKey) return false;
  }
  const expectedBaseRefs = new Set(baseOuts.map(r => `${r.node}:${r.side}`));
  const seenBaseRefs = new Set<string>();
  const tol = 1e-9;
  for (const outRef of placedOuts) {
    // Walk backward from output node through rigid tail nodes to the base output ref.
    const chain: ModelNode[] = [];
    let cur: BodyRef = outRef;
    while (cur.node >= baseLen) {
      if (cur.side !== 'solid') return false;
      const n = placed.nodes[cur.node];
      if (!n || n.suppressed || n.held) return false;
      if (n.kind === 'rotate') {
        if (typeof n.angle !== 'number' || !Number.isFinite(n.angle) || n.pivot !== undefined) return false;
        if ((n.axis === 'x' || n.axis === 'y') && Math.round(n.angle / 90) * 90 !== n.angle) return false;
        chain.push(n);
        cur = n.parent;
      } else if (n.kind === 'translate') {
        if (!Array.isArray(n.offset) || n.offset.length !== 3 || !n.offset.every(v => typeof v === 'number' && Number.isFinite(v))) return false;
        chain.push(n);
        cur = n.parent;
      } else {
        return false;
      }
    }
    const baseRefKey = `${cur.node}:${cur.side}`;
    if (!expectedBaseRefs.has(baseRefKey) || seenBaseRefs.has(baseRefKey)) return false;
    seenBaseRefs.add(baseRefKey);
    // Compose chain in forward order (from base output to placed output) and check exact match with (place.m, place.t).
    let m = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    let t: [number, number, number] = [0, 0, 0];
    for (let i = chain.length - 1; i >= 0; i--) {
      const n = chain[i];
      if (n.kind === 'rotate') {
        const r = rigidTurn(n.axis, n.angle as number);
        m = mulMat3(r, m);
        t = [r[0] * t[0] + r[1] * t[1] + r[2] * t[2], r[3] * t[0] + r[4] * t[1] + r[5] * t[2], r[6] * t[0] + r[7] * t[1] + r[8] * t[2]];
      } else if (n.kind === 'translate') {
        const o = n.offset as [number, number, number];
        t = [t[0] + o[0], t[1] + o[1], t[2] + o[2]];
      }
    }
    for (let k = 0; k < 9; k++) if (Math.abs(m[k] - place.m[k]) > tol) return false;
    for (let k = 0; k < 3; k++) if (Math.abs(t[k] - place.t[k]) > tol) return false;
  }
  return seenBaseRefs.size === expectedBaseRefs.size;
}

/**
 * A placed part's bodies for display. Repeated instances of the same base part definition reuse a cached
 * origin snapshot (LRU by evaluationKey) and rigidly move its origin mesh/mass/inertia via `placeBody` without
 * re-evaluating the placed feature graph when `placed` is a pure rigid placement of `base`.
 */
export function evaluatePlaced(placed: StudioDoc, base: StudioDoc, place: { m: number[]; t: [number, number, number] }, revision: number, quality = 8): EvalResult {
  const t0 = performance.now();
  try {
    const { snapshot: origin, key: baseKey } = cachedOriginSnapshot(base);
    if (isPureRigidPlacement(placed, base, baseKey, place)) {
      const bodies = origin.outputs.map(at => placeBody(bodyOf(at, base, revision, quality), place.m, place.t));
      return { ok: true, revision, bodies, wallTime: (performance.now() - t0) / 1000 };
    }
    const snapshot = partSnapshot(placed, part => lastPlaced ? reevaluate(lastPlaced, { document: part }) : evaluateCadPart(part)); lastPlaced = snapshot;
    const bodies = snapshot.outputs.map(o => {
      // Weld records make derived bodies after placedDoc's authored transform nodes. They still need the
      // instance placement; use the exact origin output by id, rather than treating it as a moved member.
      if (o.bead) {
        const bead = origin.outputs.find(x => x.id === o.id && x.bead);
        if (!bead) throw new Error(`placed bead ${o.id} has no origin body`);
        return placeBody(bodyOf(bead, base, revision, quality), place.m, place.t);
      }
      // (O10: a copy's body is keyed by its origin output — the instance's own document, unplaced — never by the
      // transform nodes placedDoc appends, so the key is the same for every producer and whatever the placement.)
      const at = originOutput(o.id, origin, placed, base);
      if (!at || origin.outputs.length !== snapshot.outputs.length || !samePlacedBody(o.brep, at.brep, place.m, place.t)) return { ...bodyOf(o, placed, revision, quality), ...(at ? keyed(at.id, base.nodes) : {}) };
      return placeBody(bodyOf(at, base, revision, quality), place.m, place.t);
    });
    return { ok: true, revision, bodies, wallTime: (performance.now() - t0) / 1000 };
  } catch (cause) {
    return failed(revision, cause, t0);
  }
}
let lastBase: CadPartSnapshot | null = null, lastPlaced: CadPartSnapshot | null = null;
/**
 * The origin output a placed output is (O10): the one its chain of placement transforms (the nodes placedDoc appends past
 * the base's) leads back to — none appended, its own node; none when it leads to no origin output.
 */
function originOutput(id: string, origin: CadPartSnapshot, placed: StudioDoc, base: StudioDoc): CadPartSnapshot['outputs'][number] | undefined {
  const at = originNode(id, placed, base);
  return at === undefined ? undefined : origin.outputs.find(x => bodyNodeOf(base.nodes, bodyKeyOf(x.id, base.nodes))?.node === at);
}
/** The base node a placed output comes from: its top node, walked back through the placement transforms past the base's. */
function originNode(id: string, placed: StudioDoc, base: StudioDoc): number | undefined {
  let at = bodyNodeOf(placed.nodes, bodyKeyOf(id, placed.nodes))?.node;
  while (at !== undefined && at >= base.nodes.length) { const n = placed.nodes[at] as { parent?: { node: number } }; at = n.parent?.node; }
  return at;
}
/**
 * Whether a placed body is the part's body at the origin moved by the placement: the same faces and edges
 * by name, in order — but for the numbers of repeated names (`x#2`), which an upright body's turn about Z
 * renumbers by position (they are display names here: mates read faces by name without the number) — and
 * its corners where the origin body's go under the placement (their box, to 1e-6 of its size).
 */
function samePlacedBody(placed: Brep, origin: Brep, m: readonly number[], t: readonly number[]): boolean {
  if (placed.faces.length !== origin.faces.length || placed.edges.length !== origin.edges.length || placed.vertices.length !== origin.vertices.length) return false;
  if (!sameNames(placed.faces, origin.faces) || !sameNames(placed.edges, origin.edges)) return false;
  const a = boxOf(placed.vertices, null, null), b = boxOf(origin.vertices, m, t), size = Math.max(1, ...a.map(Math.abs));
  for (let k = 0; k < 6; k++) if (Math.abs(a[k] - b[k]) > 1e-6 * size) return false;
  return true;
}
const unnumbered = (name: string | undefined) => (name ?? '').replace(/#\d+/g, '');
/** The same names in order, or the same names (unnumbered) as sorted lists. */
function sameNames(a: readonly { name?: string }[], b: readonly { name?: string }[]): boolean {
  let same = true;
  for (let i = 0; i < a.length && same; i++) same = a[i].name === b[i].name;
  if (same) return true;
  const x = a.map(f => unnumbered(f.name)).sort(), y = b.map(f => unnumbered(f.name)).sort();
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}
/** The box of points (moved by m, t when given): [min x, y, z, max x, y, z]. */
function boxOf(vs: readonly { point: readonly number[] }[], m: readonly number[] | null, t: readonly number[] | null): number[] {
  const out = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const v of vs) {
    const p = m && t ? move(m, t, v.point) : v.point;
    for (let k = 0; k < 3; k++) { out[k] = Math.min(out[k], p[k]); out[k + 3] = Math.max(out[k + 3], p[k]); }
  }
  return out;
}
const move = (m: readonly number[], t: readonly number[], p: readonly number[]): [number, number, number] => [m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + t[0], m[3] * p[0] + m[4] * p[1] + m[5] * p[2] + t[1], m[6] * p[0] + m[7] * p[1] + m[8] * p[2] + t[2]];
const turn = (m: readonly number[], p: readonly number[]): [number, number, number] => [m[0] * p[0] + m[1] * p[1] + m[2] * p[2], m[3] * p[0] + m[4] * p[1] + m[5] * p[2], m[6] * p[0] + m[7] * p[1] + m[8] * p[2]];
/** In place: each xyz triple of a ← m·xyz (+ t). */
function moveAll(a: Float32Array | Float64Array, m: readonly number[], t: readonly number[] | null): void {
  for (let i = 0; i < a.length; i += 3) {
    const x = a[i], y = a[i + 1], z = a[i + 2];
    a[i] = m[0] * x + m[1] * y + m[2] * z + (t ? t[0] : 0); a[i + 1] = m[3] * x + m[4] * y + m[5] * z + (t ? t[1] : 0); a[i + 2] = m[6] * x + m[7] * y + m[8] * z + (t ? t[2] : 0);
  }
}
/** A body moved rigidly (x ↦ m x + t: its mesh, faces, edges, centroid and inertia), as an instance is placed; RM2's pose preview too. */
export function placeBody(b: BodyResult, m: readonly number[], t: readonly number[]): BodyResult {
  // (Moved in place: a copy first when the kept mesh itself was handed out.)
  const src = b.mesh, positions = sharing ? src.positions.slice() : src.positions, normals = sharing ? src.normals.slice() : src.normals, edgeLines = sharing ? src.edgeLines.slice() : src.edgeLines;
  moveAll(positions, m, t); moveAll(normals, m, null); moveAll(edgeLines, m, t);
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k++) { const v = positions[i + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  const faces = src.faces.map(f => ({
    ...withoutNativeFaces(f),
    normal: turn(m, f.normal),
    centroid: move(m, t, f.centroid),
    ...(f.exact ? { exact: f.exact.kind === 'plane' ? { kind: 'plane' as const, o: move(m, t, f.exact.o), n: turn(m, f.exact.n) } : { kind: 'cylinder' as const, c: move(m, t, f.exact.c), a: turn(m, f.exact.a), r: f.exact.r, ...(f.exact.out !== undefined ? { out: f.exact.out } : {}) } } : {}),
    ...(f.revolutionAxis ? { revolutionAxis: { c: move(m, t, f.revolutionAxis.c), a: turn(m, f.revolutionAxis.a) } } : {}),
    ...(f.rulingAxis ? { rulingAxis: turn(m, f.rulingAxis) } : {}),
  }));
  const edges = src.edges.map(e => {
    const a = move(m, t, e.a), z = move(m, t, e.b), d = [z[0] - a[0], z[1] - a[1], z[2] - a[2]], l = Math.hypot(d[0], d[1], d[2]) || 1;
    // (The axis an edge runs along, as the mesh reads it: a unit direction within 1e-9 of one.)
    const axis: DisplayEdge['axis'] = e.straight ? (Math.abs(Math.abs(d[0] / l) - 1) < 1e-9 ? 'x' : Math.abs(Math.abs(d[1] / l) - 1) < 1e-9 ? 'y' : Math.abs(Math.abs(d[2] / l) - 1) < 1e-9 ? 'z' : null) : null;
    const circle = e.nativeCircle;
    const placed = { ...e, a, b: z, axis, ...(circle ? { nativeCircle: { centre: move(m, t, circle.centre), normal: turn(m, circle.normal), radius: circle.radius } } : {}) };
    delete placed.nativeLine;
    delete placed.nativeFinishLine;
    delete placed.nativeJoint;
    delete placed.nativeFilletRim;
    return placed;
  });
  const mesh = { ...src, positions, normals, edgeLines, faces, edges, bounds: { min, max } };
  // The optional packets are in the accepted part's frame.
  delete mesh.loftDetail;
  delete mesh.arcSweepDetail;
  delete mesh.arcSweepExteriorDetail;
  const element = b.element?.kind === 'weld-bead' ? { ...b.element, report: { ...b.element.report,
    sharedSeams: b.element.report.sharedSeams.map(s => ({ ...s, path: [move(m, t, s.path[0]), move(m, t, s.path[1])] as const })) } } : b.element;
  const placedBody = { ...b };
  delete placedBody.nativeSourceFrame;
  delete placedBody.sheetBendOwners;
  delete placedBody.nativeFilletTorus;
  delete placedBody.nativeFilletTorusPair;
  delete placedBody.nativeClosedFilletTorus;
  delete placedBody.nativeClosedFilletTorusPair;
  delete placedBody.nativeFilletPair;
  delete placedBody.nativeVerticalFillets;
  delete placedBody.nativeBoxTopFillets;
  delete placedBody.nativeAngledTopFillet;
  delete placedBody.halfRingFilletRims;
  const axisAlignedTransform = [0, 3, 6].every(row => {
    let ones = 0;
    for (let col = 0; col < 3; col++) {
      const a = Math.abs(m[row + col]);
      if (Math.abs(a - 1) < 1e-12) ones++;
      else if (a >= 1e-12) return false;
    }
    return ones === 1;
  }) && [0, 1, 2].every(col => [0, 3, 6].reduce((n, row) => n + (Math.abs(Math.abs(m[row + col]) - 1) < 1e-12 ? 1 : 0), 0) === 1);
  if (b.nativeBounds && b.boundsBasis === 'native' && axisAlignedTransform) {
    const c = [0, 1, 2].map(k => 0.5 * (b.nativeBounds!.min[k] + b.nativeBounds!.max[k]));
    const h = [0, 1, 2].map(k => 0.5 * (b.nativeBounds!.max[k] - b.nativeBounds!.min[k]));
    const nc = move(m, t, c);
    const nh = [0, 1, 2].map(r => Math.abs(m[3 * r]) * h[0] + Math.abs(m[3 * r + 1]) * h[1] + Math.abs(m[3 * r + 2]) * h[2]);
    const nativeBounds = {
      min: [nc[0] - nh[0], nc[1] - nh[1], nc[2] - nh[2]] as [number, number, number],
      max: [nc[0] + nh[0], nc[1] + nh[1], nc[2] + nh[2]] as [number, number, number],
    };
    pairNativeBounds(mesh, nativeBounds);
    placedBody.nativeBounds = nativeBounds;
    placedBody.boundsBasis = 'native';
  } else {
    delete placedBody.nativeBounds;
    placedBody.boundsBasis = 'display mesh';
    if (b.nativeBounds && b.boundsBasis === 'native') placedBody.nativeSourceFrame = { bounds: b.nativeBounds, m: [...m], t: [...t] };
  }
  return { ...placedBody, mesh, ...placedMass(b, m, t), ...(b.massRef !== undefined ? { massPlace: [...(b.massPlace ?? []), { m: [...m], t: [...t] }] } : {}), ...(element ? { element } : {}) };
}
/** A body's centre of mass moved and its inertia turned by a placement (what it has of them). */
function placedMass(b: Pick<BodyResult, 'centroid' | 'inertia'>, m: readonly number[], t: readonly number[]): Pick<BodyResult, 'centroid' | 'inertia'> {
  const R = [[m[0], m[1], m[2]], [m[3], m[4], m[5]], [m[6], m[7], m[8]]];
  const inertia = b.inertia ? R.map((_, i) => R.map((__, j) => { let v = 0; for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) v += R[i][k] * b.inertia![k][l] * R[j][l]; return v; })) : undefined;
  const fields = { ...(b.centroid ? { centroid: move(m, t, b.centroid) } : {}), ...(inertia ? { inertia } : {}) };
  placeNativeMass(b, fields, m);
  return fields;
}

/** The part's bodies as B-reps, keyed as the studio keys them (for exact views: chat/views.ts). */
export function partBreps(doc: StudioDoc): { key: string; brep: Brep }[] {
  return snapshotOf(doc).outputs.map(o => ({ key: bodyKeyOf(o.id, doc.nodes), brep: o.brep }));
}

export type StudioStepRootScope = 'all' | 'visible';

/** How a StudioDoc is written as STEP, including the optional root visibility scope. */
export interface StudioStepOptions {
  name: string;
  /** Root outputs to include. The default includes hidden roots. Placed occurrences always follow placement visibility. */
  rootScope?: StudioStepRootScope;
  /** auto, tessellated or planar (STEP export option, R3.5). */
  meshes?: 'auto' | 'tessellated' | 'planar';
  /** Optional STEP schema override for assembly exports ('AP214' default for B-rep; 'AP242' auto when tessellated). */
  schema?: StepSchema;
  /** Supported AP242 semantic PMI: FLATNESS_TOLERANCE bound to exact exported ADVANCED_FACE entities (#1672). */
  flatnessPmi?: readonly StepFlatnessPmiSpec[];
  /**
   * Optional root plane datum IDs to export semantically as ISO 10303-21 named coordinate systems (UCS) (#205).
   * Default off (omitted or empty): all root datums stay in `omittedRootDatums`.
   */
  includeRootDatumIds?: readonly string[];
  /** The file's time (ISO 8601, seconds), so a test or a doc writes the same bytes each time; left out: now (R7 finding). */
  timestamp?: string;
}
/** A StudioDoc's STEP file: its text, the source revision it names (O9), and what was left out. */
export interface StudioStepScope {
  /** Included root Model outputs and how many included roots are hidden. */
  rootBodies: number;
  hiddenRootBodies: number;
  /** Hidden root outputs excluded by the visible-root option. */
  excludedHiddenRootBodies?: number;
  /** Included placed Model outputs; a single output may contain several native bodies. */
  placedBodies: number;
  /** Visible top-level occurrences contributing at least one included output. */
  occurrences: number;
  nativeBodies: number;
}
export interface StudioStep {
  text: string;
  source: string;
  omitted?: string[];
  omittedRootDatums?: readonly Pick<Datum, 'id' | 'name' | 'kind'>[];
  exportedRootDatums?: readonly Pick<Datum, 'id' | 'name' | 'kind'>[];
  exportedFlatnessPmi?: readonly StepFlatnessPmiSpec[];
  scope: StudioStepScope;
}
function stepNameLosses(name: string): string[] {
  return stepProductNameHasLoss(name)
    ? ['Control characters and invalid Unicode in the STEP header file name and product name are replaced with underscores.']
    : [];
}
const STEP_EXACT_NAME_LOSS = 'Control characters and invalid Unicode in native STEP face and edge names are replaced with underscores.';
const STEP_FACET_NAME_LOSS = 'Non-ASCII and control characters in face and edge names on mesh bodies are not retained in this STEP file.';
/** The exact writer preserves Unicode. Mesh bodies still follow the existing facet writer and conversion policy. */
function stepNativeNameLosses(breps: readonly Brep[]): string[] {
  let exact = false, facets = false;
  const outsideAscii = /[^\x20-\x7e]/;
  for (const brep of breps) {
    if (brep.faces.some(face => face.surface.kind === 'facets')) {
      const lossy = ({ name }: { name?: string }) => outsideAscii.test(name ?? '');
      facets ||= brep.faces.some(lossy) || brep.edges.some(lossy);
    } else {
      const lossy = ({ name }: { name?: string }) => stepProductNameHasLoss(name ?? '');
      exact ||= brep.faces.some(lossy) || brep.edges.some(lossy);
    }
  }
  return [...(exact ? [STEP_EXACT_NAME_LOSS] : []), ...(facets ? [STEP_FACET_NAME_LOSS] : [])];
}
export const stepDirectGeometryLoss = 'Direct curves and surfaces are not included.';

// These losses describe this exporter, not STEP's full format capabilities. They do not affect bytes or revision.
function stepProfileLosses(
  doc: StudioDoc,
  written: ReadonlyMap<BodyLook, Set<string | undefined>>,
  exportedRootDatumIdSet: ReadonlySet<string> = new Set(),
): string[] {
  let history = false, parameters = false, directGeometry = false, bodyLabels = false, appearance = false, pmi = false, datums = false;
  const visit = (part: StudioDoc, isRoot: boolean) => {
    history ||= part.nodes.some(node => node.kind !== 'import' && node.kind !== 'mesh' && node.kind !== 'base-feature');
    parameters ||= Object.keys(part.parameters ?? {}).length > 0;
    directGeometry ||= !!part.direct?.objects.length;
    pmi ||= !!part.drawing;
    if (part.references?.datums.length) {
      datums ||= isRoot
        ? part.references.datums.some(d => !exportedRootDatumIdSet.has(d.id))
        : true;
    }
    for (const look of Object.values(part.bodies ?? {})) {
      bodyLabels ||= !!look.name;
      const included = written.get(look);
      appearance ||= !!(look.material || (look.color && !included?.has(undefined)) || Object.keys(look.faces ?? {}).some(face => !included?.has(face)));
    }
    for (const occurrence of part.instances ?? []) if (!occurrence.hidden) {
      for (const look of Object.values(occurrence.looks ?? {})) appearance ||= !!(look.color || look.material || Object.keys(look.faces ?? {}).length);
      visit(occurrence.doc, false);
    }
  };
  visit(doc, true);
  return [
    ...(history ? ['Native feature history is not included; STEP contains the resulting geometry.'] : []),
    ...(parameters ? ['Native parameters and expressions are not included.'] : []),
    ...(directGeometry ? [stepDirectGeometryLoss] : []),
    ...(bodyLabels ? ['User body and occurrence labels are not included; the file/product name and generated face names are separate.'] : []),
    ...(appearance ? [written.size ? 'Some colours or materials are not included.' : 'Body, face and occurrence colours and materials are not included.'] : []),
    ...(pmi ? ['Drawing sheets, dimensions, annotations and semantic PMI are not included.'] : []),
    ...(datums ? ['Named reference datums and their coordinate systems are not included.'] : []),
  ];
}

/**
 * The part (and its shown instances) as one STEP file (R7.3c: the model level's one STEP function; the kernel's is
 * exportStep(breps, options) for single parts and exportStepAssembly(...) for multi-level assemblies). Bodies with the
 * `infill` role (O60: a print lattice) are left out — STEP stays the exact part — and `omitted` says so; 3MF and the
 * mass keep them. A band surface's sheet (B2) is left out likewise, named in `omitted`. No body to write is refused
 * (NO_BODY); the kernel's own refusal while writing is passed through.
 */
export function exportStudioStep(doc: StudioDoc, options: StudioStepOptions): StudioStep {
  const { name, meshes, rootScope = 'all', schema } = options;
  if (rootScope !== 'all' && rootScope !== 'visible') throw refusal('VALUE', 'Select a valid STEP root body scope.');
  const rootBreps: Brep[] = [], left: string[] = [], sheets: string[] = [];
  const scope: StudioStepScope = { rootBodies: 0, hiddenRootBodies: 0, placedBodies: 0, occurrences: 0, nativeBodies: 0 };
  let excludedHiddenRootBodies = 0;
  const rootLooks = new Map<Brep, BodyLook>();
  const written = new Map<BodyLook, Set<string | undefined>>();
  function surfaceColour(brep: Brep, face?: Brep['faces'][number]) {
    const look = rootLooks.get(brep);
    if (!look) return undefined;
    const key = face ? face.name ?? face.id : undefined;
    const hex = key === undefined ? look.color : look.faces?.[key];
    if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return undefined;
    const fields = written.get(look) ?? new Set();
    fields.add(key);
    written.set(look, fields);
    return hex;
  }

  const collectOwnOutputs = (d: StudioDoc, keyPrefix: string, displayPrefix: string, isRoot: boolean): { breps: Brep[]; outputs: number; nativeBodies: number } => {
    const own: Brep[] = [];
    let outputs = 0, nativeBodies = 0;
    for (const o of snapshotOf(d).outputs) {
      const at = keyed(o.id, d.nodes), r = at.ref;
      const knd = r ? d.nodes[r.node]?.kind : undefined;
      if (knd === 'band-surface' || knd === 'surface-patch' || knd === 'ruled-surface' || knd === 'trim-surface' || knd === 'extend-surface') sheets.push(`${keyPrefix}${bodyKeyOf(o.id, d.nodes)}`);
      else if (r && roleOf(d.nodes[r.node])) left.push(`${keyPrefix}${bodyKeyOf(o.id, d.nodes)}`);
      else {
        const look = r && /^b\d+(_.+)?$/.test(at.key) ? bodyKey(bodyLookRef(d.nodes, r), d.nodes) : at.key;
        const hidden = !!d.bodies?.[look]?.hidden;
        if (isRoot && rootScope === 'visible' && hidden) { excludedHiddenRootBodies++; continue; }
        const label = d.bodies?.[look]?.name;
        requireStepGeometry(o.brep, `${displayPrefix}${label ? label + ' ' : ''}(${keyPrefix}${at.key})`, !!r && d.nodes[r.node]?.kind === 'scale');
        if (isRoot && d.bodies?.[look]) rootLooks.set(o.brep, d.bodies[look]);
        own.push(o.brep);
        outputs++;
        nativeBodies += o.brep.bodies.length;
        if (isRoot) {
          scope.rootBodies++;
          scope.nativeBodies += o.brep.bodies.length;
          if (hidden) scope.hiddenRootBodies++;
        }
      }
    }
    return { breps: own, outputs, nativeBodies };
  };

  rootBreps.push(...collectOwnOutputs(doc, '', '', true).breps);

  // Build hierarchical STEP assembly definitions without flattening when visible placed occurrences exist.
  const definitions: StepAssemblyDefinition[] = [];
  const usedDefIds = new Set<string>();
  const allocDefId = (preferred: string): string => {
    const base = preferred || 'part';
    if (!usedDefIds.has(base)) { usedDefIds.add(base); return base; }
    let k = 2;
    while (usedDefIds.has(`${base}#${k}`)) k++;
    const unique = `${base}#${k}`;
    usedDefIds.add(unique);
    return unique;
  };
  const rootDefId = allocDefId(name || 'assembly');

  interface CachedDef {
    readonly definitionId: string | null;
    readonly placedBodies: number;
    readonly nativeBodies: number;
  }
  const defCache = new Map<string, CachedDef>();
  const allUniqueBreps: Brep[] = [...rootBreps];

  const collectOccurrence = (inst: PartInstance, parent: StudioDoc, pathPrefix: string, displayPrefix: string): CachedDef => {
    if (inst.doc.nodes.some(n => n.kind === 'sketch' && n.association !== undefined)) {
      throw refusal('BAD_REFERENCE', 'Associative sketch: placed part recipes are not supported.');
    }
    const cuts = cutsOf(inst, parent);
    if (cuts.length > 0) {
      // Assembly cuts modify this specific occurrence's geometry relative to its shared base definition.
      const base = placedBase(inst, parent);
      const cutOwn = collectOwnOutputs(base, pathPrefix, displayPrefix, false);
      if (!cutOwn.breps.length) return { definitionId: null, placedBodies: 0, nativeBodies: 0 };
      const defId = allocDefId(`${inst.part?.id ?? inst.id}_cut`);
      const defName = inst.part?.source ?? inst.name ?? defId;
      definitions.push({
        id: defId,
        name: defName,
        ...(inst.part?.rev ? { revision: inst.part.rev } : {}),
        breps: cutOwn.breps,
        occurrences: [],
      });
      allUniqueBreps.push(...cutOwn.breps);
      return { definitionId: defId, placedBodies: cutOwn.outputs, nativeBodies: cutOwn.nativeBodies };
    }

    const effective = effectiveInstanceDoc(inst, parent);
    const docHash = revisionOf(effective);
    const shareKey = inst.part?.id ? `part:${inst.part.id}\0${inst.part.rev}\0${docHash}` : `doc:${docHash}`;
    const cached = defCache.get(shareKey);
    if (cached) return cached;

    const own = collectOwnOutputs(effective, pathPrefix, displayPrefix, false);
    const childOccurrences: StepAssemblyOccurrence[] = [];
    let childPlacedBodies = 0;
    let childNativeBodies = 0;

    for (const child of effective.instances ?? []) {
      if (child.hidden) continue;
      const sub = collectOccurrence(child, effective, `${pathPrefix}${child.id}/`, `${displayPrefix}${child.name || child.id} / `);
      if (sub.definitionId && sub.placedBodies > 0) {
        const m = rotationMatrix(child.rotation);
        childOccurrences.push({
          id: child.id,
          name: child.name || child.id,
          definitionId: sub.definitionId,
          placement: {
            matrix: [m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]],
            offset: [child.position[0], child.position[1], child.position[2]],
          },
        });
        childPlacedBodies += sub.placedBodies;
        childNativeBodies += sub.nativeBodies;
      }
    }

    const totalPlacedBodies = own.outputs + childPlacedBodies;
    const totalNativeBodies = own.nativeBodies + childNativeBodies;
    if (totalPlacedBodies === 0) {
      const emptyResult: CachedDef = { definitionId: null, placedBodies: 0, nativeBodies: 0 };
      defCache.set(shareKey, emptyResult);
      return emptyResult;
    }

    const defId = allocDefId(inst.part?.id ?? inst.id);
    const defName = inst.part?.source ?? (inst.part?.id ? inst.name || inst.part.id : inst.name || defId);
    definitions.push({
      id: defId,
      name: defName,
      ...(inst.part?.rev ? { revision: inst.part.rev } : {}),
      breps: own.breps,
      occurrences: childOccurrences,
    });
    allUniqueBreps.push(...own.breps);

    const entry: CachedDef = { definitionId: defId, placedBodies: totalPlacedBodies, nativeBodies: totalNativeBodies };
    defCache.set(shareKey, entry);
    return entry;
  };

  const rootOccurrences: StepAssemblyOccurrence[] = [];
  for (const inst of doc.instances ?? []) {
    if (inst.hidden) continue;
    const sub = collectOccurrence(inst, doc, `${inst.id}/`, `${inst.name || inst.id} / `);
    if (sub.definitionId && sub.placedBodies > 0) {
      const m = rotationMatrix(inst.rotation);
      rootOccurrences.push({
        id: inst.id,
        name: inst.name || inst.id,
        definitionId: sub.definitionId,
        placement: {
          matrix: [m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]],
          offset: [inst.position[0], inst.position[1], inst.position[2]],
        },
      });
      scope.placedBodies += sub.placedBodies;
      scope.nativeBodies += sub.nativeBodies;
      scope.occurrences++;
    }
  }

  if (!rootBreps.length && !rootOccurrences.length) {
    if (excludedHiddenRootBodies) throw refusal('NO_BODY', 'There are no visible root or placed bodies to export.');
    throw refusal('NO_BODY', sheets.length && !left.length ? `Only band sheets: STEP of band sheets is not supported yet, and there is no other body to export (${sheets.join(', ')}).` : left.length ? 'Only infill bodies: STEP carries the exact part, and there is none to export.' : 'There is no body to export.');
  }
  if (rootScope === 'visible') scope.excludedHiddenRootBodies = excludedHiddenRootBodies;

  const allRootDatums = doc.references?.datums ?? [];
  const requestedDatumIds = options.includeRootDatumIds ?? [];
  const exportedRootDatumIdSet = new Set<string>();
  const namedCoordinateSystems: StepNamedCoordinateSystemSpec[] = [];
  if (requestedDatumIds.length > 0) {
    if (rootOccurrences.length > 0) {
      throw refusal('VALUE', 'STEP named coordinate system export is bounded to root parts; assembly occurrence datums are not supported yet.');
    }
    const datumById = new Map(allRootDatums.map(d => [d.id, d]));
    for (const reqId of requestedDatumIds) {
      if (exportedRootDatumIdSet.has(reqId)) continue;
      const d = datumById.get(reqId);
      if (!d) {
        throw refusal('VALUE', `Selected root datum "${reqId}" is missing or deleted from the current document.`);
      }
      if (d.kind !== 'plane') {
        throw refusal('VALUE', `Selected root datum "${reqId}" (${d.name}) has kind "${d.kind}"; only plane datums can be exported as STEP named UCS.`);
      }
      if (!d.normal || !d.xAxis) {
        throw refusal('VALUE', `Selected root plane datum "${reqId}" (${d.name}) is missing explicit normal or xAxis basis vectors.`);
      }
      exportedRootDatumIdSet.add(d.id);
      namedCoordinateSystems.push({
        id: d.id,
        name: d.name,
        origin: d.origin,
        zAxis: d.normal,
        xAxis: d.xAxis,
        owner: 'root',
      });
    }
  }

  const nativeNameLosses = stepNativeNameLosses(allUniqueBreps);
  // (O9: the header names the source revision the file was made from.)
  const source = revisionOf(doc);
  const text = rootOccurrences.length > 0
    ? exportStepAssembly(
        {
          rootId: rootDefId,
          definitions: [
            { id: rootDefId, name, breps: rootBreps, occurrences: rootOccurrences },
            ...definitions,
          ],
        },
        {
          name,
          description: ['BaroCSS CAD part', `source revision ${source}`],
          ...(meshes ? { meshes } : {}),
          ...(schema ? { schema } : {}),
          ...(options.timestamp ? { timestamp: options.timestamp } : {}),
        },
      )
    : exportStep(rootBreps, {
        surfaceColour,
        name,
        description: ['BaroCSS CAD part', `source revision ${source}`],
        ...(meshes ? { meshes } : {}),
        ...(namedCoordinateSystems.length ? { namedCoordinateSystems } : {}),
        ...(options.flatnessPmi?.length ? { flatnessPmi: options.flatnessPmi } : {}),
        ...(options.timestamp ? { timestamp: options.timestamp } : {}),
      });
  const omitted = [...(left.length ? [`lattice infill not included (${left.join(', ')}); 3MF carries it`] : []), ...sheets.map(k => `band sheet ${k} not included: STEP of band sheets is not supported yet`), ...stepProfileLosses(doc, written, exportedRootDatumIdSet), ...stepNameLosses(name), ...nativeNameLosses];
  // This inspects only our writer's fixed record; text() removes newlines from names.
  // A quoted product name therefore cannot forge a whole bbox record.
  if (!/^#\d+=REPRESENTATION\('bounding box',\(#\d+,#\d+\),#\d+\);$/m.test(text)) omitted.push('Bounding-box validation is not included in this STEP file.');
  const exportedRootDatums = allRootDatums
    .filter(d => exportedRootDatumIdSet.has(d.id))
    .map(({ id, name, kind }) => ({ id, name, kind }));
  const omittedRootDatums = allRootDatums
    .filter(d => !exportedRootDatumIdSet.has(d.id))
    .map(({ id, name, kind }) => ({ id, name, kind }));
  return { text, source, ...(omitted.length ? { omitted } : {}), scope,
    ...(options.flatnessPmi?.length ? { exportedFlatnessPmi: options.flatnessPmi } : {}),
    ...(exportedRootDatums.length ? { exportedRootDatums } : {}),
    ...(omittedRootDatums.length ? { omittedRootDatums } : {}) };
}

/** Return null for unavailable tessellation. A Float32 serialization refusal must stop export instead of triggering a fallback. */
export function stlFor(
  doc: StudioDoc,
  key: string,
  options: NonNullable<Parameters<typeof exportStl>[1]> & { readonly orientToBed?: boolean; readonly direction?: readonly number[] } = {},
): Uint8Array | null {
  try {
    if (options.segmentsPerQuarter !== undefined && !Number.isFinite(options.segmentsPerQuarter)) return null;
    const snap = snapshotOf(doc);
    const output = snap.outputs.find(o => bodyKeyOf(o.id, doc.nodes) === key);
    if (!output) return null;
    let transform = options.transform;
    if (!transform && (options.orientToBed || options.direction)) {
      const lKey = lookKey(doc.nodes, { key });
      const look = doc.bodies?.[lKey] ?? doc.bodies?.[key];
      const dir = options.direction ?? (look?.printFace ? printFaceDirection(look.printFace.normal) : doc.print?.direction);
      if (dir) {
        transform = printBedTransformOf([bodyMesh(output.brep, 0).positions], dir).affine12;
      }
    }
    return exportStl(output, {
      segmentsPerQuarter: options.segmentsPerQuarter,
      format: options.format,
      unitScale: options.unitScale,
      transform,
    });
  } catch (error) {
    if (error instanceof BarocssError && (error.code === 'STL_FLOAT32_COLLAPSE' || error.code === 'STL_FLOAT32_RANGE')) throw error;
    return null;
  }
}

/**
 * The part's visible bodies and its shown instances' as B-reps (for drawings), with a name prefix for
 * each (an instance's `<id>/`, so its edges are told apart), or the reason they cannot be evaluated.
 */
/** The part's machine elements, by node (O144 S3: what the drawing's callouts read without the bodies). */
export function partElements(doc: StudioDoc): { node: number; element: BodyElement }[] {
  try {
    const out: { node: number; element: BodyElement }[] = [];
    for (const o of snapshotOf(skeletonsNow(doc)).outputs) { const at = keyed(o.id, doc.nodes), e = elementOf(o, at.ref ? doc.nodes[at.ref.node] : undefined); if (e && at.ref) out.push({ node: at.ref.node, element: e }); }
    return out;
  } catch { return []; }
}
/** The part's outputs that are bought elements, by the BOM's rule (boughtOf): a key, a bearing, an O-ring… (O174). */
export function boughtOutputIds(doc: StudioDoc): Set<string> {
  const out = new Set<string>();
  for (const o of snapshotOf(doc).outputs) { const at = keyed(o.id, doc.nodes), node = at.ref ? doc.nodes[at.ref.node] : undefined; if (node && boughtOf(node, elementOf(o, node)).bought) out.add(o.id); }
  return out;
}
/** The part's own bodies' face names by body key (O177), from their B-reps: a balloon of a `base:<body>` BOM line finds its edges. */
export function baseBodyFaces(doc: StudioDoc): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const o of snapshotOf(doc).outputs) {
    const names = new Set<string>();
    for (const f of o.brep.faces) names.add((f.name ?? f.id).replace(/#\d+$/, ''));
    out[keyed(o.id, doc.nodes).key] = [...names];
  }
  return out;
}
/**
 * The B-reps a drawing projects. `made` (O174, a part's drawing): what the part makes — its bought elements left out, as
 * DFM, print and CAM leave them (O160), so no line, hole or hidden edge of a bearing or a key is the part's; all of
 * them when nothing else is left. An assembly's drawing keeps its bought parts.
 */
export function brepsFor(doc: StudioDoc, options: { made?: boolean; body?: DrawingBodySelector } = {}): { breps: Brep[]; prefixes: string[] } | { error: string } {
  try {
    const all = snapshotOf(doc).outputs, bought = options.made ? boughtOutputIds(doc) : null, own = bought && all.some(x => !bought.has(x.id)) ? all.filter(x => !bought.has(x.id)) : all;
    if (options.body !== undefined) {
      const [why] = checkDrawingBodyOwner(doc, options.body);
      if (why) throw refusal('DRAWING_SCOPE', why.message);
      const selected = own.filter(o => bodyKeyOf(o.id, doc.nodes) === options.body!.key);
      if (selected.length !== 1 || selected[0].id !== options.body.feature
        || selected[0].brep.bodies.length !== 1 || selected[0].brep.bodies[0].kind !== 'solid'
        || selected[0].brep.source.family === 'mesh' || nativeBodyTopology(selected[0].brep).kind !== 'solid')
        throw refusal('DRAWING_SCOPE', 'The selected body is not a unique current native solid output; explicitly select a supported body.');
      return { breps: [selected[0].brep], prefixes: [''] };
    }
    const breps = own.map(x => x.brep), prefixes = breps.map(() => '');
    for (const inst of doc.instances ?? []) if (!inst.hidden) for (const o of placedOutputs(inst, placedDoc(inst, doc), doc)) { breps.push(inst.doc.instances?.length ? stableNames(o.brep, inst.doc) : o.brep); prefixes.push(`${inst.id}/`); }
    return { breps, prefixes };
  } catch (cause) { return { error: cause instanceof Error ? cause.message : String(cause) }; }
}

/**
 * Each placed part's last snapshots (as placed, and at the origin for its beads), by instance id (R4 C4): exportStudioStep and
 * brepsFor build a copy again through the kernel's withDocument, which reuses only the features whose inputs are
 * unchanged — as the main evaluation does — so an unchanged copy is not evaluated from nothing on every export.
 */
const placedKept = new Map<string, { placed: CadPartSnapshot; origin?: CadPartSnapshot }>();
/** Forget the placed parts' snapshots (tests: an export from nothing to compare the reused one with). */
export function forgetPlacedOutputs(): void { placedKept.clear(); originSnapshots.clear(); }
/** Forget every kept snapshot — the main part's, the previews', the other parts', the placed parts' (tests: an evaluation from nothing, O11's oracle). */
export function forgetSnapshots(): void { last = null; lastPreview.preview = null; lastPreview.section = null; lastParts.clear(); partSnapshotCache.clear(); lastBase = null; lastPlaced = null; placedKept.clear(); originSnapshots.clear(); }
/** Exact derived bead & rigid placed B-reps reuse cached origin snapshots and transformBrep without redundant per-copy feature evaluation. */
function placedOutputs(inst: PartInstance, placed = placedDoc(inst), parent?: StudioDoc): CadPartSnapshot['outputs'] {
  const base = placedBase(inst, parent), place = placementOf(inst);
  const { snapshot: origin, key: baseKey } = cachedOriginSnapshot(base);
  if (isPureRigidPlacement(placed, base, baseKey, place)) {
    const m = place.m as [number, number, number, number, number, number, number, number, number], t = place.t;
    const identity = m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 0 && m[4] === 1 && m[5] === 0 && m[6] === 0 && m[7] === 0 && m[8] === 1 && t[0] === 0 && t[1] === 0 && t[2] === 0;
    return identity ? origin.outputs : origin.outputs.map(o => ({ ...o, brep: transformBrep(o.brep, { matrix: m, offset: t }) }));
  }
  const kept = placedKept.get(inst.id);
  const snapshot = partSnapshot(placed, part => kept ? reevaluate(kept.placed, { document: part }) : evaluateCadPart(part)), outputs = snapshot.outputs;
  if (!outputs.some(o => o.bead)) { placedKept.set(inst.id, { placed: snapshot }); return outputs; }
  placedKept.set(inst.id, { placed: snapshot, origin });
  return outputs.map(o => {
    if (!o.bead) return o;
    const bead = origin.outputs.find(x => x.id === o.id && x.bead);
    if (!bead) throw new Error(`placed bead ${o.id} has no origin body`);
    return { ...o, brep: transformBrep(bead.brep, { matrix: place.m as [number, number, number, number, number, number, number, number, number], offset: place.t }) };
  });
}

// Roadmap 10 ⑤: what sizes an assembly cut's through tool — a part's box in its own frame, built once per part document (coarsely tessellated) —
// and the trial that a cut leaves every body of a part there to be built.
const partBoxes = new Map<string, PartBox | null>();
// (Keyed by what the part is evaluated from — its features and the rows it takes from the assembly — so a changed row is a new box.)
registerPartBox(doc => {
  const key = evaluationKey(doc);
  if (partBoxes.has(key)) { const have = partBoxes.get(key)!; partBoxes.delete(key); partBoxes.set(key, have); return have; }
  let box: PartBox | null = null;
  try {
    const bodies = partSnapshot(doc, part => evaluateCadPart(part)).outputs.map(o => bodyOf(o, doc, 0, 4));
    if (bodies.length) box = boundsOf(bodies);
  } catch { box = null; }
  partBoxes.set(key, box); if (partBoxes.size > 64) partBoxes.delete(partBoxes.keys().next().value!);
  return box;
});
/** Whether the part builds with every one of its bodies (a cut that fails to build, or takes a whole body, is told here in words), else undefined. Synchronous, for the editing operations. */
export function partBuildProblem(doc: StudioDoc, bodies: number): string | undefined {
  try {
    const outputs = partSnapshot(doc, part => evaluateCadPart(part)).outputs;
    if (outputs.length < bodies || outputs.some(o => !o.brep.faces.length)) return 'a body of it is gone';
    return undefined;
  } catch (cause) { const e = friendlyCause(cause); return `${e.title}${e.hint ? ` (${e.hint})` : ''}`; }
}
/** How many bodies the part has, built; null when it does not build. */
export function partBodyCount(doc: StudioDoc): number | null {
  try { return partSnapshot(doc, part => evaluateCadPart(part)).outputs.length; } catch { return null; }
}
