import { resolveOffsetPlaneDistance, resolveReplacementPlane } from './offsetPlane';
import { splitOutputDocumentProblem } from './splitOutput';
import { assertRevolveAxisBindings, linkedRevolveSource, resolveRevolveAxis } from './revolveAxis';
import { assertPocketFloorBindings, pocketFloorSource, resolvePocketFloor } from './pocketFloor';
import { resolveDrivenSketch } from '../sketch/driven';
import { fillPatternDocumentProblem } from './fillFeaturePattern';
import { circularPatternSpanProblem } from './circularPatternSpan';
import { alignFeatures } from './alignPlacement';
import { placeOnFaceDocumentProblem, placeOnFaceFeatures } from './placeOnFace';
import { resolveAttachedRib } from './attachedRib';
import { followsRotatedPivotStock } from './pivotStock';
import { alignDocumentProblem } from './alignRecipe';
import { faceEndExtrudeHeight, faceEndExtrudeProblem } from './faceEndExtrude';
import { throughCutHeight, throughCutProblem } from './throughCut';
import { regionExtrudeProblem, resolveExtrudeRegion } from './regionExtrude';
import { linearSpanPatternInput, linearSpanPatternProblem } from './linearSpanPattern';
import { assertJoinedBossPattern } from './joinedBossPattern';
import { curvePatternDocumentProblem, resolveCurveFeaturePatternPath } from './curveFeaturePattern';
import { curveBodyPatternDocumentProblem, resolveCurveBodyPatternGuide } from './curveBodyPattern';
import { constructionPlaneDocumentProblem, evaluateConstructionPlaneNode, lowerConstructionPlaneFeature } from './constructionPlanes';
import { resolveShopTree } from './shopRows';
// The studio document as a kernel part document: a node is the feature of its stable id (`n<k>`, see ids.ts),
// so persistent face and edge names read `n1.side0`, `n1.top`, `n2.side0|n1.top` and keep their names as other
// features come and go; a kernel output `n5` / `n5/0` / `n5/1` is the studio body `b5` / `b5_negative` /
// `b5_positive` (keyed by the id too); the solids of a STEP file holding several are `n5/k`, `b5_part<k>`.
import type { BearingRow, ChainRow, ConnectorRow, DriveRow, FitTable, MeshSectionPlaneInput, ORingRow } from '@barocss/cad';
import { getBlob } from './blobs';
import { CadNumericPolicy, CadPartError, CadPartLimits, evaluateCadPart, evaluateCadPartAsync, fitCurvesToMeshSection, type CadPartSnapshot, type BearingReport } from '@barocss/cad';
import { registerCadFramesOperations } from '@barocss/cad-frames';
import { registerCadSheetOperations } from '@barocss/cad-sheet';
import { registerCadPartsOperations } from '@barocss/cad-parts';
import { registerDirectMoveEdgeOperation } from './directMoveEdgeOp';
import { extractSketchEdgeChain, type SketchEdgeSource } from './sketchEdgeExtract';
import {
  isBuiltinNodeKind,
  isPluginNodeRegistered,
  isValidFallbackBrep,
  type PluginNodeFallbackSnapshot,
} from '../doc/pluginNodeResolve';
import { getFeatureNodeSpec } from '../doc/featureNodeRegistry';
import { PartOperationRegistry, registerPartOperation } from '@barocss/cad/plugin';

registerCadFramesOperations();
registerCadSheetOperations();
registerCadPartsOperations();
registerDirectMoveEdgeOperation();
import { isBuiltinFontSource } from '../doc/fontSource';
import { readFontSource } from './font/source';
import { buildVectorFontProfiles, buildVectorTextStrokes } from './font/vectorFont';
import { explodeSketchTextItemsToLoops } from './font/explode';
import { buildFontProfiles, type FontProfileComponent, type FontProfileLine } from './font/profiles';
import { cross, dot, scale, sub, unit } from './vec3';
import { bearingContextOf, bearingDependencyKey, bearingHousingRef, bearingHousingTarget, withBearingContext } from './bearingContext';
import { bearingInExternalHousing } from './bearingHousing';
import { mirrorCage } from '@barocss/cad';
import { sprocketPitchDiameter, timingPitchDiameter } from '@barocss/cad-parts';
import type { BendTable, BeadSharedComponent, CadPartDocument, CadPartFeature, CadPartFrameOverride, CadPartNameSignature, CadPartSection } from '@barocss/cad';
import type { Sig } from './references';
import { frameGeometry, bevelSpiral, prefixDoc } from '../doc/graph';
import { dimNumber, dimParameterNames, formatDim, holeCentres, isDimLinear, resolveDimTree, type TextNode, type TextReliefNode, type SurfaceEmbossNode, type DocPlane, type Dim, type SketchNode, type BodyRef, type FrameOverride, type InlineSection, type MemberSection, type ModelNode, type PartInstance, type StudioDoc } from '../doc/types';
import { directFaceDocumentProblem } from '../doc/validateFaceEdits';
import { rectangularPatternDocumentProblem, textDocumentProblem, textNodeProblem, textReliefNodeProblem } from '../doc/validate';
import { surfaceEmbossNodeProblem, surfaceEmbossOrderProblem } from './surfaceEmboss';
import { blindDrillHoleFieldsProblem } from './blindDrillHole';
import { shellCornerNodeProblem } from './shellCornerPolicy';
import { shellWallFieldsProblem } from './shellWalls';
import { bodyKeyFor, bodyNodeOf, featureId, isAssemblyCut, nodeIndexOf, serialOf, withIds } from '../doc/ids';
import { keyClasses } from './fits';
import type { StudioRingRow } from './rings';
import { rotationSteps } from './placement';
import { documentBeadOwnershipError } from '../frames/beadOwnership';
import { canonical, modelContent } from '../util/revision';
import { boundConstraints, boundRefusal, resolveSkeletons, SKELETON_CODES } from '../frames/skeleton';
import { coded, isRefusal, refusal } from './refusal';
import { mirrorReplacementProblem } from './mirrorReplacement';
import { assertRouteBundleDocument } from './routeBundle';
import { bodyMesh } from './mesh';
import { insetOutlineProblem } from './insetOutline';
import { faceProfile } from '../app/faceProfile';
import { sketchShapes, resolveSketchDims } from '../sketch/reopen';
import {
  collectReferencedParameterNames,
  evaluateModelDrivenFromSnapshot,
  measureSketchReferenceFromNode,
  planDrivenDimensions,
} from './drivenDimensions';
import { offsetShape } from '../sketch/offset';
import { profileOf } from '../sketch/loops';
import { bandProfile } from '../sketch/band';
import { resolveRoundedInsetRecipe, validateRoundedInsetDocument } from '../sketch/internal/roundedInsetRecipe';

// (The nodes being converted: a feature's id and its references' ids are read from them.)
let current: readonly ModelNode[] = [];
let curvePathDoc: Pick<StudioDoc, 'direct'> = {};
// (FRc, O117: the document's section library, by id, that a frame's library section resolves from.)
let library: ReadonlyMap<string, InlineSection> = new Map();
/**
 * A belt's or chain's feature from its two wheels (R12c.6b, D161): each a sprocket or a pulley of the belt's row, their
 * pitch radii (a sprocket p/(2 sin(π/z)); a timing pulley pz/(2π); a V pulley its datum; a flat one its face plus half the
 * belt's thickness, the belt's centre line), the first's centre the band's, turned toward the second; the band across the
 * wheel's width where the belt runs (centred on a sprocket's or a flat face, in a V pulley's first groove).
 */
export function beltFeature(node: Extract<ModelNode, { kind: 'belt' }>, row: DriveRow): Record<string, unknown> {
  const wheel = (i: number) => {
    const w = current[i];
    if (!w || (w.kind !== 'sprocket' && w.kind !== 'pulley')) throw refusal('DRIVE_WHEELS', `a belt runs on two sprockets or pulleys: feature ${i + 1} is ${w ? `a ${w.kind}` : 'missing'}`);
    if (w.row !== row.id) throw refusal('DRIVE_WHEELS', `the ${row.kind} ${row.id} runs on wheels of its row: feature ${i + 1} is for ${w.row}`);
    return w;
  };
  const a = wheel(node.wheels[0]), b = wheel(node.wheels[1]);
  if ((a.from ?? 0) !== (b.from ?? 0)) throw refusal('DRIVE_WHEELS', `the wheels stand at Z ${a.from ?? 0} and ${b.from ?? 0}: a belt runs on wheels in one plane`);
  const R = (w: typeof a): number => w.kind === 'sprocket' ? sprocketPitchDiameter((row as ChainRow).pitch, w.teeth) / 2
    : row.kind === 'timing-belt' ? timingPitchDiameter(row.pitch, w.teeth ?? 0) / 2 : row.kind === 'flat-belt' ? (w.diameter ?? 0) / 2 + row.thickness / 2 : (w.diameter ?? 0) / 2;
  const dx = b.center[0] - a.center[0], dy = b.center[1] - a.center[1], C = Math.hypot(dx, dy);
  const across = a.kind === 'sprocket' ? a.width : a.width ?? 0;
  const width = row.kind === 'chain' ? row.innerWidth ?? Math.min(5, across) : row.kind === 'flat-belt' ? row.width : row.kind === 'v-belt' ? row.datumWidth : across;
  const z = (a.from ?? 0) + (row.kind === 'v-belt' ? row.edge - width / 2 : Math.max(0, (across - width) / 2));
  return { kind: 'belt', row, pitchRadii: [R(a), R(b)], centerDistance: C, ...(node.rounding ? { rounding: node.rounding } : {}), width, center: a.center, ...(z ? { from: z } : {}), ...(dx || dy ? { rotation: Math.atan2(dy, dx) * 180 / Math.PI } : {}), generator: node.generator };
}
/** The document's bearing rows and fit tables (R12c.4: a bearing's row and its seats' classes inline in its feature). */
let bearingRows: ReadonlyMap<string, BearingRow> = new Map(), fitTables: readonly FitTable[] = [], fitFaces: readonly { face: string; class: string }[] = [], ringRows: ReadonlyMap<string, StudioRingRow> = new Map(), oringRows: ReadonlyMap<string, ORingRow> = new Map(), driveRows: ReadonlyMap<string, DriveRow> = new Map(), connectorRows: ReadonlyMap<string, ConnectorRow> = new Map();
// (FRf, O121: the parameters' values, for a frame following a sketch — its points lifted as numbers.)
let params: Readonly<Record<string, number>> = {};
// (FRf2, O125: the assembly's placed parts, for a base frame following a part's sketch.)
let partsNow: readonly PartInstance[] = [];
const id = (index: number) => featureId(current, index);
const ref = (r: BodyRef) => r.side === 'negative' ? `${id(r.node)}/0` : r.side === 'positive' ? `${id(r.node)}/1` : r.side.startsWith('part') ? `${id(r.node)}/${r.side.slice(4)}` : id(r.node);

/** A sheet node's K, as the kernel takes it: its K-factor or its bend table (R12.4). */
const sheetK = (n: { kFactor?: number; bendTable?: BendTable }) => (n.bendTable ? { bendTable: n.bendTable } : { kFactor: n.kFactor! }) as { kFactor: number } | { bendTable: BendTable };
/** One node as a kernel feature (`nodes`: the document's, for its ids; without them node i is `n<i>`). */
/** A member section for the kernel: a sketch section's node index as its feature id (FR2, D124). */
/** A library section is its row's (FRc): a row the library does not hold (deleted, renamed) is refused, typed — never a fallback. */
const kernelSection = (s: MemberSection, toId: (i: number) => string): CadPartSection => s.kind === 'sketch' ? { kind: 'sketch', sketch: toId(s.sketch) } : s.kind === 'library' ? libraryRow(s.id) : s;
function libraryRow(rowId: string): CadPartSection {
  const row = library.get(rowId);
  if (row) return row;
  throw refusal('FRAME_SECTION_UNKNOWN', `a frame's section names the library row "${rowId}", which the document's section library does not hold (rows: ${[...library.keys()].join(', ') || 'none'})`);
}
/** A frame's override for the kernel: its sketch section by feature id. */
function kernelOverride(o: FrameOverride): CadPartFrameOverride { const { section, ...rest } = o; return { ...rest, ...(section ? { section: kernelSection(section, id) } : {}) }; }

/**
 * O19 (the kernel's D277): what each stored name of a fillet, chamfer, shell or draft looked like when it was picked
 * (`node.sigs`, engine/references.ts), for the kernel to check what the name builds on now: a name that moved to other
 * geometry is refused (REFERENCE_MOVED), never built on another edge or face. Only the names the feature uses go, and
 * only those whose signature is their own: one taken from a display edge or face that carried several of the kernel's
 * names (`n`: a closed rim of several edges, merged faces) describes them together — the kernel's piece is elsewhere
 * on it — so it goes unchecked rather than refuse a good fillet (R10.2a's tee).
 */
function expectOf(node: { sigs?: Record<string, Sig> }, names: readonly string[]): { expect?: Record<string, CadPartNameSignature> } {
  const sigs = node.sigs; if (!sigs) return {};
  let out: Record<string, CadPartNameSignature> | undefined;
  for (const name of names) {
    const s = sigs[name]; if (!s || (s.n ?? 1) > 1) continue;
    (out ??= {})[name] = { kind: s.k as CadPartNameSignature['kind'], at: s.p, dir: s.d ?? null, size: s.s, ...(s.r !== undefined ? { radius: s.r } : {}) };
  }
  return out ? { expect: out } : {};
}
function lowerTerminationBoundary(spec: unknown, role: string):
  | { readonly plane: 'xy' | 'xz' | 'yz' | DocPlane }
  | { readonly planeRef: string }
  | { readonly constructPoint: [Dim, Dim, Dim] } {
  if (!spec || typeof spec !== 'object') throw refusal('BAD_VALUE', `${role} must be a plane, planeRef, or constructPoint`);
  const obj = spec as Record<string, unknown>;
  if ('planeRef' in obj && typeof obj.planeRef === 'number') {
    return { planeRef: id(obj.planeRef) };
  }
  if ('plane' in obj && obj.plane !== undefined) {
    return { plane: structuredClone(obj.plane) as 'xy' | 'xz' | 'yz' | DocPlane };
  }
  if ('constructPoint' in obj && obj.constructPoint !== undefined) {
    const cp = obj.constructPoint;
    if (Array.isArray(cp)) {
      return { constructPoint: structuredClone(cp) as [Dim, Dim, Dim] };
    }
    const nodeIdx = typeof cp === 'number' ? cp : (cp && typeof cp === 'object' && typeof (cp as { node?: unknown }).node === 'number' ? (cp as { node: number }).node : -1);
    const pointIdx = typeof cp === 'object' && cp !== null && typeof (cp as { point?: unknown }).point === 'number' ? (cp as { point: number }).point : 0;
    const targetNode = current[nodeIdx];
    if (!targetNode || targetNode.kind !== 'skeleton' || !targetNode.points[pointIdx]) {
      throw refusal('BAD_REFERENCE', `${role}.constructPoint: node ${nodeIdx} does not provide construction point ${pointIdx}`);
    }
    return { constructPoint: structuredClone(targetNode.points[pointIdx]) as [Dim, Dim, Dim] };
  }
  throw refusal('BAD_VALUE', `${role} must specify plane, planeRef, or constructPoint`);
}

export function featureOf(node: ModelNode, index: number, nodes?: readonly ModelNode[]): CadPartFeature {
  if (Object.prototype.hasOwnProperty.call(node, 'routeBundleMember')) throw refusal('BAD_REFERENCE', 'Route bundle: linked sweep nodes require document validation before kernel conversion.');
  if (nodes) current = nodes;
  const at = { id: id(index) };
  switch (node.kind) {
    case 'text': throw refusal('BAD_REFERENCE', 'Text solid: a text node requires complete feature expansion.', { source: 'text-solid' });
    case 'text-relief': throw refusal('BAD_REFERENCE', 'Text relief: a text modifier requires complete feature expansion.', { source: 'text-relief' });
    // (FRf: a skeleton makes no feature — toPartDocument leaves it out; frames on it take its points.)
    case 'skeleton': throw new Error('a skeleton makes no kernel feature');
    case 'point-cloud': throw new Error('a point cloud makes no kernel feature');
    case 'plane-along-path':
    case 'tangent-plane':
    case 'plane-at-angle':
    case 'three-point-plane':
    case 'midplane':
    case 'offset-plane':
      throw refusal('BAD_REFERENCE', 'Construction plane requires document context for kernel conversion.');
    // The drawn outline and its constraints are the studio's own (the kernel takes the solved profile).
    case 'driven-sketch': throw refusal('BAD_REFERENCE', 'Driven sketch requires document parameter resolution before kernel conversion.');
    case 'rounded-rectangle-inset': throw refusal('BAD_REFERENCE', 'Rounded inset requires source resolution before kernel conversion.');
    case 'sketch': {
      if (node.pocketFloor !== undefined) throw refusal('BAD_REFERENCE', 'Pocket floor sketch requires the current native document prefix.');
      if (node.association !== undefined) throw associationError('linked sketches require document-prefix resolution before kernel conversion.');
      if (node.profile === 'band') throw refusal('VALUE', 'A band sketch must be resolved first (bandProfile).');
      if (node.profile === 'text') {
        const { segments, regions, holes } = explodeSketchTextItemsToLoops(node.texts, params);
        const planeFields = node.planeRef !== undefined
          ? { planeRef: id(node.planeRef) }
          : node.plane ? { plane: node.plane } : {};
        return {
          ...at,
          kind: 'sketch',
          profile: 'loop',
          segments,
          ...(regions.length ? { regions } : {}),
          ...(holes.length ? { holes } : {}),
          ...planeFields,
        } as CadPartFeature;
      }
      const profile: Record<string, unknown> = { ...node };
      delete profile.outline; delete profile.regionLengths; delete profile.holeOutlines; delete profile.on; delete profile.construction; delete profile.association; delete profile.derivedLink; delete profile.references; delete profile.texts; delete profile.offsets; delete profile.offsetSeq;
      if (node.planeRef !== undefined) profile.planeRef = id(node.planeRef);
      if (profile.profile === 'loop') delete profile.slot;
      return { ...at, ...profile } as CadPartFeature;
    }
    case 'extrude':
      if (node.cutDepth !== undefined) throw coded('BAD_REFERENCE', 'Through all requires the current native document prefix.');
      return {
        ...at,
        kind: 'extrude',
        sketch: id(node.sketch),
        ...(node.height === undefined ? {} : { height: node.height }),
        ...(node.from === undefined ? {} : { from: node.from }),
        ...(node.fromObject ? { fromObject: lowerTerminationBoundary(node.fromObject, 'extrude.fromObject') } : {}),
        ...(node.to !== undefined ? {
          to: node.to === 'next'
            ? 'next'
            : 'target' in node.to
              ? { target: ref(node.to.target), ...(node.to.faces?.length ? { faces: [...node.to.faces] } : {}) }
              : lowerTerminationBoundary(node.to, 'extrude.to'),
        } : {}),
        ...(node.direction !== undefined ? { direction: node.direction } : {}),
        ...(node.op !== undefined ? { op: node.op } : {}),
        ...(node.target !== undefined ? { target: ref(node.target) } : {}),
        ...(node.draft ? { draft: node.draft } : {}),
        ...(node.thin ? { thin: structuredClone(node.thin) } : {}),
      } as CadPartFeature;
    case 'thin-extrude': return {
      ...at,
      kind: 'thin-extrude',
      ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
      ...(node.curves !== undefined ? { curves: structuredClone(node.curves) } : {}),
      ...(node.path !== undefined ? { path: structuredClone(node.path) } : {}),
      ...(node.planeRef !== undefined ? { planeRef: id(node.planeRef) } : node.plane !== undefined ? { plane: node.plane } : {}),
      ...(node.closed !== undefined ? { closed: node.closed } : {}),
      wallThickness: node.wallThickness,
      ...(node.wallSide !== undefined ? { wallSide: node.wallSide } : {}),
      ...(node.endCap !== undefined ? { endCap: node.endCap } : {}),
      ...(node.extent !== undefined ? { extent: node.extent } : {}),
      ...(node.height !== undefined ? { height: node.height } : {}),
      ...(node.height2 !== undefined ? { height2: node.height2 } : {}),
      ...(node.from !== undefined ? { from: node.from } : {}),
      ...(node.draft !== undefined ? { draft: node.draft } : {}),
      ...(node.draft2 !== undefined ? { draft2: node.draft2 } : {}),
      ...(node.op !== undefined ? { op: node.op } : {}),
      ...(node.target !== undefined ? { target: ref(node.target) } : {}),
      ...(node.toObject ? {
        toObject: node.toObject.kind === 'body'
          ? (node.toObject.faces?.length
            ? { target: ref(node.toObject.target), faces: [...node.toObject.faces] }
            : ref(node.toObject.target))
          : node.toObject.kind === 'plane'
            ? { planeRef: id(node.toObject.planeRef) }
            : { plane: node.toObject.plane },
        ...(node.toObject.kind === 'body' && node.toObject.faces?.length ? expectOf(node, node.toObject.faces) : {}),
      } : {}),
    } as unknown as CadPartFeature;
    case 'region-extrude': throw coded('BAD_REFERENCE', 'Extrude region requires the current source sketch.');
    case 'align': throw coded('BAD_REFERENCE', 'Align requires the current native document prefix.');
    case 'place-on-face': throw coded('BAD_REFERENCE', 'Place on face requires the current native document prefix.');
    case 'face-end-extrude': throw coded('BAD_REFERENCE', 'Extrude to face requires the current native document prefix.');
    case 'revolve': {
      if (node.axisRef !== undefined) throw refusal('BAD_REFERENCE', 'A linked Revolve axis requires the current native document prefix.');
      if (node.fromObject !== undefined || node.to !== undefined) {
        return {
          ...at,
          kind: 'revolve',
          sketch: id(node.sketch),
          axis: { origin: node.origin ?? [0, 0], direction: node.dir ?? node.axis },
          ...(node.angle !== undefined ? { angle: node.angle } : {}),
          ...(node.fromObject ? { fromObject: lowerTerminationBoundary(node.fromObject, 'revolve.fromObject') } : {}),
          ...(node.to ? { to: lowerTerminationBoundary(node.to, 'revolve.to') } : {}),
          ...(node.direction === 1 || node.direction === -1 ? { direction: node.direction } : {}),
        } as CadPartFeature;
      }
      let angle = node.angle ?? 360;
      let startAngle = 0;
      if (node.direction === 'symmetric') {
        if (!(angle > 0 && angle <= 360)) throw refusal('VALUE', 'Revolve angle must be between 1° and 360°.');
        startAngle = angle < 360 ? -angle / 2 : 0;
      } else if (node.direction === 'two-sided') {
        const a1 = angle, a2 = node.angle2 ?? 0;
        if (!(a1 > 0 && a2 > 0 && a1 + a2 <= 360)) throw refusal('VALUE', 'Two-sided Revolve angles must each be > 0° and total at most 360°.');
        angle = a1 + a2;
        startAngle = angle < 360 ? -a2 : 0;
      }
      return { ...at, kind: 'revolve', sketch: id(node.sketch), axis: { origin: node.origin ?? [0, 0], direction: node.dir ?? node.axis }, angle, ...(startAngle !== 0 ? { startAngle } : {}) };
    }
    case 'union': return { ...at, kind: 'union', target: ref(node.left), tool: ref(node.right) };
    case 'intersect': return { ...at, kind: 'intersect', target: ref(node.left), tool: ref(node.right), ...(node.keepTool ? { keepTool: true } : {}) };
    case 'difference': return {
      ...at,
      kind: 'difference',
      target: ref(node.parent),
      tool: ref(node.tool),
      ...(node.keepTool ? { keepTool: true } : {}),
      ...(node.offset !== undefined ? { offset: structuredClone(node.offset) } : {}),
      ...(node.offsetFaces !== undefined ? { offsetFaces: node.offsetFaces } : {}),
      ...(node.facesToOffset !== undefined ? { facesToOffset: [...node.facesToOffset] } : {}),
      ...(node.offsetEdges !== undefined ? { offsetEdges: node.offsetEdges } : {}),
      ...(node.roundRadius !== undefined ? { roundRadius: structuredClone(node.roundRadius) } : {}),
    };
    case 'rib': return { ...at, kind: 'rib', target: ref(node.parent), min: structuredClone(node.min), max: structuredClone(node.max) };
    case 'cylindrical-wrap': {
      const name = node.faces[0], signature = node.sigs?.[name];
      if (!signature || (signature.n ?? 1) !== 1) throw refusal('BAD_REFERENCE', 'Cylindrical wrap: the selected face needs its stored individual signature.');
      return { ...at, kind: 'cylindrical-wrap', target: ref(node.parent), faces: [name], rectangle: structuredClone(node.rectangle), height: structuredClone(node.height), ...expectOf(node, node.faces) };
    }
    case 'delete-face': return {
      ...at,
      kind: 'delete-face',
      target: ref(node.parent),
      face: node.faces[0],
      ...(node.generalized
        ? {
            generalized: true,
            faces: [...node.faces],
            ...(node.expandCoaxial !== undefined ? { expandCoaxial: node.expandCoaxial } : {}),
          }
        : {}),
      ...expectOf(node, node.faces),
    };
    case 'defeature': return {
      ...at,
      kind: 'defeature',
      target: ref(node.parent),
      ...(node.removeHoles !== undefined ? { removeHoles: structuredClone(node.removeHoles) } : {}),
      ...(node.removeFillets !== undefined ? { removeFillets: structuredClone(node.removeFillets) } : {}),
      ...(node.removeChamfers !== undefined ? { removeChamfers: structuredClone(node.removeChamfers) } : {}),
      ...(node.removePockets !== undefined ? { removePockets: structuredClone(node.removePockets) } : {}),
      ...(node.removeBosses !== undefined ? { removeBosses: structuredClone(node.removeBosses) } : {}),
      ...(node.keepFaces?.length ? { keepFaces: [...node.keepFaces] } : {}),
    };
    case 'split-line': {
      const axisVec = (ax: 'x' | 'y' | 'z' | undefined): [number, number, number] =>
        ax === 'x' ? [1, 0, 0] : ax === 'y' ? [0, 1, 0] : [0, 0, 1];
      if (node.mode === 'silhouette') {
        return {
          ...at,
          kind: 'split-line',
          target: ref(node.parent),
          faces: [...node.faces],
          mode: 'silhouette',
          pull: axisVec(node.pullAxis ?? 'z'),
        };
      }
      if (node.mode === 'projection') {
        const skId = node.sketch !== undefined ? id(node.sketch) : undefined;
        if (!skId) throw refusal('NO_REFERENCE', 'Split line projection mode requires a valid sketch reference.');
        return {
          ...at,
          kind: 'split-line',
          target: ref(node.parent),
          faces: [...node.faces],
          mode: 'projection',
          sketch: skId,
          ...(node.pullAxis ? { direction: axisVec(node.pullAxis) } : {}),
        };
      }
      const ax = node.planeAxis ?? 'x';
      const off = structuredClone(node.planeOffset ?? 0);
      const origin: [Dim, Dim, Dim] =
        ax === 'x' ? [off, 0, 0] : ax === 'y' ? [0, off, 0] : [0, 0, off];
      return {
        ...at,
        kind: 'split-line',
        target: ref(node.parent),
        faces: [...node.faces],
        mode: 'intersection',
        plane: { origin, normal: axisVec(ax) },
      };
    }
    case 'transform-face': return {
      ...at,
      kind: 'transform-face',
      target: ref(node.parent),
      faces: [...node.faces],
      mode: node.mode,
      ...(node.distance !== undefined ? { distance: node.distance } : {}),
      ...(node.offset !== undefined ? { offset: [...node.offset] as [Dim, Dim, Dim] } : {}),
      ...(node.pivot !== undefined ? { pivot: [...node.pivot] as [Dim, Dim, Dim] } : {}),
      ...(node.axis !== undefined ? { axis: Array.isArray(node.axis) ? [...node.axis] as [Dim, Dim, Dim] : node.axis } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.radius !== undefined ? { radius: node.radius } : {}),
      ...expectOf(node, node.faces),
    };
    case 'direct-move-edge': return {
      ...at,
      kind: 'direct-move-edge',
      target: ref(node.parent),
      edges: [...node.edges],
      mode: node.mode,
      ...(node.offset !== undefined ? { offset: [...node.offset] as [Dim, Dim, Dim] } : {}),
      ...(node.distance !== undefined ? { distance: node.distance } : {}),
      ...(node.distance2 !== undefined ? { distance2: node.distance2 } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.radius !== undefined ? { radius: node.radius } : {}),
      ...(node.targetFace !== undefined ? { targetFace: node.targetFace } : {}),
      ...(node.along !== undefined ? { along: [...node.along] as [Dim, Dim, Dim] } : {}),
      ...(node.pivot !== undefined ? { pivot: [...node.pivot] as [Dim, Dim, Dim] } : {}),
      ...(node.axis !== undefined ? { axis: [...node.axis] as [Dim, Dim, Dim] } : {}),
      ...(node.propagation !== undefined ? { propagation: node.propagation } : {}),
      ...(node.autoReblend ? { autoReblend: true } : {}),
      ...(node.shape ? { shape: { ...node.shape } } : {}),
    } as unknown as CadPartFeature;
    case 'replace-face': throw refusal('BAD_REFERENCE', 'Replace face requires the current native document prefix.');
    case 'offset-face': {
      if (node.target) throw refusal('BAD_REFERENCE', 'Offset face to plane requires the current native document prefix.');
      const face = node.faces[0];
      if (!Object.hasOwn(node.sigs ?? {}, face)) throw refusal('BAD_REFERENCE', 'Offset face: the selected face needs its stored individual signature.');
      return { ...at, kind: 'offset-face', target: ref(node.parent), face, distance: node.distance, ...expectOf(node, node.faces) };
    }
    // (B2: both sides' targets are read, not consumed; the stored signatures of both sides' names go as the kernel's `expect`.)
    case 'band-surface': return { ...at, kind: 'band-surface', a: { target: ref(node.a.parent), edges: [...node.a.edges] }, b: { target: ref(node.b.parent), edges: [...node.b.edges] }, ...(node.flip ? { flip: true } : {}), ...expectOf(node, [...node.a.edges, ...node.b.edges]) };
    case 'blend-surface': return {
      ...at,
      kind: 'blend-surface',
      a: { target: ref(node.a.parent), edges: [...node.a.edges] },
      b: { target: ref(node.b.parent), edges: [...node.b.edges] },
      ...(node.continuity ? { continuity: node.continuity } : {}),
      ...(node.bulge1 !== undefined ? { bulge1: node.bulge1 } : {}),
      ...(node.bulge2 !== undefined ? { bulge2: node.bulge2 } : {}),
      ...(node.flipA ? { flipA: true } : {}),
      ...(node.flipB ? { flipB: true } : {}),
      ...(node.reverse ? { reverse: true } : {}),
      ...expectOf(node, [...node.a.edges, ...node.b.edges]),
    };
    case 'network-surface': return {
      ...at,
      kind: 'network-surface',
      ...(node.uCurves ? { uCurves: structuredClone(node.uCurves) } : {}),
      ...(node.vCurves ? { vCurves: structuredClone(node.vCurves) } : {}),
      ...(node.uSides ? { uSides: node.uSides.map(s => ({ target: ref(s.parent), edges: [...s.edges] })) } : {}),
      ...(node.vSides ? { vSides: node.vSides.map(s => ({ target: ref(s.parent), edges: [...s.edges] })) } : {}),
      ...(node.intersectionTolerance !== undefined ? { intersectionTolerance: node.intersectionTolerance } : {}),
      ...(node.width !== undefined ? { width: node.width } : {}),
      ...(node.depth !== undefined ? { depth: node.depth } : {}),
      ...(node.uCrown !== undefined ? { uCrown: node.uCrown } : {}),
      ...(node.vCrown !== undefined ? { vCrown: node.vCrown } : {}),
      ...(node.centerHeight !== undefined ? { centerHeight: node.centerHeight } : {}),
      ...(node.twist !== undefined ? { twist: node.twist } : {}),
      ...(node.origin ? { origin: [...node.origin] as [number, number, number] } : {}),
      ...(node.xAxis ? { xAxis: [...node.xAxis] as [number, number, number] } : {}),
      ...(node.normal ? { normal: [...node.normal] as [number, number, number] } : {}),
      ...(node.mode ? { mode: node.mode } : {}),
      ...(node.uSamples !== undefined ? { uSamples: node.uSamples } : {}),
      ...(node.vSamples !== undefined ? { vSamples: node.vSamples } : {}),
      ...(node.flip ? { flip: true } : {}),
    };
    case 'surface-patch': return {
      ...at,
      kind: 'surface-patch',
      ...(node.sides ? { sides: node.sides.map(s => ({ target: ref(s.parent), edges: [...s.edges], ...(s.face ? { face: s.face } : {}) })) } : {}),
      ...(node.curves ? { curves: structuredClone(node.curves) } : {}),
      ...(node.continuity ? { continuity: node.continuity } : {}),
      ...(node.bulge !== undefined ? { bulge: node.bulge } : {}),
      ...(node.sides ? expectOf(node, node.sides.flatMap(s => s.edges)) : {}),
    };
    case 'surface-extrude': {
      if (node.parent && node.edges?.length) {
        const dirVec = node.directionAxis === 'x'
          ? [1, 0, 0] as [number, number, number]
          : node.directionAxis === 'y'
            ? [0, 1, 0] as [number, number, number]
            : node.directionAxis === 'z'
              ? [0, 0, 1] as [number, number, number]
              : Array.isArray(node.directionAxis)
                ? [...node.directionAxis] as [number, number, number]
                : undefined;
        return {
          ...at,
          kind: 'ruled-surface',
          target: ref(node.parent),
          edges: [...node.edges],
          ...(node.referenceFace ? { referenceFace: node.referenceFace } : {}),
          directionMode: dirVec ? 'direction' : 'normal',
          ...(dirVec ? { direction: dirVec } : {}),
          length: node.distance,
          ...(node.draftAngle ? { draftAngle: node.draftAngle } : {}),
          ...(node.flip ? { flip: true } : {}),
          ...expectOf(node, node.edges),
        };
      }
      if (node.sketch === undefined) {
        throw refusal('BAD_REFERENCE', 'Surface extrude requires a sketch or 3D body edges.');
      }
      return {
        ...at,
        kind: 'surface-extrude',
        sketch: id(node.sketch),
        distance: node.distance,
        ...(node.direction && node.direction !== 'one' ? { direction: node.direction } : {}),
        ...(node.direction === 'two' && node.distance2 !== undefined ? { distance2: node.distance2 } : {}),
        ...(node.draftAngle ? { draftAngle: node.draftAngle } : {}),
        ...(node.flip ? { flip: true } : {}),
      };
    }
    case 'surface-revolve': return {
      ...at,
      kind: 'surface-revolve',
      sketch: id(node.sketch),
      ...(node.axis ? { axis: structuredClone(node.axis) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.direction && node.direction !== 'one' ? { direction: node.direction } : {}),
      ...(node.direction === 'two' && node.angle2 !== undefined ? { angle2: node.angle2 } : {}),
      ...(node.flip ? { flip: true } : {}),
    };
    case 'rail-revolve': return {
      ...at,
      kind: 'rail-revolve',
      profile: id(node.profile),
      rail: id(node.rail),
      ...(node.axis ? { axis: structuredClone(node.axis) } : {}),
      ...(node.scaleMode && node.scaleMode !== 'radial-proportional' ? { scaleMode: node.scaleMode } : {}),
      ...(node.referenceRadius !== undefined ? { referenceRadius: node.referenceRadius } : {}),
      ...(node.capEnds === false ? { capEnds: false } : {}),
      ...(node.solid === false ? { solid: false } : {}),
    };
    case 'surface-loft': return {
      ...at,
      kind: 'surface-loft',
      sections: node.sections.map(s => id(s)),
      ...(node.smooth ? { smooth: true } : {}),
      ...(node.closed ? { closed: true } : {}),
    };
    case 'surface-sweep': return {
      ...at,
      kind: 'surface-sweep',
      profile: id(node.profile),
      path: id(node.path),
      ...(node.orientation && node.orientation !== 'perpendicular' ? { orientation: node.orientation } : {}),
      ...(node.twistAngle ? { twistAngle: node.twistAngle } : {}),
      ...(node.endScale !== undefined && Math.abs(node.endScale - 1) > 1e-9 ? { endScale: node.endScale } : {}),
    };
    case 'offset-surface': return {
      ...at,
      kind: 'offset-surface',
      target: ref(node.parent),
      faces: [...node.faces],
      distance: node.distance,
      ...(node.flip ? { flip: true } : {}),
      ...expectOf(node, node.faces),
    };
    case 'ruled-surface': return {
      ...at,
      kind: 'ruled-surface',
      ...(node.parent ? { target: ref(node.parent), edges: [...(node.edges ?? [])] } : {}),
      ...(node.referenceFace ? { referenceFace: node.referenceFace } : {}),
      ...(node.curves ? { curves: structuredClone(node.curves) } : {}),
      ...(node.referenceNormal ? { referenceNormal: [...node.referenceNormal] as [number, number, number] } : {}),
      ...(node.directionMode ? { directionMode: node.directionMode } : {}),
      length: node.length,
      ...(node.draftAngle !== undefined ? { draftAngle: node.draftAngle } : {}),
      ...(node.direction ? { direction: [...node.direction] as [number, number, number] } : {}),
      ...(node.flip !== undefined ? { flip: node.flip } : {}),
      ...(node.cornerMode ? { cornerMode: node.cornerMode } : {}),
      ...(node.edges ? expectOf(node, node.edges) : {}),
    };
    case 'trim-surface': return {
      ...at,
      kind: 'trim-surface',
      target: ref(node.parent),
      tool: node.tool.kind === 'plane'
        ? { kind: 'plane', origin: [...node.tool.origin] as [number, number, number], normal: [...node.tool.normal] as [number, number, number] }
        : node.tool.kind === 'body'
          ? { kind: 'target', target: ref(node.tool.target) }
          : { kind: 'curves', curves: structuredClone(node.tool.curves) },
      ...(node.keep !== undefined ? { keep: structuredClone(node.keep) } : {}),
    };
    case 'extend-surface': return {
      ...at,
      kind: 'extend-surface',
      target: ref(node.parent),
      ...(node.edges ? { edges: [...node.edges] } : {}),
      ...(node.side ? { side: node.side } : {}),
      distance: node.distance,
      ...(node.mode ? { mode: node.mode } : {}),
      ...(node.edges ? expectOf(node, node.edges) : {}),
    };
    case 'cap-surface': return {
      ...at,
      kind: 'cap-surface',
      target: ref(node.parent),
      ...(node.mode && node.mode !== 'solid' ? { mode: node.mode } : {}),
    };
    case 'reverse-surface': return {
      ...at,
      kind: 'reverse-surface',
      target: ref(node.parent),
    };
    case 'unstitch-surface': return {
      ...at,
      kind: 'unstitch-surface',
      target: ref(node.parent),
      ...(node.faces?.length ? { faces: node.faces } : {}),
    };
    case 'untrim-surface': return {
      ...at,
      kind: 'untrim-surface',
      target: ref(node.parent),
      ...(node.faces?.length ? { faces: node.faces } : {}),
      ...(node.mode ? { mode: node.mode } : {}),
      ...(node.keepParent ? { keepParent: true } : {}),
    };
    case 'boundary-fill': return {
      ...at,
      kind: 'boundary-fill',
      tools: node.tools.map(t => t.kind === 'body'
        ? { kind: 'target' as const, target: ref(t.target) }
        : { kind: 'plane' as const, ...(t.id ? { id: t.id } : {}), origin: [...t.origin] as [number, number, number], normal: [...t.normal] as [number, number, number] }),
      ...(node.select !== undefined ? { select: structuredClone(node.select) } : {}),
      ...(node.consume !== undefined ? { consume: node.consume } : {}),
    };
    case 'rectangular-relief': return { ...at, kind: 'rectangular-relief', target: ref(node.parent), min: structuredClone(node.min), max: structuredClone(node.max), depth: structuredClone(node.depth), mode: node.mode };
    case 'profile-relief': return {
      ...at,
      kind: 'profile-relief',
      target: ref(node.parent),
      faces: [...node.faces],
      sketches: node.sketches.map(s => id(s)),
      depth: structuredClone(node.depth),
      mode: node.mode,
      ...(node.clearance !== undefined ? { clearance: node.clearance } : {}),
      ...expectOf(node, node.faces),
    };
    case 'mounting-boss': return {
      ...at, kind: 'mounting-boss', target: ref(node.parent), face: node.face,
      center: structuredClone(node.center), outerDiameter: structuredClone(node.outerDiameter), height: structuredClone(node.height),
      ...(node.holeDiameter !== undefined ? { holeDiameter: structuredClone(node.holeDiameter) } : {}),
      ...(node.holeDepth !== undefined ? { holeDepth: structuredClone(node.holeDepth) } : {}),
      ...(node.draft !== undefined ? { draft: node.draft } : {}),
      ...(node.ribCount !== undefined ? { ribCount: node.ribCount } : {}),
      ...(node.ribThickness !== undefined ? { ribThickness: structuredClone(node.ribThickness) } : {}),
      ...(node.ribHeight !== undefined ? { ribHeight: structuredClone(node.ribHeight) } : {}),
      ...(node.ribLength !== undefined ? { ribLength: structuredClone(node.ribLength) } : {}),
      ...(node.ribAngle !== undefined ? { ribAngle: node.ribAngle } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'lip-groove': return {
      ...at, kind: 'lip-groove', target: ref(node.parent), face: node.face,
      lipHeight: structuredClone(node.lipHeight), lipThickness: structuredClone(node.lipThickness),
      ...(node.clearance !== undefined ? { clearance: structuredClone(node.clearance) } : {}),
      ...(node.side !== undefined ? { side: node.side } : {}),
      ...(node.mode !== undefined ? { mode: node.mode } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'snap-fit': return {
      ...at, kind: 'snap-fit', target: ref(node.parent), face: node.face,
      position: structuredClone(node.position),
      ...(node.direction !== undefined ? { direction: node.direction } : {}),
      baseThickness: structuredClone(node.baseThickness), tipThickness: structuredClone(node.tipThickness),
      beamLength: structuredClone(node.beamLength), width: structuredClone(node.width),
      hookUndercut: structuredClone(node.hookUndercut),
      ...(node.entryAngle !== undefined ? { entryAngle: node.entryAngle } : {}),
      ...(node.retentionAngle !== undefined ? { retentionAngle: node.retentionAngle } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'vent': return {
      ...at, kind: 'vent', target: ref(node.parent), face: node.face,
      ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
      ...(node.boundary !== undefined ? { boundary: node.boundary } : {}),
      ...(node.center !== undefined ? { center: structuredClone(node.center) } : {}),
      ...(node.width !== undefined ? { width: structuredClone(node.width) } : {}),
      ...(node.height !== undefined ? { height: structuredClone(node.height) } : {}),
      pattern: node.pattern,
      ...(node.rimWidth !== undefined ? { rimWidth: structuredClone(node.rimWidth) } : {}),
      sparWidth: structuredClone(node.sparWidth), slotWidth: structuredClone(node.slotWidth),
      ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.spokeCount !== undefined ? { spokeCount: node.spokeCount } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'web': return {
      ...at, kind: 'web', target: ref(node.parent), face: node.face,
      pattern: node.pattern,
      ...(node.rows !== undefined ? { rows: node.rows } : {}),
      ...(node.columns !== undefined ? { columns: node.columns } : {}),
      ...(node.spokeCount !== undefined ? { spokeCount: node.spokeCount } : {}),
      ribThickness: structuredClone(node.ribThickness),
      height: structuredClone(node.height),
      ...(node.draft !== undefined ? { draft: node.draft } : {}),
      ...(node.margin !== undefined ? { margin: structuredClone(node.margin) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'plastic-rest': return {
      ...at, kind: 'plastic-rest', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      ...(node.shape !== undefined ? { shape: node.shape } : {}),
      ...(node.mode !== undefined ? { mode: node.mode } : {}),
      width: structuredClone(node.width),
      ...(node.length !== undefined ? { length: structuredClone(node.length) } : {}),
      height: structuredClone(node.height),
      ...(node.cornerRadius !== undefined ? { cornerRadius: structuredClone(node.cornerRadius) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.draft !== undefined ? { draft: node.draft } : {}),
      ...(node.rimWidth !== undefined ? { rimWidth: structuredClone(node.rimWidth) } : {}),
      ...(node.recessDepth !== undefined ? { recessDepth: structuredClone(node.recessDepth) } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'living-hinge': return {
      ...at, kind: 'living-hinge', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      ...(node.pattern !== undefined ? { pattern: node.pattern } : {}),
      hingeLength: structuredClone(node.hingeLength),
      hingeWidth: structuredClone(node.hingeWidth),
      slitWidth: structuredClone(node.slitWidth),
      slitPitch: structuredClone(node.slitPitch),
      bridgeWidth: structuredClone(node.bridgeWidth),
      ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'snap-groove': return {
      ...at, kind: 'snap-groove', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      ...(node.style !== undefined ? { style: node.style } : {}),
      width: structuredClone(node.width),
      height: structuredClone(node.height),
      ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
      ...(node.wallThickness !== undefined ? { wallThickness: structuredClone(node.wallThickness) } : {}),
      ...(node.leadIn !== undefined ? { leadIn: structuredClone(node.leadIn) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'keyhole-slot': return {
      ...at, kind: 'keyhole-slot', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      ...(node.style !== undefined ? { style: node.style } : {}),
      headDiameter: structuredClone(node.headDiameter),
      neckWidth: structuredClone(node.neckWidth),
      slotLength: structuredClone(node.slotLength),
      ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
      ...(node.ledgeThickness !== undefined ? { ledgeThickness: structuredClone(node.ledgeThickness) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'captive-nut-slot': return {
      ...at, kind: 'captive-nut-slot', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      ...(node.entry !== undefined ? { entry: node.entry } : {}),
      acrossFlats: structuredClone(node.acrossFlats),
      nutDepth: structuredClone(node.nutDepth),
      ...(node.boltDiameter !== undefined ? { boltDiameter: structuredClone(node.boltDiameter) } : {}),
      ...(node.seatDepth !== undefined ? { seatDepth: structuredClone(node.seatDepth) } : {}),
      ...(node.slotLength !== undefined ? { slotLength: structuredClone(node.slotLength) } : {}),
      ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'panel-cutout': return {
      ...at, kind: 'panel-cutout', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      ...(node.style !== undefined ? { style: node.style } : {}),
      diameter: structuredClone(node.diameter),
      ...(node.flatSpan !== undefined ? { flatSpan: structuredClone(node.flatSpan) } : {}),
      ...(node.keyWidth !== undefined ? { keyWidth: structuredClone(node.keyWidth) } : {}),
      ...(node.keyDepth !== undefined ? { keyDepth: structuredClone(node.keyDepth) } : {}),
      ...(node.mountHoleDiameter !== undefined ? { mountHoleDiameter: structuredClone(node.mountHoleDiameter) } : {}),
      ...(node.mountHoleSpacing !== undefined ? { mountHoleSpacing: structuredClone(node.mountHoleSpacing) } : {}),
      ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'cable-grommet': return {
      ...at, kind: 'cable-grommet', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      ...(node.style !== undefined ? { style: node.style } : {}),
      boreDiameter: structuredClone(node.boreDiameter),
      ...(node.span !== undefined ? { span: structuredClone(node.span) } : {}),
      ...(node.flangeDiameter !== undefined ? { flangeDiameter: structuredClone(node.flangeDiameter) } : {}),
      ...(node.flangeDepth !== undefined ? { flangeDepth: structuredClone(node.flangeDepth) } : {}),
      ...(node.collarHeight !== undefined ? { collarHeight: structuredClone(node.collarHeight) } : {}),
      ...(node.collarWall !== undefined ? { collarWall: structuredClone(node.collarWall) } : {}),
      ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'cell-grid': return {
      ...at, kind: 'cell-grid', target: ref(node.parent), face: node.face,
      mode: node.mode,
      cellShape: node.cellShape,
      ...(node.cellSketch !== undefined ? { cellSketch: id(node.cellSketch) } : {}),
      ...(node.pitch !== undefined ? { pitch: structuredClone(node.pitch) } : {}),
      ...(node.pitchX !== undefined ? { pitchX: structuredClone(node.pitchX) } : {}),
      ...(node.pitchY !== undefined ? { pitchY: structuredClone(node.pitchY) } : {}),
      ...(node.cellSize !== undefined ? { cellSize: structuredClone(node.cellSize) } : {}),
      ...(node.wallWidth !== undefined ? { wallWidth: structuredClone(node.wallWidth) } : {}),
      ...(node.ribWidth !== undefined ? { ribWidth: structuredClone(node.ribWidth) } : {}),
      ...(node.web !== undefined ? { web: structuredClone(node.web) } : {}),
      ...(node.stagger !== undefined ? { stagger: node.stagger } : {}),
      ...(node.cellAngle !== undefined ? { cellAngle: node.cellAngle } : {}),
      ...(node.flip !== undefined ? { flip: node.flip } : {}),
      ...(node.cellOrigin !== undefined ? { cellOrigin: structuredClone(node.cellOrigin) } : {}),
      ...(node.clip !== undefined ? { clip: node.clip } : {}),
      ...(node.minClippedAreaRatio !== undefined ? { minClippedAreaRatio: node.minClippedAreaRatio } : {}),
      ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
      ...(node.through !== undefined ? { through: node.through } : {}),
      ...(node.draft !== undefined ? { draft: node.draft } : {}),
      ...(node.margin !== undefined ? { margin: structuredClone(node.margin) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
      ...(node.boundary !== undefined ? { boundary: node.boundary } : {}),
      ...(node.center !== undefined ? { center: structuredClone(node.center) } : {}),
      ...(node.width !== undefined ? { width: structuredClone(node.width) } : {}),
      ...(node.height !== undefined ? { height: structuredClone(node.height) } : {}),
      ...(node.maxCells !== undefined ? { maxCells: node.maxCells } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'blind-drill-hole': {
      const problem = blindDrillHoleFieldsProblem(node);
      if (problem) throw refusal('VALUE', problem);
      return { ...at, kind: 'blind-drill-hole', target: ref(node.parent), center: node.center, radius: node.radius, depth: node.depth, face: node.face, ...(node.pointAngle !== undefined && node.pointAngle !== 118 ? { pointAngle: node.pointAngle } : {}) };
    }
    case 'hole': return {
      ...at,
      kind: 'hole',
      target: ref(node.parent),
      center: node.center,
      radius: node.radius,
      ...(node.axis ? { axis: node.axis } : {}),
      ...(node.side ? { side: node.side } : {}),
      ...(node.depth === undefined ? {} : { depth: node.depth }),
      ...(node.counterbore ? { counterbore: structuredClone(node.counterbore) } : {}),
      ...(node.countersink ? { countersink: node.countersink } : {}),
      ...(node.countersinkAngle !== undefined ? { countersinkAngle: node.countersinkAngle } : {}),
      ...(node.face ? { face: node.face } : {}),
      ...(node.planeRef !== undefined ? { planeRef: id(node.planeRef) } : node.plane ? { plane: node.plane } : {}),
      ...(node.fromObject ? { fromObject: lowerTerminationBoundary(node.fromObject, 'hole.fromObject') } : {}),
      ...(node.to !== undefined ? { to: node.to === 'through' ? 'through' : lowerTerminationBoundary(node.to, 'hole.to') } : {}),
      ...(node.far !== undefined ? { far: structuredClone(node.far) } : {}),
    } as CadPartFeature;
    case 'translate': return { ...at, kind: 'translate', target: ref(node.parent), offset: node.offset };
    case 'rotate': return { ...at, kind: 'rotate', target: ref(node.parent), axis: node.axis, angle: node.angle, ...(node.pivot ? { pivot: node.pivot } : {}) };
    case 'mirror': {
      const problem = mirrorReplacementProblem(node);
      if (problem) throw refusal('SHEET_VALUE', problem);
      return { ...at, kind: 'mirror', target: ref(node.parent), plane: node.plane, keep: node.keep ?? true };
    }
    case 'scale': return { ...at, kind: 'scale', target: ref(node.parent), factor: node.factor,
      ...(node.scaleX !== undefined ? { scaleX: node.scaleX } : {}),
      ...(node.scaleY !== undefined ? { scaleY: node.scaleY } : {}),
      ...(node.scaleZ !== undefined ? { scaleZ: node.scaleZ } : {}),
      ...(node.pivot ? { pivot: node.pivot } : {}) };
    case 'linear-pattern': return { ...at, kind: 'linear-pattern', target: ref(node.parent), axis: node.axis, spacing: node.spacing, count: node.count, ...(node.result !== undefined ? { result: node.result } : {}) };
    case 'linear-span-pattern': {
      const result = linearSpanPatternInput(node, index);
      if ('code' in result) throw coded(result.code, result.message);
      return { ...at, kind: 'linear-pattern', target: ref(node.parent), axis: node.axis, spacing: result.spacing, count: node.count };
    }
    case 'linear-feature-pattern': return { ...at, kind: 'linear-feature-pattern', target: ref(node.parent),
      ...(node.source ? { source: ref(node.source) } : {}), axis: node.axis, spacing: node.spacing, count: node.count };
    case 'fill-feature-pattern': return { ...at, kind: 'fill-feature-pattern', target: ref(node.parent),
      ...(node.source ? { source: ref(node.source) } : {}), region: node.region, anchor: node.anchor, spacing: node.spacing, count: node.count, spacing2: node.spacing2, count2: node.count2 };
    case 'curve-feature-pattern': return { ...at, kind: 'curve-feature-pattern', target: ref(node.parent),
      ...(node.source ? { source: ref(node.source) } : {}), path: resolveCurveFeaturePatternPath(curvePathDoc, node.path), spacing: node.spacing, count: node.count };
    case 'curve-body-pattern': {
      const guide = resolveCurveBodyPatternGuide(curvePathDoc, current, node.path, ref, params);
      return {
        ...at,
        kind: 'curve-body-pattern',
        target: ref(node.parent),
        ...(guide.path !== undefined ? { path: guide.path } : {}),
        ...(guide.edgeRef !== undefined ? { edgeRef: guide.edgeRef } : {}),
        ...(guide.referenceNormal !== undefined ? { referenceNormal: guide.referenceNormal } : {}),
        spacingMode: node.spacingMode,
        ...(node.count !== undefined ? { count: node.count } : {}),
        ...(node.spacing !== undefined ? { spacing: node.spacing } : {}),
        ...(node.ratios !== undefined ? { ratios: [...node.ratios] } : {}),
        ...(node.startOffset !== undefined ? { startOffset: node.startOffset } : {}),
        ...(node.endOffset !== undefined ? { endOffset: node.endOffset } : {}),
        orientation: node.orientation,
        ...(node.bankDeg !== undefined ? { bank: node.bankDeg } : {}),
        ...(node.anchor !== undefined ? { anchor: node.anchor } : {}),
        ...(node.result !== undefined ? { result: node.result } : {}),
      };
    }
    case 'rectangular-feature-pattern': return { ...at, kind: 'rectangular-feature-pattern', target: ref(node.parent),
      ...(node.source ? { source: ref(node.source) } : {}), axis: node.axis, spacing: node.spacing, count: node.count, axis2: node.axis2, spacing2: node.spacing2, count2: node.count2 };
    case 'circular-pattern': return { ...at, kind: 'circular-pattern', target: ref(node.parent), axis: node.axis, angle: node.angle, count: node.count, ...(node.pivot ? { pivot: node.pivot } : {}) };
    case 'split': return { ...at, kind: 'split', target: ref(node.parent), ...(node.normal ? { normal: node.normal } : { axis: node.axis }), at: node.at, ...(node.outputSide ? { outputSide: node.outputSide } : {}) };
    case 'carve-views': return {
      ...at,
      kind: 'carve-views',
      views: node.views.map(id),
      ...(node.autoAlignCenters ? { autoAlignCenters: true } : {}),
      ...(node.extrusionMarginMM !== undefined ? { extrusionMarginMM: node.extrusionMarginMM } : {}),
      ...(node.softFilletRadius !== undefined ? { softFilletRadius: node.softFilletRadius } : {}),
    };
    case 'separate': return { ...at, kind: 'separate', target: ref(node.parent) };
    case 'decimate': return { ...at, kind: 'decimate', target: ref(node.parent), ...(node.ratio !== undefined ? { ratio: node.ratio } : {}), ...(node.triangles !== undefined ? { triangles: node.triangles } : {}), ...(node.maxError !== undefined ? { maxError: node.maxError } : {}), ...(node.featureAngle !== undefined ? { featureAngle: node.featureAngle } : {}) };
    case 'convert-mesh-to-cad': return {
      ...at,
      kind: 'convert-mesh-to-cad',
      target: ref(node.parent),
      ...(node.planarAngle !== undefined ? { planarAngle: node.planarAngle } : {}),
      ...(node.smoothAngle !== undefined ? { smoothAngle: node.smoothAngle } : {}),
      ...(node.residualTolerance !== undefined ? { residualTolerance: node.residualTolerance } : {}),
      ...(node.keepUnrecognizedFacets !== undefined ? { keepUnrecognizedFacets: node.keepUnrecognizedFacets } : {}),
    };
    case 'fit-mesh-section': return {
      ...at,
      kind: 'fit-mesh-section',
      target: ref(node.target),
      ...(node.planeRef !== undefined ? { planeRef: id(node.planeRef) } : node.plane !== undefined ? { plane: node.plane } : {}),
      ...(node.offset !== undefined ? { offset: node.offset } : {}),
      ...(node.lineTolerance !== undefined ? { lineTolerance: node.lineTolerance } : {}),
      ...(node.arcTolerance !== undefined ? { arcTolerance: node.arcTolerance } : {}),
      ...(node.minCircleVertices !== undefined ? { minCircleVertices: node.minCircleVertices } : {}),
    };
    case 'sweep': return {
      ...at,
      kind: 'sweep',
      sketch: id(node.sketch),
      path: node.path.map(st => st.kind === 'straight'
        ? { kind: 'straight' as const, length: st.length }
        : { kind: 'bend' as const, radius: st.radius, angle: st.angle, toward: st.toward }),
    };
    case 'sweep-curve': return { ...at, kind: 'sweep-curve', sketch: id(node.sketch),
      ...(node.pathNode !== undefined
        ? { pathCurve: node.pathPiece !== undefined ? `${id(node.pathNode)}/${node.pathPiece}` : id(node.pathNode) }
        : { path: node.path }),
      ...(node.guide !== undefined ? { guide: node.guide?.path ?? node.guide } : {}),
      ...(node.sectionLaw !== undefined ? { sectionLaw: node.sectionLaw } : {}),
      ...(node.frameLaw !== undefined ? { frameLaw: node.frameLaw } : {}),
      ...(node.mode !== undefined ? { mode: node.mode } : {}) };
    case 'project-curve': return { ...at, kind: 'project-curve', target: ref(node.parent), faces: [...node.faces],
      ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
      ...(node.curves !== undefined ? { curves: structuredClone(node.curves) } : {}),
      mode: node.mode,
      ...(node.direction !== undefined ? { direction: [...node.direction] } : {}),
      ...(node.trimToFace !== undefined ? { trimToFace: node.trimToFace } : {}),
      ...expectOf(node, node.faces) };
    case 'surface-emboss': {
      if (node.text !== undefined) {
        throw refusal('BAD_REFERENCE', 'Surface emboss: a text surface-emboss requires complete feature expansion.', { source: 'surface-emboss' });
      }
      return {
        ...at,
        kind: 'surface-emboss',
        target: ref(node.parent),
        faces: [...node.faces],
        ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
        ...(node.sketches?.length ? { sketches: node.sketches.map(id) } : {}),
        mode: node.mode,
        ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
        ...(node.projection !== undefined ? { projection: node.projection } : {}),
        ...(node.direction !== undefined ? { direction: [...node.direction] as [number, number, number] } : {}),
        ...(node.tolerance !== undefined ? { tolerance: node.tolerance } : {}),
        ...(node.tangentChain ? { tangentChain: true } : {}),
        ...(node.offsetX !== undefined && node.offsetX !== 0 ? { offsetX: node.offsetX } : {}),
        ...(node.offsetY !== undefined && node.offsetY !== 0 ? { offsetY: node.offsetY } : {}),
        ...(node.rotationDeg !== undefined && node.rotationDeg !== 0 ? { rotation: node.rotationDeg } : {}),
        ...expectOf(node, node.faces),
      };
    }
    case 'loft': {
      const guidedOrFramed = Object.hasOwn(node, 'guide') || Object.hasOwn(node, 'guides') || node.sections.some(s => Object.hasOwn(s, 'frame'));
      return { ...at, kind: 'loft',
        // Preserve authored values for guided and framed kernel admission.
        sections: node.sections.map(s => ({ ...structuredClone(s), sketch: id(s.sketch) })),
        ...(guidedOrFramed ? (Object.hasOwn(node, 'smooth') ? { smooth: structuredClone(node.smooth) } : {}) : (node.smooth ? { smooth: true } : {})),
        ...(Object.hasOwn(node, 'guide') ? { guide: structuredClone(node.guide) } : {}),
        ...(Object.hasOwn(node, 'guides') ? { guides: structuredClone(node.guides) } : {}),
      };
    }
    case 'import': return { ...at, kind: 'import', step: node.step, ...((node.solids ?? 1) > 1 ? { each: true } : {}) };
    case 'base-feature': return { ...at, kind: 'base-feature', ...(node.name ? { name: node.name } : {}), brep: node.brep, ...(node.units ? { units: node.units } : {}) };
    case 'mesh': return { ...at, kind: 'mesh', ...meshArrays(node.repair ? { blob: node.repair.result } : node), ...(node.repair ? repaired(node.repair) : {}), ...(node.representation ? { representation: node.representation } : {}), ...((node.pieces ?? 1) > 1 ? { each: true } : {}) };
    case 'thread': return { ...at, kind: 'thread', diameter: node.diameter, pitch: node.pitch, center: node.center, seat: node.seat, ...(node.length !== undefined ? { length: node.length } : {}), ...(node.hex ? { hex: node.hex } : {}), ...(node.form ? { form: node.form } : {}), ...(node.flankAngle !== undefined ? { flankAngle: node.flankAngle } : {}), ...(node.toleranceClass !== undefined ? { toleranceClass: node.toleranceClass } : {}), ...(node.startOffset !== undefined ? { startOffset: node.startOffset } : {}) };
    case 'shell-corner': {
      const problem = shellCornerNodeProblem(node);
      if (problem) throw refusal('VALUE', problem);
      return { ...at, kind: 'shell', target: ref(node.parent), thickness: node.thickness, open: node.open,
        join: node.join,
        ...(node.floorThickness === undefined ? {} : { floorThickness: node.floorThickness }),
        ...(node.ceilingThickness === undefined ? {} : { ceilingThickness: node.ceilingThickness }), ...expectOf(node, node.open) };
    }
    case 'shell': return { ...at, kind: 'shell', target: ref(node.parent), thickness: node.thickness, open: node.open,
      ...(node.join === undefined ? {} : { join: node.join }),
      ...(node.floorThickness === undefined ? {} : { floorThickness: node.floorThickness }),
      ...(node.ceilingThickness === undefined ? {} : { ceilingThickness: node.ceilingThickness }), ...expectOf(node, node.open) };
    case 'shell-walls': {
      const problem = shellWallFieldsProblem(node);
      if (problem) throw refusal('VALUE', problem);
      if ('version' in node && node.version === 2) {
        return {
          ...at,
          kind: 'shell-walls',
          target: ref(node.parent),
          open: [...node.open],
          walls: { ...node.walls },
          ...(node.join === undefined ? {} : { join: node.join }),
          ...expectOf(node, [...node.open, ...Object.keys(node.walls)]),
        };
      }
      return { ...at, kind: 'shell-walls', target: ref(node.parent), opening: node.opening, walls: node.walls,
        ...(node.secondOpening === undefined ? {} : { secondOpening: node.secondOpening }),
        ...(node.thirdOpening === undefined ? {} : { thirdOpening: node.thirdOpening }),
        ...(node.fourthOpening === undefined ? {} : { fourthOpening: node.fourthOpening }),
        ...expectOf(node, [...[node.opening, node.secondOpening, node.thirdOpening, node.fourthOpening].filter((name): name is string => typeof name === 'string'),
          ...Object.keys(node.walls)]) };
    }
    case 'chamfer': return {
      ...at, kind: 'chamfer', target: ref(node.parent), edges: node.edges, distance: node.distance,
      ...(node.distance2 !== undefined ? { distance2: node.distance2 } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.flip ? { flip: true } : {}),
      ...(node.overflow ? { overflow: node.overflow } : {}),
      ...expectOf(node, node.edges),
    };
    case 'sheet-base': return { ...at, kind: 'sheet-base', sketch: id(node.sketch), thickness: node.thickness, bendRadius: node.bendRadius, ...sheetK(node), ...(node.reverse ? { reverse: true } : {}) };
    case 'sheet-corner-relief': return { ...at, kind: 'sheet-corner-relief', target: ref(node.parent), corner: node.edges[0], shape: node.shape, size: node.size };
    case 'sheet-flange': {
      const angle = node.angle ?? node.angleDegrees;
      return {
        ...at,
        kind: 'sheet-flange',
        target: ref(node.parent),
        edge: node.edges[0],
        length: node.length,
        ...(angle !== undefined ? { angle } : {}),
        ...(node.bendRadius !== undefined ? { bendRadius: node.bendRadius } : {}),
        ...(node.measure ? { measure: node.measure } : {}),
        ...(node.position ? { position: node.position } : {}),
        ...(node.offsets ? { offsets: node.offsets } : {}),
        ...(node.relief ? { relief: node.relief } : {}),
        ...(node.cornerOverlap !== undefined ? { cornerOverlap: node.cornerOverlap } : {}),
        ...(node.cornerGap !== undefined ? { cornerGap: node.cornerGap } : {}),
        ...(node.gap !== undefined ? { gap: node.gap } : {}),
        ...(node.overlapRatio !== undefined ? { overlapRatio: node.overlapRatio } : {}),
        ...(node.flip ? { flip: true } : {}),
      };
    }
    case 'sheet-hem': return {
      ...at,
      kind: 'sheet-hem',
      target: ref(node.parent),
      edge: node.edges[0],
      ...(node.hemType ? { hemType: node.hemType } : {}),
      ...(node.length !== undefined ? { length: node.length } : {}),
      ...(node.gap !== undefined ? { gap: node.gap } : {}),
      ...(node.radius !== undefined ? { radius: node.radius } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.offsets ? { offsets: node.offsets } : {}),
      ...(node.flip ? { flip: true } : {}),
    };
    case 'sheet-jog': return {
      ...at,
      kind: 'sheet-jog',
      target: ref(node.parent),
      edge: node.edges[0],
      ...(node.offset !== undefined ? { offset: node.offset } : {}),
      ...(node.length !== undefined ? { length: node.length } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.bendRadius !== undefined ? { bendRadius: node.bendRadius } : {}),
      ...(node.offsets ? { offsets: node.offsets } : {}),
      ...(node.flip ? { flip: true } : {}),
    };
    case 'sheet-bend': return {
      ...at,
      kind: 'sheet-bend',
      target: ref(node.parent),
      edge: node.edges[0],
      ...(node.distance !== undefined ? { distance: node.distance } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.bendRadius !== undefined ? { bendRadius: node.bendRadius } : {}),
      ...(node.offsets ? { offsets: node.offsets } : {}),
      ...(node.flip ? { flip: true } : {}),
    };
    case 'sheet-path-flange': {
      const angle = node.angle ?? node.angleDegrees;
      return {
        ...at,
        kind: 'sheet-path-flange',
        ...(node.parent ? { target: ref(node.parent) } : {}),
        ...(node.edges ? { edges: [...node.edges] } : {}),
        ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
        ...(node.segments ? { segments: structuredClone(node.segments) } : {}),
        ...(node.path ? { path: structuredClone(node.path) } : {}),
        ...(node.closed !== undefined ? { closed: node.closed } : {}),
        ...(node.plane ? { plane: structuredClone(node.plane) } : {}),
        ...(node.side ? { side: node.side } : {}),
        ...(node.direction ? { direction: node.direction } : {}),
        ...(node.width !== undefined ? { width: node.width } : {}),
        ...(node.height !== undefined ? { height: node.height } : {}),
        ...(node.length !== undefined ? { length: node.length } : {}),
        ...(angle !== undefined ? { angle } : {}),
        ...(node.thickness !== undefined ? { thickness: node.thickness } : {}),
        ...(node.bendRadius !== undefined ? { bendRadius: node.bendRadius } : {}),
        ...(node.kFactor !== undefined ? { kFactor: node.kFactor } : {}),
        ...(node.bendTable !== undefined ? { bendTable: structuredClone(node.bendTable) } : {}),
        ...(node.measure ? { measure: node.measure } : {}),
        ...(node.position ? { position: node.position } : {}),
      };
    }
    case 'sheet-bead': return {
      ...at,
      kind: 'sheet-bead',
      target: ref(node.parent),
      face: node.face,
      ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
      ...(node.segments ? { segments: structuredClone(node.segments) } : {}),
      ...(node.path ? { path: structuredClone(node.path) } : {}),
      ...(node.closed !== undefined ? { closed: node.closed } : {}),
      width: node.width,
      depth: node.depth,
      ...(node.draftAngle !== undefined ? { draftAngle: node.draftAngle } : {}),
      ...(node.filletRadius !== undefined ? { filletRadius: node.filletRadius } : {}),
      ...(node.endCondition ? { endCondition: node.endCondition } : {}),
      ...(node.direction ? { direction: node.direction } : {}),
    };
    case 'sheet-louver': return {
      ...at,
      kind: 'sheet-louver',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      length: node.length,
      width: node.width,
      height: node.height,
      ...(node.count !== undefined ? { count: node.count } : {}),
      ...(node.spacing !== undefined ? { spacing: node.spacing } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.direction ? { direction: node.direction } : {}),
    };
    case 'sheet-extruded-hole': return {
      ...at,
      kind: 'sheet-extruded-hole',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      innerDiameter: node.innerDiameter,
      height: node.height,
      ...(node.wallThickness !== undefined ? { wallThickness: node.wallThickness } : {}),
      ...(node.flare !== undefined ? { flare: node.flare } : {}),
      ...(node.count !== undefined ? { count: node.count } : {}),
      ...(node.spacing !== undefined ? { spacing: node.spacing } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.direction ? { direction: node.direction } : {}),
    };
    case 'sheet-bridge-lance': return {
      ...at,
      kind: 'sheet-bridge-lance',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      length: node.length,
      width: node.width,
      height: node.height,
      ...(node.legAngle !== undefined ? { legAngle: node.legAngle } : {}),
      ...(node.count !== undefined ? { count: node.count } : {}),
      ...(node.spacing !== undefined ? { spacing: node.spacing } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.direction ? { direction: node.direction } : {}),
    };
    case 'sheet-knockout': return {
      ...at,
      kind: 'sheet-knockout',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      diameter: structuredClone(node.diameter),
      ...(node.outerDiameter !== undefined ? { outerDiameter: structuredClone(node.outerDiameter) } : {}),
      ...(node.kerfWidth !== undefined ? { kerfWidth: structuredClone(node.kerfWidth) } : {}),
      ...(node.tabCount !== undefined ? { tabCount: node.tabCount } : {}),
      ...(node.tabWidth !== undefined ? { tabWidth: structuredClone(node.tabWidth) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
    };
    case 'sheet-card-guide': return {
      ...at,
      kind: 'sheet-card-guide',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      ...(node.style !== undefined ? { style: node.style } : {}),
      length: structuredClone(node.length),
      slotWidth: structuredClone(node.slotWidth),
      railHeight: structuredClone(node.railHeight),
      ...(node.railWidth !== undefined ? { railWidth: structuredClone(node.railWidth) } : {}),
      ...(node.leadIn !== undefined ? { leadIn: structuredClone(node.leadIn) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
    };
    case 'sheet-half-shear': return {
      ...at,
      kind: 'sheet-half-shear',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      ...(node.shape !== undefined ? { shape: node.shape } : {}),
      diameter: structuredClone(node.diameter),
      ...(node.slotLength !== undefined ? { slotLength: structuredClone(node.slotLength) } : {}),
      depth: structuredClone(node.depth),
      ...(node.chamfer !== undefined ? { chamfer: structuredClone(node.chamfer) } : {}),
      ...(node.recess !== undefined ? { recess: node.recess } : {}),
      ...(node.direction !== undefined ? { direction: node.direction } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
    };
    case 'sheet-lance-tab': return {
      ...at,
      kind: 'sheet-lance-tab',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      length: structuredClone(node.length),
      width: structuredClone(node.width),
      ...(node.bendAngle !== undefined ? { bendAngle: node.bendAngle } : {}),
      ...(node.holeDiameter !== undefined ? { holeDiameter: structuredClone(node.holeDiameter) } : {}),
      ...(node.direction !== undefined ? { direction: node.direction } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
    };
    case 'sheet-flat-cut': {
      const center = structuredClone(node.center);
      const cut = node.shape === 'rectangle'
        ? {
            kind: 'rectangle' as const,
            center,
            width: structuredClone(node.width ?? 12),
            height: structuredClone(node.height ?? 8),
            ...(node.angleDeg !== undefined ? { angleDeg: node.angleDeg } : {}),
          }
        : node.shape === 'slot'
          ? {
              kind: 'slot' as const,
              center,
              length: structuredClone(node.length ?? 16),
              width: structuredClone(node.width ?? 8),
              ...(node.angleDeg !== undefined ? { angleDeg: node.angleDeg } : {}),
            }
          : {
              kind: 'circle' as const,
              center,
              radius: node.diameter === undefined
                ? 5
                : typeof node.diameter === 'number'
                  ? node.diameter / 2
                  : 'expr' in node.diameter
                    ? { expr: `(${node.diameter.expr}) / 2` }
                    : {
                        parameter: node.diameter.parameter,
                        scale: (node.diameter.scale ?? 1) / 2,
                        ...(node.diameter.offset !== undefined ? { offset: node.diameter.offset / 2 } : {}),
                      },
            };
      return {
        ...at,
        kind: 'sheet-flat-cut',
        target: ref(node.parent),
        cut,
        ...(node.fixedFace ? { fixedFace: node.fixedFace } : {}),
      };
    }
    case 'sheet-dimple': return {
      ...at,
      kind: 'sheet-dimple',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      ...(node.shape ? { shape: node.shape } : {}),
      size: node.size,
      ...(node.length !== undefined ? { length: node.length } : {}),
      depth: node.depth,
      ...(node.draftAngle !== undefined ? { draftAngle: node.draftAngle } : {}),
      ...(node.holeDiameter !== undefined ? { holeDiameter: node.holeDiameter } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.direction ? { direction: node.direction } : {}),
    };
    case 'sheet-convert': return {
      ...at,
      kind: 'sheet-convert',
      target: ref(node.parent),
      face: node.face,
      ...(node.thickness !== undefined ? { thickness: node.thickness } : {}),
      bendRadius: node.bendRadius,
      ...(node.bendTable ? { bendTable: structuredClone(node.bendTable) } : { kFactor: node.kFactor ?? 0.5 }),
    };
    case 'sheet-gusset': return {
      ...at,
      kind: 'sheet-gusset',
      target: ref(node.parent),
      face: node.face,
      width: node.width,
      leg1: node.leg1,
      ...(node.leg2 !== undefined ? { leg2: node.leg2 } : {}),
      ...(node.profile ? { profile: node.profile } : {}),
      ...(node.stamped !== undefined ? { stamped: node.stamped } : {}),
      ...(node.count !== undefined ? { count: node.count } : {}),
      ...(node.spacing !== undefined ? { spacing: node.spacing } : {}),
      ...(node.offset !== undefined ? { offset: node.offset } : {}),
    };
    case 'sheet-lofted-flange': return {
      ...at,
      kind: 'sheet-lofted-flange',
      sketchA: id(node.sketchA),
      sketchB: id(node.sketchB),
      thickness: node.thickness,
      bendRadius: node.bendRadius,
      ...(node.bendTable ? { bendTable: structuredClone(node.bendTable) } : { kFactor: node.kFactor ?? 0.5 }),
      ...(node.forming ? { forming: node.forming } : {}),
      ...(node.facetsPerQuarter !== undefined ? { facetsPerQuarter: node.facetsPerQuarter } : {}),
      ...(node.side ? { side: node.side } : {}),
      ...(node.seamGap !== undefined ? { seamGap: node.seamGap } : {}),
    };
    case 'sheet-perforate': {
      const angle = node.angle ?? node.angleDegrees;
      return {
        ...at,
        kind: 'sheet-perforate',
        target: ref(node.parent),
        face: node.face,
        ...(node.boundarySketch !== undefined ? { boundarySketch: id(node.boundarySketch) } : {}),
        ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
        ...(node.profiles ? { profiles: structuredClone(node.profiles) } : {}),
        ...(node.plane ? { plane: structuredClone(node.plane) } : {}),
        pattern: node.pattern,
        holeSize: node.holeSize,
        ...(node.slotLength !== undefined ? { slotLength: node.slotLength } : {}),
        pitch: node.pitch,
        ...(node.pitchY !== undefined ? { pitchY: node.pitchY } : {}),
        ...(node.margin !== undefined ? { margin: node.margin } : {}),
        ...(node.bendMargin !== undefined ? { bendMargin: node.bendMargin } : {}),
        ...(angle !== undefined ? { angle } : {}),
      };
    }
    case 'tab-and-slot': return { ...at, kind: 'tab-and-slot', plateA: ref(node.plateA), edge: node.edges[0], plateB: ref(node.plateB), face: node.faces[0], length: node.length, height: node.height, ...(node.count !== undefined ? { count: node.count } : {}), ...(node.pitch !== undefined ? { pitch: node.pitch } : {}), ...(node.edgeOffset !== undefined ? { edgeOffset: node.edgeOffset } : {}), ...(node.clearance !== undefined ? { clearance: node.clearance } : {}), ...(node.through !== undefined ? { through: node.through } : {}), ...(node.slotDepth !== undefined ? { slotDepth: node.slotDepth } : {}) };
    case 'finger-joint': return { ...at, kind: 'finger-joint', plateA: ref(node.plateA), plateB: ref(node.plateB), ...(node.fingerCount !== undefined ? { fingerCount: node.fingerCount } : {}), ...(node.fingerWidth !== undefined ? { fingerWidth: node.fingerWidth } : {}), ...(node.clearance !== undefined ? { clearance: node.clearance } : {}), ...(node.startWithTab !== undefined ? { startWithTab: node.startWithTab } : {}) };
    case 'dogbone': return { ...at, kind: 'dogbone', target: ref(node.parent), ...(node.edges?.length ? { edges: [...node.edges] } : {}), ...(node.faces?.length ? { faces: [...node.faces] } : {}), bitDiameter: node.bitDiameter, ...(node.style ? { style: node.style } : {}), ...(node.flip !== undefined ? { flip: node.flip } : {}) };
    case 'frame': {
      const follows = node.follows, followed = follows && !('part' in follows) && 'sketch' in follows ? current[follows.sketch] : undefined;
      if (followed?.kind === 'sketch' && followed.association !== undefined) throw associationError('frames following linked sketches are not supported.');
      const g = frameGeometry(current, node, params, partsNow); if ('code' in g) throw refusal(g.code, g.error);
      return { ...at, kind: 'frame', points: g.points, segments: g.segments, ...(node.bends !== undefined ? { bends: node.bends } : {}), section: kernelSection(node.section, id),
      ...(node.anchor ? { anchor: node.anchor } : {}), ...(node.offset ? { offset: node.offset } : {}), ...(node.roll ? { roll: node.roll } : {}), ...(node.mirror ? { mirror: true } : {}), ...(node.up ? { up: node.up } : {}),
      ...(node.overrides?.length ? { overrides: node.overrides.map(kernelOverride) } : {}), ...(node.corners ? { corners: node.corners } : {}), ...(node.trims?.length ? { trims: node.trims.map(t => 'body' in t ? { member: t.member, end: t.end, body: ref(t.body) } : t) } : {}) }; }
    case 'frame-member': return { ...at, kind: 'frame-member', section: kernelSection(node.section, id), start: node.start, end: node.end,
      ...(node.anchor ? { anchor: node.anchor } : {}), ...(node.offset ? { offset: node.offset } : {}), ...(node.roll ? { roll: node.roll } : {}), ...(node.up ? { up: node.up } : {}) };
    case 'sheet-contour': return { ...at, kind: 'sheet-contour', path: node.path, ...(node.plane ? { plane: node.plane } : {}), side: node.side, width: node.width, thickness: node.thickness, bendRadius: node.bendRadius, ...sheetK(node) };
    case 'thicken': {
      if (node.parent) return { ...at, kind: 'thicken', target: ref(node.parent), thickness: node.thickness, ...(node.side ? { side: node.side } : {}) };
      if (!node.surface) throw refusal('VALUE', 'Thicken requires a target sheet body or NURBS surface.');
      return { ...at, kind: 'thicken', surface: node.surface, thickness: node.thickness, ...(node.side ? { side: node.side } : {}), ...(node.mode !== undefined ? { mode: node.mode } : {}) };
    }
    case 'subd': {
      let cage = node.cage;
      if (node.mirror) {
        const mirrored = mirrorCage(node.cage, node.mirror);
        let weightedCreases: { edge: [number, number]; sharpness: number }[] | undefined;
        if (node.cage.weightedCreases?.length) {
          const k = node.mirror === 'x' ? 0 : node.mirror === 'y' ? 1 : 2;
          const nv = Math.floor(node.cage.positions.length / 3);
          const copy = new Int32Array(nv);
          let next = nv;
          for (let v = 0; v < nv; v++) {
            if (Math.abs(node.cage.positions[3 * v + k]) <= 1e-9) copy[v] = v;
            else copy[v] = next++;
          }
          weightedCreases = [];
          for (const wc of node.cage.weightedCreases) {
            const [a, b] = wc.edge;
            weightedCreases.push({ edge: [a, b], sharpness: wc.sharpness });
            if (copy[a] !== a || copy[b] !== b) weightedCreases.push({ edge: [copy[a], copy[b]], sharpness: wc.sharpness });
          }
        }
        cage = {
          positions: [...mirrored.positions],
          faces: mirrored.faces.map(f => [...f]),
          ...(mirrored.creases?.length ? { creases: mirrored.creases.map(([a, b]) => [a, b] as [number, number]) } : {}),
          ...(weightedCreases?.length ? { weightedCreases } : {}),
        };
      }
      return {
        ...at,
        kind: 'subd',
        cage,
        ...(node.steps !== undefined ? { steps: node.steps } : {}),
      };
    }
    // (A library part's own feature: its output passed on under the node's id; its features come before it, featuresOf.)
    case 'library': {
      // (Placed: its output turned and moved, `<prefix>_placed`; added to a body: united with it, as one step.)
      const out = node.placement ? `${node.prefix}_placed` : node.outputs[0];
      return node.addTo ? { ...at, kind: node.cut ? 'difference' : 'union', target: ref(node.addTo), tool: out } : { ...at, kind: 'translate', target: out, offset: [0, 0, 0] };
    }
    case 'rack': {
      const own = node.mesh ? { mesh: { gear: id(node.mesh.gear), ...(node.mesh.direction !== undefined ? { direction: node.mesh.direction } : {}), ...(node.mesh.centerDistance !== undefined ? { centerDistance: node.mesh.centerDistance } : {}), ...(node.mesh.phase ? { phase: node.mesh.phase } : {}) } }
        : { origin: node.origin, ...(node.from ? { from: node.from } : {}), ...(node.angle ? { angle: node.angle } : {}) };
      // (Meshing: the module, helix angle and hand from the gear — the opposite hand; the kernel derives them.)
      return { ...at, kind: 'spur-rack', ...(node.mesh ? {} : { module: node.module }), teeth: node.teeth, faceWidth: node.faceWidth, height: node.height, generator: node.generator, ...own, ...(node.rootFillet !== undefined ? { rootFillet: node.rootFillet } : {}), ...(node.thicknessReduction !== undefined ? { thicknessReduction: node.thicknessReduction } : {}) };
    }
    case 'internal-gear': {
      // (R12b.2a, D132: an internal gear; a helical one's `module` the normal module.)
      const own = { center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}) };
      const modules = node.helixAngle ? { normalModule: node.module, helixAngle: node.helixAngle, hand: node.hand ?? 'right' } : { module: node.module };
      return { ...at, kind: 'internal-gear', ...modules, teeth: node.teeth, faceWidth: node.faceWidth, rim: node.rim, generator: node.generator, ...(node.cutter ? { cutter: node.cutter } : {}), ...own, ...(node.profileShift ? { profileShift: node.profileShift } : {}), ...(node.thicknessReduction !== undefined ? { thicknessReduction: node.thicknessReduction } : {}) };
    }
    case 'worm-wheel': {
      // (R12b.6, D137: the throated wheel; its worm by the worm's mesh.)
      return { ...at, kind: 'worm-wheel', worm: { axialModule: node.module, starts: node.starts, diameter: node.diameter, hand: node.hand }, teeth: node.teeth, faceWidth: node.faceWidth, generator: node.generator, center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}),
        ...(node.bore !== undefined ? { bore: node.bore } : {}), ...(node.thicknessReduction !== undefined ? { thicknessReduction: node.thicknessReduction } : {}) };
    }
    case 'oring-gland': {
      const row = oringRows.get(node.ring);
      if (!row) throw refusal('ORING_ROW_UNKNOWN', `a gland names the O-ring row "${node.ring}", which the document's O-ring rows do not hold (rows: ${[...oringRows.keys()].join(', ') || 'none'})`);
      const fit = node.sealClass || node.grooveClass ? { fit: { tables: fitTables, ...(node.sealClass ? { seal: node.sealClass } : {}), ...(node.grooveClass ? { groove: node.grooveClass } : {}) } } : {};
      return { ...at, kind: 'oring-gland', target: ref(node.parent), face: node.face, gland: node.gland, ring: { id: row.id, ...(row.dash ? { dash: row.dash } : {}), insideDiameter: row.insideDiameter, crossSection: row.crossSection, ...(row.source ? { source: row.source } : {}), ...(row.estimate ? { estimate: true } : {}) },
        groove: { diameter: node.diameter, width: node.width, ...(node.at !== undefined ? { at: node.at } : {}), ...(node.depth !== undefined ? { depth: node.depth } : {}), ...(node.center ? { center: node.center } : {}) }, ...(node.seal !== undefined ? { seal: node.seal } : {}), ...fit };
    }
    case 'oring': return { ...at, kind: 'oring', gland: id(node.gland) };
    case 'connector-opening': {
      // (R12c.7, D162: the connector row inline.)
      const row = connectorRows.get(node.row);
      if (!row) throw refusal('CONNECTOR_ROW_UNKNOWN', `an opening names the connector row "${node.row}", which the document's connector rows do not hold (rows: ${[...connectorRows.keys()].join(', ') || 'none'})`);
      return { ...at, kind: 'connector-opening', target: ref(node.parent), face: node.face, row, center: node.center, ...(node.rotation ? { rotation: node.rotation } : {}) };
    }
    case 'connector-body': return { ...at, kind: 'connector-body', opening: id(node.opening) };
    // (FRk1, D165: plates on a frame's members.)
    case 'gusset': return { ...at, kind: 'gusset', frame: id(node.frame), point: node.point, ...(node.members ? { members: node.members } : {}), ...(node.along !== undefined ? { along: node.along } : {}), legs: node.legs, thickness: node.thickness, ...(node.clip ? { clip: node.clip } : {}), ...(node.offset ? { offset: node.offset } : {}) };
    case 'end-cap': return { ...at, kind: 'end-cap', frame: id(node.frame), member: node.member, end: node.end, fit: node.fit, thickness: node.thickness };
    case 'frame-base-plate': return {
      ...at, kind: 'frame-base-plate', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      width: structuredClone(node.width),
      length: structuredClone(node.length),
      thickness: structuredClone(node.thickness),
      ...(node.cornerRadius !== undefined ? { cornerRadius: structuredClone(node.cornerRadius) } : {}),
      ...(node.boltPattern !== undefined ? { boltPattern: node.boltPattern } : {}),
      ...(node.boltHoleDiameter !== undefined ? { boltHoleDiameter: structuredClone(node.boltHoleDiameter) } : {}),
      ...(node.boltMargin !== undefined ? { boltMargin: structuredClone(node.boltMargin) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.join === true ? { join: true } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'frame-lug': return {
      ...at, kind: 'frame-lug', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      ...(node.style !== undefined ? { style: node.style } : {}),
      width: structuredClone(node.width),
      height: structuredClone(node.height),
      thickness: structuredClone(node.thickness),
      holeDiameter: structuredClone(node.holeDiameter),
      ...(node.clevisGap !== undefined ? { clevisGap: structuredClone(node.clevisGap) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.join === true ? { join: true } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'frame-clamp': return {
      ...at, kind: 'frame-clamp', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      ...(node.style !== undefined ? { style: node.style } : {}),
      tubeDiameter: structuredClone(node.tubeDiameter),
      bandWidth: structuredClone(node.bandWidth),
      thickness: structuredClone(node.thickness),
      earLength: structuredClone(node.earLength),
      ...(node.boltHoleDiameter !== undefined ? { boltHoleDiameter: structuredClone(node.boltHoleDiameter) } : {}),
      ...(node.standoff !== undefined ? { standoff: structuredClone(node.standoff) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.join === true ? { join: true } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'frame-splice': return {
      ...at, kind: 'frame-splice', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      length: structuredClone(node.length),
      width: structuredClone(node.width),
      thickness: structuredClone(node.thickness),
      ...(node.chamfer !== undefined ? { chamfer: structuredClone(node.chamfer) } : {}),
      boltDiameter: structuredClone(node.boltDiameter),
      ...(node.boltsPerSide !== undefined ? { boltsPerSide: node.boltsPerSide } : {}),
      ...(node.boltRows !== undefined ? { boltRows: node.boltRows } : {}),
      ...(node.seamSpan !== undefined ? { seamSpan: structuredClone(node.seamSpan) } : {}),
      ...(node.boltPitch !== undefined ? { boltPitch: structuredClone(node.boltPitch) } : {}),
      ...(node.rowGauge !== undefined ? { rowGauge: structuredClone(node.rowGauge) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.join === true ? { join: true } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'weld-bead': {
      const on = 'member' in node.on
        ? { member: node.on.member, end: node.on.end }
        : 'gusset' in node.on
          ? { gusset: id(node.on.gusset) }
          : { cap: id(node.on.cap) };
      return {
        ...at,
        kind: 'weld-bead',
        frame: id(node.frame),
        on,
        leg: structuredClone(node.leg),
        ...(node.inner !== undefined ? { inner: node.inner } : {}),
      };
    }
    case 'bearing': {
      // (A row the document does not hold is refused, typed — never a fallback.)
      const row = bearingRows.get(node.row);
      if (!row) throw refusal('BEARING_ROW_UNKNOWN', `a bearing names the row "${node.row}", which the document's bearing rows do not hold (rows: ${[...bearingRows.keys()].join(', ') || 'none'})`);
      const fit = node.shaftClass || node.housingClass ? { fit: { tables: fitTables, ...(node.shaftClass ? { shaft: node.shaftClass } : {}), ...(node.housingClass ? { housing: node.housingClass } : {}) } } : {};
      return { ...at, kind: 'bearing', row, shaft: id(node.shaft), step: node.step, against: node.against, ...(node.housing !== undefined ? { housing: id(node.housing) } : {}), ...fit };
    }
    case 'key': {
      // (O138: the key's width fit from the classes on its sides, its keyseat's and its hub keyway's — the user's tables.)
      const c = keyClasses(fitFaces, { key: id(index), shaft: id(node.shaft), keyseat: node.keyseat, ...(node.hub !== undefined ? { hub: id(node.hub) } : {}) });
      if (!c.key && (c.seat || c.hub)) throw refusal('FIT_FACE', `the ${c.seat ? `keyseat (${c.seat})` : `hub's keyway (${c.hub})`} carries a class but the key does not: give one of the key's sides a shaft's class (h9)`);
      const fit = c.key ? { fit: { tables: fitTables, key: c.key, ...(c.seat ? { seat: c.seat } : {}), ...(c.hub ? { hub: c.hub } : {}) } } : {};
      return { ...at, kind: 'key', shaft: id(node.shaft), keyseat: node.keyseat, height: node.height, ...(node.width !== undefined ? { width: node.width } : {}), ...(node.length !== undefined ? { length: node.length } : {}), ...(node.ends ? { ends: node.ends } : {}), ...(node.hub !== undefined ? { hub: id(node.hub) } : {}), ...fit };
    }
    case 'keyway': return { ...at, kind: 'keyway', target: ref(node.parent), face: node.face, width: node.width, depth: node.depth, ...(node.angle ? { angle: node.angle } : {}) };
    case 'retaining-ring': {
      // (O139: the user's row it names, checked by the kernel — never a fallback; none named: an estimate.)
      const r = node.row === undefined ? null : ringRows.get(node.row);
      if (node.row !== undefined && !r) throw refusal('RING_ROW_UNKNOWN', `a retaining ring names the row "${node.row}", which the document's ring rows do not hold (rows: ${[...ringRows.keys()].join(', ') || 'none'})`);
      const row = r ? { shaftDiameter: r.shaftDiameter, grooveDiameter: r.grooveDiameter, grooveWidth: r.grooveWidth, ...(r.source ? { source: r.source } : { estimate: true }) } : { estimate: true };
      return { ...at, kind: 'retaining-ring', shaft: id(node.shaft), groove: node.groove, thickness: node.thickness, outerDiameter: node.outerDiameter, row };
    }
    case 'pin': return { ...at, kind: 'pin', shaft: id(node.shaft), hole: node.hole, ...(node.diameter !== undefined ? { diameter: node.diameter } : {}), ...(node.length !== undefined ? { length: node.length } : {}), ...(node.fit ? { fit: true } : {}) };
    case 'shaft': {
      // (R12c.3a, D156: a shaft on its own axis.)
      return { ...at, kind: 'shaft', steps: node.steps.map(s => ({ diameter: s.diameter, length: s.length, ...(s.fillet ? { fillet: s.fillet } : {}), ...(s.undercut ? { undercut: s.undercut } : {}), ...(s.grooves?.length ? { grooves: s.grooves } : {}), ...(s.keyseats?.length ? { keyseats: s.keyseats } : {}) })),
        ...(node.chamfers ? { chamfers: node.chamfers } : {}), ...(node.holes?.length ? { holes: node.holes } : {}), center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}), generator: node.generator };
    }
    case 'sprocket': case 'pulley': case 'coupling': case 'belt': {
      // (R12c.6b, D161: the drive row inline; a belt's path from its wheels' pitch circles and centres.)
      const row = driveRows.get(node.row);
      if (!row) throw refusal('DRIVE_ROW_UNKNOWN', `a ${node.kind} names the drive row "${node.row}", which the document's drive rows do not hold (rows: ${[...driveRows.keys()].join(', ') || 'none'})`);
      if (node.kind === 'belt') return { ...at, ...beltFeature(node, row) } as unknown as CadPartFeature;
      const place = { center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}) };
      if (node.kind === 'coupling') return { ...at, kind: 'coupling', row, ...place, generator: node.generator };
      if (node.kind === 'sprocket') return { ...at, kind: 'sprocket', row, teeth: node.teeth, tip: node.tip, width: node.width, ...(node.seat ? { seat: node.seat } : {}), ...(node.bore ? { bore: node.bore } : {}), ...place, generator: node.generator };
      return { ...at, kind: 'pulley', row, ...(node.teeth !== undefined ? { teeth: node.teeth } : {}), ...(node.diameter !== undefined ? { diameter: node.diameter } : {}), ...(node.grooves !== undefined ? { grooves: node.grooves } : {}), ...(node.width !== undefined ? { width: node.width } : {}), ...(node.crown ? { crown: node.crown } : {}), ...(node.bore ? { bore: node.bore } : {}), ...place, generator: node.generator };
    }
    case 'pipe-flange': return {
      ...at,
      kind: 'pipe-flange',
      ...(node.style !== undefined ? { style: node.style } : {}),
      outerDiameter: structuredClone(node.outerDiameter),
      flangeThickness: structuredClone(node.flangeThickness),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      boltCircleDiameter: structuredClone(node.boltCircleDiameter),
      ...(node.boltCount !== undefined ? { boltCount: node.boltCount } : {}),
      boltHoleDiameter: structuredClone(node.boltHoleDiameter),
      ...(node.raisedFaceDiameter !== undefined ? { raisedFaceDiameter: structuredClone(node.raisedFaceDiameter) } : {}),
      ...(node.raisedFaceHeight !== undefined ? { raisedFaceHeight: structuredClone(node.raisedFaceHeight) } : {}),
      ...(node.hubDiameter !== undefined ? { hubDiameter: structuredClone(node.hubDiameter) } : {}),
      ...(node.hubHeight !== undefined ? { hubHeight: structuredClone(node.hubHeight) } : {}),
      ...(node.neckDiameter !== undefined ? { neckDiameter: structuredClone(node.neckDiameter) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'lobed-knob': return {
      ...at,
      kind: 'lobed-knob',
      outerDiameter: structuredClone(node.outerDiameter),
      gripHeight: structuredClone(node.gripHeight),
      ...(node.lobeCount !== undefined ? { lobeCount: node.lobeCount } : {}),
      ...(node.scallopRadius !== undefined ? { scallopRadius: structuredClone(node.scallopRadius) } : {}),
      ...(node.scallopDepth !== undefined ? { scallopDepth: structuredClone(node.scallopDepth) } : {}),
      ...(node.hubDiameter !== undefined ? { hubDiameter: structuredClone(node.hubDiameter) } : {}),
      ...(node.hubHeight !== undefined ? { hubHeight: structuredClone(node.hubHeight) } : {}),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.boreDepth !== undefined ? { boreDepth: structuredClone(node.boreDepth) } : {}),
      ...(node.pocketSide !== undefined ? { pocketSide: node.pocketSide } : {}),
      ...(node.hexAcrossFlats !== undefined ? { hexAcrossFlats: structuredClone(node.hexAcrossFlats) } : {}),
      ...(node.hexDepth !== undefined ? { hexDepth: structuredClone(node.hexDepth) } : {}),
      ...(node.topChamfer !== undefined ? { topChamfer: structuredClone(node.topChamfer) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'ratchet-wheel': return {
      ...at,
      kind: 'ratchet-wheel',
      outerDiameter: structuredClone(node.outerDiameter),
      ...(node.toothCount !== undefined ? { toothCount: node.toothCount } : {}),
      toothDepth: structuredClone(node.toothDepth),
      thickness: structuredClone(node.thickness),
      ...(node.tipLand !== undefined ? { tipLand: structuredClone(node.tipLand) } : {}),
      ...(node.rakeAngle !== undefined ? { rakeAngle: node.rakeAngle } : {}),
      ...(node.hand !== undefined ? { hand: node.hand } : {}),
      ...(node.hubDiameter !== undefined ? { hubDiameter: structuredClone(node.hubDiameter) } : {}),
      ...(node.hubHeight !== undefined ? { hubHeight: structuredClone(node.hubHeight) } : {}),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.keywayWidth !== undefined ? { keywayWidth: structuredClone(node.keywayWidth) } : {}),
      ...(node.keywayDepth !== undefined ? { keywayDepth: structuredClone(node.keywayDepth) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'geneva-wheel': return {
      ...at,
      kind: 'geneva-wheel',
      slotCount: node.slotCount,
      centerDistance: structuredClone(node.centerDistance),
      pinDiameter: structuredClone(node.pinDiameter),
      ...(node.slotClearance !== undefined ? { slotClearance: structuredClone(node.slotClearance) } : {}),
      thickness: structuredClone(node.thickness),
      ...(node.lockingRadius !== undefined ? { lockingRadius: structuredClone(node.lockingRadius) } : {}),
      ...(node.hubDiameter !== undefined ? { hubDiameter: structuredClone(node.hubDiameter) } : {}),
      ...(node.hubHeight !== undefined ? { hubHeight: structuredClone(node.hubHeight) } : {}),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.keywayWidth !== undefined ? { keywayWidth: structuredClone(node.keywayWidth) } : {}),
      ...(node.keywayDepth !== undefined ? { keywayDepth: structuredClone(node.keywayDepth) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'handwheel': return {
      ...at,
      kind: 'handwheel',
      outerDiameter: structuredClone(node.outerDiameter),
      ...(node.rimDiameter !== undefined ? { rimDiameter: structuredClone(node.rimDiameter) } : {}),
      ...(node.spokeCount !== undefined ? { spokeCount: node.spokeCount } : {}),
      ...(node.spokeWidth !== undefined ? { spokeWidth: structuredClone(node.spokeWidth) } : {}),
      ...(node.spokeThickness !== undefined ? { spokeThickness: structuredClone(node.spokeThickness) } : {}),
      ...(node.hubDiameter !== undefined ? { hubDiameter: structuredClone(node.hubDiameter) } : {}),
      ...(node.hubHeight !== undefined ? { hubHeight: structuredClone(node.hubHeight) } : {}),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.keywayWidth !== undefined ? { keywayWidth: structuredClone(node.keywayWidth) } : {}),
      ...(node.keywayDepth !== undefined ? { keywayDepth: structuredClone(node.keywayDepth) } : {}),
      ...(node.handleHeight !== undefined ? { handleHeight: structuredClone(node.handleHeight) } : {}),
      ...(node.handleDiameter !== undefined ? { handleDiameter: structuredClone(node.handleDiameter) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };    case 'eye-bolt': return {
      ...at,
      kind: 'eye-bolt',
      ...(node.style !== undefined ? { style: node.style } : {}),
      eyeInnerDiameter: structuredClone(node.eyeInnerDiameter),
      ringDiameter: structuredClone(node.ringDiameter),
      shoulderDiameter: structuredClone(node.shoulderDiameter),
      shoulderHeight: structuredClone(node.shoulderHeight),
      ...(node.shankDiameter !== undefined ? { shankDiameter: structuredClone(node.shankDiameter) } : {}),
      ...(node.shankLength !== undefined ? { shankLength: structuredClone(node.shankLength) } : {}),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.boreDepth !== undefined ? { boreDepth: structuredClone(node.boreDepth) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };    case 'shaft-collar': return {
      ...at,
      kind: 'shaft-collar',
      ...(node.style !== undefined ? { style: node.style } : {}),
      boreDiameter: structuredClone(node.boreDiameter),
      outerDiameter: structuredClone(node.outerDiameter),
      width: structuredClone(node.width),
      ...(node.chamfer !== undefined ? { chamfer: structuredClone(node.chamfer) } : {}),
      ...(node.screwDiameter !== undefined ? { screwDiameter: structuredClone(node.screwDiameter) } : {}),
      ...(node.screwCount !== undefined ? { screwCount: node.screwCount } : {}),
      ...(node.slitWidth !== undefined ? { slitWidth: structuredClone(node.slitWidth) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'bellcrank': return {
      ...at,
      kind: 'bellcrank',
      ...(node.armAngle !== undefined ? { armAngle: node.armAngle } : {}),
      arm1Length: structuredClone(node.arm1Length),
      arm2Length: structuredClone(node.arm2Length),
      thickness: structuredClone(node.thickness),
      ...(node.pivotOuterDiameter !== undefined ? { pivotOuterDiameter: structuredClone(node.pivotOuterDiameter) } : {}),
      ...(node.pivotBoreDiameter !== undefined ? { pivotBoreDiameter: structuredClone(node.pivotBoreDiameter) } : {}),
      ...(node.endOuterDiameter !== undefined ? { endOuterDiameter: structuredClone(node.endOuterDiameter) } : {}),
      ...(node.endBoreDiameter !== undefined ? { endBoreDiameter: structuredClone(node.endBoreDiameter) } : {}),
      ...(node.hubHeight !== undefined ? { hubHeight: structuredClone(node.hubHeight) } : {}),
      ...(node.slotLength !== undefined ? { slotLength: structuredClone(node.slotLength) } : {}),
      ...(node.slotWidth !== undefined ? { slotWidth: structuredClone(node.slotWidth) } : {}),
      ...(node.keywayWidth !== undefined ? { keywayWidth: structuredClone(node.keywayWidth) } : {}),
      ...(node.keywayDepth !== undefined ? { keywayDepth: structuredClone(node.keywayDepth) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'clevis-fork': return {
      ...at,
      kind: 'clevis-fork',
      forkLength: structuredClone(node.forkLength),
      forkWidth: structuredClone(node.forkWidth),
      forkHeight: structuredClone(node.forkHeight),
      slotWidth: structuredClone(node.slotWidth),
      slotDepth: structuredClone(node.slotDepth),
      ...(node.pinBoreDiameter !== undefined ? { pinBoreDiameter: structuredClone(node.pinBoreDiameter) } : {}),
      ...(node.shankDiameter !== undefined ? { shankDiameter: structuredClone(node.shankDiameter) } : {}),
      ...(node.shankLength !== undefined ? { shankLength: structuredClone(node.shankLength) } : {}),
      ...(node.rodBoreDiameter !== undefined ? { rodBoreDiameter: structuredClone(node.rodBoreDiameter) } : {}),
      ...(node.rodBoreDepth !== undefined ? { rodBoreDepth: structuredClone(node.rodBoreDepth) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'turnbuckle': return {
      ...at,
      kind: 'turnbuckle',
      ...(node.style !== undefined ? { style: node.style } : {}),
      bodyLength: structuredClone(node.bodyLength),
      bodyWidth: structuredClone(node.bodyWidth),
      ...(node.bodyHeight !== undefined ? { bodyHeight: structuredClone(node.bodyHeight) } : {}),
      ...(node.windowLength !== undefined ? { windowLength: structuredClone(node.windowLength) } : {}),
      ...(node.windowWidth !== undefined ? { windowWidth: structuredClone(node.windowWidth) } : {}),
      ...(node.bossDiameter !== undefined ? { bossDiameter: structuredClone(node.bossDiameter) } : {}),
      ...(node.bossLength !== undefined ? { bossLength: structuredClone(node.bossLength) } : {}),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'jaw-coupling': return {
      ...at,
      kind: 'jaw-coupling',
      outerDiameter: structuredClone(node.outerDiameter),
      hubLength: structuredClone(node.hubLength),
      jawHeight: structuredClone(node.jawHeight),
      ...(node.jawCount !== undefined ? { jawCount: node.jawCount } : {}),
      ...(node.jawInnerDiameter !== undefined ? { jawInnerDiameter: structuredClone(node.jawInnerDiameter) } : {}),
      ...(node.jawFillRatio !== undefined ? { jawFillRatio: node.jawFillRatio } : {}),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.keywayWidth !== undefined ? { keywayWidth: structuredClone(node.keywayWidth) } : {}),
      ...(node.keywayDepth !== undefined ? { keywayDepth: structuredClone(node.keywayDepth) } : {}),
      ...(node.setScrewDiameter !== undefined ? { setScrewDiameter: structuredClone(node.setScrewDiameter) } : {}),
      ...(node.center !== undefined ? { center: node.center } : {}),
      ...(node.from !== undefined ? { from: node.from } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'pillow-block': return {
      ...at,
      kind: 'pillow-block',
      boreDiameter: structuredClone(node.boreDiameter),
      housingOuterDiameter: structuredClone(node.housingOuterDiameter),
      centerHeight: structuredClone(node.centerHeight),
      housingWidth: structuredClone(node.housingWidth),
      baseLength: structuredClone(node.baseLength),
      baseWidth: structuredClone(node.baseWidth),
      baseThickness: structuredClone(node.baseThickness),
      ...(node.boltSpacing !== undefined ? { boltSpacing: structuredClone(node.boltSpacing) } : {}),
      ...(node.boltHoleDiameter !== undefined ? { boltHoleDiameter: structuredClone(node.boltHoleDiameter) } : {}),
      ...(node.boltSlotLength !== undefined ? { boltSlotLength: structuredClone(node.boltSlotLength) } : {}),
      ...(node.greaseBossHeight !== undefined ? { greaseBossHeight: structuredClone(node.greaseBossHeight) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'frame-corner-bracket': return {
      ...at,
      kind: 'frame-corner-bracket',
      ...(node.gussetStyle !== undefined ? { gussetStyle: node.gussetStyle } : {}),
      legLength: structuredClone(node.legLength),
      legHeight: structuredClone(node.legHeight),
      width: structuredClone(node.width),
      wallThickness: structuredClone(node.wallThickness),
      ...(node.gussetThickness !== undefined ? { gussetThickness: structuredClone(node.gussetThickness) } : {}),
      ...(node.boltDiameter !== undefined ? { boltDiameter: structuredClone(node.boltDiameter) } : {}),
      ...(node.slotLength !== undefined ? { slotLength: structuredClone(node.slotLength) } : {}),
      ...(node.holesPerLeg !== undefined ? { holesPerLeg: node.holesPerLeg } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'wing-nut': return {
      ...at,
      kind: 'wing-nut',
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.boreDepth !== undefined ? { boreDepth: structuredClone(node.boreDepth) } : {}),
      hubDiameter: structuredClone(node.hubDiameter),
      hubHeight: structuredClone(node.hubHeight),
      ...(node.flangeDiameter !== undefined ? { flangeDiameter: structuredClone(node.flangeDiameter) } : {}),
      ...(node.flangeHeight !== undefined ? { flangeHeight: structuredClone(node.flangeHeight) } : {}),
      wingSpan: structuredClone(node.wingSpan),
      wingHeight: structuredClone(node.wingHeight),
      wingThickness: structuredClone(node.wingThickness),
      ...(node.wingTipRadius !== undefined ? { wingTipRadius: structuredClone(node.wingTipRadius) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'rod-end': return {
      ...at,
      kind: 'rod-end',
      ...(node.shankStyle !== undefined ? { shankStyle: node.shankStyle } : {}),
      boreDiameter: structuredClone(node.boreDiameter),
      ballWidth: structuredClone(node.ballWidth),
      headDiameter: structuredClone(node.headDiameter),
      headThickness: structuredClone(node.headThickness),
      centerToEnd: structuredClone(node.centerToEnd),
      shankDiameter: structuredClone(node.shankDiameter),
      ...(node.shankBoreDiameter !== undefined ? { shankBoreDiameter: structuredClone(node.shankBoreDiameter) } : {}),
      ...(node.shankBoreDepth !== undefined ? { shankBoreDepth: structuredClone(node.shankBoreDepth) } : {}),
      ...(node.wrenchFlat !== undefined ? { wrenchFlat: structuredClone(node.wrenchFlat) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };

    case 't-slot-nut': return {
      ...at,
      kind: 't-slot-nut',
      ...(node.style !== undefined ? { style: node.style } : {}),
      flangeWidth: structuredClone(node.flangeWidth),
      flangeThickness: structuredClone(node.flangeThickness),
      neckWidth: structuredClone(node.neckWidth),
      neckHeight: structuredClone(node.neckHeight),
      length: structuredClone(node.length),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.boreDepth !== undefined ? { boreDepth: structuredClone(node.boreDepth) } : {}),
      ...(node.neckBevel !== undefined ? { neckBevel: structuredClone(node.neckBevel) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'cam': {
      // (R12c.6a, D160: a disc cam on its own axis.)
      return { ...at, kind: 'cam', follower: node.follower, ...(node.motion ? { motion: node.motion } : {}), base: node.base, ...(node.roller !== undefined ? { roller: node.roller } : {}), ...(node.offset ? { offset: node.offset } : {}),
        ...(node.pivotDistance !== undefined ? { pivotDistance: node.pivotDistance } : {}), ...(node.armLength !== undefined ? { armLength: node.armLength } : {}), ...(node.faceOffset !== undefined ? { faceOffset: node.faceOffset } : {}),
        segments: node.segments, thickness: node.thickness, ...(node.bore ? { bore: node.bore } : {}), ...(node.pressureAngleLimit !== undefined ? { pressureAngleLimit: node.pressureAngleLimit } : {}),
        center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}), generator: node.generator };
    }
    case 'spring': {
      // (R12c.1a, D153: a compression spring on its own axis.)
      return { ...at, kind: 'spring', wire: node.wire, diameter: node.diameter, activeCoils: node.activeCoils, ...(node.pitch !== undefined ? { pitch: node.pitch } : {}), ...(node.freeLength !== undefined ? { freeLength: node.freeLength } : {}), hand: node.hand, ...(node.type ? { type: node.type } : { ends: node.ends ?? 'closed-ground' }),
        ...(node.hooks ? { hooks: node.hooks } : {}), ...(node.initialTension ? { initialTension: node.initialTension } : {}), ...(node.legLengths ? { legLengths: node.legLengths } : {}), ...(node.moment ? { moment: node.moment } : {}),
        ...(node.youngsModulus !== undefined ? { youngsModulus: node.youngsModulus, ...(node.youngsModulusEstimate ? { youngsModulusEstimate: true } : {}) } : {}),
        ...(node.shearModulus !== undefined ? { shearModulus: node.shearModulus, ...(node.shearModulusEstimate ? { shearModulusEstimate: true } : {}) } : {}), ...(node.load ? { load: node.load } : {}), center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}), generator: node.generator };
    }
    case 'worm': {
      // (R12b.5, D136: its axial module, diameter and hand the kernel takes from the wheel it meshes with.)
      return { ...at, kind: 'worm', starts: node.starts, length: node.length, form: node.form, generator: node.generator, mesh: { gear: id(node.mesh.gear), ...(node.mesh.direction ? { direction: node.mesh.direction } : {}), ...(node.mesh.phase ? { phase: node.mesh.phase } : {}) },
        ...(node.bore !== undefined ? { bore: node.bore } : {}), ...(node.thicknessReduction !== undefined ? { thicknessReduction: node.thicknessReduction } : {}) };
    }
    case 'bevel-gear': {
      // (R12b.3, D134: a meshing bevel gear's module, teeth, mate and shaft angle are its driver's — kept in step.)
      const d = node.mesh ? (nodes ?? current)[node.mesh.gear] : undefined, drv = d?.kind === 'bevel-gear' ? d : undefined;
      const own = node.mesh ? { mesh: { gear: id(node.mesh.gear), ...(node.mesh.direction ? { direction: node.mesh.direction } : {}), ...(node.mesh.phase ? { phase: node.mesh.phase } : {}) } }
        : { center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}) };
      const shaft = drv ? drv.shaftAngle : node.shaftAngle, spiral = bevelSpiral(node, nodes ?? current);
      return { ...at, kind: 'bevel-gear', ...(spiral ? { spiral: { angle: spiral.angle, hand: spiral.hand, cutterRadius: spiral.cutterRadius } } : {}), module: drv ? drv.module : node.module, teeth: drv ? drv.mateTeeth : node.teeth, mateTeeth: drv ? drv.teeth : node.mateTeeth, ...(shaft !== undefined ? { shaftAngle: shaft } : {}), faceWidth: node.faceWidth, generator: node.generator, ...own,
        ...(node.bore !== undefined ? { bore: node.bore } : {}), ...(node.thicknessReduction !== undefined ? { thicknessReduction: node.thicknessReduction } : {}) };
    }
    case 'gear': {
      const own = node.mesh ? { mesh: { gear: id(node.mesh.gear), ...(node.mesh.direction ? { direction: node.mesh.direction } : {}), ...(node.mesh.centerDistance !== undefined ? { centerDistance: node.mesh.centerDistance } : {}), ...(node.mesh.phase ? { phase: node.mesh.phase } : {}) } }
        : { center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}) };
      // (Helical: `module` is the normal module; a meshing gear takes the other's helix angle, of the opposite hand.)
      const helix = helixOf(node, nodes ?? current);
      const modules = helix ? { normalModule: node.module, helixAngle: helix.angle, hand: helix.hand } : { module: node.module };
      return { ...at, kind: 'spur-gear', ...modules, teeth: node.teeth, faceWidth: node.faceWidth, generator: node.generator, ...own, ...(node.toolTipRadius !== undefined ? { toolTipRadius: node.toolTipRadius } : {}), ...(node.profileShift ? { profileShift: node.profileShift } : {}), ...(node.bore !== undefined ? { bore: node.bore } : {}), ...(node.thicknessReduction !== undefined ? { thicknessReduction: node.thicknessReduction } : {}) };
    }
    case 'sew': return node.targets?.length
      ? { ...at, kind: 'sew', targets: node.targets.map(ref), ...(node.tolerance !== undefined ? { tolerance: node.tolerance } : {}) }
      : { ...at, kind: 'sew', surfaces: node.surfaces ?? [], ...(node.tolerance !== undefined ? { tolerance: node.tolerance } : {}) };
    case 'draft': return { ...at, kind: 'draft', target: ref(node.parent), faces: node.faces, angle: node.angle,
      ...(node.angle2 !== undefined ? { angle2: node.angle2 } : {}),
      ...(Object.hasOwn(node, 'pull') ? { pull: structuredClone(node.pull) } : {}),
      ...(Object.hasOwn(node, 'hingeEdge') ? { hingeEdge: node.hingeEdge } : {}),
      ...(Object.hasOwn(node, 'neutral') ? { neutral: structuredClone(node.neutral) } : {}),
      // A rigid stock move can change world normals. The support-relative route proves the exact original binding.
      ...(followsRotatedPivotStock(nodes ?? current, node) ? {} : expectOf(node, node.faces)) };
    case 'face-thread': return { ...at, kind: 'face-thread', target: ref(node.parent), face: node.face,
      ...(node.mode ? { mode: node.mode } : {}), ...(node.designation !== undefined ? { designation: node.designation } : {}),
      ...(node.pitch !== undefined ? { pitch: node.pitch } : {}), ...(node.diameter !== undefined ? { diameter: node.diameter } : {}),
      ...(node.length !== undefined ? { length: node.length } : {}), ...(node.end ? { end: node.end } : {}), ...(node.relief !== undefined ? { relief: node.relief } : {}), ...(node.clearance !== undefined ? { clearance: node.clearance } : {}), ...(node.hand ? { hand: node.hand } : {}),
      ...(node.flankAngle !== undefined ? { flankAngle: node.flankAngle } : {}), ...(node.toleranceClass !== undefined ? { toleranceClass: node.toleranceClass } : {}), ...(node.startOffset !== undefined ? { startOffset: node.startOffset } : {}) };
    case 'face-dome': return {
      ...at,
      kind: 'face-dome',
      target: ref(node.parent),
      face: node.face,
      height: node.height,
      ...(node.shape ? { shape: node.shape } : {}),
      ...(node.direction ? { direction: node.direction } : {}),
      ...(node.inset !== undefined ? { inset: node.inset } : {}),
      ...(node.continuous === false ? { continuous: false } : {}),
    };
    case 'crush-rib': return {
      ...at,
      kind: 'crush-rib',
      target: ref(node.parent),
      face: node.face,
      ...(node.count !== undefined ? { count: node.count } : {}),
      ...(node.profile ? { profile: node.profile } : {}),
      ...(node.height !== undefined ? { height: node.height } : {}),
      ...(node.width !== undefined ? { width: node.width } : {}),
      ...(node.leadIn !== undefined ? { leadIn: node.leadIn } : {}),
      ...(node.length !== undefined ? { length: node.length } : {}),
      ...(node.startOffset !== undefined ? { startOffset: node.startOffset } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.end ? { end: node.end } : {}),
    };
    case 'face-knurl': return {
      ...at,
      kind: 'face-knurl',
      target: ref(node.parent),
      face: node.face,
      ...(node.pattern ? { pattern: node.pattern } : {}),
      ...(node.mode ? { mode: node.mode } : {}),
      ...(node.count !== undefined ? { count: node.count } : {}),
      ...(node.depth !== undefined ? { depth: node.depth } : {}),
      ...(node.helixAngle !== undefined ? { helixAngle: node.helixAngle } : {}),
      ...(node.length !== undefined ? { length: node.length } : {}),
      ...(node.startOffset !== undefined ? { startOffset: node.startOffset } : {}),
      ...(node.end ? { end: node.end } : {}),
    };
    case 'face-fillet': return { ...at, kind: 'face-fillet', target: ref(node.parent), faces: [node.faces[0], node.faces[1]], radius: node.radius, ...expectOf(node, node.faces) };
    case 'full-round': return { ...at, kind: 'full-round', target: ref(node.parent), faces: node.faces, ...(node.along ? { along: node.along } : {}), ...expectOf(node, node.faces) };
    case 'split-face': return { ...at, kind: 'split-face', target: ref(node.parent), face: node.face,
      ...(node.curveNode !== undefined ? { projectedCurve: id(node.curveNode) } : node.curves !== undefined ? { curves: structuredClone(node.curves) } : { pull: node.pull }),
      ...(node.names ? { names: node.names } : {}) } as CadPartFeature;
    case 'fillet': return {
      ...at,
      kind: 'fillet',
      target: ref(node.parent),
      edges: node.edges,
      ...(node.radii
        ? { radii: node.radii.map(p => ({ at: p.at, radius: p.radius, ...(p.atEnd ? { atEnd: true as const } : {}), ...(p.fraction !== undefined ? { fraction: p.fraction } : {}) })) }
        : node.edgeRadii
          ? { edgeRadii: node.edgeRadii.map(r => structuredClone(r)), ...(node.radius !== undefined ? { radius: node.radius } : {}) }
          : { radius: node.radius }),
      ...(node.continuity ? { continuity: node.continuity } : {}),
      ...(node.corner ? { corner: node.corner } : {}),
      ...(node.setback !== undefined ? { setback: structuredClone(node.setback) } : {}),
      ...(node.section ? { section: node.section } : {}),
      ...(node.keepTopEdge ? { keepTopEdge: true } : {}),
      ...(node.rollOver ? { rollOver: true } : {}),
      ...(node.overflow ? { overflow: node.overflow } : {}),
      ...expectOf(node, node.edges),
    };
  }
}

function textValue(value: Dim): number { return dimNumber(value, params); }

function resolveFeatureDims(feature: CadPartFeature): CadPartFeature {
  if (feature.kind === 'mesh') return feature;
  return resolveDimTree(feature, params, {
    keepPlainRefs: true,
    onUnresolved: v => {
      if (isDimLinear(v)) {
        if (!Object.hasOwn(params, v.parameter)) throw refusal('PARAMETER_UNKNOWN', `unknown parameter ${v.parameter}`);
        throw refusal('VALUE', `dimension ${formatDim(v)} does not resolve to a finite length`);
      }
      const missing = dimParameterNames(v).find(name => !Object.hasOwn(params, name));
      if (missing) throw refusal('PARAMETER_UNKNOWN', `unknown parameter ${missing}`);
      throw refusal('VALUE', `expression ${JSON.stringify(v.expr)} does not resolve to a finite length`);
    },
  }) as CadPartFeature;
}
function textSnap(point: [number, number, number]): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) out[i] = Math.abs(point[i]) < 1e-12 ? 0 : Math.abs(Math.abs(point[i]) - 1) < 1e-12 ? Math.sign(point[i]) : point[i];
  return out;
}
/** Match the existing native sketch frame normalization before checking placed bottom/top coordinates. */
function textAxes(plane?: DocPlane): readonly [readonly number[], readonly number[], readonly number[], readonly number[]] {
  if (!plane) return [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0]];
  const normal = textSnap(unit(plane.normal)), x0 = unit(plane.xAxis), projection = dot(x0, normal);
  if (Math.abs(projection) > 1e-9) throw refusal('BAD_VALUE', 'Text solid: the normalized plane axes must be perpendicular.', { source: 'text-solid' });
  const x = textSnap(unit(sub(x0, scale(normal, projection)))), y = textSnap(cross(normal, x));
  return [x, y, normal, plane.origin];
}
function textLoop(loop: readonly FontProfileLine[], height: number, axes: ReturnType<typeof textAxes>): void {
  if (loop.length < 3 || loop.length > CadPartLimits.points) throw refusal('LIMIT', 'Text solid: a component boundary exceeds the native loop budget.', { source: 'text-solid' });
  for (let i = 0; i < loop.length; i++) {
    const point = loop[i].start, next = loop[(i + 1) % loop.length].start;
    if (loop[i].kind !== 'line' || Math.hypot(point[0] - next[0], point[1] - next[1]) < 1e-4) throw refusal('BAD_VALUE', 'Text solid: a generated edge fails native line admission.', { source: 'text-solid' });
    for (let k = 0; k < 2; k++) if (!Number.isFinite(point[k]) || Math.abs(point[k]) > CadPartLimits.length) throw refusal('LIMIT', 'Text solid: a profile coordinate exceeds the native range.', { source: 'text-solid' });
    for (let k = 0; k < 3; k++) {
      const bottom = axes[0][k] * point[0] + axes[1][k] * point[1] + axes[3][k], top = axes[0][k] * point[0] + axes[1][k] * point[1] + axes[2][k] * height + axes[3][k];
      if (!Number.isFinite(bottom) || !Number.isFinite(top) || Math.abs(bottom) > CadNumericPolicy.coordinateAbs || Math.abs(top) > CadNumericPolicy.coordinateAbs) throw refusal('LIMIT', 'Text solid: a placed bottom or top coordinate exceeds the CAD range.', { source: 'text-solid' });
    }
  }
}
function textComponent(component: FontProfileComponent, height: number, axes: ReturnType<typeof textAxes>): void {
  if (component.holes.length > CadPartLimits.edges) throw refusal('LIMIT', 'Text solid: a component exceeds the native hole-loop budget.', { source: 'text-solid' });
  textLoop(component.outer, height, axes);
  for (let i = 0; i < component.holes.length; i++) textLoop(component.holes[i], height, axes);
}
function textInternalId(prefix: string, role: 'sketch' | 'extrude' | 'union', reserved: ReadonlySet<string>): string {
  const own = `${prefix}_${role}`;
  if (own.length > 64 || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(own)) throw refusal('LIMIT', 'Text solid: an internal feature id exceeds native admission.', { source: 'text-solid' });
  if (reserved.has(own)) throw refusal('BAD_REFERENCE', 'Text solid: an internal feature id conflicts with an authored feature.', { source: 'text-solid' });
  return own;
}
function textProfiles(node: TextNode | TextReliefNode) {
  const size = textValue(node.size);
  const tracking = node.tracking === undefined ? undefined : textValue(node.tracking);
  const strokeWidth = node.strokeWidth === undefined ? undefined : textValue(node.strokeWidth);
  if (node.font === undefined || isBuiltinFontSource(node.font)) {
    return buildVectorFontProfiles(node.text, {
      fontId: node.font?.builtin,
      size,
      ...(tracking === undefined ? {} : { tracking }),
      ...(strokeWidth === undefined ? {} : { strokeWidth }),
      ...(node.tolerance === undefined ? {} : { tolerance: node.tolerance }),
    });
  }
  return buildFontProfiles(readFontSource(node.font), node.text,
    { size, tolerance: node.tolerance ?? 0.01, ...(tracking === undefined ? {} : { tracking }) });
}
function textFeatures(node: TextNode, index: number, available: number): CadPartFeature[] {
  const problem = textNodeProblem(node, params);
  if (problem) throw refusal('BAD_VALUE', problem, { source: 'text-solid' });
  const style = node.style ?? 'outline';
  if (style === 'single-line' || style === 'skeleton') {
    const size = textValue(node.size);
    const tracking = node.tracking === undefined ? undefined : textValue(node.tracking);
    const strokeRun = buildVectorTextStrokes(node.text, {
      fontId: node.font && isBuiltinFontSource(node.font) ? node.font.builtin : undefined,
      style,
      size,
      ...(tracking === undefined ? {} : { tracking }),
    });
    if (strokeRun.strokes.length === 0) {
      throw refusal('BAD_VALUE', 'Text solid: the scalar run has no centerline strokes.', { source: 'text-solid' });
    }
    // Single-line / skeleton text emits centerline engraving stroke paths (no double-walled solid extrusion).
    return [];
  }
  const height = textValue(node.height!), run = textProfiles(node);
  let count = 0;
  for (let g = 0; g < run.glyphs.length; g++) count += run.glyphs[g].components.length;
  if (!count) throw refusal('BAD_VALUE', 'Text solid: the scalar run has no filled component.', { source: 'text-solid' });
  const needed = count === 1 ? 3 : 3 * count - 1;
  if (needed > available) throw refusal('LIMIT', `Text solid: expanded components exceed the native ${CadPartLimits.features}-feature budget.`, { source: 'text-solid' });
  const root = id(index), reserved = new Set<string>(), axes = textAxes(node.plane), features: CadPartFeature[] = [];
  for (let i = 0; i < current.length; i++) reserved.add(featureId(current, i));
  let target = '', emitted = 0;
  for (let g = 0; g < run.glyphs.length; g++) for (let c = 0; c < run.glyphs[g].components.length; c++) {
    const component = run.glyphs[g].components[c], prefix = `${root}_g${g}_c${c}`;
    textComponent(component, height, axes);
    const sketch = textInternalId(prefix, 'sketch', reserved), solid = textInternalId(prefix, 'extrude', reserved);
    const plane = node.plane ? { origin: [...node.plane.origin] as [number, number, number], normal: [...node.plane.normal] as [number, number, number], xAxis: [...node.plane.xAxis] as [number, number, number] } : undefined;
    features.push({ id: sketch, kind: 'sketch', profile: 'loop', segments: component.outer, ...(component.holes.length ? { holes: component.holes } : {}), ...(plane ? { plane } : {}) } as CadPartFeature);
    features.push({ id: solid, kind: 'extrude', sketch, height } as CadPartFeature);
    emitted++;
    if (!target) target = solid;
    else {
      const combined = emitted === count ? root : textInternalId(prefix, 'union', reserved);
      features.push({ id: combined, kind: 'union', target, tool: solid } as CadPartFeature); target = combined;
    }
  }
  if (count === 1) features.push({ id: root, kind: 'translate', target, offset: [0, 0, 0] } as CadPartFeature);
  return features;
}
function reliefLoop(loop: readonly FontProfileLine[], at: readonly [number, number]): FontProfileLine[] {
  const out: FontProfileLine[] = [];
  for (let i = 0; i < loop.length; i++) out.push({ kind: 'line', start: [loop[i].start[0] + at[0], loop[i].start[1] + at[1]] });
  return out;
}
function textReliefFeatures(node: TextReliefNode & Pick<ModelNode, 'sigs'>, index: number, available: number): CadPartFeature[] {
  const problem = textReliefNodeProblem(node, params);
  if (problem) throw refusal('BAD_VALUE', problem, { source: 'text-relief' });
  const name = node.faces[0], signature = node.sigs?.[name];
  if (!signature || (signature.n ?? 1) !== 1) throw refusal('BAD_REFERENCE', 'Text relief: the selected face requires its own stored signature.', { source: 'text-relief' });
  const expected = expectOf(node, node.faces);
  if (!expected.expect?.[name]) throw refusal('BAD_REFERENCE', 'Text relief: the selected face expectation is unavailable.', { source: 'text-relief' });
  const run = textProfiles(node), at: [number, number] = [textValue(node.at[0]), textValue(node.at[1])];
  let count = 0;
  for (let g = 0; g < run.glyphs.length; g++) count += run.glyphs[g].components.length;
  if (!count) throw refusal('BAD_VALUE', 'Text relief: the scalar run has no filled component.', { source: 'text-relief' });
  if (count > CadPartLimits.edges) throw refusal('LIMIT', 'Text relief: the run exceeds the native 64-component relief budget.', { source: 'text-relief' });
  if (count + 1 > available) throw refusal('LIMIT', `Text relief: expanded components exceed the native ${CadPartLimits.features}-feature budget.`, { source: 'text-relief' });
  const root = id(index), reserved = new Set<string>(), axes = textAxes(), features: CadPartFeature[] = [], sketches: string[] = [];
  for (let i = 0; i < current.length; i++) reserved.add(featureId(current, i));
  for (let g = 0; g < run.glyphs.length; g++) for (let c = 0; c < run.glyphs[g].components.length; c++) {
    const component = run.glyphs[g].components[c], holes: FontProfileLine[][] = [];
    for (let h = 0; h < component.holes.length; h++) holes.push(reliefLoop(component.holes[h], at));
    const placed: FontProfileComponent = { outer: reliefLoop(component.outer, at), holes };
    // Native relief derives the actual top/tool Z bounds. Model checks the placed XY profile here only.
    textComponent(placed, 0, axes);
    const sketch = textInternalId(`${root}_g${g}_c${c}`, 'sketch', reserved);
    sketches.push(sketch);
    features.push({ id: sketch, kind: 'sketch', profile: 'loop', segments: placed.outer, ...(holes.length ? { holes } : {}) });
  }
  features.push({ id: root, kind: 'profile-relief', target: ref(node.parent), faces: [name], sketches,
    depth: structuredClone(node.depth), mode: node.mode, clearance: node.tolerance ?? 0.01, ...expected });
  return features;
}
function checkTextExpansion(features: readonly CadPartFeature[]): void {
  if (features.length > CadPartLimits.features) throw refusal('LIMIT', `Text solid: the complete part exceeds the native ${CadPartLimits.features}-feature budget.`, { source: 'text-solid' });
  const parameters = Object.keys(params);
  if (parameters.length > CadPartLimits.parameters) throw refusal('LIMIT', 'Text solid: the part exceeds the native parameter budget.', { source: 'text-solid' });
  for (const name of parameters) if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(name) || !Number.isFinite(params[name]) || Math.abs(params[name]) > CadPartLimits.length) throw refusal('BAD_VALUE', 'Text solid: a part parameter fails native admission.', { source: 'text-solid' });
  const ids = new Set<string>();
  for (const feature of features) {
    if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(feature.id)) throw refusal('BAD_REFERENCE', 'Text solid: an expanded feature id fails native admission.', { source: 'text-solid' });
    if (ids.has(feature.id)) throw refusal('BAD_REFERENCE', 'Text solid: expanded feature ids are not unique.', { source: 'text-solid' });
    ids.add(feature.id);
  }
}
function surfaceEmbossTextFeatures(node: SurfaceEmbossNode & Pick<ModelNode, 'sigs'>, index: number, available: number): CadPartFeature[] {
  const problem = surfaceEmbossNodeProblem(node, params) ?? surfaceEmbossOrderProblem(node, index);
  if (problem) throw refusal('BAD_VALUE', problem, { source: 'surface-emboss' });
  const tSpec = node.text!;
  const size = textValue(tSpec.size);
  const tracking = tSpec.tracking !== undefined ? textValue(tSpec.tracking) : undefined;
  const font = readFontSource(tSpec.font);
  const run = buildFontProfiles(font, tSpec.text, { size, tolerance: tSpec.tolerance, ...(tracking !== undefined ? { tracking } : {}) });
  const at: [number, number] = tSpec.at ? [textValue(tSpec.at[0]), textValue(tSpec.at[1])] : [0, 0];
  let count = 0;
  for (let g = 0; g < run.glyphs.length; g++) count += run.glyphs[g].components.length;
  if (!count) throw refusal('BAD_VALUE', 'Surface emboss: the scalar text run has no filled component.', { source: 'surface-emboss' });
  if (count > CadPartLimits.edges) throw refusal('LIMIT', 'Surface emboss: the text run exceeds the native 64-component budget.', { source: 'surface-emboss' });
  if (count + 1 > available) throw refusal('LIMIT', `Surface emboss: expanded text components exceed the native ${CadPartLimits.features}-feature budget.`, { source: 'surface-emboss' });
  const root = id(index), reserved = new Set<string>(), axes = textAxes(tSpec.plane), features: CadPartFeature[] = [], sketches: string[] = [];
  for (let i = 0; i < current.length; i++) reserved.add(featureId(current, i));
  for (let g = 0; g < run.glyphs.length; g++) for (let c = 0; c < run.glyphs[g].components.length; c++) {
    const component = run.glyphs[g].components[c], holes: FontProfileLine[][] = [];
    for (let h = 0; h < component.holes.length; h++) holes.push(reliefLoop(component.holes[h], at));
    const placed: FontProfileComponent = { outer: reliefLoop(component.outer, at), holes };
    textComponent(placed, 0, axes);
    const sketch = textInternalId(`${root}_g${g}_c${c}`, 'sketch', reserved);
    sketches.push(sketch);
    features.push({
      id: sketch,
      kind: 'sketch',
      profile: 'loop',
      ...(tSpec.plane ? { plane: tSpec.plane } : {}),
      segments: placed.outer,
      ...(holes.length ? { holes } : {}),
    });
  }
  const opFeature = resolveFeatureDims({
    id: root,
    kind: 'surface-emboss',
    target: ref(node.parent),
    faces: [...node.faces],
    sketches,
    mode: node.mode,
    ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
    ...(node.projection !== undefined ? { projection: node.projection } : {}),
    ...(node.direction !== undefined ? { direction: [...node.direction] as [number, number, number] } : {}),
    ...(node.tolerance !== undefined ? { tolerance: node.tolerance } : {}),
    ...(node.tangentChain ? { tangentChain: true } : {}),
    ...(node.offsetX !== undefined && node.offsetX !== 0 ? { offsetX: node.offsetX } : {}),
    ...(node.offsetY !== undefined && node.offsetY !== 0 ? { offsetY: node.offsetY } : {}),
    ...(node.rotationDeg !== undefined && node.rotationDeg !== 0 ? { rotation: node.rotationDeg } : {}),
    ...expectOf(node, node.faces),
  } as CadPartFeature);
  features.push(opFeature);
  return features;
}

/** A node's kernel features; generated text components remain distinct sketches with local holes. */
function featuresOf(node: ModelNode, index: number, available: number = CadPartLimits.features): CadPartFeature[] {
  if (node.kind === 'mesh') return [featureOf(node, index, current)];
  if (node.kind === 'text') return textFeatures(node, index, available);
  if (node.kind === 'text-relief') return textReliefFeatures(node, index, available);
  if (node.kind === 'surface-emboss' && node.text !== undefined) return surfaceEmbossTextFeatures(node, index, available);
  if (node.kind === 'library') return [...node.features, ...placementOf(node), resolveFeatureDims(featureOf(node, index, current))];
  if (node.kind !== 'hole' || !node.pattern || node.pattern.count <= 1) return [resolveFeatureDims(featureOf(node, index, current))];
  const centres = holeCentres(node.center.map(v => dimNumber(v, params)), node.pattern), base = resolveFeatureDims(featureOf(node, index, current)) as CadPartFeature & { target: string };
  // (A hole's copies: `base` is a hole; the cast keeps the spread from widening over other kinds with a target and a centre.)
  return centres.map((center, j) => ({ ...base, id: j === centres.length - 1 ? id(index) : `${id(index)}_p${j}`, center, target: j === 0 ? base.target : `${id(index)}_p${j - 1}` }) as CadPartFeature);
}

/**
 * The kernel's features, suppressed ones left out: a suppressed feature that changes a body passes it on
 * unchanged (an identity move under its id, so what follows still finds it); one that makes a body takes
 * that body away, and with it what is built on it alone (a Boolean with one side gone keeps the other;
 * an intersection or a subtraction from nothing is gone too).
 */
const associationError = (message: string, details?: Record<string, unknown>) => refusal('BAD_REFERENCE', `Associative sketch: ${message}`, details);

/** Validate the persisted binding before any native prefix evaluation. */
function associationSource(doc: StudioDoc, index: number): number {
  const node = doc.nodes[index];
  if (node?.kind !== 'sketch' || !node.association) throw associationError('no linked sketch at this index.');
  const a = node.association, source = a.source;
  if (a.kind !== 'planar-face-outline-inset' || a.version !== 1) throw associationError('unsupported recipe kind or version.');
  if (doc.instances?.length) throw associationError('assembly recipes are not supported.');
  if (!source || !Number.isInteger(source.node) || source.node < 0 || source.node >= index || source.side !== 'solid' || Object.keys(source).some(k => k !== 'node' && k !== 'side')) throw associationError('the source must be an earlier same-document solid; forward and cyclic references are not supported.');
  const parent = doc.nodes[source.node];
  if (!parent || parent.kind === 'sketch' || parent.kind === 'driven-sketch' || parent.kind === 'skeleton' || parent.kind === 'plane-along-path' || parent.kind === 'tangent-plane' || parent.kind === 'plane-at-angle' || parent.kind === 'three-point-plane' || parent.kind === 'midplane' || parent.kind === 'offset-plane' || parent.suppressed) throw associationError('the source solid is missing or suppressed.');
  if (typeof a.sourceFeature !== 'string' || featureId(doc.nodes, source.node) !== a.sourceFeature || doc.nodes.filter((_, i) => featureId(doc.nodes, i) === a.sourceFeature).length !== 1) throw associationError('the source feature binding is missing, changed or ambiguous.');
  if (typeof a.face !== 'string' || !a.face || a.face.includes('+')) throw associationError('one persistent named face is required.');
  if (!Number.isFinite(a.insetMM) || a.insetMM <= 0) throw associationError('the inset must be finite and positive.');
  return source.node;
}

/** Resolve only from features that have already been built; never recurse through toPartDocument. */
function associativeProfile(doc: StudioDoc, index: number, prefix: readonly CadPartFeature[]): SketchNode {
  const source = associationSource(doc, index), node = doc.nodes[index] as Extract<ModelNode, { kind: 'sketch' }>, a = node.association!;
  let snapshot: CadPartSnapshot;
  try { snapshot = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: params, features: [...prefix] }); }
  catch (cause) { throw associationError(`the source prefix could not be evaluated: ${cause instanceof Error ? cause.message : String(cause)}`); }
  const outputs = snapshot.outputs.filter(o => o.id === featureId(doc.nodes, source));
  if (outputs.length !== 1 || outputs[0].representation === 'faceted' || outputs[0].brep.bodies.length !== 1) throw associationError('the source must resolve to one exact solid.');
  const brep = outputs[0].brep;
  if (brep.bodies[0].kind !== 'solid') throw associationError('the source is not a solid.');
  const named = brep.faces.filter(f => f.name === a.face);
  if (named.length !== 1) throw associationError('the named source face is missing or ambiguous.');
  const problem = insetOutlineProblem(named[0], new Map(brep.loops.map(loop => [loop.id, loop])),
    new Map(brep.coedges.map(use => [use.id, use])), new Map(brep.edges.map(edge => [edge.id, edge])));
  if (problem) throw associationError(problem);
  const mesh = bodyMesh(brep, 0), faces = mesh.faces.filter(f => f.name === a.face);
  if (faces.length !== 1 || faces[0].kind !== 'plane') throw associationError('the named source face must be one planar face.');
  const fp = faceProfile(mesh, faces[0].index);
  if (!fp || fp.profile !== 'loop' || fp.holes?.length || fp.regions?.length || fp.segments.length < 3 || fp.segments.some(g => g.kind !== 'line' || !g.start.every(v => typeof v === 'number' && Number.isFinite(v))) || !fp.plane || ![...fp.plane.origin, ...fp.plane.normal, ...fp.plane.xAxis].every(Number.isFinite)) throw associationError('only one finite straight closed outer loop without holes is supported.');
  const reopened = sketchShapes(fp);
  if (!reopened.shape || reopened.done.length) throw associationError('the source face does not have one outer shape.');
  const inset = offsetShape(reopened.shape, -a.insetMM);
  if ('error' in inset) throw associationError(inset.error,
    { field: 'insetMM', reason: inset.error, linkedInsetFeature: featureId(doc.nodes, index) });
  const profile = profileOf([reopened.shape, inset.shape]);
  if ('error' in profile) throw associationError(profile.error);
  if (profile.node.regions?.length || profile.node.holes?.length !== 1) throw associationError('the inset must produce one enclosed hole.');
  const extras = { ...(node.id === undefined ? {} : { id: node.id }), ...(node.suppressed ? { suppressed: node.suppressed } : {}), ...(node.sigs ? { sigs: node.sigs } : {}), ...(node.rematched ? { rematched: node.rematched } : {}), ...(node.held ? { held: node.held } : {}), ...(node.bought === undefined ? {} : { bought: node.bought }) };
  return { ...profile.node, ...extras, plane: fp.plane, on: { ...(node.on ?? a.source) }, association: a };
}

/** Current linked geometry for reopening. Legacy coordinate sketches are returned unchanged. */
export function resolveAssociativeSketch(doc: StudioDoc, index: number): SketchNode {
  assertRouteBundleDocument(doc);
  const node = doc.nodes[index];
  if (node?.kind !== 'sketch') throw associationError('no sketch at this index.');
  if (node.association === undefined) return node;
  const source = associationSource(doc, index);
  // This builds only earlier nodes. The builder resolves its recipes from its own accumulated features.
  const prefix = buildPartDocument(doc, source + 1);
  return associativeProfile(doc, index, prefix.features);
}

export function toPartDocument(doc: StudioDoc): CadPartDocument { return buildPartDocument(doc); }

/** Use the same current floor for edit, drawing and command placement as for native lowering. */
const currentPocketSketches = new WeakMap<StudioDoc, Map<number, SketchNode>>();
export function currentPocketSketch(doc: StudioDoc, index: number): SketchNode {
  const node = doc.nodes[index];
  if (node?.kind !== 'sketch') throw refusal('BAD_REFERENCE', 'Select a finished sketch.');
  if (node.pocketFloor === undefined) return node;
  const cached = currentPocketSketches.get(doc)?.get(index);
  if (cached) return cached;
  const source = pocketFloorSource(doc, index, node);
  const prefix = buildPartDocument(prefixDoc(doc, source + 1));
  const resolved = resolvePocketFloor(doc, index, node, prefix.features);
  let sketches = currentPocketSketches.get(doc);
  if (!sketches) currentPocketSketches.set(doc, sketches = new Map());
  sketches.set(index, resolved);
  return resolved;
}

const fitMeshSectionSketches = new WeakMap<StudioDoc, Map<number, SketchNode>>();
/** Resolve a `fit-mesh-section` node to its fitted closed 2D SketchNode on the slicing plane. */
export function resolveFitMeshSectionSketch(doc: StudioDoc, index: number): SketchNode {
  const node = doc.nodes[index];
  if (node?.kind !== 'fit-mesh-section') throw refusal('BAD_REFERENCE', 'Select a section curve feature.');
  const cached = fitMeshSectionSketches.get(doc)?.get(index);
  if (cached) return cached;
  const prefix = prefixDoc(doc, index);
  const snap = partSnapshot(prefix);
  const targetId = featureId(doc.nodes, node.target.node);
  const suffix = node.target.side === 'negative'
    ? '/0'
    : node.target.side === 'positive'
      ? '/1'
      : node.target.side.startsWith('part')
        ? `/${node.target.side.slice(4)}`
        : '';
  const targetOut = snap.outputs.find(o => o.id === `${targetId}${suffix}`)
    ?? (suffix ? undefined : snap.outputs.find(o => o.id === targetId));
  if (!targetOut) throw refusal('BAD_REFERENCE', 'Section target solid is not available in the evaluated prefix.');
  let planeInput: MeshSectionPlaneInput | undefined = node.plane;
  if (node.planeRef !== undefined) {
    const brepsById = new Map(snap.outputs.map(o => [o.id, o.brep]));
    planeInput = evaluateConstructionPlaneNode(
      prefix,
      node.planeRef,
      buildPartDocument(prefixDoc(doc, node.planeRef)).features,
      brepsById,
    ).plane;
  }
  const params = doc.parameters ?? {};
  const offset = node.offset === undefined ? 0 : dimNumber(node.offset, params);
  const fitted = fitCurvesToMeshSection(targetOut.brep, {
    ...(planeInput !== undefined ? { plane: planeInput } : {}),
    offset,
    ...(node.lineTolerance !== undefined ? { lineToleranceMM: node.lineTolerance } : {}),
    ...(node.arcTolerance !== undefined ? { arcToleranceMM: node.arcTolerance } : {}),
    ...(node.minCircleVertices !== undefined ? { minCircleVertices: node.minCircleVertices } : {}),
  });
  const s = fitted.sketch;
  const plane: DocPlane = {
    origin: [s.plane.origin[0], s.plane.origin[1], s.plane.origin[2]],
    normal: [s.plane.normal[0], s.plane.normal[1], s.plane.normal[2]],
    xAxis: [s.plane.xAxis[0], s.plane.xAxis[1], s.plane.xAxis[2]],
  };
  const holes = s.holes?.map(loop => loop.map(seg => seg.kind === 'arc'
    ? ({ kind: 'arc' as const, start: [seg.start[0], seg.start[1]] as [number, number], center: [seg.center[0], seg.center[1]] as [number, number], direction: seg.direction })
    : ({ kind: 'line' as const, start: [seg.start[0], seg.start[1]] as [number, number] })));
  const resolved: SketchNode = s.profile === 'circle'
    ? { kind: 'sketch', profile: 'circle', center: [s.center[0], s.center[1]], radius: s.radius, plane, ...(holes?.length ? { holes } : {}) }
    : { kind: 'sketch', profile: 'loop', segments: s.segments.map(seg => seg.kind === 'arc'
      ? ({ kind: 'arc' as const, start: [seg.start[0], seg.start[1]] as [number, number], center: [seg.center[0], seg.center[1]] as [number, number], direction: seg.direction })
      : ({ kind: 'line' as const, start: [seg.start[0], seg.start[1]] as [number, number] })), plane, ...(holes?.length ? { holes } : {}) };
  let cache = fitMeshSectionSketches.get(doc);
  if (!cache) fitMeshSectionSketches.set(doc, cache = new Map());
  cache.set(index, resolved);
  return resolved;
}

/** The current native axis for a linked Revolve's edit controls. */
const linkedAxes = new WeakMap<StudioDoc, Map<number, ReturnType<typeof resolveRevolveAxis>>>();
export function currentLinkedRevolveAxis(doc: StudioDoc, index: number): ReturnType<typeof resolveRevolveAxis> | undefined {
  const node = doc.nodes[index];
  if (node?.kind !== 'revolve' || !node.axisRef) return;
  let axes = linkedAxes.get(doc);
  const cached = axes?.get(index);
  if (cached) return cached;
  const source = linkedRevolveSource(doc, index, node);
  const result = resolveRevolveAxis(doc, index, node, buildPartDocument(prefixDoc(doc, source + 1)).features);
  if (!axes) linkedAxes.set(doc, axes = new Map());
  axes.set(index, result);
  return result;
}

/** Read the distance from the same native lowering that builds the current associative feature. */
export function currentFaceEndDistance(doc: StudioDoc, index: number): number {
  const node = doc.nodes[index];
  if (node?.kind !== 'face-end-extrude' || node.suppressed) throw refusal('BAD_REFERENCE', 'Select an active Extrude to face feature.');
  const id = featureId(doc.nodes, index);
  const solved = resolveSkeletons(doc).doc;
  const matches = buildPartDocument(solved, index + 1).features.filter(feature => feature.id === id);
  const [lowered] = matches;
  if (matches.length !== 1 || lowered.kind !== 'extrude' || typeof lowered.height !== 'number') {
    throw refusal('BAD_REFERENCE', 'The current native extrusion distance could not be resolved.');
  }
  return lowered.height;
}

function buildPartDocument(doc: StudioDoc, before?: number): CadPartDocument {
  const planeProblem = constructionPlaneDocumentProblem(doc);
  if (planeProblem) throw coded('BAD_REFERENCE', planeProblem);
  const splitProblem = splitOutputDocumentProblem(doc);
  if (splitProblem) throw refusal('BAD_REFERENCE', splitProblem);
  const faceEditProblem = directFaceDocumentProblem(doc);
  if (faceEditProblem) throw refusal('BAD_VALUE', faceEditProblem);
  validateRoundedInsetDocument(doc, false);
  assertPocketFloorBindings(doc);
  assertRevolveAxisBindings(doc);
  const circularProblem = circularPatternSpanProblem(doc);
  if (circularProblem) throw coded('VALUE', circularProblem);
  const regionProblem = regionExtrudeProblem(doc);
  if (regionProblem) throw coded('BAD_REFERENCE', `Extrude region: ${regionProblem}`);
  const alignProblem = alignDocumentProblem(doc);
  if (alignProblem) throw coded('BAD_REFERENCE', alignProblem);
  const placeOnFaceProblem = placeOnFaceDocumentProblem(doc as unknown as Record<string, unknown>);
  if (placeOnFaceProblem) throw coded('VALUE', placeOnFaceProblem);
  const faceEndProblem = faceEndExtrudeProblem(doc);
  if (faceEndProblem) throw coded('BAD_REFERENCE', `Extrude to face: ${faceEndProblem}`);
  const cutDepthProblem = throughCutProblem(doc);
  if (cutDepthProblem) throw coded('BAD_REFERENCE', cutDepthProblem);
  const linearSpanProblem = linearSpanPatternProblem(doc);
  if (linearSpanProblem) throw coded(linearSpanProblem.code, linearSpanProblem.message);
  const fillProblem = fillPatternDocumentProblem(doc);
  if (fillProblem) throw coded(fillProblem.startsWith('[BAD_REFERENCE]') ? 'BAD_REFERENCE' : 'VALUE', fillProblem);
  const curveProblem = curvePatternDocumentProblem(doc);
  if (curveProblem) throw coded(curveProblem.startsWith('[BAD_REFERENCE]') ? 'BAD_REFERENCE' : 'VALUE', curveProblem);
  const curveBodyProblem = curveBodyPatternDocumentProblem(doc);
  if (curveBodyProblem) throw coded(curveBodyProblem.startsWith('[BAD_REFERENCE]') ? 'BAD_REFERENCE' : 'VALUE', curveBodyProblem);
  curvePathDoc = doc;
  const patternProblem = rectangularPatternDocumentProblem(doc);
  if (patternProblem) throw coded(patternProblem.startsWith('[BAD_REFERENCE]') ? 'BAD_REFERENCE' : 'VALUE', patternProblem);
  const textProblem = textDocumentProblem(doc);
  if (textProblem) throw refusal('BAD_VALUE', textProblem, { source: 'text-solid' });
  assertRouteBundleDocument(doc);
  doc = resolveShopTree(doc);
  assertRouteBundleDocument(doc);
  const limit = before ?? doc.nodes.length;
  bearingDependencyKey(doc);
  const ownershipError = documentBeadOwnershipError(doc);
  if (ownershipError) throw new CadPartError('PARAMETER', null, ownershipError);
  const drivenPlan = planDrivenDimensions(doc, limit);
  const workingParams: Record<string, number> = { ...(doc.parameters ?? {}) };
  const unresolvedDriven = new Set<string>();
  let resolvedDrivenCount = 0;
  doc = withIds(doc); current = doc.nodes; library = new Map((doc.frames?.sections ?? []).map(r => [r.id, r.section])); bearingRows = new Map((doc.bearings?.rows ?? []).map(r => [r.id, r])); oringRows = new Map((doc.orings?.rows ?? []).map(r => [r.id, r])); driveRows = new Map((doc.drives?.rows ?? []).map(r => [r.id, r])); connectorRows = new Map((doc.connectors?.rows ?? []).map(r => [r.id, r])); fitTables = doc.fits?.tables ?? []; fitFaces = doc.fits?.faces ?? []; ringRows = new Map((doc.rings?.rows ?? []).map(r => [r.id, r])); params = workingParams; partsNow = doc.instances ?? [];
  const gone = new Set<number>(), features: CadPartFeature[] = [], prefixEnds = new Map<number, number>();
  const pocketSketches = new Map<number, SketchNode>();
  let hasText = false;
  for (const node of doc.nodes) if (node.kind === 'text' || node.kind === 'text-relief' || (node.kind === 'surface-emboss' && node.text !== undefined) || (node.kind === 'sketch' && (node.profile === 'text' || (node.texts?.length ?? 0) > 0))) { hasText = true; break; }
  // Only this validated document path may remove a linked sweep's marker for kernel conversion.
  const convert = (node: ModelNode, index: number): CadPartFeature[] => {
    if (node.kind !== 'sweep-curve' || !Object.prototype.hasOwnProperty.call(node, 'routeBundleMember')) return featuresOf(node, index, CadPartLimits.features - features.length);
    const snapshot = { ...node };
    delete snapshot.routeBundleMember;
    return featuresOf(snapshot, index, CadPartLimits.features - features.length);
  };
  const pass = (i: number, r: BodyRef) => features.push({ id: id(i), kind: 'translate', target: ref(r), offset: [0, 0, 0] } as CadPartFeature);
  const processNode = (node: ModelNode, i: number): void => {
    if (unresolvedDriven.size > 0) {
      for (const pName of collectReferencedParameterNames(node)) {
        if (unresolvedDriven.has(pName)) {
          throw refusal('BAD_REFERENCE', `Driven dimension "${pName}" is unavailable because its source geometry is suppressed or missing.`);
        }
      }
    }
    if (hasText && features.length > CadPartLimits.features) checkTextExpansion(features);
    prefixEnds.set(i, features.length);
    if (!isBuiltinNodeKind(node.kind)) {
      const rec = node as unknown as Record<string, unknown>;
      const parentRef = rec.parent && typeof rec.parent === 'object' && 'node' in rec.parent && 'side' in rec.parent
        ? (rec.parent as BodyRef)
        : undefined;
      if (node.suppressed) {
        if (parentRef && !gone.has(parentRef.node)) pass(i, parentRef);
        else gone.add(i);
        return;
      }
      if (isPluginNodeRegistered(node.kind)) {
        if (!PartOperationRegistry.has(node.kind)) {
          const spec = getFeatureNodeSpec(node.kind);
          if (spec?.evaluate) {
            registerPartOperation(node.kind, spec.evaluate, { replace: true });
          }
        }
        if (parentRef && gone.has(parentRef.node)) { gone.add(i); return; }
        if (typeof rec.sketch === 'number' && gone.has(rec.sketch)) { gone.add(i); return; }
        const lowered: Record<string, unknown> = { id: id(i), kind: node.kind };
        for (const [k, v] of Object.entries(rec)) {
          if (
            k === 'id' || k === 'kind' || k === 'suppressed' || k === 'rematched'
            || k === 'sigs' || k === 'held' || k === 'bought' || k === 'pluginId' || k === 'fallbackSnapshot'
          ) continue;
          if (k === 'parent' && parentRef) lowered.target = ref(parentRef);
          else if (k === 'sketch' && typeof v === 'number') lowered.sketch = id(v);
          else lowered[k] = v;
        }
        features.push(resolveFeatureDims(lowered as unknown as CadPartFeature));
        return;
      }
      // Missing plugin -> read-only degraded fallback (#3583): never crash sibling features or document evaluation.
      const fallback = rec.fallbackSnapshot as PluginNodeFallbackSnapshot | undefined;
      if (isValidFallbackBrep(fallback?.brep)) {
        features.push({
          id: id(i),
          kind: 'base-feature',
          name: fallback?.name ?? node.kind,
          brep: fallback.brep,
          units: 'mm',
        } as unknown as CadPartFeature);
        return;
      }
      if (parentRef && !gone.has(parentRef.node)) {
        pass(i, parentRef);
        return;
      }
      gone.add(i);
      return;
    }
    if (node.kind === 'driven-sketch') { features.push(...featuresOf(resolveDrivenSketch(node, params), i, CadPartLimits.features - features.length)); return; }
    if (node.kind === 'point-cloud') return;
    if (node.kind === 'skeleton') {
      if (node.suppressed) { gone.add(i); return; }
      if (node.constraints !== undefined) {
        if (!Array.isArray(node.constraints)) throw refusal('SKETCH3D_INPUT', 'skeleton.constraints must be an array');
        if (node.constraints.length) {
          const b = boundConstraints(node.constraints, params);
          const why = boundRefusal(node.points as [number, number, number][], node.segments, b);
          if (why) throw refusal('SKETCH3D_INPUT', `skeleton.${why}`);
        }
      }
      return;
    }
    if (
      node.kind === 'plane-along-path'
      || node.kind === 'tangent-plane'
      || node.kind === 'plane-at-angle'
      || node.kind === 'three-point-plane'
      || node.kind === 'midplane'
      || node.kind === 'offset-plane'
    ) {
      if (node.suppressed) { gone.add(i); return; }
      features.push(resolveFeatureDims(lowerConstructionPlaneFeature(doc, node, i, id, ref, features)));
      return;
    }
    if (node.kind === 'rounded-rectangle-inset') {
      features.push(...featuresOf(resolveRoundedInsetRecipe(doc, i), i, CadPartLimits.features - features.length));
      return;
    }
    if (node.kind === 'carve-views') {
      if (node.suppressed || node.views.some(v => gone.has(v))) { gone.add(i); return; }
      features.push(...featuresOf(node, i, CadPartLimits.features - features.length));
      return;
    }
    if (node.kind === 'region-extrude') {
      if (node.suppressed) { gone.add(i); return; }
      if (features.length + 2 > CadPartLimits.features) throw refusal('LIMIT', 'Extrude region: the native feature limit was reached.');
      const profile = resolveExtrudeRegion(node, doc.nodes, params), feature = id(i), sketch = `${feature}_region`;
      if (sketch.length > 64 || doc.nodes.some((_, index) => id(index) === sketch) || features.some(item => item.id === sketch))
        throw refusal('BAD_REFERENCE', 'Extrude region: the native sketch ID is unavailable.');
      const native = featureOf(profile, i);
      features.push({ ...native, id: sketch }, { id: feature, kind: 'extrude', sketch, height: node.height });
      return;
    }
    if (node.kind === 'revolve' && node.axisRef !== undefined) {
      if (node.suppressed) { gone.add(i); return; }
      const source = linkedRevolveSource(doc, i, node), end = prefixEnds.get(source + 1);
      if (end === undefined || gone.has(source)) throw refusal('BAD_REFERENCE', 'The Revolve axis source is unavailable.');
      const prefix = features.slice(0, end);
      if (hasText) checkTextExpansion(prefix);
      const resolved = { ...node, ...resolveRevolveAxis(doc, i, node, prefix) };
      delete resolved.axisRef;
      features.push(...featuresOf(resolved, i, CadPartLimits.features - features.length));
      return;
    }
    if (node.kind === 'align') {
      if (node.suppressed) {
        if (gone.has(node.parent.node)) gone.add(i);
        else pass(i, node.parent);
      } else features.push(...alignFeatures(doc, node, i, features));
      return;
    }
    if (node.kind === 'place-on-face') {
      if (node.suppressed) {
        if (gone.has(node.parent.node)) gone.add(i);
        else pass(i, node.parent);
      } else {
        if (gone.has(node.parent.node)) throw refusal('BAD_REFERENCE', 'Place on face: the source body is suppressed or missing.');
        features.push(...placeOnFaceFeatures(doc, node, i, features, ref(node.parent)));
      }
      return;
    }
    if (node.kind === 'face-end-extrude') {
      if (node.suppressed) { gone.add(i); return; }
      if (hasText) checkTextExpansion(features);
      const height = faceEndExtrudeHeight(doc, node, features);
      features.push(featureOf({ kind: 'extrude', sketch: node.sketch, height }, i));
      return;
    }
    if (node.kind === 'extrude' && node.cutDepth === 'through') {
      const sketch = pocketSketches.get(node.sketch) ?? doc.nodes[node.sketch] as SketchNode;
      const target = sketch.on!;
      if (node.suppressed || gone.has(target.node)) { gone.add(i); return; }
      if (hasText) checkTextExpansion(features);
      const height = throughCutHeight(doc, features, ref(target), sketch.plane);
      features.push({ id: id(i), kind: 'extrude', sketch: id(node.sketch), height, from: -height });
      return;
    }
    if (node.kind === 'sketch') {
      // (B1: a band sketch is regenerated from its construction sources, parameters resolved, wherever it is evaluated.)
      if (node.pocketFloor !== undefined) {
        const source = pocketFloorSource(doc, i, node);
        const end = source + 1 === i ? features.length : prefixEnds.get(source + 1);
        if (end === undefined || gone.has(source)) throw refusal('BAD_REFERENCE', 'The pocket floor source is unavailable.');
        if (hasText) checkTextExpansion(features.slice(0, end));
        const resolved = resolvePocketFloor(doc, i, node, features.slice(0, end));
        delete resolved.pocketFloor;
        pocketSketches.set(i, resolved);
        current = current.map((item, k) => k === i ? resolved : item);
        features.push(...featuresOf(resolved, i, CadPartLimits.features - features.length));
        return;
      }
      if (node.profile === 'band') {
        const banded = bandProfile(node, params, i);
        features.push(...featuresOf(banded.offsets?.length ? resolveSketchDims(banded, params) : banded, i, CadPartLimits.features - features.length));
        return;
      }
      if (node.offsets?.length) {
        let offsetResolved: SketchNode;
        try {
          offsetResolved = resolveSketchDims(node, params);
        } catch (err) {
          if (isRefusal(err, 'PARAMETER_UNKNOWN')) {
            throw refusal('PARAMETER_UNKNOWN', err.message.replace(/^\[\w+\] the sketch/, `Sketch ${i + 1}`));
          }
          throw err;
        }
        features.push(...featuresOf(offsetResolved, i, CadPartLimits.features - features.length));
        return;
      }
      if (node.association !== undefined) {
        const source = associationSource(doc, i), end = prefixEnds.get(source + 1);
        if (gone.has(source) || end === undefined) throw associationError('the source solid is unavailable in the evaluated prefix.');
        if (hasText) checkTextExpansion(features.slice(0, end));
        const resolved = associativeProfile(doc, i, features.slice(0, end));
        delete resolved.association;
        features.push(...featuresOf(resolved, i, CadPartLimits.features - features.length));
      } else features.push(...featuresOf(node, i, CadPartLimits.features - features.length));
      return;
    }
    if (node.kind === 'project-curve') {
      if (node.suppressed || gone.has(node.parent.node) || (node.sketch !== undefined && gone.has(node.sketch))) { gone.add(i); return; }
      features.push(...featuresOf(node, i, CadPartLimits.features - features.length));
      return;
    }
    if (node.kind === 'fit-mesh-section') {
      if (node.suppressed || gone.has(node.target.node) || (node.planeRef !== undefined && gone.has(node.planeRef))) { gone.add(i); return; }
      features.push(...featuresOf(node, i, CadPartLimits.features - features.length));
      return;
    }
    if (node.kind === 'text' && (node.style === 'single-line' || node.style === 'skeleton')) {
      if (!node.suppressed) textFeatures(node, i, CadPartLimits.features - features.length);
      gone.add(i);
      return;
    }
    if (node.kind === 'surface-emboss') {
      if (node.suppressed) {
        if (gone.has(node.parent.node)) gone.add(i);
        else pass(i, node.parent);
        return;
      }
      if (gone.has(node.parent.node) || (node.sketch !== undefined && gone.has(node.sketch)) || node.sketches?.some(s => gone.has(s))) {
        gone.add(i);
        return;
      }
      features.push(...featuresOf(node, i, CadPartLimits.features - features.length));
      return;
    }
    const boundaryGone = (spec: unknown): boolean => {
      if (!spec || typeof spec !== 'object') return false;
      const obj = spec as Record<string, unknown>;
      if (typeof obj.planeRef === 'number' && gone.has(obj.planeRef)) return true;
      if (typeof obj.constructPoint === 'number' && gone.has(obj.constructPoint)) return true;
      if (obj.constructPoint && typeof obj.constructPoint === 'object' && !Array.isArray(obj.constructPoint)) {
        const cpNode = (obj.constructPoint as { node?: unknown }).node;
        if (typeof cpNode === 'number' && gone.has(cpNode)) return true;
      }
      if (obj.target && typeof obj.target === 'object' && typeof (obj.target as { node?: unknown }).node === 'number') {
        return gone.has((obj.target as { node: number }).node);
      }
      return false;
    };
    const makes = (node.kind === 'text' && node.style !== 'single-line' && node.style !== 'skeleton') || node.kind === 'extrude' || node.kind === 'thin-extrude' || node.kind === 'revolve' || node.kind === 'sweep' || node.kind === 'loft' || node.kind === 'import' || node.kind === 'base-feature' || node.kind === 'mesh' || node.kind === 'subd' || node.kind === 'gear' || node.kind === 'internal-gear' || node.kind === 'bevel-gear' || node.kind === 'worm' || node.kind === 'worm-wheel' || node.kind === 'spring' || node.kind === 'cam' || node.kind === 'pipe-flange' || node.kind === 'lobed-knob' || node.kind === 'ratchet-wheel' || node.kind === 'geneva-wheel' || node.kind === 'handwheel' || node.kind === 'eye-bolt' || node.kind === 'shaft-collar' || node.kind === 'bellcrank' || node.kind === 't-slot-nut' || node.kind === 'clevis-fork' || node.kind === 'turnbuckle' || node.kind === 'jaw-coupling' || node.kind === 'pillow-block' || node.kind === 'frame-corner-bracket' || node.kind === 'wing-nut' || node.kind === 'rod-end' || node.kind === 'sprocket' || node.kind === 'pulley' || node.kind === 'belt' || node.kind === 'coupling' || node.kind === 'connector-body' || node.kind === 'gusset' || node.kind === 'end-cap' || (node.kind === 'frame-base-plate' && !node.join) || (node.kind === 'frame-lug' && !node.join) || (node.kind === 'frame-clamp' && !node.join) || (node.kind === 'frame-splice' && !node.join) || node.kind === 'weld-bead' || node.kind === 'shaft' || node.kind === 'key' || node.kind === 'retaining-ring' || node.kind === 'pin' || node.kind === 'bearing' || node.kind === 'oring' || node.kind === 'rack' || node.kind === 'library' || node.kind === 'thread' || node.kind === 'sweep-curve' || (node.kind === 'thicken' && !node.parent) || node.kind === 'band-surface' || node.kind === 'blend-surface' || node.kind === 'surface-patch' || node.kind === 'network-surface' || node.kind === 'surface-extrude' || node.kind === 'surface-revolve' || node.kind === 'rail-revolve' || node.kind === 'surface-loft' || node.kind === 'surface-sweep' || node.kind === 'offset-surface' || node.kind === 'ruled-surface' || node.kind === 'boundary-fill' || node.kind === 'sew' || node.kind === 'sheet-base' || node.kind === 'sheet-contour' || node.kind === 'sheet-lofted-flange' || (node.kind === 'sheet-path-flange' && !node.parent) || node.kind === 'frame-member' || node.kind === 'frame';
    if (node.kind === 'extrude' && (node.op && node.op !== 'new' || node.fromObject || node.to)) {
      const missingRef = gone.has(node.sketch) || boundaryGone(node.fromObject) || boundaryGone(node.to);
      if (node.suppressed || missingRef) {
        if (node.op && node.op !== 'new' && node.target && !gone.has(node.target.node)) pass(i, node.target);
        else gone.add(i);
        return;
      }
      if (node.op && node.op !== 'new' && node.target && gone.has(node.target.node)) { gone.add(i); return; }
    }
    if (node.kind === 'thin-extrude') {
      const missingRef = (node.sketch !== undefined && gone.has(node.sketch))
        || (node.planeRef !== undefined && gone.has(node.planeRef))
        || (node.toObject?.kind === 'plane' && gone.has(node.toObject.planeRef))
        || (node.toObject?.kind === 'body' && gone.has(node.toObject.target.node));
      if (node.suppressed || missingRef) {
        if (node.op && node.op !== 'new' && node.target && !gone.has(node.target.node)) pass(i, node.target);
        else gone.add(i);
        return;
      }
      if (node.op && node.op !== 'new' && node.target && gone.has(node.target.node)) { gone.add(i); return; }
      if (node.sketch !== undefined && node.edgeIndices?.length) {
        const src = (pocketSketches.get(node.sketch) ?? doc.nodes[node.sketch]) as SketchEdgeSource | undefined;
        if (!src || (src.kind !== 'sketch' && src.kind !== 'driven-sketch')) {
          throw refusal('BAD_REFERENCE', 'Thin extrude edge selection requires a valid 2D sketch node.');
        }
        const extracted = extractSketchEdgeChain(src, node.edgeIndices, params);
        if (extracted.kind === 'open-sketch') {
          if (features.length + 2 > CadPartLimits.features) {
            throw refusal('LIMIT', 'Thin extrude: the native feature limit was reached.');
          }
          const feature = id(i);
          const edgeSketchId = `${feature}_edges`;
          const nativeSketch = resolveFeatureDims(featureOf(extracted.sketch, i));
          const nativeThin = convert(node, i).map(f => ({ ...f, sketch: edgeSketchId }));
          features.push({ ...nativeSketch, id: edgeSketchId }, ...nativeThin);
          return;
        }
      }
      features.push(...convert(node, i));
      return;
    }
    if (node.kind === 'union' && node.bossPattern !== undefined && !node.suppressed) assertJoinedBossPattern(doc, node);
    if (node.kind === 'tab-and-slot' || node.kind === 'finger-joint') {
      const ga = gone.has(node.plateA.node), gb = gone.has(node.plateB.node);
      if (ga || gb) { gone.add(i); return; }
      const lowered = featuresOf(node, i, CadPartLimits.features - features.length);
      features.push(...(node.suppressed ? lowered.map(lf => ({ ...lf, bypass: true }) as CadPartFeature) : lowered));
      return;
    }
    const two = node.kind === 'union' || node.kind === 'intersect' ? [node.left, node.right] : node.kind === 'difference' ? [node.parent, node.tool] : null;
    if (two) {
      const [a, b] = two, ga = gone.has(a.node), gb = gone.has(b.node);
      // (Suppressed, a Boolean keeps its first body as it was.)
      if (node.suppressed) { if (ga) gone.add(i); else pass(i, a); return; }
      if (ga && gb) { gone.add(i); return; }
      if (node.kind === 'difference') { if (ga) { gone.add(i); return; } if (gb) { pass(i, a); return; } }
      else if (node.kind === 'intersect') { if (ga || gb) { gone.add(i); return; } }
      else if (ga || gb) { pass(i, ga ? b : a); return; }
      features.push(...featuresOf(node, i, CadPartLimits.features - features.length)); return;
    }
    if (makes) {
      // (A library part added to a body, suppressed or its body gone: the body passes on as it was, or is gone.)
      if (node.kind === 'library' && node.addTo) { if (gone.has(node.addTo.node)) { gone.add(i); return; } if (node.suppressed) { pass(i, node.addTo); return; } features.push(...featuresOf(node, i, CadPartLimits.features - features.length)); return; }
      // (A band whose either body is gone or suppressed is gone, as a Boolean's.)
      if ((node.kind === 'band-surface' || node.kind === 'blend-surface') && (node.suppressed || gone.has(node.a.parent.node) || gone.has(node.b.parent.node))) { gone.add(i); return; }
      if (node.kind === 'network-surface' && (node.suppressed || [...(node.uSides ?? []), ...(node.vSides ?? [])].some(s => gone.has(s.parent.node)))) { gone.add(i); return; }
      if (node.kind === 'surface-patch' && (node.suppressed || (node.sides ?? []).some(s => gone.has(s.parent.node)))) { gone.add(i); return; }
      if (node.kind === 'surface-extrude') {
        const missing = node.sketch !== undefined ? gone.has(node.sketch) : node.parent ? gone.has(node.parent.node) : true;
        if (node.suppressed || missing) { gone.add(i); return; }
        if (node.sketch !== undefined && node.edgeIndices?.length) {
          const src = (pocketSketches.get(node.sketch) ?? doc.nodes[node.sketch]) as SketchEdgeSource | undefined;
          if (!src || (src.kind !== 'sketch' && src.kind !== 'driven-sketch')) {
            throw refusal('BAD_REFERENCE', 'Surface extrude edge selection requires a valid 2D sketch node.');
          }
          const extracted = extractSketchEdgeChain(src, node.edgeIndices, params);
          if (extracted.kind === 'open-sketch') {
            if (features.length + 2 > CadPartLimits.features) {
              throw refusal('LIMIT', 'Surface extrude: the native feature limit was reached.');
            }
            const feature = id(i);
            const edgeSketchId = `${feature}_edges`;
            const nativeSketch = resolveFeatureDims(featureOf(extracted.sketch, i));
            const nativeSurf = convert(node, i).map(f => ({ ...f, sketch: edgeSketchId }));
            features.push({ ...nativeSketch, id: edgeSketchId }, ...nativeSurf);
            return;
          }
        }
        if (node.parent && node.edges?.length && (node.direction === 'symmetric' || node.direction === 'two')) {
          if (features.length + 2 > CadPartLimits.features) {
            throw refusal('LIMIT', 'Surface extrude: the native feature limit was reached.');
          }
          const feature = id(i);
          const rawId = `${feature}_raw`;
          const dist1 = dimNumber(node.distance, params);
          const dist2 = node.direction === 'symmetric' ? dist1 / 2 : dimNumber(node.distance2 ?? node.distance, params);
          const totalLen = node.direction === 'symmetric' ? dist1 : dist1 + dist2;
          const dirVec = node.directionAxis === 'x'
            ? [1, 0, 0] as [number, number, number]
            : node.directionAxis === 'y'
              ? [0, 1, 0] as [number, number, number]
              : node.directionAxis === 'z'
                ? [0, 0, 1] as [number, number, number]
                : Array.isArray(node.directionAxis)
                  ? [...node.directionAxis] as [number, number, number]
                  : [0, 0, 1] as [number, number, number];
          const uDir = unit(dirVec);
          const shift: [number, number, number] = [-uDir[0] * dist2, -uDir[1] * dist2, -uDir[2] * dist2];
          const rawRuled = resolveFeatureDims(featureOf({
            ...node,
            direction: 'one',
            directionAxis: uDir,
            distance: totalLen,
            flip: false,
          }, i));
          features.push(
            { ...rawRuled, id: rawId },
            { id: feature, kind: 'translate', target: rawId, offset: shift } as unknown as CadPartFeature,
          );
          return;
        }
        features.push(...convert(node, i));
        return;
      }
      if (node.kind === 'revolve' && (node.suppressed || gone.has(node.sketch) || boundaryGone(node.fromObject) || boundaryGone(node.to))) { gone.add(i); return; }
      if (node.kind === 'surface-revolve' && (node.suppressed || gone.has(node.sketch))) { gone.add(i); return; }
      if (node.kind === 'rail-revolve' && (node.suppressed || gone.has(node.profile) || gone.has(node.rail))) { gone.add(i); return; }
      if (node.kind === 'surface-loft' && (node.suppressed || node.sections.some(s => gone.has(s)))) { gone.add(i); return; }
      if (node.kind === 'surface-sweep' && (node.suppressed || gone.has(node.profile) || gone.has(node.path))) { gone.add(i); return; }
      if (node.kind === 'sheet-lofted-flange' && (node.suppressed || gone.has(node.sketchA) || gone.has(node.sketchB))) { gone.add(i); return; }
      if (node.kind === 'offset-surface' && (node.suppressed || gone.has(node.parent.node))) { gone.add(i); return; }
      if (node.kind === 'ruled-surface' && (node.suppressed || (node.parent && gone.has(node.parent.node)))) { gone.add(i); return; }
      if (node.kind === 'boundary-fill' && (node.suppressed || node.tools.some(t => t.kind === 'body' && gone.has(t.target.node)))) { gone.add(i); return; }
      if (node.kind === 'sew' && (node.suppressed || node.targets?.some(t => gone.has(t.node)))) { gone.add(i); return; }
      if (node.kind === 'weld-bead' && (gone.has(node.frame) || ('gusset' in node.on && gone.has(node.on.gusset)) || ('cap' in node.on && gone.has(node.on.cap)))) { gone.add(i); return; }
      if (node.suppressed || ('from' in node && Array.isArray(node.from) && node.from.some(p => gone.has(p))) || ((node.kind === 'gear' || node.kind === 'rack' || node.kind === 'bevel-gear' || node.kind === 'worm') && node.mesh && gone.has(node.mesh.gear)) || (node.kind === 'sheet-path-flange' && node.sketch !== undefined && gone.has(node.sketch))) { gone.add(i); return; }
      features.push(...convert(node, i)); return;
    }
    if (node.kind === 'rib' && !node.suppressed && Object.hasOwn(node, 'sigs')) {
      const corners = resolveAttachedRib(doc, node, i, features);
      features.push(resolveFeatureDims(featureOf({ ...node, ...corners }, i)));
      return;
    }
    // Active cut patterns, ribs and reliefs must reach kernel source admission even when their parent is gone.
    // Suppressing the pattern itself keeps the ordinary parent pass-through below.
    if ((node.kind === 'fill-feature-pattern' || node.kind === 'curve-feature-pattern' || node.kind === 'linear-feature-pattern' || node.kind === 'rectangular-feature-pattern' || node.kind === 'rib' || node.kind === 'rectangular-relief' || node.kind === 'text-relief') && !node.suppressed) { features.push(...featuresOf(node, i, CadPartLimits.features - features.length)); return; }
    const parent = (node as { parent: BodyRef }).parent;
    if (node.kind === 'replace-face' && !node.suppressed) {
      if (hasText) checkTextExpansion(features);
      const plane = resolveReplacementPlane(doc, node, features);
      features.push({ id: id(i), kind: 'replace-face', target: ref(node.parent), face: node.faces[0], plane, ...expectOf(node, node.faces) });
      return;
    }
    if (node.kind === 'offset-face' && node.target && !node.suppressed) {
      if (hasText) checkTextExpansion(features);
      const { target, ...recipe } = node;
      const distance = resolveOffsetPlaneDistance(doc, target, recipe, features);
      features.push(featureOf({ ...recipe, distance }, i));
      return;
    }
    if (gone.has(parent.node)) { gone.add(i); return; }
    if (node.kind === 'trim-surface' && !node.suppressed && node.tool.kind === 'body' && gone.has(node.tool.target.node)) { pass(i, parent); return; }
    if (node.suppressed) { pass(i, parent); return; }
    if (node.kind === 'hole' && (boundaryGone(node.fromObject) || boundaryGone(node.to))) { pass(i, parent); return; }
    if (node.kind === 'profile-relief' && node.sketches.some(s => gone.has(s))) { gone.add(i); return; }
    if (node.kind === 'sheet-bead' && node.sketch !== undefined && gone.has(node.sketch)) { gone.add(i); return; }
    if (node.kind === 'sheet-perforate' && ((node.boundarySketch !== undefined && gone.has(node.boundarySketch)) || (node.sketch !== undefined && gone.has(node.sketch)))) { gone.add(i); return; }
    if (node.kind === 'cell-grid' && ((node.sketch !== undefined && gone.has(node.sketch)) || (node.cellSketch !== undefined && gone.has(node.cellSketch)))) { pass(i, parent); return; }
    features.push(...featuresOf(node, i, CadPartLimits.features - features.length));
  };
  const resolveDrivenAfter = (i: number, node: ModelNode): void => {
    const due = drivenPlan.byNode.get(i);
    if (!due?.length) return;
    let prefixSnap: CadPartSnapshot | null = null;
    for (const entry of due) {
      if (entry.spec.kind === 'sketch-reference') {
        if (node.kind !== 'sketch' || node.suppressed || gone.has(i)) {
          unresolvedDriven.add(entry.name);
          continue;
        }
        try {
          const resolvedSketch = resolveSketchDims(node, workingParams);
          const value = measureSketchReferenceFromNode(resolvedSketch, entry.spec.ref);
          if (value === null || !Number.isFinite(value)) {
            unresolvedDriven.add(entry.name);
            continue;
          }
          workingParams[entry.name] = value;
          resolvedDrivenCount++;
        } catch {
          unresolvedDriven.add(entry.name);
        }
        continue;
      }
      if (entry.producers.some(p => gone.has(p))) {
        unresolvedDriven.add(entry.name);
        continue;
      }
      if (!prefixSnap) {
        if (hasText) checkTextExpansion(features);
        prefixSnap = evaluateCadPart({
          format: 'barocss-cad-part',
          version: 1,
          units: 'mm',
          parameters: { ...workingParams },
          features: [...features],
        });
      }
      const value = evaluateModelDrivenFromSnapshot(doc, entry, prefixSnap);
      if (value === null || !Number.isFinite(value)) {
        unresolvedDriven.add(entry.name);
        continue;
      }
      workingParams[entry.name] = value;
      resolvedDrivenCount++;
    }
  };
  doc.nodes.forEach((node, i) => {
    if (i >= limit) return;
    processNode(node, i);
    resolveDrivenAfter(i, node);
  });
  // Derived weld bodies follow authored nodes. Each retry sends the complete remaining per-frame manifest across authored and record beads.
  const active = beadsOf(limit < doc.nodes.length ? prefixDoc(doc, limit) : doc, gone).filter(b => !refusedBeads.has(b.key));
  for (const b of active) features.push(b.feature);
  if (doc.frames?.beadOwnership) {
    type EndpointBeadFeature = Extract<CadPartFeature, { kind: 'weld-bead' }> & { on: { member: number; end: 'start' | 'end' } };
    const byFrame = new Map<string, EndpointBeadFeature[]>();
    for (const f of features) {
      if (f.kind === 'weld-bead' && 'member' in f.on) {
        let list = byFrame.get(f.frame);
        if (!list) byFrame.set(f.frame, list = []);
        list.push(f as EndpointBeadFeature);
      }
    }
    for (let k = 0; k < features.length; k++) {
      const f = features[k];
      if (f.kind !== 'weld-bead' || !('member' in f.on)) continue;
      const joints = (byFrame.get(f.frame) ?? [])
        .map(x => ({ ...x.on, leg: x.leg }))
        .sort((a, b) => a.member - b.member || (a.end === b.end ? 0 : a.end === 'start' ? -1 : 1));
      features[k] = { ...f, sharing: { ...doc.frames.beadOwnership, joints } };
    }
  }
  if (hasText) checkTextExpansion(features);
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: resolvedDrivenCount > 0 ? workingParams : doc.parameters, features };
}

// ——— FRk2 (D166), the outer lane's side: an O118 weld record → the kernel's `weld-bead` feature. A record whose kind is
// a fillet (set, or unset: a butt's or a face's default) and whose size is set makes a bead of that leg:
//   - `<member>.<end>` (a butt, an on-face end, a mitre set to fillet): `on: { member: k, end }` on its frame (the body
//     key's side part<k>, or 'solid' for a frame of one member: k = 0); `inner` as the record says;
//   - `<gusset>.<member>`: `on: { gusset }` (its frame the gusset's); `<cap>.<member>`: `on: { cap }`.
// A local refusal removes that bead; a structured shared refusal removes its complete Kernel-proved component.
// An unbounded shared failure propagates. Reasons remain on the authored joints (`beadRefusal`).
// A record with no kind set on a mitre or a cap (a groove or a corner weld by default) is no bead:
// the kernel's BEAD_KIND there is kept quiet.
type WeldRecordLike = { joint: string; kind?: 'fillet' | 'butt'; size?: number; inner?: boolean };
export interface BeadFeature { key: string; joint: string; quiet: boolean; feature: Extract<CadPartFeature, { kind: 'weld-bead' }> }
/**
 * A joint's bead feature id: `bead_` and, for a member's end, the joint id; for a plate's seam, the plate's key — the
 * kernel welds all of a gusset's (or a cap's) seams in one bead, so its joints share it.
 */
export function beadIdOf(joint: string): string {
  const plate = /\.(start|end)$/.test(joint) ? joint : joint.slice(0, Math.max(0, joint.indexOf('.'))) || joint;
  return `bead_${plate.replace(/[^A-Za-z0-9_-]/g, '_')}`.slice(0, 64);
}
/** The bead each fillet record with a size makes (`gone`: nodes whose bodies are gone or suppressed). */
export function beadsOf(doc: StudioDoc, gone: ReadonlySet<number> = new Set()): BeadFeature[] {
  assertRouteBundleDocument(doc);
  const records = (doc.frames?.welds ?? []) as readonly WeldRecordLike[];
  if (!records.length) return [];
  const out: BeadFeature[] = [], nodes = doc.nodes;
  let input: string | undefined;
  for (const r of records) {
    if (r.kind === 'butt' || r.size === undefined) continue;
    let feature: Record<string, unknown> | null = null, owner = -1, plate = -1;
    const end = /^(.+)\.(start|end)$/.exec(r.joint);
    if (end) {
      const at = bodyNodeOf(nodes, end[1]), k = at?.side === 'solid' ? 0 : Number(/^part(\d+)$/.exec(at?.side ?? '')?.[1] ?? NaN);
      if (!at || nodes[at.node]?.kind !== 'frame' || !Number.isInteger(k)) continue;
      owner = at.node;
      feature = { frame: featureId(nodes, at.node), on: { member: k, end: end[2] }, ...(r.inner ? { inner: true } : {}) };
    } else {
      const dot = r.joint.indexOf('.'), at = dot > 0 ? bodyNodeOf(nodes, r.joint.slice(0, dot)) : null, n = at ? nodes[at.node] : undefined;
      if (!at || (n?.kind !== 'gusset' && n?.kind !== 'end-cap')) continue;
      plate = at.node; owner = n.frame;
      feature = { frame: featureId(nodes, n.frame), on: n.kind === 'gusset' ? { gusset: featureId(nodes, at.node) } : { cap: featureId(nodes, at.node) } };
    }
    if (owner < 0 || gone.has(owner) || (plate >= 0 && gone.has(plate)) || nodes[owner]?.suppressed) continue;
    const f = { id: beadIdOf(r.joint), kind: 'weld-bead', ...feature, leg: r.size } as BeadFeature['feature'];
    // (A plate's seams share one bead: its first record's.)
    if (out.some(x => x.feature.id === f.id)) continue;
    // Keep the full authored evaluation context even when retry removes failed Kernel features.
    input ??= canonical(modelContent(doc));
    const key = `${canonical(f)}\u0000${input}`;
    out.push({ key, joint: r.joint, quiet: r.kind === undefined, feature: f });
  }
  return out;
}
/** Beads the kernel refused, by key: the reason, and whether it is kept quiet (a mitre's or a cap's default). */
const refusedBeads = new Map<string, { reason: string; component?: BeadSharedComponent }>();
/** A refusal kept quiet: BEAD_KIND on a record with no kind set — a mitre's groove weld or a cap's corner weld by default. */
const quietOf = (b: BeadFeature, reason: string) => b.quiet && /\[BEAD_KIND\][^\n]*(is mitred|sits flush)/.test(reason);
/** A joint's bead refusal in this document (null: none, or none refused). */
/** The document as the evaluation keys its beads: shop rows resolved into the parts, skeletons solved (O168). */
const evaluatedViews = new WeakMap<StudioDoc, StudioDoc>();
/** The tree with its skeletons solved; one that is refused, the tree as it is (its refusal is the evaluation's). */
function solvedView(tree: StudioDoc): StudioDoc {
  try { return resolveSkeletons(tree).doc; } catch (e) { if (isRefusal(e, ...SKELETON_CODES)) return tree; throw e; }
}
function evaluatedView(doc: StudioDoc): StudioDoc {
  const had = evaluatedViews.get(doc); if (had) return had;
  const tree = resolveShopTree(doc), view = solvedView(tree);
  evaluatedViews.set(doc, view);
  return view;
}
function refusalIn(doc: StudioDoc, id: string): { reason: string; quiet: boolean; component?: BeadSharedComponent } | null {
  for (const b of beadsOf(withIds(doc))) if (b.feature.id === id) { const refusal = refusedBeads.get(b.key); return refusal === undefined ? null : { ...refusal, quiet: quietOf(b, refusal.reason) }; }
  return null;
}
export function beadRefusal(doc: StudioDoc, joint: string): { reason: string; quiet: boolean; component?: BeadSharedComponent } | null {
  // (O168, F7: the evaluation keys a refusal by the resolved document — with placed parts, their inherited rows make it
  // differ from the authored one — so it is looked up there first, then as authored (the section and face readers).)
  const id = beadIdOf(joint);
  return refusalIn(evaluatedView(doc), id) ?? refusalIn(doc, id);
}
function recordBeadRefusalForRetry(doc: StudioDoc, cause: unknown, tries: number): void {
  const all = beadsOf(withIds(doc)), f = cause instanceof CadPartError ? cause.feature : null, b = f && f.startsWith('bead_') ? all.find(x => x.feature.id === f) : undefined;
  if (!b || refusedBeads.has(b.key) || tries > 64) throw cause;
  const reason = String((cause as Error).message).replace(/^[^:]*: /, ''), component = cause instanceof CadPartError ? cause.sharedComponent : undefined;
  if (component) {
    const refs = Array.from(component.joints ?? []);
    if (refs.length < 2 || refs.some(r => !r || !Number.isInteger(r.member) || r.member < 0 || (r.end !== 'start' && r.end !== 'end'))) throw cause;
    const ids = new Set(refs.map(r => `${r.member}.${r.end}`));
    const group = all.filter(x => x.feature.frame === component.frame && 'member' in x.feature.on && ids.has(`${x.feature.on.member}.${x.feature.on.end}`));
    if (ids.size !== refs.length || group.length !== refs.length || !group.includes(b) || group.some(x => refusedBeads.has(x.key))) throw cause;
    for (const peer of group) refusedBeads.set(peer.key, { reason, component });
  } else {
    // Global sharing failures do not establish a safe subset. Never invent a component from the manifest.
    if (/\[BEAD_SHARED_(CONTEXT|UNSUPPORTED)\]/.test(reason)) throw cause;
    refusedBeads.set(b.key, { reason });
  }
}

/**
 * Retry only a proved local refusal. Shared components are removed atomically; unbounded shared errors propagate.
 */
export function withBeadRetry<T>(doc: StudioDoc, build: (part: CadPartDocument) => T): T {
  for (let tries = 0; ; tries++) {
    const part = toPartDocument(doc);
    try { return build(part); } catch (cause) { recordBeadRefusalForRetry(doc, cause, tries); }
  }
}

/** Asynchronous counterpart to `withBeadRetry` for cooperative worker evaluation. */
export async function withBeadRetryAsync<T>(doc: StudioDoc, build: (part: CadPartDocument) => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries++) {
    const part = toPartDocument(doc);
    try { return await build(part); } catch (cause) { recordBeadRefusalForRetry(doc, cause, tries); }
  }
}

function prepareSnapshotSource(source: StudioDoc): StudioDoc {
  assertRouteBundleDocument(source);
  source = resolveShopTree(source);
  // (Geometry is always built from the solved skeletons, here, whoever calls; provenance — exportStudioStep's source revision —
  // is always the authored document's, the one a saved file hashes to. Both on purpose: see test/r4-skeletons.test.ts.)
  source = resolveSkeletons(source).doc;
  bearingDependencyKey(source);
  return source;
}

function excludeSplitOutputs(source: StudioDoc, nativeSnapshot: CadPartSnapshot): CadPartSnapshot {
  // Keep kernel topology intact; exclude only the exact unconsumed native output of a chosen Split.
  const excluded = new Set(source.nodes.flatMap((node, i) => node.kind === 'split' && node.outputSide && !node.suppressed
    ? [`${featureId(source.nodes, i)}/${node.outputSide === 'negative' ? 1 : 0}`] : []));
  return excluded.size ? { ...nativeSnapshot, outputs: nativeSnapshot.outputs.filter(output => !excluded.has(output.id)) } : nativeSnapshot;
}

function computeBearingHousingReport(
  source: StudioDoc,
  i: number,
  n: Extract<ModelNode, { kind: 'bearing' }>,
  ref: NonNullable<ReturnType<typeof bearingHousingRef>>,
  context: NonNullable<ReturnType<typeof bearingContextOf>>,
  target: ReturnType<typeof bearingHousingTarget>,
  targetSnapshot: CadPartSnapshot,
  shaftSnapshot: CadPartSnapshot,
): BearingReport {
  const output = targetSnapshot.outputs.find(o => bodyKeyOf(o.id, target.doc.nodes) === ref.body);
  if (!output || output.representation === 'faceted') throw refusal('BEARING_HOUSING_REFERENCE', `${ref.part}/${ref.body} is not a current exact housing body`);
  const shaftNode = source.nodes[n.shaft];
  if (shaftNode?.kind !== 'shaft') throw refusal('BEARING_HOUSING_REFERENCE', 'the linked bearing needs its actual shaft feature');
  const shaft = shaftSnapshot.outputs.find(o => o.id === featureId(source.nodes, n.shaft));
  if (!shaft?.shaft) throw refusal('BEARING_HOUSING_REFERENCE', 'the current shaft body is missing');
  const row = source.bearings?.rows.find(r => r.id === n.row);
  if (!row) throw refusal('BEARING_ROW_UNKNOWN', `no current row ${n.row}`);
  const angle = (shaftNode.rotation ?? 0) * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
  return bearingInExternalHousing({ row, shaft: { report: shaft.shaft, brep: shaft.brep, place: { matrix: [c, -s, 0, s, c, 0, 0, 0, 1], offset: [shaftNode.center[0], shaftNode.center[1], shaftNode.from ?? 0] } }, ownerPose: context.ownerPose, target: { brep: output.brep, pose: target.pose }, step: n.step, against: n.against, id: featureId(source.nodes, i), ...(n.shaftClass || n.housingClass ? { fit: { tables: source.fits?.tables ?? [], ...(n.shaftClass ? { shaft: n.shaftClass } : {}), ...(n.housingClass ? { housing: n.housingClass } : {}) } } : {}) }).report;
}

function applyBearingReports(source: StudioDoc, snapshot: CadPartSnapshot, reports: Map<number, BearingReport>): CadPartSnapshot {
  if (!reports.size) return snapshot;
  const outputs = snapshot.outputs.map(o => {
    if (!o.bearing) return o;
    let i = nodeIndexOf(source.nodes, o.id.split('/')[0]);
    const seen = new Set<number>();
    while (i >= 0 && !seen.has(i)) {
      seen.add(i); const report = reports.get(i); if (report) return { ...o, bearing: report };
      const node = source.nodes[i]; if (!node || !('parent' in node) || !node.parent) break;
      i = node.parent.node;
    }
    return o;
  });
  return { ...snapshot, outputs };
}

/** The existing native snapshot plus current cross-part housing checks, without changing authored geometry. */
export function partSnapshot(doc: StudioDoc, build: (part: CadPartDocument) => CadPartSnapshot = p => evaluateCadPart(p)): CadPartSnapshot {
  const taken = new Map<string, CadPartSnapshot>();
  const read = (source: StudioDoc, make: (part: CadPartDocument) => CadPartSnapshot): CadPartSnapshot => {
    source = prepareSnapshotSource(source);
    const context = bearingContextOf(source), snapshot = excludeSplitOutputs(source, withBeadRetry(source, make)), reports = new Map<number, BearingReport>();
    for (const [i, n] of source.nodes.entries()) {
      const ref = bearingHousingRef(n); if (!ref || n.kind !== 'bearing' || n.suppressed) continue;
      if (!context) throw refusal('BEARING_HOUSING_REFERENCE', 'missing current assembly context');
      const target = bearingHousingTarget(source, ref);
      let targetSnapshot = taken.get(target.part);
      if (!targetSnapshot) {
        targetSnapshot = read(withBearingContext(target.doc, { ...context, owner: target.part, ownerPose: target.pose }), p => evaluateCadPart(p));
        taken.set(target.part, targetSnapshot);
      }
      const shaftNode = source.nodes[n.shaft];
      if (shaftNode?.kind !== 'shaft') throw refusal('BEARING_HOUSING_REFERENCE', 'the linked bearing needs its actual shaft feature');
      const shaftSnapshot = withBeadRetry(prefixDoc(source, n.shaft + 1), p => evaluateCadPart(p));
      reports.set(i, computeBearingHousingReport(source, i, n as Extract<ModelNode, { kind: 'bearing' }>, ref, context, target, targetSnapshot, shaftSnapshot));
    }
    return applyBearingReports(source, snapshot, reports);
  };
  return read(doc, build);
}

/** Asynchronous counterpart to `partSnapshot` for yieldable worker evaluation. */
export async function partSnapshotAsync(
  doc: StudioDoc,
  build: (part: CadPartDocument) => Promise<CadPartSnapshot> = p => evaluateCadPartAsync(p),
  yieldTick?: () => Promise<void>,
): Promise<CadPartSnapshot> {
  const taken = new Map<string, CadPartSnapshot>();
  const read = async (source: StudioDoc, make: (part: CadPartDocument) => Promise<CadPartSnapshot>): Promise<CadPartSnapshot> => {
    source = prepareSnapshotSource(source);
    const context = bearingContextOf(source), snapshot = excludeSplitOutputs(source, await withBeadRetryAsync(source, make)), reports = new Map<number, BearingReport>();
    for (const [i, n] of source.nodes.entries()) {
      const ref = bearingHousingRef(n); if (!ref || n.kind !== 'bearing' || n.suppressed) continue;
      if (!context) throw refusal('BEARING_HOUSING_REFERENCE', 'missing current assembly context');
      const target = bearingHousingTarget(source, ref);
      let targetSnapshot = taken.get(target.part);
      if (!targetSnapshot) {
        targetSnapshot = await read(withBearingContext(target.doc, { ...context, owner: target.part, ownerPose: target.pose }), p => evaluateCadPartAsync(p, undefined, undefined, yieldTick));
        taken.set(target.part, targetSnapshot);
      }
      const shaftNode = source.nodes[n.shaft];
      if (shaftNode?.kind !== 'shaft') throw refusal('BEARING_HOUSING_REFERENCE', 'the linked bearing needs its actual shaft feature');
      const shaftSnapshot = await withBeadRetryAsync(prefixDoc(source, n.shaft + 1), p => evaluateCadPartAsync(p, undefined, undefined, yieldTick));
      reports.set(i, computeBearingHousingReport(source, i, n as Extract<ModelNode, { kind: 'bearing' }>, ref, context, target, targetSnapshot, shaftSnapshot));
    }
    return applyBearingReports(source, snapshot, reports);
  };
  return read(doc, build);
}

/** Studio body key of a kernel output id (`nodes`: to tell an imported file's solids from a split's halves). */
export const bodyKeyOf = (outputId: string, nodes?: readonly ModelNode[]) => {
  const m = /^([^/]+)(?:\/(\d+))?$/.exec(outputId);
  if (!m) return outputId;
  // (The node whose id the output carries; without the nodes, an id `n<i>` reads as node i.)
  // (Keyed by the id's serial, `b<k>` for `n<k>`, see ids.ts; the node only tells a file's solids from a split's halves.)
  const k = serialOf(m[1]), i = nodes ? nodeIndexOf(nodes, m[1]) : k;
  if (!(k >= 0)) return outputId;
  // (An assembly cut's difference is the body it cuts: the key that body has, engine/ids.ts.)
  if (nodes && m[2] === undefined && isAssemblyCut(nodes[i])) return bodyKeyFor(nodes, i);
  if (m[2] !== undefined && (nodes?.[i]?.kind === 'import' || nodes?.[i]?.kind === 'separate' || nodes?.[i]?.kind === 'unstitch-surface' || nodes?.[i]?.kind === 'mesh' || nodes?.[i]?.kind === 'frame' || nodes?.[i]?.kind === 'linear-pattern' || nodes?.[i]?.kind === 'curve-body-pattern' || nodes?.[i]?.kind === 'tab-and-slot' || nodes?.[i]?.kind === 'finger-joint')) return `b${k}_part${m[2]}`;
  return m[2] === undefined ? `b${k}` : `b${k}_${m[2] === '0' ? 'negative' : 'positive'}`;
};

/**
 * A mesh node's arrays as typed arrays: from the blob store when the node names blobs (M1), else made once per
 * inline node array (R3.2). The kernel takes them without copying, freezing or writing them into its reuse key (it
 * hashes each array object once); a blob or a node's arrays never change.
 */
const typedMeshes = new WeakMap<readonly number[], { positions: Float64Array; indices: Uint32Array }>();
function meshArrays(node: { positions?: number[]; indices?: number[]; blob?: { positions: string; indices: string } }): { positions: Float64Array | Float32Array; indices: Uint32Array } {
  if (node.blob) {
    // (Single-precision positions as stored: the kernel widens them when it reads them, D45.)
    const p = getBlob(node.blob.positions), i = getBlob(node.blob.indices);
    if (!(p instanceof Float64Array || p instanceof Float32Array) || !(i instanceof Uint32Array)) throw refusal('MESH_NOT_LOADED', `The mesh's data (${(p ? node.blob.indices : node.blob.positions).slice(0, 12)}…) is not loaded: open the file it was saved in again`);
    return { positions: p, indices: i };
  }
  const P = node.positions ?? [], I = node.indices ?? [];
  let t = typedMeshes.get(P);
  if (!t || t.indices.length !== I.length) { t = { positions: Float64Array.from(P), indices: Uint32Array.from(I) }; typedMeshes.set(P, t); }
  return t;
}
/** A repair's fill patches (its faces of their own) and, when it could not close the mesh, a sheet said so (D47). */
function repaired(r: { result: { fill: string }; report: { closed: boolean } }): { groups?: Int32Array; open?: true } {
  const fill = getBlob(r.result.fill);
  return { ...(fill instanceof Int32Array ? { groups: fill } : {}), ...(r.report.closed ? {} : { open: true as const }) };
}

/** A gear node's helix: its own, or — meshing — the other gear's angle with the opposite hand; inside a ring, the ring's own (one hand, R12b.2a). None: spur. */
export function helixOf(node: Extract<ModelNode, { kind: 'gear' }>, nodes: readonly ModelNode[]): { angle: number; hand: 'right' | 'left' } | null {
  if (node.mesh) {
    const other = nodes[node.mesh.gear];
    if (other?.kind === 'internal-gear') return other.helixAngle ? { angle: other.helixAngle, hand: other.hand ?? 'right' } : null;
    const h = other?.kind === 'gear' && other !== node ? helixOf(other, nodes) : null;
    return h ? { angle: h.angle, hand: h.hand === 'right' ? 'left' : 'right' } : null;
  }
  return node.helixAngle ? { angle: node.helixAngle, hand: node.hand ?? 'right' } : null;
}

/** A placed library part's turns (about X, then Y, then Z, through the origin) and move, ending at `<prefix>_placed`. */
function placementOf(node: Extract<ModelNode, { kind: 'library' }>): CadPartFeature[] {
  if (!node.placement) return [];
  const steps = rotationSteps(node.placement.rotation), out: CadPartFeature[] = [];
  let target = node.outputs[0];
  steps.forEach((s, k) => { const id = `${node.prefix}_turn${k}`; out.push({ id, kind: 'rotate', target, axis: s.axis, angle: s.angle } as CadPartFeature); target = id; });
  out.push({ id: `${node.prefix}_placed`, kind: 'translate', target, offset: node.placement.position } as CadPartFeature);
  return out;
}

