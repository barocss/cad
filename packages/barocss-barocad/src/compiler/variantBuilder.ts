import { splitParamRhsSpec } from './paramAndFormulaDeclarations.js';
import type { SourceLine } from './types.js';

const VARIANT_NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const PARAM_DECL_RE = /^param\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/i;

export interface VariantParamOverride {
  readonly lineNo: number;
  readonly paramName: string;
  readonly exprStr: string;
  readonly rawText: string;
}

export interface VariantBlock {
  readonly name: string;
  readonly lineNo: number;
  readonly overrides: Map<string, VariantParamOverride>;
}

export interface ExtractedVariantsResult {
  readonly variants: Map<string, VariantBlock>;
  readonly variantNames: string[];
  readonly remainingLines: SourceLine[];
}

/**
 * Extracts and validates top-level `variant <name>:` blocks from `topLevelLines`.
 *
 * All variant blocks are validated eagerly even when no `variant` compile option is passed,
 * so malformed headers, duplicate variant names, duplicate param overrides, and non-`param`
 * statements inside a variant block fail fast.
 */
export function extractVariantBlocks(
  lines: readonly SourceLine[],
  errors: string[],
): ExtractedVariantsResult {
  const variants = new Map<string, VariantBlock>();
  const variantNames: string[] = [];
  const remainingLines: SourceLine[] = [];

  let activeVariant: VariantBlock | null = null;
  let activeVariantIndent = 0;
  let skipRejectedIndent: number | null = null;

  for (const line of lines) {
    if (skipRejectedIndent !== null) {
      if (line.indent > skipRejectedIndent) continue;
      skipRejectedIndent = null;
    }

    if (activeVariant !== null) {
      if (line.indent > activeVariantIndent) {
        validateVariantBodyLine(line, activeVariant, errors);
        continue;
      }
      activeVariant = null;
    }

    if (/^variant\b/i.test(line.text)) {
      if (line.indent !== 0) {
        errors.push(`Line ${line.lineNo}: variant block must be declared at top-level (indent 0)`);
        skipRejectedIndent = line.indent;
        continue;
      }
      const headerMatch = line.text.match(/^variant\s+([^\s:]+)\s*:$/i);
      if (!headerMatch) {
        errors.push(
          `Line ${line.lineNo}: Invalid variant header "${line.text}" (expected variant <name>:)`,
        );
        skipRejectedIndent = line.indent;
        continue;
      }
      const name = headerMatch[1];
      if (!VARIANT_NAME_RE.test(name)) {
        errors.push(
          `Line ${line.lineNo}: Invalid variant name "${name}" (must match [A-Za-z_][A-Za-z0-9_-]*)`,
        );
        skipRejectedIndent = line.indent;
        continue;
      }
      if (variants.has(name)) {
        errors.push(`Line ${line.lineNo}: Duplicate variant "${name}"`);
        skipRejectedIndent = line.indent;
        continue;
      }
      const block: VariantBlock = {
        name,
        lineNo: line.lineNo,
        overrides: new Map(),
      };
      variants.set(name, block);
      variantNames.push(name);
      activeVariant = block;
      activeVariantIndent = line.indent;
      continue;
    }

    remainingLines.push(line);
  }

  return { variants, variantNames, remainingLines };
}

function validateVariantBodyLine(
  line: SourceLine,
  variant: VariantBlock,
  errors: string[],
): void {
  const paramMatch = line.text.match(PARAM_DECL_RE);
  if (!paramMatch) {
    if (/^param\b/i.test(line.text)) {
      errors.push(
        `Line ${line.lineNo}: Invalid param override "${line.text}" in variant "${variant.name}" (expected param <name> = <expr>)`,
      );
    } else {
      errors.push(
        `Line ${line.lineNo}: Unexpected statement "${line.text}" inside variant "${variant.name}" (only param overrides are allowed)`,
      );
    }
    return;
  }

  const [, paramName, rhsRaw] = paramMatch;
  if (variant.overrides.has(paramName)) {
    errors.push(
      `Line ${line.lineNo}: Duplicate param override "${paramName}" in variant "${variant.name}"`,
    );
    return;
  }

  const { exprStr, rangeRaw, kvRaw } = splitParamRhsSpec(rhsRaw);
  if (!exprStr) {
    errors.push(
      `Line ${line.lineNo}: Invalid param override "${line.text}" in variant "${variant.name}" (expected param <name> = <expr>)`,
    );
    return;
  }
  if (rangeRaw || kvRaw) {
    errors.push(
      `Line ${line.lineNo}: Variant "${variant.name}" param override "${paramName}" cannot redefine range or metadata constraints (declare them on the base param)`,
    );
    return;
  }

  variant.overrides.set(paramName, {
    lineNo: line.lineNo,
    paramName,
    exprStr,
    rawText: line.text,
  });
}

/**
 * Applies the selected variant's `param` overrides to top-level `param` declaration lines,
 * preserving each base parameter's `[min..max]` range, `type`, `unit`, and `label` constraints.
 *
 * Uses a `Map` lookup so prototype keys (`__proto__`, `constructor`, etc.) are never matched.
 */
export function applyVariantOverrides(
  lines: readonly SourceLine[],
  variants: ReadonlyMap<string, VariantBlock>,
  variantNames: readonly string[],
  selectedVariant: string | undefined,
  errors: string[],
): SourceLine[] {
  if (selectedVariant === undefined) {
    return [...lines];
  }

  const variant = variants.get(selectedVariant);
  if (!variant) {
    const avail = variantNames.length > 0 ? variantNames.join(', ') : 'none declared';
    errors.push(`Unknown variant "${selectedVariant}" (available: ${avail})`);
    return [...lines];
  }

  const matchedParams = new Set<string>();
  const out: SourceLine[] = [];

  for (const line of lines) {
    if (line.indent !== 0) {
      out.push(line);
      continue;
    }
    const paramMatch = line.text.match(PARAM_DECL_RE);
    if (!paramMatch) {
      out.push(line);
      continue;
    }
    const [, paramName, rhsRaw] = paramMatch;
    const override = variant.overrides.get(paramName);
    if (!override) {
      out.push(line);
      continue;
    }
    matchedParams.add(paramName);
    const { rangeRaw, kvRaw } = splitParamRhsSpec(rhsRaw);
    const parts: string[] = [`param ${paramName} = ${override.exprStr}`];
    if (rangeRaw) {
      parts.push(`[${rangeRaw[0]}..${rangeRaw[1]}]`);
    }
    if (kvRaw) {
      parts.push(kvRaw);
    }
    out.push({
      ...line,
      text: parts.join(' '),
    });
  }

  for (const [paramName, override] of variant.overrides) {
    if (!matchedParams.has(paramName)) {
      errors.push(
        `Line ${override.lineNo}: Variant "${variant.name}" overrides unknown param "${paramName}"`,
      );
    }
  }

  return out;
}
