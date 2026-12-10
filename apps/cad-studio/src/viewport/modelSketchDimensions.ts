// Direct-edit driving sketch dimensions projected in 3D model view (#1329).
import {
  refOf,
  resolveFaceSourceFeature,
  type Selection,
} from '@barocss/cad-model/app';
import {
  dimParameterNames,
  dropStaleMade,
  featureId,
  isDimLinear,
  resolveDim,
  type Dim,
  type ModelNode,
  type SketchNode,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import {
  applyInlineParameterBatch,
  dimFromExpression,
  evaluateDoc,
  evaluateInlineExpression,
  singleParameterOfDim,
  type BodyResult,
  type Vec3,
} from '@barocss/cad-model/engine';
import {
  commitDimension,
  dimensionLabel,
  dimensionValue,
  drivingDimensions,
  drivingValue,
  mainShape,
  offsetPlane,
  outlineOf,
  outlinePolygon,
  profileOf,
  rebindDims,
  replaceSketchProfile,
  resolveSketchDims,
  sketchShapes,
  slotSegments,
  toWorld,
  xyPlane,
  type Polygon,
  type SketchPlane,
} from '@barocss/cad-model/sketch';

function authoredSlot(sketch: SketchNode): { a: [number, number]; b: [number, number]; r: number; expressions?: { length?: string; width?: string } } | null {
  return sketch.profile === 'loop' && !sketch.outline && sketch.slot && sketch.segments.length === 4 ? sketch.slot : null;
}
import { expressionReferencedParameters } from '../app/mathExpression';
import { evaluateInlineFieldInput } from '../app/inlineDimensionHelper';
import type { StagedDimensionPromotion } from '../app/expressionReferenceBridge';
import { isRectangleFinishResize, proveRectangleFinishResize } from '../state/rectangleFinishResize';

export type ModelDimValueKind = 'linear' | 'angle';

export interface ModelSketchDimCallout {
  /** Stable unique identifier `<sketchNodeId>:<dimKey>`. */
  id: string;
  sketchIndex: number;
  key: string;
  label: string;
  /** Compact formatted badge label (e.g. "60", "Ø 20", "R 5", "90°"). */
  text: string;
  /** Initial string placed in the inline editor input. */
  editText: string;
  /** Bound parameter name when directly referencing a single user/driven parameter (used by Click-to-Reference). */
  boundParameter?: string;
  /** Current symbolic expression backing this dimension, if any. */
  expr?: string;
  /** Referenced parameter names for cycle checks when clicked from another dimension editor. */
  dependsOn?: readonly string[];
  value: number;
  kind: ModelDimValueKind;
  allowSigned?: boolean;
  /** Whether this callout persists symbolic parameter bindings (rectangle/circle dims). */
  supportsParameters?: boolean;
  unit: 'mm' | '°';
  /** World-space dimension line segment. */
  line: readonly [Vec3, Vec3];
  /** World-space extension lines from geometry to the dimension line. */
  extensions: readonly (readonly [Vec3, Vec3])[];
  /** World-space position of the clickable callout chip and editor popover. */
  anchor: Vec3;
}

export interface ParsedModelDimInput {
  ok: true;
  value: number;
  expr?: string;
}

export interface RejectedModelDimInput {
  ok: false;
  error: string;
}

const SIGNED_OR_ANGLE_PREFIXES = ['dx', 'dy', 'ang', 'cdx', 'cdy', 'ccdx', 'ccdy', 'pcdx', 'pcdy'] as const;
const PARAMETERIZED_MODEL_DIM_KEYS = new Set(['rect:width', 'rect:depth', 'circle:dia']);
const EMPTY_PARAMETERS: Readonly<Record<string, number>> = {};
const EMPTY_EXTENSIONS: readonly [[number, number], [number, number]][] = [];
const EMPTY_NUMBERS: readonly number[] = [];

const ERR_EMPTY_NUMERIC_INPUT: RejectedModelDimInput = {
  ok: false,
  error: 'Enter a numeric value or expression.',
};
const ERR_ANGLE_OUT_OF_RANGE: RejectedModelDimInput = {
  ok: false,
  error: 'Angle must be within (-360°, 360°).',
};
const ERR_SLOT_NOT_EDITABLE = {
  ok: false,
  error: 'Slot geometry could not be edited.',
} as const;
const ERR_REOPEN_OUTLINE = {
  ok: false,
  error: 'Could not reopen sketch outline constraints.',
} as const;
const ERR_RESOLVE_OUTLINE = {
  ok: false,
  error: 'Sketch outline could not be resolved.',
} as const;
const ERR_CONSTRAINT_REJECTED = {
  ok: false,
  error: 'Constraint rejected this dimension value.',
} as const;
const ERR_DIM_NOT_EDITABLE = {
  ok: false,
  error: 'Dimension cannot be edited on this sketch.',
} as const;
const ERR_TARGET_SKETCH_MISSING: ApplyModelDimEditResult = {
  ok: false,
  error: 'Target sketch no longer exists.',
};

export function formatModelDimNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function resolveDimNumber(dim: Dim, parameters: Readonly<Record<string, number>>): number {
  const resolved = resolveDim(dim, parameters);
  if (resolved !== null && Number.isFinite(resolved)) return resolved;
  return NaN;
}

function dimRawExpression(dim: Dim): string | null {
  if (typeof dim === 'number') return null;
  if ('parameter' in dim) return dim.parameter;
  if ('expr' in dim) return dim.expr;
  return null;
}

function allowsSignedValue(key: string): boolean {
  return SIGNED_OR_ANGLE_PREFIXES.some(prefix => key.startsWith(prefix));
}

export function parseModelDimensionInput(
  raw: string,
  kind: ModelDimValueKind,
  parameters: Readonly<Record<string, number>> = EMPTY_PARAMETERS,
  allowSigned = false,
): ParsedModelDimInput | RejectedModelDimInput {
  const trimmed = raw.trim();
  if (!trimmed) return ERR_EMPTY_NUMERIC_INPUT;
  const body = (trimmed.startsWith('=') ? trimmed.slice(1) : trimmed).trim();
  if (!body) return ERR_EMPTY_NUMERIC_INPUT;

  const res = evaluateInlineExpression(body, parameters, {
    unitKind: kind,
    allowNegative: allowSigned,
  });
  if (!res.ok) return { ok: false, error: res.error };

  if (kind === 'angle' && Math.abs(res.value) >= 360 && !allowSigned) {
    return ERR_ANGLE_OUT_OF_RANGE;
  }

  const isPlainNumberOrUnit = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?(?:\s*(?:mm|cm|m|inches|inch|in|ft|deg|rad|°|"))?$/i.test(body);
  if (isPlainNumberOrUnit) {
    return { ok: true, value: res.value };
  }
  return { ok: true, value: res.value, expr: res.isSymbolic ? res.normalizedExpr : body };
}

/** Whether a 3D model sketch dimension key persists symbolic parameter formulas. */
export function dimSupportsParameters(dimKey: string): boolean {
  return PARAMETERIZED_MODEL_DIM_KEYS.has(dimKey);
}

/** Parses and validates a 3D callout dimension edit, rejecting parameter bindings on numeric-only callouts. */
/** Returns a refusal message when a numeric-only 3D callout attempts to assign or reference parameters. */
export function fixedNumericCalloutParameterRefusal(
  label: string,
  parsed: ReturnType<typeof evaluateInlineFieldInput>['parsed'],
  parameters: Readonly<Record<string, number>> = {},
  promotions: readonly StagedDimensionPromotion[] = [],
): string | null {
  if (parsed.kind === 'assign') {
    const refParams = expressionReferencedParameters(parsed.expr ?? '', parameters);
    const names = Array.from(new Set([parsed.name, ...refParams]));
    return `${label} uses a fixed numeric dimension and cannot bind parameter${names.length === 1 ? '' : 's'} (${names.join(', ')}).`;
  }
  if (parsed.kind === 'expr') {
    const names = Array.from(new Set([
      ...expressionReferencedParameters(parsed.expr, parameters),
      ...promotions.map(p => p.symbol),
    ]));
    if (names.length > 0) {
      return `${label} uses a fixed numeric dimension and cannot bind parameter${names.length === 1 ? '' : 's'} (${names.join(', ')}).`;
    }
  }
  return null;
}

/** Parses and validates a 3D callout dimension edit, rejecting parameter bindings on numeric-only callouts. */
export function parseCalloutDimensionInput(
  callout: Pick<ModelSketchDimCallout, 'key' | 'label' | 'kind' | 'allowSigned' | 'supportsParameters'>,
  raw: string,
  parameters: Readonly<Record<string, number>> = {},
): ParsedModelDimInput | RejectedModelDimInput {
  const parsed = parseModelDimensionInput(raw, callout.kind, parameters, !!callout.allowSigned);
  if (!parsed.ok) return parsed;
  const supportsParameters = callout.supportsParameters ?? dimSupportsParameters(callout.key);
  if (!supportsParameters && parsed.expr) {
    const referenced = expressionReferencedParameters(parsed.expr, parameters);
    if (referenced.length > 0) {
      return {
        ok: false,
        error: `${callout.label} uses a fixed numeric dimension and cannot bind parameter${referenced.length === 1 ? '' : 's'} (${referenced.join(', ')}).`,
      };
    }
  }
  return parsed;
}

interface TargetSketchEntry {
  sketchIndex: number;
  zOffset: number;
}

function collectFeatureSketchTargets(
  doc: StudioDoc,
  nodeIndex: number,
  limit: number,
  out: TargetSketchEntry[],
  seen: Set<number>,
): void {
  if (nodeIndex < 0 || nodeIndex >= limit) return;
  const node = doc.nodes[nodeIndex];
  if (!node || (node as { suppressed?: boolean }).suppressed) return;

  const pushSketch = (idx: number, zOffset = 0) => {
    if (idx < 0 || idx >= limit || seen.has(idx)) return;
    const sk = doc.nodes[idx];
    if (!sk || sk.kind !== 'sketch' || (sk as { suppressed?: boolean }).suppressed) return;
    seen.add(idx);
    out.push({ sketchIndex: idx, zOffset });
  };

  if (node.kind === 'sketch') {
    const ext = doc.nodes.find((n, idx) => idx < limit && n.kind === 'extrude' && n.sketch === nodeIndex && !n.suppressed);
    const zOffset = ext?.kind === 'extrude' && typeof ext.from === 'number' ? ext.from : 0;
    pushSketch(nodeIndex, zOffset);
    return;
  }

  if ('sketch' in node && typeof node.sketch === 'number') {
    const zOffset = node.kind === 'extrude' && typeof node.from === 'number' ? node.from : 0;
    pushSketch(node.sketch, zOffset);
    return;
  }

  if (node.kind === 'loft') {
    const params = doc.parameters ?? {};
    for (const sec of node.sections) {
      const z = sec.z !== undefined ? resolveDimNumber(sec.z, params) : 0;
      pushSketch(sec.sketch, Number.isFinite(z) ? z : 0);
    }
  }
}

export function resolveTargetSketchEntries(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  selection: Selection,
  editNode: number | null,
  marker?: number | null,
): TargetSketchEntry[] {
  const limit = marker === undefined || marker === null ? doc.nodes.length : Math.max(0, Math.min(marker, doc.nodes.length));
  const out: TargetSketchEntry[] = [];
  const seen = new Set<number>();

  if (editNode !== null) {
    collectFeatureSketchTargets(doc, editNode, limit, out, seen);
    return out;
  }

  if (selection.sketches?.length) {
    for (const skIdx of selection.sketches) collectFeatureSketchTargets(doc, skIdx, limit, out, seen);
    if (out.length) return out;
  }

  if (selection.faces.length === 1 && !selection.bodies.length && !selection.edges.length) {
    const resolved = resolveFaceSourceFeature(selection.faces[0], bodies, doc, limit);
    if (resolved) {
      collectFeatureSketchTargets(doc, resolved.nodeIndex, limit, out, seen);
      if (out.length) return out;
    }
  }

  if (selection.bodies.length === 1 && !selection.faces.length && !selection.edges.length) {
    const body = bodies[selection.bodies[0]];
    const ref = body ? refOf(body) : null;
    if (ref && ref.node >= 0 && ref.node < limit) {
      collectFeatureSketchTargets(doc, ref.node, limit, out, seen);
    }
  }

  return out;
}

function rectAxisBindingInfo(minDim: Dim, maxDim: Dim, currentVal: number): {
  editText: string;
  boundParameter?: string;
  expr?: string;
  dependsOn?: readonly string[];
} {
  if (isDimLinear(minDim) && isDimLinear(maxDim) && minDim.parameter === maxDim.parameter
    && (minDim.offset ?? 0) === (maxDim.offset ?? 0)
    && Math.abs((minDim.scale ?? 1) + 0.5) < 1e-9 && Math.abs((maxDim.scale ?? 1) - 0.5) < 1e-9) {
    return { editText: maxDim.parameter, boundParameter: maxDim.parameter, expr: maxDim.parameter, dependsOn: [maxDim.parameter] };
  }
  const deps = Array.from(new Set([...dimParameterNames(minDim), ...dimParameterNames(maxDim)]));
  const maxExpr = dimRawExpression(maxDim);
  if (minDim === 0 && maxExpr) {
    const single = singleParameterOfDim(maxDim);
    return { editText: maxExpr, ...(single ? { boundParameter: single } : {}), expr: maxExpr, dependsOn: deps };
  }
  if (typeof minDim === 'object' && 'expr' in minDim && maxExpr) {
    const mMin = /^-\((.+)\)\s*\/\s*2$/.exec(minDim.expr.trim());
    const mMax = /^\((.+)\)\s*\/\s*2$/.exec(maxExpr.trim());
    if (mMin && mMax && mMin[1].trim() === mMax[1].trim()) {
      const inner = mMax[1].trim();
      const single = singleParameterOfDim({ expr: inner });
      return { editText: inner, ...(single ? { boundParameter: single } : {}), expr: inner, dependsOn: deps };
    }
  }
  return { editText: formatModelDimNumber(currentVal), ...(deps.length ? { dependsOn: deps } : {}) };
}

function polygonSignedArea(points: readonly (readonly [number, number])[]): number {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

function outlineDimGeometry2D(
  poly: Polygon,
  key: string,
): { line: [[number, number], [number, number]]; extensions: readonly [[number, number], [number, number]][]; anchor: [number, number] } | null {
  const pts = poly.points;
  if (!pts.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const span = Math.max(maxX - minX, maxY - minY, 10);
  const off = Math.max(8, Math.min(18, span * 0.22));
  const ccw = polygonSignedArea(pts) >= 0;

  const lenMatch = /^len(\d+)$/.exec(key);
  if (lenMatch) {
    const i = Number(lenMatch[1]);
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if (!a || !b) return null;
    const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy);
    if (d < 1e-6) return null;
    // Outward normal for CCW polygon is right-hand (dy/d, -dx/d); flip for CW.
    const s = ccw ? 1 : -1;
    const nx = s * (dy / d), ny = s * (-dx / d);
    const p0: [number, number] = [a[0] + nx * off, a[1] + ny * off];
    const p1: [number, number] = [b[0] + nx * off, b[1] + ny * off];
    return {
      line: [p0, p1],
      extensions: [
        [a, [a[0] + nx * (off + 2), a[1] + ny * (off + 2)]],
        [b, [b[0] + nx * (off + 2), b[1] + ny * (off + 2)]],
      ],
      anchor: [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2],
    };
  }

  const radMatch = /^rad(\d+)$/.exec(key);
  if (radMatch) {
    const i = Number(radMatch[1]);
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if (!a || !b) return null;
    const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const bulge = poly.bulges?.[i] ?? 0;
    const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1;
    const s = ccw ? 1 : -1;
    const nx = s * (dy / d), ny = s * (-dx / d);
    const arcPt: [number, number] = [mid[0] + (-dy / 2) * bulge, mid[1] + (dx / 2) * bulge];
    const tip: [number, number] = [arcPt[0] + nx * off, arcPt[1] + ny * off];
    return { line: [arcPt, tip], extensions: EMPTY_EXTENSIONS, anchor: tip };
  }

  const cdiaMatch = /^cdia(\d+)$/.exec(key);
  if (cdiaMatch) {
    const c = poly.circles?.[Number(cdiaMatch[1])];
    if (!c) return null;
    const p0: [number, number] = [c.c[0] - c.r, c.c[1]];
    const tip: [number, number] = [c.c[0] + c.r + off, c.c[1]];
    return { line: [p0, tip], extensions: EMPTY_EXTENSIONS, anchor: tip };
  }

  const pairMatch = /^(dist|dx|dy|ang)(\d+)_(\d+)$/.exec(key);
  if (pairMatch) {
    const [, kind, aStr, bStr] = pairMatch;
    const a = pts[Number(aStr)], b = pts[Number(bStr)];
    if (!a || !b) return null;
    if (kind === 'dx') {
      const y = minY - off * 1.15;
      return {
        line: [[a[0], y], [b[0], y]],
        extensions: [[a, [a[0], y - 2]], [b, [b[0], y - 2]]],
        anchor: [(a[0] + b[0]) / 2, y],
      };
    }
    if (kind === 'dy') {
      const x = maxX + off * 1.15;
      return {
        line: [[x, a[1]], [x, b[1]]],
        extensions: [[a, [x + 2, a[1]]], [b, [x + 2, b[1]]]],
        anchor: [x, (a[1] + b[1]) / 2],
      };
    }
    if (kind === 'ang') {
      const c = pts[(Number(aStr) + 1) % pts.length] ?? b;
      const anchor: [number, number] = [(a[0] + b[0] + c[0]) / 3 + off * 0.4, (a[1] + b[1] + c[1]) / 3 + off * 0.4];
      return { line: [a, anchor], extensions: EMPTY_EXTENSIONS, anchor };
    }
    const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1;
    const nx = -dy / d, ny = dx / d;
    const p0: [number, number] = [a[0] + nx * off, a[1] + ny * off];
    const p1: [number, number] = [b[0] + nx * off, b[1] + ny * off];
    return {
      line: [p0, p1],
      extensions: [[a, p0], [b, p1]],
      anchor: [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2],
    };
  }

  const circlePointMatch = /^(cdist|cdx|cdy)(\d+)_(\d+)$/.exec(key);
  if (circlePointMatch) {
    const [, kind, aStr, cStr] = circlePointMatch;
    const a = pts[Number(aStr)], c = poly.circles?.[Number(cStr)]?.c;
    if (!a || !c) return null;
    if (kind === 'cdx') {
      const y = minY - off * 1.25;
      return { line: [[a[0], y], [c[0], y]], extensions: [[a, [a[0], y]], [c, [c[0], y]]], anchor: [(a[0] + c[0]) / 2, y] };
    }
    if (kind === 'cdy') {
      const x = maxX + off * 1.25;
      return { line: [[x, a[1]], [x, c[1]]], extensions: [[a, [x, a[1]]], [c, [x, c[1]]]], anchor: [x, (a[1] + c[1]) / 2] };
    }
    return { line: [a, c], extensions: EMPTY_EXTENSIONS, anchor: [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2] };
  }

  // Fallback for remaining constraint keys (cedge, cgap, adia, ccdist, pcdx, etc.): place along circle or polygon rim.
  const anyNums = key.match(/\d+/g)?.map(Number) ?? EMPTY_NUMBERS;
  const p0 = pts[anyNums[0] ?? 0] ?? pts[0];
  const c0 = poly.circles?.[anyNums[1] ?? anyNums[0] ?? 0]?.c ?? pts[anyNums[1] ?? 1] ?? pts[0];
  const anchor: [number, number] = [(p0[0] + c0[0]) / 2, (p0[1] + c0[1]) / 2 - off * 0.5];
  return { line: [p0, c0], extensions: EMPTY_EXTENSIONS, anchor };
}

export function extractModelSketchDimensions(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  selection: Selection,
  editNode: number | null,
  marker?: number | null,
  evaluatedNodes?: readonly ModelNode[],
): ModelSketchDimCallout[] {
  const params = doc.parameters ?? {};
  const targets = resolveTargetSketchEntries(doc, bodies, selection, editNode, marker);
  if (!targets.length) return [];

  const callouts: ModelSketchDimCallout[] = [];
  for (const { sketchIndex, zOffset } of targets) {
    const sketch = doc.nodes[sketchIndex] as SketchNode | undefined;
    if (!sketch || sketch.kind !== 'sketch') continue;
    const basePlane: SketchPlane =
      (evaluatedNodes?.[sketchIndex] as SketchNode | undefined)?.plane ?? sketch.plane ?? xyPlane();
    const plane = zOffset ? offsetPlane(basePlane, zOffset) : basePlane;
    const skId = featureId(doc.nodes, sketchIndex);

    if (sketch.profile === 'rectangle') {
      const x0 = resolveDimNumber(sketch.min[0], params);
      const y0 = resolveDimNumber(sketch.min[1], params);
      const x1 = resolveDimNumber(sketch.max[0], params);
      const y1 = resolveDimNumber(sketch.max[1], params);
      if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) continue;
      const w = x1 - x0;
      const h = y1 - y0;
      const off = Math.max(8, Math.min(20, Math.min(w, h) * 0.28));

      const widthInfo = rectAxisBindingInfo(sketch.min[0], sketch.max[0], w);
      callouts.push({
        id: `${skId}:rect:width`,
        sketchIndex,
        key: 'rect:width',
        label: 'Width',
        text: formatModelDimNumber(w),
        editText: widthInfo.editText,
        ...(widthInfo.boundParameter ? { boundParameter: widthInfo.boundParameter } : {}),
        ...(widthInfo.expr ? { expr: widthInfo.expr } : {}),
        ...(widthInfo.dependsOn ? { dependsOn: widthInfo.dependsOn } : {}),
        value: w,
        kind: 'linear',
        supportsParameters: true,
        unit: 'mm',
        line: [toWorld(plane, [x0, y0 - off]), toWorld(plane, [x1, y0 - off])],
        extensions: [
          [toWorld(plane, [x0, y0]), toWorld(plane, [x0, y0 - off - 2])],
          [toWorld(plane, [x1, y0]), toWorld(plane, [x1, y0 - off - 2])],
        ],
        anchor: toWorld(plane, [(x0 + x1) / 2, y0 - off]),
      });

      const depthInfo = rectAxisBindingInfo(sketch.min[1], sketch.max[1], h);
      callouts.push({
        id: `${skId}:rect:depth`,
        sketchIndex,
        key: 'rect:depth',
        label: 'Depth',
        text: formatModelDimNumber(h),
        editText: depthInfo.editText,
        ...(depthInfo.boundParameter ? { boundParameter: depthInfo.boundParameter } : {}),
        ...(depthInfo.expr ? { expr: depthInfo.expr } : {}),
        ...(depthInfo.dependsOn ? { dependsOn: depthInfo.dependsOn } : {}),
        value: h,
        kind: 'linear',
        supportsParameters: true,
        unit: 'mm',
        line: [toWorld(plane, [x1 + off, y0]), toWorld(plane, [x1 + off, y1])],
        extensions: [
          [toWorld(plane, [x1, y0]), toWorld(plane, [x1 + off + 2, y0])],
          [toWorld(plane, [x1, y1]), toWorld(plane, [x1 + off + 2, y1])],
        ],
        anchor: toWorld(plane, [x1 + off, (y0 + y1) / 2]),
      });
      continue;
    }

    if (sketch.profile === 'circle') {
      const cx = resolveDimNumber(sketch.center[0], params);
      const cy = resolveDimNumber(sketch.center[1], params);
      const r = resolveDimNumber(sketch.radius, params);
      if (![cx, cy, r].every(Number.isFinite) || r <= 0) continue;
      const dia = r * 2;
      const lead = r + Math.max(8, Math.min(18, r * 0.5));
      const rExpr = dimRawExpression(sketch.radius);
      const deps = dimParameterNames(sketch.radius);
      let editText = formatModelDimNumber(dia);
      let boundParameter: string | undefined;
      let expr: string | undefined;
      if (isDimLinear(sketch.radius) && (sketch.radius.offset ?? 0) === 0 && Math.abs((sketch.radius.scale ?? 1) - 0.5) < 1e-9) {
        editText = sketch.radius.parameter;
        boundParameter = sketch.radius.parameter;
        expr = sketch.radius.parameter;
      } else if (rExpr) {
        const halfMatch = /^\((.+)\)\s*(?:\/\s*2|\*\s*0\.5)$/.exec(rExpr.trim());
        editText = halfMatch ? halfMatch[1].trim() : `(${rExpr}) * 2`;
        expr = editText;
        boundParameter = singleParameterOfDim({ expr: editText }) ?? undefined;
      }
      callouts.push({
        id: `${skId}:circle:dia`,
        sketchIndex,
        key: 'circle:dia',
        label: 'Diameter',
        text: `Ø ${formatModelDimNumber(dia)}`,
        editText,
        ...(boundParameter ? { boundParameter } : {}),
        ...(expr ? { expr } : {}),
        ...(deps.length ? { dependsOn: deps } : {}),
        value: dia,
        kind: 'linear',
        supportsParameters: true,
        unit: 'mm',
        line: [toWorld(plane, [cx - r, cy]), toWorld(plane, [cx + lead, cy])],
        extensions: [],
        anchor: toWorld(plane, [cx + lead, cy]),
      });
      continue;
    }

    const slot = authoredSlot(sketch);
    if (slot) {
      const [ax, ay] = slot.a;
      const [bx, by] = slot.b;
      const dx = bx - ax, dy = by - ay;
      const len = Math.hypot(dx, dy);
      const w = slot.r * 2;
      const ux = len > 1e-6 ? dx / len : 1, uy = len > 1e-6 ? dy / len : 0;
      const nx = uy, ny = -ux;
      const off = slot.r + Math.max(8, Math.min(16, slot.r * 0.6));
      if (len > 1e-6) {
        const p0: [number, number] = [ax + nx * off, ay + ny * off];
        const p1: [number, number] = [bx + nx * off, by + ny * off];
        const lenExpr = slot.expressions?.length;
        const lenBound = lenExpr ? singleParameterOfDim({ expr: lenExpr }) ?? undefined : undefined;
        const lenDeps = lenExpr ? dimParameterNames({ expr: lenExpr }) : [];
        callouts.push({
          id: `${skId}:slot:length`,
          sketchIndex,
          key: 'slot:length',
          label: 'Slot length',
          text: formatModelDimNumber(len),
          editText: lenExpr ?? formatModelDimNumber(len),
          ...(lenBound ? { boundParameter: lenBound } : {}),
          ...(lenExpr ? { expr: lenExpr } : {}),
          ...(lenDeps.length ? { dependsOn: lenDeps } : {}),
          value: len,
          kind: 'linear',
          supportsParameters: false,
          unit: 'mm',
          line: [toWorld(plane, p0), toWorld(plane, p1)],
          extensions: [
            [toWorld(plane, slot.a), toWorld(plane, p0)],
            [toWorld(plane, slot.b), toWorld(plane, p1)],
          ],
          anchor: toWorld(plane, [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2]),
        });
      }
      const wa: [number, number] = [bx - nx * slot.r, by - ny * slot.r];
      const wb: [number, number] = [bx + nx * slot.r, by + ny * slot.r];
      const anchor2: [number, number] = [bx + ux * (slot.r + off * 0.7), by + uy * (slot.r + off * 0.7)];
      const widthExpr = slot.expressions?.width;
      const widthBound = widthExpr ? singleParameterOfDim({ expr: widthExpr }) ?? undefined : undefined;
      const widthDeps = widthExpr ? dimParameterNames({ expr: widthExpr }) : [];
      callouts.push({
        id: `${skId}:slot:width`,
        sketchIndex,
        key: 'slot:width',
        label: 'Slot width',
        text: formatModelDimNumber(w),
        editText: widthExpr ?? formatModelDimNumber(w),
        ...(widthBound ? { boundParameter: widthBound } : {}),
        ...(widthExpr ? { expr: widthExpr } : {}),
        ...(widthDeps.length ? { dependsOn: widthDeps } : {}),
        value: w,
        kind: 'linear',
        supportsParameters: false,
        unit: 'mm',
        line: [toWorld(plane, wa), toWorld(plane, wb)],
        extensions: [[toWorld(plane, slot.b), toWorld(plane, anchor2)]],
        anchor: toWorld(plane, anchor2),
      });
      continue;
    }

    if ((sketch.profile === 'loop' || sketch.profile === 'polygon') && sketch.outline) {
      const poly = outlinePolygon(sketch.outline);
      for (const dimKey of drivingDimensions(sketch.outline)) {
        const val = drivingValue(sketch.outline, dimKey) ?? dimensionValue(poly, dimKey);
        if (val === null || !Number.isFinite(val)) continue;
        const geom = outlineDimGeometry2D(poly, dimKey);
        if (!geom) continue;
        const isAngle = dimKey.startsWith('ang');
        const label = dimensionLabel(poly, dimKey);
        const rawExpr = sketch.outline.expressions?.[dimKey];
        const boundParameter = rawExpr ? singleParameterOfDim({ expr: rawExpr }) ?? undefined : undefined;
        const deps = rawExpr ? dimParameterNames({ expr: rawExpr }) : [];
        const text = dimKey.startsWith('rad')
          ? `R ${formatModelDimNumber(val)}`
          : dimKey.startsWith('cdia') || dimKey.startsWith('adia')
            ? `Ø ${formatModelDimNumber(val)}`
            : isAngle
              ? `${formatModelDimNumber(val)}°`
              : formatModelDimNumber(val);
        callouts.push({
          id: `${skId}:outline:${dimKey}`,
          sketchIndex,
          key: `outline:${dimKey}`,
          label,
          text,
          editText: rawExpr ?? formatModelDimNumber(val),
          ...(boundParameter ? { boundParameter } : {}),
          ...(rawExpr ? { expr: rawExpr } : {}),
          ...(deps.length ? { dependsOn: deps } : {}),
          value: val,
          kind: isAngle ? 'angle' : 'linear',
          allowSigned: allowsSignedValue(dimKey),
          supportsParameters: false,
          unit: isAngle ? '°' : 'mm',
          line: [toWorld(plane, geom.line[0]), toWorld(plane, geom.line[1])],
          extensions: geom.extensions.map(([a, b]) => [toWorld(plane, a), toWorld(plane, b)]),
          anchor: toWorld(plane, geom.anchor),
        });
      }
    }
  }

  return callouts;
}

function updateRectSketchAxis(
  sketch: Extract<SketchNode, { profile: 'rectangle' }>,
  axis: 0 | 1,
  parsed: ParsedModelDimInput,
  parameters: Readonly<Record<string, number>>,
): Extract<SketchNode, { profile: 'rectangle' }> {
  const min = [...sketch.min] as [Dim, Dim];
  const max = [...sketch.max] as [Dim, Dim];
  const v0 = resolveDimNumber(min[axis], parameters);
  const v1 = resolveDimNumber(max[axis], parameters);
  const centered = Number.isFinite(v0) && Number.isFinite(v1) && Math.abs(v0 + v1) < 1e-6;

  if (centered) {
    if (parsed.expr) {
      const single = singleParameterOfDim({ expr: parsed.expr });
      if (single) {
        min[axis] = { parameter: single, scale: -0.5 };
        max[axis] = { parameter: single, scale: 0.5 };
      } else {
        min[axis] = { expr: `-(${parsed.expr}) / 2` };
        max[axis] = { expr: `(${parsed.expr}) / 2` };
      }
    } else {
      min[axis] = -parsed.value / 2;
      max[axis] = parsed.value / 2;
    }
  } else if (min[axis] === 0) {
    max[axis] = parsed.expr ? dimFromExpression(parsed.expr) : parsed.value;
  } else {
    max[axis] = parsed.expr ? { expr: `${typeof min[axis] === 'number' ? min[axis] : v0} + (${parsed.expr})` } : v0 + parsed.value;
  }

  const next: Extract<SketchNode, { profile: 'rectangle' }> = { ...sketch, min, max };
  if (next.outline) {
    const shape = mainShape(resolveSketchDims(next, parameters));
    if (shape?.kind === 'polygon') next.outline = outlineOf(shape) ?? undefined;
  }
  return next;
}

function applySingleModelDimToSketch(
  sketch: SketchNode,
  dimKey: string,
  parsed: { value: number; expr?: string },
  parameters: Readonly<Record<string, number>>,
): { ok: true; sketch: SketchNode } | { ok: false; error: string } {
  const outlineKey = dimKey.startsWith('outline:') ? dimKey.slice('outline:'.length) : null;
  if (dimKey === 'rect:width' && sketch.profile === 'rectangle') {
    return { ok: true, sketch: updateRectSketchAxis(sketch, 0, { ok: true, ...parsed }, parameters) };
  }
  if (dimKey === 'rect:depth' && sketch.profile === 'rectangle') {
    return { ok: true, sketch: updateRectSketchAxis(sketch, 1, { ok: true, ...parsed }, parameters) };
  }
  if (dimKey === 'circle:dia' && sketch.profile === 'circle') {
    let radius: Dim = parsed.value / 2;
    if (parsed.expr) {
      const single = singleParameterOfDim({ expr: parsed.expr });
      radius = single ? { parameter: single, scale: 0.5 } : { expr: `(${parsed.expr}) / 2` };
    }
    return { ok: true, sketch: { ...sketch, radius } };
  }
  if (dimKey === 'slot:length') {
    const slot = authoredSlot(sketch);
    if (!slot || sketch.profile !== 'loop') return ERR_SLOT_NOT_EDITABLE;
    const dx = slot.b[0] - slot.a[0], dy = slot.b[1] - slot.a[1], d = Math.hypot(dx, dy);
    const ux = d > 1e-6 ? dx / d : 1, uy = d > 1e-6 ? dy / d : 0;
    const mx = (slot.a[0] + slot.b[0]) / 2, my = (slot.a[1] + slot.b[1]) / 2;
    const a: [number, number] = [mx - ux * parsed.value / 2, my - uy * parsed.value / 2];
    const b: [number, number] = [mx + ux * parsed.value / 2, my + uy * parsed.value / 2];
    const nextExprs = { ...(slot.expressions ?? {}) };
    if (parsed.expr) nextExprs.length = parsed.expr;
    else delete nextExprs.length;
    const hasExprs = !!(nextExprs.length || nextExprs.width);
    return {
      ok: true,
      sketch: { ...sketch, segments: slotSegments(a, b, slot.r), slot: { a, b, r: slot.r, ...(hasExprs ? { expressions: nextExprs } : {}) } },
    };
  }
  if (dimKey === 'slot:width') {
    const slot = authoredSlot(sketch);
    if (!slot || sketch.profile !== 'loop') return ERR_SLOT_NOT_EDITABLE;
    const r = parsed.value / 2;
    const nextExprs = { ...(slot.expressions ?? {}) };
    if (parsed.expr) nextExprs.width = parsed.expr;
    else delete nextExprs.width;
    const hasExprs = !!(nextExprs.length || nextExprs.width);
    return {
      ok: true,
      sketch: { ...sketch, segments: slotSegments(slot.a, slot.b, r), slot: { a: slot.a, b: slot.b, r, ...(hasExprs ? { expressions: nextExprs } : {}) } },
    };
  }
  if (outlineKey && (sketch.profile === 'loop' || sketch.profile === 'polygon') && sketch.outline) {
    let reopened: ReturnType<typeof sketchShapes>;
    try {
      reopened = sketchShapes(sketch, parameters);
    } catch {
      return ERR_REOPEN_OUTLINE;
    }
    const { shape, done } = reopened;
    if (!shape || shape.kind !== 'polygon') return ERR_RESOLVE_OUTLINE;
    const committed = commitDimension(shape, outlineKey, parsed.value);
    if (!committed.ok) return ERR_CONSTRAINT_REJECTED;
    const nextExprs = { ...(sketch.outline.expressions ?? {}) };
    if (parsed.expr) nextExprs[outlineKey] = parsed.expr;
    else delete nextExprs[outlineKey];
    const hasExprs = Object.keys(nextExprs).length > 0;
    const shapeWithExprs = hasExprs ? { ...committed.shape, expressions: nextExprs } : (() => { const s2 = { ...committed.shape }; delete s2.expressions; return s2; })();
    const prof = profileOf([shapeWithExprs, ...done]);
    if ('error' in prof) return { ok: false, error: prof.error };
    const nextSketch = replaceSketchProfile(sketch, rebindDims(sketch, prof.node, parameters).node);
    if (nextSketch.outline) {
      if (hasExprs) nextSketch.outline = { ...nextSketch.outline, expressions: nextExprs };
      else if (nextSketch.outline.expressions) {
        const cleaned = { ...nextSketch.outline };
        delete cleaned.expressions;
        nextSketch.outline = cleaned;
      }
    }
    return { ok: true, sketch: nextSketch };
  }
  return ERR_DIM_NOT_EDITABLE;
}

export type ApplyModelDimEditResult =
  | { ok: true; doc: StudioDoc; value: number }
  | { ok: false; error: string };

function calloutLabelForDimKey(sketch: SketchNode, dimKey: string): string {
  if (dimKey === 'rect:width') return 'Width';
  if (dimKey === 'rect:depth') return 'Depth';
  if (dimKey === 'circle:dia') return 'Diameter';
  if (dimKey === 'slot:length') return 'Slot length';
  if (dimKey === 'slot:width') return 'Slot width';
  if (dimKey.startsWith('outline:') && sketch.outline) {
    return dimensionLabel(outlinePolygon(sketch.outline), dimKey.slice('outline:'.length));
  }
  return 'Dimension';
}

/**
 * Validates, applies, and kernel-evaluates a direct 3D viewport sketch dimension edit.
 * Never mutates the input `doc`; callers commit `res.doc` once to create a single undo step.
 */
export function applyModelSketchDimensionEdit({
  doc,
  bodies,
  sketchIndex,
  dimKey,
  rawInput,
  extraParameters,
  promotions,
}: {
  doc: StudioDoc;
  bodies: readonly BodyResult[];
  sketchIndex: number;
  dimKey: string;
  rawInput: string;
  extraParameters?: Readonly<Record<string, number>>;
  promotions?: readonly StagedDimensionPromotion[];
}): ApplyModelDimEditResult {
  const sketch = doc.nodes[sketchIndex];
  if (!sketch || sketch.kind !== 'sketch') return ERR_TARGET_SKETCH_MISSING;
  const outlineKey = dimKey.startsWith('outline:') ? dimKey.slice('outline:'.length) : null;
  const kind: ModelDimValueKind = outlineKey?.startsWith('ang') ? 'angle' : 'linear';
  const allowSigned = outlineKey ? allowsSignedValue(outlineKey) : false;

  const supportsParameters = dimSupportsParameters(dimKey);
  const currentCallout = extractModelSketchDimensions(
    doc,
    bodies,
    { faces: [], edges: [], bodies: [], sketches: [sketchIndex] },
    null,
  ).find(
    d => d.sketchIndex === sketchIndex && d.key === dimKey,
  );
  const promoMap = new Map<string, StagedDimensionPromotion>();
  if (promotions) {
    for (const p of promotions) promoMap.set(p.symbol, p);
  }

  const evalDraft = evaluateInlineFieldInput({
    raw: rawInput,
    doc,
    unitKind: kind,
    targetParameterName: currentCallout?.boundParameter ?? null,
    extraParameters,
    stagedPromotions: promoMap,
    allowNegative: allowSigned,
  });

  if (evalDraft.parsed.kind === 'empty' || evalDraft.parsed.kind === 'error') {
    return { ok: false, error: evalDraft.parsed.error };
  }

  if (!supportsParameters) {
    const mergedParams = { ...(doc.parameters ?? {}), ...(extraParameters ?? {}) };
    const guardError = fixedNumericCalloutParameterRefusal(
      calloutLabelForDimKey(sketch, dimKey),
      evalDraft.parsed,
      mergedParams,
      evalDraft.usedPromotions,
    );
    if (guardError) return { ok: false, error: guardError };
  }

  const paramBatch: { name: string; value: number; expr: string | null }[] = [];
  for (const promo of evalDraft.usedPromotions) {
    paramBatch.push({ name: promo.symbol, value: promo.value, expr: null });
  }
  if (evalDraft.parsed.kind === 'assign') {
    paramBatch.push({
      name: evalDraft.parsed.name,
      value: evalDraft.parsed.value,
      expr: evalDraft.parsed.expr,
    });
  }

  let workingDoc = doc;
  if (paramBatch.length > 0) {
    try {
      workingDoc = applyInlineParameterBatch(doc, paramBatch);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Parameter update failed.' };
    }
  }

  const workingParams = workingDoc.parameters ?? {};
  let workingNodes = workingDoc.nodes;

  for (const promo of evalDraft.usedPromotions) {
    const payload = promo.payload as { sketchIndex?: number; key?: string } | undefined;
    if (!payload || typeof payload.sketchIndex !== 'number' || typeof payload.key !== 'string') continue;
    const pSketch = workingNodes[payload.sketchIndex];
    if (!pSketch || pSketch.kind !== 'sketch') continue;
    const bound = applySingleModelDimToSketch(pSketch, payload.key, { value: promo.value, expr: promo.symbol }, workingParams);
    if (!bound.ok) return bound;
    workingNodes = workingNodes.map((n, i) => (i === payload.sketchIndex ? bound.sketch : n));
  }

  const targetSketch = workingNodes[sketchIndex];
  if (!targetSketch || targetSketch.kind !== 'sketch') return ERR_TARGET_SKETCH_MISSING;
  const boundExpr = evalDraft.parsed.kind === 'assign'
    ? evalDraft.parsed.name
    : evalDraft.parsed.kind === 'expr'
      ? evalDraft.parsed.expr
      : undefined;
  const targetUpdate = applySingleModelDimToSketch(
    targetSketch,
    dimKey,
    { value: evalDraft.parsed.value, ...(boundExpr ? { expr: boundExpr } : {}) },
    workingParams,
  );
  if (!targetUpdate.ok) return targetUpdate;

  const editedNodes = dropStaleMade(
    workingNodes,
    workingNodes.map((n, i) => (i === sketchIndex ? targetUpdate.sketch : n)),
  );
  let candidateDoc: StudioDoc = { ...workingDoc, nodes: editedNodes };

  let evaluated = evaluateDoc(candidateDoc, 1);
  if (!evaluated.ok) {
    return { ok: false, error: evaluated.error.detail || evaluated.error.title || 'Model rebuild failed.' };
  }

  if (isRectangleFinishResize(doc, candidateDoc, sketchIndex)) {
    const proved = proveRectangleFinishResize(doc, candidateDoc, bodies, evaluated.bodies);
    if (proved) {
      candidateDoc = proved;
      evaluated = evaluateDoc(candidateDoc, 1);
      if (!evaluated.ok) {
        return { ok: false, error: evaluated.error.detail || evaluated.error.title || 'Model rebuild failed.' };
      }
    }
  }

  return { ok: true, doc: candidateDoc, value: evalDraft.parsed.value };
}

/** Bind promoted Click-to-Reference source dimensions (`d1`, `d2`, ...) onto `nodes` cleanly. */
export function applyPromotedModelDimsToNodes(
  nodes: readonly ModelNode[],
  promotions: readonly StagedDimensionPromotion[],
  parameters: Readonly<Record<string, number>>,
): ModelNode[] {
  let workingNodes = [...nodes];
  for (const promo of promotions) {
    const payload = promo.payload as { sketchIndex?: number; key?: string } | undefined;
    if (!payload || typeof payload.sketchIndex !== 'number' || typeof payload.key !== 'string') continue;
    const pSketch = workingNodes[payload.sketchIndex];
    if (!pSketch || pSketch.kind !== 'sketch') continue;
    const bound = applySingleModelDimToSketch(
      pSketch,
      payload.key,
      { value: promo.value, expr: promo.symbol },
      parameters,
    );
    if (bound.ok) {
      workingNodes = workingNodes.map((n, i) => (i === payload.sketchIndex ? bound.sketch : n));
    }
  }
  return workingNodes;
}
