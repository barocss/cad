// Safe recursive-descent arithmetic & math expression evaluator for CAD numeric inputs (#1074, #1325).
// Delegates to @barocss/cad's bounded parser (numbers, unary/binary + - * / ^, trig/hyperbolic/math functions,
// pi/tau/e constants, parentheses, and named document parameters). Never uses eval() or Function().
import { evaluateSafeExpression, safeExpressionParameters } from '@barocss/cad';

const SAFE_EXPR_OPTIONS = {
  maxLength: 256,
  maxTokens: 96,
  maxDepth: 16,
} as const;
const EMPTY_PARAMETERS: Readonly<Record<string, number>> = {};
const EMPTY_EXPR_ERROR: NumericExpressionResult = { ok: false, error: 'Enter a number or formula.' };
const EMPTY_PARAM_NAMES: readonly string[] = [];

export type NumericExpressionResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

function diagnoseSyntaxError(text: string): string {
  const badChar = text.match(/[^0-9A-Za-z_.\s+\-*/^(),]/);
  if (badChar) return `Unexpected character "${badChar[0]}".`;
  let balance = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') balance++;
    else if (text[i] === ')') {
      balance--;
      if (balance < 0) return 'Unexpected closing parenthesis ")".';
    }
  }
  if (balance > 0) return 'Missing closing parenthesis ")".';
  if (/[+\-*/^(,]$/.test(text)) return 'Incomplete formula.';
  return 'Invalid formula syntax.';
}

function mapSafeExpressionError(raw: string, text: string): string {
  if (raw === 'Division by zero in expression') return 'Cannot divide by zero.';
  const unknown = /^Unknown parameter or variable "(.+)"$/.exec(raw);
  if (unknown) return `Unknown parameter "${unknown[1]}".`;
  const nonFiniteParam = /^Parameter "(.+)" has no finite numeric value$/.exec(raw);
  if (nonFiniteParam) return `Parameter "${nonFiniteParam[1]}" is not a valid number.`;
  if (raw.includes('not finite')) return 'Formula result is not finite.';
  if (raw.startsWith('Invalid expression syntax:')) return diagnoseSyntaxError(text);
  return raw;
}

/**
 * Evaluates a numeric or math expression string and returns either the evaluated finite number
 * or a concise user-facing error explaining why it could not be evaluated.
 */
export function evaluateNumericExpressionDetailed(
  raw: string,
  parameters: Readonly<Record<string, number>> = EMPTY_PARAMETERS,
): NumericExpressionResult {
  const text = raw.trim().replace(/^=/, '').trim();
  if (!text) return EMPTY_EXPR_ERROR;
  const result = evaluateSafeExpression(text, parameters, SAFE_EXPR_OPTIONS);
  if (!result.ok) return { ok: false, error: mapSafeExpressionError(result.error, text) };
  const rounded = Math.round(result.value * 1e9) / 1e9;
  return { ok: true, value: rounded === 0 ? 0 : rounded };
}

/** Returns unique document parameter names referenced by an expression string. */
export function expressionReferencedParameters(
  raw: string,
  parameters: Readonly<Record<string, number>> = EMPTY_PARAMETERS,
): readonly string[] {
  const text = raw.trim().replace(/^=/, '').trim();
  if (!text) return EMPTY_PARAM_NAMES;
  return safeExpressionParameters(text, {
    ...SAFE_EXPR_OPTIONS,
    knownParameters: parameters,
  });
}

/**
 * Evaluates a numeric or arithmetic expression string (e.g. `"50/2"`, `"10 + 2.5"`, `"20 * sin(pi / 6)"`).
 * Returns `null` if the expression is empty, malformed, references an unknown parameter, or is non-finite.
 */
export function evaluateNumericExpression(
  raw: string,
  parameters: Readonly<Record<string, number>> = EMPTY_PARAMETERS,
): number | null {
  const result = evaluateNumericExpressionDetailed(raw, parameters);
  return result.ok ? result.value : null;
}

/** Keystrokes that should promote a `<input type="number">` into inline expression mode. */
export function isExpressionTriggerKey(key: string): boolean {
  return key === '=' || key === '*' || key === '/' || key === '+' || key === '(' || key === '^';
}

/** Keystrokes that promote a feature dialog number box (supporting inline `name = expr` identifiers). */
export function isFeatureExpressionTriggerKey(
  key: string,
  currentValue = '',
  selectionStart: number | null = null,
  selectionEnd: number | null = null,
): boolean {
  if (isExpressionTriggerKey(key)) return true;
  if (!/^[A-Za-z_]$/.test(key)) return false;
  // Preserve scientific notation typing (`1e-5`) when typing `e` after digits without replacing all.
  const fullSelect = selectionStart === 0 && selectionEnd === currentValue.length;
  if (!fullSelect && key.toLowerCase() === 'e' && selectionStart !== null && selectionStart > 0 && /\d/.test(currentValue.slice(0, selectionStart))) {
    return false;
  }
  return true;
}

/**
 * Initial expression text when promoting a numeric input via `key`.
 * `=`, identifier letters (`[A-Za-z_]`), and `(` start a fresh expression instead of
 * appending to existing digits (preventing broken `60W` or `60(` inputs).
 * Binary arithmetic operators (`+`, `*`, `/`, `^`) append to the existing numeric value.
 */
export function initialExpressionPrefix(key: string, currentValue: string): string {
  if (key === '=') return '';
  if (/^[A-Za-z_(]$/.test(key)) return key;
  return `${currentValue}${key}`;
}

export interface PromotedExpressionGuard {
  readonly key: string;
  readonly initial: string;
  readonly at: number;
}

/**
 * Detect a stray trailing `char`/`input` event emitted by the browser for the same keystroke
 * that just promoted a numeric input into text expression mode (which would otherwise turn `"W"` into `"WW"`).
 */
export function isDuplicatePromotedInput(
  guard: PromotedExpressionGuard | null,
  nextValue: string,
  nowMs: number,
  windowMs = 60,
): boolean {
  if (!guard || guard.key.length !== 1) return false;
  if (nowMs - guard.at > windowMs) return false;
  return nextValue === `${guard.initial}${guard.key}`;
}

/** Whether a pasted string contains an expression rather than a plain decimal number. */
export function isExpressionText(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed);
}
