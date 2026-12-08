import type { Dispatch, RefObject, SetStateAction } from 'react';
import {
  expressionParameterNames,
  isReservedParameterIdentifier,
  PARAMETER_NAME,
} from '@barocss/cad-model/engine';
import { toggleBandPick } from '@barocss/cad-model/sketch/band';
import type { SketchNode } from '@barocss/cad-model/engine/doc';
import { ellipseMatches } from '@barocss/cad-model/sketch/ellipse';
import { isDefaultPlane } from '@barocss/cad-model/sketch/plane';
import { commitDimension, commitInlineDimension, dimensionLabel, dimensionValue, drivingDimensionValue, isSettled, isVerifiedFixedTriangleEdit, type EditRefusalClassification, type Polygon } from '@barocss/cad-model/sketch/rules';
import { sketchClick } from '@barocss/cad-model/sketch/select';
import type { SketchPendingParam } from '@barocss/cad-model/sketch';
import type { SketchShape, SketchState } from '@barocss/cad-model/sketch/types';
import {
  hasActiveExpressionEditor,
  tryInsertDimensionReference,
  type DimensionReferenceSource,
  type StagedDimensionPromotion,
} from '../app/expressionReferenceBridge';
import type { InlineSketchDimensionConfirmMeta } from '../ui/InlineSketchDimension';
import { circleAxisPairConflict, circleDistanceConflict, concentricCircleDistanceConflict, edgeCircleDistanceConflict, equalArcRadiusConflict, fixedArcRadiusConflict, fixedPointDistanceConflict, opposingLengthConflict } from '../sketch/constraintList';
import type { CoordinateIntent } from '../sketch/coordinateFeedback';
import { matchesStoredTriangle } from '../sketch/fixedTriangleEditor';
import type { SceneSketchActions } from './SceneViewport';
import { resolveFilletPointCoordinate } from './sketchPointDrag';

const outlinePickIssues = {
  dimension: 'Pick two points on the same outline to add a distance constraint.',
  select: 'Select points on one outline at a time.',
  inactive: 'Pick a point on the active outline.',
};
export const isOutlinePickIssue = (reason: string | undefined) =>
  reason === outlinePickIssues.dimension || reason === outlinePickIssues.select || reason === outlinePickIssues.inactive;

function bareSketchParamSymbol(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return PARAMETER_NAME.test(trimmed) && !isReservedParameterIdentifier(trimmed) ? trimmed : null;
}

function resolveSketchDimRefSource(
  key: string,
  shape: SketchShape,
): DimensionReferenceSource | null {
  const exprMap = (shape as { expressions?: Record<string, string>; dimHints?: Record<string, string> });
  const exprKey = key === 'slot-length' ? 'length' : key === 'slot-width' ? 'width' : key;
  const rawExpr = exprMap.expressions?.[exprKey] ?? exprMap.dimHints?.[exprKey] ?? null;
  const symbol = bareSketchParamSymbol(rawExpr);
  const dependsOnParameters = rawExpr ? expressionParameterNames(rawExpr) : undefined;

  let value = NaN;
  if (shape.kind === 'polygon') {
    const drv = drivingDimensionValue(shape, key);
    value = drv ?? dimensionValue(shape, key) ?? NaN;
  } else if (shape.kind === 'circle') {
    value = key === 'radius' ? shape.r : 2 * shape.r;
  } else if (shape.kind === 'rectangle') {
    value = key === 'height' ? Math.abs(shape.b[1] - shape.a[1]) : Math.abs(shape.b[0] - shape.a[0]);
  } else if (shape.kind === 'slot') {
    value = key === 'slot-width' ? shape.r * 2 : Math.hypot(shape.b[0] - shape.a[0], shape.b[1] - shape.a[1]);
  }
  if (!Number.isFinite(value)) return null;
  return {
    sourceId: 'sk-dim:' + key,
    symbol,
    value,
    unitKind: 'linear',
    dependsOnParameters,
    payload: { surface: 'sketch', shape, key: exprKey },
  };
}

function attachShapeExprAndPending<T extends SketchShape>(
  target: T,
  key: string,
  expr: string | null | undefined,
  pendingAdditions: Record<string, SketchPendingParam>,
): T {
  const baseExprs: Record<string, string> = { ...((target as { expressions?: Record<string, string> }).expressions ?? {}) };
  if (expr === null) delete baseExprs[key];
  else if (typeof expr === 'string' && expr.trim().length > 0) baseExprs[key] = expr.trim();

  const baseHints = target.dimHints ? { ...target.dimHints } : undefined;
  if (baseHints) delete baseHints[key];

  const basePending: Record<string, SketchPendingParam> = {
    ...(target.pendingParams ?? {}),
    ...pendingAdditions,
  };

  return {
    ...target,
    ...(Object.keys(baseExprs).length ? { expressions: baseExprs } : { expressions: undefined }),
    ...(baseHints !== undefined ? { dimHints: Object.keys(baseHints).length ? baseHints : undefined } : {}),
    ...(Object.keys(basePending).length ? { pendingParams: basePending } : {}),
  } as T;
}

/** A panel input may outlive the render that owned its draft. */
export function ownsPanelDrivingDimension<T>(doc: T, currentDoc: T, owner: SketchState | null,
  rendered: SketchState | null, generation: number, currentGeneration: number): boolean {
  return doc === currentDoc && owner !== null && rendered === owner && generation === currentGeneration;
}

interface ReopenedSketchSource { source: SketchNode; recoveredLengths: WeakSet<Polygon> }

interface SketchViewportInputs {
  liveShape: RefObject<SketchShape | null>;
  sketch: SketchState | null;
  currentSketchSource(): ReopenedSketchSource | undefined;
  setSketch: Dispatch<SetStateAction<SketchState | null>>;
  setSketchError(reason: string, classification?: EditRefusalClassification): void;
  offerEllipseAxes?(draft: SketchState): void;
  clearOutlinePickIssue(): void;
  updateCircleDiameter(shape: Extract<SketchShape, { kind: 'circle' }>, diameter: number): void;
  setConstraintConflict(reason: string, source: Polygon, ids: readonly string[]): void;
  updateShape: SceneSketchActions['onSketchShape'];
  trimSketch: NonNullable<SceneSketchActions['onSketchTrim']>;
  autoScaleOnFirstDimension?: boolean;
}

/** Authoring may recover only the stored, literal main outline of a single XY sketch. */
function canRecoverLength(sketch: SketchState | null, opened: ReopenedSketchSource | undefined, source: Polygon): boolean {
  const node = opened?.source;
  if (!sketch || sketch.shape !== source || !isDefaultPlane(sketch.plane) ||
    sketch.done?.length || sketch.band || sketch.association || sketch.associationDetached ||
    node?.profile !== 'polygon' || node.on || node.association ||
    node.regions?.length || node.holes?.length || node.construction?.length) return false;

  // A recovered shape is admitted only by identity in the edit session that produced it.
  if (opened?.recoveredLengths.has(source)) return true;
  return matchesStoredTriangle(node, source);
}

/** Viewport gestures use Studio's existing sketch state and shape history. */
export function studioSketchViewportActions({ liveShape, sketch, currentSketchSource, setSketch, setSketchError, offerEllipseAxes, clearOutlinePickIssue, updateCircleDiameter, setConstraintConflict, updateShape, trimSketch, autoScaleOnFirstDimension = true }: SketchViewportInputs): SceneSketchActions & {
  recoverPanelDimension(source: Polygon, field: 'lengths' | 'radii', edge: number, value: number): boolean;
  recoverPanelCoordinate(intent: CoordinateIntent): boolean;
} {
  const reportArcConflict = (source: Polygon, key: string, value: number, conflict: NonNullable<ReturnType<typeof fixedArcRadiusConflict>>) => {
    const [a, b] = conflict.points, chord = Number(conflict.chord.toPrecision(12));
    const minimum = Number((conflict.chord / 2).toPrecision(12));
    setConstraintConflict(`${dimensionLabel(source, key)} = ${value} mm conflicts with the ${chord} mm chord set by fixed points ${a + 1} and ${b + 1}. The radius must be at least ${minimum} mm.`, source, conflict.ids);
  };
  const reportEqualArcConflict = (source: Polygon, key: string, value: number, conflict: NonNullable<ReturnType<typeof equalArcRadiusConflict>>) => {
    setConstraintConflict(`${dimensionLabel(source, key)} = ${value} mm conflicts with equal-radius arc ${conflict.otherArc + 1} locked at R${conflict.radius} mm.`, source, conflict.ids);
  };
  const applyDimension = (
    opened: ReopenedSketchSource | undefined,
    source: Polygon,
    key: string,
    value: number,
    meta?: InlineSketchDimensionConfirmMeta,
  ) => {
    let workingSource: Polygon = source;
    const sameShapePromos: StagedDimensionPromotion[] = [];
    const donePromos: { shape: SketchShape; key: string; symbol: string }[] = [];
    const pendingAdditions: Record<string, SketchPendingParam> = {};
    if (meta?.assignment) {
      pendingAdditions[meta.assignment.name] = { value: meta.assignment.value, expr: meta.assignment.expr };
    }
    for (const promo of meta?.usedPromotions ?? []) {
      pendingAdditions[promo.symbol] = { value: promo.value, expr: null };
      const payload = promo.payload as { surface?: string; shape?: SketchShape; key?: string } | undefined;
      if (payload?.surface === 'sketch' && payload.key) {
        if (!payload.shape || payload.shape === source) {
          sameShapePromos.push(promo);
          if ((payload.key.startsWith('len') || payload.key.startsWith('rad')) && drivingDimensionValue(workingSource, payload.key) === null) {
            const locked = commitDimension(workingSource, payload.key, promo.value, { autoScale: false });
            if (locked.ok) workingSource = locked.shape;
          }
        } else {
          donePromos.push({ shape: payload.shape, key: payload.key, symbol: promo.symbol });
        }
      }
    }

    const result = opened
      ? commitInlineDimension(workingSource, key, value, { autoScale: autoScaleOnFirstDimension })
      : commitDimension(workingSource, key, value, { autoScale: autoScaleOnFirstDimension });
    if (!result.ok) {
      const arc = fixedArcRadiusConflict(source, key, value);
      if (arc) {
        reportArcConflict(source, key, value, arc);
        return;
      }
      const equalArc = equalArcRadiusConflict(source, key, value);
      if (equalArc) {
        reportEqualArcConflict(source, key, value, equalArc);
        return;
      }
      const concentricDist = concentricCircleDistanceConflict(source, key, value);
      if (concentricDist) {
        setConstraintConflict(`${dimensionLabel(source, key)} = ${value} mm conflicts with concentric circles ${concentricDist.a + 1} and ${concentricDist.b + 1}.`, source, concentricDist.ids);
        return;
      }
      const edge = opposingLengthConflict(source, key, value);
      const circle = circleDistanceConflict(source, key, value);
      const circleAxes = circle ? undefined : circleAxisPairConflict(source, key, value);
      const edgeCircle = edgeCircleDistanceConflict(source, key, value);
      const fixed = fixedPointDistanceConflict(source, key, value);
      if (edgeCircle) {
        const { ids, span, spanEdge, opposite, oppositeDistance } = edgeCircle;
        setConstraintConflict(`${dimensionLabel(source, key)} = ${value} mm conflicts with the ${span} mm length of edge ${spanEdge + 1} and the ${oppositeDistance} mm distance from edge ${opposite + 1}.`, source, ids);
      } else if (fixed) {
        const [a, b] = fixed.points;
        setConstraintConflict(`${dimensionLabel(source, key)} = ${value} mm conflicts with the ${Number(fixed.distance.toPrecision(15))} mm distance set by fixed points ${a + 1} and ${b + 1}.`, source, fixed.ids);
      } else if (circle) setConstraintConflict(`${dimensionLabel(source, key)} = ${value} mm conflicts with the stored ${circle.axis} distance of ${circle.value} mm.`, source, [circle.id]);
      else if (circleAxes) {
        const { horizontal, vertical, distance } = circleAxes;
        setConstraintConflict(`${dimensionLabel(source, key)} = ${value} mm conflicts with the stored horizontal ${horizontal.value} mm and vertical ${vertical.value} mm distances (together ≈ ${Number(distance.toPrecision(10))} mm).`, source, [horizontal.id, vertical.id]);
      } else if (edge !== undefined) setConstraintConflict(result.reason, source, [`len:${edge}`]);
      else setSketchError(result.reason, result.classification);
      return;
    }
    if (donePromos.length > 0) {
      setSketch(current => current ? {
        ...current,
        done: (current.done ?? []).map(d => {
          const hit = donePromos.find(p => p.shape === d);
          return hit ? attachShapeExprAndPending(d, hit.key, hit.symbol, {}) : d;
        }),
      } : current);
    }
    let nextShape: Polygon = attachShapeExprAndPending(result.shape, key, meta?.expr, pendingAdditions);
    for (const promo of sameShapePromos) {
      const payload = promo.payload as { key?: string } | undefined;
      if (payload?.key) {
        nextShape = attachShapeExprAndPending(nextShape, payload.key, promo.symbol, {});
      }
    }
    if (opened && isVerifiedFixedTriangleEdit(nextShape, source)) opened.recoveredLengths.add(nextShape);
    updateShape(nextShape);
  };
  return {
    recoverPanelCoordinate(intent) {
      if (liveShape.current !== intent.source) return true;
      const next = resolveFilletPointCoordinate(sketch, intent);
      if (next === undefined) return false;
      if (next === null) setSketchError(`Could not set point ${intent.point + 1} ${'XY'[intent.axis]} to ${intent.requested} mm with the current constraints.`, 'inconsistent');
      else if (next !== intent.source) updateShape(next);
      return true;
    },
    recoverPanelDimension(source: Polygon, field: 'lengths' | 'radii', edge: number, value: number): boolean {
      if (liveShape.current !== source || sketch?.shape !== source) return true;
      if (field === 'radii') {
        const key = `rad${edge}`, arc = fixedArcRadiusConflict(source, key, value);
        if (arc && !commitDimension(source, key, value).ok) {
          reportArcConflict(source, key, value, arc);
          return true;
        }
        const equalArc = equalArcRadiusConflict(source, key, value);
        if (equalArc && !commitDimension(source, key, value).ok) {
          reportEqualArcConflict(source, key, value, equalArc);
          return true;
        }
        return false;
      }
      const key = `len${edge}`;
      const opposite = opposingLengthConflict(source, key, value);
      if (opposite !== undefined) {
        const result = commitDimension(source, key, value);
        if (!result.ok) {
          setConstraintConflict(result.reason, source, [`len:${opposite}`]);
          return true;
        }
      }
      const fixed = fixedPointDistanceConflict(source, key, value);
      if (fixed) {
        const result = commitDimension(source, key, value);
        if (!result.ok) {
          const [a, b] = fixed.points;
          setConstraintConflict(`${dimensionLabel(source, key)} = ${value} mm conflicts with the ${Number(fixed.distance.toPrecision(15))} mm distance set by fixed points ${a + 1} and ${b + 1}.`, source, fixed.ids);
          return true;
        }
      }
      const opened = edge === 2 ? currentSketchSource() : undefined;
      if (opened && canRecoverLength(sketch, opened, source)) {
        if (value !== source.lengths?.[edge]) applyDimension(opened, source, key, value);
        return true;
      }
      // Adding an edge lock through the generic shape update loses its diagnostic label.
      // Keep the Model refusal for new locks on a plain outline, without changing
      // the existing apply, history, or already-driving edge routes.
      if (isSettled(source) && source.lengths?.[edge] === undefined && !source.bulges?.some(Boolean)
        && !source.circles?.length && !source.spline && !source.ellipse && Number.isFinite(value) && value >= 0.001) {
        const result = commitDimension(source, key, value, { autoScale: autoScaleOnFirstDimension });
        if (!result.ok) {
          setSketchError(result.reason, result.classification);
          return true;
        }
      }
      return false;
    },
    onSketchShape: updateShape,
    onSketchTrim: trimSketch,
    onSketchPick(hit, additive) {
      const source = liveShape.current;
      if (hit?.kind === 'active-circle') {
        if (source === hit.outline && source === sketch?.shape && sketch.tool === 'dimension') {
          clearOutlinePickIssue();
          setSketch(current => current === sketch ? { ...current, picked: [], editDim: 'diameter' } : current);
        }
        return;
      }
      if (hit?.kind === 'parked-outline-point') {
        if (!sketch || source !== sketch.shape || !sketch.done?.includes(hit.outline)) return;
        if (sketch.tool === 'dimension' && sketch.picked?.some(pick => pick.kind === 'point')) {
          setSketchError(outlinePickIssues.dimension);
          return;
        }
        if (sketch.tool === 'select' && additive && sketch.picked?.length) {
          setSketchError(outlinePickIssues.select);
          return;
        }
        setSketchError(outlinePickIssues.inactive);
        return;
      }
      clearOutlinePickIssue();
      // A matching ellipse's outline vertices and arcs are generated by its axis definition.
      // Direct dimensions on either must use the same explicit Rx/Ry recovery.
      if (sketch?.tool === 'dimension' && source === sketch.shape && source?.kind === 'polygon'
        && (hit?.kind === 'edge' || hit?.kind === 'point' && Number.isSafeInteger(hit.i)
          && hit.i >= 0 && hit.i < source.points.length) && ellipseMatches(source)) {
        const next: SketchState = { ...sketch, picked: [], editDim: null };
        setSketchError('Edit Rx or Ry in the Ellipse section.');
        setSketch(current => current === sketch ? next : current);
        offerEllipseAxes?.(next);
        return;
      }
      setSketch(current => current && sketchClick(current, hit, additive));
    },
    onSketchBandPick: index => setSketch(sketch => sketch && index !== null ? toggleBandPick(sketch, index) : sketch),
    onDimClick(key, clickedShape) {
      if (hasActiveExpressionEditor()) {
        const candidateShape = clickedShape ?? liveShape.current;
        if (candidateShape) {
          const refSource = resolveSketchDimRefSource(key, candidateShape);
          if (refSource && tryInsertDimensionReference(refSource)) return;
        }
      }
      if (typeof document === 'undefined') return;
      const input = document.getElementById('sk-' + key) as HTMLInputElement | null;
      input?.focus();
      input?.select();
    },
    onDimEdit: editDim => {
      if (editDim === null && liveShape.current?.kind === 'circle' && liveShape.current !== sketch?.shape) return;
      setSketch(sketch => sketch && { ...sketch, editDim });
    },
    onDimCommit(key, value, source, meta) {
      if (liveShape.current !== source) return;
      const hasMetaChange = !!(meta?.assignment || meta?.expr !== undefined || meta?.usedPromotions?.length);
      if (source.kind === 'rectangle') {
        if ((key !== 'width' && key !== 'height') || sketch?.shape !== source || sketch.editDim !== key) return;
        const valid = Number.isFinite(value) && value >= 0.5;
        const x0 = Math.min(source.a[0], source.b[0]), y0 = Math.min(source.a[1], source.b[1]);
        const curW = Math.abs(source.b[0] - source.a[0]), curH = Math.abs(source.b[1] - source.a[1]);
        const curVal = key === 'width' ? curW : curH;
        setSketch(current => current && current.editDim === key ? { ...current, editDim: null } : current);
        if (valid && (value !== curVal || hasMetaChange)) {
          const pendingAdditions: Record<string, SketchPendingParam> = {};
          if (meta?.assignment) pendingAdditions[meta.assignment.name] = { value: meta.assignment.value, expr: meta.assignment.expr };
          for (const promo of meta?.usedPromotions ?? []) pendingAdditions[promo.symbol] = { value: promo.value, expr: null };
          const nextRect = attachShapeExprAndPending(source, key, meta?.expr, pendingAdditions);
          const nextW = key === 'width' ? value : curW;
          const nextH = key === 'height' ? value : curH;
          updateShape({ ...nextRect, a: [x0, y0], b: [x0 + nextW, y0 + nextH] }, false);
        } else if (!valid) {
          setSketchError(`${key === 'width' ? 'Width' : 'Height'} must be at least 0.5 mm.`);
        }
        return;
      }
      if (source.kind === 'circle') {
        if (key !== 'diameter' || sketch?.shape !== source || sketch.editDim !== key) return;
        const valid = Number.isFinite(value) && value >= 0.5;
        if (valid && (value !== 2 * source.r || hasMetaChange)) {
          const pendingAdditions: Record<string, SketchPendingParam> = {};
          if (meta?.assignment) pendingAdditions[meta.assignment.name] = { value: meta.assignment.value, expr: meta.assignment.expr };
          for (const promo of meta?.usedPromotions ?? []) pendingAdditions[promo.symbol] = { value: promo.value, expr: null };
          const nextCircle = attachShapeExprAndPending(source, 'diameter', meta?.expr, pendingAdditions);
          updateCircleDiameter(nextCircle, value);
          return;
        }
        if (!valid) setSketchError('Diameter must be at least 0.5 mm.');
        setSketch(current => current === sketch ? { ...current, editDim: null } : current);
        return;
      }
      const opened = key === 'len2' ? currentSketchSource() : undefined;
      setSketch(sketch => sketch && { ...sketch, editDim: null, ...(sketch.tool === 'dimension' ? { picked: [] } : {}) });
      if (!hasMetaChange && value === drivingDimensionValue(source, key)) return;
      // An attached circle already stores its size. Confirming it adds no constraint.
      if (!hasMetaChange && key.startsWith('cdia') && value === dimensionValue(source, key)) return;
      applyDimension(canRecoverLength(sketch, opened, source) ? opened : undefined, source, key, value, meta);
    },
  };
}
