export interface InkPoint2 {
  readonly x: number;
  readonly y: number;
  readonly t?: number;
}

export type InkPrimitiveKind = 'line' | 'arc' | 'circle' | 'rectangle';

export interface InkLinePrimitive {
  readonly id: string;
  readonly kind: 'line';
  readonly start: InkPoint2;
  readonly end: InkPoint2;
  readonly length: number;
  readonly fitError: number;
}

export interface InkCirclePrimitive {
  readonly id: string;
  readonly kind: 'circle';
  readonly center: InkPoint2;
  readonly radius: number;
  readonly fitError: number;
}

export interface InkArcPrimitive {
  readonly id: string;
  readonly kind: 'arc';
  readonly center: InkPoint2;
  readonly radius: number;
  readonly startAngleRad: number;
  readonly endAngleRad: number;
  readonly sweepRad: number;
  readonly fitError: number;
}

export interface InkRectanglePrimitive {
  readonly id: string;
  readonly kind: 'rectangle';
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly fitError: number;
}

export type InkPrimitive =
  | InkLinePrimitive
  | InkCirclePrimitive
  | InkArcPrimitive
  | InkRectanglePrimitive;

export type InferredConstraintKind =
  | 'horizontal'
  | 'vertical'
  | 'parallel'
  | 'perpendicular'
  | 'concentric'
  | 'equal-length'
  | 'equal-radius';

export interface InferredInkConstraint {
  readonly kind: InferredConstraintKind;
  readonly entityIds: readonly string[];
}

export interface InkBeautifierOptions {
  readonly angleSnapDeg?: number;
  readonly closeDistanceRatio?: number;
  readonly lineMaxErrorRatio?: number;
  readonly circleMaxErrorRatio?: number;
  readonly concentricTolerance?: number;
  readonly equalToleranceRatio?: number;
}

export interface BeautifiedSketchResult {
  readonly primitives: readonly InkPrimitive[];
  readonly constraints: readonly InferredInkConstraint[];
  readonly rejectedStrokeCount: number;
}

function sanitizeStroke(stroke: readonly InkPoint2[]): InkPoint2[] {
  const out: InkPoint2[] = [];
  for (const pt of stroke) {
    if (Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
      out.push({ x: pt.x, y: pt.y, t: pt.t });
    }
  }
  return out;
}

function dist(a: InkPoint2, b: InkPoint2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function strokeLength(pts: readonly InkPoint2[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
  return len;
}

function boundingBox(pts: readonly InkPoint2[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  diag: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, diag: Math.hypot(maxX - minX, maxY - minY) };
}

function lineFitError(pts: readonly InkPoint2[]): number {
  const a = pts[0];
  const b = pts[pts.length - 1];
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len = Math.hypot(abx, aby);
  if (len <= 1e-9) return Infinity;
  let maxErr = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const err = Math.abs(abx * (pts[i].y - a.y) - aby * (pts[i].x - a.x)) / len;
    if (err > maxErr) maxErr = err;
  }
  return maxErr;
}

function fitCircleKasa(pts: readonly InkPoint2[]): {
  center: InkPoint2;
  radius: number;
  rmse: number;
} | null {
  if (pts.length < 3) return null;
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= pts.length;
  my /= pts.length;

  let suu = 0;
  let suv = 0;
  let svv = 0;
  let suuu = 0;
  let svvv = 0;
  let suvv = 0;
  let svuu = 0;

  for (const p of pts) {
    const u = p.x - mx;
    const v = p.y - my;
    const uu = u * u;
    const vv = v * v;
    suu += uu;
    suv += u * v;
    svv += vv;
    suuu += uu * u;
    svvv += vv * v;
    suvv += u * vv;
    svuu += v * uu;
  }

  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-9) return null;

  const rhs1 = 0.5 * (suuu + suvv);
  const rhs2 = 0.5 * (svvv + svuu);
  const uc = (rhs1 * svv - rhs2 * suv) / det;
  const vc = (suu * rhs2 - suv * rhs1) / det;
  const cx = mx + uc;
  const cy = my + vc;

  let rSum = 0;
  for (const p of pts) rSum += Math.hypot(p.x - cx, p.y - cy);
  const radius = rSum / pts.length;
  if (!Number.isFinite(radius) || radius <= 1e-6) return null;

  let errSq = 0;
  for (const p of pts) {
    const d = Math.hypot(p.x - cx, p.y - cy) - radius;
    errSq += d * d;
  }
  return { center: { x: cx, y: cy }, radius, rmse: Math.sqrt(errSq / pts.length) };
}

function rectangleFitError(
  pts: readonly InkPoint2[],
  box: { minX: number; minY: number; maxX: number; maxY: number },
): number {
  let maxErr = 0;
  for (const p of pts) {
    const dLeft = Math.abs(p.x - box.minX);
    const dRight = Math.abs(p.x - box.maxX);
    const dBottom = Math.abs(p.y - box.minY);
    const dTop = Math.abs(p.y - box.maxY);
    const d = Math.min(dLeft, dRight, dBottom, dTop);
    if (d > maxErr) maxErr = d;
  }
  return maxErr;
}

function snapLineEndpoints(
  start: InkPoint2,
  end: InkPoint2,
  angleSnapDeg: number,
): { start: InkPoint2; end: InkPoint2; snapped?: 'horizontal' | 'vertical' } {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-9) return { start, end };

  const deg = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI;
  if (deg <= angleSnapDeg) {
    const midY = (start.y + end.y) * 0.5;
    return {
      start: { x: start.x, y: midY },
      end: { x: end.x, y: midY },
      snapped: 'horizontal',
    };
  }
  if (90 - deg <= angleSnapDeg) {
    const midX = (start.x + end.x) * 0.5;
    return {
      start: { x: midX, y: start.y },
      end: { x: midX, y: end.y },
      snapped: 'vertical',
    };
  }
  return { start, end };
}

export function recognizeInkStroke(
  id: string,
  rawStroke: readonly InkPoint2[],
  options: InkBeautifierOptions = {},
): InkPrimitive | null {
  const pts = sanitizeStroke(rawStroke);
  if (pts.length < 2) return null;

  const angleSnapDeg = options.angleSnapDeg ?? 8;
  const closeRatio = options.closeDistanceRatio ?? 0.2;
  const lineMaxErrorRatio = options.lineMaxErrorRatio ?? 0.08;
  const circleMaxErrorRatio = options.circleMaxErrorRatio ?? 0.1;

  const box = boundingBox(pts);
  if (box.diag <= 1e-6) return null;

  const totalLen = strokeLength(pts);
  const endGap = dist(pts[0], pts[pts.length - 1]);
  const isClosed = endGap <= box.diag * closeRatio && totalLen > box.diag * 1.2;

  if (isClosed) {
    const circle = fitCircleKasa(pts);
    const rectErr = rectangleFitError(pts, box);
    const boxW = box.maxX - box.minX;
    const boxH = box.maxY - box.minY;
    const isRectLike = boxW > 1e-6 && boxH > 1e-6 && rectErr <= box.diag * 0.08;
    const isCircleLike = circle !== null && circle.rmse <= circle.radius * circleMaxErrorRatio;

    if (isRectLike && (!isCircleLike || rectErr < (circle?.rmse ?? Infinity))) {
      return {
        id,
        kind: 'rectangle',
        minX: box.minX,
        minY: box.minY,
        maxX: box.maxX,
        maxY: box.maxY,
        fitError: rectErr,
      };
    }

    if (isCircleLike && circle) {
      return {
        id,
        kind: 'circle',
        center: circle.center,
        radius: circle.radius,
        fitError: circle.rmse,
      };
    }
  }

  const lineErr = lineFitError(pts);
  if (lineErr <= dist(pts[0], pts[pts.length - 1]) * lineMaxErrorRatio) {
    const snapped = snapLineEndpoints(pts[0], pts[pts.length - 1], angleSnapDeg);
    return {
      id,
      kind: 'line',
      start: snapped.start,
      end: snapped.end,
      length: dist(snapped.start, snapped.end),
      fitError: lineErr,
    };
  }

  const arcCircle = fitCircleKasa(pts);
  if (arcCircle && arcCircle.rmse <= arcCircle.radius * circleMaxErrorRatio) {
    const startAngleRad = Math.atan2(pts[0].y - arcCircle.center.y, pts[0].x - arcCircle.center.x);
    const endAngleRad = Math.atan2(
      pts[pts.length - 1].y - arcCircle.center.y,
      pts[pts.length - 1].x - arcCircle.center.x,
    );
    const sweepRad = totalLen / arcCircle.radius;
    if (sweepRad >= 0.25) {
      return {
        id,
        kind: 'arc',
        center: arcCircle.center,
        radius: arcCircle.radius,
        startAngleRad,
        endAngleRad,
        sweepRad,
        fitError: arcCircle.rmse,
      };
    }
  }

  const snapped = snapLineEndpoints(pts[0], pts[pts.length - 1], angleSnapDeg);
  return {
    id,
    kind: 'line',
    start: snapped.start,
    end: snapped.end,
    length: dist(snapped.start, snapped.end),
    fitError: lineErr,
  };
}

export function inferInkConstraints(
  primitives: readonly InkPrimitive[],
  options: InkBeautifierOptions = {},
): InferredInkConstraint[] {
  const angleSnapRad = ((options.angleSnapDeg ?? 8) * Math.PI) / 180;
  const concentricTol = options.concentricTolerance ?? 2.0;
  const equalTolRatio = options.equalToleranceRatio ?? 0.05;
  const constraints: InferredInkConstraint[] = [];

  const lines: InkLinePrimitive[] = [];
  const radials: Array<InkCirclePrimitive | InkArcPrimitive> = [];

  for (const p of primitives) {
    if (p.kind === 'line') {
      lines.push(p);
      const dx = Math.abs(p.end.x - p.start.x);
      const dy = Math.abs(p.end.y - p.start.y);
      const angle = Math.atan2(dy, dx);
      if (angle <= angleSnapRad) {
        constraints.push({ kind: 'horizontal', entityIds: [p.id] });
      } else if (Math.PI * 0.5 - angle <= angleSnapRad) {
        constraints.push({ kind: 'vertical', entityIds: [p.id] });
      }
    } else if (p.kind === 'circle' || p.kind === 'arc') {
      radials.push(p);
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const a = lines[i];
    const ax = a.end.x - a.start.x;
    const ay = a.end.y - a.start.y;
    for (let j = i + 1; j < lines.length; j++) {
      const b = lines[j];
      const bx = b.end.x - b.start.x;
      const by = b.end.y - b.start.y;
      const denom = a.length * b.length;
      if (denom > 1e-9) {
        const cosAngle = Math.abs((ax * bx + ay * by) / denom);
        const angle = Math.acos(Math.min(1, Math.max(0, cosAngle)));
        if (angle <= angleSnapRad) {
          constraints.push({ kind: 'parallel', entityIds: [a.id, b.id] });
        } else if (Math.abs(Math.PI * 0.5 - angle) <= angleSnapRad) {
          constraints.push({ kind: 'perpendicular', entityIds: [a.id, b.id] });
        }
      }
      const maxLen = Math.max(a.length, b.length);
      if (maxLen > 1e-9 && Math.abs(a.length - b.length) / maxLen <= equalTolRatio) {
        constraints.push({ kind: 'equal-length', entityIds: [a.id, b.id] });
      }
    }
  }

  for (let i = 0; i < radials.length; i++) {
    const a = radials[i];
    for (let j = i + 1; j < radials.length; j++) {
      const b = radials[j];
      if (dist(a.center, b.center) <= concentricTol) {
        constraints.push({ kind: 'concentric', entityIds: [a.id, b.id] });
      }
      const maxR = Math.max(a.radius, b.radius);
      if (maxR > 1e-9 && Math.abs(a.radius - b.radius) / maxR <= equalTolRatio) {
        constraints.push({ kind: 'equal-radius', entityIds: [a.id, b.id] });
      }
    }
  }

  return constraints;
}

export function beautifyInkStrokes(
  strokes: readonly { readonly id: string; readonly points: readonly InkPoint2[] }[],
  options: InkBeautifierOptions = {},
): BeautifiedSketchResult {
  if (!Array.isArray(strokes)) {
    throw new RangeError('beautifyInkStrokes: strokes must be an array');
  }
  const opts = options && typeof options === 'object' ? options : {};
  const primitives: InkPrimitive[] = [];
  let rejectedStrokeCount = 0;

  for (const stroke of strokes) {
    if (!stroke || typeof stroke !== 'object' || !Array.isArray(stroke.points)) {
      rejectedStrokeCount += 1;
      continue;
    }
    const primitive = recognizeInkStroke(stroke.id, stroke.points, opts);
    if (primitive) primitives.push(primitive);
    else rejectedStrokeCount += 1;
  }

  return {
    primitives,
    constraints: inferInkConstraints(primitives, opts),
    rejectedStrokeCount,
  };
}
