import { clamp } from './core/vec3.js';
export type Vec3Tuple = readonly [number, number, number];

export type PatternFrameMode = 'frenet' | 'surface-normal' | 'world-up';

export interface PatternFrame {
  readonly index: number;
  /** Normalized arc-length parameter in [0, 1]. */
  readonly t: number;
  /** Cumulative arc length along the sampled curve (mm). */
  readonly arcLength: number;
  readonly origin: Vec3Tuple;
  readonly tangent: Vec3Tuple;
  readonly normal: Vec3Tuple;
  readonly binormal: Vec3Tuple;
  /** Column-major 4x4 rigid transform matrix [right/tangent, up/normal, binormal, origin]. */
  readonly matrix4: readonly number[];
}

export interface CurvePatternSpec {
  readonly points: readonly Vec3Tuple[];
  readonly count: number;
  readonly mode?: PatternFrameMode;
  readonly upHint?: Vec3Tuple;
  readonly surfaceNormals?: readonly Vec3Tuple[];
  readonly closed?: boolean;
}

export interface VariablePatternSpec {
  readonly count: number;
  /**
   * Map of parameter name to numeric expression string.
   * Supported symbols: `i` (0-based index), `n` (total count), `t` (normalized [0, 1]),
   * `pi`, plus any key present in `baseParams`.
   * Supported functions: `sin`, `cos`, `tan`, `abs`, `sqrt`, `min`, `max`, `pow`.
   */
  readonly expressions: Readonly<Record<string, string>>;
  readonly baseParams?: Readonly<Record<string, number>>;
}

export interface CurveVariablePatternInstance {
  readonly frame: PatternFrame;
  readonly params: Readonly<Record<string, number>>;
}

const EPS = 1e-12;

function assertFiniteVec3(v: Vec3Tuple, label: string): void {
  if (!Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2])) {
    throw new RangeError(`${label} must contain finite numbers`);
  }
}

function sub(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function addScaled(a: Vec3Tuple, b: Vec3Tuple, s: number): Vec3Tuple {
  return [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
}

function dot(a: Vec3Tuple, b: Vec3Tuple): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function length(v: Vec3Tuple): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function normalize(v: Vec3Tuple, fallback: Vec3Tuple): Vec3Tuple {
  const len = length(v);
  if (len <= EPS) return fallback;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function projectPerpendicular(v: Vec3Tuple, axis: Vec3Tuple): Vec3Tuple {
  const d = dot(v, axis);
  return [v[0] - axis[0] * d, v[1] - axis[1] * d, v[2] - axis[2] * d];
}

function fallbackPerpendicular(tangent: Vec3Tuple, upHint: Vec3Tuple): Vec3Tuple {
  const proj = projectPerpendicular(upHint, tangent);
  if (length(proj) > 1e-6) return normalize(proj, [0, 1, 0]);
  const alt: Vec3Tuple = Math.abs(tangent[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return normalize(projectPerpendicular(alt, tangent), [0, 0, 1]);
}

function makeMatrix4(
  tangent: Vec3Tuple,
  normal: Vec3Tuple,
  binormal: Vec3Tuple,
  origin: Vec3Tuple,
): readonly number[] {
  return [
    tangent[0], tangent[1], tangent[2], 0,
    normal[0], normal[1], normal[2], 0,
    binormal[0], binormal[1], binormal[2], 0,
    origin[0], origin[1], origin[2], 1,
  ];
}

function samplePolylineAtArc(
  pts: readonly Vec3Tuple[],
  cumLen: readonly number[],
  targetLen: number,
  closed: boolean,
): { origin: Vec3Tuple; tangent: Vec3Tuple; segIndex: number; localU: number } {
  const lastIdx = cumLen.length - 1;
  const totalLen = cumLen[lastIdx];
  const clamped = clamp(targetLen, 0, totalLen);

  let segIdx = 0;
  for (let i = 0; i < lastIdx; i++) {
    if (clamped <= cumLen[i + 1] + EPS || i === lastIdx - 1) {
      segIdx = i;
      break;
    }
  }
  const s0 = cumLen[segIdx];
  const s1 = cumLen[segIdx + 1];
  const segLen = s1 - s0;
  const localU = segLen > EPS ? (clamped - s0) / segLen : 0;

  const p0 = pts[segIdx];
  const p1 = closed && segIdx === pts.length - 1 ? pts[0] : pts[segIdx + 1];
  const origin = addScaled(p0, sub(p1, p0), localU);
  const tangent = normalize(sub(p1, p0), [1, 0, 0]);
  return { origin, tangent, segIndex: segIdx, localU };
}

/**
 * Samples arc-length spaced orthonormal frames along a 3D curve/edge chain using
 * Frenet curvature, explicit surface normals, or a world-up reference hint.
 */
export function sampleCurvePatternFrames(spec: CurvePatternSpec): readonly PatternFrame[] {
  if (!Number.isInteger(spec.count) || spec.count < 1) {
    throw new RangeError('curve pattern count must be a positive integer');
  }
  if (spec.points.length < 2) {
    throw new RangeError('curve pattern requires at least 2 points');
  }
  for (let i = 0; i < spec.points.length; i++) {
    assertFiniteVec3(spec.points[i], `points[${i}]`);
  }
  const mode: PatternFrameMode = spec.mode ?? 'frenet';
  const upHint: Vec3Tuple = spec.upHint ?? [0, 0, 1];
  assertFiniteVec3(upHint, 'upHint');

  const closed = Boolean(spec.closed);
  const pts = spec.points;
  const segCount = closed ? pts.length : pts.length - 1;
  const cumLen: number[] = [0];
  for (let i = 0; i < segCount; i++) {
    const p0 = pts[i];
    const p1 = closed && i === pts.length - 1 ? pts[0] : pts[i + 1];
    cumLen.push(cumLen[i] + length(sub(p1, p0)));
  }
  const totalLen = cumLen[cumLen.length - 1];
  if (!(totalLen > EPS)) {
    throw new RangeError('curve pattern total length must be positive');
  }

  if (spec.surfaceNormals && spec.surfaceNormals.length !== pts.length) {
    throw new RangeError('surfaceNormals length must match points length');
  }

  const frames: PatternFrame[] = [];
  let prevNormal: Vec3Tuple | null = null;

  for (let i = 0; i < spec.count; i++) {
    const t = spec.count === 1 ? 0 : closed ? i / spec.count : i / (spec.count - 1);
    const arcLength = t * totalLen;
    const sample = samplePolylineAtArc(pts, cumLen, arcLength, closed);
    const { origin, tangent, segIndex, localU } = sample;

    let normal: Vec3Tuple;
    if (mode === 'surface-normal' && spec.surfaceNormals) {
      const n0 = spec.surfaceNormals[segIndex];
      const n1 =
        closed && segIndex === pts.length - 1
          ? spec.surfaceNormals[0]
          : spec.surfaceNormals[Math.min(segIndex + 1, spec.surfaceNormals.length - 1)];
      assertFiniteVec3(n0, `surfaceNormals[${segIndex}]`);
      assertFiniteVec3(n1, `surfaceNormals[${segIndex + 1}]`);
      const interp = addScaled(n0, sub(n1, n0), localU);
      const proj = projectPerpendicular(interp, tangent);
      normal = length(proj) > 1e-6 ? normalize(proj, [0, 0, 1]) : fallbackPerpendicular(tangent, upHint);
    } else if (mode === 'frenet') {
      const step = Math.max(totalLen * 1e-3, 1e-4);
      const sPrev = samplePolylineAtArc(pts, cumLen, Math.max(0, arcLength - step), closed);
      const sNext = samplePolylineAtArc(pts, cumLen, Math.min(totalLen, arcLength + step), closed);
      const dT = projectPerpendicular(sub(sNext.tangent, sPrev.tangent), tangent);
      if (length(dT) > 1e-6) {
        normal = normalize(dT, [0, 0, 1]);
      } else if (prevNormal) {
        const transported = projectPerpendicular(prevNormal, tangent);
        normal = length(transported) > 1e-6 ? normalize(transported, [0, 0, 1]) : fallbackPerpendicular(tangent, upHint);
      } else {
        normal = fallbackPerpendicular(tangent, upHint);
      }
    } else {
      normal = fallbackPerpendicular(tangent, upHint);
    }

    const binormal = normalize(cross(tangent, normal), [0, 1, 0]);
    const orthoNormal = normalize(cross(binormal, tangent), normal);
    prevNormal = orthoNormal;

    frames.push({
      index: i,
      t,
      arcLength,
      origin,
      tangent,
      normal: orthoNormal,
      binormal,
      matrix4: makeMatrix4(tangent, orthoNormal, binormal, origin),
    });
  }

  return frames;
}

type Token =
  | { readonly type: 'num'; readonly value: number }
  | { readonly type: 'id'; readonly value: string }
  | { readonly type: 'op'; readonly value: string }
  | { readonly type: 'paren'; readonly value: '(' | ')' }
  | { readonly type: 'comma' };

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let idx = 0;
  while (idx < expr.length) {
    const ch = expr[idx];
    if (/\s/.test(ch)) {
      idx++;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      idx++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' });
      idx++;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%' || ch === '^') {
      tokens.push({ type: 'op', value: ch });
      idx++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let end = idx + 1;
      while (end < expr.length && /[0-9._eE+-]/.test(expr[end])) {
        if ((expr[end] === '+' || expr[end] === '-') && !/[eE]/.test(expr[end - 1])) break;
        end++;
      }
      const raw = expr.slice(idx, end).replace(/_/g, '');
      const value = Number(raw);
      if (!Number.isFinite(value)) {
        throw new RangeError(`invalid numeric literal "${raw}" in expression "${expr}"`);
      }
      tokens.push({ type: 'num', value });
      idx = end;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let end = idx + 1;
      while (end < expr.length && /[A-Za-z0-9_]/.test(expr[end])) end++;
      tokens.push({ type: 'id', value: expr.slice(idx, end) });
      idx = end;
      continue;
    }
    throw new RangeError(`unexpected character "${ch}" in expression "${expr}"`);
  }
  return tokens;
}

const UNARY_FUNCS: Readonly<Record<string, (x: number) => number>> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  abs: Math.abs,
  sqrt: Math.sqrt,
};

const BINARY_FUNCS: Readonly<Record<string, (a: number, b: number) => number>> = {
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
};

function evalSafeExpression(expr: string, env: Readonly<Record<string, number>>): number {
  const tokens = tokenize(expr);
  let pos = 0;

  const peek = (): Token | undefined => tokens[pos];
  const consume = (): Token => tokens[pos++];
  const peekOp = (): string | undefined => {
    const t = tokens[pos];
    return t && t.type === 'op' ? t.value : undefined;
  };
  const peekParen = (): '(' | ')' | undefined => {
    const t = tokens[pos];
    return t && t.type === 'paren' ? t.value : undefined;
  };

  const parseAddSub = (): number => {
    let val = parseMulDiv();
    let op = peekOp();
    while (op === '+' || op === '-') {
      consume();
      const rhs = parseMulDiv();
      val = op === '+' ? val + rhs : val - rhs;
      op = peekOp();
    }
    return val;
  };

  const parseMulDiv = (): number => {
    let val = parsePower();
    let op = peekOp();
    while (op === '*' || op === '/' || op === '%') {
      consume();
      const rhs = parsePower();
      if ((op === '/' || op === '%') && rhs === 0) {
        throw new RangeError(`division by zero in expression "${expr}"`);
      }
      val = op === '*' ? val * rhs : op === '/' ? val / rhs : val % rhs;
      op = peekOp();
    }
    return val;
  };

  const parsePower = (): number => {
    const base = parseUnary();
    if (peekOp() === '^') {
      consume();
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  };

  const parseUnary = (): number => {
    const op = peekOp();
    if (op === '+' || op === '-') {
      consume();
      const inner = parseUnary();
      return op === '-' ? -inner : inner;
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    const tok = peek();
    if (!tok) {
      throw new RangeError(`unexpected end of expression "${expr}"`);
    }
    if (tok.type === 'num') {
      consume();
      return tok.value;
    }
    if (tok.type === 'paren' && tok.value === '(') {
      consume();
      const inner = parseAddSub();
      const closing = consume();
      if (!closing || closing.type !== 'paren' || closing.value !== ')') {
        throw new RangeError(`unclosed parenthesis in expression "${expr}"`);
      }
      return inner;
    }
    if (tok.type === 'id') {
      consume();
      if (peekParen() === '(') {
        consume();
        const unaryFn = UNARY_FUNCS[tok.value];
        const binaryFn = BINARY_FUNCS[tok.value];
        if (!unaryFn && !binaryFn) {
          throw new RangeError(`unsupported function "${tok.value}" in expression "${expr}"`);
        }
        const firstArg = parseAddSub();
        if (binaryFn) {
          const comma = consume();
          if (!comma || comma.type !== 'comma') {
            throw new RangeError(`function "${tok.value}" expects 2 arguments in "${expr}"`);
          }
          const secondArg = parseAddSub();
          const close = consume();
          if (!close || close.type !== 'paren' || close.value !== ')') {
            throw new RangeError(`unclosed call to "${tok.value}" in "${expr}"`);
          }
          return binaryFn(firstArg, secondArg);
        }
        const close = consume();
        if (!close || close.type !== 'paren' || close.value !== ')') {
          throw new RangeError(`unclosed call to "${tok.value}" in "${expr}"`);
        }
        return unaryFn!(firstArg);
      }
      if (Object.prototype.hasOwnProperty.call(env, tok.value)) {
        return env[tok.value];
      }
      throw new RangeError(`unknown identifier "${tok.value}" in expression "${expr}"`);
    }
    throw new RangeError(`unexpected token in expression "${expr}"`);
  };

  const result = parseAddSub();
  if (pos !== tokens.length) {
    throw new RangeError(`unexpected trailing tokens in expression "${expr}"`);
  }
  if (!Number.isFinite(result)) {
    throw new RangeError(`expression "${expr}" evaluated to a non-finite number`);
  }
  return result;
}

/**
 * Evaluates per-instance parameter variations using a safe arithmetic expression parser
 * (without dynamic code evaluation).
 */
export function evaluateVariablePatternParams(
  spec: VariablePatternSpec,
): readonly Readonly<Record<string, number>>[] {
  if (!Number.isInteger(spec.count) || spec.count < 1) {
    throw new RangeError('variable pattern count must be a positive integer');
  }
  const baseParams = spec.baseParams ?? {};
  for (const [key, value] of Object.entries(baseParams)) {
    if (!Number.isFinite(value)) {
      throw new RangeError(`baseParams.${key} must be finite`);
    }
  }

  const results: Readonly<Record<string, number>>[] = [];
  for (let i = 0; i < spec.count; i++) {
    const t = spec.count === 1 ? 0 : i / (spec.count - 1);
    const env: Record<string, number> = {
      ...baseParams,
      i,
      n: spec.count,
      t,
      pi: Math.PI,
    };
    const instance: Record<string, number> = { ...baseParams };
    for (const [key, expr] of Object.entries(spec.expressions)) {
      const value = evalSafeExpression(expr, env);
      instance[key] = value;
      env[key] = value;
    }
    results.push(instance);
  }
  return results;
}

/**
 * Builds combined 3D curve-driven pattern frames with optional per-instance variable parameters.
 */
export function buildCurveVariablePattern(
  curveSpec: CurvePatternSpec,
  variableSpec?: Omit<VariablePatternSpec, 'count'>,
): readonly CurveVariablePatternInstance[] {
  const frames = sampleCurvePatternFrames(curveSpec);
  const paramsList = variableSpec
    ? evaluateVariablePatternParams({
        count: curveSpec.count,
        expressions: variableSpec.expressions,
        baseParams: variableSpec.baseParams,
      })
    : frames.map(() => ({}));

  return frames.map((frame, idx) => ({
    frame,
    params: paramsList[idx],
  }));
}
