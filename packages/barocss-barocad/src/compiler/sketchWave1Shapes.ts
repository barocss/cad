import type { DocPlane, LoopSegment, ModelNode, SketchNode } from '@barocss/cad-model/doc';
import { offsetShapes, outlineSegments, type SketchShape } from '@barocss/cad-model/sketch';
import {
  assertAllowedKvKeys,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  parseKvArgs,
  parseStrictBool,
} from './parseHelpers.js';
import {
  buildEllipseSketchNode,
  buildPolygonSketchNode,
  buildRoundedPolygonFromPoints,
  buildSlotSketchNode,
  validateAndBuildRectSketch,
} from './sketchBuilders.js';
import type { CurveChainSketchHost } from './sketchCurveChain.js';
import type { SketchRecord } from './types.js';

const VALID_NGON_KEYS: ReadonlySet<string> = new Set([
  'sides', 'r', 'radius', 'd', 'flat', 'corner_r', 'cx', 'cy', 'rot',
]);
const VALID_RECT_ROT_KEYS: ReadonlySet<string> = new Set([
  'w', 'width', 'h', 'height', 'cx', 'cy', 'r', 'rot',
]);
const VALID_SLOT_ROT_KEYS: ReadonlySet<string> = new Set([
  'w', 'width', 'h', 'height', 'cx', 'cy', 'rot',
]);
const VALID_ELLIPSE_ROT_KEYS: ReadonlySet<string> = new Set([
  'rx', 'a', 'ry', 'b', 'cx', 'cy', 'rot',
]);
const VALID_CIRCLE_HOLE_KEYS: ReadonlySet<string> = new Set([
  'r', 'radius', 'd', 'cx', 'cy',
]);

export interface Wave1SketchHost extends CurveChainSketchHost {
  readonly indent: number;
  failed?: boolean;
  holeChain?: {
    readonly indent: number;
    readonly host: CurveChainSketchHost;
  };
}

function rotatePt2(
  x: number,
  y: number,
  cx: number,
  cy: number,
  cosR: number,
  sinR: number,
): [number, number] {
  const dx = x - cx;
  const dy = y - cy;
  return [cx + dx * cosR - dy * sinR, cy + dx * sinR + dy * cosR];
}

export function rotateLoopSegments2D(
  segments: readonly LoopSegment[],
  cx: number,
  cy: number,
  rotDeg: number,
): LoopSegment[] {
  const normDeg = ((rotDeg % 360) + 360) % 360;
  if (Math.abs(normDeg) <= 1e-9 || Math.abs(normDeg - 360) <= 1e-9) {
    return [...segments];
  }
  const rad = (rotDeg * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);
  const rotPt = (
    pt: readonly [
      number | { parameter: string } | { expr: string },
      number | { parameter: string } | { expr: string },
    ],
  ): [number, number] => rotatePt2(Number(pt[0]), Number(pt[1]), cx, cy, cosR, sinR);
  return segments.map((seg): LoopSegment => {
    if (seg.kind === 'line') {
      return {
        kind: 'line',
        start: rotPt(seg.start),
        ...(seg.end ? { end: rotPt(seg.end) } : {}),
      };
    }
    if (seg.kind === 'arc') {
      return {
        kind: 'arc',
        start: rotPt(seg.start),
        ...(seg.end ? { end: rotPt(seg.end) } : {}),
        center: rotPt(seg.center),
        direction: seg.direction,
      };
    }
    return {
      ...seg,
      start: rotPt(seg.start),
      controlPoints: seg.controlPoints.map((cp) => rotPt(cp)),
    };
  });
}

export function shiftLoopSegments2D(
  segments: readonly LoopSegment[],
  dx: number,
  dy: number,
): LoopSegment[] {
  return segments.map((seg): LoopSegment => {
    if (seg.kind === 'line') {
      return {
        kind: 'line',
        start: [Number(seg.start[0]) + dx, Number(seg.start[1]) + dy],
        ...(seg.end ? { end: [Number(seg.end[0]) + dx, Number(seg.end[1]) + dy] as [number, number] } : {}),
      };
    }
    if (seg.kind === 'arc') {
      return {
        kind: 'arc',
        start: [Number(seg.start[0]) + dx, Number(seg.start[1]) + dy],
        ...(seg.end ? { end: [Number(seg.end[0]) + dx, Number(seg.end[1]) + dy] as [number, number] } : {}),
        center: [Number(seg.center[0]) + dx, Number(seg.center[1]) + dy],
        direction: seg.direction,
      };
    }
    return {
      ...seg,
      start: [Number(seg.start[0]) + dx, Number(seg.start[1]) + dy],
      controlPoints: seg.controlPoints.map(([x, y]) => [Number(x) + dx, Number(y) + dy] as [number, number]),
    };
  });
}

export function parseFiniteRotDeg(raw: string | undefined, env: Readonly<Record<string, number>>, label: string): number {
  if (raw === undefined) return 0;
  const rot = evalAngleExpr(raw, env, label);
  if (!Number.isFinite(rot)) {
    throw new Error(`${label} must be a finite angle in degrees, got "${raw}"`);
  }
  return rot;
}

export function parsePositiveRadiusFromKv(
  kv: Readonly<Record<string, string>>,
  env: Readonly<Record<string, number>>,
  label: string,
): number {
  const rRaw = kv.r ?? kv.radius;
  const dRaw = kv.d;
  if (rRaw !== undefined && dRaw !== undefined) {
    throw new Error(`${label}: specify either r= or d=, not both`);
  }
  if (rRaw === undefined && dRaw === undefined) {
    throw new Error(`${label} requires positive r=<mm> or d=<mm>`);
  }
  const r = rRaw !== undefined
    ? evalLengthExpr(rRaw, env, `${label} r`)
    : evalLengthExpr(dRaw!, env, `${label} d`) / 2;
  if (!Number.isFinite(r) || r <= 0) {
    throw new Error(`${label} requires positive finite ${rRaw !== undefined ? 'r' : 'd'}`);
  }
  return r;
}

export function buildRectSketchRecord(
  rest: string,
  env: Readonly<Record<string, number>>,
  activeSketch: Wave1SketchHost,
): SketchRecord {
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_RECT_ROT_KEYS, 'rect');
  const wRaw = kv.w ?? kv.width;
  const hRaw = kv.h ?? kv.height;
  if (wRaw === undefined || hRaw === undefined) throw new Error('rect requires w=<mm> and h=<mm>');
  const w = evalLengthExpr(wRaw, env, 'rect w');
  const h = evalLengthExpr(hRaw, env, 'rect h');
  const r = kv.r !== undefined ? evalLengthExpr(kv.r, env, 'rect r') : 0;
  const cx = kv.cx ? evalLengthExpr(kv.cx, env, 'rect cx') : 0;
  const cy = kv.cy ? evalLengthExpr(kv.cy, env, 'rect cy') : 0;
  const rot = parseFiniteRotDeg(kv.rot, env, 'rect rot');
  const built = validateAndBuildRectSketch(w, h, r, cx, cy, activeSketch.plane);
  const normDeg = ((rot % 360) + 360) % 360;
  const isRotated = normDeg > 1e-9 && Math.abs(normDeg - 360) > 1e-9;
  if (!isRotated) {
    return {
      planeName: activeSketch.planeName,
      origin: activeSketch.origin,
      rot: activeSketch.rot,
      tilt: activeSketch.tilt,
      plane: activeSketch.plane,
      ...built,
    };
  }
  const rad = (rot * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);
  if (r === 0) {
    const hx = w / 2;
    const hy = h / 2;
    const pts: [number, number][] = [
      rotatePt2(cx - hx, cy - hy, cx, cy, cosR, sinR),
      rotatePt2(cx + hx, cy - hy, cx, cy, cosR, sinR),
      rotatePt2(cx + hx, cy + hy, cx, cy, cosR, sinR),
      rotatePt2(cx - hx, cy + hy, cx, cy, cosR, sinR),
    ];
    return {
      planeName: activeSketch.planeName,
      origin: activeSketch.origin,
      rot: activeSketch.rot,
      tilt: activeSketch.tilt,
      plane: activeSketch.plane,
      profileNode: { kind: 'sketch', profile: 'polygon', points: pts, plane: activeSketch.plane },
    };
  }
  const baseNode = built.profileNode as Extract<SketchNode, { profile: 'loop' }>;
  return {
    planeName: activeSketch.planeName,
    origin: activeSketch.origin,
    rot: activeSketch.rot,
    tilt: activeSketch.tilt,
    plane: activeSketch.plane,
    profileNode: {
      kind: 'sketch',
      profile: 'loop',
      segments: rotateLoopSegments2D(baseNode.segments, cx, cy, rot),
      plane: activeSketch.plane,
    },
  };
}

export function buildSlotSketchRecord(
  rest: string,
  env: Readonly<Record<string, number>>,
  activeSketch: Wave1SketchHost,
): SketchRecord {
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_SLOT_ROT_KEYS, 'slot');
  const wRaw = kv.w ?? kv.width;
  const hRaw = kv.h ?? kv.height;
  if (wRaw === undefined || hRaw === undefined) throw new Error('slot requires w=<mm> and h=<mm>');
  const w = evalLengthExpr(wRaw, env, 'slot w');
  const h = evalLengthExpr(hRaw, env, 'slot h');
  const cx = kv.cx ? evalLengthExpr(kv.cx, env, 'slot cx') : 0;
  const cy = kv.cy ? evalLengthExpr(kv.cy, env, 'slot cy') : 0;
  const rot = parseFiniteRotDeg(kv.rot, env, 'slot rot');
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    throw new Error('slot requires positive w and h');
  }
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
    throw new Error('slot cx and cy must be finite numbers');
  }
  const baseNode = buildSlotSketchNode(w, h, cx, cy, activeSketch.plane);
  const normDeg = ((rot % 360) + 360) % 360;
  const isRotated = normDeg > 1e-9 && Math.abs(normDeg - 360) > 1e-9;
  if (!isRotated || baseNode.profile !== 'loop') {
    return {
      planeName: activeSketch.planeName,
      origin: activeSketch.origin,
      rot: activeSketch.rot,
      tilt: activeSketch.tilt,
      plane: activeSketch.plane,
      analyticSpec: { kind: 'slot', w, h, cx, cy },
      profileNode: baseNode,
    };
  }
  const rad = (rot * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);
  const rotatedSlot = baseNode.slot
    ? {
        ...baseNode.slot,
        a: rotatePt2(baseNode.slot.a[0], baseNode.slot.a[1], cx, cy, cosR, sinR),
        b: rotatePt2(baseNode.slot.b[0], baseNode.slot.b[1], cx, cy, cosR, sinR),
      }
    : undefined;
  return {
    planeName: activeSketch.planeName,
    origin: activeSketch.origin,
    rot: activeSketch.rot,
    tilt: activeSketch.tilt,
    plane: activeSketch.plane,
    profileNode: {
      kind: 'sketch',
      profile: 'loop',
      segments: rotateLoopSegments2D(baseNode.segments, cx, cy, rot),
      ...(rotatedSlot ? { slot: rotatedSlot } : {}),
      plane: activeSketch.plane,
    },
  };
}

export function buildEllipseSketchRecord(
  rest: string,
  env: Readonly<Record<string, number>>,
  activeSketch: Wave1SketchHost,
): SketchRecord {
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_ELLIPSE_ROT_KEYS, 'ellipse');
  const rxRaw = kv.rx ?? kv.a;
  const ryRaw = kv.ry ?? kv.b;
  if (rxRaw === undefined || ryRaw === undefined) throw new Error('ellipse requires rx=<mm> and ry=<mm>');
  const rx = evalLengthExpr(rxRaw, env, 'ellipse rx');
  const ry = evalLengthExpr(ryRaw, env, 'ellipse ry');
  const cx = kv.cx ? evalLengthExpr(kv.cx, env, 'ellipse cx') : 0;
  const cy = kv.cy ? evalLengthExpr(kv.cy, env, 'ellipse cy') : 0;
  const rot = parseFiniteRotDeg(kv.rot, env, 'ellipse rot');
  if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx <= 0 || ry <= 0) {
    throw new Error('ellipse requires positive rx and ry');
  }
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
    throw new Error('ellipse cx and cy must be finite numbers');
  }
  const baseNode = buildEllipseSketchNode(rx, ry, cx, cy, activeSketch.plane) as Extract<SketchNode, { profile: 'loop' }>;
  const normDeg = ((rot % 360) + 360) % 360;
  const isRotated = normDeg > 1e-9 && Math.abs(normDeg - 360) > 1e-9;
  return {
    planeName: activeSketch.planeName,
    origin: activeSketch.origin,
    rot: activeSketch.rot,
    tilt: activeSketch.tilt,
    plane: activeSketch.plane,
    ...(!isRotated ? { analyticSpec: { kind: 'ellipse' as const, rx, ry, cx, cy } } : {}),
    profileNode: isRotated
      ? {
          kind: 'sketch',
          profile: 'loop',
          segments: rotateLoopSegments2D(baseNode.segments, cx, cy, rot),
          plane: activeSketch.plane,
        }
      : baseNode,
  };
}

function buildNgonPoints(
  sides: number,
  r: number,
  flat: boolean,
  cx: number,
  cy: number,
  rotDeg: number,
): [number, number][] {
  const circumR = flat ? r / Math.cos(Math.PI / sides) : r;
  const startAngle = (rotDeg * Math.PI) / 180 + (flat ? Math.PI / sides : 0);
  const pts: [number, number][] = [];
  for (let i = 0; i < sides; i++) {
    const a = startAngle + (i * 2 * Math.PI) / sides;
    pts.push([cx + circumR * Math.cos(a), cy + circumR * Math.sin(a)]);
  }
  return pts;
}

export function buildNgonSketchNode(
  rest: string,
  env: Readonly<Record<string, number>>,
  plane: DocPlane,
  extraCenter: readonly [number, number] = [0, 0],
  extraRotDeg = 0,
): Extract<ModelNode, { kind: 'sketch' }> {
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_NGON_KEYS, 'ngon');
  if (kv.sides === undefined) throw new Error('ngon requires sides=<3..64>');
  const sidesVal = evalScalarExpr(kv.sides, env, 'ngon sides');
  const sides = Math.round(sidesVal);
  if (!Number.isFinite(sidesVal) || Math.abs(sidesVal - sides) > 1e-6 || sides < 3 || sides > 64) {
    throw new Error(`ngon sides must be an integer in 3..64, got "${kv.sides}"`);
  }
  const r = parsePositiveRadiusFromKv(kv, env, 'ngon');
  const flat = parseStrictBool(kv.flat, 'flat', false);
  const cx = (kv.cx ? evalLengthExpr(kv.cx, env, 'ngon cx') : 0) + extraCenter[0];
  const cy = (kv.cy ? evalLengthExpr(kv.cy, env, 'ngon cy') : 0) + extraCenter[1];
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
    throw new Error('ngon cx and cy must be finite numbers');
  }
  const rotDeg = parseFiniteRotDeg(kv.rot, env, 'ngon rot') + extraRotDeg;
  const pts = buildNgonPoints(sides, r, flat, cx, cy, rotDeg);
  if (kv.corner_r === undefined) {
    return { kind: 'sketch', profile: 'polygon', points: pts, plane };
  }
  const cornerR = evalLengthExpr(kv.corner_r, env, 'ngon corner_r');
  if (!Number.isFinite(cornerR) || cornerR <= 0) {
    throw new Error(`ngon corner_r must be a positive finite number, got "${kv.corner_r}"`);
  }
  const inradius = flat ? r : r * Math.cos(Math.PI / sides);
  if (cornerR >= inradius - 1e-4) {
    throw new Error(`ngon corner_r (${cornerR} mm) must be < inradius (${inradius.toFixed(4)} mm)`);
  }
  return buildRoundedPolygonFromPoints(pts, cornerR, plane);
}

export function sketchNodeToClosedLoopSegments(node: Extract<ModelNode, { kind: 'sketch' }>): LoopSegment[] {
  if (node.profile === 'circle') {
    const cx = Number(node.center[0]);
    const cy = Number(node.center[1]);
    const r = Number(node.radius);
    return [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }];
  }
  if (node.profile === 'rectangle') {
    const x0 = Number(node.min[0]);
    const y0 = Number(node.min[1]);
    const x1 = Number(node.max[0]);
    const y1 = Number(node.max[1]);
    return [
      { kind: 'line', start: [x0, y0], end: [x1, y0] },
      { kind: 'line', start: [x1, y0], end: [x1, y1] },
      { kind: 'line', start: [x1, y1], end: [x0, y1] },
      { kind: 'line', start: [x0, y1], end: [x0, y0] },
    ];
  }
  if (node.profile === 'polygon') {
    const pts = node.points.map(([x, y]) => [Number(x), Number(y)] as [number, number]);
    return pts.map((start, i) => ({ kind: 'line', start, end: pts[(i + 1) % pts.length] }));
  }
  if (node.profile === 'loop') {
    return node.segments.map((s) => ({ ...s }));
  }
  throw new Error(`Cannot convert sketch profile "${node.profile}" to a hole loop`);
}

function sketchNodeToOffsettableShape(node: Extract<ModelNode, { kind: 'sketch' }>): SketchShape {
  if (node.profile === 'circle') {
    return { kind: 'circle', c: [Number(node.center[0]), Number(node.center[1])], r: Number(node.radius) };
  }
  if (node.profile === 'rectangle') {
    return {
      kind: 'rectangle',
      a: [Number(node.min[0]), Number(node.min[1])],
      b: [Number(node.max[0]), Number(node.max[1])],
    };
  }
  if (node.profile === 'polygon') {
    if (node.closed === false) throw new Error('offset requires a closed sketch profile');
    return { kind: 'polygon', points: node.points.map(([x, y]) => [Number(x), Number(y)]), closed: true };
  }
  if (node.profile === 'loop') {
    if (node.closed === false) throw new Error('offset requires a closed sketch profile');
    if (node.slot) return { kind: 'slot', a: [...node.slot.a], b: [...node.slot.b], r: node.slot.r };
    const segs = node.segments;
    if (segs.length === 1 && segs[0].kind === 'arc') {
      const a = segs[0];
      const cx = Number(a.center[0]);
      const cy = Number(a.center[1]);
      return { kind: 'circle', c: [cx, cy], r: Math.hypot(Number(a.start[0]) - cx, Number(a.start[1]) - cy) };
    }
    const points: [number, number][] = [];
    const bulges: number[] = [];
    const beziers: ({ cp1: [number, number]; cp2: [number, number] } | null)[] = [];
    let hasBulge = false;
    let hasBezier = false;
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const nextSeg = segs[(i + 1) % segs.length];
      const sx = Number(seg.start[0]);
      const sy = Number(seg.start[1]);
      points.push([sx, sy]);
      if (seg.kind === 'line') {
        bulges.push(0);
        beziers.push(null);
      } else if (seg.kind === 'arc') {
        const endPt = seg.end ?? nextSeg.start;
        const cx = Number(seg.center[0]);
        const cy = Number(seg.center[1]);
        const a0 = Math.atan2(sy - cy, sx - cx);
        const a1 = Math.atan2(Number(endPt[1]) - cy, Number(endPt[0]) - cx);
        const twoPi = Math.PI * 2;
        const sweep = seg.direction === 'cw'
          ? -(((a0 - a1) % twoPi + twoPi) % twoPi)
          : (((a1 - a0) % twoPi + twoPi) % twoPi);
        bulges.push(Math.tan(sweep / 4));
        beziers.push(null);
        hasBulge = true;
      } else if (
        seg.degree === 3 &&
        seg.controlPoints.length === 4 &&
        (!seg.weights || seg.weights.every((w) => Math.abs(w - 1) <= 1e-5))
      ) {
        bulges.push(0);
        beziers.push({
          cp1: [Number(seg.controlPoints[1][0]), Number(seg.controlPoints[1][1])],
          cp2: [Number(seg.controlPoints[2][0]), Number(seg.controlPoints[2][1])],
        });
        hasBezier = true;
      } else {
        throw new Error('offset supports rect, circle, slot, ngon, polygon, and line/arc/cubic-bezier loops (not rational NURBS ellipses or equation_curve)');
      }
    }
    return { kind: 'polygon', points, closed: true, ...(hasBulge ? { bulges } : {}), ...(hasBezier ? { beziers } : {}) };
  }
  throw new Error('offset supports rect, circle, slot, ngon, polygon, and line/arc/cubic-bezier loops');
}

export function shapeToSketchNode(shape: SketchShape, plane: DocPlane): Extract<ModelNode, { kind: 'sketch' }> {
  if (shape.kind === 'circle') {
    return { kind: 'sketch', profile: 'circle', center: [shape.c[0], shape.c[1]], radius: shape.r, plane };
  }
  if (shape.kind === 'rectangle') {
    const x0 = Math.min(shape.a[0], shape.b[0]);
    const y0 = Math.min(shape.a[1], shape.b[1]);
    const x1 = Math.max(shape.a[0], shape.b[0]);
    const y1 = Math.max(shape.a[1], shape.b[1]);
    return { kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1], plane };
  }
  if (shape.kind === 'slot') {
    const dx = shape.b[0] - shape.a[0];
    const dy = shape.b[1] - shape.a[1];
    const len = Math.hypot(dx, dy);
    const cx = (shape.a[0] + shape.b[0]) / 2;
    const cy = (shape.a[1] + shape.b[1]) / 2;
    const base = buildSlotSketchNode(len + 2 * shape.r, 2 * shape.r, cx, cy, plane);
    if (base.profile !== 'loop') return base;
    const rotDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
    const segs = rotateLoopSegments2D(base.segments, cx, cy, rotDeg);
    return { kind: 'sketch', profile: 'loop', segments: segs, slot: { a: [...shape.a], b: [...shape.b], r: shape.r }, plane };
  }
  if (shape.kind === 'polygon') {
    const hasCurves = (shape.bulges ?? []).some((b) => Math.abs(b) > 1e-9) || (shape.beziers ?? []).some(Boolean);
    if (!hasCurves) {
      return { kind: 'sketch', profile: 'polygon', points: shape.points.map(([x, y]) => [x, y]), plane };
    }
    const rawSegs = outlineSegments(shape.points, shape.bulges, shape.beziers);
    const segs: LoopSegment[] = rawSegs.map((seg, i) => {
      const next = rawSegs[(i + 1) % rawSegs.length];
      if (seg.kind === 'line') return { kind: 'line', start: [...seg.start] as [number, number], end: [...next.start] as [number, number] };
      if (seg.kind === 'arc') return { kind: 'arc', start: [...seg.start] as [number, number], end: [...next.start] as [number, number], center: [...seg.center] as [number, number], direction: seg.direction };
      return seg;
    });
    return { kind: 'sketch', profile: 'loop', segments: segs, plane };
  }
  throw new Error(`Unsupported offset result shape "${shape.kind}"`);
}

export function buildOffsetShape(
  profileNode: Extract<ModelNode, { kind: 'sketch' }>,
  d: number,
  joinRaw: string | undefined,
  label: string,
): SketchShape {
  if (!Number.isFinite(d) || Math.abs(d) <= 1e-9) {
    throw new Error(`${label} requires a non-zero finite distance d=<mm>`);
  }
  const join = joinRaw !== undefined ? joinRaw.replace(/^["']|["']$/g, '').trim().toLowerCase() : 'miter';
  if (join !== 'miter' && join !== 'round' && join !== 'bevel') {
    throw new Error(`Invalid ${label} join "${joinRaw}" (expected round | miter | bevel)`);
  }
  const shape = sketchNodeToOffsettableShape(profileNode);
  const res = offsetShapes(shape, { distance: d, cornerStyle: join });
  if (!res.ok) throw new Error(`${label} failed: ${res.error}`);
  return res.shapes[0];
}

export function buildHoleLoopFromShape(
  shapeKind: string,
  shapeRest: string,
  env: Readonly<Record<string, number>>,
  plane: DocPlane,
  extraCenter: readonly [number, number] = [0, 0],
  extraRotDeg = 0,
): LoopSegment[] {
  const kind = shapeKind.toLowerCase();
  if (kind === 'circle') {
    const kv = parseKvArgs(shapeRest);
    assertAllowedKvKeys(kv, VALID_CIRCLE_HOLE_KEYS, 'hole circle');
    const r = parsePositiveRadiusFromKv(kv, env, 'hole circle');
    const cx = (kv.cx ? evalLengthExpr(kv.cx, env, 'hole circle cx') : 0) + extraCenter[0];
    const cy = (kv.cy ? evalLengthExpr(kv.cy, env, 'hole circle cy') : 0) + extraCenter[1];
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) throw new Error('hole circle cx and cy must be finite numbers');
    return [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }];
  }
  if (kind === 'rect') {
    const kv = parseKvArgs(shapeRest);
    assertAllowedKvKeys(kv, VALID_RECT_ROT_KEYS, 'hole rect');
    const wRaw = kv.w ?? kv.width;
    const hRaw = kv.h ?? kv.height;
    if (wRaw === undefined || hRaw === undefined) throw new Error('hole rect requires w=<mm> and h=<mm>');
    const w = evalLengthExpr(wRaw, env, 'hole rect w');
    const h = evalLengthExpr(hRaw, env, 'hole rect h');
    const r = kv.r !== undefined ? evalLengthExpr(kv.r, env, 'hole rect r') : 0;
    const cx = (kv.cx ? evalLengthExpr(kv.cx, env, 'hole rect cx') : 0) + extraCenter[0];
    const cy = (kv.cy ? evalLengthExpr(kv.cy, env, 'hole rect cy') : 0) + extraCenter[1];
    const rot = parseFiniteRotDeg(kv.rot, env, 'hole rect rot') + extraRotDeg;
    const built = validateAndBuildRectSketch(w, h, r, cx, cy, plane);
    return rotateLoopSegments2D(sketchNodeToClosedLoopSegments(built.profileNode), cx, cy, rot);
  }
  if (kind === 'slot') {
    const kv = parseKvArgs(shapeRest);
    assertAllowedKvKeys(kv, VALID_SLOT_ROT_KEYS, 'hole slot');
    const wRaw = kv.w ?? kv.width;
    const hRaw = kv.h ?? kv.height;
    if (wRaw === undefined || hRaw === undefined) throw new Error('hole slot requires w=<mm> and h=<mm>');
    const w = evalLengthExpr(wRaw, env, 'hole slot w');
    const h = evalLengthExpr(hRaw, env, 'hole slot h');
    const cx = (kv.cx ? evalLengthExpr(kv.cx, env, 'hole slot cx') : 0) + extraCenter[0];
    const cy = (kv.cy ? evalLengthExpr(kv.cy, env, 'hole slot cy') : 0) + extraCenter[1];
    const rot = parseFiniteRotDeg(kv.rot, env, 'hole slot rot') + extraRotDeg;
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) throw new Error('hole slot requires positive w and h');
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) throw new Error('hole slot cx and cy must be finite numbers');
    return rotateLoopSegments2D(sketchNodeToClosedLoopSegments(buildSlotSketchNode(w, h, cx, cy, plane)), cx, cy, rot);
  }
  if (kind === 'ellipse') {
    const kv = parseKvArgs(shapeRest);
    assertAllowedKvKeys(kv, VALID_ELLIPSE_ROT_KEYS, 'hole ellipse');
    const rxRaw = kv.rx ?? kv.a;
    const ryRaw = kv.ry ?? kv.b;
    if (rxRaw === undefined || ryRaw === undefined) throw new Error('hole ellipse requires rx=<mm> and ry=<mm>');
    const rx = evalLengthExpr(rxRaw, env, 'hole ellipse rx');
    const ry = evalLengthExpr(ryRaw, env, 'hole ellipse ry');
    const cx = (kv.cx ? evalLengthExpr(kv.cx, env, 'hole ellipse cx') : 0) + extraCenter[0];
    const cy = (kv.cy ? evalLengthExpr(kv.cy, env, 'hole ellipse cy') : 0) + extraCenter[1];
    const rot = parseFiniteRotDeg(kv.rot, env, 'hole ellipse rot') + extraRotDeg;
    if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx <= 0 || ry <= 0) throw new Error('hole ellipse requires positive rx and ry');
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) throw new Error('hole ellipse cx and cy must be finite numbers');
    return rotateLoopSegments2D(sketchNodeToClosedLoopSegments(buildEllipseSketchNode(rx, ry, cx, cy, plane)), cx, cy, rot);
  }
  if (kind === 'ngon') {
    return sketchNodeToClosedLoopSegments(buildNgonSketchNode(shapeRest, env, plane, extraCenter, extraRotDeg));
  }
  if (kind === 'polygon') {
    let segs = sketchNodeToClosedLoopSegments(buildPolygonSketchNode(shapeRest, env, plane));
    if (extraCenter[0] !== 0 || extraCenter[1] !== 0) segs = shiftLoopSegments2D(segs, extraCenter[0], extraCenter[1]);
    if (Math.abs(extraRotDeg) > 1e-9) segs = rotateLoopSegments2D(segs, extraCenter[0], extraCenter[1], extraRotDeg);
    return segs;
  }
  throw new Error(
    `Unknown hole shape "${shapeKind}" (expected circle | rect | slot | ellipse | ngon | polygon | offset)`,
  );
}

function sampleLoopBBoxAndCircle(segs: readonly LoopSegment[]): {
  minX: number; minY: number; maxX: number; maxY: number;
  circle?: { cx: number; cy: number; r: number };
} {
  if (segs.length === 1 && segs[0].kind === 'arc') {
    const cx = Number(segs[0].center[0]);
    const cy = Number(segs[0].center[1]);
    const r = Math.hypot(Number(segs[0].start[0]) - cx, Number(segs[0].start[1]) - cy);
    return { minX: cx - r, minY: cy - r, maxX: cx + r, maxY: cy + r, circle: { cx, cy, r } };
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const addPt = (x: number, y: number) => {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  };
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const next = segs[(i + 1) % segs.length];
    const sx = Number(s.start[0]), sy = Number(s.start[1]);
    addPt(sx, sy);
    if (s.kind === 'arc') {
      const endPt = s.end ?? next.start;
      const ex = Number(endPt[0]), ey = Number(endPt[1]);
      const cx = Number(s.center[0]), cy = Number(s.center[1]);
      const r = Math.hypot(sx - cx, sy - cy);
      const a0 = Math.atan2(sy - cy, sx - cx);
      const a1 = Math.atan2(ey - cy, ex - cx);
      const twoPi = Math.PI * 2;
      const sweep = s.direction === 'cw'
        ? -(((a0 - a1) % twoPi + twoPi) % twoPi)
        : (((a1 - a0) % twoPi + twoPi) % twoPi);
      for (let k = 1; k <= 7; k++) {
        const a = a0 + (sweep * k) / 8;
        addPt(cx + r * Math.cos(a), cy + r * Math.sin(a));
      }
    } else if (s.kind === 'nurbs') {
      for (const cp of s.controlPoints) addPt(Number(cp[0]), Number(cp[1]));
    }
  }
  return { minX, minY, maxX, maxY };
}

export function validateNewHolesAgainstSketch(
  outerNode: Extract<ModelNode, { kind: 'sketch' }>,
  existingHoles: readonly (readonly LoopSegment[])[],
  newHoles: readonly (readonly LoopSegment[])[],
): void {
  if (outerNode.profile === 'equation-curve' || outerNode.profile === 'curve' || outerNode.profile === 'band' || outerNode.profile === 'text') {
    return;
  }
  const outerInfo = sampleLoopBBoxAndCircle(sketchNodeToClosedLoopSegments(outerNode));
  const allPrev = existingHoles.map(sampleLoopBBoxAndCircle);
  for (const hLoop of newHoles) {
    const hInfo = sampleLoopBBoxAndCircle(hLoop);
    if (outerInfo.circle && hInfo.circle) {
      const d = Math.hypot(hInfo.circle.cx - outerInfo.circle.cx, hInfo.circle.cy - outerInfo.circle.cy);
      if (d + hInfo.circle.r >= outerInfo.circle.r - 1e-5) {
        throw new Error('hole must lie strictly inside the outer profile (not touch or cross outer circle)');
      }
    } else if (
      hInfo.minX <= outerInfo.minX + 1e-6 ||
      hInfo.maxX >= outerInfo.maxX - 1e-6 ||
      hInfo.minY <= outerInfo.minY + 1e-6 ||
      hInfo.maxY >= outerInfo.maxY - 1e-6
    ) {
      throw new Error('hole must lie strictly inside the outer profile bounds');
    }
    if (hInfo.circle) {
      for (const prev of allPrev) {
        if (!prev.circle) continue;
        const d = Math.hypot(hInfo.circle.cx - prev.circle.cx, hInfo.circle.cy - prev.circle.cy);
        if (d <= hInfo.circle.r + prev.circle.r + 1e-5 && d >= Math.abs(hInfo.circle.r - prev.circle.r) - 1e-5) {
          throw new Error('hole boundaries must not touch or cross each other');
        }
      }
    }
    allPrev.push(hInfo);
  }
}
