// Autodesk Inventor iParts / SolidWorks Design Tables — Parametric Configuration Family Engine (#2255 Item 4):
// 1. applyDesignConfiguration / evaluateDesignTable (batch parameter + feature suppression regeneration)
// 2. diffDesignConfigurations (exact parametric, suppression & geometric delta comparison)
// 3. auditDesignTableEnvelope (family-wide engineering envelope / mass / bbox / custom rule audit)
// 4. exportDesignTableCsv / importDesignTableCsv (lossless SolidWorks $STATE@Feature CSV round-trip)
import type { ModelNode, StudioDoc } from '../doc/types';
import { boundsOf } from './bounds';
import { evaluateDoc } from './evaluate';
import { syncParameterDrivenExpressions } from './parameterUsages';

const DEFAULT_DENSITY_G_PER_CM3 = 2.7;

export interface DesignConfigurationRow {
  readonly name: string;
  readonly partNumber?: string;
  readonly description?: string;
  readonly material?: string;
  readonly densityGPerCm3?: number;
  readonly parameters: Readonly<Record<string, number>>;
  /** SolidWorks `$STATE@<featureId>` overrides (keyed by node `id` or numeric node index string). */
  readonly suppressed?: Readonly<Record<string, boolean>>;
}

export interface DesignTable {
  readonly name?: string;
  readonly defaultConfiguration?: string;
  readonly densityGPerCm3?: number;
  readonly rows: readonly DesignConfigurationRow[];
}

export interface EvaluatedConfiguration {
  readonly name: string;
  readonly partNumber?: string;
  readonly material?: string;
  readonly densityGPerCm3: number;
  readonly row: DesignConfigurationRow;
  readonly doc: StudioDoc;
  readonly ok: boolean;
  readonly error?: string;
  readonly bodyCount: number;
  readonly volumeMM3: number | null;
  readonly surfaceAreaMM2: number | null;
  readonly massG: number | null;
  readonly centroid: readonly [number, number, number] | null;
  readonly bboxMM: readonly [number, number, number] | null;
  readonly evalTimeMs: number;
}

export interface DesignTableEvaluationReport {
  readonly tableName?: string;
  readonly totalCount: number;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly allValid: boolean;
  readonly variants: readonly EvaluatedConfiguration[];
  readonly minMassG: number | null;
  readonly maxMassG: number | null;
  readonly minVolumeMM3: number | null;
  readonly maxVolumeMM3: number | null;
}

export interface ConfigurationParameterDiff {
  readonly parameter: string;
  readonly base: number | null;
  readonly target: number | null;
  readonly delta: number | null;
  readonly pctChange: number | null;
}

export interface ConfigurationSuppressionDiff {
  readonly featureKey: string;
  readonly baseSuppressed: boolean;
  readonly targetSuppressed: boolean;
}

export interface ConfigurationDiffReport {
  readonly baseName: string;
  readonly targetName: string;
  readonly parameterDiffs: readonly ConfigurationParameterDiff[];
  readonly suppressionDiffs: readonly ConfigurationSuppressionDiff[];
  readonly deltaVolumeMM3: number | null;
  readonly deltaVolumePct: number | null;
  readonly deltaMassG: number | null;
  readonly deltaMassPct: number | null;
  readonly deltaSurfaceAreaMM2: number | null;
  readonly deltaBboxMM: readonly [number, number, number] | null;
}

export interface DesignTableEnvelopeRules {
  readonly requireAllValid?: boolean;
  readonly minMassG?: number;
  readonly maxMassG?: number;
  readonly minVolumeMM3?: number;
  readonly maxVolumeMM3?: number;
  readonly maxBboxMM?: readonly [number | null, number | null, number | null];
  readonly customRules?: readonly {
    readonly id: string;
    readonly check: (variant: EvaluatedConfiguration) => string | null;
  }[];
}

export interface DesignTableEnvelopeViolation {
  readonly configuration: string;
  readonly ruleId: string;
  readonly message: string;
}

export interface DesignTableEnvelopeAudit {
  readonly passed: boolean;
  readonly checkedVariants: number;
  readonly violations: readonly DesignTableEnvelopeViolation[];
}

let dtEvalSeq = 1;

/** Materialize a single DesignConfigurationRow onto a StudioDoc without mutating the input document. */
export function applyDesignConfiguration(
  doc: StudioDoc,
  row: DesignConfigurationRow,
): StudioDoc {
  const suppressedOverrides = row.suppressed ?? {};
  const hasSuppressions = Object.keys(suppressedOverrides).length > 0;

  let nodes: ModelNode[] = doc.nodes;
  if (hasSuppressions) {
    nodes = doc.nodes.map((node, index) => {
      const byId = node.id !== undefined ? suppressedOverrides[node.id] : undefined;
      const byIdx = suppressedOverrides[String(index)];
      const override = byId !== undefined ? byId : byIdx;
      if (override === undefined) return node;
      if (override) {
        return { ...node, suppressed: true };
      }
      if (!node.suppressed) return node;
      const copy = { ...node };
      delete (copy as { suppressed?: boolean }).suppressed;
      return copy;
    });
  }

  const nextDoc: StudioDoc = {
    ...doc,
    nodes,
    parameters: {
      ...doc.parameters,
      ...row.parameters,
    },
  };
  return syncParameterDrivenExpressions(nextDoc);
}

/**
 * Evaluate every configuration in a DesignTable against a base StudioDoc,
 * returning exact volume, mass, surface area, centroid, bounding box, and pass/fail status per variant.
 */
export function evaluateDesignTable(
  doc: StudioDoc,
  table: DesignTable,
  options: { readonly quality?: number } = {},
): DesignTableEvaluationReport {
  const quality = options.quality ?? 8;
  const seenNames = new Set<string>();
  for (const row of table.rows) {
    if (!row.name.trim()) {
      throw new Error('design table configuration row name must be non-empty');
    }
    if (seenNames.has(row.name)) {
      throw new Error(`duplicate configuration name "${row.name}" in design table`);
    }
    seenNames.add(row.name);
  }

  const variants: EvaluatedConfiguration[] = [];
  let passedCount = 0;
  let minMassG: number | null = null;
  let maxMassG: number | null = null;
  let minVolumeMM3: number | null = null;
  let maxVolumeMM3: number | null = null;

  for (const row of table.rows) {
    const density = row.densityGPerCm3 ?? table.densityGPerCm3 ?? DEFAULT_DENSITY_G_PER_CM3;
    const t0 = performance.now();
    let cfgDoc: StudioDoc;
    try {
      cfgDoc = applyDesignConfiguration(doc, row);
    } catch (err) {
      variants.push({
        name: row.name,
        ...(row.partNumber ? { partNumber: row.partNumber } : {}),
        ...(row.material ? { material: row.material } : {}),
        densityGPerCm3: density,
        row,
        doc,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        bodyCount: 0,
        volumeMM3: null,
        surfaceAreaMM2: null,
        massG: null,
        centroid: null,
        bboxMM: null,
        evalTimeMs: performance.now() - t0,
      });
      continue;
    }

    const res = evaluateDoc(cfgDoc, dtEvalSeq++, quality, false);
    const evalTimeMs = performance.now() - t0;

    if (!res.ok) {
      variants.push({
        name: row.name,
        ...(row.partNumber ? { partNumber: row.partNumber } : {}),
        ...(row.material ? { material: row.material } : {}),
        densityGPerCm3: density,
        row,
        doc: cfgDoc,
        ok: false,
        error: res.error.detail || res.error.title,
        bodyCount: 0,
        volumeMM3: null,
        surfaceAreaMM2: null,
        massG: null,
        centroid: null,
        bboxMM: null,
        evalTimeMs,
      });
      continue;
    }

    const solids = res.bodies.filter((b) => b.family !== 'point-cloud');
    let volSum = 0;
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
        volSum += b.volume;
        if (b.centroid) {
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

    const volumeMM3 = volValid ? volSum : null;
    const surfaceAreaMM2 = areaValid ? areaSum : null;
    const massG = volumeMM3 !== null ? (volumeMM3 / 1000) * density : null;
    const centroid: readonly [number, number, number] | null =
      cgValid && Math.abs(volSum) > 1e-12 ? [cgX / volSum, cgY / volSum, cgZ / volSum] : null;
    const box = boundsOf(solids);
    const bboxMM: readonly [number, number, number] | null = box
      ? [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]]
      : null;

    passedCount++;
    if (massG !== null) {
      minMassG = minMassG === null ? massG : Math.min(minMassG, massG);
      maxMassG = maxMassG === null ? massG : Math.max(maxMassG, massG);
    }
    if (volumeMM3 !== null) {
      minVolumeMM3 = minVolumeMM3 === null ? volumeMM3 : Math.min(minVolumeMM3, volumeMM3);
      maxVolumeMM3 = maxVolumeMM3 === null ? volumeMM3 : Math.max(maxVolumeMM3, volumeMM3);
    }

    variants.push({
      name: row.name,
      ...(row.partNumber ? { partNumber: row.partNumber } : {}),
      ...(row.material ? { material: row.material } : {}),
      densityGPerCm3: density,
      row,
      doc: cfgDoc,
      ok: true,
      bodyCount: solids.length,
      volumeMM3,
      surfaceAreaMM2,
      massG,
      centroid,
      bboxMM,
      evalTimeMs,
    });
  }

  return {
    ...(table.name ? { tableName: table.name } : {}),
    totalCount: variants.length,
    passedCount,
    failedCount: variants.length - passedCount,
    allValid: passedCount === variants.length,
    variants,
    minMassG,
    maxMassG,
    minVolumeMM3,
    maxVolumeMM3,
  };
}

/** Compare two evaluated configurations from a DesignTableEvaluationReport side by side. */
export function diffDesignConfigurations(
  report: DesignTableEvaluationReport,
  baseName: string,
  targetName: string,
): ConfigurationDiffReport {
  const base = report.variants.find((v) => v.name === baseName);
  const target = report.variants.find((v) => v.name === targetName);
  if (!base) throw new Error(`base configuration "${baseName}" not found`);
  if (!target) throw new Error(`target configuration "${targetName}" not found`);

  const paramKeys = new Set([
    ...Object.keys(base.doc.parameters),
    ...Object.keys(target.doc.parameters),
  ]);
  const parameterDiffs: ConfigurationParameterDiff[] = [];
  for (const key of [...paramKeys].sort()) {
    const bv = base.doc.parameters[key];
    const tv = target.doc.parameters[key];
    if (bv === tv) continue;
    const delta = bv !== undefined && tv !== undefined ? tv - bv : null;
    const pctChange = delta !== null && bv !== 0 ? (delta / bv) * 100 : null;
    parameterDiffs.push({
      parameter: key,
      base: bv ?? null,
      target: tv ?? null,
      delta,
      pctChange,
    });
  }

  const supKeys = new Set([
    ...Object.keys(base.row.suppressed ?? {}),
    ...Object.keys(target.row.suppressed ?? {}),
  ]);
  const suppressionDiffs: ConfigurationSuppressionDiff[] = [];
  for (const key of [...supKeys].sort()) {
    const bs = Boolean(base.row.suppressed?.[key]);
    const ts = Boolean(target.row.suppressed?.[key]);
    if (bs !== ts) {
      suppressionDiffs.push({ featureKey: key, baseSuppressed: bs, targetSuppressed: ts });
    }
  }

  const deltaVolumeMM3 =
    base.volumeMM3 !== null && target.volumeMM3 !== null ? target.volumeMM3 - base.volumeMM3 : null;
  const deltaVolumePct =
    deltaVolumeMM3 !== null && base.volumeMM3 && Math.abs(base.volumeMM3) > 1e-12
      ? (deltaVolumeMM3 / base.volumeMM3) * 100
      : null;
  const deltaMassG = base.massG !== null && target.massG !== null ? target.massG - base.massG : null;
  const deltaMassPct =
    deltaMassG !== null && base.massG && Math.abs(base.massG) > 1e-12
      ? (deltaMassG / base.massG) * 100
      : null;
  const deltaSurfaceAreaMM2 =
    base.surfaceAreaMM2 !== null && target.surfaceAreaMM2 !== null
      ? target.surfaceAreaMM2 - base.surfaceAreaMM2
      : null;
  const deltaBboxMM: readonly [number, number, number] | null =
    base.bboxMM && target.bboxMM
      ? [
          target.bboxMM[0] - base.bboxMM[0],
          target.bboxMM[1] - base.bboxMM[1],
          target.bboxMM[2] - base.bboxMM[2],
        ]
      : null;

  return {
    baseName,
    targetName,
    parameterDiffs,
    suppressionDiffs,
    deltaVolumeMM3,
    deltaVolumePct,
    deltaMassG,
    deltaMassPct,
    deltaSurfaceAreaMM2,
    deltaBboxMM,
  };
}

/** Audit an entire evaluated configuration family against engineering envelope rules. */
export function auditDesignTableEnvelope(
  report: DesignTableEvaluationReport,
  rules: DesignTableEnvelopeRules = {},
): DesignTableEnvelopeAudit {
  const requireAllValid = rules.requireAllValid ?? true;
  const violations: DesignTableEnvelopeViolation[] = [];

  for (const v of report.variants) {
    if (!v.ok) {
      if (requireAllValid) {
        violations.push({
          configuration: v.name,
          ruleId: 'REGENERATION_FAILED',
          message: `configuration "${v.name}" failed to regenerate: ${v.error ?? 'unknown error'}`,
        });
      }
      continue;
    }
    if (rules.minMassG !== undefined && (v.massG === null || v.massG < rules.minMassG - 1e-6)) {
      violations.push({
        configuration: v.name,
        ruleId: 'MIN_MASS',
        message: `mass ${v.massG?.toFixed(3) ?? 'null'} g is below minimum ${rules.minMassG} g`,
      });
    }
    if (rules.maxMassG !== undefined && (v.massG === null || v.massG > rules.maxMassG + 1e-6)) {
      violations.push({
        configuration: v.name,
        ruleId: 'MAX_MASS',
        message: `mass ${v.massG?.toFixed(3) ?? 'null'} g exceeds maximum ${rules.maxMassG} g`,
      });
    }
    if (rules.minVolumeMM3 !== undefined && (v.volumeMM3 === null || v.volumeMM3 < rules.minVolumeMM3 - 1e-4)) {
      violations.push({
        configuration: v.name,
        ruleId: 'MIN_VOLUME',
        message: `volume ${v.volumeMM3?.toFixed(2) ?? 'null'} mm^3 is below minimum ${rules.minVolumeMM3} mm^3`,
      });
    }
    if (rules.maxVolumeMM3 !== undefined && (v.volumeMM3 === null || v.volumeMM3 > rules.maxVolumeMM3 + 1e-4)) {
      violations.push({
        configuration: v.name,
        ruleId: 'MAX_VOLUME',
        message: `volume ${v.volumeMM3?.toFixed(2) ?? 'null'} mm^3 exceeds maximum ${rules.maxVolumeMM3} mm^3`,
      });
    }
    if (rules.maxBboxMM && v.bboxMM) {
      const axes = ['X', 'Y', 'Z'] as const;
      for (let i = 0; i < 3; i++) {
        const lim = rules.maxBboxMM[i];
        if (lim !== null && v.bboxMM[i] > lim + 1e-4) {
          violations.push({
            configuration: v.name,
            ruleId: `MAX_BBOX_${axes[i]}`,
            message: `bbox ${axes[i]} ${v.bboxMM[i].toFixed(2)} mm exceeds envelope ${lim} mm`,
          });
        }
      }
    }
    for (const custom of rules.customRules ?? []) {
      const msg = custom.check(v);
      if (msg !== null) {
        violations.push({
          configuration: v.name,
          ruleId: custom.id,
          message: msg,
        });
      }
    }
  }

  return {
    passed: violations.length === 0,
    checkedVariants: report.variants.length,
    violations,
  };
}

// =====================================================================================================================
// SOLIDWORKS-COMPATIBLE CSV DESIGN TABLE IMPORT / EXPORT ($STATE@FeatureName)
// =====================================================================================================================

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

/**
 * Export a DesignTable (and optional evaluated metrics) to SolidWorks-compatible CSV
 * using `$STATE@<featureId>` (`S` / `U`) columns for feature suppression overrides.
 */
export function exportDesignTableCsv(
  table: DesignTable,
  report?: DesignTableEvaluationReport,
): string {
  const paramCols = [
    ...new Set(table.rows.flatMap((r) => Object.keys(r.parameters))),
  ].sort();
  const stateCols = [
    ...new Set(table.rows.flatMap((r) => Object.keys(r.suppressed ?? {}))),
  ].sort();

  const headers = [
    'Configuration',
    'PartNumber',
    'Material',
    'Density_g_cm3',
    ...paramCols,
    ...stateCols.map((k) => `$STATE@${k}`),
    ...(report ? ['$STATUS', '$VOLUME_mm3', '$MASS_g'] : []),
  ];

  const variantByName = new Map(report?.variants.map((v) => [v.name, v]) ?? []);
  const lines = [headers.map(csvEscape).join(',')];

  for (const row of table.rows) {
    const v = variantByName.get(row.name);
    const cells: string[] = [
      row.name,
      row.partNumber ?? '',
      row.material ?? '',
      row.densityGPerCm3 !== undefined ? String(row.densityGPerCm3) : '',
      ...paramCols.map((p) => (row.parameters[p] !== undefined ? String(row.parameters[p]) : '')),
      ...stateCols.map((k) => {
        const s = row.suppressed?.[k];
        return s === undefined ? '' : s ? 'S' : 'U';
      }),
    ];
    if (report) {
      cells.push(
        v?.ok ? 'OK' : 'FAIL',
        v?.volumeMM3 !== null && v?.volumeMM3 !== undefined ? v.volumeMM3.toFixed(3) : '',
        v?.massG !== null && v?.massG !== undefined ? v.massG.toFixed(3) : '',
      );
    }
    lines.push(cells.map(csvEscape).join(','));
  }

  return lines.join('\n');
}

/**
 * Import a SolidWorks-compatible CSV Design Table back into a structured `DesignTable`.
 * Read-only computed columns (`$STATUS`, `$VOLUME_mm3`, `$MASS_g`, `$AREA_mm2`) are automatically skipped.
 */
export function importDesignTableCsv(
  csv: string,
  options: { readonly name?: string; readonly densityGPerCm3?: number } = {},
): DesignTable {
  const rawLines = csv
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  if (rawLines.length < 2) {
    throw new Error('design table CSV must have a header row and at least one configuration row');
  }

  const headers = parseCsvLine(rawLines[0]).map((h) => h.trim());
  const cfgIdx = headers.findIndex((h) => h.toLowerCase() === 'configuration');
  if (cfgIdx < 0) {
    throw new Error('design table CSV requires a "Configuration" header column');
  }

  const rows: DesignConfigurationRow[] = [];
  for (let r = 1; r < rawLines.length; r++) {
    const cells = parseCsvLine(rawLines[r]);
    const name = (cells[cfgIdx] ?? '').trim();
    if (!name) continue;

    let partNumber: string | undefined;
    let material: string | undefined;
    let densityGPerCm3: number | undefined;
    const parameters: Record<string, number> = {};
    const suppressed: Record<string, boolean> = {};

    for (let c = 0; c < headers.length; c++) {
      if (c === cfgIdx) continue;
      const h = headers[c];
      const rawVal = (cells[c] ?? '').trim();
      if (!rawVal) continue;

      if (h === 'PartNumber') {
        partNumber = rawVal;
      } else if (h === 'Material') {
        material = rawVal;
      } else if (h === 'Density_g_cm3') {
        const num = Number(rawVal);
        if (!Number.isFinite(num) || num <= 0) {
          throw new Error(`row "${name}": invalid Density_g_cm3 "${rawVal}"`);
        }
        densityGPerCm3 = num;
      } else if (h.startsWith('$STATE@')) {
        const featureKey = h.slice('$STATE@'.length);
        const upper = rawVal.toUpperCase();
        if (upper === 'S' || upper === 'SUPPRESSED' || upper === 'TRUE' || upper === '1') {
          suppressed[featureKey] = true;
        } else if (upper === 'U' || upper === 'UNSUPPRESSED' || upper === 'FALSE' || upper === '0') {
          suppressed[featureKey] = false;
        } else {
          throw new Error(`row "${name}" column "${h}": expected S/U, got "${rawVal}"`);
        }
      } else if (h.startsWith('$')) {
        // Ignore read-only computed columns ($STATUS, $VOLUME_mm3, $MASS_g, etc.)
        continue;
      } else {
        const num = Number(rawVal);
        if (!Number.isFinite(num)) {
          throw new Error(`row "${name}" parameter "${h}": expected finite number, got "${rawVal}"`);
        }
        parameters[h] = num;
      }
    }

    rows.push({
      name,
      ...(partNumber ? { partNumber } : {}),
      ...(material ? { material } : {}),
      ...(densityGPerCm3 !== undefined ? { densityGPerCm3 } : {}),
      parameters,
      ...(Object.keys(suppressed).length > 0 ? { suppressed } : {}),
    });
  }

  return {
    ...(options.name ? { name: options.name } : {}),
    ...(options.densityGPerCm3 !== undefined ? { densityGPerCm3: options.densityGPerCm3 } : {}),
    rows,
  };
}
