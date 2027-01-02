import { parseAssignmentDecl, parseCommandHead, parseHyphenatedIdHead, parsePlaceHead } from './astDispatch.js';
import { splitParamRhsSpec } from './paramAndFormulaDeclarations.js';
import { tokenizeStatement } from '../parser/lexer.js';
import { parseStatement, statementKvToStrings, valueExprToRaw } from '../parser/parse.js';
import type { SourceLine } from './types.js';
import {
  applyVariantToPartitioned,
  FORBIDDEN_VARIANT_NAMES,
  type PartitionedVariantTargets,
  type VariantBlock,
  type VariantMaterialOverride,
  type VariantParamOverride,
  type VariantSuppressDirective,
} from './variantSubassemblyHelper.js';

export type {
  PartitionedVariantTargets,
  VariantBlock,
  VariantMaterialOverride,
  VariantParamOverride,
  VariantSuppressDirective,
};

const VARIANT_NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const MATERIAL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const TARGET_PATH_RE = /^[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z_][A-Za-z0-9_-]*)*$/;
const VARIANT_BODY_DECL_VERBS: ReadonlySet<string> = new Set([
  'box', 'cylinder', 'sphere', 'cone', 'torus', 'wedge', 'prism', 'capsule', 'tube', 'plate', 'beam',
  'extrude', 'revolve', 'sweep', 'loft', 'mirror', 'pattern', 'gear', 'rack', 'bearing', 'bolt',
  'nut', 'washer', 'spring', 'oring', 'pipe', 'flange', 'profile',
]);
const MATERIAL_KV_REPLACE_RE = /(\bmaterial\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s:]+)/i;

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
      let name: string | null = null;
      try {
        const stmt = parseStatement(line.text, line.lineNo, line.indent);
        if (
          stmt.hasBlockColon &&
          !stmt.hasTopLevelComma &&
          stmt.positional.length === 1 &&
          Object.keys(stmt.kv).length === 0
        ) {
          name = valueExprToRaw(stmt.positional[0]);
        }
      } catch {
        // Malformed tokens (e.g. `variant bad@name:`) fall through to header/name check below.
        const trimmed = line.text.trimEnd();
        if (trimmed.endsWith(':')) {
          const head = parseCommandHead(trimmed.slice(0, -1));
          const cand = head.verb === 'variant' ? head.rest.trim() : '';
          if (cand && !/[\s:]/.test(cand)) name = cand;
        }
      }
      if (!name) {
        errors.push(
          `Line ${line.lineNo}: Invalid variant header "${line.text}" (expected variant <name>:)`,
        );
        skipRejectedIndent = line.indent;
        continue;
      }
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
        suppresses: new Map(),
        materialOverrides: new Map(),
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
  if (/^suppress\b/i.test(line.text)) {
    validateSuppressLine(line, variant, errors);
    return;
  }

  if (/^override\b/i.test(line.text)) {
    validateOverrideLine(line, variant, errors);
    return;
  }

  const paramDecl = parseAssignmentDecl(line.text, 'param');
  if (!paramDecl) {
    if (/^param\b/i.test(line.text)) {
      errors.push(
        `Line ${line.lineNo}: Invalid param override "${line.text}" in variant "${variant.name}" (expected param <name> = <expr>)`,
      );
    } else {
      errors.push(
        `Line ${line.lineNo}: Unexpected statement "${line.text}" inside variant "${variant.name}" (only param overrides are allowed, along with suppress and override)`,
      );
    }
    return;
  }

  const { name: paramName, rhs: rhsRaw } = paramDecl;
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

function validateSuppressLine(
  line: SourceLine,
  variant: VariantBlock,
  errors: string[],
): void {
  let tokens;
  try {
    tokens = tokenizeStatement(line.text, line.lineNo);
  } catch {
    const restFallback = line.text.replace(/^suppress\b/i, '').trim();
    errors.push(
      `Line ${line.lineNo}: Invalid suppress target "${restFallback}" in variant "${variant.name}" (must match [A-Za-z_][A-Za-z0-9_-]*(.[A-Za-z_][A-Za-z0-9_-]*)*)`,
    );
    return;
  }
  const end = tokens.length - 1; // exclude eof
  if (end <= 1) {
    errors.push(
      `Line ${line.lineNo}: Empty suppress list in variant "${variant.name}" (expected suppress <id1>[, <id2>, ...])`,
    );
    return;
  }

  // Split tokens[1..end) on top-level commas; reject empty items, trailing commas, or unseparated targets.
  const segments: [number, number][] = [];
  let segStart = 1;
  for (let i = 1; i < end; i++) {
    if (tokens[i].kind === 'comma') {
      if (i === segStart) {
        errors.push(
          `Line ${line.lineNo}: Invalid suppress list "${line.text}" in variant "${variant.name}" (expected suppress <id1>[, <id2>, ...])`,
        );
        return;
      }
      segments.push([segStart, i]);
      segStart = i + 1;
    }
  }
  if (segStart >= end) {
    errors.push(
      `Line ${line.lineNo}: Invalid suppress list "${line.text}" in variant "${variant.name}" (expected suppress <id1>[, <id2>, ...])`,
    );
    return;
  }
  segments.push([segStart, end]);

  for (const [s, e] of segments) {
    let targetId = '';
    for (let k = s; k < e; k++) {
      const tok = tokens[k];
      if (k > s) {
        const prev = tokens[k - 1];
        const prevLen = prev.kind === 'string' ? prev.value.length + 2 : prev.value.length;
        if (tok.col !== prev.col + prevLen) targetId += ' ';
      }
      targetId += tok.kind === 'string' ? JSON.stringify(tok.value) : tok.value;
    }
    if (!TARGET_PATH_RE.test(targetId)) {
      errors.push(
        `Line ${line.lineNo}: Invalid suppress target "${targetId}" in variant "${variant.name}" (must match [A-Za-z_][A-Za-z0-9_-]*(.[A-Za-z_][A-Za-z0-9_-]*)*)`,
      );
      return;
    }
    if (variant.suppresses.has(targetId)) {
      errors.push(
        `Line ${line.lineNo}: Duplicate suppress target "${targetId}" in variant "${variant.name}"`,
      );
      return;
    }
    variant.suppresses.set(targetId, {
      lineNo: line.lineNo,
      targetId,
      rawText: line.text,
    });
  }
}

function validateOverrideLine(
  line: SourceLine,
  variant: VariantBlock,
  errors: string[],
): void {
  let stmt;
  try {
    stmt = parseStatement(line.text, line.lineNo, line.indent);
  } catch {
    errors.push(
      `Line ${line.lineNo}: Invalid override "${line.text}" in variant "${variant.name}" (expected override <id> material=<mat>)`,
    );
    return;
  }
  const kv = statementKvToStrings(stmt);
  const kvKeys = Object.keys(kv);
  if (stmt.hasBlockColon || stmt.hasTopLevelComma || stmt.positional.length !== 1 || kvKeys.length !== 1) {
    errors.push(
      `Line ${line.lineNo}: Invalid override "${line.text}" in variant "${variant.name}" (expected override <id> material=<mat>)`,
    );
    return;
  }

  const targetId = valueExprToRaw(stmt.positional[0]);
  if (!TARGET_PATH_RE.test(targetId)) {
    errors.push(
      `Line ${line.lineNo}: Invalid override target "${targetId}" in variant "${variant.name}" (must match [A-Za-z_][A-Za-z0-9_-]*(.[A-Za-z_][A-Za-z0-9_-]*)*)`,
    );
    return;
  }

  const attrKey = kvKeys[0];
  const matRaw = kv[attrKey];
  if (attrKey.toLowerCase() !== 'material') {
    errors.push(
      `Line ${line.lineNo}: Unsupported override key "${attrKey}" in variant "${variant.name}" (only material=<mat> is supported)`,
    );
    return;
  }

  const matExpr = stmt.kv[attrKey];
  const materialName = matExpr.kind === 'string' ? matExpr.value.trim() : matRaw;
  if (!MATERIAL_IDENT_RE.test(materialName)) {
    errors.push(
      `Line ${line.lineNo}: Invalid material name "${matRaw}" in variant "${variant.name}" (must match [A-Za-z_][A-Za-z0-9_-]*)`,
    );
    return;
  }

  if (variant.materialOverrides.has(targetId)) {
    errors.push(
      `Line ${line.lineNo}: Duplicate material override for "${targetId}" in variant "${variant.name}"`,
    );
    return;
  }

  variant.materialOverrides.set(targetId, {
    lineNo: line.lineNo,
    targetId,
    materialName,
    rawText: line.text,
  });
}

function matchTargetStatement(text: string): { targetId: string; isPartHeader: boolean } | null {
  const placeHead = parsePlaceHead(text, true);
  if (placeHead) {
    return { targetId: placeHead.leadingAlias ?? placeHead.partName, isPartHeader: false };
  }
  const head = parseCommandHead(text);
  if (head.verb === 'part' && head.rest && text.endsWith(':')) {
    const partName = parseHyphenatedIdHead(head.rest.slice(0, -1).trimEnd());
    if (partName) return { targetId: partName.name, isPartHeader: true };
  }
  if (VARIANT_BODY_DECL_VERBS.has(head.verb) && head.rest) {
    const bodyName = parseHyphenatedIdHead(head.rest);
    if (bodyName) return { targetId: bodyName.name, isPartHeader: false };
  }
  return null;
}

function applyMaterialOverrideToLine(text: string, materialName: string, isPartHeader: boolean): string {
  if (MATERIAL_KV_REPLACE_RE.test(text)) {
    return text.replace(MATERIAL_KV_REPLACE_RE, `$1${materialName}`);
  }
  if (isPartHeader && text.endsWith(':')) {
    return `${text.slice(0, -1).trimEnd()} material=${materialName}:`;
  }
  return `${text} material=${materialName}`;
}

/**
 * Applies the selected variant's `param`, `suppress`, and `override material=` directives
 * to top-level lines (and, when supplied, to partitioned `part`/`subassembly`/`place`/`mate`
 * structures), preserving each base parameter's `[min..max]` range, `type`, `unit`, and `label`
 * constraints.
 *
 * Uses `Map` lookups so prototype keys (`__proto__`, `constructor`, etc.) are never matched.
 */
export function applyVariantOverrides(
  lines: readonly SourceLine[],
  variants: ReadonlyMap<string, VariantBlock>,
  variantNames: readonly string[],
  selectedVariant: string | undefined,
  errors: string[],
  partitioned?: PartitionedVariantTargets,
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
  const matchedSuppresses = new Set<string>();
  const matchedMaterialOverrides = new Set<string>();
  const out: SourceLine[] = [];
  let skipSuppressedPartIndent: number | null = null;

  for (const line of lines) {
    if (skipSuppressedPartIndent !== null) {
      if (line.indent > skipSuppressedPartIndent) continue;
      skipSuppressedPartIndent = null;
    }

    if (line.indent !== 0) {
      out.push(line);
      continue;
    }

    const paramDecl = parseAssignmentDecl(line.text, 'param');
    if (paramDecl) {
      const { name: paramName, rhs: rhsRaw } = paramDecl;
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
      continue;
    }

    const target = (variant.suppresses.size > 0 || variant.materialOverrides.size > 0)
      ? matchTargetStatement(line.text)
      : null;

    if (target) {
      if (variant.suppresses.has(target.targetId)) {
        matchedSuppresses.add(target.targetId);
        if (target.isPartHeader) {
          skipSuppressedPartIndent = line.indent;
        }
        continue;
      }
      const matOverride = variant.materialOverrides.get(target.targetId);
      if (matOverride) {
        matchedMaterialOverrides.add(target.targetId);
        out.push({
          ...line,
          text: applyMaterialOverrideToLine(line.text, matOverride.materialName, target.isPartHeader),
        });
        continue;
      }
    }

    out.push(line);
  }

  if (partitioned) {
    applyVariantToPartitioned(variant, partitioned, matchedSuppresses, matchedMaterialOverrides, errors);
  }

  for (const [paramName, override] of variant.overrides) {
    if (!matchedParams.has(paramName)) {
      errors.push(
        `Line ${override.lineNo}: Variant "${variant.name}" overrides unknown param "${paramName}"`,
      );
    }
  }

  for (const [targetId, suppress] of variant.suppresses) {
    if (!matchedSuppresses.has(targetId)) {
      errors.push(
        `Line ${suppress.lineNo}: Variant "${variant.name}" suppresses unknown target "${targetId}"`,
      );
    }
  }

  for (const [targetId, matOverride] of variant.materialOverrides) {
    if (!matchedMaterialOverrides.has(targetId)) {
      if (variant.suppresses.has(targetId)) {
        errors.push(
          `Line ${matOverride.lineNo}: Variant "${variant.name}" cannot override material on suppressed target "${targetId}"`,
        );
      } else {
        errors.push(
          `Line ${matOverride.lineNo}: Variant "${variant.name}" overrides unknown target "${targetId}"`,
        );
      }
    }
  }

  return out;
}

const VARIANTS_MATERIAL_KEY = 'barocad:variants';

interface SerializedVariantBlock {
  readonly name: string;
  readonly lines: readonly string[];
}

/**
 * Persists validated top-level `variant <name>:` blocks on `doc.render.materials['barocad:variants']`
 * so they survive JSON serialization and decompile round-trips (#6443).
 */
export function registerCompiledVariants(
  doc: { render?: { version: number; appearances: Record<string, unknown>; defaultAppearance: unknown; environment: unknown; lights: unknown[]; camera: unknown; materials?: Record<string, string>; scene: string; sceneScale: number; animation: unknown } },
  variants: ReadonlyMap<string, VariantBlock>,
): void {
  if (variants.size === 0) return;
  const serialized: SerializedVariantBlock[] = [];
  for (const block of variants.values()) {
    const bodyLines: string[] = [];
    for (const ov of block.overrides.values()) bodyLines.push(ov.rawText);
    const seenSuppress = new Set<string>();
    for (const sup of block.suppresses.values()) {
      if (!seenSuppress.has(sup.rawText)) {
        seenSuppress.add(sup.rawText);
        bodyLines.push(sup.rawText);
      }
    }
    for (const mat of block.materialOverrides.values()) bodyLines.push(mat.rawText);
    serialized.push({ name: block.name, lines: bodyLines });
  }
  const render = doc.render ?? (doc.render = {
    version: 1,
    appearances: {},
    defaultAppearance: { color: '#94a3b8', metallic: 0.15, roughness: 0.45, opacity: 1 },
    environment: {
      top: '#1e293b',
      bottom: '#0f172a',
      ambient: 0.4,
      exposure: 1,
      toneMapping: 'aces',
      occlusion: true,
      ground: true,
      grid: false,
      edges: false,
    },
    lights: [],
    camera: null,
    materials: { 'barocad:syntheticRender': 'true' },
    scene: 'studio',
    sceneScale: 1,
    animation: { duration: 1, tracks: {}, turntable: false },
  });
  render.materials = {
    ...(render.materials ?? {}),
    [VARIANTS_MATERIAL_KEY]: JSON.stringify(serialized),
  };
}

/**
 * Re-emits persisted top-level `variant <name>:` blocks during decompilation (#6443).
 */
export function emitDecompiledVariants(
  doc: { readonly render?: { readonly materials?: Readonly<Record<string, string>> } },
  lines: string[],
): void {
  const raw = doc.render?.materials?.[VARIANTS_MATERIAL_KEY];
  if (typeof raw !== 'string' || !raw) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return;
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<SerializedVariantBlock>;
    if (typeof rec.name !== 'string' || !VARIANT_NAME_RE.test(rec.name) || FORBIDDEN_VARIANT_NAMES.has(rec.name)) continue;
    if (!Array.isArray(rec.lines)) continue;
    lines.push(`variant ${rec.name}:`);
    for (const ln of rec.lines) {
      if (typeof ln === 'string' && ln.trim().length > 0 && !/[\r\n]/.test(ln)) {
        lines.push(`  ${ln.trim()}`);
      }
    }
  }
}

/**
 * Normalizes re-emitted `variant` blocks against the final (flattened, baked) decompiled text (#6460, #6505).
 */
export function finalizeDecompiledVariants(lines: string[]): string[] {
  const targets = new Set<string>();
  let inVariant = false;
  let inSubassembly = false;
  for (const ln of lines) {
    if (/^variant\s+\S+\s*:$/.test(ln)) { inVariant = true; inSubassembly = false; continue; }
    if (inVariant && /^\s/.test(ln)) continue;
    inVariant = false;
    if (/^\s/.test(ln)) {
      if (inSubassembly) {
        const subPlace = parsePlaceHead(ln.trim(), true);
        if (subPlace?.leadingAlias) targets.add(subPlace.leadingAlias);
      }
      continue;
    }
    const head = parseCommandHead(ln);
    const subName = head.verb === 'subassembly' && head.rest
      ? parseHyphenatedIdHead(ln.endsWith(':') ? head.rest.slice(0, -1).trimEnd() : head.rest)
      : null;
    inSubassembly = Boolean(subName);
    if (subName) {
      targets.add(subName.name);
    } else if (head.verb !== 'place') {
      const targetStmt = matchTargetStatement(ln);
      if (targetStmt) {
        targets.add(targetStmt.targetId);
      }
    }
    const placeHead = parsePlaceHead(ln, true);
    if (placeHead?.leadingAlias) targets.add(placeHead.leadingAlias);
  }
  inVariant = false;
  return lines.map((ln) => {
    if (/^variant\s+\S+\s*:$/.test(ln)) { inVariant = true; return ln; }
    if (!inVariant || !/^\s/.test(ln)) { inVariant = false; return ln; }
    const body = ln.trim();
    const sup = /^suppress\s+(.+)$/i.exec(body);
    if (sup) {
      const all = sup[1].split(',').map((t) => t.trim()).filter(Boolean);
      const kept = all.filter((t) => targets.has(t));
      if (kept.length === all.length) return ln;
      const note = `  # suppress ${all.filter((t) => !targets.has(t)).join(', ')} (already applied or renamed by decompile)`;
      return kept.length > 0 ? `  suppress ${kept.join(', ')}\n${note}` : note;
    }
    if (/^override\s/i.test(body)) return `  # ${body} (already applied or renamed by decompile)`;
    return ln;
  });
}
