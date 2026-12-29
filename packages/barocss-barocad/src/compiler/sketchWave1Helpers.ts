import type { EquationCurveCloseMode, EquationCurveRangeUnit, LoopSegment } from '@barocss/cad-model/doc';
import {
  equationCurveTo3D,
  evaluateEquationCurveShape,
  type EquationCurveShapeFields,
} from '@barocss/cad-model/sketch';
import {
  assertAllowedKvKeys,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  parseKvArgs,
  parseStrictBool,
  parseVec2,
  projectSketchPointTo3D,
  splitTopLevelCommas,
} from './parseHelpers.js';
import { buildFilletedOpenPathLoopNode } from './sketchBuilders.js';
import { applyCurveChainCommand, flushCurveChainSketch } from './sketchCurveChain.js';
import {
  buildHoleLoopFromShape,
  buildNgonSketchNode,
  buildOffsetShape,
  parsePositiveRadiusFromKv,
  shapeToSketchNode,
  sketchNodeToClosedLoopSegments,
  validateNewHolesAgainstSketch,
  type Wave1SketchHost,
} from './sketchWave1Shapes.js';
import type { SketchRecord } from './types.js';

export {
  buildEllipseSketchRecord,
  buildRectSketchRecord,
  buildSlotSketchRecord,
  type Wave1SketchHost,
} from './sketchWave1Shapes.js';

export const MAX_SKETCH_HOLES = 512;

const VALID_OFFSET_KEYS: ReadonlySet<string> = new Set(['d', 'distance', 'join']);
const VALID_MIRROR_KEYS: ReadonlySet<string> = new Set(['axis', 'at']);
const VALID_CIRC_HOLE_PAT_KEYS: ReadonlySet<string> = new Set([
  'count', 'r', 'radius', 'd', 'start', 'span', 'cx', 'cy', 'align',
]);
const VALID_LIN_HOLE_PAT_KEYS: ReadonlySet<string> = new Set([
  'count', 'step', 'cx', 'cy',
]);
const VALID_EQUATION_CURVE_KEYS: ReadonlySet<string> = new Set([
  'x', 'y', 't', 'unit', 'close', 'samples',
]);
const VALID_PARAMETRIC_UNITS: ReadonlySet<EquationCurveRangeUnit> = new Set([
  'mm', 'cm', 'm', 'in', 'ft', 'deg', 'rad',
]);
const VALID_EXPLICIT_UNITS: ReadonlySet<EquationCurveRangeUnit> = new Set([
  'mm', 'cm', 'm', 'in', 'ft',
]);
const VALID_CLOSE_MODES: ReadonlySet<EquationCurveCloseMode> = new Set([
  'none', 'chord', 'x-axis', 'y-axis',
]);
const EQUATION_MATH_BUILTINS: ReadonlySet<string> = new Set([
  'PI', 'E', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2',
  'sqrt', 'abs', 'exp', 'log', 'ln', 'pow', 'min', 'max', 'floor',
  'ceil', 'round', 'sign', 'sinh', 'cosh', 'tanh', 'rad', 'deg',
]);

function splitHolePatternArgs(rest: string): {
  readonly patternRaw: string;
  readonly shapeKind: string;
  readonly shapeRaw: string;
} {
  let paren = 0;
  let bracket = 0;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (quote !== null) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') { paren++; continue; }
    if (ch === ')') { paren = Math.max(0, paren - 1); continue; }
    if (ch === '[') { bracket++; continue; }
    if (ch === ']') { bracket = Math.max(0, bracket - 1); continue; }
    if (paren === 0 && bracket === 0 && (i === 0 || /\s/.test(rest[i - 1]))) {
      const sub = rest.slice(i);
      const m = sub.match(/^(circle|rect|slot|ellipse|ngon|polygon)(?=\s|$)/i);
      if (m && !sub.slice(m[1].length).trimStart().startsWith('=')) {
        return {
          patternRaw: rest.slice(0, i).trim(),
          shapeKind: m[1].toLowerCase(),
          shapeRaw: sub.slice(m[1].length).trim(),
        };
      }
    }
  }
  throw new Error(
    'hole_pattern requires a hole shape (circle | rect | slot | ellipse | ngon | polygon) after pattern options',
  );
}

function ensureClosedOuterSketch(
  activeSketch: Wave1SketchHost,
  sketches: Map<string, SketchRecord>,
  failedSketches: Set<string>,
  errors: string[],
  opName: string,
): SketchRecord {
  if (activeSketch.curveChain) {
    const c = activeSketch.curveChain;
    const endsMeet = c.segments.length > 0 && Math.hypot(c.cursor[0] - c.start[0], c.cursor[1] - c.start[1]) <= 1e-5;
    if (!c.closed && !endsMeet) {
      throw new Error(`Close the curve chain with "close" (or "mirror") before applying "${opName}"`);
    }
    flushCurveChainSketch(activeSketch, sketches, failedSketches, errors);
  }
  const sk = sketches.get(activeSketch.id);
  if (!sk) {
    throw new Error(`${opName} requires an outer sketch profile first (e.g. rect, circle, slot, ngon, polygon, or closed curve chain)`);
  }
  if (
    sk.isPath ||
    (sk.profileNode.profile === 'polygon' && sk.profileNode.closed === false) ||
    (sk.profileNode.profile === 'loop' && sk.profileNode.closed === false)
  ) {
    throw new Error(`${opName} requires a closed outer sketch profile (cannot apply to an open path/curve)`);
  }
  return sk;
}

function appendHolesToSketch(sk: SketchRecord, newHoles: readonly LoopSegment[][]): void {
  const existing = sk.profileNode.holes ?? [];
  if (existing.length + newHoles.length > MAX_SKETCH_HOLES) {
    throw new Error(
      `Sketch exceeded maximum limit of ${MAX_SKETCH_HOLES} holes (${existing.length + newHoles.length})`,
    );
  }
  validateNewHolesAgainstSketch(sk.profileNode, existing, newHoles);
  sk.profileNode = { ...sk.profileNode, holes: [...existing, ...newHoles] };
  sk.analyticSpec = undefined;
}

function reflectPt2(p: readonly [number, number], axis: 'x' | 'y', at: number): [number, number] {
  return axis === 'y' ? [2 * at - p[0], p[1]] : [p[0], 2 * at - p[1]];
}

function reverseAndMirrorSegment(
  seg: LoopSegment,
  segEnd: readonly [number, number],
  axis: 'x' | 'y',
  at: number,
): LoopSegment {
  const mStart = reflectPt2(segEnd, axis, at);
  const mEnd = reflectPt2([Number(seg.start[0]), Number(seg.start[1])], axis, at);
  if (seg.kind === 'line') return { kind: 'line', start: mStart, end: mEnd };
  if (seg.kind === 'arc') {
    // Reflection flips handedness AND reversing end->start flips handedness again, preserving arc.direction.
    return {
      kind: 'arc',
      start: mStart,
      end: mEnd,
      center: reflectPt2([Number(seg.center[0]), Number(seg.center[1])], axis, at),
      direction: seg.direction,
    };
  }
  const revCps = [...seg.controlPoints].reverse().map(([x, y]) => reflectPt2([Number(x), Number(y)], axis, at));
  const revWeights = seg.weights ? [...seg.weights].reverse() : undefined;
  const kMin = seg.knots[0] ?? 0;
  const kMax = seg.knots[seg.knots.length - 1] ?? 1;
  const revKnots = [...seg.knots].reverse().map((k) => kMin + kMax - k);
  return {
    kind: 'nurbs',
    start: mStart,
    degree: seg.degree,
    knots: revKnots,
    controlPoints: revCps,
    ...(revWeights ? { weights: revWeights } : {}),
  };
}

function sampleSegmentAxisSignedDists(
  seg: LoopSegment,
  segEnd: readonly [number, number],
  axis: 'x' | 'y',
  at: number,
  out: number[],
): void {
  const signed = (p: readonly [number, number]) => (axis === 'y' ? p[0] - at : p[1] - at);
  const sx = Number(seg.start[0]);
  const sy = Number(seg.start[1]);
  out.push(signed([sx, sy]), signed(segEnd));
  if (seg.kind === 'arc') {
    const cx = Number(seg.center[0]);
    const cy = Number(seg.center[1]);
    const r = Math.hypot(sx - cx, sy - cy);
    const a0 = Math.atan2(sy - cy, sx - cx);
    const a1 = Math.atan2(segEnd[1] - cy, segEnd[0] - cx);
    const twoPi = Math.PI * 2;
    const sweep = seg.direction === 'cw'
      ? -(((a0 - a1) % twoPi + twoPi) % twoPi)
      : (((a1 - a0) % twoPi + twoPi) % twoPi);
    for (const frac of [0.25, 0.5, 0.75]) {
      const a = a0 + sweep * frac;
      out.push(signed([cx + r * Math.cos(a), cy + r * Math.sin(a)]));
    }
  } else if (seg.kind === 'nurbs' && seg.degree === 3 && seg.controlPoints.length === 4) {
    const [p0, p1, p2, p3] = seg.controlPoints.map(([x, y]) => [Number(x), Number(y)] as [number, number]);
    for (const t of [0.25, 0.5, 0.75]) {
      const u = 1 - t;
      const bx = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0];
      const by = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1];
      out.push(signed([bx, by]));
    }
  }
}

function mirrorOpenChainToClosedLoop(
  segments: readonly LoopSegment[],
  startPt: readonly [number, number],
  endPt: readonly [number, number],
  axis: 'x' | 'y',
  at: number,
): LoopSegment[] {
  if (segments.length === 0) throw new Error('mirror requires at least one open segment before mirroring');
  const signedDists: number[] = [];
  const segEnds: [number, number][] = [];
  for (let i = 0; i < segments.length; i++) {
    const nextEnd: [number, number] = i < segments.length - 1
      ? [Number(segments[i + 1].start[0]), Number(segments[i + 1].start[1])]
      : [endPt[0], endPt[1]];
    segEnds.push(nextEnd);
    sampleSegmentAxisSignedDists(segments[i], nextEnd, axis, at, signedDists);
  }
  let minD = Infinity;
  let maxD = -Infinity;
  for (const d of signedDists) {
    if (d < minD) minD = d;
    if (d > maxD) maxD = d;
  }
  if (Math.max(Math.abs(minD), Math.abs(maxD)) <= 1e-5) {
    throw new Error(`mirror axis=${axis}: profile lies entirely on the mirror axis (zero enclosed area)`);
  }
  if (minD < -1e-4 && maxD > 1e-4) {
    const axisLabel = axis === 'y' ? `x=${at}` : `y=${at}`;
    throw new Error(`mirror axis=${axis}: open profile crosses mirror axis ${axisLabel}; keep all points on one side`);
  }
  const out: LoopSegment[] = segments.map((seg, i) => {
    const e = segEnds[i];
    if (seg.kind === 'line') return { kind: 'line', start: [Number(seg.start[0]), Number(seg.start[1])], end: e };
    if (seg.kind === 'arc') {
      return {
        kind: 'arc',
        start: [Number(seg.start[0]), Number(seg.start[1])],
        end: e,
        center: [Number(seg.center[0]), Number(seg.center[1])],
        direction: seg.direction,
      };
    }
    return { ...seg };
  });
  const mEnd = reflectPt2(endPt, axis, at);
  if (Math.hypot(mEnd[0] - endPt[0], mEnd[1] - endPt[1]) > 1e-5) {
    out.push({ kind: 'line', start: [endPt[0], endPt[1]], end: mEnd });
  }
  for (let i = segments.length - 1; i >= 0; i--) {
    out.push(reverseAndMirrorSegment(segments[i], segEnds[i], axis, at));
  }
  const mStart = reflectPt2(startPt, axis, at);
  if (Math.hypot(mStart[0] - startPt[0], mStart[1] - startPt[1]) > 1e-5) {
    out.push({ kind: 'line', start: mStart, end: [startPt[0], startPt[1]] });
  }
  return out;
}

function unquoteStrict(raw: string | undefined, label: string): string {
  if (raw === undefined) throw new Error(`${label} is required`);
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    const inner = t.slice(1, -1).trim();
    if (!inner) throw new Error(`${label} cannot be empty`);
    return inner;
  }
  throw new Error(`${label} must be a quoted formula string (e.g. "20*cos(t)"), got "${raw}"`);
}

function substituteLetVarsInFormula(
  expr: string,
  variable: 't' | 'x',
  env: Readonly<Record<string, number>>,
  paramEnv: Readonly<Record<string, number>>,
): string {
  return expr.replace(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g, (match, ident: string) => {
    if (ident === variable || EQUATION_MATH_BUILTINS.has(ident) || Object.hasOwn(paramEnv, ident)) return match;
    if (Object.hasOwn(env, ident) && Number.isFinite(env[ident])) return `(${env[ident]})`;
    return match;
  });
}

function parseEquationRange(
  raw: string,
  env: Readonly<Record<string, number>>,
  isExplicit: boolean,
  label: string,
): [number, number] {
  const t = raw.trim();
  if (!t.startsWith('[') || !t.endsWith(']')) {
    throw new Error(`${label} must be a 2-element range [min, max], got "${raw}"`);
  }
  const parts = splitTopLevelCommas(t.slice(1, -1));
  if (parts.length !== 2) throw new Error(`${label} must have exactly 2 bounds [min, max], got "${raw}"`);
  const lo = isExplicit ? evalLengthExpr(parts[0], env, `${label}[0]`) : evalScalarExpr(parts[0], env, `${label}[0]`);
  const hi = isExplicit ? evalLengthExpr(parts[1], env, `${label}[1]`) : evalScalarExpr(parts[1], env, `${label}[1]`);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) throw new Error(`${label} bounds must be finite numbers`);
  if (!(hi > lo)) throw new Error(`${label} upper bound (${hi}) must be greater than lower bound (${lo})`);
  return [lo, hi];
}

function buildEquationCurveSketchRecord(
  rest: string,
  env: Readonly<Record<string, number>>,
  paramEnv: Readonly<Record<string, number>>,
  activeSketch: Wave1SketchHost,
): SketchRecord {
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_EQUATION_CURVE_KEYS, 'equation_curve');
  const hasT = kv.t !== undefined;
  const xIsRange = kv.x !== undefined && kv.x.trim().startsWith('[');
  if (hasT && xIsRange) {
    throw new Error('equation_curve: specify parametric (x="..." y="..." t=[t0,t1]) OR explicit (y="..." x=[x0,x1]), not both');
  }
  if (!hasT && !xIsRange) {
    throw new Error('equation_curve requires t=[t0, t1] (parametric) or x=[x0, x1] (explicit)');
  }
  const mode: 'parametric' | 'explicit' = hasT ? 'parametric' : 'explicit';
  const variable: 't' | 'x' = mode === 'parametric' ? 't' : 'x';
  const yExpr = substituteLetVarsInFormula(unquoteStrict(kv.y, 'equation_curve y'), variable, env, paramEnv);
  const xExpr = mode === 'parametric'
    ? substituteLetVarsInFormula(unquoteStrict(kv.x, 'equation_curve x'), variable, env, paramEnv)
    : undefined;

  let rangeUnit: EquationCurveRangeUnit | undefined;
  if (kv.unit !== undefined) {
    const u = kv.unit.replace(/^["']|["']$/g, '').trim().toLowerCase() as EquationCurveRangeUnit;
    const allowed = mode === 'parametric' ? VALID_PARAMETRIC_UNITS : VALID_EXPLICIT_UNITS;
    if (!allowed.has(u)) {
      const list = mode === 'parametric' ? 'rad | deg | mm | cm | m | in | ft' : 'mm | cm | m | in | ft';
      throw new Error(`Invalid equation_curve unit "${kv.unit}" for ${mode} mode (expected ${list})`);
    }
    rangeUnit = u;
  }

  let close: EquationCurveCloseMode | undefined;
  if (kv.close !== undefined) {
    const c = kv.close.replace(/^["']|["']$/g, '').trim().toLowerCase() as EquationCurveCloseMode;
    if (!VALID_CLOSE_MODES.has(c)) {
      throw new Error(`Invalid equation_curve close "${kv.close}" (expected none | chord | x-axis | y-axis)`);
    }
    close = c;
  }

  let samples: number | undefined;
  if (kv.samples !== undefined) {
    const sVal = evalScalarExpr(kv.samples, env, 'equation_curve samples');
    const sInt = Math.round(sVal);
    if (!Number.isFinite(sVal) || Math.abs(sVal - sInt) > 1e-6 || sInt < 4 || sInt > 64) {
      throw new Error(`equation_curve samples must be an integer in 4..64, got "${kv.samples}"`);
    }
    samples = sInt;
  }

  const [lo, hi] = mode === 'parametric'
    ? parseEquationRange(kv.t!, env, false, 'equation_curve t')
    : parseEquationRange(kv.x!, env, true, 'equation_curve x');

  const input: EquationCurveShapeFields = {
    mode,
    ...(mode === 'parametric' ? { xExpr, tMin: lo, tMax: hi } : { xMin: lo, xMax: hi }),
    yExpr,
    ...(rangeUnit !== undefined ? { rangeUnit } : {}),
    ...(samples !== undefined ? { samples } : {}),
    ...(close !== undefined ? { close } : {}),
  };

  const ev = evaluateEquationCurveShape(input, paramEnv);
  if (!ev.ok) throw new Error(`equation_curve failed: ${ev.error}`);

  if (ev.result.closedProfile) {
    return {
      planeName: activeSketch.planeName,
      origin: activeSketch.origin,
      rot: activeSketch.rot,
      tilt: activeSketch.tilt,
      plane: activeSketch.plane,
      profileNode: {
        kind: 'sketch',
        profile: 'equation-curve',
        mode,
        ...(mode === 'parametric' ? { xExpr, tMin: lo, tMax: hi } : { xMin: lo, xMax: hi }),
        yExpr,
        ...(rangeUnit !== undefined ? { rangeUnit } : {}),
        ...(samples !== undefined ? { samples } : {}),
        ...(close !== undefined ? { close } : {}),
        plane: activeSketch.plane,
      },
    };
  }

  const curve3 = equationCurveTo3D(activeSketch.plane, input, paramEnv);
  const sweepPath = {
    degree: curve3.degree,
    knots: [...curve3.knots],
    controlPoints: curve3.controlPoints.map((p) => [p[0], p[1], p[2]] as [number, number, number]),
    weights: [...curve3.weights],
  };
  return {
    planeName: activeSketch.planeName,
    origin: activeSketch.origin,
    rot: activeSketch.rot,
    tilt: activeSketch.tilt,
    plane: activeSketch.plane,
    profileNode: { kind: 'sketch', profile: 'curve', curves: [sweepPath], closed: false, plane: activeSketch.plane },
    isPath: true,
    pathPoints3D: ev.result.sampledPoints.map((p) => projectSketchPointTo3D(p, activeSketch.plane)),
    pathSmooth: true,
    splineSweepPath: sweepPath,
  };
}

export function flushPendingHoleChain(
  activeSketch: Wave1SketchHost | null,
  sketches: Map<string, SketchRecord>,
  failedSketches: Set<string>,
  errors: string[],
): void {
  if (!activeSketch?.holeChain) return;
  const hc = activeSketch.holeChain;
  activeSketch.holeChain = undefined;
  if (failedSketches.has(activeSketch.id)) return;
  const chain = hc.host.curveChain;
  if (!chain || chain.segments.length === 0) {
    failedSketches.add(activeSketch.id);
    errors.push(`Sketch "${activeSketch.id}" hole curve chain requires at least one segment after move`);
    return;
  }
  const endsMeet = Math.hypot(chain.cursor[0] - chain.start[0], chain.cursor[1] - chain.start[1]) <= 1e-5;
  if (!chain.closed && !endsMeet) {
    failedSketches.add(activeSketch.id);
    errors.push(`Sketch "${activeSketch.id}" hole curve chain must be closed with "close"`);
    return;
  }
  const sk = sketches.get(activeSketch.id);
  if (sk) appendHolesToSketch(sk, [chain.segments]);
}

export function tryHandleWave1SketchStatement(
  text: string,
  indent: number,
  env: Readonly<Record<string, number>>,
  paramEnv: Readonly<Record<string, number>>,
  activeSketch: Wave1SketchHost,
  sketches: Map<string, SketchRecord>,
  failedSketches: Set<string>,
  errors: string[],
): boolean {
  if (activeSketch.holeChain) {
    if (indent > activeSketch.holeChain.indent) {
      applyCurveChainCommand(text, env, activeSketch.holeChain.host, new Map());
      return true;
    }
    flushPendingHoleChain(activeSketch, sketches, failedSketches, errors);
  }

  if (/^ngon\b/i.test(text)) {
    if (activeSketch.curveChain) throw new Error('Cannot mix ngon with curve chain commands');
    const profileNode = buildNgonSketchNode(text.replace(/^ngon\b/i, ''), env, activeSketch.plane);
    sketches.set(activeSketch.id, {
      planeName: activeSketch.planeName,
      origin: activeSketch.origin,
      rot: activeSketch.rot,
      tilt: activeSketch.tilt,
      plane: activeSketch.plane,
      profileNode,
    });
    return true;
  }

  if (/^equation_curve\b/i.test(text)) {
    if (activeSketch.curveChain) throw new Error('Cannot mix equation_curve with curve chain commands');
    const rec = buildEquationCurveSketchRecord(text.replace(/^equation_curve\b/i, ''), env, paramEnv, activeSketch);
    sketches.set(activeSketch.id, rec);
    return true;
  }

  if (/^offset\b/i.test(text)) {
    const sk = ensureClosedOuterSketch(activeSketch, sketches, failedSketches, errors, 'offset');
    const kv = parseKvArgs(text.replace(/^offset\b/i, ''));
    assertAllowedKvKeys(kv, VALID_OFFSET_KEYS, 'offset');
    const dRaw = kv.d ?? kv.distance;
    if (dRaw === undefined) throw new Error('offset requires d=<mm>');
    const offsetShape = buildOffsetShape(sk.profileNode, evalLengthExpr(dRaw, env, 'offset d'), kv.join, 'offset');
    const existingHoles = sk.profileNode.holes;
    const newNode = shapeToSketchNode(offsetShape, activeSketch.plane);
    sk.profileNode = existingHoles?.length ? { ...newNode, holes: existingHoles } : newNode;
    sk.analyticSpec = undefined;
    return true;
  }

  if (/^mirror\b/i.test(text)) {
    const kv = parseKvArgs(text.replace(/^mirror\b/i, ''));
    assertAllowedKvKeys(kv, VALID_MIRROR_KEYS, 'mirror');
    const axisRaw = kv.axis?.replace(/^["']|["']$/g, '').trim().toLowerCase();
    if (axisRaw !== 'x' && axisRaw !== 'y') {
      throw new Error(`mirror requires axis=x or axis=y, got "${kv.axis ?? ''}"`);
    }
    const at = kv.at !== undefined ? evalLengthExpr(kv.at, env, 'mirror at') : 0;
    if (!Number.isFinite(at)) throw new Error(`mirror at must be a finite length, got "${kv.at}"`);

    let openSegs: LoopSegment[];
    let startPt: [number, number];
    let endPt: [number, number];
    if (activeSketch.curveChain) {
      const chain = activeSketch.curveChain;
      if (chain.closed) throw new Error('mirror requires an open curve chain (omit "close" before "mirror")');
      openSegs = chain.segments;
      startPt = chain.start;
      endPt = chain.cursor;
      activeSketch.curveChain = undefined;
    } else {
      const existing = sketches.get(activeSketch.id);
      if (!existing || !existing.isPath) {
        throw new Error('mirror inside sketch requires an open curve chain (move/line/arc/bezier), open path, or open spline first');
      }
      if (existing.profileNode.profile === 'loop' && existing.profileNode.closed === false && existing.profileNode.end) {
        openSegs = existing.profileNode.segments;
        startPt = [Number(openSegs[0].start[0]), Number(openSegs[0].start[1])];
        endPt = [Number(existing.profileNode.end[0]), Number(existing.profileNode.end[1])];
      } else if (existing.profileNode.profile === 'polygon' && existing.profileNode.closed === false && existing.profileNode.points.length >= 2) {
        const pts = existing.profileNode.points.map(([x, y]) => [Number(x), Number(y)] as [number, number]);
        openSegs = existing.pathCornerR !== undefined
          ? buildFilletedOpenPathLoopNode(pts, existing.pathCornerR, activeSketch.plane).segments
          : pts.slice(0, -1).map((p, i) => ({ kind: 'line' as const, start: p, end: pts[i + 1] }));
        startPt = pts[0];
        endPt = pts[pts.length - 1];
      } else {
        throw new Error('mirror inside sketch requires an open curve chain, open path, or open spline');
      }
    }

    const closedSegs = mirrorOpenChainToClosedLoop(openSegs, startPt, endPt, axisRaw, at);
    sketches.set(activeSketch.id, {
      planeName: activeSketch.planeName,
      origin: activeSketch.origin,
      rot: activeSketch.rot,
      tilt: activeSketch.tilt,
      plane: activeSketch.plane,
      profileNode: { kind: 'sketch', profile: 'loop', segments: closedSegs, plane: activeSketch.plane },
    });
    return true;
  }

  if (/^hole\s*:\s*$/i.test(text)) {
    ensureClosedOuterSketch(activeSketch, sketches, failedSketches, errors, 'hole');
    activeSketch.holeChain = {
      indent,
      host: {
        id: `${activeSketch.id}__hole`,
        planeName: activeSketch.planeName,
        origin: activeSketch.origin,
        rot: activeSketch.rot,
        tilt: activeSketch.tilt,
        plane: activeSketch.plane,
      },
    };
    return true;
  }

  if (/^hole\b/i.test(text)) {
    const sk = ensureClosedOuterSketch(activeSketch, sketches, failedSketches, errors, 'hole');
    const rest = text.replace(/^hole\b/i, '').trim();
    const shapeM = rest.match(/^([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/);
    if (!shapeM) throw new Error('hole requires a shape (circle | rect | slot | ellipse | ngon | polygon | offset)');
    const [, shapeKind, shapeRest] = shapeM;
    if (shapeKind.toLowerCase() === 'offset') {
      const kv = parseKvArgs(shapeRest);
      assertAllowedKvKeys(kv, VALID_OFFSET_KEYS, 'hole offset');
      const dRaw = kv.d ?? kv.distance;
      if (dRaw === undefined) throw new Error('hole offset requires d=<negative mm>');
      const d = evalLengthExpr(dRaw, env, 'hole offset d');
      if (!Number.isFinite(d) || d >= 0) {
        throw new Error(`hole offset requires negative d (< 0) to inset inside the outer profile, got "${dRaw}"`);
      }
      const holeNode = shapeToSketchNode(buildOffsetShape(sk.profileNode, d, kv.join, 'hole offset'), activeSketch.plane);
      appendHolesToSketch(sk, [sketchNodeToClosedLoopSegments(holeNode)]);
      return true;
    }
    appendHolesToSketch(sk, [buildHoleLoopFromShape(shapeKind, shapeRest.trim(), env, activeSketch.plane)]);
    return true;
  }

  if (/^hole_pattern\b/i.test(text)) {
    const sk = ensureClosedOuterSketch(activeSketch, sketches, failedSketches, errors, 'hole_pattern');
    const rest = text.replace(/^hole_pattern\b/i, '').trim();
    const modeM = rest.match(/^(circular|linear)\b(.*)$/i);
    if (!modeM) throw new Error('hole_pattern requires mode "circular" or "linear"');
    const mode = modeM[1].toLowerCase() as 'circular' | 'linear';
    const { patternRaw, shapeKind, shapeRaw } = splitHolePatternArgs(modeM[2].trim());
    const pKv = parseKvArgs(patternRaw);

    if (mode === 'circular') {
      assertAllowedKvKeys(pKv, VALID_CIRC_HOLE_PAT_KEYS, 'hole_pattern circular');
      if (pKv.count === undefined) throw new Error('hole_pattern circular requires count=<2..512>');
      const countVal = evalScalarExpr(pKv.count, env, 'hole_pattern count');
      const count = Math.round(countVal);
      if (!Number.isFinite(countVal) || Math.abs(countVal - count) > 1e-6 || count < 2 || count > MAX_SKETCH_HOLES) {
        throw new Error(`hole_pattern circular count must be an integer in 2..${MAX_SKETCH_HOLES}, got "${pKv.count}"`);
      }
      const pcdR = parsePositiveRadiusFromKv(pKv, env, 'hole_pattern circular');
      const startDeg = pKv.start !== undefined ? evalAngleExpr(pKv.start, env, 'hole_pattern start') : 0;
      const spanDeg = pKv.span !== undefined ? evalAngleExpr(pKv.span, env, 'hole_pattern span') : 360;
      if (!Number.isFinite(startDeg)) throw new Error(`Invalid hole_pattern start "${pKv.start}"`);
      if (!Number.isFinite(spanDeg) || Math.abs(spanDeg) <= 1e-6 || Math.abs(spanDeg) > 360) {
        throw new Error(`hole_pattern circular span must be non-zero in [-360, 360], got "${pKv.span}"`);
      }
      const patCx = pKv.cx !== undefined ? evalLengthExpr(pKv.cx, env, 'hole_pattern cx') : 0;
      const patCy = pKv.cy !== undefined ? evalLengthExpr(pKv.cy, env, 'hole_pattern cy') : 0;
      if (!Number.isFinite(patCx) || !Number.isFinite(patCy)) throw new Error('hole_pattern circular cx and cy must be finite numbers');
      const align = parseStrictBool(pKv.align, 'align', true);
      const isFullTurn = Math.abs(Math.abs(spanDeg) - 360) <= 1e-6;
      const stepDeg = spanDeg / (isFullTurn ? count : Math.max(1, count - 1));
      const loops: LoopSegment[][] = [];
      for (let k = 0; k < count; k++) {
        const thetaDeg = startDeg + k * stepDeg;
        const thetaRad = (thetaDeg * Math.PI) / 180;
        loops.push(
          buildHoleLoopFromShape(
            shapeKind,
            shapeRaw,
            env,
            activeSketch.plane,
            [patCx + pcdR * Math.cos(thetaRad), patCy + pcdR * Math.sin(thetaRad)],
            align ? thetaDeg : 0,
          ),
        );
      }
      appendHolesToSketch(sk, loops);
      return true;
    }

    assertAllowedKvKeys(pKv, VALID_LIN_HOLE_PAT_KEYS, 'hole_pattern linear');
    if (pKv.count === undefined) throw new Error('hole_pattern linear requires count=<2..512>');
    const countVal = evalScalarExpr(pKv.count, env, 'hole_pattern count');
    const count = Math.round(countVal);
    if (!Number.isFinite(countVal) || Math.abs(countVal - count) > 1e-6 || count < 2 || count > MAX_SKETCH_HOLES) {
      throw new Error(`hole_pattern linear count must be an integer in 2..${MAX_SKETCH_HOLES}, got "${pKv.count}"`);
    }
    if (pKv.step === undefined) throw new Error('hole_pattern linear requires step=[dx, dy]');
    const step = parseVec2(pKv.step, env, 'length', 'hole_pattern step');
    if (!Number.isFinite(step[0]) || !Number.isFinite(step[1]) || !(Math.hypot(step[0], step[1]) > 1e-6)) {
      throw new Error('hole_pattern linear step=[dx, dy] must be a non-zero finite 2D vector');
    }
    const patCx = pKv.cx !== undefined ? evalLengthExpr(pKv.cx, env, 'hole_pattern cx') : 0;
    const patCy = pKv.cy !== undefined ? evalLengthExpr(pKv.cy, env, 'hole_pattern cy') : 0;
    if (!Number.isFinite(patCx) || !Number.isFinite(patCy)) throw new Error('hole_pattern linear cx and cy must be finite numbers');
    const loops: LoopSegment[][] = [];
    for (let k = 0; k < count; k++) {
      loops.push(
        buildHoleLoopFromShape(shapeKind, shapeRaw, env, activeSketch.plane, [patCx + k * step[0], patCy + k * step[1]], 0),
      );
    }
    appendHolesToSketch(sk, loops);
    return true;
  }

  return false;
}
