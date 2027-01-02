// Studio document -> kernel CadPartDocument compiler and bead-retry snapshot evaluation.
import { resolveAssociativeSketchProjections, type AssociativeProjectionStatus } from './associativeSketchProjection';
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
import { alignDocumentProblem } from './alignRecipe';
import { faceEndExtrudeHeight, faceEndExtrudeProblem } from './faceEndExtrude';
import { throughCutHeight, throughCutProblem } from './throughCut';
import { regionExtrudeProblem, resolveExtrudeRegion } from './regionExtrude';
import { extractSketchRegionNode, normalizedNodeRegions } from './regionExtrude';
import { linearSpanPatternProblem } from './linearSpanPattern';
import { assertJoinedBossPattern } from './joinedBossPattern';
import { curvePatternDocumentProblem } from './curveFeaturePattern';
import { curveBodyPatternDocumentProblem } from './curveBodyPattern';
import { constructionPlaneDocumentProblem, evaluateConstructionPlaneNode, lowerConstructionPlaneFeature } from './constructionPlanes';
import { resolveShopTree } from './shopRows';
import type { MeshSectionPlaneInput } from '@barocss/cad';
import { CadPartError, CadPartLimits, evaluateCadPart, evaluateCadPartAsync, fitCurvesToMeshSection, type CadPartSnapshot, type BearingReport } from '@barocss/cad';
import { registerCadFramesOperations } from '@barocss/cad-frames';
import { registerCadSheetOperations } from '@barocss/cad-sheet';
import { registerCadPartsOperations } from '@barocss/cad-parts';
import { registerDirectMoveEdgeOperation } from './directMoveEdgeOp';
import { extractSketchEdgeChain, type SketchEdgeSource } from './sketchEdgeExtract';
import { isBuiltinNodeKind, isPluginNodeRegistered, isValidFallbackBrep, type PluginNodeFallbackSnapshot } from '../doc/pluginNodeResolve';
import { getFeatureNodeSpec } from '../doc/featureNodeRegistry';
import { PartOperationRegistry, registerPartOperation } from '@barocss/cad/spi';
import { unit } from './vec3';
import { bearingContextOf, bearingDependencyKey, bearingHousingRef, bearingHousingTarget, withBearingContext } from './bearingContext';
import { bearingInExternalHousing } from './bearingHousing';
import type { BeadSharedComponent, CadPartDocument, CadPartFeature } from '@barocss/cad';
import { prefixDoc, usesOf } from '../doc/graph';
import { dimNumber, type DocPlane, type SketchNode, type BodyRef, type ModelNode, type StudioDoc } from '../doc/types';
import { directFaceDocumentProblem } from '../doc/validateFaceEdits';
import { rectangularPatternDocumentProblem, textDocumentProblem } from '../doc/validate';
import { bodyNodeOf, featureId, nodeIndexOf, withIds } from '../doc/ids';
import { documentBeadOwnershipError } from '../frames/beadOwnership';
import { canonical, modelContent } from '../util/revision';
import { boundConstraints, boundRefusal, resolveSkeletons, SKELETON_CODES } from '../frames/skeleton';
import { coded, isRefusal, refusal } from './refusal';
import { assertRouteBundleDocument } from './routeBundle';
import { bodyMesh } from './mesh';
import { insetOutlineProblem } from './insetOutline';
import { faceProfile } from '../app/faceProfile';
import { sketchShapes, resolveSketchDims } from '../sketch/reopen';
import { collectReferencedParameterNames, evaluateModelDrivenFromSnapshot, measureSketchReferenceFromNode, planDrivenDimensions } from './drivenDimensions';
import { offsetShape } from '../sketch/offset';
import { loopOf, profileOf } from '../sketch/loops';
import { bandProfile } from '../sketch/band';
import { resolveRoundedInsetRecipe, validateRoundedInsetDocument } from '../sketch/internal/roundedInsetRecipe';
import { current, params, id, ref, expectOf, resolveFeatureDims, associationError, bodyKeyOf, setCurrentNodes, setCurvePathDoc, setPartConversionState } from './partConversionState';
import { featureOf } from './partFeatureMechanical';
import { checkTextExpansion, featuresOf, textFeatures } from './partTextExpansion';

registerCadFramesOperations();
registerCadSheetOperations();
registerCadPartsOperations();
registerDirectMoveEdgeOperation();

export { beltFeature, bodyKeyOf, helixOf, pressureAngleOf } from './partConversionState';
export { featureOf } from './partFeatureMechanical';

/**
 * Emits kernel Boolean features combining `toolIds` (1 or more extruded/revolved region solids)
 * under `op` (`new` | `join` | `cut` | `intersect`) with optional `targetRef`, ensuring the final
 * emitted feature carries `featureId` so the entire multi-region operation stays ONE atomic node.
 */
function emitMultiBodyCombine(
  features: CadPartFeature[],
  finalId: string,
  toolIds: readonly string[],
  op: 'new' | 'join' | 'cut' | 'intersect',
  targetRef?: string,
): void {
  if (!toolIds.length) return;
  if (!targetRef || op === 'new') {
    let acc = toolIds[0];
    for (let k = 1; k < toolIds.length; k++) {
      const uid = k === toolIds.length - 1 ? finalId : `${finalId}_u${k}`;
      features.push({ id: uid, kind: 'union', target: acc, tool: toolIds[k] });
      acc = uid;
    }
    return;
  }
  if (op === 'join') {
    let acc = targetRef;
    for (let k = 0; k < toolIds.length; k++) {
      const uid = k === toolIds.length - 1 ? finalId : `${finalId}_j${k}`;
      features.push({ id: uid, kind: 'union', target: acc, tool: toolIds[k] });
      acc = uid;
    }
    return;
  }
  if (op === 'cut') {
    let acc = targetRef;
    for (let k = 0; k < toolIds.length; k++) {
      const did = k === toolIds.length - 1 ? finalId : `${finalId}_c${k}`;
      features.push({ id: did, kind: 'difference', target: acc, tool: toolIds[k] });
      acc = did;
    }
    return;
  }
  // op === 'intersect': union all region tools first (if 2+), then intersect with target.
  let toolAll = toolIds[0];
  for (let k = 1; k < toolIds.length; k++) {
    const uid = `${finalId}_u${k}`;
    features.push({ id: uid, kind: 'union', target: toolAll, tool: toolIds[k] });
    toolAll = uid;
  }
  features.push({ id: finalId, kind: 'intersect', target: targetRef, tool: toolAll });
}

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

interface DeadSuppressedBranchState {
  readonly hasActiveDownstream: ReadonlySet<number>;
  readonly activelyConsumedRefs: ReadonlySet<string>;
}

function collectConsumingBodyRefs(node: ModelNode): BodyRef[] {
  const out: BodyRef[] = [];
  const pushRef = (val: unknown): void => {
    if (val && typeof val === 'object' && 'node' in val && 'side' in val && typeof (val as { node: unknown }).node === 'number' && typeof (val as { side: unknown }).side === 'string') {
      out.push(val as BodyRef);
    }
  };
  const rec = node as unknown as Record<string, unknown>;
  pushRef(rec.parent);
  pushRef(rec.left);
  pushRef(rec.right);
  pushRef(rec.tool);
  pushRef(rec.target);
  pushRef(rec.sheet);
  pushRef(rec.addTo);
  if (rec.tool && typeof rec.tool === 'object' && (rec.tool as { kind?: unknown }).kind === 'body') {
    pushRef((rec.tool as { target?: unknown }).target);
  }
  if (Array.isArray(rec.targets)) {
    for (const item of rec.targets) pushRef(item);
  }
  if (Array.isArray(rec.tools)) {
    for (const item of rec.tools) {
      if (item && typeof item === 'object' && (item as { kind?: unknown }).kind === 'body') {
        pushRef((item as { target?: unknown }).target);
      }
    }
  }
  return out;
}

function buildDeadSuppressedBranchState(nodes: readonly ModelNode[], limit: number): DeadSuppressedBranchState | null {
  let hasAnySuppressed = false;
  for (let i = 0; i < limit; i++) {
    if (nodes[i]?.suppressed) { hasAnySuppressed = true; break; }
  }
  if (!hasAnySuppressed) return null;
  const hasActiveDownstream = new Set<number>();
  const stack: number[] = [];
  for (let i = 0; i < limit; i++) {
    const n = nodes[i];
    if (!n || n.suppressed) continue;
    for (const dep of usesOf(n, nodes)) {
      if (dep >= 0 && dep < limit && !hasActiveDownstream.has(dep)) {
        hasActiveDownstream.add(dep);
        stack.push(dep);
      }
    }
  }
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const n = nodes[cur];
    if (!n) continue;
    for (const dep of usesOf(n, nodes)) {
      if (dep >= 0 && dep < limit && !hasActiveDownstream.has(dep)) {
        hasActiveDownstream.add(dep);
        stack.push(dep);
      }
    }
  }
  const activelyConsumedRefs = new Set<string>();
  for (let i = 0; i < limit; i++) {
    const n = nodes[i];
    if (!n || (n.suppressed && !hasActiveDownstream.has(i))) continue;
    for (const br of collectConsumingBodyRefs(n)) {
      activelyConsumedRefs.add(`${br.node}:${br.side}`);
    }
  }
  return { hasActiveDownstream, activelyConsumedRefs };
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

/** Inspect live associative 3D-to-2D projection link health on a sketch node (#1195). */
export function inspectSketchProjections(
  doc: StudioDoc,
  sketchIndex: number,
): readonly AssociativeProjectionStatus[] {
  const node = doc.nodes[sketchIndex];
  if (node?.kind !== 'sketch' || !node.projectedRefs?.length) return [];
  try {
    const prefix = buildPartDocumentInternal(doc, sketchIndex);
    const resolved = resolveAssociativeSketchProjections(
      prefix.normalizedDoc,
      sketchIndex,
      prefix.normalizedDoc.nodes[sketchIndex] as SketchNode,
      prefix.document.features,
      prefix.prefixEnds,
      prefix.gone,
      prefix.params,
    );
    return resolved.statuses;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return node.projectedRefs.map(pr => ({
      refId: pr.id,
      entityName: pr.entityName,
      entityKind: pr.entityKind,
      mode: pr.mode,
      sourceBody: pr.sourceBody,
      status: 'broken' as const,
      reason,
    }));
  }
}

/**
 * Pure helper that bakes the latest live projected 2D coordinates into the sketch node
 * and removes the specified `projectedRef` (or all `projectedRefs` when `refId` is omitted) (#1195).
 */
export function breakSketchProjectionLink(
  doc: StudioDoc,
  sketchIndex: number,
  refId?: string,
): StudioDoc {
  const node = doc.nodes[sketchIndex];
  if (node?.kind !== 'sketch' || !node.projectedRefs?.length) return doc;

  let baked: SketchNode = node;
  try {
    const prefix = buildPartDocumentInternal(doc, sketchIndex);
    const resolved = resolveAssociativeSketchProjections(
      prefix.normalizedDoc,
      sketchIndex,
      prefix.normalizedDoc.nodes[sketchIndex] as SketchNode,
      prefix.document.features,
      prefix.prefixEnds,
      prefix.gone,
      prefix.params,
    );
    baked = resolved.sketch;
    if (baked.offsets?.length || baked.patterns?.length) {
      baked = resolveSketchDims(baked, prefix.params);
    }
  } catch {
    // Keep last-known static 2D coordinates if prefix evaluation fails
    baked = { ...node };
  }

  const remaining = refId === undefined
    ? []
    : (baked.projectedRefs ?? []).filter(pr => pr.id !== refId);

  const detached = { ...baked } as SketchNode & { projectedRefs?: readonly import('../doc/types').SketchProjectedRef[] };
  if (remaining.length > 0) {
    detached.projectedRefs = remaining;
  } else {
    delete detached.projectedRefs;
  }

  return {
    ...doc,
    nodes: doc.nodes.map((n, idx) => (idx === sketchIndex ? detached : n)),
  };
}

interface BuiltPartContext {
  readonly document: CadPartDocument;
  readonly prefixEnds: ReadonlyMap<number, number>;
  readonly gone: ReadonlySet<number>;
  readonly params: Readonly<Record<string, number>>;
  readonly normalizedDoc: StudioDoc;
}

function refreshLoftSectionSegments(
  source: SketchNode | Extract<ModelNode, { kind: 'driven-sketch' }>,
  targetPlane: DocPlane | undefined,
  workingParams: Readonly<Record<string, number>>,
): Extract<SketchNode, { profile: 'loop' }>['segments'] | null {
  try {
    const resolved = source.kind === 'driven-sketch'
      ? resolveDrivenSketch(source, workingParams)
      : source.profile === 'band'
        ? bandProfile(source, workingParams)
        : resolveSketchDims(source, workingParams);
    if (resolved.profile === 'text' || resolved.regions?.length || resolved.holes?.length) return null;
    const sp = resolved.plane ?? { origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
    const bp = targetPlane ?? { origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
    const dot3 = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    if (dot3(sp.normal, bp.normal) < 1 - 1e-9) return null;
    const cross3 = (a: readonly number[], b: readonly number[]): [number, number, number] => [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const sy = cross3(sp.normal, sp.xAxis);
    const by = cross3(bp.normal, bp.xAxis);
    const snap = (v: number) => Math.round(v * 1e9) / 1e9;
    const carry = (q: readonly unknown[]): [number, number] => {
      const qx = Number(q[0]), qy = Number(q[1]);
      const wx = sp.origin[0] + sp.xAxis[0] * qx + sy[0] * qy;
      const wy = sp.origin[1] + sp.xAxis[1] * qx + sy[1] * qy;
      const wz = sp.origin[2] + sp.xAxis[2] * qx + sy[2] * qy;
      const dx = wx - bp.origin[0], dy = wy - bp.origin[1], dz = wz - bp.origin[2];
      return [snap(dx * bp.xAxis[0] + dy * bp.xAxis[1] + dz * bp.xAxis[2]), snap(dx * by[0] + dy * by[1] + dz * by[2])];
    };
    return loopOf(resolved, workingParams).map(s => s.kind === 'arc'
      ? { kind: 'arc' as const, start: carry(s.start), center: carry(s.center), direction: s.direction }
      : s.kind === 'nurbs'
        ? { kind: 'nurbs' as const, start: carry(s.start), degree: s.degree, knots: [...s.knots], controlPoints: s.controlPoints.map(carry), weights: [...(s.weights ?? s.controlPoints.map(() => 1))] }
        : { kind: 'line' as const, start: carry(s.start) });
  } catch {
    return null;
  }
}

function buildPartDocument(doc: StudioDoc, before?: number): CadPartDocument {
  return buildPartDocumentInternal(doc, before).document;
}

function buildPartDocumentInternal(doc: StudioDoc, before?: number): BuiltPartContext {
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
  setCurvePathDoc(doc);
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
  doc = withIds(doc);
  setPartConversionState({ current: doc.nodes, library: new Map((doc.frames?.sections ?? []).map(r => [r.id, r.section])), bearingRows: new Map((doc.bearings?.rows ?? []).map(r => [r.id, r])), oringRows: new Map((doc.orings?.rows ?? []).map(r => [r.id, r])), driveRows: new Map((doc.drives?.rows ?? []).map(r => [r.id, r])), connectorRows: new Map((doc.connectors?.rows ?? []).map(r => [r.id, r])), fitTables: doc.fits?.tables ?? [], fitFaces: doc.fits?.faces ?? [], ringRows: new Map((doc.rings?.rows ?? []).map(r => [r.id, r])), params: workingParams, partsNow: doc.instances ?? [] });
  const gone = new Set<number>(), features: CadPartFeature[] = [], prefixEnds = new Map<number, number>();
  const pocketSketches = new Map<number, SketchNode>();
  // Parametrically link uniquely-owned static unguided loft section copies back to their parent sketches (`loft.from`) (#5337).
  const loftSectionOriginByCopy = new Map<number, { loftIdx: number; slot: number; sourceIdx: number }>();
  for (let li = 0; li < limit; li++) {
    const ln = doc.nodes[li];
    if (ln?.kind !== 'loft' || ln.suppressed || ln.guide || ln.guides || !ln.from || ln.from.length !== ln.sections.length) continue;
    const copies = new Set(ln.sections.map(s => s.sketch));
    if (copies.size !== ln.sections.length || ln.from.some(src => copies.has(src))) continue;
    for (let slot = 0; slot < ln.sections.length; slot++) {
      const copyIdx = ln.sections[slot].sketch, sourceIdx = ln.from[slot];
      if (!Number.isInteger(sourceIdx) || sourceIdx < 0 || sourceIdx >= copyIdx || copyIdx >= li) continue;
      const copy = doc.nodes[copyIdx], src = doc.nodes[sourceIdx];
      if (copy?.kind !== 'sketch' || (src?.kind !== 'sketch' && src?.kind !== 'driven-sketch') || copy.suppressed || src.suppressed) continue;
      if (copy.on || copy.outline || copy.sideTags || copy.association || copy.pocketFloor
        || copy.regions?.length || copy.holes?.length || copy.construction?.length) continue;
      if (doc.nodes.some((other, oi) => oi !== li && usesOf(other, doc.nodes).includes(copyIdx))) continue;
      loftSectionOriginByCopy.set(copyIdx, { loftIdx: li, slot, sourceIdx });
    }
  }
  let hasText = false;
  for (const node of doc.nodes) if (node.kind === 'text' || node.kind === 'text-relief' || (node.kind === 'surface-emboss' && node.text !== undefined) || (node.kind === 'sketch' && (node.profile === 'text' || (node.texts?.length ?? 0) > 0))) { hasText = true; break; }
  // Only this validated document path may remove a linked sweep's marker for kernel conversion.
  const convert = (node: ModelNode, index: number): CadPartFeature[] => {
    if (node.kind !== 'sweep-curve' || !Object.prototype.hasOwnProperty.call(node, 'routeBundleMember')) return featuresOf(node, index, CadPartLimits.features - features.length);
    const snapshot = { ...node };
    delete snapshot.routeBundleMember;
    return featuresOf(snapshot, index, CadPartLimits.features - features.length);
  };
  const deadSuppressedBranch = buildDeadSuppressedBranchState(doc.nodes, limit);
  const pass = (i: number, r: BodyRef) => features.push({ id: id(i), kind: 'translate', target: ref(r), offset: [0, 0, 0] } as CadPartFeature);
  const passSuppressed = (i: number, r: BodyRef): void => {
    if (
      deadSuppressedBranch &&
      !deadSuppressedBranch.hasActiveDownstream.has(i) &&
      deadSuppressedBranch.activelyConsumedRefs.has(`${r.node}:${r.side}`)
    ) {
      gone.add(i);
      return;
    }
    pass(i, r);
  };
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
        if (parentRef && !gone.has(parentRef.node)) passSuppressed(i, parentRef);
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

    switch (node.kind) {
      case 'driven-sketch':
        features.push(...featuresOf(resolveDrivenSketch(node, params), i, CadPartLimits.features - features.length));
        return;
      case 'point-cloud':
        return;
      case 'skeleton':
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
      case 'plane-along-path':
      case 'tangent-plane':
      case 'plane-at-angle':
      case 'three-point-plane':
      case 'midplane':
      case 'offset-plane':
        if (node.suppressed) { gone.add(i); return; }
        features.push(resolveFeatureDims(lowerConstructionPlaneFeature(doc, node, i, id, ref, features)));
        return;
      case 'rounded-rectangle-inset':
        features.push(...featuresOf(resolveRoundedInsetRecipe(doc, i), i, CadPartLimits.features - features.length));
        return;
      case 'carve-views':
        if (node.suppressed || node.views.some(v => gone.has(v))) { gone.add(i); return; }
        features.push(...featuresOf(node, i, CadPartLimits.features - features.length));
        return;
      case 'region-extrude': {
        if (node.suppressed) { gone.add(i); return; }
        if (features.length + 2 > CadPartLimits.features) throw refusal('LIMIT', 'Extrude region: the native feature limit was reached.');
        const profile = resolveExtrudeRegion(node, doc.nodes, params), feature = id(i), sketch = `${feature}_region`;
        if (sketch.length > 64 || doc.nodes.some((_, index) => id(index) === sketch) || features.some(item => item.id === sketch))
          throw refusal('BAD_REFERENCE', 'Extrude region: the native sketch ID is unavailable.');
        const native = featureOf(profile, i);
        features.push({ ...native, id: sketch }, { id: feature, kind: 'extrude', sketch, height: node.height });
        return;
      }
      case 'revolve': {
        const selectedRegions = normalizedNodeRegions(node);
        const op = node.op ?? 'new';
        const hasBoolOp = op !== 'new' && node.target !== undefined;
        if (selectedRegions !== null || hasBoolOp || node.axisRef !== undefined) {
          if (node.suppressed) {
            if (hasBoolOp && node.target && !gone.has(node.target.node)) pass(i, node.target);
            else gone.add(i);
            return;
          }
          if (gone.has(node.sketch) || (hasBoolOp && node.target && gone.has(node.target.node))) {
            gone.add(i);
            return;
          }
          let resolvedRevolve: Extract<ModelNode, { kind: 'revolve' }> = node;
          if (node.axisRef !== undefined) {
            const source = linkedRevolveSource(doc, i, node), end = prefixEnds.get(source + 1);
            if (end === undefined || gone.has(source)) throw refusal('BAD_REFERENCE', 'The Revolve axis source is unavailable.');
            const prefix = features.slice(0, end);
            if (hasText) checkTextExpansion(prefix);
            resolvedRevolve = { ...node, ...resolveRevolveAxis(doc, i, node, prefix) };
            delete resolvedRevolve.axisRef;
          }
          if (selectedRegions === null && !hasBoolOp) {
            features.push(...featuresOf(resolvedRevolve, i, CadPartLimits.features - features.length));
            return;
          }
          const feature = id(i);
          const pureRevolve: Extract<ModelNode, { kind: 'revolve' }> = { ...resolvedRevolve };
          delete pureRevolve.region;
          delete pureRevolve.regions;
          delete pureRevolve.op;
          delete pureRevolve.target;

          const toolIds: string[] = [];
          if (selectedRegions !== null) {
            const rawSource = pocketSketches.get(node.sketch) ?? doc.nodes[node.sketch];
            const resolvedSource = rawSource?.kind === 'driven-sketch'
              ? resolveDrivenSketch(rawSource, workingParams)
              : rawSource?.kind === 'fit-mesh-section'
                ? resolveFitMeshSectionSketch(doc, node.sketch)
                : rawSource as SketchNode | undefined;
            if (!resolvedSource || resolvedSource.kind !== 'sketch') {
              throw refusal('BAD_REFERENCE', 'Region Revolve requires a valid finished sketch.');
            }
            const regionSketches = selectedRegions.map(r => extractSketchRegionNode(rawSource, resolvedSource, r, workingParams));
            const needed = regionSketches.length * 2 + (hasBoolOp ? regionSketches.length + 1 : Math.max(0, regionSketches.length - 1));
            if (features.length + needed > CadPartLimits.features) {
              throw refusal('LIMIT', 'Multi-region Revolve: the native feature limit was reached.');
            }
            for (let k = 0; k < regionSketches.length; k++) {
              const regSketchId = `${feature}_r${k}`;
              const regRevId = regionSketches.length === 1 && !hasBoolOp ? feature : `${feature}_v${k}`;
              const nativeSketch = resolveFeatureDims(featureOf(regionSketches[k], i));
              const nativeRev = resolveFeatureDims(featureOf(pureRevolve, i));
              features.push(
                { ...nativeSketch, id: regSketchId },
                { ...nativeRev, id: regRevId, sketch: regSketchId } as CadPartFeature,
              );
              toolIds.push(regRevId);
            }
            if (regionSketches.length === 1 && !hasBoolOp) return;
          } else {
            if (features.length + 2 > CadPartLimits.features) {
              throw refusal('LIMIT', 'Revolve boolean: the native feature limit was reached.');
            }
            const singleRevId = `${feature}_v0`;
            const nativeRev = resolveFeatureDims(featureOf(pureRevolve, i));
            features.push({ ...nativeRev, id: singleRevId } as CadPartFeature);
            toolIds.push(singleRevId);
          }
          emitMultiBodyCombine(features, feature, toolIds, op, hasBoolOp ? ref(node.target!) : undefined);
          return;
        }
        if (node.suppressed || gone.has(node.sketch) || boundaryGone(node.fromObject) || boundaryGone(node.to)) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      }
      case 'align':
        if (node.suppressed) {
          if (gone.has(node.parent.node)) gone.add(i);
          else pass(i, node.parent);
        } else features.push(...alignFeatures(doc, node, i, features));
        return;
      case 'place-on-face':
        if (node.suppressed) {
          if (gone.has(node.parent.node)) gone.add(i);
          else pass(i, node.parent);
        } else {
          if (gone.has(node.parent.node)) throw refusal('BAD_REFERENCE', 'Place on face: the source body is suppressed or missing.');
          features.push(...placeOnFaceFeatures(doc, node, i, features, ref(node.parent)));
        }
        return;
      case 'face-end-extrude': {
        if (node.suppressed) { gone.add(i); return; }
        if (hasText) checkTextExpansion(features);
        const height = faceEndExtrudeHeight(doc, node, features);
        features.push(featureOf({ kind: 'extrude', sketch: node.sketch, height }, i));
        return;
      }
      case 'extrude': {
        const selectedRegions = normalizedNodeRegions(node);
        if (selectedRegions !== null) {
          const op = node.op ?? 'new';
          const hasBoolOp = op !== 'new' && node.target !== undefined;
          if (node.suppressed) {
            if (hasBoolOp && node.target && !gone.has(node.target.node)) pass(i, node.target);
            else gone.add(i);
            return;
          }
          if (gone.has(node.sketch) || (hasBoolOp && node.target && gone.has(node.target.node))) {
            gone.add(i);
            return;
          }
          const rawSource = pocketSketches.get(node.sketch) ?? doc.nodes[node.sketch];
          const resolvedSource = rawSource?.kind === 'driven-sketch'
            ? resolveDrivenSketch(rawSource, workingParams)
            : rawSource?.kind === 'fit-mesh-section'
              ? resolveFitMeshSectionSketch(doc, node.sketch)
              : rawSource as SketchNode | undefined;
          if (!resolvedSource || resolvedSource.kind !== 'sketch') {
            throw refusal('BAD_REFERENCE', 'Region Extrude requires a valid finished sketch.');
          }
          let baseExtrude: Extract<ModelNode, { kind: 'extrude' }> = { ...node };
          if (node.cutDepth === 'through') {
            const target = resolvedSource.on!;
            if (gone.has(target.node)) { gone.add(i); return; }
            if (hasText) checkTextExpansion(features);
            const throughH = throughCutHeight(doc, features, ref(target), resolvedSource.plane);
            baseExtrude = { ...node, height: throughH, from: -throughH };
            delete baseExtrude.cutDepth;
          }
          delete baseExtrude.region;
          delete baseExtrude.regions;

          const feature = id(i);
          const regionSketches = selectedRegions.map(r => extractSketchRegionNode(rawSource, resolvedSource, r, workingParams));
          if (regionSketches.length === 1) {
            if (features.length + 2 > CadPartLimits.features) {
              throw refusal('LIMIT', 'Region Extrude: the native feature limit was reached.');
            }
            const regSketchId = `${feature}_r0`;
            const nativeSketch = resolveFeatureDims(featureOf(regionSketches[0], i));
            const nativeExt = resolveFeatureDims(featureOf(baseExtrude, i));
            features.push(
              { ...nativeSketch, id: regSketchId },
              { ...nativeExt, id: feature, sketch: regSketchId } as CadPartFeature,
            );
            return;
          }
          const needed = regionSketches.length * 2 + (hasBoolOp ? regionSketches.length + 1 : regionSketches.length - 1);
          if (features.length + needed > CadPartLimits.features) {
            throw refusal('LIMIT', 'Multi-region Extrude: the native feature limit was reached.');
          }
          const pureExtrude: Extract<ModelNode, { kind: 'extrude' }> = { ...baseExtrude };
          delete pureExtrude.op;
          delete pureExtrude.target;
          const toolIds: string[] = [];
          for (let k = 0; k < regionSketches.length; k++) {
            const regSketchId = `${feature}_r${k}`;
            const regExtId = `${feature}_e${k}`;
            const nativeSketch = resolveFeatureDims(featureOf(regionSketches[k], i));
            const nativeExt = resolveFeatureDims(featureOf(pureExtrude, i));
            features.push(
              { ...nativeSketch, id: regSketchId },
              { ...nativeExt, id: regExtId, sketch: regSketchId } as CadPartFeature,
            );
            toolIds.push(regExtId);
          }
          emitMultiBodyCombine(features, feature, toolIds, op, hasBoolOp ? ref(node.target!) : undefined);
          return;
        }
        if (node.cutDepth === 'through') {
          const sketch = pocketSketches.get(node.sketch) ?? doc.nodes[node.sketch] as SketchNode;
          const target = sketch.on!;
          if (node.suppressed || gone.has(target.node)) { gone.add(i); return; }
          if (hasText) checkTextExpansion(features);
          const height = throughCutHeight(doc, features, ref(target), sketch.plane);
          features.push({ id: id(i), kind: 'extrude', sketch: id(node.sketch), height, from: -height });
          return;
        }
        if (node.op && node.op !== 'new' || node.fromObject || node.to) {
          const missingRef = gone.has(node.sketch) || boundaryGone(node.fromObject) || boundaryGone(node.to);
          if (node.suppressed || missingRef) {
            if (node.op && node.op !== 'new' && node.target && !gone.has(node.target.node)) pass(i, node.target);
            else gone.add(i);
            return;
          }
          if (node.op && node.op !== 'new' && node.target && gone.has(node.target.node)) { gone.add(i); return; }
        }
        if (node.suppressed) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      }
      case 'sketch': {
        // (B1: a band sketch is regenerated from its construction sources, parameters resolved, wherever it is evaluated.)
        if (node.pocketFloor !== undefined) {
          const source = pocketFloorSource(doc, i, node);
          const end = source + 1 === i ? features.length : prefixEnds.get(source + 1);
          if (end === undefined || gone.has(source)) throw refusal('BAD_REFERENCE', 'The pocket floor source is unavailable.');
          if (hasText) checkTextExpansion(features.slice(0, end));
          const resolved = resolvePocketFloor(doc, i, node, features.slice(0, end));
          delete resolved.pocketFloor;
          pocketSketches.set(i, resolved);
          setCurrentNodes(current.map((item, k) => k === i ? resolved : item));
          features.push(...featuresOf(resolved, i, CadPartLimits.features - features.length));
          return;
        }
        let sketchNode: SketchNode = node;
        const loftOrigin = loftSectionOriginByCopy.get(i);
        if (loftOrigin && !gone.has(loftOrigin.sourceIdx)) {
          const parentRaw = pocketSketches.get(loftOrigin.sourceIdx) ?? current[loftOrigin.sourceIdx];
          const loftNode = doc.nodes[loftOrigin.loftIdx];
          if (loftNode?.kind === 'loft' && (parentRaw?.kind === 'sketch' || parentRaw?.kind === 'driven-sketch')) {
            const sec = loftNode.sections[loftOrigin.slot];
            if (sec?.z !== undefined && sketchNode.profile === 'loop') {
              const segments = refreshLoftSectionSegments(parentRaw, sketchNode.plane, workingParams);
              if (segments) {
                sketchNode = { ...sketchNode, segments };
                pocketSketches.set(i, sketchNode);
                setCurrentNodes(current.map((item, k) => k === i ? sketchNode : item));
              }
            } else if (sec?.frame && parentRaw.kind === 'sketch' && parentRaw.profile === sketchNode.profile) {
              const sp = parentRaw.plane ?? { origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
              const sy: [number, number, number] = [
                sp.normal[1] * sp.xAxis[2] - sp.normal[2] * sp.xAxis[1],
                sp.normal[2] * sp.xAxis[0] - sp.normal[0] * sp.xAxis[2],
                sp.normal[0] * sp.xAxis[1] - sp.normal[1] * sp.xAxis[0],
              ];
              const sameFrame = sp.origin.every((v, ax) => Math.abs(v - sec.frame!.origin[ax]) < 1e-6
                && Math.abs(sp.xAxis[ax] - sec.frame!.xAxis[ax]) < 1e-6
                && Math.abs(sy[ax] - sec.frame!.yAxis[ax]) < 1e-6);
              if (sameFrame) {
                const resolved = resolveSketchDims(parentRaw, workingParams);
                if (sketchNode.profile === 'rectangle' && resolved.profile === 'rectangle') {
                  sketchNode = { ...sketchNode, min: resolved.min, max: resolved.max };
                } else if (sketchNode.profile === 'circle' && resolved.profile === 'circle') {
                  sketchNode = { ...sketchNode, center: resolved.center, radius: resolved.radius };
                } else if (sketchNode.profile === 'polygon' && resolved.profile === 'polygon') {
                  sketchNode = { ...sketchNode, points: resolved.points };
                } else if (sketchNode.profile === 'loop' && resolved.profile === 'loop') {
                  sketchNode = { ...sketchNode, segments: resolved.segments };
                }
                pocketSketches.set(i, sketchNode);
                setCurrentNodes(current.map((item, k) => k === i ? sketchNode : item));
              }
            }
          }
        }
        if (sketchNode.projectedRefs?.length) {
          if (hasText) checkTextExpansion(features);
          const proj = resolveAssociativeSketchProjections(doc, i, sketchNode, features, prefixEnds, gone, workingParams);
          sketchNode = proj.sketch;
          pocketSketches.set(i, sketchNode);
          setCurrentNodes(current.map((item, k) => k === i ? sketchNode : item));
        }
        if (sketchNode.profile === 'band') {
          const banded = bandProfile(sketchNode, params, i);
          features.push(...featuresOf(banded.offsets?.length ? resolveSketchDims(banded, params) : banded, i, CadPartLimits.features - features.length));
          return;
        }
        if (sketchNode.offsets?.length || sketchNode.patterns?.length) {
          let offsetResolved: SketchNode;
          try {
            offsetResolved = resolveSketchDims(sketchNode, params);
          } catch (err) {
            if (isRefusal(err, 'PARAMETER_UNKNOWN')) {
              throw refusal('PARAMETER_UNKNOWN', err.message.replace(/^\[\w+\] the sketch/, `Sketch ${i + 1}`));
            }
            throw err;
          }
          pocketSketches.set(i, offsetResolved);
          setCurrentNodes(current.map((item, k) => k === i ? offsetResolved : item));
          features.push(...featuresOf(offsetResolved, i, CadPartLimits.features - features.length));
          return;
        }
        if (sketchNode.association !== undefined) {
          const source = associationSource(doc, i), end = prefixEnds.get(source + 1);
          if (gone.has(source) || end === undefined) throw associationError('the source solid is unavailable in the evaluated prefix.');
          if (hasText) checkTextExpansion(features.slice(0, end));
          const resolved = associativeProfile(doc, i, features.slice(0, end));
          delete resolved.association;
          features.push(...featuresOf(resolved, i, CadPartLimits.features - features.length));
        } else features.push(...featuresOf(sketchNode, i, CadPartLimits.features - features.length));
        return;
      }
      case 'project-curve':
        if (node.suppressed || gone.has(node.parent.node) || (node.sketch !== undefined && gone.has(node.sketch))) { gone.add(i); return; }
        features.push(...featuresOf(node, i, CadPartLimits.features - features.length));
        return;
      case 'fit-mesh-section':
        if (node.suppressed || gone.has(node.target.node) || (node.planeRef !== undefined && gone.has(node.planeRef))) { gone.add(i); return; }
        features.push(...featuresOf(node, i, CadPartLimits.features - features.length));
        return;
      case 'text':
        if (node.style === 'single-line' || node.style === 'skeleton') {
          if (!node.suppressed) textFeatures(node, i, CadPartLimits.features - features.length);
          gone.add(i);
          return;
        }
        if (node.suppressed) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'surface-emboss':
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
      case 'thin-extrude': {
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
      case 'tab-and-slot':
      case 'finger-joint': {
        const ga = gone.has(node.plateA.node), gb = gone.has(node.plateB.node);
        if (ga || gb) { gone.add(i); return; }
        const lowered = featuresOf(node, i, CadPartLimits.features - features.length);
        features.push(...(node.suppressed ? lowered.map(lf => ({ ...lf, bypass: true }) as CadPartFeature) : lowered));
        return;
      }
      case 'union':
      case 'intersect':
      case 'difference': {
        if (node.kind === 'union' && node.bossPattern !== undefined && !node.suppressed) assertJoinedBossPattern(doc, node);
        const a = node.kind === 'difference' ? node.parent : node.left;
        const b = node.kind === 'difference' ? node.tool : node.right;
        const ga = gone.has(a.node), gb = gone.has(b.node);
        // (Suppressed, a Boolean keeps its first body as it was.)
        if (node.suppressed) { if (ga) gone.add(i); else passSuppressed(i, a); return; }
        if (ga && gb) { gone.add(i); return; }
        if (node.kind === 'difference') { if (ga) { gone.add(i); return; } if (gb) { pass(i, a); return; } }
        else if (node.kind === 'intersect') { if (ga || gb) { gone.add(i); return; } }
        else if (ga || gb) { pass(i, ga ? b : a); return; }
        features.push(...featuresOf(node, i, CadPartLimits.features - features.length));
        return;
      }
      case 'library':
        // (A library part added to a body, suppressed or its body gone: the body passes on as it was, or is gone.)
        if (node.addTo) {
          if (gone.has(node.addTo.node)) { gone.add(i); return; }
          if (node.suppressed) { passSuppressed(i, node.addTo); return; }
          features.push(...featuresOf(node, i, CadPartLimits.features - features.length));
          return;
        }
        if (node.suppressed) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'band-surface':
      case 'blend-surface':
        // (A band whose either body is gone or suppressed is gone, as a Boolean's.)
        if (node.suppressed || gone.has(node.a.parent.node) || gone.has(node.b.parent.node)) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'network-surface':
        if (node.suppressed || [...(node.uSides ?? []), ...(node.vSides ?? [])].some(s => gone.has(s.parent.node))) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'surface-patch':
        if (node.suppressed || (node.sides ?? []).some(s => gone.has(s.parent.node)) || (node.skeleton !== undefined && gone.has(node.skeleton)) || (node.sketch !== undefined && gone.has(node.sketch))) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'surface-extrude': {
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
      case 'surface-revolve':
        if (node.suppressed || gone.has(node.sketch)) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'rail-revolve':
        if (node.suppressed || gone.has(node.profile) || gone.has(node.rail)) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'surface-loft':
        if (node.suppressed || node.sections.some(s => gone.has(s))) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'surface-sweep':
        if (node.suppressed || gone.has(node.profile) || gone.has(node.path)) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'sheet-lofted-flange':
        if (node.suppressed || gone.has(node.sketchA) || gone.has(node.sketchB)) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'offset-surface':
        if (node.suppressed || gone.has(node.parent.node)) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'ruled-surface':
        if (node.suppressed || (node.parent && gone.has(node.parent.node))) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'boundary-fill':
        if (node.suppressed || node.tools.some(t => t.kind === 'body' && gone.has(t.target.node))) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'sew':
        if (node.suppressed || node.targets?.some(t => gone.has(t.node))) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'weld-bead':
        if (node.suppressed || gone.has(node.frame) || ('gusset' in node.on && gone.has(node.on.gusset)) || ('cap' in node.on && gone.has(node.on.cap))) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'gear':
      case 'rack':
      case 'bevel-gear':
      case 'worm':
        if (node.suppressed || (node.mesh && gone.has(node.mesh.gear))) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'loft':
        if (node.suppressed || (Array.isArray(node.from) && node.from.some(p => gone.has(p)))) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
      case 'sheet-path-flange':
        if (!node.parent) {
          if (node.suppressed || (node.sketch !== undefined && gone.has(node.sketch))) { gone.add(i); return; }
          features.push(...convert(node, i));
          return;
        }
        break;
      case 'thicken':
        if (!node.parent) {
          if (node.suppressed) { gone.add(i); return; }
          features.push(...convert(node, i));
          return;
        }
        break;
      case 'frame-base-plate':
      case 'frame-lug':
      case 'frame-clamp':
      case 'frame-splice':
        if (!node.join) {
          if (node.suppressed) { gone.add(i); return; }
          features.push(...convert(node, i));
          return;
        }
        break;
      case 'sweep':
      case 'import':
      case 'base-feature':
      case 'mesh':
      case 'subd':
      case 'internal-gear':
      case 'worm-wheel':
      case 'bolt':
      case 'nut':
      case 'spring':
      case 'cam':
      case 'pipe-flange':
      case 'lobed-knob':
      case 'ratchet-wheel':
      case 'geneva-wheel':
      case 'handwheel':
      case 'eye-bolt':
      case 'shaft-collar':
      case 'bellcrank':
      case 't-slot-nut':
      case 'clevis-fork':
      case 'turnbuckle':
      case 'jaw-coupling':
      case 'pillow-block':
      case 'frame-corner-bracket':
      case 'wing-nut':
      case 'rod-end':
      case 'sprocket':
      case 'pulley':
      case 'belt':
      case 'coupling':
      case 'connector-body':
      case 'gusset':
      case 'end-cap':
      case 'shaft':
      case 'key':
      case 'retaining-ring':
      case 'pin':
      case 'bearing':
      case 'oring':
      case 'thread':
      case 'sweep-curve':
      case 'sheet-base':
      case 'sheet-contour':
      case 'frame-member':
      case 'frame':
        if (node.suppressed) { gone.add(i); return; }
        features.push(...convert(node, i));
        return;
    }

    switch (node.kind) {
      case 'rib':
        if (!node.suppressed && Object.hasOwn(node, 'sigs')) {
          const corners = resolveAttachedRib(doc, node, i, features);
          features.push(resolveFeatureDims(featureOf({ ...node, ...corners }, i)));
          return;
        }
        if (!node.suppressed) { features.push(...featuresOf(node, i, CadPartLimits.features - features.length)); return; }
        break;
      // Active cut patterns, ribs and reliefs must reach kernel source admission even when their parent is gone.
      // Suppressing the pattern itself keeps the ordinary parent pass-through below.
      case 'fill-feature-pattern':
      case 'curve-feature-pattern':
      case 'linear-feature-pattern':
      case 'circular-feature-pattern':
      case 'rectangular-feature-pattern':
      case 'rectangular-relief':
      case 'text-relief':
        if (!node.suppressed) { features.push(...featuresOf(node, i, CadPartLimits.features - features.length)); return; }
        break;
      case 'replace-face':
        if (!node.suppressed) {
          if (hasText) checkTextExpansion(features);
          if (node.sheet) {
            features.push({
              id: id(i),
              kind: 'replace-face',
              target: ref(node.parent),
              face: node.faces[0],
              sheet: ref(node.sheet),
              ...(node.consume !== undefined ? { consume: node.consume } : {}),
              ...expectOf(node, node.faces),
            });
            return;
          }
          const plane = resolveReplacementPlane(doc, node, features);
          features.push({ id: id(i), kind: 'replace-face', target: ref(node.parent), face: node.faces[0], plane, ...expectOf(node, node.faces) });
          return;
        }
        break;
      case 'offset-face':
        if (node.target && !node.suppressed) {
          if (hasText) checkTextExpansion(features);
          const { target, ...recipe } = node;
          const distance = resolveOffsetPlaneDistance(doc, target, recipe, features);
          features.push(featureOf({ ...recipe, distance }, i));
          return;
        }
        break;
    }

    const parent = (node as { parent: BodyRef }).parent;
    if (gone.has(parent.node)) { gone.add(i); return; }
    if (node.kind === 'trim-surface' && !node.suppressed && node.tool.kind === 'body' && gone.has(node.tool.target.node)) { pass(i, parent); return; }
    if (node.suppressed) { passSuppressed(i, parent); return; }
    switch (node.kind) {
      case 'hole':
        if (boundaryGone(node.fromObject) || boundaryGone(node.to)) { pass(i, parent); return; }
        break;
      case 'profile-relief':
        if (node.sketches.some(s => gone.has(s))) { gone.add(i); return; }
        break;
      case 'sheet-bead':
        if (node.sketch !== undefined && gone.has(node.sketch)) { gone.add(i); return; }
        break;
      case 'sheet-perforate':
        if ((node.boundarySketch !== undefined && gone.has(node.boundarySketch)) || (node.sketch !== undefined && gone.has(node.sketch))) { gone.add(i); return; }
        break;
      case 'cell-grid':
        if ((node.sketch !== undefined && gone.has(node.sketch)) || (node.cellSketch !== undefined && gone.has(node.cellSketch))) { pass(i, parent); return; }
        break;
    }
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
  return {
    document: { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: resolvedDrivenCount > 0 ? workingParams : doc.parameters, features },
    prefixEnds,
    gone,
    params: workingParams,
    normalizedDoc: doc,
  };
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

