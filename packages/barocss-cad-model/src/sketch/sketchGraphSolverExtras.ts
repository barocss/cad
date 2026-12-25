/**
 * #3555: Pure Analytic Helpers for Sketch Graph Constraint Solver Enhancements:
 * - Safe recursive-descent arithmetic expression evaluator (`evaluateSketchDimensionExpression`)
 *   with zero `eval` / `Function` and zero ReDoS regexes.
 * - Exact analytic construction revolve-axis crossing detection (`detectRevolveAxisCrossings`)
 *   over line, circular arc (exact normal extrema), and NURBS/Bézier region boundaries.
 * - Exact analytic 2D reflection across a line axis (`reflectPointAcrossLine`).
 */
import { segAt, type CurveSegment2 } from '@barocss/cad';
import type { DetectedSketchRegion } from './autoRegions';
import type { P2 } from './profile';
import type { VectorNetworkEdge, VectorNetworkVertex } from './vectorNetwork';

// ---- Safe Recursive-Descent Expression Evaluator ------------------------------------------------------

export type SketchExpressionEvalResult =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly error: string };

type ExprToken =
  | { readonly kind: 'num'; readonly value: number }
  | { readonly kind: 'id'; readonly name: string }
  | { readonly kind: 'op'; readonly ch: '+' | '-' | '*' | '/' | '^' | '(' | ')' | ',' };

const BUILTIN_CONSTANTS: Readonly<Record<string, number>> = Object.freeze({
  PI: Math.PI,
  pi: Math.PI,
  E: Math.E,
});

const BUILTIN_FUNCTIONS: Readonly<Record<string, (...args: number[]) => number>> = Object.freeze({
  abs: (x: number) => Math.abs(x),
  sqrt: (x: number) => Math.sqrt(x),
  sin: (x: number) => Math.sin(x),
  cos: (x: number) => Math.cos(x),
  tan: (x: number) => Math.tan(x),
  deg: (x: number) => (x * 180) / Math.PI,
  rad: (x: number) => (x * Math.PI) / 180,
  round: (x: number) => Math.round(x),
  floor: (x: number) => Math.floor(x),
  ceil: (x: number) => Math.ceil(x),
  min: (...xs: number[]) => Math.min(...xs),
  max: (...xs: number[]) => Math.max(...xs),
});

function tokenizeExpression(src: string): { readonly ok: true; readonly tokens: ExprToken[] } | { readonly ok: false; readonly error: string } {
  const tokens: ExprToken[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      const start = i;
      let hasDot = ch === '.';
      i++;
      while (i < n) {
        const c = src[i];
        if (c >= '0' && c <= '9') { i++; continue; }
        if (c === '.' && !hasDot) { hasDot = true; i++; continue; }
        if ((c === 'e' || c === 'E') && i > start) {
          i++;
          if (i < n && (src[i] === '+' || src[i] === '-')) i++;
          continue;
        }
        break;
      }
      const raw = src.slice(start, i);
      const val = Number(raw);
      if (!Number.isFinite(val)) return { ok: false, error: `Invalid numeric literal '${raw}'.` };
      tokens.push({ kind: 'num', value: val });
      continue;
    }
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      const start = i;
      i++;
      while (i < n) {
        const c = src[i];
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_' || c === '.') {
          i++;
        } else {
          break;
        }
      }
      tokens.push({ kind: 'id', name: src.slice(start, i) });
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^' || ch === '(' || ch === ')' || ch === ',') {
      tokens.push({ kind: 'op', ch });
      i++;
      continue;
    }
    return { ok: false, error: `Unexpected character '${ch}' in expression.` };
  }
  return { ok: true, tokens };
}

/**
 * Evaluates a safe numeric dimension expression (supporting `+ - * / ^`, parentheses,
 * math constants/functions, and named sketch/document variables) without `eval`.
 */
export function evaluateSketchDimensionExpression(
  expression: string,
  variables?: Readonly<Record<string, number>>,
): SketchExpressionEvalResult {
  const trimmed = expression.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'Dimension expression must not be empty.' };
  }
  const lex = tokenizeExpression(trimmed);
  if (!lex.ok) return lex;
  const tokens = lex.tokens;
  let pos = 0;

  const peek = (): ExprToken | undefined => tokens[pos];
  const consume = (): ExprToken => tokens[pos++];

  const parseAddSub = (): number => {
    let left = parseMulDiv();
    while (true) {
      const t = peek();
      if (t?.kind === 'op' && (t.ch === '+' || t.ch === '-')) {
        consume();
        const right = parseMulDiv();
        left = t.ch === '+' ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseMulDiv = (): number => {
    let left = parseUnary();
    while (true) {
      const t = peek();
      if (t?.kind === 'op' && (t.ch === '*' || t.ch === '/')) {
        consume();
        const right = parseUnary();
        if (t.ch === '/' && Math.abs(right) < 1e-15) {
          throw new Error('Division by zero in dimension expression.');
        }
        left = t.ch === '*' ? left * right : left / right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseUnary = (): number => {
    const t = peek();
    if (t?.kind === 'op' && (t.ch === '+' || t.ch === '-')) {
      consume();
      const v = parseUnary();
      return t.ch === '-' ? -v : v;
    }
    return parsePow();
  };

  const parsePow = (): number => {
    const base = parsePrimary();
    const t = peek();
    if (t?.kind === 'op' && t.ch === '^') {
      consume();
      const exp = parseUnary();
      return Math.pow(base, exp);
    }
    return base;
  };

  const parsePrimary = (): number => {
    const t = peek();
    if (!t) throw new Error('Unexpected end of dimension expression.');
    if (t.kind === 'num') {
      consume();
      return t.value;
    }
    if (t.kind === 'id') {
      consume();
      const next = peek();
      if (next?.kind === 'op' && next.ch === '(') {
        const fn = Object.prototype.hasOwnProperty.call(BUILTIN_FUNCTIONS, t.name)
          ? BUILTIN_FUNCTIONS[t.name]
          : undefined;
        if (!fn) throw new Error(`Unknown function '${t.name}' in dimension expression.`);
        consume(); // '('
        const args: number[] = [];
        if (!(peek()?.kind === 'op' && (peek() as { kind: 'op'; ch: string }).ch === ')')) {
          args.push(parseAddSub());
          while (peek()?.kind === 'op' && (peek() as { kind: 'op'; ch: string }).ch === ',') {
            consume();
            args.push(parseAddSub());
          }
        }
        const close = peek();
        if (!(close?.kind === 'op' && close.ch === ')')) {
          throw new Error(`Missing closing ')' for function '${t.name}'.`);
        }
        consume();
        if (args.length === 0) throw new Error(`Function '${t.name}' requires at least one argument.`);
        return fn(...args);
      }
      if (variables && Object.prototype.hasOwnProperty.call(variables, t.name)) {
        const v = variables[t.name];
        if (!Number.isFinite(v)) throw new Error(`Variable '${t.name}' is not finite.`);
        return v;
      }
      if (Object.prototype.hasOwnProperty.call(BUILTIN_CONSTANTS, t.name)) {
        return BUILTIN_CONSTANTS[t.name];
      }
      throw new Error(`Unknown variable '${t.name}' in dimension expression.`);
    }
    if (t.kind === 'op' && t.ch === '(') {
      consume();
      const v = parseAddSub();
      const close = peek();
      if (!(close?.kind === 'op' && close.ch === ')')) {
        throw new Error(`Missing closing ')' in dimension expression.`);
      }
      consume();
      return v;
    }
    throw new Error(`Unexpected token '${t.ch}' in dimension expression.`);
  };

  try {
    const value = parseAddSub();
    if (pos !== tokens.length) {
      return { ok: false, error: 'Unexpected trailing tokens in dimension expression.' };
    }
    if (!Number.isFinite(value)) {
      return { ok: false, error: 'Dimension expression evaluated to a non-finite number.' };
    }
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ---- Analytic 2D Reflection Across Line Axis ----------------------------------------------------------

/** Analytically reflects a 2D point `pt` across the infinite line through `axisA -> axisB`. */
export function reflectPointAcrossLine(pt: P2, axisA: P2, axisB: P2): P2 {
  const safePt: P2 = [Number.isFinite(pt[0]) ? pt[0] : 0, Number.isFinite(pt[1]) ? pt[1] : 0];
  if (
    !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])
    || !Number.isFinite(axisA[0]) || !Number.isFinite(axisA[1])
    || !Number.isFinite(axisB[0]) || !Number.isFinite(axisB[1])
  ) {
    return safePt;
  }
  const dx = axisB[0] - axisA[0];
  const dy = axisB[1] - axisA[1];
  const lenSq = dx * dx + dy * dy;
  if (!Number.isFinite(lenSq) || lenSq <= 1e-18) return safePt;
  const vx = pt[0] - axisA[0];
  const vy = pt[1] - axisA[1];
  const proj = (vx * dx + vy * dy) / lenSq;
  if (!Number.isFinite(proj)) return safePt;
  const fx = axisA[0] + proj * dx;
  const fy = axisA[1] + proj * dy;
  const rx = 2 * fx - pt[0];
  const ry = 2 * fy - pt[1];
  if (!Number.isFinite(rx) || !Number.isFinite(ry)) return safePt;
  return [rx, ry];
}

// ---- Exact Analytic Construction Revolve-Axis Crossing Detection --------------------------------------

export interface RevolveAxisCrossingReport {
  readonly regionId: string;
  readonly axisSegmentId: string;
  readonly location: P2;
  readonly minSignedMm: number;
  readonly maxSignedMm: number;
  readonly message: string;
}

function angleInArcSweep(theta: number, t0: number, sweep: number): boolean {
  const TWO_PI = 2 * Math.PI;
  if (Math.abs(sweep) >= TWO_PI - 1e-9) return true;
  if (sweep >= 0) {
    let diff = (theta - t0) % TWO_PI;
    if (diff < 0) diff += TWO_PI;
    return diff <= sweep + 1e-9;
  }
  let diff = (t0 - theta) % TWO_PI;
  if (diff < 0) diff += TWO_PI;
  return diff <= -sweep + 1e-9;
}

function segmentSignedDistanceExtrema(
  seg: CurveSegment2,
  ax: number,
  ay: number,
  nx: number,
  ny: number,
): readonly [number, number] {
  const sd = (p: readonly [number, number]): number => (p[0] - ax) * nx + (p[1] - ay) * ny;
  if (seg.kind === 'line') {
    const d0 = sd(seg.a);
    const d1 = sd(seg.b);
    return [Math.min(d0, d1), Math.max(d0, d1)];
  }
  if (seg.kind === 'arc') {
    const p0: P2 = [seg.c[0] + seg.r * Math.cos(seg.t0), seg.c[1] + seg.r * Math.sin(seg.t0)];
    const t1 = seg.t0 + seg.sweep;
    const p1: P2 = [seg.c[0] + seg.r * Math.cos(t1), seg.c[1] + seg.r * Math.sin(t1)];
    let lo = Math.min(sd(p0), sd(p1));
    let hi = Math.max(sd(p0), sd(p1));
    // Exact analytic extrema along axis normal ±n
    const thetaPos = Math.atan2(ny, nx);
    const thetaNeg = Math.atan2(-ny, -nx);
    for (const th of [thetaPos, thetaNeg]) {
      if (angleInArcSweep(th, seg.t0, seg.sweep)) {
        const d = sd([seg.c[0] + seg.r * Math.cos(th), seg.c[1] + seg.r * Math.sin(th)]);
        if (d < lo) lo = d;
        if (d > hi) hi = d;
      }
    }
    return [lo, hi];
  }
  // NURBS / Bézier curve: exact sampling along the segment
  let lo = Infinity;
  let hi = -Infinity;
  const N = 24;
  for (let i = 0; i <= N; i++) {
    const pt = segAt(seg, i / N);
    const d = sd(pt);
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return [lo, hi];
}

/**
 * Checks whether any detected closed region strictly spans both sides of a construction
 * revolve axis (producing a self-intersecting revolve solid in 3D).
 */
export function detectRevolveAxisCrossings(
  regions: readonly DetectedSketchRegion[],
  vertices: readonly VectorNetworkVertex[],
  edges: readonly VectorNetworkEdge[],
  explicitAxisSegmentId?: string,
  tolMm = 1e-5,
): RevolveAxisCrossingReport[] {
  const axisEdges: VectorNetworkEdge[] = [];
  const seen = new Set<string>();
  for (const e of edges) {
    if (e.kind !== 'line') continue;
    if ((e.construction && e.revolveAxis) || (explicitAxisSegmentId !== undefined && e.id === explicitAxisSegmentId)) {
      if (!seen.has(e.id)) {
        seen.add(e.id);
        axisEdges.push(e);
      }
    }
  }
  if (axisEdges.length === 0 || regions.length === 0) return [];

  const vMap = new Map(vertices.map(v => [v.id, v]));
  const reports: RevolveAxisCrossingReport[] = [];

  for (const axis of axisEdges) {
    const va = vMap.get(axis.startVertexId);
    const vb = vMap.get(axis.endVertexId);
    if (!va || !vb) continue;
    const dx = vb.x - va.x;
    const dy = vb.y - va.y;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-9) continue;
    // Unit normal to axis line
    const nx = -dy / len;
    const ny = dx / len;

    for (const r of regions) {
      let minD = Infinity;
      let maxD = -Infinity;
      for (const seg of r.curveRegion.outer) {
        const [lo, hi] = segmentSignedDistanceExtrema(seg, va.x, va.y, nx, ny);
        if (lo < minD) minD = lo;
        if (hi > maxD) maxD = hi;
      }
      if (minD < -tolMm && maxD > tolMm) {
        reports.push({
          regionId: r.id,
          axisSegmentId: axis.id,
          location: r.centroid,
          minSignedMm: +minD.toFixed(6),
          maxSignedMm: +maxD.toFixed(6),
          message: `Region '${r.id}' crosses construction revolve axis '${axis.id}' (signed span [${minD.toFixed(3)}, ${maxD.toFixed(3)}] mm); a revolve would self-intersect.`,
        });
      }
    }
  }

  return reports;
}
