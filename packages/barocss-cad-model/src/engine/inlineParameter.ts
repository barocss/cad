import {
  parseSafeExpression,
  SAFE_EXPR_CONSTANTS,
  type SafeExprAst,
} from '@barocss/cad';
import type { StudioDoc } from '../doc/types';
import {
  dimFromExpression,
  isReservedParameterIdentifier,
  singleParameterOfDim,
  splitInlineParamAssignment,
} from '../doc/dim';
import { collectDrivenEntries } from './drivenDimensions';
import {
  addParameters,
  PARAMETER_NAME,
  renameParameter,
  setParameterExpression,
  withParameters,
} from './parameters';
import { refusal } from './refusal';
import { evaluateParameterExpressions, expressionParameterNames } from './parameterUsages';

export type DimensionUnitKind = 'linear' | 'angle' | 'unitless';

export type InlineInputErrorCode =
  | 'SYNTAX'
  | 'PARAMETER_NAME'
  | 'PARAMETER_EXISTS'
  | 'RESERVED_NAME'
  | 'DRIVEN_COLLISION'
  | 'UNKNOWN_IDENTIFIER'
  | 'UNIT_MISMATCH'
  | 'PARAMETER_CYCLE'
  | 'VALUE'
  | 'EVALUATION';

export type InlineParamDefinitionAction = 'create' | 'rename' | 'update-self' | 'update';

export interface InlineParameterAssignment {
  name: string;
  value: number;
  /** Symbolic formula normalized to document units (mm / °), or null when RHS is a plain constant. */
  expr: string | null;
  isUpdate: boolean;
  references: string[];
}

export interface InlineParamDefinitionAssignment extends InlineParameterAssignment {
  action: InlineParamDefinitionAction;
  /** Set when `action === 'rename'` (existing owned parameter renamed in place). */
  renameFrom?: string;
  inferredUnit: DimensionUnitKind;
  /** Canonical expression bound to the target input (the assigned parameter name). */
  targetBindingExpr: string;
}

export type InlineInputParseResult =
  | { kind: 'empty'; error: string }
  | { kind: 'error'; code: InlineInputErrorCode; error: string }
  | { kind: 'number'; value: number }
  | { kind: 'expr'; value: number; expr: string; references: string[] }
  | ({ kind: 'assign' } & InlineParameterAssignment);

export type InlineParamDefinitionResult =
  | { kind: 'empty'; error: string }
  | { kind: 'error'; code: InlineInputErrorCode; error: string }
  | { kind: 'number'; value: number; inferredUnit: DimensionUnitKind }
  | { kind: 'expr'; value: number; expr: string; references: string[]; inferredUnit: DimensionUnitKind }
  | ({ kind: 'assign' } & InlineParamDefinitionAssignment);

export interface InlineParameterContext {
  doc: Pick<StudioDoc, 'parameters' | 'parameterExpressions' | 'drivenDimensions' | 'nodes'>;
  unitKind: DimensionUnitKind;
  /** Parameter already bound directly to the edited field (used for cycle & self-reference detection). */
  targetParameterName?: string | null;
  extraParameters?: Readonly<Record<string, number>>;
  extraExpressions?: Readonly<Record<string, string>>;
  refUnits?: Readonly<Record<string, DimensionUnitKind>>;
  allowZero?: boolean;
  allowNegative?: boolean;
}

export interface InlineParamDefinitionContext {
  doc: Pick<StudioDoc, 'parameters' | 'parameterExpressions' | 'drivenDimensions' | 'nodes'>;
  /** Target dimensional unit or `'auto'` to infer from expression literals (default `'auto'`). */
  unitKind?: DimensionUnitKind | 'auto';
  /** Existing parameter owned by the edited dimension/field (e.g. `d7`); assigning a new name renames it cleanly. */
  ownedParameterName?: string | null;
  /** Alias for `ownedParameterName` for compatibility with `InlineParameterContext`. */
  targetParameterName?: string | null;
  /** When `false` (default), assigning to an already-existing unrelated user parameter refuses with `PARAMETER_EXISTS`. */
  allowExistingUserParam?: boolean;
  extraParameters?: Readonly<Record<string, number>>;
  extraExpressions?: Readonly<Record<string, string>>;
  refUnits?: Readonly<Record<string, DimensionUnitKind>>;
  allowZero?: boolean;
  allowNegative?: boolean;
}

const LINEAR_UNIT_FACTORS: Readonly<Record<string, number>> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  inch: 25.4,
  inches: 25.4,
  '"': 25.4,
  ft: 304.8,
};
const ANGLE_UNIT_FACTORS: Readonly<Record<string, number>> = {
  deg: 1,
  '°': 1,
  rad: 180 / Math.PI,
};
const PURE_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const UNIT_LITERAL_RE = /(\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\s*(mm|cm|m|inches|inch|in|ft|deg|rad|°|")(?![A-Za-z0-9_])/gi;
const TRAILING_OUTER_UNIT_RE = /^\s*(.+?)(?:(?:\s+|(?<=\)))(mm|cm|m|inches|inch|in|ft|deg|rad)|\s*(°|"))\s*$/i;
const ASSIGNMENT_RE = /^([^=<>!]+)=(?!=)(.+)$/;
const PARSE_EXPR_OPTIONS = { maxLength: 256, maxTokens: 96, maxDepth: 16 } as const;
const TRIG_FN_MAP: Readonly<Record<string, (x: number) => number>> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: x => (Math.abs(Math.cos(x)) <= 1e-12 ? NaN : Math.tan(x)),
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
};

const ERR_EMPTY_PARAM_NAME = { ok: false, code: 'PARAMETER_NAME', error: 'Enter a parameter name before "=".' } as const;
const ERR_EMPTY_EXPR = { ok: false, code: 'SYNTAX', error: 'Enter a value or expression.' } as const;
const ERR_ADD_UNIT_MISMATCH = { ok: false, code: 'UNIT_MISMATCH', error: 'Incompatible units in expression: cannot combine linear and angle values.' } as const;
const ERR_MUL_UNIT_MISMATCH = { ok: false, code: 'UNIT_MISMATCH', error: 'Incompatible units in multiplication.' } as const;
const ERR_MUL_ANGLES = { ok: false, code: 'UNIT_MISMATCH', error: 'Cannot multiply two angle values.' } as const;
const ERR_DIV_ZERO = { ok: false, code: 'EVALUATION', error: 'Cannot divide by zero.' } as const;
const ERR_DIV_UNIT_MISMATCH = { ok: false, code: 'UNIT_MISMATCH', error: 'Incompatible units in division.' } as const;
const ERR_EXP_UNIT_MISMATCH = { ok: false, code: 'UNIT_MISMATCH', error: 'Exponent must be unitless.' } as const;
const ERR_OUT_OF_RANGE = { ok: false, code: 'EVALUATION', error: 'Result is out of range.' } as const;
const ERR_UNSUPPORTED_OP = { ok: false, code: 'SYNTAX', error: 'Unsupported operator.' } as const;
const ERR_EMPTY_INPUT = { kind: 'empty', error: 'Enter a numeric value or expression.' } as const;

type EvalUnit = DimensionUnitKind | 'neutral';

interface TaggedLiteral {
  token: string;
  value: number;
  unit: 'linear' | 'angle';
  normalized: string;
}

export {
  dimFromExpression,
  isReservedParameterIdentifier,
  singleParameterOfDim,
  splitInlineParamAssignment,
};

/** Validate a user parameter identifier for inline `name = expr` creation/update. */
export function validateInlineParameterName(
  doc: Pick<StudioDoc, 'parameters' | 'drivenDimensions' | 'nodes'>,
  rawName: string,
  options?: { allowExistingUserParam?: boolean },
): { ok: true; name: string } | { ok: false; code: InlineInputErrorCode; error: string } {
  const name = rawName.trim();
  if (!name) {
    return ERR_EMPTY_PARAM_NAME;
  }
  if (!PARAMETER_NAME.test(name)) {
    return {
      ok: false,
      code: 'PARAMETER_NAME',
      error: `Invalid parameter name "${name}". Use letters, digits, or "_", starting with a letter or "_".`,
    };
  }
  if (isReservedParameterIdentifier(name)) {
    return {
      ok: false,
      code: 'RESERVED_NAME',
      error: `"${name}" is a reserved constant, function, or unit name.`,
    };
  }
  const drivenNames = new Set(collectDrivenEntries({ ...doc, parameters: {} } as StudioDoc).map(e => e.name));
  if (drivenNames.has(name)) {
    return {
      ok: false,
      code: 'DRIVEN_COLLISION',
      error: `"${name}" is already used by a driven dimension.`,
    };
  }
  if (options?.allowExistingUserParam === false && Object.hasOwn(doc.parameters, name)) {
    return {
      ok: false,
      code: 'PARAMETER_EXISTS',
      error: `Parameter "${name}" already exists. Reference it by entering "${name}" alone or choose a different name.`,
    };
  }
  return { ok: true, name };
}

function roundValue(v: number): number {
  const rounded = Math.round(v * 1e9) / 1e9;
  return rounded === 0 ? 0 : rounded;
}

function preprocessUnitLiterals(src: string): {
  rewritten: string;
  literals: Map<string, TaggedLiteral>;
  hasUnits: boolean;
} {
  const literals = new Map<string, TaggedLiteral>();
  let idx = 0;
  let hasUnits = false;
  const rewritten = src.replace(UNIT_LITERAL_RE, (full, _num, unitRaw, offset, whole) => {
    // Do not split identifier prefixes like `x1mm` if preceded by an identifier char without whitespace
    if (offset > 0 && /[A-Za-z0-9_.]/.test(whole[offset - 1])) {
      return full;
    }
    const unitPart = String(unitRaw);
    const unitKey = unitPart.toLowerCase();
    const numStr = full.slice(0, full.length - unitPart.length).trim();
    const numeric = Number(numStr);
    if (!Number.isFinite(numeric)) return full;
    hasUnits = true;
    const isLinear = Object.hasOwn(LINEAR_UNIT_FACTORS, unitKey);
    const factor = isLinear ? LINEAR_UNIT_FACTORS[unitKey] : ANGLE_UNIT_FACTORS[unitKey];
    const scaled = roundValue(numeric * factor);
    const token = `__cad_unit_${idx++}`;
    literals.set(token, {
      token,
      value: scaled,
      unit: isLinear ? 'linear' : 'angle',
      normalized: String(scaled),
    });
    return token;
  });
  return { rewritten, literals, hasUnits };
}

function astToNormalizedExpr(
  node: SafeExprAst,
  literals: ReadonlyMap<string, TaggedLiteral>,
  argUnits?: ReadonlyMap<SafeExprAst, EvalUnit>,
): string {
  switch (node.kind) {
    case 'num':
      return String(node.value);
    case 'id': {
      const lit = literals.get(node.name);
      return lit ? lit.normalized : node.name;
    }
    case 'neg': {
      const inner = astToNormalizedExpr(node.arg, literals, argUnits);
      return node.arg.kind === 'bin' ? `-(${inner})` : `-${inner}`;
    }
    case 'bin': {
      const l = astToNormalizedExpr(node.left, literals, argUnits);
      const r = astToNormalizedExpr(node.right, literals, argUnits);
      const ls = node.left.kind === 'bin' ? `(${l})` : l;
      const rs = node.right.kind === 'bin' ? `(${r})` : r;
      return `${ls} ${node.op} ${rs}`;
    }
    case 'call': {
      const args = node.args.map(a => {
        const s = astToNormalizedExpr(a, literals, argUnits);
        if (
          (node.name === 'sin' || node.name === 'cos' || node.name === 'tan'
            || node.name === 'sinh' || node.name === 'cosh' || node.name === 'tanh')
          && argUnits?.get(a) === 'angle'
        ) {
          return `((${s}) * pi / 180)`;
        }
        return s;
      });
      return `${node.name}(${args.join(', ')})`;
    }
  }
}

function combineAdditiveUnit(a: EvalUnit, b: EvalUnit): EvalUnit | null {
  if ((a === 'linear' && b === 'angle') || (a === 'angle' && b === 'linear')) return null;
  if (a === b) return a;
  if (a === 'neutral') return b;
  if (b === 'neutral') return a;
  if (a === 'unitless') return b;
  if (b === 'unitless') return a;
  return a;
}

function checkUnitCompatibility(resultUnit: EvalUnit, target: DimensionUnitKind | 'auto'): string | null {
  if (target === 'auto') return null;
  if (target === 'linear' && resultUnit === 'angle') {
    return 'Incompatible unit: angle cannot be used for a linear (mm) dimension.';
  }
  if (target === 'angle' && resultUnit === 'linear') {
    return 'Incompatible unit: length cannot be used for an angle (°) dimension.';
  }
  if (target === 'unitless' && (resultUnit === 'linear' || resultUnit === 'angle')) {
    return 'Incompatible unit: expected a unitless value.';
  }
  return null;
}

function inferDimensionUnit(resultUnit: EvalUnit, target: DimensionUnitKind | 'auto'): DimensionUnitKind {
  if (resultUnit === 'linear' || resultUnit === 'angle') return resultUnit;
  if (resultUnit === 'unitless') return 'unitless';
  return target === 'auto' ? 'unitless' : target;
}

function validateDomainValue(
  value: number,
  options: { unitKind: DimensionUnitKind | 'auto'; allowZero?: boolean; allowNegative?: boolean },
): string | null {
  if (!Number.isFinite(value)) return 'Result must be a finite number.';
  if (options.unitKind === 'angle' || options.allowNegative) {
    if (options.allowZero === false && value === 0) return 'Value cannot be zero.';
    return null;
  }
  if (value < 0) return 'Value must be positive.';
  if (!options.allowZero && value === 0) return 'Value must be greater than zero.';
  return null;
}

/**
 * Evaluate a formula/value expression with embedded unit literals (`mm`, `cm`, `m`, `in`, `ft`, `deg`, `rad`, `°`)
 * and check dimensional compatibility against `options.unitKind`.
 */
export function evaluateInlineExpression(
  raw: string,
  scope: Readonly<Record<string, number>>,
  options: {
    unitKind: DimensionUnitKind | 'auto';
    refUnits?: Readonly<Record<string, DimensionUnitKind>>;
    allowZero?: boolean;
    allowNegative?: boolean;
  },
):
  | {
      ok: true;
      value: number;
      normalizedExpr: string;
      references: string[];
      isSymbolic: boolean;
      unit: EvalUnit;
    }
  | { ok: false; code: InlineInputErrorCode; error: string } {
  const text = raw.trim();
  if (!text) {
    return ERR_EMPTY_EXPR;
  }
  // Handle parenthesized or identifier/formula expressions with a trailing outer unit suffix like `(pi / 2) rad` or `W in`.
  const unitLitScan = new RegExp(UNIT_LITERAL_RE.source, 'i');
  const preCheckDirect = !text.startsWith('__cad_unit_') && !unitLitScan.test(text) ? TRAILING_OUTER_UNIT_RE.exec(text) : null;
  const outerUnitRaw = preCheckDirect ? (preCheckDirect[2] ?? preCheckDirect[3]) : undefined;
  if (preCheckDirect && outerUnitRaw) {
    const innerText = preCheckDirect[1].trim();
    const outerUnit = outerUnitRaw.toLowerCase();
    const isLinearOuter = Object.hasOwn(LINEAR_UNIT_FACTORS, outerUnit);
    const factor = isLinearOuter ? LINEAR_UNIT_FACTORS[outerUnit] : ANGLE_UNIT_FACTORS[outerUnit];
    const outerKind: 'linear' | 'angle' = isLinearOuter ? 'linear' : 'angle';
    const unitMismatch = checkUnitCompatibility(outerKind, options.unitKind);
    if (unitMismatch) return { ok: false, code: 'UNIT_MISMATCH', error: unitMismatch };
    const innerParsed = parseSafeExpression(innerText, PARSE_EXPR_OPTIONS);
    if (innerParsed) {
      const innerEval = evaluateInlineExpression(innerText, scope, {
        ...options,
        unitKind: 'unitless',
      });
      if (innerEval.ok) {
        const val = roundValue(innerEval.value * factor);
        const domainError = validateDomainValue(val, options);
        if (domainError) return { ok: false, code: 'VALUE', error: domainError };
        return {
          ok: true,
          value: val,
          normalizedExpr: innerEval.isSymbolic ? `(${innerEval.normalizedExpr}) * ${roundValue(factor)}` : String(val),
          references: innerEval.references,
          isSymbolic: innerEval.isSymbolic,
          unit: outerKind,
        };
      }
    }
  }
  const { rewritten, literals, hasUnits } = preprocessUnitLiterals(text);
  const parsed = parseSafeExpression(rewritten, PARSE_EXPR_OPTIONS);
  if (!parsed) {
    return { ok: false, code: 'SYNTAX', error: `Invalid expression syntax: "${text}".` };
  }

  const references: string[] = [];
  const seenRefs = new Set<string>();
  const argUnits = new Map<SafeExprAst, EvalUnit>();
  let hasTrigOrFn = false;
  let hasConstants = false;

  const evalNode = (
    node: SafeExprAst,
  ): { ok: true; value: number; unit: EvalUnit } | { ok: false; code: InlineInputErrorCode; error: string } => {
    switch (node.kind) {
      case 'num':
        return { ok: true, value: node.value, unit: 'neutral' };
      case 'id': {
        const lit = literals.get(node.name);
        if (lit) return { ok: true, value: lit.value, unit: lit.unit };
        if (Object.hasOwn(SAFE_EXPR_CONSTANTS, node.name)) {
          hasConstants = true;
          return { ok: true, value: SAFE_EXPR_CONSTANTS[node.name], unit: 'neutral' };
        }
        if (Object.hasOwn(LINEAR_UNIT_FACTORS, node.name) || Object.hasOwn(ANGLE_UNIT_FACTORS, node.name)) {
          return {
            ok: false,
            code: 'SYNTAX',
            error: `Unit "${node.name}" must follow a number (for example "10 ${node.name}").`,
          };
        }
        if (!Object.hasOwn(scope, node.name)) {
          return {
            ok: false,
            code: 'UNKNOWN_IDENTIFIER',
            error: `Unknown parameter "${node.name}".`,
          };
        }
        if (!seenRefs.has(node.name)) {
          seenRefs.add(node.name);
          references.push(node.name);
        }
        const val = scope[node.name];
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          return { ok: false, code: 'EVALUATION', error: `Parameter "${node.name}" is not finite.` };
        }
        return { ok: true, value: val, unit: options.refUnits?.[node.name] ?? 'neutral' };
      }
      case 'neg': {
        const inner = evalNode(node.arg);
        if (!inner.ok) return inner;
        return { ok: true, value: -inner.value, unit: inner.unit };
      }
      case 'bin': {
        const left = evalNode(node.left);
        if (!left.ok) return left;
        const right = evalNode(node.right);
        if (!right.ok) return right;
        if (node.op === '+' || node.op === '-') {
          const combined = combineAdditiveUnit(left.unit, right.unit);
          if (!combined) {
            return ERR_ADD_UNIT_MISMATCH;
          }
          return {
            ok: true,
            value: node.op === '+' ? left.value + right.value : left.value - right.value,
            unit: combined,
          };
        }
        if (node.op === '*') {
          if ((left.unit === 'linear' && right.unit === 'angle') || (left.unit === 'angle' && right.unit === 'linear')) {
            return ERR_MUL_UNIT_MISMATCH;
          }
          if (left.unit === 'angle' && right.unit === 'angle') {
            return ERR_MUL_ANGLES;
          }
          const unit = left.unit === 'linear' || right.unit === 'linear'
            ? 'linear'
            : left.unit === 'angle' || right.unit === 'angle'
              ? 'angle'
              : left.unit === 'unitless' || right.unit === 'unitless'
                ? 'unitless'
                : 'neutral';
          return { ok: true, value: left.value * right.value, unit };
        }
        if (node.op === '/') {
          if (right.value === 0) {
            return ERR_DIV_ZERO;
          }
          if ((left.unit === 'linear' && right.unit === 'angle') || (left.unit === 'angle' && right.unit === 'linear')) {
            return ERR_DIV_UNIT_MISMATCH;
          }
          let unit: EvalUnit = 'neutral';
          if ((left.unit === 'linear' && right.unit === 'linear') || (left.unit === 'angle' && right.unit === 'angle')) {
            unit = 'unitless';
          } else if (left.unit !== 'neutral') {
            unit = left.unit;
          } else if (right.unit !== 'neutral') {
            unit = right.unit;
          }
          return { ok: true, value: left.value / right.value, unit };
        }
        if (node.op === '^') {
          if (right.unit === 'linear' || right.unit === 'angle') {
            return ERR_EXP_UNIT_MISMATCH;
          }
          const val = Math.pow(left.value, right.value);
          if (!Number.isFinite(val)) return ERR_OUT_OF_RANGE;
          return { ok: true, value: val, unit: left.unit };
        }
        return ERR_UNSUPPORTED_OP;
      }
      case 'call': {
        hasTrigOrFn = true;
        const evalArgs: { value: number; unit: EvalUnit; ast: SafeExprAst }[] = [];
        for (const a of node.args) {
          const r = evalNode(a);
          if (!r.ok) return r;
          argUnits.set(a, r.unit);
          evalArgs.push({ value: r.value, unit: r.unit, ast: a });
        }
        const fnName = node.name;
        if (fnName === 'sin' || fnName === 'cos' || fnName === 'tan' || fnName === 'sinh' || fnName === 'cosh' || fnName === 'tanh') {
          if (evalArgs.length !== 1) return { ok: false, code: 'SYNTAX', error: `${fnName}() expects 1 argument.` };
          if (evalArgs[0].unit === 'linear') {
            return { ok: false, code: 'UNIT_MISMATCH', error: `${fnName}() expects an angle or dimensionless operand.` };
          }
          const rad = evalArgs[0].unit === 'angle' ? (evalArgs[0].value * Math.PI) / 180 : evalArgs[0].value;
          const val = TRIG_FN_MAP[fnName](rad);
          if (!Number.isFinite(val)) return { ok: false, code: 'EVALUATION', error: `${fnName}() evaluated to a non-finite result.` };
          return { ok: true, value: val, unit: 'neutral' };
        }
        if (fnName === 'min' || fnName === 'max' || fnName === 'hypot') {
          let domUnit: EvalUnit = 'neutral';
          for (const a of evalArgs) {
            const c = combineAdditiveUnit(domUnit, a.unit);
            if (!c) return { ok: false, code: 'UNIT_MISMATCH', error: `Incompatible units inside ${fnName}().` };
            domUnit = c;
          }
          const vals = evalArgs.map(a => a.value);
          const val = fnName === 'min' ? Math.min(...vals) : fnName === 'max' ? Math.max(...vals) : Math.hypot(...vals);
          return Number.isFinite(val)
            ? { ok: true, value: val, unit: domUnit }
            : { ok: false, code: 'EVALUATION', error: `${fnName}() evaluated to a non-finite result.` };
        }
        if (fnName === 'abs' || fnName === 'round' || fnName === 'floor' || fnName === 'ceil') {
          if (evalArgs.length !== 1) return { ok: false, code: 'SYNTAX', error: `${fnName}() expects 1 argument.` };
          const x = evalArgs[0].value;
          const val = fnName === 'abs' ? Math.abs(x) : fnName === 'round' ? Math.round(x) : fnName === 'floor' ? Math.floor(x) : Math.ceil(x);
          return { ok: true, value: val, unit: evalArgs[0].unit };
        }
        if (fnName === 'sqrt' || fnName === 'sign' || fnName === 'clamp' || fnName === 'pow' || fnName === 'log' || fnName === 'log10' || fnName === 'exp' || fnName === 'asin' || fnName === 'acos' || fnName === 'atan' || fnName === 'atan2') {
          const vals = evalArgs.map(a => a.value);
          let val = NaN;
          switch (fnName) {
            case 'sqrt': val = vals.length === 1 ? Math.sqrt(vals[0]) : NaN; break;
            case 'sign': val = vals.length === 1 ? Math.sign(vals[0]) : NaN; break;
            case 'clamp': val = vals.length === 3 ? Math.min(Math.max(vals[0], vals[1]), vals[2]) : NaN; break;
            case 'pow': val = vals.length === 2 ? Math.pow(vals[0], vals[1]) : NaN; break;
            case 'log': val = vals.length === 1 ? Math.log(vals[0]) : NaN; break;
            case 'log10': val = vals.length === 1 ? Math.log10(vals[0]) : NaN; break;
            case 'exp': val = vals.length === 1 ? Math.exp(vals[0]) : NaN; break;
            case 'asin': val = vals.length === 1 ? Math.asin(vals[0]) : NaN; break;
            case 'acos': val = vals.length === 1 ? Math.acos(vals[0]) : NaN; break;
            case 'atan': val = vals.length === 1 ? Math.atan(vals[0]) : NaN; break;
            case 'atan2': val = vals.length === 2 ? Math.atan2(vals[0], vals[1]) : NaN; break;
          }
          if (!Number.isFinite(val)) return { ok: false, code: 'EVALUATION', error: `${fnName}() evaluated to a non-finite result.` };
          return { ok: true, value: val, unit: fnName === 'clamp' ? evalArgs[0].unit : 'neutral' };
        }
        return { ok: false, code: 'SYNTAX', error: `Unsupported function "${fnName}".` };
      }
    }
  };

  const evaluated = evalNode(parsed.ast);
  if (!evaluated.ok) return evaluated;
  const unitError = checkUnitCompatibility(evaluated.unit, options.unitKind);
  if (unitError) return { ok: false, code: 'UNIT_MISMATCH', error: unitError };
  const isSymbolic = references.length > 0 || hasTrigOrFn || hasConstants;
  const isPlainNumericLiteral =
    !isSymbolic
    && !hasUnits
    && (parsed.ast.kind === 'num' || (parsed.ast.kind === 'neg' && parsed.ast.arg.kind === 'num'));
  const value = isPlainNumericLiteral ? evaluated.value : roundValue(evaluated.value);
  const domainError = validateDomainValue(value, options);
  if (domainError) return { ok: false, code: 'VALUE', error: domainError };
  const normalizedExpr = isSymbolic
    ? (hasUnits || hasTrigOrFn ? astToNormalizedExpr(parsed.ast, literals, argUnits) : text)
    : String(value);

  return {
    ok: true,
    value,
    normalizedExpr,
    references,
    isSymbolic,
    unit: evaluated.unit,
  };
}

function extractRhsIdentifiers(rawRhs: string): string[] {
  const trimmed = rawRhs.trim();
  if (!trimmed) return [];
  const unitLitScan = new RegExp(UNIT_LITERAL_RE.source, 'i');
  const outer = !trimmed.startsWith('__cad_unit_') && !unitLitScan.test(trimmed) ? TRAILING_OUTER_UNIT_RE.exec(trimmed) : null;
  const candidate = outer && (outer[2] ?? outer[3]) ? outer[1].trim() : trimmed;
  const { rewritten, literals } = preprocessUnitLiterals(candidate);
  const parsed = parseSafeExpression(rewritten, PARSE_EXPR_OPTIONS);
  if (!parsed) return [];
  return parsed.params.filter(id => !literals.has(id));
}

function detectAssignmentCycle(
  doc: Pick<StudioDoc, 'parameters' | 'parameterExpressions' | 'drivenDimensions' | 'nodes'>,
  assignedName: string,
  rhsExpr: string | null,
  rhsRefs: readonly string[],
  extraParameters?: Readonly<Record<string, number>>,
  extraExpressions?: Readonly<Record<string, string>>,
  targetParameterName?: string | null,
  renameFrom?: string | null,
): string | null {
  if (rhsRefs.includes(assignedName)) {
    return `Circular dependency: "${assignedName}" cannot reference itself.`;
  }
  if (renameFrom && rhsRefs.includes(renameFrom)) {
    return `Circular dependency: "${assignedName}" (renaming "${renameFrom}") cannot reference "${renameFrom}".`;
  }
  const mergedParams: Record<string, number> = {
    ...doc.parameters,
    ...(extraParameters ?? {}),
    [assignedName]: Object.hasOwn(doc.parameters, assignedName) ? doc.parameters[assignedName] : 1,
  };
  const mergedExprs: Record<string, string> = {
    ...(doc.parameterExpressions ?? {}),
    ...(extraExpressions ?? {}),
  };
  if (renameFrom && renameFrom !== assignedName) {
    // Simulate rewriting existing expressions from `renameFrom` -> `assignedName` for cycle detection.
    delete mergedExprs[renameFrom];
    for (const [k, expr] of Object.entries({ ...mergedExprs })) {
      const deps = expressionParameterNames(expr);
      if (deps.includes(renameFrom)) {
        mergedExprs[k] = expr.replace(new RegExp(`\\b${renameFrom}\\b`, 'g'), assignedName);
      }
    }
  }
  if (rhsExpr !== null) mergedExprs[assignedName] = rhsExpr;
  else delete mergedExprs[assignedName];

  try {
    evaluateParameterExpressions(mergedParams, mergedExprs, {});
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }

  if (targetParameterName && targetParameterName !== assignedName && rhsRefs.includes(targetParameterName)) {
    return `Circular dependency: field bound to "${targetParameterName}" cannot assign "${assignedName}" referencing "${targetParameterName}".`;
  }
  return null;
}

function detectFormulaCycle(
  doc: Pick<StudioDoc, 'parameters' | 'parameterExpressions' | 'drivenDimensions' | 'nodes'>,
  targetParameterName: string | null | undefined,
  refs: readonly string[],
  extraExpressions?: Readonly<Record<string, string>>,
): string | null {
  if (!targetParameterName) return null;
  if (refs.includes(targetParameterName)) {
    return `Circular dependency: "${targetParameterName}" cannot reference itself.`;
  }
  // Check if any referenced parameter transitively depends on `targetParameterName`
  const exprs: Record<string, string> = {
    ...(doc.parameterExpressions ?? {}),
    ...(extraExpressions ?? {}),
  };
  const visited = new Set<string>();
  const stack = [...refs];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === targetParameterName) {
      return `Circular dependency: "${refs[0]}" depends on "${targetParameterName}".`;
    }
    if (visited.has(cur)) continue;
    visited.add(cur);
    const expr = exprs[cur];
    if (!expr) continue;
    for (const dep of expressionParameterNames(expr)) stack.push(dep);
  }
  return null;
}

/**
 * Parse inline dimension or feature-field text (`name = expr`, `=expr`, `expr`, or plain number)
 * with identifier syntax, reserved-word, driven-collision, cycle, and unit validation.
 */
export function parseInlineParameterInput(
  raw: string,
  context: InlineParameterContext,
): InlineInputParseResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return ERR_EMPTY_INPUT;
  }

  // Strip a single optional leading '=' (common in SketchPanel expression promotion) while still allowing '=name = expr'
  const strippedLeadingEq = trimmed.startsWith('=') ? trimmed.slice(1).trim() : trimmed;
  if (!strippedLeadingEq) {
    return ERR_EMPTY_INPUT;
  }

  const assignmentMatch = ASSIGNMENT_RE.exec(strippedLeadingEq);
  const scope: Record<string, number> = {
    ...context.doc.parameters,
    ...(context.extraParameters ?? {}),
  };

  if (assignmentMatch) {
    const [, lhsRaw, rhsRaw] = assignmentMatch;
    const nameCheck = validateInlineParameterName(context.doc, lhsRaw);
    if (!nameCheck.ok) {
      return { kind: 'error', code: nameCheck.code, error: nameCheck.error };
    }
    const rhsTrimmed = rhsRaw.trim();
    if (!rhsTrimmed) {
      return { kind: 'error', code: 'SYNTAX', error: `Enter a value after "${nameCheck.name} =".` };
    }
    // Check direct self-reference BEFORE evaluating identifiers so `a = a + 1` reports PARAMETER_CYCLE even when `a` is new.
    const rawRhsIds = extractRhsIdentifiers(rhsTrimmed);
    if (rawRhsIds.includes(nameCheck.name)) {
      return {
        kind: 'error',
        code: 'PARAMETER_CYCLE',
        error: `Circular dependency: "${nameCheck.name}" cannot reference itself.`,
      };
    }
    const evaluated = evaluateInlineExpression(rhsTrimmed, scope, {
      unitKind: context.unitKind,
      refUnits: context.refUnits,
      allowZero: context.allowZero,
      allowNegative: context.allowNegative,
    });
    if (!evaluated.ok) {
      return { kind: 'error', code: evaluated.code, error: evaluated.error };
    }
    const storedExpr = evaluated.isSymbolic ? evaluated.normalizedExpr : null;
    const cycleErr = detectAssignmentCycle(
      context.doc,
      nameCheck.name,
      storedExpr,
      evaluated.references,
      context.extraParameters,
      context.extraExpressions,
      context.targetParameterName,
    );
    if (cycleErr) {
      return { kind: 'error', code: 'PARAMETER_CYCLE', error: cycleErr };
    }
    const isUpdate = Object.hasOwn(scope, nameCheck.name);
    return {
      kind: 'assign',
      name: nameCheck.name,
      value: evaluated.value,
      expr: storedExpr,
      isUpdate,
      references: evaluated.references,
    };
  }

  const evaluated = evaluateInlineExpression(strippedLeadingEq, scope, {
    unitKind: context.unitKind,
    refUnits: context.refUnits,
    allowZero: context.allowZero,
    allowNegative: context.allowNegative,
  });
  if (!evaluated.ok) {
    return { kind: 'error', code: evaluated.code, error: evaluated.error };
  }

  if (evaluated.isSymbolic || !PURE_NUMBER_RE.test(strippedLeadingEq)) {
    if (!evaluated.isSymbolic) {
      // Constant numeric arithmetic / unit conversion (e.g. "3 mm" or "25 + 5") collapses cleanly to numeric unless symbolic refs/fns exist
      return { kind: 'number', value: evaluated.value };
    }
    const cycleErr = detectFormulaCycle(
      context.doc,
      context.targetParameterName,
      evaluated.references,
      context.extraExpressions,
    );
    if (cycleErr) {
      return { kind: 'error', code: 'PARAMETER_CYCLE', error: cycleErr };
    }
    return {
      kind: 'expr',
      value: evaluated.value,
      expr: evaluated.normalizedExpr,
      references: evaluated.references,
    };
  }

  return { kind: 'number', value: evaluated.value };
}

/**
 * Shared inline parameter definition parser (`name = expr`, `=expr`, `expr`, or numeric literal)
 * for sketch dimensions, feature parameters, drag handles, and CLI/MCP inputs (#3889).
 *
 * Semantics for `<name> = <expr>`:
 * - Unused `<name>` with no owned parameter: `action: 'create'` with inferred unit and binding `<name>`.
 * - Input already owns a parameter (e.g. `d7`) and `<name>` is unused: `action: 'rename'`, `renameFrom: 'd7'`
 *   so all existing downstream references update automatically without duplicating parameters.
 * - Input already owns `<name>`: `action: 'update-self'`.
 * - `<name>` already exists as an unrelated user parameter (unless `allowExistingUserParam: true`):
 *   refuses cleanly with `PARAMETER_EXISTS` instead of silently overwriting.
 * - Reserved words, unit names (`mm`, `deg`, ...), built-in functions (`sin`, ...), and direct/indirect
 *   cycles (`a = a + 1`, `a = b; b = a`): refused cleanly with structured error codes.
 */
export function parseInlineParamDefinition(
  raw: string,
  context: InlineParamDefinitionContext,
): InlineParamDefinitionResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return ERR_EMPTY_INPUT;
  }

  const strippedLeadingEq = trimmed.startsWith('=') ? trimmed.slice(1).trim() : trimmed;
  if (!strippedLeadingEq) {
    return ERR_EMPTY_INPUT;
  }

  const unitKind = context.unitKind ?? 'auto';
  const ownedParamRaw = context.ownedParameterName ?? context.targetParameterName ?? null;
  const ownedParam = ownedParamRaw && Object.hasOwn(context.doc.parameters, ownedParamRaw) ? ownedParamRaw : null;
  const scope: Record<string, number> = {
    ...context.doc.parameters,
    ...(context.extraParameters ?? {}),
  };

  const split = splitInlineParamAssignment(trimmed);
  if (split) {
    const isUpdatingSelf = ownedParam !== null && split.name === ownedParam;
    const allowExisting = context.allowExistingUserParam === true || isUpdatingSelf;
    const nameCheck = validateInlineParameterName(context.doc, split.name, {
      allowExistingUserParam: allowExisting,
    });
    if (!nameCheck.ok) {
      return { kind: 'error', code: nameCheck.code, error: nameCheck.error };
    }
    if (!split.expr) {
      return { kind: 'error', code: 'SYNTAX', error: `Enter a value after "${nameCheck.name} =".` };
    }
    const rawRhsIds = extractRhsIdentifiers(split.expr);
    if (rawRhsIds.includes(nameCheck.name)) {
      return {
        kind: 'error',
        code: 'PARAMETER_CYCLE',
        error: `Circular dependency: "${nameCheck.name}" cannot reference itself.`,
      };
    }
    const isRename =
      ownedParam !== null
      && nameCheck.name !== ownedParam
      && !Object.hasOwn(context.doc.parameters, nameCheck.name);
    if (isRename && rawRhsIds.includes(ownedParam)) {
      return {
        kind: 'error',
        code: 'PARAMETER_CYCLE',
        error: `Circular dependency: "${nameCheck.name}" (renaming "${ownedParam}") cannot reference "${ownedParam}".`,
      };
    }

    const evaluated = evaluateInlineExpression(split.expr, scope, {
      unitKind,
      refUnits: context.refUnits,
      allowZero: context.allowZero,
      allowNegative: context.allowNegative,
    });
    if (!evaluated.ok) {
      return { kind: 'error', code: evaluated.code, error: evaluated.error };
    }
    const storedExpr = evaluated.isSymbolic ? evaluated.normalizedExpr : null;
    const cycleErr = detectAssignmentCycle(
      context.doc,
      nameCheck.name,
      storedExpr,
      evaluated.references,
      context.extraParameters,
      context.extraExpressions,
      ownedParam,
      isRename ? ownedParam : null,
    );
    if (cycleErr) {
      return { kind: 'error', code: 'PARAMETER_CYCLE', error: cycleErr };
    }

    const inferredUnit = inferDimensionUnit(evaluated.unit, unitKind);
    const existsInScope = Object.hasOwn(scope, nameCheck.name);
    const action: InlineParamDefinitionAction = isRename
      ? 'rename'
      : isUpdatingSelf
        ? 'update-self'
        : existsInScope
          ? 'update'
          : 'create';

    return {
      kind: 'assign',
      action,
      ...(isRename ? { renameFrom: ownedParam } : {}),
      name: nameCheck.name,
      value: evaluated.value,
      expr: storedExpr,
      isUpdate: action === 'update-self' || action === 'update' || action === 'rename',
      references: evaluated.references,
      inferredUnit,
      targetBindingExpr: nameCheck.name,
    };
  }

  const evaluated = evaluateInlineExpression(strippedLeadingEq, scope, {
    unitKind,
    refUnits: context.refUnits,
    allowZero: context.allowZero,
    allowNegative: context.allowNegative,
  });
  if (!evaluated.ok) {
    return { kind: 'error', code: evaluated.code, error: evaluated.error };
  }

  const inferredUnit = inferDimensionUnit(evaluated.unit, unitKind);
  if (evaluated.isSymbolic || !PURE_NUMBER_RE.test(strippedLeadingEq)) {
    if (!evaluated.isSymbolic) {
      return { kind: 'number', value: evaluated.value, inferredUnit };
    }
    const cycleErr = detectFormulaCycle(
      context.doc,
      ownedParam,
      evaluated.references,
      context.extraExpressions,
    );
    if (cycleErr) {
      return { kind: 'error', code: 'PARAMETER_CYCLE', error: cycleErr };
    }
    return {
      kind: 'expr',
      value: evaluated.value,
      expr: evaluated.normalizedExpr,
      references: evaluated.references,
      inferredUnit,
    };
  }

  return { kind: 'number', value: evaluated.value, inferredUnit };
}

/**
 * Apply a parsed `InlineParamDefinitionAssignment` atomically to `doc`:
 * - `action === 'rename'`: renames `renameFrom -> name` across the entire document (updating all
 *   downstream feature/sketch/formula/configuration/form references) and applies the new value/formula.
 * - `action === 'create'`: refuses duplicate names with `PARAMETER_EXISTS`, then creates & evaluates.
 * - `action === 'update-self' | 'update'`: updates the parameter's value/formula and cascades formulas.
 */
export function applyInlineParamDefinition(
  doc: StudioDoc,
  assignment: Pick<InlineParamDefinitionAssignment, 'action' | 'renameFrom' | 'name' | 'value' | 'expr'>,
  options?: { drivenValues?: Readonly<Record<string, number>> },
): StudioDoc {
  if (assignment.action === 'rename' && assignment.renameFrom) {
    const renamed = renameParameter(doc, assignment.renameFrom, assignment.name);
    return applyInlineParameterAssignment(
      renamed,
      { name: assignment.name, value: assignment.value, expr: assignment.expr },
      options,
    );
  }
  if (assignment.action === 'create' && Object.hasOwn(doc.parameters, assignment.name)) {
    throw refusal(
      'PARAMETER_EXISTS',
      `Parameter "${assignment.name}" already exists. Reference it by entering "${assignment.name}" alone or choose a different name.`,
    );
  }
  return applyInlineParameterAssignment(
    doc,
    { name: assignment.name, value: assignment.value, expr: assignment.expr },
    options,
  );
}

/**
 * Create or update a user parameter and optionally attach its symbolic formula in one step,
 * re-evaluating derived parameter expressions and enforcing cycle checks.
 */
export function applyInlineParameterAssignment(
  doc: StudioDoc,
  assignment: { name: string; value: number; expr: string | null },
  options?: { drivenValues?: Readonly<Record<string, number>> },
): StudioDoc {
  if (!PARAMETER_NAME.test(assignment.name)) {
    throw refusal('PARAMETER_NAME', `${assignment.name}: parameter name must start with a letter or _ and contain only letters, digits, or _`);
  }
  if (!Number.isFinite(assignment.value)) {
    throw refusal('VALUE', `${assignment.name}: value must be a finite number`);
  }
  if (assignment.expr !== null && assignment.expr.trim().length > 0) {
    return setParameterExpression(doc, assignment.name, assignment.expr.trim(), options);
  }
  if (Object.hasOwn(doc.parameters, assignment.name)) {
    return withParameters(doc, { [assignment.name]: assignment.value }, options);
  }
  return addParameters(doc, { [assignment.name]: assignment.value });
}

/**
 * Apply multiple inline parameter creations/updates (e.g. an auto-promoted dimension parameter +
 * newly typed formula parameter) atomically in one rebuild step.
 */
export function applyInlineParameterBatch(
  doc: StudioDoc,
  assignments: readonly { name: string; value: number; expr: string | null }[],
  options?: { drivenValues?: Readonly<Record<string, number>> },
): StudioDoc {
  let next = doc;
  // First create literal / independent parameters so formula expressions depending on them resolve cleanly.
  for (const item of assignments) {
    if (item.expr === null || item.expr.trim().length === 0) {
      next = applyInlineParameterAssignment(next, item, options);
    }
  }
  for (const item of assignments) {
    if (item.expr !== null && item.expr.trim().length > 0) {
      next = applyInlineParameterAssignment(next, item, options);
    }
  }
  return next;
}

/** Generate the next unused dimension symbol (`d1`, `d2`, ...) across user parameters, driven dims, and sketch refs. */
export function nextDimensionSymbol(
  doc: Pick<StudioDoc, 'parameters' | 'drivenDimensions' | 'nodes'>,
  extraTaken?: Iterable<string>,
): string {
  const taken = new Set<string>(Object.keys(doc.parameters));
  for (const entry of collectDrivenEntries({ ...doc, parameters: {} } as StudioDoc)) {
    taken.add(entry.name);
  }
  if (extraTaken) {
    for (const id of extraTaken) taken.add(id);
  }
  let index = 1;
  while (taken.has(`d${index}`)) index++;
  return `d${index}`;
}
