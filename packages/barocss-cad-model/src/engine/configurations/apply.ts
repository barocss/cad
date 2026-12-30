import type {
  BodyLook,
  ConfigurationAppearanceOverride,
  ConfigurationOccurrenceOverride,
  ConfigurationDesignTable,
  InstanceLook,
  ModelNode,
  PartInstance,
  StudioDoc,
} from '../../doc/types';
import { syncParameterDrivenExpressions } from '../parameterUsages';
import type { ResolvedConfigurationRow } from './types';
import { cfgTableResolveEffective, cfgTableFindFeatureIdx } from './helpers';
import { resolveConfigurationRow } from './resolve';

export function cfgTableApplyBodyLook(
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

export function cfgTableApplyInstanceLook(
  base: InstanceLook | undefined,
  material: string | undefined,
  color: string | undefined,
): InstanceLook {
  const next: InstanceLook = { ...(base ?? {}) };
  if (material !== undefined) next.material = material;
  if (color !== undefined) next.color = color;
  return next;
}

export function cfgTableActiveId(doc: StudioDoc, explicitConfigId?: string): string | null {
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
      const instSelector = inst.configurationRowId ?? inst.configuration;
      if (instSelector) {
        const child = applyConfigurationToDoc(inst.doc, instSelector);
        nextInstances.push({
          ...inst,
          doc: child.doc,
          ...(child.resolvedRow?.rowId ? { configurationRowId: child.resolvedRow.rowId } : {}),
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

  const resolved = resolveConfigurationRow(table, targetId, master.parameters);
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

      const selectedChildConfig: string | undefined =
        occOverride?.configurationRowId ?? occOverride?.configuration ?? inst.configurationRowId ?? inst.configuration;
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
      const resolvedChildRowId = childApplied.resolvedRow?.rowId ?? occOverride?.configurationRowId ?? inst.configurationRowId;
      const resolvedChildConfigId = childApplied.resolvedRow?.id ?? occOverride?.configuration ?? inst.configuration;

      nextInstances.push({
        ...inst,
        doc: childApplied.doc,
        ...(resolvedChildRowId !== undefined ? { configurationRowId: resolvedChildRowId } : {}),
        ...(resolvedChildConfigId !== undefined ? { configuration: resolvedChildConfigId } : {}),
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
    activeConfigurationId: resolved.id,
  };

  const materialized: StudioDoc = syncParameterDrivenExpressions({
    ...master,
    parameters: nextParameters,
    nodes: nextNodes,
    outputs: nextOutputs,
    designTable: nextDesignTable,
    ...(nextBodies ? { bodies: nextBodies } : {}),
    ...(nextInstances ? { instances: nextInstances } : {}),
  });

  return { doc: materialized, resolvedRow: resolved };
}

export function cfgTableCanonicalJson(value: unknown): string {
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

export function cfgTableFnv1aHex(input: string): string {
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
