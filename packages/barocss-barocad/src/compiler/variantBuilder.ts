import { splitParamRhsSpec } from './paramAndFormulaDeclarations.js';
import type {
  PartTemplate,
  PlacementEntry,
  ScopedMateLine,
  SourceLine,
  SubassemblyTemplate,
} from './types.js';

const VARIANT_NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const TARGET_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const PARAM_DECL_RE = /^param\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/i;
const PLACE_LINE_RE = /^place\s+([A-Za-z_][A-Za-z0-9_-]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_-]*))?\b/i;
const PART_HEADER_RE = /^part\s+([A-Za-z_][A-Za-z0-9_-]*)\b.*:$/i;
const BODY_DECL_RE = /^(box|cylinder|sphere|cone|torus|wedge|prism|capsule|tube|plate|beam|extrude|revolve|sweep|loft|mirror|pattern|gear|rack|bearing|bolt|nut|washer|spring|oring|pipe|flange|profile)\s+([A-Za-z_][A-Za-z0-9_-]*)\b/i;
const OVERRIDE_LINE_RE = /^override\s+(\S+)\s+(.+)$/i;
const OVERRIDE_ATTR_RE = /^([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(\S+)$/;
const MATERIAL_KV_REPLACE_RE = /(\bmaterial\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s:]+)/i;
const MATE_PARTS_RE = /^mate\s+\S+\s+\S+\s+(\S+)\s+(\S+)/i;

export interface PartitionedVariantTargets {
  readonly partTemplates: Map<string, PartTemplate>;
  readonly partOrder: PartTemplate[];
  readonly subassemblyTemplates: Map<string, SubassemblyTemplate>;
  readonly subassemblyOrder: SubassemblyTemplate[];
  readonly placementEntries: PlacementEntry[];
  readonly rawMateLines: ScopedMateLine[];
}

export interface VariantParamOverride {
  readonly lineNo: number;
  readonly paramName: string;
  readonly exprStr: string;
  readonly rawText: string;
}

export interface VariantSuppressDirective {
  readonly lineNo: number;
  readonly targetId: string;
  readonly rawText: string;
}

export interface VariantMaterialOverride {
  readonly lineNo: number;
  readonly targetId: string;
  readonly materialName: string;
  readonly rawText: string;
}

export interface VariantBlock {
  readonly name: string;
  readonly lineNo: number;
  readonly overrides: Map<string, VariantParamOverride>;
  readonly suppresses: Map<string, VariantSuppressDirective>;
  readonly materialOverrides: Map<string, VariantMaterialOverride>;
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

  const paramMatch = line.text.match(PARAM_DECL_RE);
  if (!paramMatch) {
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

function validateSuppressLine(
  line: SourceLine,
  variant: VariantBlock,
  errors: string[],
): void {
  const rest = line.text.replace(/^suppress\b/i, '').trim();
  if (!rest) {
    errors.push(
      `Line ${line.lineNo}: Empty suppress list in variant "${variant.name}" (expected suppress <id1>[, <id2>, ...])`,
    );
    return;
  }

  const parts = rest.split(',');
  for (const part of parts) {
    const targetId = part.trim();
    if (!targetId) {
      errors.push(
        `Line ${line.lineNo}: Invalid suppress list "${line.text}" in variant "${variant.name}" (expected suppress <id1>[, <id2>, ...])`,
      );
      return;
    }
    if (!TARGET_IDENT_RE.test(targetId)) {
      errors.push(
        `Line ${line.lineNo}: Invalid suppress target "${targetId}" in variant "${variant.name}" (must match [A-Za-z_][A-Za-z0-9_-]*)`,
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
  const match = line.text.match(OVERRIDE_LINE_RE);
  if (!match) {
    errors.push(
      `Line ${line.lineNo}: Invalid override "${line.text}" in variant "${variant.name}" (expected override <id> material=<mat>)`,
    );
    return;
  }

  const [, targetId, attrRaw] = match;
  if (!TARGET_IDENT_RE.test(targetId)) {
    errors.push(
      `Line ${line.lineNo}: Invalid override target "${targetId}" in variant "${variant.name}" (must match [A-Za-z_][A-Za-z0-9_-]*)`,
    );
    return;
  }

  const attrMatch = attrRaw.trim().match(OVERRIDE_ATTR_RE);
  if (!attrMatch) {
    errors.push(
      `Line ${line.lineNo}: Invalid override "${line.text}" in variant "${variant.name}" (expected override <id> material=<mat>)`,
    );
    return;
  }

  const [, attrKey, matRaw] = attrMatch;
  if (attrKey.toLowerCase() !== 'material') {
    errors.push(
      `Line ${line.lineNo}: Unsupported override key "${attrKey}" in variant "${variant.name}" (only material=<mat> is supported)`,
    );
    return;
  }

  const isQuoted =
    (matRaw.startsWith('"') && matRaw.endsWith('"') && matRaw.length >= 2) ||
    (matRaw.startsWith("'") && matRaw.endsWith("'") && matRaw.length >= 2);
  const materialName = isQuoted ? matRaw.slice(1, -1).trim() : matRaw;
  if (!TARGET_IDENT_RE.test(materialName)) {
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
  const placeMatch = text.match(PLACE_LINE_RE);
  if (placeMatch) {
    return { targetId: placeMatch[2] ?? placeMatch[1], isPartHeader: false };
  }
  const partMatch = text.match(PART_HEADER_RE);
  if (partMatch) {
    return { targetId: partMatch[1], isPartHeader: true };
  }
  const bodyMatch = text.match(BODY_DECL_RE);
  if (bodyMatch) {
    return { targetId: bodyMatch[2], isPartHeader: false };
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

function collectEntryTemplateRefs(entries: readonly PlacementEntry[], out: Set<string>): void {
  for (const entry of entries) {
    if (entry.kind === 'place') {
      out.add(entry.partName);
    } else if (entry.kind === 'repeat') {
      for (const place of entry.places) {
        out.add(place.partName);
      }
    }
  }
}

function applyVariantToPartitioned(
  variant: VariantBlock,
  partitioned: PartitionedVariantTargets,
  matchedSuppresses: Set<string>,
  matchedMaterialOverrides: Set<string>,
  errors: string[],
): void {
  const hasSuppress = variant.suppresses.size > 0;
  const hasMaterialOverride = variant.materialOverrides.size > 0;
  if (!hasSuppress && !hasMaterialOverride) return;

  // Record which templates were referenced before suppression so we only prune templates
  // orphaned by `suppress`, never genuinely unplaced standalone `part`/`subassembly` templates.
  const referencedPartsBefore = new Set<string>();
  const referencedSubsBefore = new Set<string>();
  const suppressedAliasToTemplate = new Map<string, string>();
  if (hasSuppress) {
    const allRefsBefore = new Set<string>();
    collectEntryTemplateRefs(partitioned.placementEntries, allRefsBefore);
    for (const sub of partitioned.subassemblyOrder) {
      collectEntryTemplateRefs(sub.entries, allRefsBefore);
    }
    for (const ref of allRefsBefore) {
      if (partitioned.partTemplates.has(ref)) referencedPartsBefore.add(ref);
      if (partitioned.subassemblyTemplates.has(ref)) referencedSubsBefore.add(ref);
    }
  }

  // 1. Suppress / override top-level `place` statements.
  const keptPlacements: PlacementEntry[] = [];
  for (const entry of partitioned.placementEntries) {
    if (entry.kind !== 'place') {
      keptPlacements.push(entry);
      continue;
    }
    const instanceId = entry.alias ?? entry.partName;
    const suppressedByAlias = variant.suppresses.has(instanceId);
    const suppressedByTemplate = Boolean(entry.alias && variant.suppresses.has(entry.partName));
    if (suppressedByAlias || suppressedByTemplate) {
      if (suppressedByAlias) matchedSuppresses.add(instanceId);
      if (suppressedByTemplate) {
        matchedSuppresses.add(entry.partName);
        if (entry.alias) suppressedAliasToTemplate.set(entry.alias, entry.partName);
      }
      continue;
    }
    const instMatOverride = variant.materialOverrides.get(instanceId);
    if (instMatOverride) {
      matchedMaterialOverrides.add(instanceId);
      keptPlacements.push({
        ...entry,
        materialName: instMatOverride.materialName,
      });
      continue;
    }
    keptPlacements.push(entry);
  }
  partitioned.placementEntries.splice(0, partitioned.placementEntries.length, ...keptPlacements);

  // 2. Suppress / override `part` templates.
  const keptParts: PartTemplate[] = [];
  for (const part of partitioned.partOrder) {
    if (variant.suppresses.has(part.name)) {
      matchedSuppresses.add(part.name);
      partitioned.partTemplates.delete(part.name);
      continue;
    }
    const matOverride = variant.materialOverrides.get(part.name);
    if (matOverride) {
      matchedMaterialOverrides.add(part.name);
      const updatedPart: PartTemplate = {
        ...part,
        materialName: matOverride.materialName,
      };
      partitioned.partTemplates.set(part.name, updatedPart);
      keptParts.push(updatedPart);
      continue;
    }
    keptParts.push(part);
  }
  partitioned.partOrder.splice(0, partitioned.partOrder.length, ...keptParts);

  // 3. Suppress / override `subassembly` templates.
  const keptSubassemblies: SubassemblyTemplate[] = [];
  for (const sub of partitioned.subassemblyOrder) {
    if (variant.suppresses.has(sub.name)) {
      matchedSuppresses.add(sub.name);
      partitioned.subassemblyTemplates.delete(sub.name);
      continue;
    }
    const matOverride = variant.materialOverrides.get(sub.name);
    if (matOverride) {
      matchedMaterialOverrides.add(sub.name);
      const updatedSub: SubassemblyTemplate = {
        ...sub,
        materialName: matOverride.materialName,
      };
      partitioned.subassemblyTemplates.set(sub.name, updatedSub);
      keptSubassemblies.push(updatedSub);
      continue;
    }
    keptSubassemblies.push(sub);
  }
  partitioned.subassemblyOrder.splice(0, partitioned.subassemblyOrder.length, ...keptSubassemblies);

  // 3b. Prune previously-referenced subassembly/part templates orphaned by suppression
  // so `instantiateAssemblyAndRepeats` does not re-emit them as ghost unplaced parts.
  if (hasSuppress) {
    let prunedSub = true;
    while (prunedSub) {
      prunedSub = false;
      const liveRefs = new Set<string>();
      collectEntryTemplateRefs(partitioned.placementEntries, liveRefs);
      for (const sub of partitioned.subassemblyOrder) {
        collectEntryTemplateRefs(sub.entries, liveRefs);
      }
      const nextSubs: SubassemblyTemplate[] = [];
      for (const sub of partitioned.subassemblyOrder) {
        if (referencedSubsBefore.has(sub.name) && !liveRefs.has(sub.name)) {
          partitioned.subassemblyTemplates.delete(sub.name);
          prunedSub = true;
          continue;
        }
        nextSubs.push(sub);
      }
      if (prunedSub) {
        partitioned.subassemblyOrder.splice(0, partitioned.subassemblyOrder.length, ...nextSubs);
      }
    }

    const finalLiveRefs = new Set<string>();
    collectEntryTemplateRefs(partitioned.placementEntries, finalLiveRefs);
    for (const sub of partitioned.subassemblyOrder) {
      collectEntryTemplateRefs(sub.entries, finalLiveRefs);
    }
    const nextParts: PartTemplate[] = [];
    for (const part of partitioned.partOrder) {
      if (referencedPartsBefore.has(part.name) && !finalLiveRefs.has(part.name)) {
        partitioned.partTemplates.delete(part.name);
        continue;
      }
      nextParts.push(part);
    }
    if (nextParts.length !== partitioned.partOrder.length) {
      partitioned.partOrder.splice(0, partitioned.partOrder.length, ...nextParts);
    }
  }

  // 4. Reject any `mate` that references a suppressed target (including aliases of suppressed templates).
  if (hasSuppress) {
    for (const mate of partitioned.rawMateLines) {
      const mateMatch = mate.text.match(MATE_PARTS_RE);
      if (!mateMatch) continue;
      for (const ref of [mateMatch[1], mateMatch[2]]) {
        const rootRef = ref.split('.')[0];
        if (variant.suppresses.has(ref)) {
          errors.push(
            `Line ${mate.lineNo}: Mate references suppressed target "${ref}" in variant "${variant.name}"`,
          );
        } else if (rootRef !== ref && variant.suppresses.has(rootRef)) {
          errors.push(
            `Line ${mate.lineNo}: Mate references suppressed target "${rootRef}" (via "${ref}") in variant "${variant.name}"`,
          );
        } else {
          const suppressedTpl = suppressedAliasToTemplate.get(rootRef);
          if (suppressedTpl !== undefined) {
            errors.push(
              `Line ${mate.lineNo}: Mate references suppressed target "${suppressedTpl}" (via "${ref}") in variant "${variant.name}"`,
            );
          }
        }
      }
    }
  }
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

    const paramMatch = line.text.match(PARAM_DECL_RE);
    if (paramMatch) {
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
const FORBIDDEN_VARIANT_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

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

const PLACE_ALIAS_RE = /^place\s+\S+\s+as\s+([A-Za-z_][A-Za-z0-9_-]*)\b/i;

/**
 * Normalizes re-emitted `variant` blocks against the final (flattened, baked) decompiled text (#6460).
 * Decompile renames bodies and re-derives every material as `mat_N` from per-body appearances, and bakes
 * the compiled configuration. A `suppress` target stays live only if the output still declares it the way
 * the variant matcher resolves targets (`BODY_DECL_RE` body statements, `part`/`subassembly` headers,
 * `place ... as` aliases). `override ... material=` is always kept only as a comment: original material
 * names never survive decompile, so any name match would be coincidental and could paint the wrong material.
 */
export function finalizeDecompiledVariants(lines: string[]): string[] {
  const targets = new Set<string>();
  let inVariant = false;
  for (const ln of lines) {
    if (/^variant\s+\S+\s*:$/.test(ln)) { inVariant = true; continue; }
    if (inVariant && /^\s/.test(ln)) continue;
    inVariant = false;
    if (/^\s/.test(ln)) continue;
    const m = BODY_DECL_RE.exec(ln) ?? PART_HEADER_RE.exec(ln) ?? /^subassembly\s+([A-Za-z_][A-Za-z0-9_-]*)\b/i.exec(ln);
    if (m) targets.add(m[m.length - 1]);
    const alias = PLACE_ALIAS_RE.exec(ln);
    if (alias) targets.add(alias[1]);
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
