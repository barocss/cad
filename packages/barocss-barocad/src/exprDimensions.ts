import type { BarocadParamUnit } from './types.js';

/**
 * Exact 3-component physical dimension exponent algebra `(L, A, M)` for BaroCAD expressions:
 * - `'scalar'`  <-> `(L = 0, A = 0, M = 0)`
 * - `'length'`  <-> `(L = 1, A = 0, M = 0)` (`mm`, `cm`, `m`, `in`)
 * - `'angle'`   <-> `(L = 0, A = 1, M = 0)` (`deg`, `rad`)
 * - `'mass'`    <-> `(L = 0, A = 0, M = 1)` (`g`, `kg`; canonical unit `g`)
 * - `` `compound:${L}:${A}` `` (when `M === 0`) or `` `compound:${L}:${A}:${M}` `` (when `M !== 0`)
 *   <-> arbitrary derived dimensions (`mm^2`, `mm*deg`, `g/mm^3`, `length^-1`, etc.)
 */
export type ExprCompoundDim = `compound:${number}:${number}` | `compound:${number}:${number}:${number}`;
export type ExprDim = 'scalar' | 'length' | 'angle' | 'mass' | ExprCompoundDim;

export interface DimExponents {
  readonly L: number;
  readonly A: number;
  readonly M: number;
}

export interface ExprScalarValue {
  readonly kind: 'scalar';
  readonly val: number;
  readonly dim: ExprDim;
  readonly unit?: BarocadParamUnit;
  readonly isDryParam?: boolean;
  /** True only when the expression's physical dimension (not merely its numeric value) is unknown during dry-run. */
  readonly isDryDim?: boolean;
  readonly isSentinel?: boolean;
}

export interface UnitSpec {
  readonly scale: number;
  readonly dim: ExprDim;
  readonly unit: BarocadParamUnit;
}

export interface ExprFuncSpec {
  readonly minArgs: number;
  readonly maxArgs: number;
  readonly eval: (args: readonly ExprScalarValue[], dryRun: boolean) => ExprScalarValue;
}

function snapExponent(v: number): number {
  const rounded = Math.round(v);
  if (Math.abs(v - rounded) <= 1e-7) {
    return rounded === 0 ? 0 : rounded;
  }
  const fixed = Number(v.toFixed(12));
  return fixed === 0 ? 0 : fixed;
}

export function isCompoundDim(dim: ExprDim): dim is ExprCompoundDim {
  return dim !== 'scalar' && dim !== 'length' && dim !== 'angle' && dim !== 'mass';
}

export function dimToExponents(dim: ExprDim): DimExponents {
  if (dim === 'scalar') return { L: 0, A: 0, M: 0 };
  if (dim === 'length') return { L: 1, A: 0, M: 0 };
  if (dim === 'angle') return { L: 0, A: 1, M: 0 };
  if (dim === 'mass') return { L: 0, A: 0, M: 1 };
  const parts = dim.split(':');
  return {
    L: Number(parts[1]),
    A: Number(parts[2]),
    M: parts.length >= 4 ? Number(parts[3]) : 0,
  };
}

export function exponentsToDim(L: number, A: number, M = 0): ExprDim {
  const nL = snapExponent(L);
  const nA = snapExponent(A);
  const nM = snapExponent(M);
  if (nL === 0 && nA === 0 && nM === 0) return 'scalar';
  if (nL === 1 && nA === 0 && nM === 0) return 'length';
  if (nL === 0 && nA === 1 && nM === 0) return 'angle';
  if (nL === 0 && nA === 0 && nM === 1) return 'mass';
  return nM === 0 ? `compound:${nL}:${nA}` : `compound:${nL}:${nA}:${nM}`;
}

export function formatDimLabel(dim: ExprDim): string {
  if (dim === 'scalar' || dim === 'length' || dim === 'angle' || dim === 'mass') return dim;
  const { L, A, M } = dimToExponents(dim);
  if (L === 1 && A === -1 && M === 0) return 'length/angle';
  if (L === -1 && A === 1 && M === 0) return 'angle/length';
  if (M === 1 && L === -3 && A === 0) return 'mass/length^3';
  if (M === 1 && L === -1 && A === 0) return 'mass/length';
  const fmtExp = (e: number): string => String(Number(e.toFixed(6)));
  const factors: string[] = [];
  if (L !== 0) factors.push(L === 1 ? 'length' : `length^${fmtExp(L)}`);
  if (A !== 0) factors.push(A === 1 ? 'angle' : `angle^${fmtExp(A)}`);
  if (M !== 0) factors.push(M === 1 ? 'mass' : `mass^${fmtExp(M)}`);
  return factors.length > 0 ? factors.join('*') : 'scalar';
}

/**
 * Combines two dimensions under `+`, `-`, `%`, comparisons, ternary branches, `min`/`max`, and `atan2`:
 * - Exact matching `(L, A)` always combines to itself (`(3mm)^2 + (4mm)^2 -> length^2`).
 * - First-order `'length'` or `'angle'` may coerce with dimensionless `'scalar'` (`10mm + 5 -> 15mm`).
 * - Compound dimensions (`length^2`, `length*angle`, `length/angle`, etc.) NEVER coerce with
 *   `'scalar'`, `'length'`, or `'angle'`.
 */
export function combineAdditiveDim(d1: ExprDim, d2: ExprDim, opLabel: string): ExprDim {
  if (d1 === d2) return d1;
  if (isCompoundDim(d1) || isCompoundDim(d2)) {
    throw new Error(
      `Dimension mismatch in "${opLabel}": cannot combine ${formatDimLabel(d1)} and ${formatDimLabel(d2)}`,
    );
  }
  if (d1 === 'scalar') return d2;
  if (d2 === 'scalar') return d1;
  throw new Error(`Dimension mismatch in "${opLabel}": cannot combine ${d1} and ${d2}`);
}

export function combineScalarAdditiveDimDetailed(
  a: ExprScalarValue,
  b: ExprScalarValue,
  opLabel: string,
): { readonly dim: ExprDim; readonly isDryDim: boolean } {
  if (a.isDryDim && b.isDryDim) {
    return { dim: 'scalar', isDryDim: true };
  }
  if (a.isDryDim) {
    return { dim: b.dim, isDryDim: b.dim === 'scalar' };
  }
  if (b.isDryDim) {
    return { dim: a.dim, isDryDim: a.dim === 'scalar' };
  }
  return { dim: combineAdditiveDim(a.dim, b.dim, opLabel), isDryDim: false };
}

export function combineScalarAdditiveDim(
  a: ExprScalarValue,
  b: ExprScalarValue,
  opLabel: string,
): ExprDim {
  return combineScalarAdditiveDimDetailed(a, b, opLabel).dim;
}

/**
 * Unifies additive dimensions across a variadic group of scalars while keeping unknown-dimension
 * dry-run parameters (`isDryDim`) out of the concrete accumulator so `[x, 10mm, 30deg]`,
 * `[x + 10mm, 30deg]`, and `min(x, 10mm, 30deg)` still catch concrete dimension conflicts.
 */
export function unifyScalarDims(
  scalars: readonly ExprScalarValue[],
  opLabel: string,
): {
  readonly dim: ExprDim;
  readonly unit?: BarocadParamUnit;
  readonly hasDryParam: boolean;
  readonly hasDryDim: boolean;
} {
  let concreteAcc: ExprScalarValue | undefined;
  let hasDryParam = false;
  let hasDryDim = false;
  for (const s of scalars) {
    if (s.isDryParam) hasDryParam = true;
    if (s.isDryDim) {
      hasDryDim = true;
      continue;
    }
    if (!concreteAcc) {
      concreteAcc = s;
    } else {
      const d = combineAdditiveDim(concreteAcc.dim, s.dim, opLabel);
      const u = combineUnitHint(concreteAcc, s, d);
      concreteAcc = mkScalar(0, d, u);
    }
  }
  if (!concreteAcc) {
    return {
      dim: scalars[0]?.dim ?? 'scalar',
      ...(scalars[0]?.unit ? { unit: scalars[0].unit } : {}),
      hasDryParam,
      hasDryDim,
    };
  }
  return {
    dim: concreteAcc.dim,
    ...(concreteAcc.unit ? { unit: concreteAcc.unit } : {}),
    hasDryParam,
    hasDryDim: hasDryDim && concreteAcc.dim === 'scalar',
  };
}

export function combineUnitHint(
  a: ExprScalarValue,
  b: ExprScalarValue,
  resultDim: ExprDim,
): BarocadParamUnit | undefined {
  if (resultDim === 'scalar' || isCompoundDim(resultDim)) return undefined;
  if (a.unit && !b.unit) return a.unit;
  if (b.unit && !a.unit) return b.unit;
  if (a.unit && b.unit && a.unit === b.unit) return a.unit;
  return undefined;
}

export function combineMulDim(d1: ExprDim, d2: ExprDim): ExprDim {
  const e1 = dimToExponents(d1);
  const e2 = dimToExponents(d2);
  return exponentsToDim(e1.L + e2.L, e1.A + e2.A, e1.M + e2.M);
}

export function combineDivDim(d1: ExprDim, d2: ExprDim): ExprDim {
  const e1 = dimToExponents(d1);
  const e2 = dimToExponents(d2);
  return exponentsToDim(e1.L - e2.L, e1.A - e2.A, e1.M - e2.M);
}

export function scaleDimExponents(baseDim: ExprDim, factor: number): ExprDim {
  if (baseDim === 'scalar') return 'scalar';
  const e = dimToExponents(baseDim);
  return exponentsToDim(e.L * factor, e.A * factor, e.M * factor);
}

export const mkScalar = (
  val: number,
  dim: ExprDim,
  unit?: BarocadParamUnit,
  isDryParam?: boolean,
  isDryDim?: boolean,
): ExprScalarValue => ({
  kind: 'scalar',
  val,
  dim,
  ...(unit && !isCompoundDim(dim) && dim !== 'scalar' ? { unit } : {}),
  ...(isDryParam ? { isDryParam: true } : {}),
  ...(isDryDim ? { isDryDim: true } : {}),
});

export const mkSentinelScalar = (): ExprScalarValue => ({
  kind: 'scalar',
  val: 1,
  dim: 'scalar',
  isSentinel: true,
});

function trigInputRadians(arg: ExprScalarValue, fnName: string): number {
  if (arg.dim !== 'scalar' && arg.dim !== 'angle') {
    throw new Error(
      `Dimension mismatch in ${fnName}(...): expected angle or scalar, got ${formatDimLabel(arg.dim)}`,
    );
  }
  return arg.dim === 'angle' ? (arg.val * Math.PI) / 180 : arg.val;
}

export const UNIT_SPECS: ReadonlyMap<string, UnitSpec> = new Map<string, UnitSpec>([
  ['mm', { scale: 1, dim: 'length', unit: 'mm' }],
  ['cm', { scale: 10, dim: 'length', unit: 'cm' }],
  ['m', { scale: 1000, dim: 'length', unit: 'm' }],
  ['in', { scale: 25.4, dim: 'length', unit: 'in' }],
  ['deg', { scale: 1, dim: 'angle', unit: 'deg' }],
  ['rad', { scale: 180 / Math.PI, dim: 'angle', unit: 'rad' }],
  ['g', { scale: 1, dim: 'mass', unit: 'g' }],
  ['kg', { scale: 1000, dim: 'mass', unit: 'kg' }],
]);

export const EXPR_FUNCS: ReadonlyMap<string, ExprFuncSpec> = new Map<string, ExprFuncSpec>([
  [
    'sin',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([x]) => {
        const r = trigInputRadians(x, 'sin');
        return mkScalar(Math.sin(r), 'scalar', undefined, x.isDryParam);
      },
    },
  ],
  [
    'cos',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([x]) => {
        const r = trigInputRadians(x, 'cos');
        return mkScalar(Math.cos(r), 'scalar', undefined, x.isDryParam);
      },
    },
  ],
  [
    'tan',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([x], dryRun) => {
        const r = trigInputRadians(x, 'tan');
        const c = Math.cos(r);
        if (Math.abs(c) < 1e-12) {
          if (dryRun) return mkScalar(0, 'scalar', undefined, true);
          throw new Error(`Domain error in tan(${x.val}): undefined at odd multiples of PI/2`);
        }
        return mkScalar(Math.sin(r) / c, 'scalar', undefined, x.isDryParam);
      },
    },
  ],
  [
    'asin',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([x], dryRun) => {
        if (x.dim !== 'scalar') {
          throw new Error(`Dimension mismatch in asin(...): expected scalar, got ${formatDimLabel(x.dim)}`);
        }
        if (x.val < -1 || x.val > 1) {
          if (dryRun) return mkScalar(0, 'scalar', undefined, true);
          throw new Error(`Domain error in asin(${x.val}): argument must be in [-1, 1]`);
        }
        return mkScalar(Math.asin(x.val), 'scalar', undefined, x.isDryParam);
      },
    },
  ],
  [
    'acos',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([x], dryRun) => {
        if (x.dim !== 'scalar') {
          throw new Error(`Dimension mismatch in acos(...): expected scalar, got ${formatDimLabel(x.dim)}`);
        }
        if (x.val < -1 || x.val > 1) {
          if (dryRun) return mkScalar(0, 'scalar', undefined, true);
          throw new Error(`Domain error in acos(${x.val}): argument must be in [-1, 1]`);
        }
        return mkScalar(Math.acos(x.val), 'scalar', undefined, x.isDryParam);
      },
    },
  ],
  [
    'atan2',
    {
      minArgs: 2,
      maxArgs: 2,
      eval: ([y, x]) => {
        combineScalarAdditiveDim(y, x, 'atan2');
        return mkScalar(Math.atan2(y.val, x.val), 'scalar', undefined, y.isDryParam || x.isDryParam);
      },
    },
  ],
  [
    'sqrt',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([x], dryRun) => {
        const outDim = scaleDimExponents(x.dim, 0.5);
        if (x.val < 0) {
          if (dryRun) return mkScalar(1, outDim, undefined, true, x.isDryDim);
          throw new Error(`Domain error in sqrt(${x.val}): argument must be >= 0`);
        }
        return mkScalar(Math.sqrt(x.val), outDim, undefined, x.isDryParam, x.isDryDim);
      },
    },
  ],
  ['abs', { minArgs: 1, maxArgs: 1, eval: ([x]) => mkScalar(Math.abs(x.val), x.dim, x.unit, x.isDryParam, x.isDryDim) }],
  [
    'min',
    {
      minArgs: 1,
      maxArgs: Infinity,
      eval: (xs) => {
        const unified = unifyScalarDims(xs, 'min');
        return mkScalar(
          Math.min(...xs.map((a) => a.val)),
          unified.dim,
          xs[0].unit ?? unified.unit,
          unified.hasDryParam,
          unified.hasDryDim,
        );
      },
    },
  ],
  [
    'max',
    {
      minArgs: 1,
      maxArgs: Infinity,
      eval: (xs) => {
        const unified = unifyScalarDims(xs, 'max');
        return mkScalar(
          Math.max(...xs.map((a) => a.val)),
          unified.dim,
          xs[0].unit ?? unified.unit,
          unified.hasDryParam,
          unified.hasDryDim,
        );
      },
    },
  ],
  ['floor', { minArgs: 1, maxArgs: 1, eval: ([x]) => mkScalar(Math.floor(x.val), x.dim, x.unit, x.isDryParam, x.isDryDim) }],
  ['ceil', { minArgs: 1, maxArgs: 1, eval: ([x]) => mkScalar(Math.ceil(x.val), x.dim, x.unit, x.isDryParam, x.isDryDim) }],
  ['round', { minArgs: 1, maxArgs: 1, eval: ([x]) => mkScalar(Math.round(x.val), x.dim, x.unit, x.isDryParam, x.isDryDim) }],
  [
    'rad',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([deg]) => {
        if (deg.dim !== 'scalar' && deg.dim !== 'angle') {
          throw new Error(`Dimension mismatch in rad(...): expected angle or scalar, got ${formatDimLabel(deg.dim)}`);
        }
        return mkScalar((deg.val * Math.PI) / 180, 'scalar', undefined, deg.isDryParam);
      },
    },
  ],
  [
    'deg',
    {
      minArgs: 1,
      maxArgs: 1,
      eval: ([rad]) => {
        if (rad.dim !== 'scalar' && rad.dim !== 'angle') {
          throw new Error(`Dimension mismatch in deg(...): expected angle or scalar, got ${formatDimLabel(rad.dim)}`);
        }
        // Return typed 'angle' (canonical degrees) so `sin(deg(acos(x)))` and `rot=[0, -deg(acos(x)), 0]`
        // stay consistent without re-interpreting degree values as radians. Use `deg(x) / 1deg` for raw scalar.
        const val = rad.dim === 'angle' ? rad.val : (rad.val * 180) / Math.PI;
        return mkScalar(val, 'angle', 'deg', rad.isDryParam);
      },
    },
  ],
  [
    'pow',
    {
      minArgs: 2,
      maxArgs: 2,
      eval: ([base, exp], dryRun) => {
        if (exp.dim !== 'scalar') {
          throw new Error(`Dimension mismatch in pow(...): exponent must be scalar, got ${formatDimLabel(exp.dim)}`);
        }
        if (exp.isDryParam) {
          return mkScalar(1, base.dim, undefined, true, true);
        }
        const outDim = scaleDimExponents(base.dim, exp.val);
        const res = Math.pow(base.val, exp.val);
        if (!Number.isFinite(res)) {
          if (dryRun) return mkScalar(1, outDim, undefined, true, base.isDryDim);
          throw new Error(`Domain error in pow(${base.val}, ${exp.val})`);
        }
        return mkScalar(res, outDim, outDim === base.dim ? base.unit : undefined, base.isDryParam, base.isDryDim);
      },
    },
  ],
]);
