/**
 * Unified `@barocss/cad/plugin` SPI v3 (`#3577` Wave 1 K2).
 *
 * Single micro-kernel plugin contract unifying domain parts, Labs/CAE modules, workbenches,
 * and experimental kernel operations under ONE `CadPluginV3` type composing 4 orthogonal slots:
 *   `contributes: { nodes, actions, views, kernelOps }` + `channel: 'stable' | 'lab' | 'experimental'`.
 *
 * - 100% backwards-compatible with `@barocss/cad/plugin` v2 (`v2.ts`) and `PartOperationRegistry`.
 * - Zero `node:*` imports (browser & Web Worker safe).
 * - Idempotent `register` / `dispose` with atomic cleanup across all 4 contribution slots.
 */
import {
  getPartOperation,
  registerPartOperation,
  type PartOperationHandler,
} from '../part/part-registry.js';
import type { PluginPermission } from './v2.js';
import {
  KernelOpShadowHarness,
  type KernelOpExecutionMode,
  type KernelOpKind,
  type KernelOpSpec,
  type ShadowDiffReport,
  type ShadowRunOutcome,
} from './shadow-harness.js';

export const PLUGIN_SPI_V3_VERSION = 3 as const;

export type CadPluginChannel = 'stable' | 'lab' | 'experimental';

export type FeatureNodeCategory =
  | 'sketch'
  | 'solid'
  | 'surface'
  | 'sheet'
  | 'frame'
  | 'modify'
  | 'boolean'
  | 'pattern'
  | 'datum'
  | 'import'
  | 'mesh'
  | 'custom';

export interface FeatureNodeNamedRefSpec {
  readonly key: 'edges' | 'open' | 'faces';
  readonly edge: boolean;
}

/**
 * Declarative capability metadata for a parametric feature `ModelNode` kind.
 * Consulted by `@barocss/cad-model`'s `FeatureNodeRegistry` (`rematch.ts`, `renumber.ts`, `graph.ts`, etc.).
 */
export interface FeatureNodeSpec {
  readonly kind: string;
  readonly label?: string;
  readonly category: FeatureNodeCategory;
  /**
   * Whether this node creates a standalone root body (does not consume an upstream `parent` body in `leafBodies`).
   * May be a static boolean or a predicate over the node record (e.g. `thicken` without `parent`).
   */
  readonly isBodyRoot?: boolean | ((node: Readonly<Record<string, unknown>>) => boolean);
  /** Persistent face/edge reference slot specification for TNP rematching & signature verification. */
  readonly namedRefSpec?:
    | FeatureNodeNamedRefSpec
    | ((node: Readonly<Record<string, unknown>>) => FeatureNodeNamedRefSpec | null);
  /** Custom node-index remapper invoked when upstream features are deleted, inserted, or reordered. */
  readonly remapRefs?: (
    node: Readonly<Record<string, unknown>>,
    map: (index: number) => number,
  ) => Record<string, unknown>;
  /** Optional inverse-edit solver hook mapping direct 3D deltas back to upstream parametric edits. */
  readonly inverseSolve?: (context: Readonly<Record<string, unknown>>) => unknown;
  /** Optional `evaluateCadPart` kernel handler auto-registered on `PartOperationRegistry`. */
  readonly evaluate?: PartOperationHandler;
}

export type SelectionEntityKindV3 =
  | 'vertex'
  | 'edge'
  | 'face'
  | 'body'
  | 'sketch'
  | 'curve'
  | 'empty';

export interface SelectionActionContext {
  readonly entity: SelectionEntityKindV3;
  readonly count: number;
  readonly entities?: readonly SelectionEntityKindV3[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface SelectionActionSpec {
  readonly id: string;
  readonly label: string;
  readonly labelKey?: string;
  readonly entities: readonly SelectionEntityKindV3[];
  readonly minCount?: number;
  readonly maxCount?: number;
  readonly shortcut?: string;
  readonly icon?: string;
  readonly priority?: number;
  readonly group?: string;
  readonly channel?: CadPluginChannel;
  readonly when?: (context: SelectionActionContext) => boolean;
  readonly execute?: (context: SelectionActionContext) => unknown;
}

export type LazyViewSlot = 'workspace' | 'dock' | 'toolbar' | 'overlay' | 'dialog' | 'inspector';

export interface LazyViewSpec {
  readonly id: string;
  readonly slot: LazyViewSlot;
  readonly label: string;
  readonly labelKey?: string;
  readonly icon?: string;
  readonly order?: number;
  readonly channel?: CadPluginChannel;
  readonly load: () => Promise<unknown>;
}

export interface CadPluginV3Contributions {
  readonly nodes?: readonly FeatureNodeSpec[];
  readonly actions?: readonly SelectionActionSpec[];
  readonly views?: readonly LazyViewSpec[];
  readonly kernelOps?: readonly KernelOpSpec[];
}

export interface CadPluginV3 {
  readonly apiVersion: 3;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly channel: CadPluginChannel;
  readonly description?: string;
  readonly author?: string;
  readonly permissions?: readonly PluginPermission[];
  readonly contributes: CadPluginV3Contributions;
}

const PLUGIN_ID_V3_RE = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
const SEMVER_V3_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const VALID_CHANNELS: readonly CadPluginChannel[] = Object.freeze(['stable', 'lab', 'experimental']);

const CHANNEL_STRICTNESS: Readonly<Record<CadPluginChannel, number>> = Object.freeze({
  stable: 0,
  lab: 1,
  experimental: 2,
});

/**
 * Returns the stricter of an owner plugin channel and an individual contribution's channel
 * (`experimental` > `lab` > `stable`) so an experimental plugin cannot bypass channel gating
 * by labeling a contribution `'stable'`.
 */
export function strictestPluginChannel(
  ownerChannel: CadPluginChannel,
  specChannel?: CadPluginChannel,
): CadPluginChannel {
  if (!specChannel) return ownerChannel;
  return CHANNEL_STRICTNESS[specChannel] >= CHANNEL_STRICTNESS[ownerChannel] ? specChannel : ownerChannel;
}

/**
 * Validates and freezes a unified `CadPluginV3` plugin definition.
 */
export function defineCadPluginV3(plugin: CadPluginV3): Readonly<CadPluginV3> {
  if (!plugin || typeof plugin !== 'object') {
    throw new TypeError('defineCadPluginV3: plugin definition must be an object');
  }
  if (plugin.apiVersion !== PLUGIN_SPI_V3_VERSION) {
    throw new RangeError(`defineCadPluginV3: apiVersion must be 3 (got ${String(plugin.apiVersion)})`);
  }
  const id = typeof plugin.id === 'string' ? plugin.id.trim() : '';
  if (!PLUGIN_ID_V3_RE.test(id)) {
    throw new RangeError(`defineCadPluginV3: id must match ${PLUGIN_ID_V3_RE.source}, got "${String(plugin.id)}"`);
  }
  const name = typeof plugin.name === 'string' ? plugin.name.trim() : '';
  if (!name) {
    throw new RangeError(`defineCadPluginV3(${id}): name must be non-empty`);
  }
  if (typeof plugin.version !== 'string' || !SEMVER_V3_RE.test(plugin.version)) {
    throw new RangeError(`defineCadPluginV3(${id}): version must be valid SemVer, got "${String(plugin.version)}"`);
  }
  if (!VALID_CHANNELS.includes(plugin.channel)) {
    throw new RangeError(`defineCadPluginV3(${id}): channel must be stable | lab | experimental`);
  }
  if (!plugin.contributes || typeof plugin.contributes !== 'object') {
    throw new TypeError(`defineCadPluginV3(${id}): contributes object is required`);
  }

  const seenNodeKinds = new Set<string>();
  const nodes = (plugin.contributes.nodes ?? []).map(n => {
    const kind = n.kind?.trim();
    if (!kind) throw new RangeError(`defineCadPluginV3(${id}): node kind must be non-empty`);
    if (seenNodeKinds.has(kind)) throw new RangeError(`defineCadPluginV3(${id}): duplicate node kind "${kind}"`);
    seenNodeKinds.add(kind);
    return Object.freeze({ ...n, kind });
  });

  const seenActions = new Set<string>();
  const actions = (plugin.contributes.actions ?? []).map(a => {
    const aid = a.id?.trim();
    if (!aid) throw new RangeError(`defineCadPluginV3(${id}): action id must be non-empty`);
    if (seenActions.has(aid)) throw new RangeError(`defineCadPluginV3(${id}): duplicate action id "${aid}"`);
    if (!Array.isArray(a.entities) || a.entities.length === 0) {
      throw new RangeError(`defineCadPluginV3(${id}.${aid}): entities must be a non-empty array`);
    }
    seenActions.add(aid);
    return Object.freeze({ ...a, id: aid, entities: Object.freeze([...a.entities]) });
  });

  const seenViews = new Set<string>();
  const views = (plugin.contributes.views ?? []).map(v => {
    const vid = v.id?.trim();
    if (!vid) throw new RangeError(`defineCadPluginV3(${id}): view id must be non-empty`);
    if (seenViews.has(vid)) throw new RangeError(`defineCadPluginV3(${id}): duplicate view id "${vid}"`);
    if (typeof v.load !== 'function') {
      throw new TypeError(`defineCadPluginV3(${id}.${vid}): view.load must be a lazy loader function`);
    }
    seenViews.add(vid);
    return Object.freeze({ ...v, id: vid });
  });

  const seenOps = new Set<string>();
  const kernelOps = (plugin.contributes.kernelOps ?? []).map(k => {
    const kid = k.id?.trim();
    if (!kid) throw new RangeError(`defineCadPluginV3(${id}): kernelOp id must be non-empty`);
    if (seenOps.has(kid)) throw new RangeError(`defineCadPluginV3(${id}): duplicate kernelOp id "${kid}"`);
    if (typeof k.execute !== 'function') {
      throw new TypeError(`defineCadPluginV3(${id}.${kid}): kernelOp.execute must be a function`);
    }
    seenOps.add(kid);
    return Object.freeze({ ...k, id: kid });
  });

  return Object.freeze({
    ...plugin,
    id,
    name,
    contributes: Object.freeze({
      nodes: Object.freeze(nodes),
      actions: Object.freeze(actions),
      views: Object.freeze(views),
      kernelOps: Object.freeze(kernelOps),
    }),
  });
}

interface RegisteredPluginRecord {
  readonly plugin: Readonly<CadPluginV3>;
  readonly partOpDisposers: (() => void)[];
  nodesActivated: boolean;
}

export interface CadPluginHostV3Options {
  /** Channels enabled by default (default: `['stable']`). */
  readonly enabledChannels?: readonly CadPluginChannel[];
  /** Optional callback invoked when a plugin's `nodes` are registered/unregistered (used by `@barocss/cad-model`). */
  readonly onNodeRegistered?: (spec: FeatureNodeSpec) => (() => void) | void;
  /** Default shadow harness mode (default: `'shadow-compare'`). */
  readonly shadowMode?: KernelOpExecutionMode;
}

/**
 * In-memory, browser/Worker-safe plugin host managing `CadPluginV3` registrations,
 * channel gating (`stable` / `lab` / `experimental`), selection action queries, lazy view slots,
 * and integrated `KernelOpShadowHarness` execution.
 */
export class CadPluginHostV3 {
  private readonly plugins = new Map<string, RegisteredPluginRecord>();
  private readonly nodeOwners = new Map<string, { readonly pluginId: string; readonly spec: FeatureNodeSpec }>();
  private readonly actionOwners = new Map<string, { readonly pluginId: string; readonly spec: SelectionActionSpec }>();
  private readonly viewOwners = new Map<string, { readonly pluginId: string; readonly spec: LazyViewSpec }>();
  private readonly kernelOpOwners = new Map<string, { readonly pluginId: string; readonly spec: KernelOpSpec }>();
  private readonly enabledChannels: Set<CadPluginChannel>;
  private readonly onNodeRegistered?: (spec: FeatureNodeSpec) => (() => void) | void;
  readonly shadowHarness: KernelOpShadowHarness;

  constructor(options: CadPluginHostV3Options = {}) {
    this.enabledChannels = new Set<CadPluginChannel>(options.enabledChannels ?? ['stable']);
    this.onNodeRegistered = options.onNodeRegistered;
    this.shadowHarness = new KernelOpShadowHarness({ mode: options.shadowMode ?? 'shadow-compare' });
  }

  getEnabledChannels(): readonly CadPluginChannel[] {
    return Array.from(this.enabledChannels);
  }

  setEnabledChannels(channels: readonly CadPluginChannel[]): void {
    this.enabledChannels.clear();
    for (let i = 0; i < channels.length; i++) {
      if (VALID_CHANNELS.includes(channels[i])) this.enabledChannels.add(channels[i]);
    }
    for (const rec of this.plugins.values()) {
      this.syncRecordNodeActivation(rec);
    }
  }

  isChannelEnabled(channel: CadPluginChannel): boolean {
    return this.enabledChannels.has(channel);
  }

  private activatePluginNodes(rec: RegisteredPluginRecord): void {
    if (rec.nodesActivated) return;
    const addedDisposers: (() => void)[] = [];
    try {
      for (const nodeSpec of rec.plugin.contributes.nodes ?? []) {
        if (nodeSpec.evaluate) {
          const existing = getPartOperation(nodeSpec.kind);
          if (!existing || existing.handler !== nodeSpec.evaluate) {
            addedDisposers.push(
              registerPartOperation(nodeSpec.kind, nodeSpec.evaluate, { domain: rec.plugin.id, ownerId: rec.plugin.id, replace: false }),
            );
          }
        }
        if (this.onNodeRegistered) {
          const cleanup = this.onNodeRegistered(nodeSpec);
          if (typeof cleanup === 'function') addedDisposers.push(cleanup);
        }
      }
      rec.partOpDisposers.push(...addedDisposers);
      rec.nodesActivated = true;
    } catch (err) {
      for (let i = addedDisposers.length - 1; i >= 0; i--) {
        try { addedDisposers[i](); } catch { /* ignore rollback errors */ }
      }
      throw err;
    }
  }

  private deactivatePluginNodes(rec: RegisteredPluginRecord): void {
    if (!rec.nodesActivated) return;
    while (rec.partOpDisposers.length > 0) {
      const fn = rec.partOpDisposers.pop();
      try { fn?.(); } catch { /* idempotent dispose */ }
    }
    rec.nodesActivated = false;
  }

  private syncRecordNodeActivation(rec: RegisteredPluginRecord): void {
    if (this.enabledChannels.has(rec.plugin.channel)) {
      this.activatePluginNodes(rec);
    } else {
      this.deactivatePluginNodes(rec);
    }
  }

  /**
   * Idempotently registers a `CadPluginV3` and returns an idempotent `dispose()` function.
   * Re-registering the exact same plugin ID replaces the previous registration cleanly after disposing it.
   * Inactive-channel (`lab` / `experimental`) plugins do NOT write into global `PartOperationRegistry`
   * until their channel is explicitly enabled, and default to `replace: false` to prevent silent overrides.
   */
  register(input: CadPluginV3): () => void {
    const plugin = defineCadPluginV3(input);
    if (this.plugins.has(plugin.id)) {
      this.dispose(plugin.id);
    }

    const rec: RegisteredPluginRecord = {
      plugin,
      partOpDisposers: [],
      nodesActivated: false,
    };
    const addedNodes: string[] = [];
    const addedActions: string[] = [];
    const addedViews: string[] = [];
    const addedOps: string[] = [];

    try {
      for (const nodeSpec of plugin.contributes.nodes ?? []) {
        if (this.nodeOwners.has(nodeSpec.kind)) {
          throw new RangeError(
            `CadPluginHostV3: node kind "${nodeSpec.kind}" is already registered by "${this.nodeOwners.get(nodeSpec.kind)!.pluginId}"`,
          );
        }
        this.nodeOwners.set(nodeSpec.kind, { pluginId: plugin.id, spec: nodeSpec });
        addedNodes.push(nodeSpec.kind);
      }

      if (this.enabledChannels.has(plugin.channel)) {
        this.activatePluginNodes(rec);
      }

      for (const actionSpec of plugin.contributes.actions ?? []) {
        if (this.actionOwners.has(actionSpec.id)) {
          throw new RangeError(
            `CadPluginHostV3: action "${actionSpec.id}" is already registered by "${this.actionOwners.get(actionSpec.id)!.pluginId}"`,
          );
        }
        this.actionOwners.set(actionSpec.id, { pluginId: plugin.id, spec: actionSpec });
        addedActions.push(actionSpec.id);
      }

      for (const viewSpec of plugin.contributes.views ?? []) {
        if (this.viewOwners.has(viewSpec.id)) {
          throw new RangeError(
            `CadPluginHostV3: view "${viewSpec.id}" is already registered by "${this.viewOwners.get(viewSpec.id)!.pluginId}"`,
          );
        }
        this.viewOwners.set(viewSpec.id, { pluginId: plugin.id, spec: viewSpec });
        addedViews.push(viewSpec.id);
      }

      for (const opSpec of plugin.contributes.kernelOps ?? []) {
        if (this.kernelOpOwners.has(opSpec.id)) {
          throw new RangeError(
            `CadPluginHostV3: kernelOp "${opSpec.id}" is already registered by "${this.kernelOpOwners.get(opSpec.id)!.pluginId}"`,
          );
        }
        this.kernelOpOwners.set(opSpec.id, { pluginId: plugin.id, spec: opSpec });
        addedOps.push(opSpec.id);
      }

      this.plugins.set(plugin.id, rec);
    } catch (err) {
      // Atomic rollback on partial registration failure
      this.deactivatePluginNodes(rec);
      for (const k of addedNodes) this.nodeOwners.delete(k);
      for (const k of addedActions) this.actionOwners.delete(k);
      for (const k of addedViews) this.viewOwners.delete(k);
      for (const k of addedOps) this.kernelOpOwners.delete(k);
      throw err;
    }

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      this.dispose(plugin.id);
    };
  }

  dispose(pluginId: string): boolean {
    const rec = this.plugins.get(pluginId);
    if (!rec) return false;
    this.plugins.delete(pluginId);
    this.deactivatePluginNodes(rec);
    for (const [k, v] of this.nodeOwners.entries()) if (v.pluginId === pluginId) this.nodeOwners.delete(k);
    for (const [k, v] of this.actionOwners.entries()) if (v.pluginId === pluginId) this.actionOwners.delete(k);
    for (const [k, v] of this.viewOwners.entries()) if (v.pluginId === pluginId) this.viewOwners.delete(k);
    for (const [k, v] of this.kernelOpOwners.entries()) if (v.pluginId === pluginId) this.kernelOpOwners.delete(k);
    return true;
  }

  getPlugin(pluginId: string): Readonly<CadPluginV3> | undefined {
    return this.plugins.get(pluginId)?.plugin;
  }

  listPlugins(filter?: { readonly channel?: CadPluginChannel; readonly onlyEnabled?: boolean }): readonly Readonly<CadPluginV3>[] {
    const out: Readonly<CadPluginV3>[] = [];
    for (const rec of this.plugins.values()) {
      if (filter?.channel && rec.plugin.channel !== filter.channel) continue;
      if (filter?.onlyEnabled && !this.enabledChannels.has(rec.plugin.channel)) continue;
      out.push(rec.plugin);
    }
    return out;
  }

  getNode(kind: string): FeatureNodeSpec | undefined {
    const entry = this.nodeOwners.get(kind);
    if (!entry) return undefined;
    const owner = this.plugins.get(entry.pluginId)?.plugin;
    if (!owner || !this.enabledChannels.has(owner.channel)) return undefined;
    return entry.spec;
  }

  listNodes(): readonly FeatureNodeSpec[] {
    const out: FeatureNodeSpec[] = [];
    for (const entry of this.nodeOwners.values()) {
      const owner = this.plugins.get(entry.pluginId)?.plugin;
      if (owner && this.enabledChannels.has(owner.channel)) out.push(entry.spec);
    }
    return out;
  }

  /**
   * Returns all enabled `SelectionActionSpec` items matching the current V-E-F-B-Sketch-Curve selection,
   * ordered by `priority` descending then `id` ascending.
   */
  getActionsForSelection(context: SelectionActionContext): readonly SelectionActionSpec[] {
    const out: SelectionActionSpec[] = [];
    for (const entry of this.actionOwners.values()) {
      const owner = this.plugins.get(entry.pluginId)?.plugin;
      if (!owner) continue;
      const channel = strictestPluginChannel(owner.channel, entry.spec.channel);
      if (!this.enabledChannels.has(channel)) continue;
      if (!entry.spec.entities.includes(context.entity)) continue;
      if (entry.spec.minCount !== undefined && context.count < entry.spec.minCount) continue;
      if (entry.spec.maxCount !== undefined && context.count > entry.spec.maxCount) continue;
      if (entry.spec.when && !entry.spec.when(context)) continue;
      out.push(entry.spec);
    }
    out.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.id.localeCompare(b.id));
    return out;
  }

  listViews(slot?: LazyViewSlot): readonly LazyViewSpec[] {
    const out: LazyViewSpec[] = [];
    for (const entry of this.viewOwners.values()) {
      const owner = this.plugins.get(entry.pluginId)?.plugin;
      if (!owner) continue;
      const channel = strictestPluginChannel(owner.channel, entry.spec.channel);
      if (!this.enabledChannels.has(channel)) continue;
      if (slot && entry.spec.slot !== slot) continue;
      out.push(entry.spec);
    }
    out.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
    return out;
  }

  listKernelOps(op?: KernelOpKind): readonly KernelOpSpec[] {
    const out: KernelOpSpec[] = [];
    for (const entry of this.kernelOpOwners.values()) {
      const owner = this.plugins.get(entry.pluginId)?.plugin;
      if (!owner) continue;
      const channel = strictestPluginChannel(owner.channel, entry.spec.channel);
      if (!this.enabledChannels.has(channel)) continue;
      if (op && entry.spec.op !== op) continue;
      out.push(entry.spec);
    }
    return out;
  }

  getKernelOp<TInput = unknown, TResult = unknown>(
    op: KernelOpKind,
    candidateId?: string,
  ): KernelOpSpec<TInput, TResult> | undefined {
    if (candidateId) {
      const entry = this.kernelOpOwners.get(candidateId);
      if (!entry || entry.spec.op !== op) return undefined;
      const owner = this.plugins.get(entry.pluginId)?.plugin;
      if (!owner) return undefined;
      const channel = strictestPluginChannel(owner.channel, entry.spec.channel);
      if (!this.enabledChannels.has(channel)) return undefined;
      return entry.spec as KernelOpSpec<TInput, TResult>;
    }
    return this.listKernelOps(op)[0] as KernelOpSpec<TInput, TResult> | undefined;
  }

  runShadowOp<TInput, TResult>(options: {
    readonly op: KernelOpKind;
    readonly input: TInput;
    readonly baseline: (input: TInput) => TResult;
    readonly candidateId?: string;
    readonly mode?: KernelOpExecutionMode;
    readonly maxVolumeDriftRatio?: number;
  }): ShadowRunOutcome<TResult> {
    const candidate = this.getKernelOp<TInput, TResult>(options.op, options.candidateId);
    return this.shadowHarness.run({
      op: options.op,
      input: options.input,
      baseline: options.baseline,
      candidate,
      mode: options.mode,
      maxVolumeDriftRatio: options.maxVolumeDriftRatio,
    });
  }

  getShadowReports(): readonly ShadowDiffReport[] {
    return this.shadowHarness.getReports();
  }
}
