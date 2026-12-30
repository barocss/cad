import type { PartInstance, StudioDoc } from '../../doc/types';
import { evaluatePart, type EvalResult } from '../evaluate';
import type {
  ConfigurationBomLine,
  ConfigurationBomSummary,
  ConfigurationEvaluationResult,
  ConfigurationCacheStats,
} from './types';
import { cfgTableResolveEffective } from './helpers';
import { resolveConfigurationRow } from './resolve';
import { cfgTableActiveId, applyConfigurationToDoc, configurationFingerprint } from './apply';

export interface EvaluateConfigurationOptions {
  readonly cache?: ConfigurationEvaluationCache;
  readonly evaluate?: (doc: StudioDoc) => EvalResult;
  readonly includeOccurrences?: boolean;
  readonly rootName?: string;
}

export function cfgTableDocMaterial(doc: StudioDoc): string | null {
  if (!doc.bodies) return null;
  const keys = Object.keys(doc.bodies).sort();
  for (let i = 0; i < keys.length; i++) {
    const mat = doc.bodies[keys[i]]?.material;
    if (mat) return mat;
  }
  return null;
}

export function cfgTableInstMaterial(inst: PartInstance): string | null {
  if (inst.looks) {
    const keys = Object.keys(inst.looks).sort();
    for (let i = 0; i < keys.length; i++) {
      const mat = inst.looks[keys[i]]?.material;
      if (mat) return mat;
    }
  }
  return cfgTableDocMaterial(inst.doc);
}

export interface MutableBomAccum {
  partNumber: string;
  name: string;
  configurationId: string | null;
  material: string | null;
  qty: number;
  occurrenceIds: string[];
  properties: Record<string, string | number | boolean>;
}

export function cfgTableCollectBom(
  instances: readonly PartInstance[],
  prefix: string,
  bucket: Map<string, MutableBomAccum>,
): number {
  let count = 0;
  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i];
    if (inst.hidden) continue;
    const occPath = prefix ? `${prefix}/${inst.id}` : inst.id;
    count++;

    const childTable = cfgTableResolveEffective(inst.doc);
    const childConfigSelector = inst.configurationRowId ?? inst.configuration ?? childTable?.activeConfigurationId ?? childTable?.defaultConfigurationId ?? null;
    const childRow = childTable && childConfigSelector ? resolveConfigurationRow(childTable, childConfigSelector, inst.doc.parameters) : null;
    const childConfigId = childRow?.id ?? childConfigSelector;
    const partNumber = inst.partNumber ?? childRow?.partNumber ?? `${inst.name}${childConfigId ? `-${childConfigId}` : ''}`;
    const material = cfgTableInstMaterial(inst);
    const props: Record<string, string | number | boolean> = { ...(childRow?.properties ?? {}) };
    const key = `${partNumber}|${inst.name}|${childConfigId ?? ''}|${material ?? ''}`;

    const existing = bucket.get(key);
    if (existing) {
      existing.qty++;
      existing.occurrenceIds.push(occPath);
    } else {
      bucket.set(key, {
        partNumber,
        name: inst.name,
        configurationId: childConfigId,
        material,
        qty: 1,
        occurrenceIds: [occPath],
        properties: props,
      });
    }

    if (inst.doc.instances?.length) {
      count += cfgTableCollectBom(inst.doc.instances, occPath, bucket);
    }
  }
  return count;
}

/**
 * Builds a deterministic configuration-aware BOM with part-number propagation and quantity roll-up
 * across the root part and all active assembly occurrences.
 */
export function buildConfigurationBom(
  master: StudioDoc,
  configId?: string,
  rootName = 'Part',
): ConfigurationBomSummary {
  const { doc, resolvedRow } = applyConfigurationToDoc(master, configId);
  const rootConfigurationId = resolvedRow?.id ?? cfgTableActiveId(master, configId);
  const rootPartNumber = resolvedRow?.partNumber ?? (rootConfigurationId ? `${rootName}-${rootConfigurationId}` : null);

  const bucket = new Map<string, MutableBomAccum>();
  let totalInstances = 0;

  if (doc.instances && doc.instances.length > 0) {
    totalInstances = cfgTableCollectBom(doc.instances, '', bucket);
  } else {
    totalInstances = 1;
    const mat = cfgTableDocMaterial(doc);
    const pn = rootPartNumber ?? rootName;
    bucket.set(pn, {
      partNumber: pn,
      name: rootName,
      configurationId: rootConfigurationId,
      material: mat,
      qty: 1,
      occurrenceIds: ['base'],
      properties: { ...(resolvedRow?.properties ?? {}) },
    });
  }

  const lines: ConfigurationBomLine[] = Array.from(bucket.values())
    .sort((a, b) => a.partNumber.localeCompare(b.partNumber) || a.name.localeCompare(b.name))
    .map(item => ({
      partNumber: item.partNumber,
      name: item.name,
      configurationId: item.configurationId,
      material: item.material,
      qty: item.qty,
      occurrenceIds: item.occurrenceIds,
      properties: item.properties,
    }));

  return {
    rootConfigurationId,
    rootPartNumber,
    totalInstances,
    lines,
  };
}

/**
 * Deterministic fingerprint-keyed evaluation cache across part and assembly configurations.
 */
export class ConfigurationEvaluationCache {
  private readonly entries = new Map<string, ConfigurationEvaluationResult>();
  private readonly maxEntries: number;
  private hits = 0;
  private misses = 0;

  constructor(maxEntries = 128) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  has(fingerprint: string): boolean {
    return this.entries.has(fingerprint);
  }

  get(fingerprint: string): ConfigurationEvaluationResult | undefined {
    const found = this.entries.get(fingerprint);
    if (!found) return undefined;
    this.entries.delete(fingerprint);
    this.entries.set(fingerprint, found);
    this.hits++;
    return { ...found, cached: true };
  }

  set(fingerprint: string, result: ConfigurationEvaluationResult): void {
    if (this.entries.has(fingerprint)) {
      this.entries.delete(fingerprint);
    } else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(fingerprint, { ...result, cached: false });
  }

  recordMiss(): void {
    this.misses++;
  }

  clear(): void {
    this.entries.clear();
    this.hits = 0;
    this.misses = 0;
  }

  stats(): ConfigurationCacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      size: this.entries.size,
    };
  }
}

/**
 * Deterministically evaluates a document for a specific configuration ID (and optionally its
 * assembly occurrences), using the provided `ConfigurationEvaluationCache` when supplied.
 */
export function evaluateConfiguration(
  master: StudioDoc,
  configId?: string,
  options: EvaluateConfigurationOptions = {},
): ConfigurationEvaluationResult {
  const fingerprint = configurationFingerprint(master, configId);
  if (options.cache) {
    const hit = options.cache.get(fingerprint);
    if (hit) return hit;
    options.cache.recordMiss();
  }

  const evalFn = options.evaluate ?? ((d: StudioDoc) => evaluatePart(d, 0));
  const { doc, resolvedRow } = applyConfigurationToDoc(master, configId);
  const evaluation = evalFn(doc);
  const occurrenceEvaluations: Record<string, EvalResult> = {};
  if (options.includeOccurrences !== false && doc.instances) {
    for (let i = 0; i < doc.instances.length; i++) {
      const inst = doc.instances[i];
      if (inst.hidden) continue;
      occurrenceEvaluations[inst.id] = evalFn(inst.doc);
    }
  }
  const bom = buildConfigurationBom(master, configId, options.rootName ?? 'Part');

  const result: ConfigurationEvaluationResult = {
    configurationId: resolvedRow?.id ?? cfgTableActiveId(master, configId),
    fingerprint,
    cached: false,
    resolvedRow,
    doc,
    evaluation,
    occurrenceEvaluations,
    bom,
  };

  if (options.cache) {
    options.cache.set(fingerprint, result);
  }
  return result;
}

/**
 * Evaluates every configuration row in a document's Design Table deterministically.
 */
export function evaluateAllConfigurations(
  master: StudioDoc,
  options: EvaluateConfigurationOptions = {},
): readonly ConfigurationEvaluationResult[] {
  const table = cfgTableResolveEffective(master);
  if (!table || table.rows.length === 0) {
    return [evaluateConfiguration(master, undefined, options)];
  }
  const results: ConfigurationEvaluationResult[] = [];
  for (let i = 0; i < table.rows.length; i++) {
    results.push(evaluateConfiguration(master, table.rows[i].id, options));
  }
  return results;
}

/**
 * Clean canonical `.bcad` JSON serialization for a `ConfigurationDesignTable`.
 */
