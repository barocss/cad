import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_CROSSING_BREAK_GAP, crossingBreakGapOk, eligibleCrossingBreaks, readLinearCrossingBreak } from '@barocss/cad-model/drawing/crossingBreak';
import { extensionJogGeometry, readLinearExtensionJog, type LinearExtensionJog } from '@barocss/cad-model/drawing/extensionJog';
import { defaultForeshortenOrigin, foreshortenGeometry, foreshortenOk, foreshortenSupported } from '@barocss/cad-model/drawing/foreshorten';
import { placementOf } from '@barocss/cad-model/drawing/sheet';
import { presetFor } from '@barocss/cad-model/drawing/standard';
import { dimensionDecimalsAvailable, precisionOk, readLinearArrowPlacement, type DimView, type DrawingDimension, type DrawingSettings, type LinearArrowSide, type XY } from '@barocss/cad-model/drawing/types';
import { fromSheet, toSheet } from '@barocss/cad-model/drawing/views';
import type { SheetAnnotationSelection } from '@barocss/cad-model/io/svg';
import type { useDrawingSheet } from '../useDrawingSheet';
import type { Pending, Tool } from './workspaceTypes';

type SheetPipeline = ReturnType<typeof useDrawingSheet>;

export interface UseDrawingExtensionControlsParams {
  sheetPipeline: SheetPipeline;
  wholeSettings: DrawingSettings;
  settings: DrawingSettings;
  sourceCurrent: boolean;
  projectionActionOwner: object;
  selected: SheetAnnotationSelection | null;
  tool: Tool;
  drag: unknown;
  pending: Pending | null;
  radiusMove: { owner: object; dim: DrawingDimension; preview?: XY } | null;
  setRadiusMove: (next: { owner: object; dim: DrawingDimension; preview?: XY } | null) => void;
  jogDrag: { owner: object; dim: Extract<DrawingDimension, { kind: 'linear' }>; pointer: number; preview: LinearExtensionJog } | null;
  setJogDrag: (next: { owner: object; dim: Extract<DrawingDimension, { kind: 'linear' }>; pointer: number; preview: LinearExtensionJog } | null) => void;
  sheetPoint: (clientX: number, clientY: number) => XY | null;
  commitDims: (dims: DrawingDimension[]) => boolean;
  setMessage: (msg: string | null) => void;
}

/** Pure dimension extension/arrow/crossing-break/jog/foreshorten hook slice extracted from `DrawingWorkspace.tsx` (#915). */
export function useDrawingExtensionControls({
  sheetPipeline,
  wholeSettings,
  settings,
  sourceCurrent,
  projectionActionOwner,
  selected,
  tool,
  drag,
  pending,
  radiusMove,
  setRadiusMove,
  jogDrag,
  setJogDrag,
  sheetPoint,
  commitDims,
  setMessage,
}: UseDrawingExtensionControlsParams) {
  const { layout, sheet, busy, projectionCurrent, scope } = sheetPipeline;
  const placementAt = (v: DimView) => (layout ? placementOf(layout, sheet ?? undefined, v) : undefined);

  const selDim = selected?.kind === 'dimension' ? settings.dimensions.find(d => d.id === selected.id) : undefined;
  const extensionReady = !busy && projectionCurrent && sourceCurrent !== false;
  const extensionOwner = useMemo(() => ({}), [projectionActionOwner, selected, sheet, extensionReady]);
  const liveExtensionOwner = useRef(extensionOwner);
  liveExtensionOwner.current = extensionOwner;
  const [extensionPreview, setExtensionPreview] = useState<{ owner: object; side: 'a' | 'b' } | null>(null);
  const extensionResolved = sheet?.dimensions.find(r => r.dim === selDim);
  const decimalsReady = extensionReady && tool === 'select' && !drag && !pending && !!extensionResolved?.ok;

  const changeDimensionDecimals = (id: string, value: number | undefined) => {
    if (liveExtensionOwner.current !== extensionOwner || !decimalsReady || scope.kind !== 'part' || !selDim || selDim.id !== id
      || !dimensionDecimalsAvailable(selDim, settings) || wholeSettings.dimensions.filter(d => d.id === id).length !== 1
      || value === selDim.displayDecimals || (value !== undefined && !precisionOk(value))) return;
    const { displayDecimals: _previous, ...ordinary } = selDim; void _previous;
    const next = value === undefined ? ordinary : { ...ordinary, displayDecimals: value };
    if (commitDims(settings.dimensions.map(d => (d === selDim ? next : d)))) setMessage(null);
  };

  const supportedExtension = selDim?.kind === 'linear' && !selDim.auto && ['front', 'top', 'right'].includes(selDim.view) && scope.kind === 'part';
  const radiusReady = extensionReady && !!selDim && foreshortenSupported(selDim, scope.kind)
    && extensionResolved?.ok && extensionResolved.kind === 'radius';
  const radiusPlacement = radiusReady && selDim ? placementAt(selDim.view) : undefined;
  const currentRadiusMove = radiusMove?.owner === extensionOwner && radiusMove.dim === selDim
    && radiusReady && radiusPlacement && !radiusPlacement.hidden && !radiusPlacement.breaks?.length && tool === 'select' ? radiusMove : null;

  const radiusPoint = (x: number, y: number) => {
    const q = sheetPoint(x, y);
    if (!radiusPlacement || !layout || !q || q[0] < 0 || q[1] < 0 || q[0] > layout.size[0] || q[1] > layout.size[1]) return;
    return fromSheet(radiusPlacement, q).map(n => Math.round(n * 1000) / 1000) as XY;
  };

  const checkRadiusOrigin = (origin: XY) => {
    const r = extensionResolved, v = radiusPlacement;
    if (!r?.ok || r.kind !== 'radius' || !r.radiusRim || !v || v.hidden || v.breaks?.length || !foreshortenOk({ origin })) return;
    return foreshortenGeometry(toSheet(v, r.center), r.radius * v.scale, toSheet(v, r.dim.place),
      toSheet(v, origin), presetFor(settings).arrowLength, toSheet(v, r.radiusRim));
  };

  const editRadius = (id: string, action: 'add' | 'move' | 'remove', origin?: XY) => {
    const r = extensionResolved, v = radiusPlacement;
    if (liveExtensionOwner.current !== extensionOwner || !radiusReady || !r?.ok || r.kind !== 'radius'
      || r.dim.kind !== 'radius' || r.dim.id !== id || settings.dimensions.filter(d => d.id === id).length !== 1) return false;
    const { foreshorten, ...ordinary } = r.dim;
    if (action === 'remove') {
      if (!foreshorten) return false;
      commitDims(settings.dimensions.map(d => (d === r.dim ? ordinary : d)));
    } else {
      if (!v || v.hidden || v.breaks?.length || !r.radiusRim) { setMessage('Show an unbroken view with a visible source arc.'); return false; }
      if (action === 'add') {
        if (foreshorten) return false;
        const initial = defaultForeshortenOrigin(r.center, r.radius, r.radiusRim, v.scale, presetFor(settings).arrowLength);
        if (!initial.ok) { setMessage(initial.reason); return false; }
        origin = initial.origin;
      } else if (!foreshorten || !currentRadiusMove) return false;
      if (!origin) return false;
      const checked = checkRadiusOrigin(origin);
      if (!checked?.ok) { setMessage(checked?.reason ?? 'Choose a valid origin for this radius.'); return false; }
      if (origin[0] !== foreshorten?.origin[0] || origin[1] !== foreshorten?.origin[1]) {
        const next: DrawingDimension = { ...r.dim, foreshorten: { origin } };
        commitDims(settings.dimensions.map(d => (d === r.dim ? next : d)));
      }
    }
    setMessage(null);
    return true;
  };

  useEffect(() => {
    if (radiusMove && !currentRadiusMove) { setRadiusMove(null); setMessage(null); }
  }, [radiusMove, currentRadiusMove, setRadiusMove, setMessage]);

  const radiusPreview = currentRadiusMove?.preview && extensionResolved?.ok && extensionResolved.kind === 'radius' && radiusPlacement
    ? checkRadiusOrigin(currentRadiusMove.preview) : null;
  const extensionMarkers = supportedExtension && extensionReady && layout && extensionResolved?.ok && extensionResolved.kind === 'linear'
    ? (['a', 'b'] as const).map(side => ({ side, point: toSheet(layout.views[selDim.view as 'front' | 'top' | 'right'], extensionResolved[side]) })) : [];

  const changeExtension = (id: string, side: 'a' | 'b' | undefined) => {
    if (liveExtensionOwner.current !== extensionOwner || !extensionReady || !supportedExtension || selDim?.id !== id || !extensionResolved?.ok) return;
    if (selDim.hideExtension === side) return;
    const { hideExtension: _old, ...rest } = selDim; void _old;
    const next = side ? { ...rest, hideExtension: side } : rest;
    commitDims(settings.dimensions.map(d => (d === selDim ? next : d)));
  };

  const selectedLinearPlacement = supportedExtension && selDim ? placementAt(selDim.view) : undefined;
  const arrowReady = extensionReady && !!selectedLinearPlacement && !selectedLinearPlacement.hidden && !selectedLinearPlacement.breaks?.length;

  const changeArrow = (id: string, side: 'a' | 'b', placement: LinearArrowSide | 'auto') => {
    if (liveExtensionOwner.current !== extensionOwner || !arrowReady || selDim?.kind !== 'linear' || selDim.id !== id
      || !extensionResolved?.ok || extensionResolved.kind !== 'linear'
      || wholeSettings.dimensions.filter(d => d.id === id).length !== 1) return;
    if ((selDim.arrowPlacement?.[side] ?? 'auto') === placement) return;
    const { arrowPlacement, ...ordinary } = selDim;
    const arrows = readLinearArrowPlacement({ ...arrowPlacement, [side]: placement });
    const next = arrows ? { ...ordinary, arrowPlacement: arrows } : ordinary;
    if (commitDims(settings.dimensions.map(d => (d === selDim ? next : d)))) setMessage(null);
  };

  const crossingBreakCandidates = useMemo(() => (
    arrowReady && selDim?.kind === 'linear' && sheet && layout
      ? eligibleCrossingBreaks(sheet.groups, sheet.dimensions, settings, layout, selDim.id, selDim.crossingBreak?.gap ?? DEFAULT_CROSSING_BREAK_GAP)
      : []
  ), [arrowReady, selDim, sheet, layout, settings]);

  const changeCrossingBreak = (id: string, overId: string | null, gap?: number) => {
    if (liveExtensionOwner.current !== extensionOwner || !arrowReady || selDim?.kind !== 'linear' || selDim.id !== id
      || !sheet || !layout || wholeSettings.dimensions.filter(d => d.id === id).length !== 1) return;
    if (overId === null) {
      if (!selDim.crossingBreak) return;
      const { crossingBreak: _old, ...ordinary } = selDim; void _old;
      if (commitDims(settings.dimensions.map(d => (d === selDim ? ordinary : d)))) setMessage(null);
      return;
    }
    if (!extensionResolved?.ok || extensionResolved.kind !== 'linear') return;
    const nextGap = gap ?? selDim.crossingBreak?.gap ?? DEFAULT_CROSSING_BREAK_GAP;
    if (!crossingBreakGapOk(nextGap)) {
      setMessage('Crossing break gap must be between 1 and 10 mm on paper.');
      return;
    }
    const candidates = eligibleCrossingBreaks(sheet.groups, sheet.dimensions, settings, layout, id, nextGap);
    const candidate = candidates.find(c => c.id === overId);
    if (!candidate) {
      setMessage(`Dimension ${id} does not have a single clear interior crossing with ${overId} at a ${nextGap} mm gap.`);
      return;
    }
    if (candidate.conflict) {
      setMessage(`Dimension ${candidate.id} already breaks over ${id}. Clear that break first.`);
      return;
    }
    const nextBreak = readLinearCrossingBreak({ over: candidate.id, gap: nextGap, target: candidate.target });
    if (!nextBreak) return;
    if (selDim.crossingBreak?.over === nextBreak.over && selDim.crossingBreak.gap === nextBreak.gap
      && selDim.crossingBreak.target.orient === nextBreak.target.orient
      && selDim.crossingBreak.target.aEdge === nextBreak.target.aEdge
      && selDim.crossingBreak.target.bEdge === nextBreak.target.bEdge) return;
    const { crossingBreak: _old, ...ordinary } = selDim; void _old;
    if (commitDims(settings.dimensions.map(d => (d === selDim ? { ...ordinary, crossingBreak: nextBreak } : d)))) setMessage(null);
  };

  const selectedLinearGeom = useMemo(() => {
    if (!arrowReady || selDim?.kind !== 'linear' || !selectedLinearPlacement || !extensionResolved?.ok || extensionResolved.kind !== 'linear') return null;
    const A = toSheet(selectedLinearPlacement, extensionResolved.a);
    const B = toSheet(selectedLinearPlacement, extensionResolved.b);
    const place = toSheet(selectedLinearPlacement, selDim.place);
    const d: XY = selDim.orient === 'horizontal' ? [1, 0] : selDim.orient === 'vertical' ? [0, 1] : (() => { const dx = B[0] - A[0], dy = B[1] - A[1], l = Math.hypot(dx, dy) || 1; return [dx / l, dy / l]; })();
    const n: XY = [-d[1], d[0]];
    const dotN = (q: XY, p: XY) => (q[0] - p[0]) * n[0] + (q[1] - p[1]) * n[1];
    const A2: XY = [A[0] + n[0] * dotN(place, A), A[1] + n[1] * dotN(place, A)];
    const B2: XY = [B[0] + n[0] * dotN(place, B), B[1] + n[1] * dotN(place, B)];
    const along: XY = [B2[0] - A2[0], B2[1] - A2[1]];
    const al = Math.hypot(along[0], along[1]);
    const axis: XY = al > 1e-9 ? [along[0] / al, along[1] / al] : d;
    return { A, B, A2, B2, axis };
  }, [arrowReady, selDim, selectedLinearPlacement, extensionResolved]);

  const currentJogDrag = jogDrag?.owner === extensionOwner && jogDrag.dim === selDim && !!selectedLinearGeom && tool === 'select' ? jogDrag : null;
  useEffect(() => {
    if (jogDrag && !currentJogDrag) setJogDrag(null);
  }, [jogDrag, currentJogDrag, setJogDrag]);

  const activeExtensionJog = currentJogDrag?.preview ?? (selDim?.kind === 'linear' ? selDim.extensionJog : undefined);
  const jogHandle = useMemo(() => {
    if (!selectedLinearGeom || !activeExtensionJog || selDim?.kind !== 'linear' || selDim.hideExtension === activeExtensionJog.side) return null;
    const P = activeExtensionJog.side === 'a' ? selectedLinearGeom.A : selectedLinearGeom.B;
    const Q = activeExtensionJog.side === 'a' ? selectedLinearGeom.A2 : selectedLinearGeom.B2;
    return extensionJogGeometry(P, Q, selectedLinearGeom.axis, activeExtensionJog);
  }, [selectedLinearGeom, activeExtensionJog, selDim]);

  const changeExtensionJog = (id: string, jog: LinearExtensionJog | null) => {
    if (liveExtensionOwner.current !== extensionOwner || !arrowReady || selDim?.kind !== 'linear' || selDim.id !== id
      || wholeSettings.dimensions.filter(d => d.id === id).length !== 1) return;
    if (jog === null) {
      if (!selDim.extensionJog) return;
      const { extensionJog: _old, ...ordinary } = selDim; void _old;
      if (commitDims(settings.dimensions.map(d => (d === selDim ? ordinary : d)))) setMessage(null);
      return;
    }
    if (!selectedLinearGeom || !extensionResolved?.ok || extensionResolved.kind !== 'linear') return;
    const clean = readLinearExtensionJog(jog);
    if (!clean) {
      setMessage('Extension jog requires side A or B and a paper offset between 1 and 40 mm.');
      return;
    }
    if (selDim.hideExtension === clean.side) {
      setMessage(`Extension ${clean.side.toUpperCase()} is hidden. Show it before editing its jog.`);
      return;
    }
    const P = clean.side === 'a' ? selectedLinearGeom.A : selectedLinearGeom.B;
    const Q = clean.side === 'a' ? selectedLinearGeom.A2 : selectedLinearGeom.B2;
    const geom = extensionJogGeometry(P, Q, selectedLinearGeom.axis, clean);
    if (!geom.ok) {
      setMessage(geom.reason);
      return;
    }
    if (selDim.extensionJog?.side === clean.side && selDim.extensionJog.offset === clean.offset && selDim.extensionJog.at === clean.at) return;
    const { extensionJog: _old, ...ordinary } = selDim; void _old;
    if (commitDims(settings.dimensions.map(d => (d === selDim ? { ...ordinary, extensionJog: clean } : d)))) setMessage(null);
  };

  const previewExtension = (side: 'a' | 'b' | null) => {
    if (liveExtensionOwner.current !== extensionOwner) return;
    setExtensionPreview(side && extensionReady ? { owner: extensionOwner, side } : null);
  };

  return {
    selDim,
    extensionReady,
    extensionOwner,
    liveExtensionOwner,
    extensionPreview,
    extensionResolved,
    decimalsReady,
    changeDimensionDecimals,
    supportedExtension,
    radiusReady,
    radiusPlacement,
    currentRadiusMove,
    radiusPoint,
    checkRadiusOrigin,
    editRadius,
    radiusPreview,
    extensionMarkers,
    changeExtension,
    selectedLinearPlacement,
    arrowReady,
    changeArrow,
    crossingBreakCandidates,
    changeCrossingBreak,
    selectedLinearGeom,
    currentJogDrag,
    activeExtensionJog,
    jogHandle,
    changeExtensionJog,
    previewExtension,
  };
}
