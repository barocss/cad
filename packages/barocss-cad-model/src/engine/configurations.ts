// Native Part & Assembly Configurations + Design Tables (#3445):
// - Per-configuration parameter/dimension overrides, feature suppression states, material/appearance swaps
// - Assembly occurrence configuration selection, suppression, pose, and BOM part-number propagation
// - Deterministic evaluation and fingerprint-keyed caching across configurations
// - Clean .bcad JSON serialization and Design Table CSV round-trip
import type {
  BodyLook,
  ConfigurationAppearanceOverride,
  ConfigurationOccurrenceOverride,
  ConfigurationRow,
  ConfigurationDesignTable,
  InstanceLook,
  ModelNode,
  PartInstance,
  StudioDoc,
} from '../doc/types';
import { featureId } from '../doc/ids';
import { evaluatePart, type EvalResult } from './evaluate';

export interface ConfigurationTableValidationIssue {
  readonly code:
    | 'CONFIG_DUPLICATE_ID'
    | 'CONFIG_EMPTY_ID'
    | 'CONFIG_UNKNOWN_PARENT'
    | 'CONFIG_INHERITANCE_CYCLE'
    | 'CONFIG_UNKNOWN_DEFAULT'
    | 'CONFIG_UNKNOWN_ACTIVE'
    | 'CONFIG_INVALID_PARAMETER'
    | 'CONFIG_UNKNOWN_FEATURE'
    | 'CONFIG_UNKNOWN_OCCURRENCE'
    | 'CONFIG_UNKNOWN_CHILD_CONFIG';
  readonly configurationId?: string;
  readonly field?: string;
  readonly message: string;
}

export interface ConfigurationTableValidationResult {
  readonly valid: boolean;
  readonly issues: readonly ConfigurationTableValidationIssue[];
}

export interface ResolvedConfigurationRow {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly partNumber?: string;
  readonly inheritanceChain: readonly string[];
  readonly parameters: Readonly<Record<string, number>>;
  readonly suppressedFeatures: Readonly<Record<string, boolean>>;
  readonly bodyLooks: Readonly<Record<string, ConfigurationAppearanceOverride>>;
  readonly occurrences: Readonly<Record<string, ConfigurationOccurrenceOverride>>;
  readonly properties: Readonly<Record<string, string | number | boolean>>;
}

export interface ConfigurationBomLine {
  readonly partNumber: string;
  readonly name: string;
  readonly configurationId: string | null;
  readonly material: string | null;
  readonly qty: number;
  readonly occurrenceIds: readonly string[];
  readonly properties: Readonly<Record<string, string | number | boolean>>;
}

export interface ConfigurationBomSummary {
  readonly rootConfigurationId: string | null;
  readonly rootPartNumber: string | null;
  readonly totalInstances: number;
  readonly lines: readonly ConfigurationBomLine[];
}

export interface ConfigurationEvaluationResult {
  readonly configurationId: string | null;
  readonly fingerprint: string;
  readonly cached: boolean;
  readonly resolvedRow: ResolvedConfigurationRow | null;
  readonly doc: StudioDoc;
  readonly evaluation: EvalResult;
  readonly occurrenceEvaluations: Readonly<Record<string, EvalResult>>;
  readonly bom: ConfigurationBomSummary;
}

export interface EvaluateConfigurationOptions {
  readonly cache?: ConfigurationEvaluationCache;
  readonly evaluate?: (doc: StudioDoc) => EvalResult;
  readonly includeOccurrences?: boolean;
  readonly rootName?: string;
}

export interface ConfigurationCacheStats {
  readonly hits: number;
  readonly misses: number;
  readonly size: number;
}

/**
 * Converts legacy parameter-only `doc.configurations` into a first-class `ConfigurationDesignTable`.
 * If `doc.designTable` already exists, returns a shallow clone of it.
 */
export function migrateLegacyConfigurations(doc: StudioDoc): ConfigurationDesignTable {
  if (doc.designTable) {
    return {
      version: 1,
      ...(doc.designTable.defaultConfigurationId ? { defaultConfigurationId: doc.designTable.defaultConfigurationId } : {}),
      ...(doc.designTable.activeConfigurationId ? { activeConfigurationId: doc.designTable.activeConfigurationId } : {}),
      rows: doc.designTable.rows.map(cfgTableCloneRow),
    };
  }
  const rows: ConfigurationRow[] = [];
  const legacy = doc.configurations ?? {};
  const keys = Object.keys(legacy).sort();
  for (let i = 0; i < keys.length; i++) {
    const id = keys[i];
    rows.push({
      id,
      name: id,
      parameters: { ...legacy[id] },
    });
  }
  return {
    version: 1,
    ...(rows.length > 0 ? { defaultConfigurationId: rows[0].id } : {}),
    rows,
  };
}

function cfgTableCloneRow(row: ConfigurationRow): ConfigurationRow {
  const copy: ConfigurationRow = {
    id: row.id,
    name: row.name,
  };
  if (row.parentId !== undefined) copy.parentId = row.parentId;
  if (row.description !== undefined) copy.description = row.description;
  if (row.partNumber !== undefined) copy.partNumber = row.partNumber;
  if (row.parameters !== undefined) copy.parameters = { ...row.parameters };
  if (row.suppressedFeatures !== undefined) copy.suppressedFeatures = { ...row.suppressedFeatures };
  if (row.bodyLooks !== undefined) {
    const looks: Record<string, ConfigurationAppearanceOverride> = {};
    const keys = Object.keys(row.bodyLooks);
    for (let i = 0; i < keys.length; i++) looks[keys[i]] = { ...row.bodyLooks[keys[i]] };
    copy.bodyLooks = looks;
  }
  if (row.occurrences !== undefined) {
    const occs: Record<string, ConfigurationOccurrenceOverride> = {};
    const keys = Object.keys(row.occurrences);
    for (let i = 0; i < keys.length; i++) {
      const o = row.occurrences[keys[i]];
      occs[keys[i]] = {
        ...o,
        ...(o.position ? { position: [o.position[0], o.position[1], o.position[2]] } : {}),
        ...(o.rotation ? { rotation: [o.rotation[0], o.rotation[1], o.rotation[2]] } : {}),
      };
    }
    copy.occurrences = occs;
  }
  if (row.properties !== undefined) copy.properties = { ...row.properties };
  return copy;
}

function cfgTableResolveEffective(doc: StudioDoc): ConfigurationDesignTable | null {
  if (doc.designTable) return doc.designTable;
  if (doc.configurations && Object.keys(doc.configurations).length > 0) {
    return migrateLegacyConfigurations(doc);
  }
  return null;
}

function cfgTableFindFeatureIdx(nodes: readonly ModelNode[], featureKey: string): number {
  for (let i = 0; i < nodes.length; i++) {
    if (featureId(nodes, i) === featureKey || nodes[i].id === featureKey || String(i) === featureKey) {
      return i;
    }
  }
  return -1;
}

function cfgTableHasCycle(
  startId: string,
  rowById: ReadonlyMap<string, ConfigurationRow>,
): boolean {
  const visited = new Set<string>();
  let curr: string | undefined = startId;
  while (curr !== undefined) {
    if (visited.has(curr)) return true;
    visited.add(curr);
    curr = rowById.get(curr)?.parentId;
  }
  return false;
}

/**
 * Validates a document's `ConfigurationDesignTable` for duplicate IDs, inheritance cycles, invalid parameter values,
 * unknown feature keys, and unknown assembly occurrence or child configuration references.
 */
export function validateConfigurationTable(
  doc: StudioDoc,
  table: ConfigurationDesignTable | undefined = doc.designTable,
): ConfigurationTableValidationResult {
  if (!table) return { valid: true, issues: [] };
  const issues: ConfigurationTableValidationIssue[] = [];
  const rowById = new Map<string, ConfigurationRow>();

  for (let i = 0; i < table.rows.length; i++) {
    const row = table.rows[i];
    if (!row.id || !row.id.trim()) {
      issues.push({ code: 'CONFIG_EMPTY_ID', message: `Configuration row at index ${i} has an empty id.` });
      continue;
    }
    if (rowById.has(row.id)) {
      issues.push({
        code: 'CONFIG_DUPLICATE_ID',
        configurationId: row.id,
        message: `Duplicate configuration id '${row.id}'.`,
      });
      continue;
    }
    rowById.set(row.id, row);
  }

  if (table.defaultConfigurationId && !rowById.has(table.defaultConfigurationId)) {
    issues.push({
      code: 'CONFIG_UNKNOWN_DEFAULT',
      configurationId: table.defaultConfigurationId,
      message: `Default configuration '${table.defaultConfigurationId}' does not exist in design table.`,
    });
  }
  if (table.activeConfigurationId && !rowById.has(table.activeConfigurationId)) {
    issues.push({
      code: 'CONFIG_UNKNOWN_ACTIVE',
      configurationId: table.activeConfigurationId,
      message: `Active configuration '${table.activeConfigurationId}' does not exist in design table.`,
    });
  }

  const instanceById = new Map<string, PartInstance>();
  const instances = doc.instances ?? [];
  for (let i = 0; i < instances.length; i++) {
    instanceById.set(instances[i].id, instances[i]);
  }

  for (let i = 0; i < table.rows.length; i++) {
    const row = table.rows[i];
    if (row.parentId !== undefined) {
      if (!rowById.has(row.parentId)) {
        issues.push({
          code: 'CONFIG_UNKNOWN_PARENT',
          configurationId: row.id,
          field: 'parentId',
          message: `Configuration '${row.id}' references unknown parent '${row.parentId}'.`,
        });
      } else if (cfgTableHasCycle(row.id, rowById)) {
        issues.push({
          code: 'CONFIG_INHERITANCE_CYCLE',
          configurationId: row.id,
          field: 'parentId',
          message: `Configuration '${row.id}' participates in a parentId inheritance cycle.`,
        });
      }
    }

    if (row.parameters) {
      const pKeys = Object.keys(row.parameters);
      for (let j = 0; j < pKeys.length; j++) {
        const k = pKeys[j];
        const val = row.parameters[k];
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          issues.push({
            code: 'CONFIG_INVALID_PARAMETER',
            configurationId: row.id,
            field: `parameters.${k}`,
            message: `Parameter override '${k}' in configuration '${row.id}' must be a finite number.`,
          });
        }
      }
    }

    if (row.suppressedFeatures) {
      const fKeys = Object.keys(row.suppressedFeatures);
      for (let j = 0; j < fKeys.length; j++) {
        const fk = fKeys[j];
        if (cfgTableFindFeatureIdx(doc.nodes, fk) < 0) {
          issues.push({
            code: 'CONFIG_UNKNOWN_FEATURE',
            configurationId: row.id,
            field: `suppressedFeatures.${fk}`,
            message: `Configuration '${row.id}' targets unknown feature '${fk}'.`,
          });
        }
      }
    }

    if (row.occurrences) {
      const occKeys = Object.keys(row.occurrences);
      for (let j = 0; j < occKeys.length; j++) {
        const oid = occKeys[j];
        const inst = instanceById.get(oid);
        if (!inst) {
          issues.push({
            code: 'CONFIG_UNKNOWN_OCCURRENCE',
            configurationId: row.id,
            field: `occurrences.${oid}`,
            message: `Configuration '${row.id}' targets unknown assembly occurrence '${oid}'.`,
          });
          continue;
        }
        const occ = row.occurrences[oid];
        if (occ.configuration !== undefined) {
          const childTable = cfgTableResolveEffective(inst.doc);
          const found = childTable?.rows.some(r => r.id === occ.configuration) ?? false;
          if (!found) {
            issues.push({
              code: 'CONFIG_UNKNOWN_CHILD_CONFIG',
              configurationId: row.id,
              field: `occurrences.${oid}.configuration`,
              message: `Occurrence '${oid}' selects unknown configuration '${occ.configuration}'.`,
            });
          }
        }
      }
    }
  }

  return { valid: issues.length === 0, issues };
}

/**
 * Resolves a configuration row by ID, merging all inherited parent rows from root ancestor down to child.
 */
export function resolveConfigurationRow(
  table: ConfigurationDesignTable,
  configId: string,
): ResolvedConfigurationRow | null {
  const rowById = new Map<string, ConfigurationRow>();
  for (let i = 0; i < table.rows.length; i++) {
    rowById.set(table.rows[i].id, table.rows[i]);
  }
  const target = rowById.get(configId);
  if (!target) return null;

  const chain: ConfigurationRow[] = [];
  const visited = new Set<string>();
  let curr: ConfigurationRow | undefined = target;
  while (curr) {
    if (visited.has(curr.id)) {
      throw new Error(`Configuration inheritance cycle detected at '${curr.id}'.`);
    }
    visited.add(curr.id);
    chain.push(curr);
    curr = curr.parentId ? rowById.get(curr.parentId) : undefined;
  }
  chain.reverse();

  const parameters: Record<string, number> = {};
  const suppressedFeatures: Record<string, boolean> = {};
  const bodyLooks: Record<string, ConfigurationAppearanceOverride> = {};
  const occurrences: Record<string, ConfigurationOccurrenceOverride> = {};
  const properties: Record<string, string | number | boolean> = {};
  let description: string | undefined;
  let partNumber: string | undefined;

  for (let i = 0; i < chain.length; i++) {
    const row = chain[i];
    if (row.description !== undefined) description = row.description;
    if (row.partNumber !== undefined) partNumber = row.partNumber;
    if (row.parameters) Object.assign(parameters, row.parameters);
    if (row.suppressedFeatures) Object.assign(suppressedFeatures, row.suppressedFeatures);
    if (row.bodyLooks) {
      const wildcard = row.bodyLooks['*'];
      if (wildcard) {
        const existingKeys = Object.keys(bodyLooks);
        for (let j = 0; j < existingKeys.length; j++) {
          const ek = existingKeys[j];
          bodyLooks[ek] = { ...bodyLooks[ek], ...wildcard };
        }
      }
      const bKeys = Object.keys(row.bodyLooks);
      for (let j = 0; j < bKeys.length; j++) {
        const bk = bKeys[j];
        bodyLooks[bk] = { ...(bodyLooks[bk] ?? {}), ...row.bodyLooks[bk] };
      }
    }
    if (row.occurrences) {
      const oKeys = Object.keys(row.occurrences);
      for (let j = 0; j < oKeys.length; j++) {
        const ok = oKeys[j];
        occurrences[ok] = { ...(occurrences[ok] ?? {}), ...row.occurrences[ok] };
      }
    }
    if (row.properties) Object.assign(properties, row.properties);
  }

  return {
    id: target.id,
    name: target.name,
    ...(description !== undefined ? { description } : {}),
    ...(partNumber !== undefined ? { partNumber } : {}),
    inheritanceChain: chain.map(r => r.id),
    parameters,
    suppressedFeatures,
    bodyLooks,
    occurrences,
    properties,
  };
}

function cfgTableApplyBodyLook(
  base: BodyLook | undefined,
  override: ConfigurationAppearanceOverride,
): BodyLook {
  const next: BodyLook = { ...(base ?? {}) };
  if (override.material !== undefined) next.material = override.material;
  if (override.color !== undefined) next.color = override.color;
  if (override.opacity !== undefined) next.opacity = override.opacity;
  if (override.hidden !== undefined) next.hidden = override.hidden;
  if (override.ghost !== undefined) next.ghost = override.ghost;
  return next;
}

function cfgTableApplyInstanceLook(
  base: InstanceLook | undefined,
  material: string | undefined,
  color: string | undefined,
): InstanceLook {
  const next: InstanceLook = { ...(base ?? {}) };
  if (material !== undefined) next.material = material;
  if (color !== undefined) next.color = color;
  return next;
}

function cfgTableActiveId(doc: StudioDoc, explicitConfigId?: string): string | null {
  if (explicitConfigId !== undefined) return explicitConfigId;
  const table = cfgTableResolveEffective(doc);
  if (!table) return null;
  return table.activeConfigurationId ?? table.defaultConfigurationId ?? null;
}

/**
 * Purely materializes a `StudioDoc` for a given configuration ID without mutating the master document.
 * Applies dimension/parameter overrides, feature suppression states, body material/appearance swaps,
 * and recursively resolves per-occurrence assembly configurations and part numbers.
 */
export function applyConfigurationToDoc(
  master: StudioDoc,
  configId?: string,
): { readonly doc: StudioDoc; readonly resolvedRow: ResolvedConfigurationRow | null } {
  const table = cfgTableResolveEffective(master);
  const targetId = cfgTableActiveId(master, configId);
  if (!table || !targetId) {
    if (!master.instances?.length) {
      return { doc: master, resolvedRow: null };
    }
    const nextInstances: PartInstance[] = [];
    let changed = false;
    for (let i = 0; i < master.instances.length; i++) {
      const inst = master.instances[i];
      if (inst.configuration) {
        const child = applyConfigurationToDoc(inst.doc, inst.configuration);
        nextInstances.push({
          ...inst,
          doc: child.doc,
          ...(child.resolvedRow?.partNumber && !inst.partNumber ? { partNumber: child.resolvedRow.partNumber } : {}),
        });
        changed = true;
      } else {
        nextInstances.push(inst);
      }
    }
    return {
      doc: changed ? { ...master, instances: nextInstances } : master,
      resolvedRow: null,
    };
  }

  const resolved = resolveConfigurationRow(table, targetId);
  if (!resolved) {
    throw new Error(`Unknown configuration '${targetId}'. Available: ${table.rows.map(r => r.id).join(', ')}`);
  }

  const nextParameters: Record<string, number> = { ...master.parameters, ...resolved.parameters };

  const suppressedByIndex = new Map<number, boolean>();
  const fKeys = Object.keys(resolved.suppressedFeatures);
  for (let i = 0; i < fKeys.length; i++) {
    const idx = cfgTableFindFeatureIdx(master.nodes, fKeys[i]);
    if (idx >= 0) suppressedByIndex.set(idx, resolved.suppressedFeatures[fKeys[i]]);
  }
  const nextNodes: ModelNode[] = master.nodes.map((node, index) => {
    if (!suppressedByIndex.has(index)) return node;
    const shouldSuppress = suppressedByIndex.get(index)!;
    const copy: ModelNode = { ...node };
    if (shouldSuppress) copy.suppressed = true;
    else delete copy.suppressed;
    return copy;
  });

  let nextBodies: Record<string, BodyLook> | undefined = master.bodies ? { ...master.bodies } : undefined;
  const lookKeys = Object.keys(resolved.bodyLooks);
  if (lookKeys.length > 0) {
    if (!nextBodies) nextBodies = {};
    const wildcard = resolved.bodyLooks['*'];
    if (wildcard) {
      const existingKeys = new Set<string>([...Object.keys(nextBodies), ...Object.keys(master.outputs)]);
      if (existingKeys.size === 0) existingKeys.add('default');
      for (const bk of existingKeys) {
        nextBodies[bk] = cfgTableApplyBodyLook(nextBodies[bk], wildcard);
      }
    }
    for (let i = 0; i < lookKeys.length; i++) {
      const bk = lookKeys[i];
      if (bk === '*') continue;
      nextBodies[bk] = cfgTableApplyBodyLook(nextBodies[bk], resolved.bodyLooks[bk]);
    }
  }

  let nextInstances: PartInstance[] | undefined;
  if (master.instances) {
    nextInstances = [];
    for (let i = 0; i < master.instances.length; i++) {
      const inst: PartInstance = master.instances[i];
      const occOverride: ConfigurationOccurrenceOverride | undefined = resolved.occurrences[inst.id];
      if (occOverride?.suppressed) continue;

      const selectedChildConfig: string | undefined = occOverride?.configuration ?? inst.configuration;
      const childApplied: { readonly doc: StudioDoc; readonly resolvedRow: ResolvedConfigurationRow | null } = selectedChildConfig
        ? applyConfigurationToDoc(inst.doc, selectedChildConfig)
        : { doc: inst.doc, resolvedRow: null };

      let nextLooks = inst.looks ? { ...inst.looks } : undefined;
      if (occOverride?.material !== undefined || occOverride?.color !== undefined) {
        if (!nextLooks) nextLooks = {};
        const targetKeys: string[] = Object.keys(childApplied.doc.outputs);
        const bodyKey = targetKeys.length > 0 ? targetKeys[0] : 'default';
        nextLooks[bodyKey] = cfgTableApplyInstanceLook(
          nextLooks[bodyKey],
          occOverride.material,
          occOverride.color,
        );
      }

      const resolvedPartNumber = occOverride?.partNumber ?? inst.partNumber ?? childApplied.resolvedRow?.partNumber;

      nextInstances.push({
        ...inst,
        doc: childApplied.doc,
        ...(selectedChildConfig !== undefined ? { configuration: selectedChildConfig } : {}),
        ...(resolvedPartNumber !== undefined ? { partNumber: resolvedPartNumber } : {}),
        ...(occOverride?.hidden !== undefined ? { hidden: occOverride.hidden } : {}),
        ...(occOverride?.position ? { position: [occOverride.position[0], occOverride.position[1], occOverride.position[2]] } : {}),
        ...(occOverride?.rotation ? { rotation: [occOverride.rotation[0], occOverride.rotation[1], occOverride.rotation[2]] } : {}),
        ...(nextLooks ? { looks: nextLooks } : {}),
      });
    }
  }

  const nextOutputs: Record<string, { node: number; side: StudioDoc['outputs'][string]['side'] }> = {};
  const outKeys = Object.keys(master.outputs);
  for (let i = 0; i < outKeys.length; i++) {
    const ok = outKeys[i];
    let ref = master.outputs[ok];
    let guard = 0;
    while (guard < nextNodes.length && nextNodes[ref.node]?.suppressed) {
      const candidate = nextNodes[ref.node] as { parent?: { node: number; side: StudioDoc['outputs'][string]['side'] } };
      if (!candidate.parent) break;
      ref = candidate.parent;
      guard++;
    }
    nextOutputs[ok] = ref;
  }

  const nextDesignTable: ConfigurationDesignTable = {
    ...table,
    activeConfigurationId: targetId,
  };

  const materialized: StudioDoc = {
    ...master,
    parameters: nextParameters,
    nodes: nextNodes,
    outputs: nextOutputs,
    designTable: nextDesignTable,
    ...(nextBodies ? { bodies: nextBodies } : {}),
    ...(nextInstances ? { instances: nextInstances } : {}),
  };

  return { doc: materialized, resolvedRow: resolved };
}

function cfgTableCanonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i++) parts.push(cfgTableCanonicalJson(value[i]));
    return `[${parts.join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts: string[] = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (obj[k] === undefined) continue;
    parts.push(`${JSON.stringify(k)}:${cfgTableCanonicalJson(obj[k])}`);
  }
  return `{${parts.join(',')}}`;
}

function cfgTableFnv1aHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Computes a deterministic canonical fingerprint for a document and target configuration ID.
 */
export function configurationFingerprint(doc: StudioDoc, configId?: string): string {
  const effectiveId = cfgTableActiveId(doc, configId);
  const payload = {
    configId: effectiveId,
    parameters: doc.parameters,
    parameterExpressions: doc.parameterExpressions,
    nodes: doc.nodes,
    outputs: doc.outputs,
    bodies: doc.bodies,
    designTable: doc.designTable,
    configurations: doc.configurations,
    instances: doc.instances?.map(i => ({
      id: i.id,
      name: i.name,
      configuration: i.configuration,
      partNumber: i.partNumber,
      position: i.position,
      rotation: i.rotation,
      hidden: i.hidden,
      doc: {
        parameters: i.doc.parameters,
        nodes: i.doc.nodes,
        outputs: i.doc.outputs,
        bodies: i.doc.bodies,
        designTable: i.doc.designTable,
      },
    })),
  };
  return `cfg_${cfgTableFnv1aHex(cfgTableCanonicalJson(payload))}`;
}

function cfgTableDocMaterial(doc: StudioDoc): string | null {
  if (!doc.bodies) return null;
  const keys = Object.keys(doc.bodies).sort();
  for (let i = 0; i < keys.length; i++) {
    const mat = doc.bodies[keys[i]]?.material;
    if (mat) return mat;
  }
  return null;
}

function cfgTableInstMaterial(inst: PartInstance): string | null {
  if (inst.looks) {
    const keys = Object.keys(inst.looks).sort();
    for (let i = 0; i < keys.length; i++) {
      const mat = inst.looks[keys[i]]?.material;
      if (mat) return mat;
    }
  }
  return cfgTableDocMaterial(inst.doc);
}

interface MutableBomAccum {
  partNumber: string;
  name: string;
  configurationId: string | null;
  material: string | null;
  qty: number;
  occurrenceIds: string[];
  properties: Record<string, string | number | boolean>;
}

function cfgTableCollectBom(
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
    const childConfigId = inst.configuration ?? childTable?.activeConfigurationId ?? childTable?.defaultConfigurationId ?? null;
    const childRow = childTable && childConfigId ? resolveConfigurationRow(childTable, childConfigId) : null;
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
export function serializeConfigurationTableBcad(table: ConfigurationDesignTable): string {
  const normalized: ConfigurationDesignTable = {
    version: 1,
    ...(table.defaultConfigurationId ? { defaultConfigurationId: table.defaultConfigurationId } : {}),
    ...(table.activeConfigurationId ? { activeConfigurationId: table.activeConfigurationId } : {}),
    rows: table.rows.map(cfgTableCloneRow),
  };
  return JSON.stringify(normalized, null, 2);
}

/**
 * Parses and validates a `.bcad` JSON `ConfigurationDesignTable` payload.
 */
export function parseConfigurationTableBcad(raw: string): ConfigurationDesignTable {
  const parsed = JSON.parse(raw) as Partial<ConfigurationDesignTable> | null;
  if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || !Array.isArray(parsed.rows)) {
    throw new Error('Invalid .bcad ConfigurationDesignTable payload: expected { version: 1, rows: [...] }.');
  }
  const rows: ConfigurationRow[] = [];
  for (let i = 0; i < parsed.rows.length; i++) {
    const r = parsed.rows[i];
    if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !r.id.trim()) {
      throw new Error(`Invalid ConfigurationDesignTable row at index ${i}: missing non-empty string 'id'.`);
    }
    rows.push(cfgTableCloneRow({ ...r, name: typeof r.name === 'string' && r.name.trim() ? r.name : r.id }));
  }
  return {
    version: 1,
    ...(typeof parsed.defaultConfigurationId === 'string' ? { defaultConfigurationId: parsed.defaultConfigurationId } : {}),
    ...(typeof parsed.activeConfigurationId === 'string' ? { activeConfigurationId: parsed.activeConfigurationId } : {}),
    rows,
  };
}

function cfgTableEscapeCsv(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function cfgTableParseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let curr = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          curr += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        curr += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(curr);
      curr = '';
    } else {
      curr += ch;
    }
  }
  cells.push(curr);
  return cells;
}

/**
 * Exports a `ConfigurationDesignTable` to spreadsheet-compatible CSV with structured column headers:
 * `id`, `name`, `partNumber`, `parentId`, `description`, `$param:<name>`, `$suppress:<featureId>`,
 * `$material:<bodyKey>`, `$color:<bodyKey>`, `$config:<instanceId>`, `$occSuppress:<instanceId>`, `$prop:<key>`.
 */
export function exportConfigurationTableCsv(table: ConfigurationDesignTable): string {
  const paramCols = new Set<string>();
  const suppressCols = new Set<string>();
  const materialCols = new Set<string>();
  const colorCols = new Set<string>();
  const occConfigCols = new Set<string>();
  const occSuppressCols = new Set<string>();
  const propCols = new Set<string>();

  for (let i = 0; i < table.rows.length; i++) {
    const r = table.rows[i];
    if (r.parameters) for (const k of Object.keys(r.parameters)) paramCols.add(k);
    if (r.suppressedFeatures) for (const k of Object.keys(r.suppressedFeatures)) suppressCols.add(k);
    if (r.bodyLooks) {
      for (const k of Object.keys(r.bodyLooks)) {
        if (r.bodyLooks[k].material !== undefined) materialCols.add(k);
        if (r.bodyLooks[k].color !== undefined) colorCols.add(k);
      }
    }
    if (r.occurrences) {
      for (const k of Object.keys(r.occurrences)) {
        if (r.occurrences[k].configuration !== undefined) occConfigCols.add(k);
        if (r.occurrences[k].suppressed !== undefined) occSuppressCols.add(k);
      }
    }
    if (r.properties) for (const k of Object.keys(r.properties)) propCols.add(k);
  }

  const headers: string[] = [
    'id',
    'name',
    'partNumber',
    'parentId',
    'description',
    ...Array.from(paramCols).sort().map(k => `$param:${k}`),
    ...Array.from(suppressCols).sort().map(k => `$suppress:${k}`),
    ...Array.from(materialCols).sort().map(k => `$material:${k}`),
    ...Array.from(colorCols).sort().map(k => `$color:${k}`),
    ...Array.from(occConfigCols).sort().map(k => `$config:${k}`),
    ...Array.from(occSuppressCols).sort().map(k => `$occSuppress:${k}`),
    ...Array.from(propCols).sort().map(k => `$prop:${k}`),
  ];

  const lines: string[] = [headers.map(cfgTableEscapeCsv).join(',')];
  for (let i = 0; i < table.rows.length; i++) {
    const r = table.rows[i];
    const rowCells: string[] = [];
    for (let c = 0; c < headers.length; c++) {
      const h = headers[c];
      let val = '';
      if (h === 'id') val = r.id;
      else if (h === 'name') val = r.name;
      else if (h === 'partNumber') val = r.partNumber ?? '';
      else if (h === 'parentId') val = r.parentId ?? '';
      else if (h === 'description') val = r.description ?? '';
      else if (h.startsWith('$param:')) {
        const k = h.slice(7);
        if (r.parameters && k in r.parameters) val = String(r.parameters[k]);
      } else if (h.startsWith('$suppress:')) {
        const k = h.slice(10);
        if (r.suppressedFeatures && k in r.suppressedFeatures) val = r.suppressedFeatures[k] ? 'S' : 'U';
      } else if (h.startsWith('$material:')) {
        const k = h.slice(10);
        val = r.bodyLooks?.[k]?.material ?? '';
      } else if (h.startsWith('$color:')) {
        const k = h.slice(7);
        val = r.bodyLooks?.[k]?.color ?? '';
      } else if (h.startsWith('$config:')) {
        const k = h.slice(8);
        val = r.occurrences?.[k]?.configuration ?? '';
      } else if (h.startsWith('$occSuppress:')) {
        const k = h.slice(13);
        const occ = r.occurrences?.[k];
        if (occ && occ.suppressed !== undefined) val = occ.suppressed ? 'S' : 'U';
      } else if (h.startsWith('$prop:')) {
        const k = h.slice(6);
        if (r.properties && k in r.properties) val = String(r.properties[k]);
      }
      rowCells.push(cfgTableEscapeCsv(val));
    }
    lines.push(rowCells.join(','));
  }
  return `${lines.join('\n')}\n`;
}

function cfgTableParseSuppress(raw: string): boolean {
  const norm = raw.trim().toLowerCase();
  if (norm === 's' || norm === 'suppressed' || norm === 'true' || norm === '1' || norm === 'yes') return true;
  if (norm === 'u' || norm === 'unsuppressed' || norm === 'false' || norm === '0' || norm === 'no') return false;
  throw new Error(`Invalid suppression cell value '${raw}'. Expected S/U or true/false.`);
}

/**
 * Imports a spreadsheet CSV Design Table back into a structured `.bcad` `ConfigurationDesignTable`.
 */
export function importConfigurationTableCsv(csv: string): ConfigurationDesignTable {
  const rawLines = csv
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter(l => l.trim().length > 0);
  if (rawLines.length < 2) {
    throw new Error('Design Table CSV must contain a header row and at least one configuration row.');
  }
  const headers = cfgTableParseCsvLine(rawLines[0]).map(h => h.trim());
  if (!headers.includes('id')) {
    throw new Error("Design Table CSV must include an 'id' column.");
  }

  const rows: ConfigurationRow[] = [];
  for (let i = 1; i < rawLines.length; i++) {
    const cells = cfgTableParseCsvLine(rawLines[i]);
    let id = '';
    let name = '';
    let partNumber: string | undefined;
    let parentId: string | undefined;
    let description: string | undefined;
    const parameters: Record<string, number> = {};
    const suppressedFeatures: Record<string, boolean> = {};
    const bodyLooks: Record<string, ConfigurationAppearanceOverride> = {};
    const occurrences: Record<string, ConfigurationOccurrenceOverride> = {};
    const properties: Record<string, string | number | boolean> = {};

    for (let c = 0; c < headers.length; c++) {
      const h = headers[c];
      const cell = (cells[c] ?? '').trim();
      if (!cell) continue;
      if (h === 'id') id = cell;
      else if (h === 'name') name = cell;
      else if (h === 'partNumber') partNumber = cell;
      else if (h === 'parentId') parentId = cell;
      else if (h === 'description') description = cell;
      else if (h.startsWith('$param:')) {
        const num = Number(cell);
        if (!Number.isFinite(num)) {
          throw new Error(`Invalid numeric value '${cell}' for column '${h}' on row ${i + 1}.`);
        }
        parameters[h.slice(7)] = num;
      } else if (h.startsWith('$suppress:')) {
        suppressedFeatures[h.slice(10)] = cfgTableParseSuppress(cell);
      } else if (h.startsWith('$material:')) {
        const bk = h.slice(10);
        bodyLooks[bk] = { ...(bodyLooks[bk] ?? {}), material: cell };
      } else if (h.startsWith('$color:')) {
        const bk = h.slice(7);
        bodyLooks[bk] = { ...(bodyLooks[bk] ?? {}), color: cell };
      } else if (h.startsWith('$config:')) {
        const oid = h.slice(8);
        occurrences[oid] = { ...(occurrences[oid] ?? {}), configuration: cell };
      } else if (h.startsWith('$occSuppress:')) {
        const oid = h.slice(13);
        occurrences[oid] = { ...(occurrences[oid] ?? {}), suppressed: cfgTableParseSuppress(cell) };
      } else if (h.startsWith('$prop:')) {
        const pk = h.slice(6);
        if (cell === 'true') properties[pk] = true;
        else if (cell === 'false') properties[pk] = false;
        else if (Number.isFinite(Number(cell))) properties[pk] = Number(cell);
        else properties[pk] = cell;
      }
    }

    if (!id) {
      throw new Error(`Design Table CSV row ${i + 1} is missing required 'id' value.`);
    }

    const row: ConfigurationRow = {
      id,
      name: name || id,
      ...(partNumber !== undefined ? { partNumber } : {}),
      ...(parentId !== undefined ? { parentId } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
      ...(Object.keys(suppressedFeatures).length > 0 ? { suppressedFeatures } : {}),
      ...(Object.keys(bodyLooks).length > 0 ? { bodyLooks } : {}),
      ...(Object.keys(occurrences).length > 0 ? { occurrences } : {}),
      ...(Object.keys(properties).length > 0 ? { properties } : {}),
    };
    rows.push(row);
  }

  return {
    version: 1,
    ...(rows.length > 0 ? { defaultConfigurationId: rows[0].id } : {}),
    rows,
  };
}
