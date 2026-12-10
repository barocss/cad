import type { ModelNode, StudioDoc } from '@barocss/cad-model/doc';
import {
  applyDesignConfiguration,
  auditDesignTableEnvelope,
  diffDesignConfigurations,
  evaluateDesignTable,
  exportDesignTableCsv,
  importDesignTableCsv,
  type ConfigurationDiffReport,
  type DesignConfigurationRow,
  type DesignTable,
  type DesignTableEnvelopeAudit,
  type DesignTableEnvelopeRules,
  type DesignTableEvaluationReport,
} from '@barocss/cad-model/engine';

export interface DesignTableFeatureOption {
  readonly key: string;
  readonly label: string;
  readonly kind: string;
  readonly index: number;
  readonly defaultSuppressed: boolean;
}

const NON_SUPPRESSIBLE_KINDS: ReadonlySet<string> = new Set([
  'sketch',
  'datum-plane',
  'datum-axis',
  'datum-point',
  'plane-along-path',
  'construction-plane',
]);

const QUICK_PARAM_SCALE_PRESETS: readonly { readonly suffix: string; readonly scale: number }[] = [
  { suffix: 'Compact', scale: 0.85 },
  { suffix: 'Heavy', scale: 1.15 },
];

const DEFAULT_TABLE_NAME = 'Studio Design Table';

const EMPTY_SUPPRESSED: Readonly<Record<string, boolean>> = {};

function titleCaseKind(kind: string): string {
  return kind
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** Extract user-facing suppressible features from a document for `$STATE@<feature>` toggles. */
export function extractSuppressibleFeatures(doc: StudioDoc): readonly DesignTableFeatureOption[] {
  const kindCounts = new Map<string, number>();
  const out: DesignTableFeatureOption[] = [];
  let sawBaseSolid = false;

  for (let index = 0; index < doc.nodes.length; index++) {
    const node = doc.nodes[index] as ModelNode & { readonly name?: string };
    if (NON_SUPPRESSIBLE_KINDS.has(node.kind)) continue;
    if (!sawBaseSolid) {
      // Keep the primary base feature unsuppressed so variants remain valid solids.
      sawBaseSolid = true;
      continue;
    }
    const nextCount = (kindCounts.get(node.kind) ?? 0) + 1;
    kindCounts.set(node.kind, nextCount);
    const customName = typeof node.name === 'string' && node.name.trim().length > 0 ? node.name.trim() : null;
    const label = customName ?? `${titleCaseKind(node.kind)} ${nextCount}`;
    const key = node.id && node.id.trim().length > 0 ? node.id : String(index);
    out.push({
      key,
      label,
      kind: node.kind,
      index,
      defaultSuppressed: Boolean(node.suppressed),
    });
  }
  return out;
}

/** Seed initial Design Table rows from saved `doc.configurations` or current document state. */
export function seedDesignTableRows(doc: StudioDoc): DesignConfigurationRow[] {
  const saved = doc.configurations ?? {};
  const savedEntries = Object.entries(saved);
  if (savedEntries.length > 0) {
    return savedEntries.map(([name, params]) => ({
      name,
      parameters: { ...doc.parameters, ...params },
    }));
  }

  const suppressed: Record<string, boolean> = {};
  for (const feat of extractSuppressibleFeatures(doc)) {
    if (feat.defaultSuppressed) suppressed[feat.key] = true;
  }

  return [
    {
      name: 'Baseline',
      parameters: { ...doc.parameters },
      ...(Object.keys(suppressed).length > 0 ? { suppressed } : {}),
    },
  ];
}

function uniqueRowName(base: string, existing: ReadonlySet<string>): string {
  if (!existing.has(base)) return base;
  let n = 2;
  while (existing.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/** Create a new editable configuration row cloned from the current document parameters. */
export function createBlankConfigurationRow(
  doc: StudioDoc,
  existingRows: readonly DesignConfigurationRow[],
  baseName = 'Config',
): DesignConfigurationRow {
  const taken = new Set(existingRows.map((r) => r.name));
  return {
    name: uniqueRowName(baseName, taken),
    parameters: { ...doc.parameters },
  };
}

/**
 * Generate quick engineering family variants:
 * - When named parameters exist: Compact (85%) and Heavy (115%) parametric variants.
 * - Otherwise: feature-suppression variants (e.g., `No Hole 1`, `Blank`) so even parameterless parts have instant multi-variant tables.
 */
export function generateQuickFamilyRows(
  doc: StudioDoc,
  existingRows: readonly DesignConfigurationRow[],
): DesignConfigurationRow[] {
  const taken = new Set(existingRows.map((r) => r.name));
  const paramEntries = Object.entries(doc.parameters);
  const generated: DesignConfigurationRow[] = [];

  if (paramEntries.length > 0) {
    for (const preset of QUICK_PARAM_SCALE_PRESETS) {
      const name = uniqueRowName(preset.suffix, taken);
      taken.add(name);
      const scaled: Record<string, number> = {};
      for (const [k, v] of paramEntries) {
        scaled[k] = Number((v * preset.scale).toFixed(2));
      }
      generated.push({ name, parameters: scaled });
    }
    return generated;
  }

  const features = extractSuppressibleFeatures(doc);
  if (features.length > 0) {
    const first = features[0];
    const noFirstName = uniqueRowName(`No ${first.label}`, taken);
    taken.add(noFirstName);
    generated.push({
      name: noFirstName,
      parameters: { ...doc.parameters },
      suppressed: { [first.key]: true },
    });

    if (features.length > 1) {
      const blankName = uniqueRowName('Blank (All Features Off)', taken);
      taken.add(blankName);
      const allSuppressed: Record<string, boolean> = {};
      for (const f of features) allSuppressed[f.key] = true;
      generated.push({
        name: blankName,
        parameters: { ...doc.parameters },
        suppressed: allSuppressed,
      });
    }
  }
  return generated;
}

/** Toggle a `$STATE@<featureKey>` suppression override on a single row immutably. */
export function toggleRowFeatureSuppression(
  row: DesignConfigurationRow,
  featureKey: string,
  defaultSuppressed: boolean,
): DesignConfigurationRow {
  const current = row.suppressed?.[featureKey] ?? defaultSuppressed;
  const nextSuppressed = !current;
  const updated: Record<string, boolean> = { ...(row.suppressed ?? EMPTY_SUPPRESSED) };
  if (nextSuppressed === defaultSuppressed) {
    delete updated[featureKey];
  } else {
    updated[featureKey] = nextSuppressed;
  }
  const copy: DesignConfigurationRow = {
    ...row,
    ...(Object.keys(updated).length > 0 ? { suppressed: updated } : { suppressed: undefined }),
  };
  if (Object.keys(updated).length === 0) {
    const { suppressed: _drop, ...rest } = copy;
    return rest;
  }
  return copy;
}

/** Update a single numeric parameter override on a configuration row immutably. */
export function setRowParameterValue(
  row: DesignConfigurationRow,
  parameter: string,
  value: number,
): DesignConfigurationRow {
  return {
    ...row,
    parameters: {
      ...row.parameters,
      [parameter]: value,
    },
  };
}

/** Build a DesignTable payload from UI rows. */
export function buildDesignTable(
  rows: readonly DesignConfigurationRow[],
  name = DEFAULT_TABLE_NAME,
): DesignTable {
  return { name, rows };
}

/** Evaluate all configuration rows and optionally audit against a max mass envelope. */
export function runDesignTableEvaluation(
  doc: StudioDoc,
  rows: readonly DesignConfigurationRow[],
  maxMassG?: number,
): {
  readonly report: DesignTableEvaluationReport;
  readonly audit: DesignTableEnvelopeAudit;
} {
  const table = buildDesignTable(rows);
  const report = evaluateDesignTable(doc, table, { quality: 6 });
  const rules: DesignTableEnvelopeRules = {
    requireAllValid: true,
    ...(maxMassG !== undefined && Number.isFinite(maxMassG) && maxMassG > 0 ? { maxMassG } : {}),
  };
  const audit = auditDesignTableEnvelope(report, rules);
  return { report, audit };
}

/** Apply a configuration row onto the active StudioDoc (without mutating input), explicitly restoring unsuppressed features. */
export function materializeDesignRow(doc: StudioDoc, row: DesignConfigurationRow): StudioDoc {
  const fullSuppressed: Record<string, boolean> = { ...(row.suppressed ?? EMPTY_SUPPRESSED) };
  for (const feat of extractSuppressibleFeatures(doc)) {
    if (!Object.hasOwn(fullSuppressed, feat.key)) {
      fullSuppressed[feat.key] = false;
    }
  }
  return applyDesignConfiguration(doc, {
    ...row,
    suppressed: fullSuppressed,
  });
}

/** Compare two evaluated configurations cleanly, returning null if either is absent. */
export function safeDiffConfigurations(
  report: DesignTableEvaluationReport | null,
  baseName: string,
  targetName: string,
): ConfigurationDiffReport | null {
  if (!report || !baseName || !targetName || baseName === targetName) return null;
  try {
    return diffDesignConfigurations(report, baseName, targetName);
  } catch {
    return null;
  }
}

/** Export current rows (plus evaluated metrics if available) as SolidWorks-compatible CSV. */
export function exportRowsToCsv(
  rows: readonly DesignConfigurationRow[],
  report?: DesignTableEvaluationReport | null,
): string {
  return exportDesignTableCsv(buildDesignTable(rows), report ?? undefined);
}

/** Parse a SolidWorks-compatible CSV back into DesignConfigurationRow entries. */
export function importRowsFromCsv(csv: string): readonly DesignConfigurationRow[] {
  return importDesignTableCsv(csv, { name: DEFAULT_TABLE_NAME }).rows;
}

/** Format mass delta string like `+1.02 g (+2.4%)`. */
export function formatSignedDelta(delta: number | null, unit: string, pct?: number | null): string {
  if (delta === null || !Number.isFinite(delta)) return '—';
  const sign = delta > 0 ? '+' : '';
  const main = `${sign}${delta.toFixed(2)} ${unit}`;
  if (pct !== undefined && pct !== null && Number.isFinite(pct)) {
    return `${main} (${sign}${pct.toFixed(1)}%)`;
  }
  return main;
}

/** Format 3D bounding box tuple in mm. */
export function formatBboxMM(bbox: readonly [number, number, number] | null): string {
  if (!bbox) return '—';
  return `${bbox[0].toFixed(1)} × ${bbox[1].toFixed(1)} × ${bbox[2].toFixed(1)} mm`;
}
