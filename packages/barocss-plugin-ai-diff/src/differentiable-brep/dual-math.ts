/**
 * #3505 — Forward-mode dual-number arithmetic, expression evaluation, and public DualScalar helpers.
 */
import { BarocssError } from '@barocss/cad/spi';
import type {
  DifferentiableExpr,
  DualScalar,
  InternalDual,
  InternalDualVec3,
} from './types.js';

export function diffBrepFail(message: string): never {
  throw new BarocssError('INVALID_INPUT', `[INVALID_INPUT] ${message}`);
}

export function diffBrepConst(v: number, n: number): InternalDual {
  return { v, g: new Float64Array(n) };
}

export function diffBrepVar(v: number, idx: number, n: number): InternalDual {
  const g = new Float64Array(n);
  g[idx] = 1;
  return { v, g };
}

export function diffBrepAdd(a: InternalDual, b: InternalDual): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = a.g[i] + b.g[i];
  return { v: a.v + b.v, g };
}

export function diffBrepSub(a: InternalDual, b: InternalDual): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = a.g[i] - b.g[i];
  return { v: a.v - b.v, g };
}

export function diffBrepNeg(a: InternalDual): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = -a.g[i];
  return { v: -a.v, g };
}

export function diffBrepScale(a: InternalDual, s: number): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = a.g[i] * s;
  return { v: a.v * s, g };
}

export function diffBrepMul(a: InternalDual, b: InternalDual): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = a.g[i] * b.v + a.v * b.g[i];
  return { v: a.v * b.v, g };
}

export function diffBrepDiv(a: InternalDual, b: InternalDual): InternalDual {
  if (Math.abs(b.v) < 1e-15) {
    diffBrepFail('Division by zero in differentiable geometry expression');
  }
  const n = a.g.length;
  const g = new Float64Array(n);
  const invB2 = 1 / (b.v * b.v);
  for (let i = 0; i < n; i++) g[i] = (a.g[i] * b.v - a.v * b.g[i]) * invB2;
  return { v: a.v / b.v, g };
}

export function diffBrepSqrt(a: InternalDual): InternalDual {
  if (a.v < 0) {
    diffBrepFail('Square root of negative value in differentiable expression');
  }
  const n = a.g.length;
  const g = new Float64Array(n);
  const s = Math.sqrt(a.v);
  if (s > 1e-15) {
    const inv2s = 0.5 / s;
    for (let i = 0; i < n; i++) g[i] = a.g[i] * inv2s;
  }
  return { v: s, g };
}

export function diffBrepSin(a: InternalDual): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  const c = Math.cos(a.v);
  for (let i = 0; i < n; i++) g[i] = a.g[i] * c;
  return { v: Math.sin(a.v), g };
}

export function diffBrepCos(a: InternalDual): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  const negS = -Math.sin(a.v);
  for (let i = 0; i < n; i++) g[i] = a.g[i] * negS;
  return { v: Math.cos(a.v), g };
}

export function diffBrepAbs(a: InternalDual): InternalDual {
  if (a.v >= 0) return a;
  return diffBrepNeg(a);
}

export function diffBrepPow(a: InternalDual, b: InternalDual): InternalDual {
  const n = a.g.length;
  const g = new Float64Array(n);
  const v = Math.pow(a.v, b.v);
  // When b.v === 0, a^0 = 1 identically wrt a -> dA = 0 (avoids 0 * Math.pow(0, -1) = 0 * Infinity = NaN) (#3812).
  const dA = b.v === 0 ? 0 : b.v * Math.pow(a.v, b.v - 1);
  const dB = a.v > 0 ? v * Math.log(a.v) : 0;
  for (let i = 0; i < n; i++) {
    const termA = a.g[i] !== 0 ? dA * a.g[i] : 0;
    const termB = b.g[i] !== 0 ? dB * b.g[i] : 0;
    g[i] = termA + termB;
  }
  return { v, g };
}

export function diffBrepMin(a: InternalDual, b: InternalDual): InternalDual {
  return a.v <= b.v ? a : b;
}

export function diffBrepMax(a: InternalDual, b: InternalDual): InternalDual {
  return a.v >= b.v ? a : b;
}

export function diffBrepVec3(x: InternalDual, y: InternalDual, z: InternalDual): InternalDualVec3 {
  return { x, y, z };
}

export function diffBrepVec3Const(x: number, y: number, z: number, n: number): InternalDualVec3 {
  return {
    x: diffBrepConst(x, n),
    y: diffBrepConst(y, n),
    z: diffBrepConst(z, n),
  };
}

export function diffBrepVec3Add(a: InternalDualVec3, b: InternalDualVec3): InternalDualVec3 {
  return {
    x: diffBrepAdd(a.x, b.x),
    y: diffBrepAdd(a.y, b.y),
    z: diffBrepAdd(a.z, b.z),
  };
}

export function diffBrepVec3Sub(a: InternalDualVec3, b: InternalDualVec3): InternalDualVec3 {
  return {
    x: diffBrepSub(a.x, b.x),
    y: diffBrepSub(a.y, b.y),
    z: diffBrepSub(a.z, b.z),
  };
}

export function diffBrepVec3Dot(a: InternalDualVec3, b: InternalDualVec3): InternalDual {
  return diffBrepAdd(diffBrepAdd(diffBrepMul(a.x, b.x), diffBrepMul(a.y, b.y)), diffBrepMul(a.z, b.z));
}

export function diffBrepVec3Length(a: InternalDualVec3): InternalDual {
  const sumSq = diffBrepAdd(
    diffBrepAdd(diffBrepMul(a.x, a.x), diffBrepMul(a.y, a.y)),
    diffBrepMul(a.z, a.z),
  );
  return diffBrepSqrt(sumSq);
}

export function diffBrepVec3Normalize(a: InternalDualVec3): InternalDualVec3 {
  const len = diffBrepVec3Length(a);
  if (len.v < 1e-15) {
    diffBrepFail('Cannot normalize zero-length vector in differentiable geometry');
  }
  return {
    x: diffBrepDiv(a.x, len),
    y: diffBrepDiv(a.y, len),
    z: diffBrepDiv(a.z, len),
  };
}

export function diffBrepDualToGradMap(d: InternalDual, names: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (let i = 0; i < names.length; i++) {
    out[names[i]] = d.g[i];
  }
  return out;
}

export function diffBrepVec3ToGradMap(
  v: InternalDualVec3,
  names: readonly string[],
): Record<string, readonly [number, number, number]> {
  const out: Record<string, readonly [number, number, number]> = {};
  for (let i = 0; i < names.length; i++) {
    out[names[i]] = [v.x.g[i], v.y.g[i], v.z.g[i]];
  }
  return out;
}

// ─── Public Dual-Number Arithmetic Helpers ───────────────────────────────────

export function createDualScalar(value: number, grad: Readonly<Record<string, number>> = {}): DualScalar {
  if (!Number.isFinite(value)) {
    diffBrepFail('DualScalar value must be finite');
  }
  return { value, grad: { ...grad } };
}

function diffBrepCollectKeys(a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): string[] {
  const keys = Object.keys(a);
  const seen = new Set<string>(keys);
  const bKeys = Object.keys(b);
  for (let i = 0; i < bKeys.length; i++) {
    if (!seen.has(bKeys[i])) {
      seen.add(bKeys[i]);
      keys.push(bKeys[i]);
    }
  }
  return keys;
}

export function dualAdd(a: DualScalar, b: DualScalar): DualScalar {
  const keys = diffBrepCollectKeys(a.grad, b.grad);
  const grad: Record<string, number> = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    grad[k] = (a.grad[k] ?? 0) + (b.grad[k] ?? 0);
  }
  return { value: a.value + b.value, grad };
}

export function dualSub(a: DualScalar, b: DualScalar): DualScalar {
  const keys = diffBrepCollectKeys(a.grad, b.grad);
  const grad: Record<string, number> = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    grad[k] = (a.grad[k] ?? 0) - (b.grad[k] ?? 0);
  }
  return { value: a.value - b.value, grad };
}

export function dualMul(a: DualScalar, b: DualScalar): DualScalar {
  const keys = diffBrepCollectKeys(a.grad, b.grad);
  const grad: Record<string, number> = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    grad[k] = (a.grad[k] ?? 0) * b.value + a.value * (b.grad[k] ?? 0);
  }
  return { value: a.value * b.value, grad };
}

export function dualDiv(a: DualScalar, b: DualScalar): DualScalar {
  if (Math.abs(b.value) < 1e-15) {
    diffBrepFail('Division by zero in dualDiv');
  }
  const keys = diffBrepCollectKeys(a.grad, b.grad);
  const grad: Record<string, number> = {};
  const invB2 = 1 / (b.value * b.value);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    grad[k] = ((a.grad[k] ?? 0) * b.value - a.value * (b.grad[k] ?? 0)) * invB2;
  }
  return { value: a.value / b.value, grad };
}

export function dualSqrt(a: DualScalar): DualScalar {
  if (a.value < 0) {
    diffBrepFail('Negative argument to dualSqrt');
  }
  const s = Math.sqrt(a.value);
  const inv2s = s > 1e-15 ? 0.5 / s : 0;
  const grad: Record<string, number> = {};
  const keys = Object.keys(a.grad);
  for (let i = 0; i < keys.length; i++) {
    grad[keys[i]] = a.grad[keys[i]] * inv2s;
  }
  return { value: s, grad };
}

export function dualSin(a: DualScalar): DualScalar {
  const c = Math.cos(a.value);
  const grad: Record<string, number> = {};
  const keys = Object.keys(a.grad);
  for (let i = 0; i < keys.length; i++) {
    grad[keys[i]] = a.grad[keys[i]] * c;
  }
  return { value: Math.sin(a.value), grad };
}

export function dualCos(a: DualScalar): DualScalar {
  const negS = -Math.sin(a.value);
  const grad: Record<string, number> = {};
  const keys = Object.keys(a.grad);
  for (let i = 0; i < keys.length; i++) {
    grad[keys[i]] = a.grad[keys[i]] * negS;
  }
  return { value: Math.cos(a.value), grad };
}

// ─── Expression & Origin Evaluators ──────────────────────────────────────────

export function diffBrepEvalExpr(
  expr: DifferentiableExpr,
  env: ReadonlyMap<string, InternalDual>,
  n: number,
): InternalDual {
  if (typeof expr === 'number') {
    if (!Number.isFinite(expr)) diffBrepFail('Non-finite numeric literal in expression');
    return diffBrepConst(expr, n);
  }
  if (typeof expr === 'string') {
    const found = env.get(expr);
    if (!found) diffBrepFail(`Unknown parameter '${expr}' in differentiable expression`);
    return found;
  }
  if ('arg' in expr) {
    if (expr.op === 'neg') return diffBrepNeg(diffBrepEvalExpr(expr.arg, env, n));
    if (expr.op === 'sqrt') return diffBrepSqrt(diffBrepEvalExpr(expr.arg, env, n));
    if (expr.op === 'sin') return diffBrepSin(diffBrepEvalExpr(expr.arg, env, n));
    if (expr.op === 'cos') return diffBrepCos(diffBrepEvalExpr(expr.arg, env, n));
    return diffBrepAbs(diffBrepEvalExpr(expr.arg, env, n));
  }
  const left = diffBrepEvalExpr(expr.left, env, n);
  const right = diffBrepEvalExpr(expr.right, env, n);
  if (expr.op === 'add') return diffBrepAdd(left, right);
  if (expr.op === 'sub') return diffBrepSub(left, right);
  if (expr.op === 'mul') return diffBrepMul(left, right);
  if (expr.op === 'div') return diffBrepDiv(left, right);
  if (expr.op === 'pow') return diffBrepPow(left, right);
  if (expr.op === 'min') return diffBrepMin(left, right);
  return diffBrepMax(left, right);
}

export function diffBrepEvalOrigin(
  origin: readonly [DifferentiableExpr, DifferentiableExpr, DifferentiableExpr] | undefined,
  env: ReadonlyMap<string, InternalDual>,
  n: number,
): InternalDualVec3 {
  if (!origin) return diffBrepVec3Const(0, 0, 0, n);
  return diffBrepVec3(
    diffBrepEvalExpr(origin[0], env, n),
    diffBrepEvalExpr(origin[1], env, n),
    diffBrepEvalExpr(origin[2], env, n),
  );
}
