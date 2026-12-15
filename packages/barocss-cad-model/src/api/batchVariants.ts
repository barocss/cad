// Batch Configuration Variant Planning, Evaluation & Manifest/CSV Formatting (#3872).
// Pure TypeScript with zero `node:*` or DOM globals so CLI, MCP, and browser Studio share one source of truth.
import type { ConfigurationRow, StudioDoc } from '../doc/types';
import { bodyKey } from '../doc/graph';
import { featureId, nodeIndexOf, withConfigurationRowIds } from '../doc/ids';
import { lookKeyChain } from '../doc/lookKey';
import { materialData } from '../doc/materials';
import { boundsOf } from '../engine/bounds';
import {
  applyConfigurationToDoc,
  findConfigurationRow,
  migrateLegacyConfigurations,
  type ResolvedConfigurationRow,
} from '../engine/configurations';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';

export const VARIANT_MANIFEST_SCHEMA = 'barocss-cad-variant-manifest' as const;
export const DEFAULT_VARIANT_FILENAME_TEMPLATE = '{design}_{configName}_{rowId}.{ext}' as const;
export const VARIANT_EXPORT_FORMATS = ['step', 'stl', '3mf', 'dxf', 'pdf', 'glb', 'svg'] as const;
export type VariantExportFormat = (typeof VARIANT_EXPORT_FORMATS)[number];

const DEFAULT_DENSITY_G_PER_CM3 = 2.7;

export interface VariantBboxSummary {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly size: readonly [number, number, number];
}

export interface VariantFailedFeature {
  readonly featureId?: string;
  readonly nodeIndex?: number;
  readonly code: string;
  readonly message: string;
}

export interface VariantArtifactEntry {
  readonly format: VariantExportFormat;
  readonly filename: string;
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface VariantReportEntry {
  readonly rowId: string;
  readonly id: string;
  readonly name: string;
  readonly partNumber?: string;
  readonly ok: boolean;
  readonly status: 'passed' | 'failed';
  readonly bodyCount: number;
  readonly volumeMM3: number | null;
  readonly surfaceAreaMM2: number | null;
  readonly massG: number | null;
  readonly densityGPerCm3: number;
  readonly centroidMM: readonly [number, number, number] | null;
  readonly bboxMM: VariantBboxSummary | null;
  readonly failedFeatures: readonly VariantFailedFeature[];
  readonly artifacts: readonly VariantArtifactEntry[];
}

export interface VariantBatchManifest {
  readonly schema: typeof VARIANT_MANIFEST_SCHEMA;
  readonly version: 1;
  readonly design: string;
  readonly formats: readonly VariantExportFormat[];
  readonly template: string;
  readonly outDir?: string;
  readonly manifestPath?: string;
  readonly csvPath?: string;
  readonly totalCount: number;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly allPassed: boolean;
  readonly variants: readonly VariantReportEntry[];
}

export interface SelectVariantRowsOptions {
  /** Explicit subset of configuration `rowId`, `id`, or `name` selectors (preserves requested order). */
  readonly rowIds?: readonly string[];
  /** Case-insensitive substring filter applied against `rowId`, `id`, `name`, and `partNumber`. */
  readonly filter?: string;
}

export interface VariantFilenameVars {
  readonly design: string;
  readonly configName: string;
  readonly configId: string;
  readonly rowId: string;
  readonly partNumber?: string;
  readonly ext: string;
  readonly index: number;
}

/**
 * Selects configuration rows from `doc.designTable` (or legacy `doc.configurations`),
 * guaranteeing deterministic immutable `rowId`s on every returned row.
 */
export function selectVariantRows(
  doc: StudioDoc,
  options: SelectVariantRowsOptions = {},
): readonly ConfigurationRow[] {
  const baseTable = doc.designTable
    ? withConfigurationRowIds(doc.designTable)
    : doc.configurations && Object.keys(doc.configurations).length > 0
      ? withConfigurationRowIds(migrateLegacyConfigurations(doc))
      : null;

  if (!baseTable || baseTable.rows.length === 0) {
    return [];
  }

  let selected: ConfigurationRow[];
  if (options.rowIds && options.rowIds.length > 0) {
    const picked: ConfigurationRow[] = [];
    const seen = new Set<string>();
    for (const selector of options.rowIds) {
      const trimmed = selector.trim();
      if (!trimmed) continue;
      const found = findConfigurationRow(baseTable, trimmed);
      if (!found) {
        throw new Error(`Unknown configuration row selector '${trimmed}'.`);
      }
      const key = found.rowId ?? found.id;
      if (!seen.has(key)) {
        seen.add(key);
        picked.push(found);
      }
    }
    selected = picked;
  } else {
    selected = [...baseTable.rows];
  }

  if (options.filter && options.filter.trim()) {
    const needle = options.filter.trim().toLowerCase();
    selected = selected.filter((row) =>
      (row.rowId ?? '').toLowerCase().includes(needle)
      || row.id.toLowerCase().includes(needle)
      || row.name.toLowerCase().includes(needle)
      || (row.partNumber ?? '').toLowerCase().includes(needle),
    );
  }

  return selected;
}

/** Sanitizes a single filename template token so interpolated filenames stay flat, portable, and traversal-free. */
export function sanitizeVariantToken(raw: string, fallback = 'item'): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Interpolates a batch variant filename template such as `{design}_{configName}_{rowId}.{ext}`.
 * Rejects path separators and traversal sequences so every filename is a clean leaf file inside `outDir`.
 */
export function formatVariantFilename(
  template: string,
  vars: VariantFilenameVars,
): string {
  const tpl = template.trim() || DEFAULT_VARIANT_FILENAME_TEMPLATE;
  if (
    tpl.includes('/')
    || tpl.includes('\\')
    || tpl.includes('..')
    || /[:*?"<>|]/.test(tpl)
    || hasControlChars(tpl)
  ) {
    throw new Error(`Invalid variant filename template '${template}': path separators, '..', and OS-invalid characters are not allowed.`);
  }
  const extClean = sanitizeVariantToken(vars.ext.replace(/^\.+/, ''), 'bin').toLowerCase();
  const tokenMap: Record<string, string> = {
    design: sanitizeVariantToken(vars.design, 'part'),
    configName: sanitizeVariantToken(vars.configName, vars.rowId),
    configId: sanitizeVariantToken(vars.configId, vars.rowId),
    rowId: sanitizeVariantToken(vars.rowId, `cfg_${vars.index + 1}`),
    partNumber: sanitizeVariantToken(vars.partNumber ?? vars.configId, vars.rowId),
    ext: extClean,
    index: String(vars.index + 1).padStart(3, '0'),
  };
  let rendered = tpl.replace(/\{([A-Za-z0-9_]+)\}/g, (_match, key: string) =>
    Object.hasOwn(tokenMap, key) ? tokenMap[key] : '',
  );
  // Collapse redundant separators/dots (prevents post-interpolation '..' from empty/unknown tokens)
  rendered = rendered
    .replace(/[:*?"<>|/\\]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/_+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '');
  if (!rendered) {
    rendered = `${tokenMap.design}_${tokenMap.configName}_${tokenMap.rowId}.${extClean}`;
  }
  const suffix = `.${extClean}`;
  if (!rendered.toLowerCase().endsWith(suffix)) {
    rendered = `${rendered}${suffix}`;
  }
  // Final safety normalization in case stem ended with a dot before suffix
  rendered = rendered.replace(/\.{2,}/g, '.');
  return rendered;
}

function roundNum(value: number, decimals = 6): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** decimals;
  const r = Math.round(value * factor) / factor;
  return Object.is(r, -0) ? 0 : r;
}

function densityFromMaterialName(matName: string | undefined): number | null {
  if (!matName) return null;
  const data = materialData(matName);
  // `MaterialData.density` is already in g/cm³ (e.g. al6061 = 2.7, steel = 7.85).
  return data && Number.isFinite(data.density) && data.density > 0 ? data.density : null;
}

function densityForBodyGPerCm3(doc: StudioDoc, body: BodyResult): number {
  const direct = densityFromMaterialName(doc.bodies?.[body.key]?.material);
  if (direct !== null) return direct;

  if (doc.bodies) {
    for (const k of lookKeyChain(doc.nodes, body)) {
      const d = densityFromMaterialName(doc.bodies[k]?.material);
      if (d !== null) return d;
    }
    // Also match named `doc.outputs` aliases (e.g. `outputs: { bodyA: { node: 1, side: 'solid' } }` + `bodies.bodyA`)
    for (const [outKey, ref] of Object.entries(doc.outputs ?? {})) {
      const fid = featureId(doc.nodes, ref.node);
      const refFeatureKey = ref.side === 'solid' ? fid : `${fid}_${ref.side}`;
      const refBodyKey = bodyKey(ref, doc.nodes);
      if (refFeatureKey === body.key || refBodyKey === body.key) {
        const d = densityFromMaterialName(doc.bodies[outKey]?.material);
        if (d !== null) return d;
      }
    }
  }

  if (body.key.includes('/') && doc.instances?.length) {
    const slash = body.key.indexOf('/');
    const instId = body.key.slice(0, slash);
    const subKey = body.key.slice(slash + 1);
    const inst = doc.instances.find(i => i.id === instId);
    if (inst) {
      const subChain = lookKeyChain(inst.doc.nodes, { key: subKey });
      for (const k of [subKey, ...subChain]) {
        const d =
          densityFromMaterialName(inst.looks?.[k]?.material)
          ?? densityFromMaterialName(inst.doc.bodies?.[k]?.material);
        if (d !== null) return d;
      }
      const fromInstWildcard =
        densityFromMaterialName(inst.looks?.['*']?.material)
        ?? densityFromMaterialName(inst.doc.bodies?.['*']?.material);
      if (fromInstWildcard !== null) return fromInstWildcard;
    }
  }

  const wildcard = densityFromMaterialName(doc.bodies?.['*']?.material);
  if (wildcard !== null) return wildcard;

  return DEFAULT_DENSITY_G_PER_CM3;
}

function resolveDocDensityGPerCm3(doc: StudioDoc, bodies: readonly BodyResult[]): number {
  if (bodies.length > 0) {
    return densityForBodyGPerCm3(doc, bodies[0]);
  }
  if (doc.bodies) {
    const keys = Object.keys(doc.bodies).sort();
    for (const k of keys) {
      const d = densityFromMaterialName(doc.bodies[k]?.material);
      if (d !== null) return d;
    }
  }
  return DEFAULT_DENSITY_G_PER_CM3;
}

export interface EvaluatedVariantRow {
  readonly row: ConfigurationRow;
  readonly resolvedRow: ResolvedConfigurationRow | null;
  readonly doc: StudioDoc;
  readonly bodies: readonly BodyResult[];
  readonly metrics: Omit<VariantReportEntry, 'artifacts'>;
}

/**
 * Materializes and evaluates one configuration row, capturing physical metrics (`volumeMM3`, `surfaceAreaMM2`,
 * `massG`, `bboxMM`, `centroidMM`) and structured `failedFeatures` without throwing on geometry refusals.
 */
export function evaluateVariantRow(
  master: StudioDoc,
  row: ConfigurationRow,
  quality = 8,
): EvaluatedVariantRow {
  const normalizedMaster: StudioDoc = master.designTable
    ? { ...master, designTable: withConfigurationRowIds(master.designTable) }
    : master;
  const rowId = row.rowId ?? row.id;
  let cfgDoc: StudioDoc = normalizedMaster;
  let resolvedRow: ResolvedConfigurationRow | null = null;
  try {
    const applied = applyConfigurationToDoc(normalizedMaster, rowId);
    cfgDoc = applied.doc;
    resolvedRow = applied.resolvedRow;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      row,
      resolvedRow: null,
      doc: normalizedMaster,
      bodies: [],
      metrics: {
        rowId,
        id: row.id,
        name: row.name,
        ...(row.partNumber ? { partNumber: row.partNumber } : {}),
        ok: false,
        status: 'failed',
        bodyCount: 0,
        volumeMM3: null,
        surfaceAreaMM2: null,
        massG: null,
        densityGPerCm3: DEFAULT_DENSITY_G_PER_CM3,
        centroidMM: null,
        bboxMM: null,
        failedFeatures: [{ code: 'CONFIGURATION_APPLY_FAILED', message }],
      },
    };
  }

  const evalRes = evaluateDoc(cfgDoc, 0, quality, false);
  if (!evalRes.ok) {
    const err = evalRes.error;
    const nodeIdx = err.feature !== undefined ? nodeIndexOf(cfgDoc.nodes, err.feature) : -1;
    const failed: VariantFailedFeature = {
      ...(err.feature !== undefined ? { featureId: err.feature } : {}),
      ...(nodeIdx >= 0 ? { nodeIndex: nodeIdx } : {}),
      code: err.code ?? 'EVALUATION_FAILED',
      message: err.detail || err.title,
    };
    return {
      row,
      resolvedRow,
      doc: cfgDoc,
      bodies: [],
      metrics: {
        rowId,
        id: resolvedRow?.id ?? row.id,
        name: resolvedRow?.name ?? row.name,
        ...(resolvedRow?.partNumber ?? row.partNumber
          ? { partNumber: resolvedRow?.partNumber ?? row.partNumber }
          : {}),
        ok: false,
        status: 'failed',
        bodyCount: 0,
        volumeMM3: null,
        surfaceAreaMM2: null,
        massG: null,
        densityGPerCm3: resolveDocDensityGPerCm3(cfgDoc, []),
        centroidMM: null,
        bboxMM: null,
        failedFeatures: [failed],
      },
    };
  }

  const solids = evalRes.bodies.filter(b => b.family !== 'point-cloud');
  let volSum = 0;
  let massSum = 0;
  let volValid = solids.length > 0;
  let areaSum = 0;
  let areaValid = solids.length > 0;
  let cgX = 0;
  let cgY = 0;
  let cgZ = 0;
  let cgValid = solids.length > 0;

  for (const b of solids) {
    if (b.volume === null || !Number.isFinite(b.volume)) {
      volValid = false;
      cgValid = false;
    } else {
      const bodyDensity = densityForBodyGPerCm3(cfgDoc, b);
      volSum += b.volume;
      massSum += (b.volume / 1000) * bodyDensity;
      if (b.centroid && b.centroid.every(Number.isFinite)) {
        cgX += b.volume * b.centroid[0];
        cgY += b.volume * b.centroid[1];
        cgZ += b.volume * b.centroid[2];
      } else {
        cgValid = false;
      }
    }
    if (b.area === undefined || !Number.isFinite(b.area)) {
      areaValid = false;
    } else {
      areaSum += b.area;
    }
  }

  const density = volValid && Math.abs(volSum) > 1e-12
    ? roundNum(massSum / (volSum / 1000), 6)
    : resolveDocDensityGPerCm3(cfgDoc, solids);
  const volumeMM3 = volValid ? roundNum(volSum, 6) : null;
  const surfaceAreaMM2 = areaValid ? roundNum(areaSum, 6) : null;
  const massG = volValid ? roundNum(massSum, 6) : null;
  const centroidMM: readonly [number, number, number] | null =
    cgValid && Math.abs(volSum) > 1e-12
      ? [roundNum(cgX / volSum, 6), roundNum(cgY / volSum, 6), roundNum(cgZ / volSum, 6)]
      : null;
  const box = boundsOf(solids);
  const bboxMM: VariantBboxSummary | null = box
    ? {
        min: [roundNum(box.min[0], 6), roundNum(box.min[1], 6), roundNum(box.min[2], 6)],
        max: [roundNum(box.max[0], 6), roundNum(box.max[1], 6), roundNum(box.max[2], 6)],
        size: [
          roundNum(box.max[0] - box.min[0], 6),
          roundNum(box.max[1] - box.min[1], 6),
          roundNum(box.max[2] - box.min[2], 6),
        ],
      }
    : null;

  return {
    row,
    resolvedRow,
    doc: cfgDoc,
    bodies: solids,
    metrics: {
      rowId,
      id: resolvedRow?.id ?? row.id,
      name: resolvedRow?.name ?? row.name,
      ...(resolvedRow?.partNumber ?? row.partNumber
        ? { partNumber: resolvedRow?.partNumber ?? row.partNumber }
        : {}),
      ok: true,
      status: 'passed',
      bodyCount: solids.length,
      volumeMM3,
      surfaceAreaMM2,
      massG,
      densityGPerCm3: roundNum(density, 6),
      centroidMM,
      bboxMM,
      failedFeatures: [],
    },
  };
}

function escapeCsvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Formats a `VariantBatchManifest` into deterministic RFC-4180 `variants.csv` summary text (#3872).
 */
export function formatVariantsCsv(manifest: VariantBatchManifest): string {
  const headers = [
    'rowId',
    'id',
    'name',
    'partNumber',
    'status',
    'bodyCount',
    'volumeMM3',
    'surfaceAreaMM2',
    'massG',
    'bboxX_mm',
    'bboxY_mm',
    'bboxZ_mm',
    'failedFeatures',
    'files',
  ];
  const lines = [headers.join(',')];
  for (const v of manifest.variants) {
    const failedText = v.failedFeatures
      .map(f => `${f.featureId ? `${f.featureId}:` : ''}${f.code}: ${f.message}`)
      .join('; ');
    const filesText = v.artifacts.map(a => a.filename).join('; ');
    const row = [
      v.rowId,
      v.id,
      v.name,
      v.partNumber ?? '',
      v.status,
      String(v.bodyCount),
      v.volumeMM3 !== null ? String(v.volumeMM3) : '',
      v.surfaceAreaMM2 !== null ? String(v.surfaceAreaMM2) : '',
      v.massG !== null ? String(v.massG) : '',
      v.bboxMM ? String(v.bboxMM.size[0]) : '',
      v.bboxMM ? String(v.bboxMM.size[1]) : '',
      v.bboxMM ? String(v.bboxMM.size[2]) : '',
      failedText,
      filesText,
    ];
    lines.push(row.map(escapeCsvField).join(','));
  }
  return `${lines.join('\n')}\n`;
}
