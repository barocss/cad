import { createElement, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import {
  bodyNodeOf,
  calibrateDocCanvas,
  canvasMimeFromFile,
  canvasPlaneToWorld,
  canvasRayOnPlane,
  createDocCanvas,
  DEFAULT_CANVAS_EXTENT_MM,
  detachCanvasPlane,
  featureId,
  getBlob,
  isConstructionPlaneNode,
  isPlanePointOnCanvas,
  reattachCanvasPlane,
  removeCanvas,
  setCanvasHidden,
  updateCanvas,
  withCanvas,
  withNode,
  type CanvasPatch,
  type CanvasPlaneKind,
  type DocCanvas,
  type DocPlane,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import type { Selection } from '@barocss/cad-model/app';
import { evaluateConstructionPlaneNode, partBreps, type BodyResult } from '@barocss/cad-model/engine';
import {
  planeOfDisplayFace,
  standardPlane,
  traceCanvasToSketchShapes,
  tracedSketchNodeFromShapes,
  type CanvasTraceOptions,
  type CanvasTraceResult,
  type SketchShape,
  type SketchState,
  type TraceImageInput,
} from '@barocss/cad-model/sketch';
import type { StudioNotice } from '../app/studioNotice';
import { importReferenceCanvasFile, loadCanvasRaster } from '../viewport/canvasImageLoader';
import type { ToolView, ViewportTool } from '../viewport/Viewport';
import type { CanvasVisual } from '../viewport/viewportSceneShared';

const EMPTY_SELECTION: Selection = { bodies: [], faces: [], edges: [] };

export interface CanvasPlaneChoice {
  readonly key: string;
  readonly label: string;
  readonly kind: CanvasPlaneKind;
  readonly plane: DocPlane;
  readonly planeRef?: number;
}

export interface CanvasCalibrationState {
  readonly canvasId: string;
  readonly pointA: [number, number] | null;
  readonly pointB: [number, number] | null;
  readonly currentDistanceMm: number | null;
  readonly targetDistanceText: string;
}

export interface CanvasTraceChannelSummary {
  readonly channel: 'alpha' | 'luminance';
  readonly outerCount: number;
  readonly holeCount: number;
  readonly contourCount: number;
}

export interface CanvasTraceChannelDisagreement {
  readonly alpha: CanvasTraceChannelSummary;
  readonly luminance: CanvasTraceChannelSummary;
}

export interface CanvasTraceAnalysis {
  readonly preview: CanvasTraceResult;
  readonly hasTransparency: boolean;
  readonly alphaSummary: CanvasTraceChannelSummary | null;
  readonly luminanceSummary: CanvasTraceChannelSummary | null;
  readonly disagreement: CanvasTraceChannelDisagreement | null;
}

export interface CanvasTraceSessionState {
  readonly canvasId: string;
  readonly options: Required<Omit<CanvasTraceOptions, 'maxVerticesPerLoop'>> & { maxVerticesPerLoop: number };
  readonly preview: CanvasTraceResult | null;
  readonly hasTransparency: boolean;
  readonly alphaSummary: CanvasTraceChannelSummary | null;
  readonly luminanceSummary: CanvasTraceChannelSummary | null;
  readonly disagreement: CanvasTraceChannelDisagreement | null;
  readonly plane: DocPlane;
  readonly running: boolean;
  readonly error: string | null;
}

export const DEFAULT_TRACE_OPTIONS: CanvasTraceSessionState['options'] = {
  channel: 'auto',
  threshold: 128,
  invert: false,
  smoothing: 1,
  simplifyPx: 1.5,
  minAreaPx: 16,
  curveMode: 'polyline',
  maxVerticesPerLoop: 48,
  includeHoles: true,
};

/** Return `true` when an RGBA raster contains meaningful transparent background/cutout pixels alongside opaque content. */
export function rasterHasTransparency(image: TraceImageInput, threshold = 128, minAreaPx = 16): boolean {
  const total = image.width * image.height;
  if (total === 0 || image.data.length < total * 4) return false;
  const minCount = Math.min(Math.max(1, Math.round(minAreaPx)), Math.max(1, Math.floor(total * 0.25)));
  const alphaCutoff = Math.max(1, Math.min(threshold, 128));
  let transparentCount = 0;
  let opaqueCount = 0;
  const byteLen = total * 4;
  for (let o = 3; o < byteLen; o += 4) {
    if (image.data[o] < alphaCutoff) transparentCount++;
    else opaqueCount++;
    if (transparentCount >= minCount && opaqueCount >= minCount) return true;
  }
  return false;
}

function summarizeTrace(channel: 'alpha' | 'luminance', res: CanvasTraceResult): CanvasTraceChannelSummary {
  return {
    channel,
    outerCount: res.outerCount,
    holeCount: res.holeCount,
    contourCount: res.contourCount,
  };
}

/** Trace contours for Studio preview and compare Transparency vs Brightness when transparent artwork mixes light/dark colors. */
export function analyzeCanvasTrace(
  image: TraceImageInput,
  canvas: Parameters<typeof traceCanvasToSketchShapes>[1],
  options: CanvasTraceSessionState['options'],
): CanvasTraceAnalysis {
  const preview = traceCanvasToSketchShapes(image, canvas, options);
  const hasTransparency = rasterHasTransparency(image, options.threshold, options.minAreaPx);
  if (!hasTransparency) {
    return {
      preview,
      hasTransparency: false,
      alphaSummary: null,
      luminanceSummary: null,
      disagreement: null,
    };
  }
  const alphaRes = preview.channelUsed === 'alpha'
    ? preview
    : traceCanvasToSketchShapes(image, canvas, { ...options, channel: 'alpha' });
  const lumRes = preview.channelUsed === 'luminance'
    ? preview
    : traceCanvasToSketchShapes(image, canvas, { ...options, channel: 'luminance' });
  const alphaSummary = summarizeTrace('alpha', alphaRes);
  const luminanceSummary = summarizeTrace('luminance', lumRes);
  const topologyDiffers = alphaSummary.holeCount !== luminanceSummary.holeCount
    || (luminanceSummary.contourCount > 0 && alphaSummary.outerCount !== luminanceSummary.outerCount);
  const disagreement = !options.invert && alphaSummary.contourCount > 0 && luminanceSummary.contourCount > 0 && topologyDiffers
    ? { alpha: alphaSummary, luminance: luminanceSummary }
    : null;
  return {
    preview,
    hasTransparency: true,
    alphaSummary,
    luminanceSummary,
    disagreement,
  };
}

const planeEquals = (a: DocPlane, b: DocPlane) =>
  Math.hypot(a.origin[0] - b.origin[0], a.origin[1] - b.origin[1], a.origin[2] - b.origin[2]) < 1e-5
  && Math.hypot(a.normal[0] - b.normal[0], a.normal[1] - b.normal[1], a.normal[2] - b.normal[2]) < 1e-5
  && Math.hypot(a.xAxis[0] - b.xAxis[0], a.xAxis[1] - b.xAxis[1], a.xAxis[2] - b.xAxis[2]) < 1e-5;

/** Evaluate active construction plane frames in `doc` when at least one reference canvas exists. */
export function resolveConstructionPlaneMap(doc: StudioDoc): Map<number, DocPlane> {
  const out = new Map<number, DocPlane>();
  const needed = (doc.canvases ?? []).length > 0
    && doc.nodes.some(n => isConstructionPlaneNode(n) && !n.suppressed);
  if (!needed) return out;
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
    for (let i = 0; i < doc.nodes.length; i++) {
      const node = doc.nodes[i];
      if (!isConstructionPlaneNode(node) || node.suppressed) continue;
      try {
        out.set(i, evaluateConstructionPlaneNode(doc, i, undefined, brepMap).plane);
      } catch { /* fallback to saved canvas.plane */ }
    }
  } catch { /* fallback to saved canvas.plane */ }
  return out;
}

/** Resolve a canvas's effective world plane from `doc` using its `planeRef` when valid. */
export function resolveCanvasPlaneForDoc(
  doc: StudioDoc,
  canvas: DocCanvas,
  planeMap?: ReadonlyMap<number, DocPlane>,
): DocPlane {
  if (canvas.planeRef !== undefined && isConstructionPlaneNode(doc.nodes[canvas.planeRef])) {
    return planeMap?.get(canvas.planeRef) ?? canvas.plane;
  }
  return canvas.plane;
}

/** Build placement choices for a canvas dropdown (origin planes, active construction planes, optional face). */
export function canvasPlaneChoicesForDoc(
  doc: StudioDoc,
  planeMap?: ReadonlyMap<number, DocPlane>,
  selectedFaceChoice?: CanvasPlaneChoice | null,
): CanvasPlaneChoice[] {
  const out: CanvasPlaneChoice[] = [
    { key: 'xy', label: 'XY Plane', kind: 'xy', plane: standardPlane('xy') },
    { key: 'xz', label: 'XZ Plane', kind: 'xz', plane: standardPlane('xz') },
    { key: 'yz', label: 'YZ Plane', kind: 'yz', plane: standardPlane('yz') },
  ];
  for (let i = 0; i < doc.nodes.length; i++) {
    const n = doc.nodes[i];
    if (!isConstructionPlaneNode(n) || n.suppressed) continue;
    const resolved = planeMap?.get(i);
    if (!resolved) continue;
    const planeName = 'name' in n && typeof n.name === 'string' && n.name.trim() ? n.name.trim() : '';
    out.push({
      key: `planeRef:${i}`,
      label: planeName ? `Construction Plane #${i + 1} (${planeName})` : `Construction Plane #${i + 1}`,
      kind: 'construction',
      plane: resolved,
      planeRef: i,
    });
  }
  if (selectedFaceChoice) out.push(selectedFaceChoice);
  return out;
}

/** Stable `<select>` key representing a canvas's plane assignment. */
export function canvasPlaneKeyFor(
  canvas: DocCanvas,
  selectedFaceChoice?: CanvasPlaneChoice | null,
): string {
  if (canvas.planeRef !== undefined) return `planeRef:${canvas.planeRef}`;
  if (canvas.planeKind === 'construction') return 'detached-construction';
  if (canvas.planeKind === 'face') {
    if (selectedFaceChoice && planeEquals(canvas.plane, selectedFaceChoice.plane)) return selectedFaceChoice.key;
    return 'custom-face';
  }
  if (canvas.planeKind === 'xz') return 'xz';
  if (canvas.planeKind === 'yz') return 'yz';
  return 'xy';
}

/**
 * Append a traced sketch node onto the live document from the current `canvasId` state, failing
 * closed if the canvas was removed or its bound `planeRef` no longer points to a construction plane.
 */
export function buildTracedSketchDocFromCanvas(
  doc: StudioDoc,
  canvasId: string,
  shapes: readonly SketchShape[],
  planeMap?: ReadonlyMap<number, DocPlane>,
): { doc: StudioDoc; sketchIndex: number; plane: DocPlane } | { error: string } {
  const target = doc.canvases?.find(c => c.id === canvasId);
  if (!target) return { error: `Reference canvas "${canvasId}" is no longer in the document.` };
  if (target.planeRef !== undefined && !isConstructionPlaneNode(doc.nodes[target.planeRef])) {
    return {
      error: `Reference canvas "${target.name}" points to an invalid construction plane (#${target.planeRef + 1}). Reattach or detach it first.`,
    };
  }
  const liveMap = planeMap ?? resolveConstructionPlaneMap(doc);
  const plane = resolveCanvasPlaneForDoc(doc, target, liveMap);
  const built = tracedSketchNodeFromShapes(shapes, plane, target.planeRef !== undefined ? { planeRef: target.planeRef } : {});
  if ('error' in built) return built;
  const nextDoc = withNode(doc, built.node);
  return { doc: nextDoc, sketchIndex: nextDoc.nodes.length - 1, plane };
}

export interface UseReferenceCanvasesParams {
  doc: StudioDoc;
  docNow: { current: StudioDoc };
  bodies: readonly BodyResult[];
  selection: Selection;
  sketch: SketchState | null;
  setSketch: Dispatch<SetStateAction<SketchState | null>>;
  recordSketchDraft?: (before: SketchState, after: SketchState) => void;
  openExistingSketch: (index: number, docOverride?: StudioDoc) => void;
  canChangeDocument: () => boolean;
  commit: (next: StudioDoc, capture?: boolean, whole?: boolean, authored?: boolean) => boolean;
  setSelection: Dispatch<SetStateAction<Selection>>;
  setEditNode: (value: number | null) => void;
  setToast: Dispatch<SetStateAction<StudioNotice | null>>;
  dismissQuickstart?: () => void;
}

export function useReferenceCanvases(params: UseReferenceCanvasesParams) {
  const {
    doc, docNow, bodies, selection, sketch, setSketch, recordSketchDraft,
    openExistingSketch, canChangeDocument, commit, setSelection, setEditNode, setToast, dismissQuickstart,
  } = params;

  const canvases = doc.canvases ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [calibrating, setCalibrating] = useState<CanvasCalibrationState | null>(null);
  const [traceSession, setTraceSession] = useState<CanvasTraceSessionState | null>(null);
  const [draftTransform, setDraftTransform] = useState<{ canvasId: string; doc: StudioDoc; patch: CanvasPatch } | null>(null);
  const hoverUvRef = useRef<[number, number] | null>(null);
  const traceSeqRef = useRef(0);

  const selected = useMemo(() => canvases.find(c => c.id === selectedId) ?? null, [canvases, selectedId]);

  useEffect(() => {
    if (selectedId && !canvases.some(c => c.id === selectedId)) setSelectedId(null);
    if (calibrating && !canvases.some(c => c.id === calibrating.canvasId)) setCalibrating(null);
    if (traceSession && !canvases.some(c => c.id === traceSession.canvasId)) setTraceSession(null);
    if (draftTransform && (draftTransform.doc !== doc || !canvases.some(c => c.id === draftTransform.canvasId))) {
      setDraftTransform(null);
    }
  }, [canvases, selectedId, calibrating, traceSession, draftTransform, doc]);

  const constructionPlaneMap = useMemo(() => resolveConstructionPlaneMap(doc), [doc]);

  const resolveCanvasPlane = useCallback((canvas: DocCanvas): DocPlane =>
    resolveCanvasPlaneForDoc(doc, canvas, constructionPlaneMap), [constructionPlaneMap, doc]);

  const selectedFaceChoice = useMemo<CanvasPlaneChoice | null>(() => {
    if (selection.faces.length !== 1) return null;
    const ref = selection.faces[0];
    const body = bodies[ref.body];
    const face = body?.mesh.faces[ref.face];
    if (!face) return null;
    const fp = planeOfDisplayFace(face);
    if (!fp) return null;
    return { key: 'selected-face', label: 'Selected Planar Face', kind: 'face', plane: fp };
  }, [bodies, selection.faces]);

  const planeChoices = useMemo<CanvasPlaneChoice[]>(() =>
    canvasPlaneChoicesForDoc(doc, constructionPlaneMap, selectedFaceChoice), [constructionPlaneMap, doc, selectedFaceChoice]);

  const effectiveSelected = useMemo<DocCanvas | null>(() => {
    if (!selected) return null;
    if (!draftTransform || draftTransform.canvasId !== selected.id || draftTransform.doc !== doc) return selected;
    return { ...selected, ...draftTransform.patch };
  }, [selected, draftTransform, doc]);

  const viewportCanvases = useMemo<CanvasVisual[]>(() => {
    const out: CanvasVisual[] = [];
    for (const raw of canvases) {
      const c = draftTransform && draftTransform.doc === doc && draftTransform.canvasId === raw.id
        ? { ...raw, ...draftTransform.patch }
        : raw;
      if (c.hidden) continue;
      out.push({
        id: c.id,
        blob: c.blob,
        mimeType: c.mimeType,
        widthPx: c.widthPx,
        heightPx: c.heightPx,
        resolvedPlane: resolveCanvasPlane(c),
        offsetX: c.offsetX,
        offsetY: c.offsetY,
        rotationDeg: c.rotationDeg,
        scale: c.scale,
        flipX: c.flipX,
        flipY: c.flipY,
        opacity: c.opacity,
        selected: c.id === selectedId,
      });
    }
    return out;
  }, [canvases, draftTransform, doc, resolveCanvasPlane, selectedId]);

  const defaultPlacement = useCallback((): { plane: DocPlane; planeRef?: number; planeKind: CanvasPlaneKind } => {
    if (selectedFaceChoice) {
      return { plane: selectedFaceChoice.plane, planeKind: 'face' };
    }
    if (sketch) {
      if (
        sketch.anchor?.kind === 'construction'
        && sketch.anchor.planeRef !== undefined
        && !sketch.anchor.offset
        && !sketch.anchor.angle
        && isConstructionPlaneNode(doc.nodes[sketch.anchor.planeRef])
      ) {
        return { plane: sketch.plane, planeRef: sketch.anchor.planeRef, planeKind: 'construction' };
      }
      if (sketch.anchor?.offset || sketch.anchor?.angle) {
        return { plane: sketch.plane, planeKind: 'face' };
      }
      const kind: CanvasPlaneKind = sketch.anchor?.kind === 'xz' ? 'xz'
        : sketch.anchor?.kind === 'yz' ? 'yz'
          : sketch.anchor?.kind === 'face' ? 'face'
            : 'xy';
      return { plane: sketch.plane, planeKind: kind };
    }
    return { plane: standardPlane('xy'), planeKind: 'xy' };
  }, [doc.nodes, selectedFaceChoice, sketch]);

  const addFromFile = useCallback(async (file: File, override?: { plane?: DocPlane; planeRef?: number; planeKind?: CanvasPlaneKind }) => {
    if (!canChangeDocument()) return null;
    try {
      const imported = await importReferenceCanvasFile(file);
      const currentDoc = docNow.current;
      const base = override?.plane
        ? { plane: override.plane, planeRef: override.planeRef, planeKind: override.planeKind ?? (override.planeRef !== undefined ? 'construction' : 'xy') }
        : defaultPlacement();
      const canvas = createDocCanvas({
        name: imported.name,
        blob: imported.blob,
        mimeType: imported.mimeType,
        widthPx: imported.widthPx,
        heightPx: imported.heightPx,
        plane: base.plane,
        ...(base.planeRef !== undefined ? { planeRef: base.planeRef } : {}),
        planeKind: base.planeKind,
        targetMaxExtentMm: DEFAULT_CANVAS_EXTENT_MM,
        opacity: 0.75,
      }, currentDoc.canvases ?? []);
      const next = withCanvas(currentDoc, canvas);
      if (!commit(next, true)) return null;
      dismissQuickstart?.();
      setSelectedId(canvas.id);
      setCalibrating(null);
      setTraceSession(null);
      setToast({
        title: `Reference canvas added: ${canvas.name}`,
        hint: `${canvas.widthPx}×${canvas.heightPx} px placed on ${canvas.planeKind?.toUpperCase() ?? 'XY'}. Use Calibrate or Trace to Sketch.`,
        detail: '',
      });
      return canvas;
    } catch (error) {
      setToast({
        title: 'Could not load reference canvas',
        hint: error instanceof Error ? error.message : String(error),
        detail: '',
      });
      return null;
    }
  }, [canChangeDocument, commit, defaultPlacement, dismissQuickstart, docNow, setToast]);

  const dropFilesOnViewport = useCallback((files: readonly File[]) => {
    const supported = files.filter(f => canvasMimeFromFile(f.name, f.type) !== null);
    if (!supported.length) {
      if (files.length) {
        setToast({ title: 'Unsupported reference image', hint: 'Drop a PNG, JPEG, or SVG image file to place a Reference Canvas.', detail: '' });
      }
      return;
    }
    void (async () => {
      for (const file of supported) await addFromFile(file);
    })();
  }, [addFromFile, setToast]);

  const runTraceForCanvas = useCallback(async (
    canvas: DocCanvas,
    plane: DocPlane,
    options: CanvasTraceSessionState['options'],
    seq: number,
  ) => {
    const raw = getBlob(canvas.blob);
    if (!(raw instanceof Uint8Array)) {
      if (seq === traceSeqRef.current) {
        setTraceSession(prev => prev && prev.canvasId === canvas.id ? { ...prev, running: false, error: 'Image bytes unavailable in blob store.' } : prev);
      }
      return;
    }
    try {
      const raster = await loadCanvasRaster(canvas.blob, raw, canvas.mimeType);
      if (seq !== traceSeqRef.current) return;
      const tracedCanvas: DocCanvas = {
        ...canvas,
        widthPx: raster.width,
        heightPx: raster.height,
        // Match physical width/height even when SVGs are rasterized at higher resolution.
        scale: canvas.scale * (canvas.widthPx / raster.width),
      };
      const analysis = analyzeCanvasTrace(
        { width: raster.width, height: raster.height, data: raster.pixels },
        tracedCanvas,
        options,
      );
      if (seq !== traceSeqRef.current) return;
      const channelName = analysis.preview.channelUsed === 'alpha' ? 'Transparency' : 'Brightness';
      setTraceSession(prev => prev && prev.canvasId === canvas.id
        ? {
            ...prev,
            plane,
            preview: analysis.preview,
            hasTransparency: analysis.hasTransparency,
            alphaSummary: analysis.alphaSummary,
            luminanceSummary: analysis.luminanceSummary,
            disagreement: analysis.disagreement,
            running: false,
            error: analysis.preview.shapes.length ? null : `No closed contours detected via ${channelName} at current threshold.`,
          }
        : prev);
    } catch (error) {
      if (seq !== traceSeqRef.current) return;
      setTraceSession(prev => prev && prev.canvasId === canvas.id
        ? { ...prev, running: false, error: error instanceof Error ? error.message : String(error) }
        : prev);
    }
  }, []);

  const previewPatch = useCallback((id: string, patch: CanvasPatch) => {
    setDraftTransform(prev => (prev && prev.doc === doc && prev.canvasId === id
      ? { canvasId: id, doc, patch: { ...prev.patch, ...patch } }
      : { canvasId: id, doc, patch }));
  }, [doc]);

  const commitPatch = useCallback((id: string, patch: CanvasPatch) => {
    setDraftTransform(null);
    if (!canChangeDocument()) return false;
    const next = updateCanvas(docNow.current, id, patch);
    if (next === docNow.current) return false;
    if (!commit(next, true)) return false;
    const traceGeometryChanged = patch.scale !== undefined
      || patch.offsetX !== undefined
      || patch.offsetY !== undefined
      || patch.rotationDeg !== undefined
      || patch.flipX !== undefined
      || patch.flipY !== undefined
      || patch.plane !== undefined
      || Object.prototype.hasOwnProperty.call(patch, 'planeRef');
    if (traceGeometryChanged && traceSession?.canvasId === id) {
      const updated = next.canvases?.find(c => c.id === id);
      if (updated) {
        const nextPlane = updated.planeRef !== undefined && isConstructionPlaneNode(next.nodes[updated.planeRef])
          ? constructionPlaneMap.get(updated.planeRef) ?? updated.plane
          : updated.plane;
        const seq = ++traceSeqRef.current;
        setTraceSession(prev => prev && prev.canvasId === id ? { ...prev, plane: nextPlane, running: true, error: null } : prev);
        void runTraceForCanvas(updated, nextPlane, traceSession.options, seq);
      }
    }
    return true;
  }, [canChangeDocument, commit, constructionPlaneMap, docNow, runTraceForCanvas, traceSession]);

  const commitDraftIfAny = useCallback((id: string) => {
    if (!draftTransform || draftTransform.canvasId !== id || draftTransform.doc !== doc) return;
    const patch = draftTransform.patch;
    setDraftTransform(null);
    if (!canChangeDocument()) return;
    const next = updateCanvas(docNow.current, id, patch);
    if (next !== docNow.current) commit(next, true);
  }, [canChangeDocument, commit, doc, docNow, draftTransform]);

  const setHidden = useCallback((id: string, hidden: boolean) => {
    if (!canChangeDocument()) return false;
    const next = setCanvasHidden(docNow.current, id, hidden);
    if (next === docNow.current) return false;
    return commit(next, true);
  }, [canChangeDocument, commit, docNow]);

  const remove = useCallback((id: string) => {
    if (!canChangeDocument()) return false;
    const next = removeCanvas(docNow.current, id);
    if (next === docNow.current) return false;
    if (!commit(next, true)) return false;
    if (selectedId === id) setSelectedId(null);
    if (calibrating?.canvasId === id) setCalibrating(null);
    if (traceSession?.canvasId === id) setTraceSession(null);
    return true;
  }, [calibrating?.canvasId, canChangeDocument, commit, docNow, selectedId, traceSession?.canvasId]);

  const setPlaneChoice = useCallback((id: string, choiceKey: string) => {
    const choice = planeChoices.find(c => c.key === choiceKey);
    if (!choice) return false;
    setDraftTransform(null);
    if (!canChangeDocument()) return false;
    const currentDoc = docNow.current;
    if (choice.planeRef !== undefined) {
      const reattached = reattachCanvasPlane(currentDoc, id, choice.planeRef, choice.plane);
      if ('error' in reattached) return false;
      return commit(reattached.doc, true);
    }
    const next = updateCanvas(currentDoc, id, {
      plane: choice.plane,
      planeRef: undefined,
      planeKind: choice.kind,
    });
    if (next === currentDoc) return false;
    return commit(next, true);
  }, [canChangeDocument, commit, docNow, planeChoices]);

  const detachPlane = useCallback((id: string) => {
    if (!canChangeDocument()) return false;
    const currentDoc = docNow.current;
    const target = currentDoc.canvases?.find(c => c.id === id);
    if (!target || target.planeRef === undefined) return false;
    const liveMap = currentDoc === doc ? constructionPlaneMap : resolveConstructionPlaneMap(currentDoc);
    const next = detachCanvasPlane(currentDoc, id, resolveCanvasPlaneForDoc(currentDoc, target, liveMap));
    if (next === currentDoc || !commit(next, true)) return false;
    setToast({
      title: `Detached ${target.name} from construction plane`,
      hint: 'Canvas stays fixed in world coordinates so the construction plane can be modified or deleted.',
      detail: '',
    });
    return true;
  }, [canChangeDocument, commit, constructionPlaneMap, doc, docNow, setToast]);

  const startCalibration = useCallback((id: string) => {
    const target = canvases.find(c => c.id === id);
    if (!target) return;
    setSelectedId(id);
    setTraceSession(null);
    if (target.hidden) {
      commitPatch(id, { hidden: false });
    }
    hoverUvRef.current = null;
    setCalibrating({
      canvasId: id,
      pointA: null,
      pointB: null,
      currentDistanceMm: null,
      targetDistanceText: '',
    });
  }, [canvases, commitPatch]);

  const cancelCalibration = useCallback(() => {
    hoverUvRef.current = null;
    setCalibrating(null);
  }, []);

  const setCalibrationTargetText = useCallback((value: string) => {
    setCalibrating(prev => (prev ? { ...prev, targetDistanceText: value } : null));
  }, []);

  const applyCalibration = useCallback((explicitDistanceMm?: number): boolean => {
    if (!calibrating?.pointA || !calibrating.pointB) {
      setToast({ title: 'Pick two points first', hint: 'Click point A and point B on the reference canvas before applying calibration.', detail: '' });
      return false;
    }
    const distance = explicitDistanceMm ?? Number(calibrating.targetDistanceText);
    if (!canChangeDocument()) return false;
    const res = calibrateDocCanvas(docNow.current, calibrating.canvasId, calibrating.pointA, calibrating.pointB, distance);
    if ('error' in res) {
      setToast({ title: 'Invalid calibration distance', hint: res.error, detail: '' });
      return false;
    }
    if (!commit(res.doc, true)) return false;
    hoverUvRef.current = null;
    setCalibrating(null);
    setToast({
      title: 'Canvas calibrated',
      hint: `Rescaled ${res.previousDistanceMm.toFixed(2)} mm → ${res.targetDistanceMm.toFixed(2)} mm (×${res.scaleFactor.toFixed(4)}). Ctrl/⌘+Z undoes in 1 step.`,
      detail: '',
    });
    return true;
  }, [calibrating, canChangeDocument, commit, docNow, setToast]);

  const tool = useMemo<ViewportTool | null>(() => {
    if (!calibrating) return null;
    const rawTarget = canvases.find(c => c.id === calibrating.canvasId);
    if (!rawTarget) return null;
    const plane = resolveCanvasPlane(rawTarget);

    const pickUv = (x: number, y: number, view: ToolView): [number, number] | null => {
      const r = view.ray(x, y);
      const uv = canvasRayOnPlane(plane, r.origin, r.dir);
      if (!uv) return null;
      if (!isPlanePointOnCanvas(rawTarget, uv, Math.max(24, rawTarget.widthPx * 0.15))) return null;
      return uv;
    };

    const projectUv = (uv: [number, number], view: ToolView) => {
      const p = view.project(canvasPlaneToWorld(plane, uv));
      return Number.isFinite(p[0]) && Number.isFinite(p[1]) ? [p[0], p[1]] as [number, number] : null;
    };

    return {
      down(x, y, view) {
        const uv = pickUv(x, y, view);
        if (!uv) return false;
        setCalibrating(prev => {
          if (!prev) return null;
          if (!prev.pointA || (prev.pointA && prev.pointB)) {
            return { ...prev, pointA: uv, pointB: null, currentDistanceMm: null, targetDistanceText: '' };
          }
          const d = Math.hypot(uv[0] - prev.pointA[0], uv[1] - prev.pointA[1]);
          return {
            ...prev,
            pointB: uv,
            currentDistanceMm: d,
            targetDistanceText: d > 1e-4 ? d.toFixed(2) : '',
          };
        });
        view.request();
        return true;
      },
      move(x, y, view) {
        hoverUvRef.current = pickUv(x, y, view);
        return hoverUvRef.current !== null || !!calibrating.pointA;
      },
      up() { /* click-click calibration consumes down/up cleanly */ },
      marks(view) {
        const a2 = calibrating.pointA ? projectUv(calibrating.pointA, view) : null;
        const b2 = calibrating.pointB ? projectUv(calibrating.pointB, view) : null;
        const h2 = hoverUvRef.current ? projectUv(hoverUvRef.current, view) : null;
        const liveEnd = b2 ?? h2;
        const liveUvEnd = calibrating.pointB ?? hoverUvRef.current;
        const liveDist = calibrating.pointA && liveUvEnd
          ? Math.hypot(liveUvEnd[0] - calibrating.pointA[0], liveUvEnd[1] - calibrating.pointA[1])
          : null;
        const mark = (pt: [number, number], label: string, color: string) =>
          createElement('g', { key: label, pointerEvents: 'none' },
            createElement('circle', { cx: pt[0], cy: pt[1], r: 5, fill: 'none', stroke: color, strokeWidth: 2 }),
            createElement('line', { x1: pt[0] - 9, y1: pt[1], x2: pt[0] + 9, y2: pt[1], stroke: color, strokeWidth: 1.4 }),
            createElement('line', { x1: pt[0], y1: pt[1] - 9, x2: pt[0], y2: pt[1] + 9, stroke: color, strokeWidth: 1.4 }),
            createElement('rect', { x: pt[0] + 8, y: pt[1] - 18, width: 18, height: 15, rx: 3, fill: '#0e141f', stroke: color, strokeWidth: 1 }),
            createElement('text', { x: pt[0] + 17, y: pt[1] - 7, textAnchor: 'middle', fill: '#f8fafc', fontSize: 10, fontWeight: 600 }, label),
          );
        const children: ReactNode[] = [];
        if (a2 && liveEnd) {
          children.push(createElement('line', {
            key: 'cal-line', x1: a2[0], y1: a2[1], x2: liveEnd[0], y2: liveEnd[1],
            stroke: '#38bdf8', strokeWidth: 2, strokeDasharray: b2 ? undefined : '5 4',
          }));
        }
        if (a2 && liveEnd && liveDist !== null && liveDist > 1e-4) {
          const mx = (a2[0] + liveEnd[0]) * 0.5;
          const my = (a2[1] + liveEnd[1]) * 0.5;
          children.push(createElement('g', { key: 'cal-dist', pointerEvents: 'none' },
            createElement('rect', { x: mx - 34, y: my - 20, width: 68, height: 16, rx: 4, fill: '#0e141f', stroke: '#38bdf8', strokeWidth: 1 }),
            createElement('text', { x: mx, y: my - 9, textAnchor: 'middle', fill: '#e0f2fe', fontSize: 10, fontWeight: 600 }, `${liveDist.toFixed(2)} mm`),
          ));
        }
        if (h2 && !b2) {
          children.push(createElement('circle', {
            key: 'cal-hover', cx: h2[0], cy: h2[1], r: 4, fill: 'rgba(56, 189, 248, 0.35)', stroke: '#38bdf8', strokeWidth: 1.2,
          }));
        }
        if (a2) children.push(mark(a2, 'A', '#38bdf8'));
        if (b2) children.push(mark(b2, 'B', '#22c55e'));
        return createElement('g', { className: 'canvas-cal-overlay' }, ...children);
      },
    };
  }, [calibrating, canvases, resolveCanvasPlane]);

  const openTrace = useCallback((id: string) => {
    const target = canvases.find(c => c.id === id);
    if (!target) return;
    setSelectedId(id);
    setCalibrating(null);
    const plane = resolveCanvasPlane(target);
    const options = traceSession?.canvasId === id ? traceSession.options : DEFAULT_TRACE_OPTIONS;
    const seq = ++traceSeqRef.current;
    setTraceSession({
      canvasId: id,
      options,
      preview: null,
      hasTransparency: false,
      alphaSummary: null,
      luminanceSummary: null,
      disagreement: null,
      plane,
      running: true,
      error: null,
    });
    void runTraceForCanvas(target, plane, options, seq);
  }, [canvases, resolveCanvasPlane, runTraceForCanvas, traceSession]);

  const closeTrace = useCallback(() => {
    traceSeqRef.current++;
    setTraceSession(null);
  }, []);

  const updateTraceOptions = useCallback((patch: Partial<CanvasTraceSessionState['options']>) => {
    setTraceSession(prev => {
      if (!prev) return null;
      const target = canvases.find(c => c.id === prev.canvasId);
      if (!target) return null;
      const nextOpts = { ...prev.options, ...patch };
      const plane = resolveCanvasPlane(target);
      const seq = ++traceSeqRef.current;
      void runTraceForCanvas(target, plane, nextOpts, seq);
      return { ...prev, options: nextOpts, plane, running: true, error: null };
    });
  }, [canvases, resolveCanvasPlane, runTraceForCanvas]);

  const commitTraceToSketch = useCallback((mode: 'new' | 'new-and-edit' | 'active' = 'new'): boolean => {
    if (!traceSession?.preview?.shapes.length) {
      setToast({ title: 'Nothing traced', hint: 'Adjust threshold or minimum area so closed contours appear before creating a sketch.', detail: '' });
      return false;
    }
    const target = canvases.find(c => c.id === traceSession.canvasId);
    if (!target) return false;
    const shapes = traceSession.preview.shapes;

    if (mode === 'active' && sketch) {
      const before = sketch;
      const nextSketch: SketchState = {
        ...before,
        shape: null,
        done: [...(before.done ?? []), ...shapes],
        activeOutlineIndex: undefined,
        picked: [],
        editDim: null,
      };
      setSketch(nextSketch);
      recordSketchDraft?.(before, nextSketch);
      closeTrace();
      setToast({
        title: `Inserted ${shapes.length} traced contour${shapes.length > 1 ? 's' : ''}`,
        hint: 'Shapes added to the active sketch. Finish Sketch or keep editing curves.',
        detail: '',
      });
      return true;
    }

    if (!canChangeDocument()) return false;
    const currentDoc = docNow.current;
    const liveMap = currentDoc === doc ? constructionPlaneMap : resolveConstructionPlaneMap(currentDoc);
    const built = buildTracedSketchDocFromCanvas(currentDoc, traceSession.canvasId, shapes, liveMap);
    if ('error' in built) {
      setToast({ title: 'Could not build sketch from trace', hint: built.error, detail: '' });
      return false;
    }
    const nextDoc = built.doc;
    const newSketchIndex = built.sketchIndex;
    if (!commit(nextDoc, true)) return false;

    closeTrace();
    if (mode === 'new-and-edit') {
      openExistingSketch(newSketchIndex, nextDoc);
    } else {
      setSelection({ ...EMPTY_SELECTION, sketches: [newSketchIndex] });
      setEditNode(null);
      setToast({
        title: `Traced sketch created (${traceSession.preview.outerCount} outer, ${traceSession.preview.holeCount} hole)`,
        hint: 'Traced sketch is selected — click Extrude, Revolve, or Edit Sketch.',
        detail: '',
      });
    }
    return true;
  }, [canChangeDocument, canvases, closeTrace, commit, constructionPlaneMap, doc, docNow, openExistingSketch, recordSketchDraft, setEditNode, setSelection, setSketch, setToast, sketch, traceSession]);

  const tracePreview = useMemo<{ plane: DocPlane; shapes: readonly SketchShape[] } | null>(() => {
    if (!traceSession?.preview?.shapes.length) return null;
    const liveTarget = canvases.find(c => c.id === traceSession.canvasId);
    const plane = liveTarget ? resolveCanvasPlane(liveTarget) : traceSession.plane;
    return { plane, shapes: traceSession.preview.shapes };
  }, [canvases, resolveCanvasPlane, traceSession]);

  const planeKeyFor = useCallback((canvas: DocCanvas): string =>
    canvasPlaneKeyFor(canvas, selectedFaceChoice), [selectedFaceChoice]);

  return {
    canvases,
    selectedId,
    setSelectedId,
    selected: effectiveSelected,
    planeChoices,
    planeKeyFor,
    resolveCanvasPlane,
    viewportCanvases,
    calibrating,
    traceSession,
    tracePreview,
    tool,
    addFromFile,
    dropFilesOnViewport,
    previewPatch,
    commitPatch,
    commitDraftIfAny,
    setHidden,
    remove,
    setPlaneChoice,
    detachPlane,
    startCalibration,
    cancelCalibration,
    setCalibrationTargetText,
    applyCalibration,
    openTrace,
    closeTrace,
    updateTraceOptions,
    commitTraceToSketch,
  };
}

export type ReferenceCanvasesController = ReturnType<typeof useReferenceCanvases>;
