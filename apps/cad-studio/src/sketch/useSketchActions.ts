import { clearProfileIdentity, prepareClearedProfile } from './clearedProfileIdentity';
import { manualSketchRegion } from './manualSketchRegion';
import { resolveReopenedFaceOutline } from './sketchLaunch';
import { readOwnedNativeEdges, ownsNativeEdgeCopy } from '../app/ownedNativeEdgeCopy';
import { nativeEdgeCurveSource } from '../app/nativeEdgeCurveSource';
import { directTrimRestriction } from './directTrimReadiness';
import { openChainFinishGuidance, unfinishedMaterialChains } from '../app/sketchOpenGuidance';
import {
  offsetRecoveryMessage,
  parseOffsetInstancesOrExpr,
  parseOffsetMagnitudeOrExpr,
} from '../app/sketchOffsetDistance';
import { sketchOffsetTarget, sketchOpenChainOffsetTarget } from '../app/sketchOffsetTarget';
import type { Dim, SketchOffsetCornerStyle, SketchOffsetSide } from '@barocss/cad-model/doc';
import { emptyDirect } from '../app/directGeometry';
import { draftShapeOrder, sketchRegion, detachSketchLink, sketchCutInputs, sketchFinishInputs } from '../app/sketchControls';
import { emptySel } from '../app/studioConstants';
import { useCallback, useRef, useState } from 'react';
import { currentPocketSketch, resolveAssociativeSketch } from '@barocss/cad-model/engine/part';
import { applyInlineParameterBatch, evaluateConstructionPlaneNode } from '@barocss/cad-model/engine';
import { partBreps } from '@barocss/cad-model/engine/evaluate';
import { dropStaleMade, parentsOf, prefixDoc, withNode, NODE_EXTRA_FIELDS, type ModelNode, type SketchNode } from '@barocss/cad-model/engine/doc';
import { bodyNodeOf, featureId } from '@barocss/cad-model/engine/ids';
import { isRefusal } from '@barocss/cad-model/engine/refusal';
import { type SketchAnchor } from '../viewport/Viewport';
import { planeOf } from '@barocss/cad-model/app/profiles';
import { extendAt, splitAt, trimAt } from '@barocss/cad-model/sketch/trim';
import { rebindDims, sketchShapes } from '@barocss/cad-model/sketch/reopen';
import { bandEdit, bandMake, bandRemove } from '../app/bandControls';
import { bandSketchNode } from '@barocss/cad-model/sketch/band';
import { renameToTagged, withIds } from '@barocss/cad-model/sketch/entityIds';
import { loadDirect } from '@barocss/cad-model/engine/directModule';
import { canonical } from '@barocss/cad-model/util/revision';
import type { SketchShape } from '@barocss/cad-model/sketch/types';
import type { Polygon } from '@barocss/cad-model/sketch/rules';
import { bezierCurve, bezierError, wellFormedBezier } from '@barocss/cad-model/sketch/bezier';
import {
  addSketchOffset,
  equationCurveError,
  equationCurveTo3D,
  evaluateEquationCurveShape,
  explodeSketchDraftText,
  explodeSketchTextShape,
  hasMultiInstanceOffset,
  removeSketchOffset,
  sketchShapesToTexts,
  sketchTextShapeError,
  syncSketchOffsets,
  updateSketchOffset,
  wellFormedEquationCurve,
} from '@barocss/cad-model/sketch';
import { circleCurve, curvesSource, edgeCurve, ellipseCurve, outlineCurve, type NurbsCurve } from '@barocss/cad-model/engine/curveSource';
import { ellipseMatches } from '@barocss/cad-model/sketch/ellipse';
import { isDefaultPlane, offsetPlane, standardPlane, tiltPlane, xyPlane, type SketchPlane } from '@barocss/cad-model/sketch/plane';
import { openProfileOf, profileOf, shapeNode } from '@barocss/cad-model/sketch/loops';
import { startPicking } from '@barocss/cad-model/sketch/select';
import type { Dispatch, SetStateAction, RefObject } from 'react';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { StudioNotice } from '../app/studioNotice';
import type { Selection } from '@barocss/cad-model/app/commands';
import type { DirectGeometry } from '@barocss/cad-model/engine/direct';
import type { ViewportHandle, SketchState } from '../viewport/Viewport';
import type { EngineClient } from '../engine/client';
import type { DragTrimOwner, DragTrimPlan } from '../viewport/dragTrimStroke';
import { preserveConstruction } from './preserveConstruction';

function unfinishedChain(shapes: readonly SketchShape[], parameters: Readonly<Record<string, number>> = {}): Polygon | undefined {
  if (shapes.some(s => s.kind === 'equation-curve' && !s.construction) && !('error' in profileOf([...shapes], parameters))) {
    return undefined;
  }
  return unfinishedMaterialChains(shapes)[0];
}
interface SketchActionOptions {
  model: { doc: StudioDoc; evaluated: StudioDoc; fresh: boolean; busy: boolean; bodies: BodyResult[]; selection: Selection; marker: number | null };
  editor: { sketch: SketchState | null; setSketch: Dispatch<SetStateAction<SketchState | null>>; sketchGeneration: RefObject<number>;
    recordDraft?(before: SketchState, after: SketchState): void };
  owner: { docNow: RefObject<StudioDoc>; acceptanceScope: object };
  worker: { engine: EngineClient; nextRevision(): number };
  viewport: RefObject<ViewportHandle | null>;
  autoFrameReopened?: boolean;
  changes: { canChangeDocument(): boolean; commit(next: StudioDoc): boolean; commitDirect(next: DirectGeometry, select?: string[]): boolean; setSelection: Dispatch<SetStateAction<Selection>>; setEditNode(value: null): void; setActive(value: null): void; setPreviewBodies(value: null): void };
  onNotice(notice: StudioNotice): void;
}
/** Said after Finish when parameters' bindings did not survive: those values are plain numbers now. */
const droppedBindingsToast = (names: string[]) => ({ title: 'Bindings became numbers', hint: `${names.join(', ')}: ${names.length > 1 ? 'these values changed or their shape changed form, so they are now plain numbers' : 'this value changed or its shape changed form, so it is now a plain number'}. Bind them again in the feature editor.`, detail: '' });
/** What an in-place sketch edit keeps from the stored node: its node extras, and its body (`on`) unless the placed node names one. */
function keptFields(stored: ModelNode, placed: ModelNode): Partial<ModelNode> {
  const kept: Record<string, unknown> = {}, from = stored as unknown as Record<string, unknown>;
  for (const key of NODE_EXTRA_FIELDS) if (from[key] !== undefined) kept[key] = from[key];
  if (!('on' in placed) && from.on !== undefined) kept.on = from.on;
  return kept as Partial<ModelNode>;
}
/** Sketch placement, editing and Finish retain App's dispatch and sketch generation owner. */
export function useSketchActions({ model, editor, owner, worker, viewport, changes, onNotice: setToast, autoFrameReopened = true }: SketchActionOptions) {
  const { doc, evaluated, fresh, busy, bodies, selection, marker } = model;
  const { sketch, setSketch, sketchGeneration, recordDraft } = editor;
  const sketchRenderGeneration = sketchGeneration.current;
  const [finishRefusal, setFinishRefusal] = useState<{ generation: number; message: string; openChainToken?: number } | null>(null);
  const openChainTokenRef = useRef(0);
  const reopenedDraft = useRef<{ doc: StudioDoc; source: SketchNode; draft: SketchState; recoveredLengths: WeakSet<Polygon> } | null>(null);
  const pendingFinish = useRef<{ doc: StudioDoc; generation: number } | null>(null);
  const { docNow, acceptanceScope } = owner;
  const { engine, nextRevision } = worker;
  const { canChangeDocument, commit, commitDirect, setSelection, setEditNode, setActive, setPreviewBodies } = changes;
  const edgeCopyOwner = useRef({ doc, evaluated, fresh, busy, bodies, selection, scope: acceptanceScope });
  edgeCopyOwner.current = { doc, evaluated, fresh, busy, bodies, selection, scope: acceptanceScope };
  const edgeCopyRequest = useRef(0);
  /** The sketch's shapes as curves of the direct geometry (one per shape, through the sketch plane); the sketch is left. */
  const sketchToCurves = async () => {
    if (!sketch) return;
    const shapes = [...(sketch.done ?? []), ...(sketch.shape ? [sketch.shape] : [])], P = sketch.plane;
    // (A Bézier, Equation Curve, or unexploded Text that makes no curve is refused here, not handed on to direct geometry.)
    const refused = shapes.map(s => {
      if (s.kind === 'bezier') return bezierError(s.poles);
      if (s.kind === 'equation-curve') {
        if (!wellFormedEquationCurve(s)) return 'Equation curve has incomplete formulas or bounds.';
        return equationCurveError(s, doc.parameters);
      }
      if (s.kind === 'text') return sketchTextShapeError(s);
      return null;
    }).find(Boolean);
    if (refused) { setToast({ title: 'Cannot make curves', hint: refused, detail: '' }); return; }
    const curves = shapes.flatMap((s, idx) => s.kind === 'circle' ? [circleCurve(P, s.c, s.r)]
      : s.kind === 'rectangle' ? [outlineCurve(P, [s.a, [s.b[0], s.a[1]], s.b, [s.a[0], s.b[1]]], undefined, true)]
        : s.kind === 'bezier' ? (wellFormedBezier(s) ? [bezierCurve(P, s.poles)] : [])
        : s.kind === 'equation-curve' ? (wellFormedEquationCurve(s) && evaluateEquationCurveShape(s, doc.parameters).ok
          ? (() => {
              const c = equationCurveTo3D(P, s, doc.parameters, `equation_curve_${idx}`);
              const nurbs: NurbsCurve = {
                degree: c.degree,
                knots: [...c.knots],
                points: c.controlPoints.map(p => [p[0], p[1], p[2]]),
                weights: [...c.weights],
              };
              return [nurbs];
            })()
          : [])
        : s.kind === 'text' ? explodeSketchTextShape(s).shapes.map(poly => outlineCurve(P, poly.points, poly.bulges, true))
        : s.kind === 'polygon' && s.ellipse && s.closed && ellipseMatches(s) ? [ellipseCurve(P, s.ellipse)]
        : s.kind === 'slot' ? (() => { const l = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) || 1, n: [number, number] = [-(s.b[1] - s.a[1]) / l * s.r, (s.b[0] - s.a[0]) / l * s.r]; return [outlineCurve(P, [[s.a[0] - n[0], s.a[1] - n[1]], [s.b[0] - n[0], s.b[1] - n[1]], [s.b[0] + n[0], s.b[1] + n[1]], [s.a[0] + n[0], s.a[1] + n[1]]], [0, 1, 0, 1], true)]; })()
          : s.points.length >= 2 ? [outlineCurve(P, s.points, s.bulges, s.closed)] : []);
    if (!curves.length) { setToast({ title: 'Nothing to make curves of', hint: 'Draw lines, arcs, circles or Bézier curves in the sketch first.', detail: '' }); return; }
    if (curves.length > 64) { setToast({ title: 'Too many shapes', hint: 'Make curves of at most 64 outlines at a time.', detail: '' }); return; }
    const { importSource } = await loadDirect();
    const made = (doc.direct?.objects ?? []).filter(o => o.name.startsWith('Sketch curve')).length;
    // (The source refuses what it cannot hold, e.g. coordinates beyond 1e6 mm: a message, not an unhandled rejection.)
    let next: DirectGeometry;
    try { next = importSource(doc.direct ?? emptyDirect(), curvesSource('sketch', curves), `Sketch curve ${made + 1}`); }
    catch (error) { setToast({ title: 'Cannot make curves', hint: error instanceof Error ? error.message : String(error), detail: '' }); return; }
    if (!commitDirect(next, next.objects.slice(doc.direct?.objects.length ?? 0).map(o => o.id))) return;
    setSketch(null);
  };
  /** Convert active or all sketch text entities into ordinary editable closed contours (single draft undo step). */
  const explodeSketchText = (): boolean => {
    if (!sketch || !ownsSketch()) return false;
    const result = explodeSketchDraftText(sketch);
    if ('error' in result) {
      setToast({ title: 'Cannot explode text', hint: result.error, detail: '' });
      return false;
    }
    commitDraft(sketch, { ...detachSketchLink(result.state), tool: 'select', picked: [], editDim: null });
    return true;
  };
  /** Native coefficients when owned; existing line/circle display fallback is explicitly disclosed. */
  const edgesToCurves = async () => {
    if (!fresh || busy || !canChangeDocument()) return;
    const captured = edgeCopyOwner.current, ticket = ++edgeCopyRequest.current;
    const owns = () => edgeCopyRequest.current === ticket && docNow.current === doc
      && ownsNativeEdgeCopy(captured, edgeCopyOwner.current);
    try {
      let approximate = false;
      const curves = await readOwnedNativeEdges(selection.edges, async pick => {
        const body = bodies[pick.body], edge = body?.mesh.edges[pick.edge], joint = edge?.nativeJoint;
        if (body && joint) return engine.nativeEdgeCurve(evaluated, body.key, joint);
        if (body && edge && (edge.straight || edge.nativeCircle)) {
          const curve = edgeCurve(body.mesh, pick.edge);
          if (curve) { approximate ||= !edge.straight; return { curve, edgeId: String(pick.edge), edgeName: edge.names.join(',') }; }
        }
        throw new Error('This displayed edge has no copyable native curve or supported line/circle display. No curve was added.');
      }, owns);
      if (!curves || !owns()) return;
      const { importSource } = await loadDirect();
      if (!owns() || !canChangeDocument()) return;
      const made = (doc.direct?.objects ?? []).filter(o => o.name.startsWith('Edge curve')).length;
      const next = importSource(doc.direct ?? emptyDirect(), nativeEdgeCurveSource(curves), `Edge curve ${made + 1}${approximate ? ' · Display approximation' : ''}`);
      if (!owns()) return;
      commitDirect(next, next.objects.slice(doc.direct?.objects.length ?? 0).map(o => o.id));
    } catch (error) {
      if (owns()) setToast({ title: 'Cannot copy this edge', hint: error instanceof Error ? error.message : String(error), detail: '' });
    }
  };
  const ownsSketch = () => docNow.current === doc && sketchGeneration.current === sketchRenderGeneration;
  const commitDraft = (before: SketchState, next: SketchState) => {
    let finalNext = next;
    if (next.offsets?.length && next.offsets === before.offsets && next !== before && !next.band) {
      const synced = syncSketchOffsets(draftShapeOrder(next), next.offsets, doc.parameters, { pruneMissingSources: true, skipProfileCheck: true });
      if (!synced.ok) {
        setToast({ title: 'Cannot update associative offset', hint: offsetRecoveryMessage(synced.error), detail: '' });
        return;
      }
      if (!next.shape) {
        finalNext = { ...next, done: synced.shapes, offsets: synced.offsets };
      } else {
        const activeId0 = next.shape.ids?.[0];
        const idx = activeId0 ? synced.shapes.findIndex(x => x.ids?.[0] === activeId0) : -1;
        if (idx >= 0) {
          finalNext = { ...next, shape: synced.shapes[idx], done: synced.shapes.filter((_, k) => k !== idx), offsets: synced.offsets };
        } else {
          finalNext = { ...next, shape: null, done: synced.shapes, activeOutlineIndex: undefined, offsets: synced.offsets };
        }
      }
    }
    setSketch(finalNext);
    recordDraft?.(before, finalNext);
  };
  /** Moves the sketch to another plane (its shapes keep their plane coordinates) and faces it. */
  const placeSketch = (kind: SketchAnchor['kind'], offset: number, angle = 0, planeRef?: number) => {
    if (!sketch || !ownsSketch()) return;
    const anchor = sketch.anchor ?? { kind: 'xy', offset: 0 };
    if (anchor.kind === kind && anchor.offset === offset && (anchor.angle ?? 0) === angle && anchor.planeRef === planeRef) return;
    const face = sketch.anchor?.face, base = kind === 'face' ? face?.base ?? null : null;
    let constructionPlane = sketch.anchor?.constructionPlane;
    if (kind === 'construction' && planeRef !== undefined) {
      try {
        const brepMap = new Map<string, ReturnType<typeof partBreps>[number]['brep']>();
        for (const item of partBreps(doc)) {
          const ref = bodyNodeOf(doc.nodes, item.key);
          const feature = ref ? featureId(doc.nodes, ref.node) : item.key;
          const outId = ref?.side === 'negative' ? `${feature}/0`
            : ref?.side === 'positive' ? `${feature}/1`
              : ref?.side.startsWith('part') ? `${feature}/${ref.side.slice(4)}`
                : feature;
          brepMap.set(outId, item.brep);
          brepMap.set(feature, item.brep);
        }
        const planeNode = doc.nodes[planeRef];
        const missingDep = planeNode ? parentsOf(planeNode).some(dep => !brepMap.has(featureId(doc.nodes, dep))) : false;
        if (missingDep) {
          for (const item of partBreps(prefixDoc(doc, planeRef))) {
            const ref = bodyNodeOf(doc.nodes, item.key);
            const feature = ref ? featureId(doc.nodes, ref.node) : item.key;
            if (!brepMap.has(feature)) brepMap.set(feature, item.brep);
          }
        }
        constructionPlane = evaluateConstructionPlaneNode(doc, planeRef, undefined, brepMap).plane;
      } catch {
        return;
      }
    }
    const source = kind === 'construction' ? constructionPlane
      : kind === 'midpoint' ? sketch.anchor?.midpointPlane : kind === 'vertices' ? sketch.anchor?.vertexPlane
      : kind === 'face' ? face?.plane ?? standardPlane('xy') : standardPlane(kind);
    if (!source) return;
    const plane = offsetPlane(tiltPlane(source, angle), offset);
    const next = { ...(JSON.stringify(sketch.plane) === JSON.stringify(plane) ? sketch : detachSketchLink(sketch)),
      plane, base, anchor: { ...anchor, kind, offset, angle, ...(kind === 'construction' ? { planeRef, constructionPlane } : {}) } };
    commitDraft(sketch, next);
    const [min, max] = sketchRegion(bodies, plane);
    viewport.current?.frameSketch(min, max, plane);
  };

  /** Offsets the active/latest shape (closed or open chain) parametrically, creating 1 or multiple associative copies in one undo step. */
  const offsetSketch = (input: number | {
    distance: string | number;
    instances?: string | number;
    side?: SketchOffsetSide;
    cornerStyle?: SketchOffsetCornerStyle;
    symmetric?: boolean;
  }): string | undefined => {
    if (!sketch || !ownsSketch()) return 'The sketch changed. Try again on the current outline.';
    const targetInfo = sketchOffsetTarget(sketch) ?? sketchOpenChainOffsetTarget(sketch);
    if (!targetInfo || targetInfo.index < 0) return 'Draw a closed shape or open chain first.';

    let distanceDim: Dim;
    let instancesDim: Dim | undefined;
    let side: SketchOffsetSide;
    let cornerStyle: SketchOffsetCornerStyle | undefined;
    let symmetric: boolean | undefined;

    if (typeof input === 'number') {
      if (!Number.isFinite(input) || input === 0) return 'Give the offset a nonzero distance.';
      distanceDim = Math.abs(input);
      side = input > 0 ? 'out' : 'in';
    } else {
      const distParsed = parseOffsetMagnitudeOrExpr(String(input.distance), doc.parameters);
      if ('error' in distParsed) return offsetRecoveryMessage(distParsed.error);
      const instParsed = parseOffsetInstancesOrExpr(input.instances === undefined ? '1' : String(input.instances), doc.parameters);
      if ('error' in instParsed) return instParsed.error;
      distanceDim = distParsed.dim;
      instancesDim = typeof instParsed.dim === 'number' && instParsed.dim === 1 ? undefined : instParsed.dim;
      side = input.side ?? 'out';
      cornerStyle = input.cornerStyle;
      symmetric = input.symmetric;
    }

    const ordered = draftShapeOrder(sketch);
    const isOpenTarget = targetInfo.shape.kind === 'polygon' && !targetInfo.shape.closed;
    const original = sketchFinishInputs(sketch).joined;
    const alreadyInvalidClosed = !isOpenTarget && (!!unfinishedChain(original, doc.parameters) || 'error' in profileOf(original, doc.parameters));
    const added = addSketchOffset(
      ordered,
      sketch.offsets,
      sketch.offsetSeq,
      targetInfo.index,
      {
        distance: distanceDim,
        ...(instancesDim !== undefined ? { instances: instancesDim } : {}),
        side,
        ...(cornerStyle ? { cornerStyle } : {}),
        ...(symmetric ? { symmetric: true } : {}),
      },
      doc.parameters,
      { skipProfileCheck: Boolean(sketch.band) || isOpenTarget || alreadyInvalidClosed },
    );
    if (!added.ok) return offsetRecoveryMessage(added.error);

    const next: SketchState = {
      ...detachSketchLink(sketch),
      shape: null,
      done: added.shapes,
      offsets: added.offsets,
      offsetSeq: added.offsetSeq,
      activeOutlineIndex: undefined,
      picked: [],
      editDim: null,
    };
    commitDraft(sketch, next);
  };

  /** Edits an existing associative offset relation (`distance`, `instances`, `side`, `cornerStyle`, `symmetric`) in one undo step. */
  const editSketchOffset = (
    offsetId: string,
    patch: {
      distance?: string | number;
      instances?: string | number;
      side?: SketchOffsetSide;
      cornerStyle?: SketchOffsetCornerStyle;
      symmetric?: boolean;
    },
  ): string | undefined => {
    if (!sketch || !ownsSketch()) return 'The sketch changed. Try again on the current outline.';
    let distanceDim: Dim | undefined;
    let instancesDim: Dim | undefined;
    let hasInstancesPatch = false;
    if (patch.distance !== undefined) {
      const distParsed = parseOffsetMagnitudeOrExpr(String(patch.distance), doc.parameters);
      if ('error' in distParsed) return offsetRecoveryMessage(distParsed.error);
      distanceDim = distParsed.dim;
    }
    if (Object.hasOwn(patch, 'instances') && patch.instances !== undefined) {
      const instParsed = parseOffsetInstancesOrExpr(String(patch.instances), doc.parameters);
      if ('error' in instParsed) return instParsed.error;
      instancesDim = typeof instParsed.dim === 'number' && instParsed.dim === 1 ? undefined : instParsed.dim;
      hasInstancesPatch = true;
    }

    const ordered = draftShapeOrder(sketch);
    const hasOpen = ordered.some(s => !s.construction && s.kind === 'polygon' && !s.closed);
    const updated = updateSketchOffset(
      ordered,
      sketch.offsets,
      offsetId,
      {
        ...(distanceDim !== undefined ? { distance: distanceDim } : {}),
        ...(hasInstancesPatch ? { instances: instancesDim } : {}),
        ...(patch.side !== undefined ? { side: patch.side } : {}),
        ...(patch.cornerStyle !== undefined ? { cornerStyle: patch.cornerStyle } : {}),
        ...(patch.symmetric !== undefined ? { symmetric: patch.symmetric } : {}),
      },
      doc.parameters,
      { offsetSeq: sketch.offsetSeq, skipProfileCheck: Boolean(sketch.band) || hasOpen },
    );
    if (!updated.ok) return offsetRecoveryMessage(updated.error);

    commitDraft(sketch, {
      ...detachSketchLink(sketch),
      shape: null,
      done: updated.shapes,
      offsets: updated.offsets,
      offsetSeq: updated.offsetSeq,
      activeOutlineIndex: undefined,
      picked: [],
      editDim: null,
    });
  };

  /** Removes an associative offset relation (either deleting derived contours or keeping them as independent outlines) in one undo step. */
  const removeSketchOffsetRelation = (offsetId: string, keepGeometry = false) => {
    if (!sketch || !ownsSketch()) return;
    const removed = removeSketchOffset(draftShapeOrder(sketch), sketch.offsets, offsetId, { keepGeometry });
    commitDraft(sketch, {
      ...detachSketchLink(sketch),
      shape: null,
      done: removed.shapes,
      offsets: removed.offsets,
      activeOutlineIndex: undefined,
      picked: [],
      editDim: null,
    });
  };
  const replaceDraftShapes = (before: SketchState, shapes: SketchShape[]) => {
    commitDraft(before, { ...detachSketchLink(before), shape: null, done: shapes, activeOutlineIndex: undefined, picked: [], editDim: null });
  };
  const useFaceOutline = (asReferences: boolean) => {
    if (!sketch || !ownsSketch()) return;
    const { anchor, done, shape } = sketch;
    const outline = anchor?.face?.outline;
    if (anchor?.kind !== 'face' || anchor.offset || anchor.angle || !outline?.length) return;
    const copied = asReferences ? outline.map(source => ({ ...source, construction: true as const })) : outline;
    replaceDraftShapes(sketch, [...(done ?? []), ...(shape ? [shape] : []), ...copied]);
  };
  const clearSketchProfile = () => {
    if (!sketch || !ownsSketch() || (!sketch.shape && !sketch.done?.length)) return;
    commitDraft(sketch, clearProfileIdentity(detachSketchLink(sketch)));
  };
  const dragTrim = (source: DragTrimOwner, plan: DragTrimPlan) => {
    if (source.sketch !== sketch || source.doc !== doc || source.scope !== acceptanceScope || !ownsSketch()) return;
    if ('error' in plan) { setToast({ title: 'Could not trim the stroke', hint: plan.error, detail: '' }); return; }
    if (plan.intervals.length) replaceDraftShapes(source.sketch, plan.shapes);
  };
  /** Trims, extends or splits the piece of the sketch at `at` (plane mm); open pieces meeting end to end join. */
  const trimSketch = (op: 'trim' | 'extend' | 'split', at: [number, number], tol: number) => {
    if (!sketch || !ownsSketch()) return;
    const { shapes, protectedShapes } = sketchCutInputs(sketch);
    const ready = shapes.map(x => x.kind === 'polygon' && !protectedShapes?.has(x) ? { ...x, pending: false } : x);
    const r = op === 'trim' ? trimAt(ready, at, tol, protectedShapes, undefined, protectedShapes)
      : (op === 'extend' ? extendAt : splitAt)(ready, at, tol, protectedShapes);
    if ('error' in r) { setToast({ title: op === 'trim' ? 'Nothing to trim there' : op === 'extend' ? 'Nothing to extend there' : 'Nothing to split there', hint: r.error, detail: '' }); return; }
    replaceDraftShapes(sketch, r.shapes);
  };
  const trimSelectedEdge = (active: SketchState) => {
    if (!sketch || !ownsSketch() || active.tool !== 'select' || active.shape?.kind !== 'polygon') return false;
    const pick = active.picked?.[0];
    if (pick?.kind !== 'edge' || active.picked?.length !== 1) return false;
    const { shapes, protectedShapes } = sketchCutInputs(active);
    const restriction = directTrimRestriction(active);
    if (restriction) {
      setToast({ title: 'Cannot trim the highlighted line', hint: restriction, detail: '' });
      return false;
    }
    const shape = shapes.indexOf(active.shape), side = pick.i;
    const first = active.shape.points[side], last = active.shape.points[(side + 1) % active.shape.points.length];
    if (shape < 0 || !first || !last) return false;
    const at: [number, number] = [(first[0] + last[0]) / 2, (first[1] + last[1]) / 2];
    const result = trimAt(shapes, at, 1e-6, protectedShapes, { shape, side }, protectedShapes);
    if ('error' in result) {
      setToast({ title: 'Cannot trim the highlighted line', hint: 'A crossing splits the line at its midpoint. Use Trim and click the part to remove.', detail: '' });
      return false;
    }
    replaceDraftShapes(sketch, result.shapes);
    return true;
  };
  /** B1: Make band from the Band tool's picks (they become construction); refused with the reason, the sketch left as it is. */
  const makeSketchBand = (offset: number, width?: number) => {
    if (!sketch || !ownsSketch()) return;
    const r = bandMake(sketch, offset, width);
    if ('error' in r) { setToast({ title: 'Cannot make the band', hint: r.error, detail: '' }); return; }
    commitDraft(sketch, r.state);
  };
  const editSketchBand = (patch: Parameters<typeof bandEdit>[1]) => {
    if (!sketch?.band || !ownsSketch()) return;
    const next = bandEdit(sketch, patch);
    if (next.band?.offset === sketch.band.offset && next.band?.width === sketch.band.width) return;
    commitDraft(sketch, next);
  };
  const removeSketchBand = () => {
    if (!sketch?.band || !ownsSketch()) return;
    commitDraft(sketch, bandRemove(sketch));
  };
  /** Reopens the sketch node `index` in the sketcher (Select tool, its kept constraints back); Finish writes it back in place. */
  const editSketch = (index: number, docOverride?: StudioDoc) => {
    const sourceDoc = docOverride ?? doc;
    const stored = sourceDoc.nodes[index];
    if (stored?.kind === 'rounded-rectangle-inset'
      || (sourceDoc.nodes[1]?.kind === 'rounded-rectangle-inset' && index === sourceDoc.nodes[1].sourceSketch)) {
      setToast({ title: 'Rounded inset is read-only', hint: 'Open another part to edit it.', detail: '' });
      return;
    }
    if (stored?.kind === 'driven-sketch') { setToast({ title: 'Cannot edit sketch', hint: 'Unbind the line length before editing this sketch.', detail: '' }); return; }
    if (stored?.kind !== 'sketch') return;
    if (sourceDoc.nodes.some(node => node.kind === 'region-extrude' && node.sketch === index)) {
      setToast({ title: 'Region source is locked', hint: 'Remove the region extrusion before editing its source sketch.', detail: '' });
      return;
    }
    let node: SketchNode;
    try {
      node = stored.association !== undefined ? resolveAssociativeSketch(sourceDoc, index) : currentPocketSketch(sourceDoc, index);
    }
    catch (error) { setToast({ title: 'Cannot open linked sketch', hint: error instanceof Error ? error.message : String(error), detail: '' }); return; }
    // Bound dimensions open as the parameters' current values; a missing parameter refuses the reopen.
    let reopened: ReturnType<typeof sketchShapes>;
    try { reopened = sketchShapes(node, sourceDoc.parameters); }
    catch (error) { setToast({ title: 'Cannot open sketch', hint: error instanceof Error ? error.message.replace(/^\[[A-Z_]+\] /, '') : String(error), detail: '' }); return; }
    const { shape, done, positional } = reopened;
    let plane: SketchPlane = node.plane ? { origin: [...node.plane.origin], normal: [...node.plane.normal], xAxis: [...node.plane.xAxis] } : xyPlane();
    let constructionAnchor: SketchAnchor | undefined;
    if (node.planeRef !== undefined) {
      try {
        const brepMap = new Map<string, ReturnType<typeof partBreps>[number]['brep']>();
        for (const item of partBreps(sourceDoc)) {
          const ref = bodyNodeOf(sourceDoc.nodes, item.key);
          const feature = ref ? featureId(sourceDoc.nodes, ref.node) : item.key;
          const outId = ref?.side === 'negative' ? `${feature}/0`
            : ref?.side === 'positive' ? `${feature}/1`
              : ref?.side.startsWith('part') ? `${feature}/${ref.side.slice(4)}`
                : feature;
          brepMap.set(outId, item.brep);
          brepMap.set(feature, item.brep);
        }
        const planeNode = sourceDoc.nodes[node.planeRef];
        const missingDep = planeNode ? parentsOf(planeNode).some(dep => !brepMap.has(featureId(sourceDoc.nodes, dep))) : false;
        if (missingDep) {
          for (const item of partBreps(prefixDoc(sourceDoc, node.planeRef))) {
            const ref = bodyNodeOf(sourceDoc.nodes, item.key);
            const feature = ref ? featureId(sourceDoc.nodes, ref.node) : item.key;
            if (!brepMap.has(feature)) brepMap.set(feature, item.brep);
          }
        }
        plane = evaluateConstructionPlaneNode(sourceDoc, node.planeRef, undefined, brepMap).plane;
        constructionAnchor = { kind: 'construction', offset: 0, planeRef: node.planeRef, constructionPlane: plane };
      } catch (error) {
        setToast({ title: 'Cannot open sketch', hint: error instanceof Error ? error.message : String(error), detail: '' });
        return;
      }
    }
    setEditNode(null); setActive(null); setPreviewBodies(null); setSelection(emptySel);
    const reopenedOutline = !constructionAnchor && node.on
      ? resolveReopenedFaceOutline(sourceDoc, index, node.on, plane, bodies)
      : undefined;
    const floor = node.pocketFloor && node.on
      ? { kind: 'face' as const, offset: 0, face: { plane, base: node.on, pocketFloor: node.pocketFloor, ...(reopenedOutline ? { outline: reopenedOutline } : {}) } }
      : undefined;
    const faceAnchor = floor ?? (reopenedOutline && node.on
      ? { kind: 'face' as const, offset: 0, face: { plane, base: node.on, outline: reopenedOutline } }
      : undefined);
    const anchor = constructionAnchor ?? faceAnchor;
    const draft = startPicking({ plane, tool: 'select', shape, done, base: floor?.face.base ?? (node.association ? node.on ?? node.association.source : null), ...(anchor ? { anchor } : {}), editNode: index, ...(reopened.band ? { band: reopened.band } : {}), ...(reopened.offsets ? { offsets: reopened.offsets } : {}), ...(reopened.offsetSeq !== undefined ? { offsetSeq: reopened.offsetSeq } : {}), ...(shape?.ids?.length ? { mainIds: shape.ids } : {}), ...(node.association ? { association: node.association } : {}), ...(positional ? { positional } : {}) }, 'select');
    reopenedDraft.current = { doc: sourceDoc, source: stored, draft, recoveredLengths: new WeakSet() };
    setSketch(draft);
    if (autoFrameReopened) { const [min, max] = sketchRegion(bodies, plane); viewport.current?.frameSketch(min, max, plane); }
  };
  const fitActiveSketch = () => {
    if (!sketch || !ownsSketch()) return;
    const [min, max] = manualSketchRegion(bodies, sketch, doc.parameters);
    viewport.current?.frameActiveSketch(min, max, sketch.plane);
  };
  const linkSketchInset = (insetMM: number): string | undefined => {
    const source = sketch?.anchor?.face?.linkSource;
    if (!sketch || !source || !ownsSketch()) return;
    if (!Number.isFinite(insetMM) || insetMM <= 0) return 'Enter an Offset distance greater than zero.';
    if (sketch.shape || sketch.done?.length) { setToast({ title: 'Cannot link face outline', hint: 'Start with an empty sketch. Existing shapes are preserved.', detail: '' }); return; }
    try {
      const association = { ...source, insetMM }, index = doc.nodes.length;
      const candidate = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [1, 1], association } as SketchNode);
      const node = resolveAssociativeSketch(candidate, index), { shape, done } = sketchShapes(node);
      const plane = planeOf(node);
      setSketch({ ...sketch, plane, shape, done, base: association.source, association, associationDetached: false });
    } catch (error) {
      if (isRefusal(error, 'BAD_REFERENCE') && error.details?.field === 'insetMM' && typeof error.details.reason === 'string')
        return `${error.details.reason.replace(/: use a smaller one\.$/, '.')} Enter a smaller Offset distance and try again.`;
      setToast({ title: 'Cannot link face outline', hint: error instanceof Error ? error.message : String(error), detail: '' });
    }
  };
  function currentSketchSource() {
    const opened = reopenedDraft.current, index = sketch?.editNode;
    if (!opened || opened.doc !== doc || index === undefined || opened.draft.editNode !== index || docNow.current !== doc ||
      sketchGeneration.current !== sketchRenderGeneration || docNow.current.nodes[index] !== opened.source) return undefined;
    return opened;
  }

  const finishSketch = useCallback((options?: { allowOpen?: boolean; onFinished?: (outcome: { empty: boolean; nextDoc: StudioDoc; sketchIndex?: number; nextSelection: Selection }) => void }) => {
    if (!canChangeDocument()) return;
    if (sketch?.editNode !== undefined && (doc.nodes[sketch.editNode]?.kind === 'driven-sketch' || docNow.current.nodes[sketch.editNode]?.kind === 'driven-sketch')) {
      setToast({ title: 'Cannot edit sketch', hint: 'Unbind the line length before editing this sketch.', detail: '' }); return;
    }
    if (!sketch || (!sketch.shape && !sketch.done?.length)) {
      setSketch(null);
      if (sketch) options?.onFinished?.({ empty: true, nextDoc: doc, nextSelection: emptySel });
      return;
    }
    const opened = reopenedDraft.current;
    const stored = sketch.editNode === undefined ? undefined : doc.nodes[sketch.editNode];
    // Keep the source and history of an unchanged sketch. Legacy positional sides still need migration.
    if (opened && !sketch.positional && stored === opened.source && sketch.editNode === opened.draft.editNode
      && sketch.shape === opened.draft.shape && sketch.done === opened.draft.done
      && sketch.plane === opened.draft.plane && sketch.base === opened.draft.base
      && sketch.band === opened.draft.band && sketch.association === opened.draft.association
      && sketch.associationDetached === opened.draft.associationDetached) {
      setSketch(null);
      if (sketch.editNode !== undefined) {
        const sel: Selection = { ...emptySel, sketches: [sketch.editNode] };
        setSelection(sel);
        options?.onFinished?.({ empty: false, nextDoc: doc, sketchIndex: sketch.editNode, nextSelection: sel });
      }
      return;
    }
    const requestedGeneration = sketchGeneration.current;
    const publishRefusal = (notice: StudioNotice) => setToast({
      ...notice, documentSource: { doc }, sketchGeneration: requestedGeneration,
    });
    const pending = pendingFinish.current;
    if (pending?.doc === doc && pending.generation === requestedGeneration) return;
    const linked = !!(sketch.association || sketch.associationDetached);
    const requestCurrent = () => docNow.current === doc && sketchGeneration.current === requestedGeneration;
    const evaluateFinish = (candidate: StudioDoc, apply: () => void) => {
      const request = { doc, generation: requestedGeneration };
      const result = engine.evaluate(candidate, nextRevision());
      pendingFinish.current = request;
      result.then(reply => {
        if (pendingFinish.current === request) pendingFinish.current = null;
        if (!reply || !requestCurrent()) return;
        if (!reply.ok) { publishRefusal(reply.error); return; }
        apply();
      });
    };
    // A reopened sketch keeps its main profile first (the first outer shape is the main one).
    // (Open lines and arcs meeting end to end are one outline.)
    // Allocate current shape IDs here; unchanged legacy construction records are reconciled below.
    let finishing = sketch;
    if (sketch.clearedSideIds !== undefined) {
      if (sketch.band || stored?.kind === 'sketch' && stored.profile === 'band') {
        setFinishRefusal({ generation: requestedGeneration, message: 'A band cannot be replaced after Clear profile. Press Escape to cancel sketch editing, then reopen the original band; or create a separate sketch.' });
        return;
      }
      try { finishing = prepareClearedProfile(sketch); }
      catch (error) { setFinishRefusal({ generation: requestedGeneration, message: String(error instanceof Error ? error.message : error) }); return; }
    }
    const { authored, protectedShapes, joined } = sketchFinishInputs(finishing);
    const openChain = sketch.band || options?.allowOpen ? undefined : unfinishedChain(joined, doc.parameters);
    if (openChain) {
      openChainTokenRef.current += 1;
      setFinishRefusal({ generation: requestedGeneration, message: openChainFinishGuidance(joined), openChainToken: openChainTokenRef.current });
      return;
    }
    const shapes = withIds(joined, undefined, protectedShapes);
    const pendingAssignments: { name: string; value: number; expr: string | null }[] = [];
    const seenPending = new Set<string>();
    for (const s of shapes) {
      for (const [name, p] of Object.entries(s.pendingParams ?? {})) {
        if (seenPending.has(name)) continue;
        seenPending.add(name);
        pendingAssignments.push({ name, value: p.value, expr: p.expr });
      }
    }
    let docWithParams = doc;
    if (pendingAssignments.length > 0) {
      try {
        docWithParams = applyInlineParameterBatch(doc, pendingAssignments);
      } catch (error) {
        publishRefusal({
          title: 'Cannot finish sketch parameters',
          hint: error instanceof Error ? error.message : String(error),
          detail: '',
        });
        return;
      }
    }
    // A band sketch holds the band and its construction sources only (the model refuses anything else, and a band that cannot be made).
    const banded = sketch.band ? bandSketchNode(shapes, sketch.band) : null;
    if (banded && 'error' in banded) { publishRefusal({ title: 'Cannot finish the band', hint: banded.error, detail: '' }); return; }
    const textItems = banded ? [] : sketchShapesToTexts(shapes);
    for (const shapeItem of shapes) {
      if (shapeItem.kind === 'text') {
        const err = sketchTextShapeError(shapeItem);
        if (err) { publishRefusal({ title: 'Finish text first', hint: err, detail: '' }); return; }
      }
    }
    const hasGeometry = shapes.some(x => !x.construction && x.kind !== 'bezier' && x.kind !== 'text');
    let baseProfileNode: SketchNode;
    let joinedEquationCurveUsed = false;
    let profileKindForBezier: SketchNode['profile'] = 'text';
    if (!banded && !hasGeometry && textItems.length > 0) {
      baseProfileNode = { kind: 'sketch', profile: 'text', texts: textItems } as SketchNode;
    } else {
      const allowNested = hasMultiInstanceOffset(sketch.offsets, docWithParams.parameters);
      const selectedRegionIds = sketch.selectedRegionIds?.length ? sketch.selectedRegionIds : undefined;
      const profile = banded ?? (options?.allowOpen
        ? openProfileOf(shapes, sketch.plane, docWithParams.parameters)
        : profileOf(shapes, docWithParams.parameters, { allowNested, ...(selectedRegionIds ? { autoRegions: true, selectedRegionIds } : {}) }));
      if ('error' in profile) { publishRefusal({ title: 'Finish the profile first', hint: profile.error, detail: '' }); return; }
      profileKindForBezier = profile.node.profile;
      joinedEquationCurveUsed = profile.node.profile === 'loop' && profile.node.closed !== false && shapes.some(s => s.kind === 'polygon' && !s.construction && !s.closed);
      baseProfileNode = textItems.length > 0 ? { ...profile.node, texts: textItems } as SketchNode : profile.node;
    }
    // Construction shapes, Béziers, and standalone open Equation Curves are kept with the sketch. A joined open Equation Curve consumed by profile: 'loop' is not duplicated into construction.
    let refs = banded ? [] : shapes
      .filter(x => (x.construction && x.kind !== 'text') || (x.kind === 'bezier' && profileKindForBezier !== 'curve')
        || (x.kind === 'equation-curve' && !shapeNode(x, docWithParams.parameters) && !joinedEquationCurveUsed))
      .map(x => {
        const clean = x.kind === 'bezier' && x.construction ? (({ construction: _c, ...rest }) => rest as SketchShape)(x) : x;
        if ('offsetOf' in clean) {
          const rest = { ...clean };
          delete (rest as { offsetOf?: unknown }).offsetOf;
          return rest as SketchShape;
        }
        return clean;
      });
    const storedSketch = sketch.editNode === undefined ? undefined : doc.nodes[sketch.editNode];
    if (!banded && storedSketch?.kind === 'sketch') refs = preserveConstruction((storedSketch.construction ?? []) as SketchShape[], authored, refs);
    const node = {
      ...(refs.length ? { ...baseProfileNode, construction: refs } : baseProfileNode),
      ...(sketch.offsets?.length ? { offsets: sketch.offsets } : {}),
      ...(sketch.offsetSeq !== undefined ? { offsetSeq: sketch.offsetSeq } : {}),
    } as SketchNode;
    const face = sketch.anchor;
    const pocketFloor = !sketch.association && node.profile === 'rectangle' && !node.regions?.length && !node.holes?.length
      && face?.kind === 'face' && !face.offset && !face.angle
      ? face.face?.pocketFloor : undefined;
    // A linked pocket sketch retains its authored frame. Evaluation supplies its current Z.
    const linkedPlaneRef = face?.kind === 'construction' && face.planeRef !== undefined && !face.offset && !face.angle ? face.planeRef : undefined;
    const plane = pocketFloor && storedSketch?.kind === 'sketch' && storedSketch.pocketFloor ? storedSketch.plane! : sketch.plane;
    const placedNode: ModelNode = { ...node, ...(linkedPlaneRef !== undefined ? { planeRef: linkedPlaneRef } : isDefaultPlane(plane) && !pocketFloor ? {} : { plane: { origin: [...plane.origin], normal: [...plane.normal], xAxis: [...plane.xAxis] } }), ...(pocketFloor ? { pocketFloor } : {}), ...(sketch.association ? { association: sketch.association } : {}), ...((sketch.association || sketch.associationDetached || pocketFloor) && sketch.base ? { on: sketch.base } : {}) } as SketchNode;
    if (sketch.editNode !== undefined) {
      const at = sketch.editNode;
      // Each bound value the person did not change keeps its parameter.
      const stored = doc.nodes[at], rebound = stored.kind === 'sketch' && placedNode.kind === 'sketch' ? rebindDims(stored, placedNode, docWithParams.parameters) : { node: placedNode, dropped: [] as string[] };
      const replacement = { ...rebound.node, ...keptFields(stored, placedNode) } as ModelNode;
      // A tool change or an undone draft edit can rebuild the same authored sketch.
      if (!sketch.positional && pendingAssignments.length === 0 && stored.kind === 'sketch' && canonical(replacement) === canonical(stored)) {
        setSketch(null);
        const sel: Selection = { ...emptySel, sketches: [at] };
        if (options?.onFinished) {
          setSelection(sel);
          options.onFinished({ empty: false, nextDoc: doc, sketchIndex: at, nextSelection: sel });
        }
        return;
      }
      const edited = { ...docWithParams, nodes: dropStaleMade(docWithParams.nodes, docWithParams.nodes.map((n, k) => k === at ? replacement : n)) };
      // (A sketch from before R10a getting its side ids: the features on it keep their references, by the new names.)
      const tags = (placedNode as SketchNode).sideTags, next = sketch.positional && tags && !(doc.nodes[at] as SketchNode).sideTags ? renameToTagged(edited, at, sketch.positional, tags, featureId) : edited;
      const usesLinkedAxis = next.nodes.some(node => node.kind === 'revolve' && node.axisRef && !node.suppressed);
      const candidate = linked || usesLinkedAxis ? next : prefixDoc(next, marker ?? next.nodes.length);
      evaluateFinish(candidate, () => {
        if (!commit(next)) return;
        const committed = docNow.current;
        setSketch(null);
        const sel: Selection = { ...emptySel, sketches: [at] };
        if (options?.onFinished) {
          setSelection(sel);
          options.onFinished({ empty: false, nextDoc: committed, sketchIndex: at, nextSelection: sel });
        } else if (rebound.dropped.length) {
          setToast(droppedBindingsToast(rebound.dropped));
        }
      });
      return;
    }
    // A finished sketch is a feature of its own (it remembers the body it was drawn on): picked, ready
    // for Extrude, Revolve, Pipe or Loft.
    const base = sketch.base ?? null, next = withNode(docWithParams, { ...placedNode, ...(base ? { on: base } : {}) } as SketchNode);
    const sketchIndex = next.nodes.length - 1;
    const nextSelection: Selection = { ...emptySel, sketches: [sketchIndex] };
    if (sketch.association || pocketFloor) {
      evaluateFinish(next, () => {
        if (!commit(next)) return;
        const committed = docNow.current;
        setSketch(null);
        setSelection(nextSelection);
        options?.onFinished?.({ empty: false, nextDoc: committed, sketchIndex, nextSelection });
      });
      return;
    }
    if (!commit(next)) return; const committed = docNow.current; setSketch(null);
    setSelection(nextSelection);
    options?.onFinished?.({ empty: false, nextDoc: committed, sketchIndex, nextSelection });
  }, [sketch, doc, marker, commit, engine, setSketch, acceptanceScope]);

  const finishError = sketch && finishRefusal?.generation === sketchGeneration.current ? finishRefusal.message : null;
  const finishOpenChainToken = sketch && finishRefusal?.generation === sketchGeneration.current ? (finishRefusal.openChainToken ?? null) : null;
  return { fitActiveSketch, currentSketchSource, makeSketchBand, editSketchBand, removeSketchBand, placeSketch, sketchToCurves, explodeSketchText, edgesToCurves, offsetSketch, editSketchOffset, removeSketchOffsetRelation, useFaceOutline, clearSketchProfile, trimSketch, trimSelectedEdge, dragTrim, editSketch, linkSketchInset, finishSketch, finishError, finishOpenChainToken };
}
