import {
  CadNumericPolicy,
  explodeTextContour,
  isCurvedArrangementError,
  type BrepCheckReport,
  type Curve,
  type ExplodeTextCurveMode,
  type ExplodeTextPoint,
  type ExplodedProfilePrimitive,
  type ExplodedTextContourOptions,
  type XY2,
} from '@barocss/cad';
import {
  KernelError,
  booleanCurveRegions,
  booleanPrismatic,
  brepFromPrismatic,
  checkBrep,
  prismaticFromProfile,
  segEnd,
  segStart,
  type Brep,
  type CurveRegion2,
  type CurveSegment2,
  type PrismaticSolid,
  type ProfileSegmentInput,
  type XY,
} from '@barocss/cad/plugin';

export interface ExplodeTextContoursOptions extends Omit<ExplodedTextContourOptions, 'origin' | 'scale' | 'angleDeg'> {
  readonly scale?: number;
  readonly origin?: XY2;
  readonly angleDeg?: number;
  readonly curveMode?: ExplodeTextCurveMode;
  readonly tolerance?: number;
}

export interface ExplodedTextComponent {
  readonly outer: readonly ExplodedProfilePrimitive[];
  readonly holes: readonly (readonly ExplodedProfilePrimitive[])[];
  readonly outerLoop: readonly ProfileSegmentInput[];
  readonly holeLoops: readonly (readonly ProfileSegmentInput[])[];
  readonly cubicCurves: readonly Curve[];
}

export interface ExplodedTextContoursResult {
  readonly components: readonly ExplodedTextComponent[];
  readonly cubicCurves: readonly Curve[];
  readonly bounds: { readonly min: readonly [number, number]; readonly max: readonly [number, number] };
}

export interface ExtrudeExplodedTextOptions {
  readonly height: number;
  readonly from?: number;
  readonly id?: string;
  readonly tag?: string;
}

export interface ExtrudedExplodedTextResult {
  readonly solid: PrismaticSolid;
  readonly brep: Brep;
  readonly check: BrepCheckReport;
}

function fail(code: string, detail: string): never {
  throw new KernelError(`[${code}] Explode text: ${detail}`);
}

const TAU = Math.PI * 2;
const MIN_SEG_LEN = 1e-4;

function primitiveToCurveSegment2(seg: ExplodedProfilePrimitive): CurveSegment2 {
  if (seg.kind === 'line') {
    return { kind: 'line', a: [seg.start[0], seg.start[1]], b: [seg.end[0], seg.end[1]] };
  }
  const a0 = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
  const sweep = 4 * Math.atan(seg.bulge);
  return { kind: 'arc', c: [seg.center[0], seg.center[1]], r: seg.radius, t0: a0, sweep };
}

function splitArcSegment(c: XY, r: number, t0: number, sweep: number, maxSweep: number): ExplodedProfilePrimitive[] {
  const count = Math.max(1, Math.ceil(Math.abs(sweep) / maxSweep));
  const step = sweep / count;
  const isFullCircle = Math.abs(Math.abs(sweep) - TAU) <= 1e-9;
  const out: ExplodedProfilePrimitive[] = [];
  const firstStart: [number, number] = [c[0] + r * Math.cos(t0), c[1] + r * Math.sin(t0)];
  let prev: [number, number] = firstStart;
  for (let i = 0; i < count; i++) {
    const endAngle = t0 + step * (i + 1);
    const end: [number, number] =
      isFullCircle && i === count - 1
        ? [firstStart[0], firstStart[1]]
        : [c[0] + r * Math.cos(endAngle), c[1] + r * Math.sin(endAngle)];
    const bulge = Math.tan(step * 0.25);
    out.push({
      kind: 'arc',
      start: prev,
      end,
      center: [c[0], c[1]],
      direction: step >= 0 ? 'ccw' : 'cw',
      radius: r,
      bulge,
    });
    prev = end;
  }
  return out;
}

function snapArcPrimitive(
  arc: Extract<ExplodedProfilePrimitive, { readonly kind: 'arc' }>,
  start: readonly [number, number],
  end: readonly [number, number],
): ExplodedProfilePrimitive {
  const r0 = Math.hypot(start[0] - arc.center[0], start[1] - arc.center[1]);
  const r1 = Math.hypot(end[0] - arc.center[0], end[1] - arc.center[1]);
  const tol = Math.max(1e-6, r0 * 1e-6);
  if (r0 < 0.01 || Math.abs(r0 - r1) > tol) {
    return { kind: 'line', start: [start[0], start[1]], end: [end[0], end[1]] };
  }
  const a0 = Math.atan2(start[1] - arc.center[1], start[0] - arc.center[0]);
  const a1 = Math.atan2(end[1] - arc.center[1], end[0] - arc.center[0]);
  let sweep = a1 - a0;
  if (arc.direction === 'ccw') {
    while (sweep <= 0) sweep += TAU;
    while (sweep > TAU) sweep -= TAU;
  } else {
    while (sweep >= 0) sweep -= TAU;
    while (sweep < -TAU) sweep += TAU;
  }
  const origSweep = 4 * Math.atan(arc.bulge);
  if (Math.abs(sweep - origSweep) > Math.PI && Math.abs(origSweep) < Math.PI) {
    return { kind: 'line', start: [start[0], start[1]], end: [end[0], end[1]] };
  }
  const radius = 0.5 * (r0 + r1);
  const bulge = Math.tan(sweep * 0.25);
  return {
    kind: 'arc',
    start: [start[0], start[1]],
    end: [end[0], end[1]],
    center: [arc.center[0], arc.center[1]],
    direction: arc.direction,
    radius,
    bulge,
  };
}

function assertFiniteXY(pt: readonly [number, number] | undefined, label: string): void {
  if (!Array.isArray(pt) || pt.length < 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
    fail('EXPLODE_TEXT_INPUT', `${label} must be a finite 2D point.`);
  }
}

export function ringToPrimitives(ring: readonly CurveSegment2[]): ExplodedProfilePrimitive[] {
  if (!Array.isArray(ring) || !ring.length) fail('EXPLODE_TEXT_TOPOLOGY', 'Arranged region ring is empty.');
  const raw: ExplodedProfilePrimitive[] = [];
  for (let i = 0; i < ring.length; i++) {
    const s = ring[i];
    if (!s || typeof s !== 'object') {
      fail('EXPLODE_TEXT_INPUT', `Ring segment[${i}] must be a valid CurveSegment2 object.`);
    }
    if (s.kind === 'line') {
      assertFiniteXY(s.a, `Ring segment[${i}].a`);
      assertFiniteXY(s.b, `Ring segment[${i}].b`);
      raw.push({ kind: 'line', start: [s.a[0], s.a[1]], end: [s.b[0], s.b[1]] });
    } else if (s.kind === 'arc') {
      assertFiniteXY(s.c, `Ring segment[${i}].c`);
      if (!Number.isFinite(s.r) || s.r <= 0) {
        fail('EXPLODE_TEXT_INPUT', `Ring arc segment[${i}].r must be a positive finite radius (got ${String(s.r)}).`);
      }
      if (!Number.isFinite(s.t0) || !Number.isFinite(s.sweep)) {
        fail('EXPLODE_TEXT_INPUT', `Ring arc segment[${i}] requires finite t0 and sweep angles.`);
      }
      let sweep = s.sweep;
      // Preserve full circles even with floating-point overshoot (e.g. 2*PI + 1e-12) (#3813)
      if (Math.abs(Math.abs(sweep) - TAU) <= 1e-6) {
        sweep = (sweep >= 0 ? 1 : -1) * TAU;
      } else if (Math.abs(sweep) > TAU) {
        sweep = sweep % TAU;
        if (Math.abs(sweep) <= 1e-6) {
          sweep = (s.sweep >= 0 ? 1 : -1) * TAU;
        }
      }
      if (Math.abs(sweep) <= 1e-6) continue;
      if (s.r < 0.01) {
        const start = segStart(s), end = segEnd(s);
        if (Math.hypot(end[0] - start[0], end[1] - start[1]) >= MIN_SEG_LEN) {
          raw.push({ kind: 'line', start: [start[0], start[1]], end: [end[0], end[1]] });
        }
        continue;
      }
      const subArcs = Math.abs(sweep) > Math.PI * 0.9 || ring.length === 1
        ? splitArcSegment(s.c, s.r, s.t0, sweep, Math.PI * 0.9)
        : splitArcSegment(s.c, s.r, s.t0, sweep, Math.PI * 2);
      for (let k = 0; k < subArcs.length; k++) raw.push(subArcs[k]);
    } else {
      const start = segStart(s), end = segEnd(s);
      assertFiniteXY(start, `Ring segment[${i}] start`);
      assertFiniteXY(end, `Ring segment[${i}] end`);
      raw.push({ kind: 'line', start: [start[0], start[1]], end: [end[0], end[1]] });
    }
  }
  // Ensure closed continuity & minimum segment length
  const out: ExplodedProfilePrimitive[] = [];
  let pendingStart: [number, number] | null = null;
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i];
    const start: [number, number] = pendingStart ?? (out.length ? out[out.length - 1].end : s.start);
    pendingStart = null;
    const len = Math.hypot(s.end[0] - start[0], s.end[1] - start[1]);
    if (len < MIN_SEG_LEN) {
      if (out.length && out[out.length - 1].kind === 'line') {
        out[out.length - 1] = { kind: 'line', start: out[out.length - 1].start, end: s.end };
        continue;
      }
      if (i + 1 < raw.length) {
        pendingStart = start;
        continue;
      }
    }
    if (s.kind === 'arc') {
      out.push(snapArcPrimitive(s, start, s.end));
    } else {
      out.push({ kind: 'line', start, end: s.end });
    }
  }
  if (out.length < 2) fail('EXPLODE_TEXT_TOPOLOGY', 'Arranged region ring has fewer than two segments.');
  const firstStart = out[0].start;
  const last = out[out.length - 1];
  const lastLen = Math.hypot(last.end[0] - last.start[0], last.end[1] - last.start[1]);
  const gap = Math.hypot(last.end[0] - firstStart[0], last.end[1] - firstStart[1]);
  if (lastLen < MIN_SEG_LEN && out.length >= 3 && last.kind === 'line') {
    out.pop();
    const prevLast = out[out.length - 1];
    out[out.length - 1] = prevLast.kind === 'line'
      ? { kind: 'line', start: prevLast.start, end: firstStart }
      : snapArcPrimitive(prevLast, prevLast.start, firstStart);
  } else if (gap > 0) {
    if (last.kind === 'line') {
      out[out.length - 1] = { kind: 'line', start: last.start, end: firstStart };
    } else {
      out[out.length - 1] = snapArcPrimitive(last, last.start, firstStart);
    }
  }
  return out;
}

function primitivesToProfileLoop(primitives: readonly ExplodedProfilePrimitive[]): ProfileSegmentInput[] {
  const out: ProfileSegmentInput[] = [];
  for (let i = 0; i < primitives.length; i++) {
    const p = primitives[i];
    if (p.kind === 'line') {
      out.push({ kind: 'line', start: [p.start[0], p.start[1]] });
    } else {
      out.push({
        kind: 'arc',
        start: [p.start[0], p.start[1]],
        center: [p.center[0], p.center[1]],
        direction: p.direction,
      });
    }
  }
  return out;
}

/**
 * Explode one set of contours (for a single glyph or compound stroke run) into exact cubic BSpline `Curve`s
 * and classified outer+hole profile components (`booleanCurveRegions(..., 'union')`) ready for Sketch/Extrude/Cut/DXF.
 */
export function explodeTextContours(
  contours: readonly (readonly ExplodeTextPoint[])[],
  options: ExplodeTextContoursOptions = {},
): ExplodedTextContoursResult {
  if (!Array.isArray(contours)) fail('EXPLODE_TEXT_INPUT', 'Glyph contours must be an array.');
  if (!contours.length) {
    return { components: [], cubicCurves: [], bounds: { min: [0, 0], max: [0, 0] } };
  }
  const tolerance = options.tolerance ?? 0.01;
  if (!Number.isFinite(tolerance) || tolerance < CadNumericPolicy.linearTolerance || tolerance > 1250) {
    fail('EXPLODE_TEXT_INPUT', 'Tolerance must be finite and at least 1e-7 mm.');
  }

  const cubicCurves: Curve[] = [];
  const rings: CurveSegment2[][] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let coordinateScale = 1;

  for (let c = 0; c < contours.length; c++) {
    const prefix = `${options.idPrefix ?? 'text'}_c${c}`;
    const contour = explodeTextContour(contours[c], { ...options, idPrefix: prefix });
    for (let k = 0; k < contour.cubicCurves.length; k++) cubicCurves.push(contour.cubicCurves[k]);
    const ring: CurveSegment2[] = [];
    for (let s = 0; s < contour.segments.length; s++) {
      const seg = contour.segments[s];
      minX = Math.min(minX, seg.start[0], seg.end[0]);
      minY = Math.min(minY, seg.start[1], seg.end[1]);
      maxX = Math.max(maxX, seg.start[0], seg.end[0]);
      maxY = Math.max(maxY, seg.start[1], seg.end[1]);
      coordinateScale = Math.max(
        coordinateScale,
        Math.abs(seg.start[0]),
        Math.abs(seg.start[1]),
        Math.abs(seg.end[0]),
        Math.abs(seg.end[1]),
      );
      ring.push(primitiveToCurveSegment2(seg));
    }
    rings.push(ring);
  }

  const arrTol = Math.max(CadNumericPolicy.linearTolerance, CadNumericPolicy.relativeLinearTolerance * coordinateScale);
  let regions: CurveRegion2[];
  try {
    regions = booleanCurveRegions(rings, [], 'union', arrTol, false);
  } catch (error) {
    if (isCurvedArrangementError(error)) {
      fail('EXPLODE_TEXT_TOPOLOGY', error.message);
    }
    throw error;
  }

  const components: ExplodedTextComponent[] = [];
  for (let r = 0; r < regions.length; r++) {
    const reg = regions[r];
    const outer = ringToPrimitives(reg.outer);
    const holes = reg.holes.map(h => ringToPrimitives(h));
    components.push({
      outer,
      holes,
      outerLoop: primitivesToProfileLoop(outer),
      holeLoops: holes.map(primitivesToProfileLoop),
      cubicCurves: r === 0 ? cubicCurves : [],
    });
  }

  return {
    components,
    cubicCurves,
    bounds: Number.isFinite(minX) ? { min: [minX, minY], max: [maxX, maxY] } : { min: [0, 0], max: [0, 0] },
  };
}

/**
 * Extrude exploded text components into a single watertight `strict: true` B-rep solid
 * preserving outer contours and inner counter holes.
 */
export function extrudeExplodedText(
  components: readonly ExplodedTextComponent[],
  options: ExtrudeExplodedTextOptions,
): ExtrudedExplodedTextResult {
  if (!Array.isArray(components) || !components.length) {
    fail('EXPLODE_TEXT_INPUT', 'At least one exploded component is required to extrude.');
  }
  if (!Number.isFinite(options.height) || options.height <= 0 || options.height > CadNumericPolicy.coordinateAbs) {
    fail('EXPLODE_TEXT_INPUT', 'Extrude height must be positive and within CAD bounds.');
  }
  const from = options.from ?? 0;
  if (
    !Number.isFinite(from)
    || Math.abs(from) > CadNumericPolicy.coordinateAbs
    || !Number.isFinite(from + options.height)
    || Math.abs(from + options.height) > CadNumericPolicy.coordinateAbs
  ) {
    fail('EXPLODE_TEXT_INPUT', 'Extrude from elevation and [from, from + height] span must be finite and within CAD bounds.');
  }
  const tagPrefix = options.tag ?? 'text';
  let solid: PrismaticSolid | null = null;
  for (let i = 0; i < components.length; i++) {
    const comp = components[i];
    const next = prismaticFromProfile({
      outer: comp.outerLoop,
      holes: comp.holeLoops,
      height: options.height,
      from: options.from,
      tag: `${tagPrefix}_${i}`,
    });
    solid = solid ? booleanPrismatic(solid, next, 'union') : next;
  }
  if (!solid) fail('EXPLODE_TEXT_GEOMETRY', 'No solid component produced.');
  const brep = brepFromPrismatic(solid, { id: options.id ?? 'exploded_text' });
  const check = checkBrep(brep, { strict: true });
  return { solid, brep, check };
}
