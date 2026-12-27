/**
 * `.bcad` Plugin Node Auto-Resolve & Cached B-Rep Read-Only Fallback (`#3583` Wave 3 K4).
 *
 * Ensures documents containing plugin-contributed nodes (e.g. `parts:gear`, `sheet:flange`,
 * `plugin:custom-bracket`, or nodes carrying `pluginId` / `fallbackSnapshot`) open cleanly in any
 * environment without crashing evaluation:
 *   1. `ensureNodePluginsLoaded(doc, resolver)` scans `doc.nodes` for unregistered plugin kinds,
 *      extracts their namespace prefix or `pluginId`, and invokes a pluggable async resolver to
 *      lazy-load & register official/local plugins BEFORE evaluation.
 *   2. When a plugin remains unavailable (offline / not installed), `collectPluginFallbackDiagnostics`
 *      and `toPartDocument` / `evaluateDoc` cleanly degrade to the node's cached `fallbackSnapshot.brep`
 *      (read-only) with a structured `PLUGIN_MISSING_READONLY` diagnostic while keeping all sibling
 *      features 100% intact.
 */
import { checkBrep, type Brep } from '@barocss/cad';
import {
  PartOperationRegistry,
  registerPartOperation,
  type CadPluginV3,
} from '@barocss/cad/spi';
import { attachCadPluginV3ToModelRegistry, getFeatureNodeSpec } from './featureNodeRegistry';
import { featureId } from './ids';
import type { ModelNode, PluginNodeFallbackSnapshot } from './nodeTypes';

export type { PluginNodeFallbackSnapshot };

/** Complete set of core built-in `ModelNode['kind']` values shipped with `@barocss/cad-model`. */
export const BUILTIN_MODEL_NODE_KINDS: ReadonlySet<string> = new Set([
  'plane-along-path', 'tangent-plane', 'plane-at-angle', 'three-point-plane', 'midplane', 'offset-plane',
  'convert-mesh-to-cad', 'fit-mesh-section', 'driven-sketch', 'rounded-rectangle-inset', 'skeleton',
  'cylindrical-wrap', 'project-curve', 'surface-emboss', 'offset-face', 'replace-face', 'delete-face',
  'defeature', 'split-line', 'transform-face', 'direct-move-edge', 'text', 'text-relief', 'profile-relief',
  'sketch', 'extrude', 'thin-extrude', 'region-extrude', 'face-end-extrude', 'revolve', 'decimate',
  'translate', 'rotate', 'align', 'place-on-face', 'mirror', 'scale', 'linear-pattern', 'linear-span-pattern',
  'linear-feature-pattern', 'circular-feature-pattern', 'rectangular-feature-pattern', 'curve-feature-pattern', 'curve-body-pattern',
  'fill-feature-pattern', 'circular-pattern', 'union', 'intersect', 'difference', 'rib', 'rectangular-relief',
  'mounting-boss', 'lip-groove', 'snap-fit', 'snap-groove', 'keyhole-slot', 'captive-nut-slot', 'panel-cutout',
  'cable-grommet', 'vent', 'web', 'plastic-rest', 'living-hinge', 'cell-grid', 'split', 'split-face', 'separate',
  'sweep', 'sweep-curve', 'loft', 'import', 'base-feature', 'mesh', 'point-cloud', 'thread', 'shell',
  'shell-corner', 'shell-walls', 'chamfer', 'fillet', 'draft', 'full-round', 'face-fillet', 'face-thread',
  'face-dome', 'crush-rib', 'face-knurl', 'thicken', 'band-surface', 'blend-surface', 'surface-patch',
  'network-surface', 'surface-extrude', 'surface-revolve', 'rail-revolve', 'surface-loft', 'surface-sweep', 'offset-surface',
  'ruled-surface', 'trim-surface', 'extend-surface', 'cap-surface', 'reverse-surface', 'unstitch-surface',
  'untrim-surface', 'boundary-fill', 'sew', 'subd', 'gear', 'internal-gear', 'bevel-gear', 'worm', 'worm-wheel', 'bolt', 'nut',
  'spring', 'cam', 'pipe-flange', 'lobed-knob', 'ratchet-wheel', 'geneva-wheel', 'handwheel', 'eye-bolt',
  'shaft-collar', 'bellcrank', 't-slot-nut', 'clevis-fork', 'turnbuckle', 'jaw-coupling', 'pillow-block',
  'frame-corner-bracket', 'wing-nut', 'rod-end', 'sprocket', 'pulley', 'belt', 'coupling', 'connector-opening',
  'connector-body', 'gusset', 'end-cap', 'frame-base-plate', 'frame-lug', 'frame-clamp', 'frame-splice',
  'weld-bead', 'shaft', 'key', 'keyway', 'retaining-ring', 'pin', 'bearing', 'oring-gland', 'oring', 'rack',
  'library', 'hole', 'blind-drill-hole', 'sheet-base', 'sheet-contour', 'sheet-convert', 'sheet-gusset',
  'sheet-lofted-flange', 'sheet-flange', 'sheet-hem', 'sheet-jog', 'sheet-bend', 'sheet-path-flange',
  'sheet-bead', 'sheet-louver', 'sheet-bridge-lance', 'sheet-extruded-hole', 'sheet-knockout',
  'sheet-card-guide', 'sheet-half-shear', 'sheet-lance-tab', 'sheet-flat-cut', 'sheet-dimple',
  'sheet-perforate', 'sheet-corner-relief', 'tab-and-slot', 'finger-joint', 'dogbone', 'frame-member', 'frame',
  'carve-views',
]);

const PLUGIN_NAMESPACED_KIND_RE = /^[a-z0-9][a-z0-9._-]*:[a-z0-9][a-z0-9._-]*$/i;

/** Structured diagnostic emitted when a plugin-contributed node is evaluated without its plugin installed (#3583). */
export interface PluginNodeDiagnostic {
  readonly code: 'PLUGIN_MISSING_READONLY';
  readonly nodeIndex: number;
  readonly featureId: string;
  readonly kind: string;
  readonly namespace: string | null;
  readonly pluginId?: string;
  /** `'cached-brep'` when rendered from `fallbackSnapshot.brep`; `'skipped'` when no valid cached B-Rep exists. */
  readonly mode: 'cached-brep' | 'skipped';
  readonly readOnly: true;
  readonly message: string;
}

/** Unregistered plugin node discovered inside a document prior to evaluation. */
export interface MissingPluginNodeRequirement {
  readonly nodeIndex: number;
  readonly featureId: string;
  readonly kind: string;
  readonly namespace: string | null;
  readonly pluginId?: string;
  readonly hasFallbackSnapshot: boolean;
  /** True when the node targets a sandboxed WASM plugin (never auto-executed on document open, #3873). */
  readonly isWasmPlugin?: boolean;
}

export interface PluginNodeResolverRequest {
  readonly kind: string;
  readonly namespace: string | null;
  readonly pluginId?: string;
  readonly nodes: readonly MissingPluginNodeRequirement[];
}

export type PluginNodeResolverResult =
  | boolean
  | void
  | CadPluginV3
  | { readonly loaded?: boolean; readonly plugin?: CadPluginV3; readonly error?: string };

export type PluginNodeResolver = (
  request: PluginNodeResolverRequest,
) => Promise<PluginNodeResolverResult> | PluginNodeResolverResult;

export interface EnsureNodePluginsLoadedOptions {
  /** Include suppressed plugin nodes when scanning (default: `false`). */
  readonly includeSuppressed?: boolean;
}

export interface EnsureNodePluginsLoadedResult {
  readonly allResolved: boolean;
  readonly loaded: readonly string[];
  readonly missing: readonly MissingPluginNodeRequirement[];
  readonly errors: Readonly<Record<string, string>>;
  readonly diagnostics: readonly PluginNodeDiagnostic[];
}

export interface PluginDocLike {
  readonly nodes: readonly (ModelNode | Readonly<Record<string, unknown>>)[];
}

/** Returns true if `kind` is one of the built-in core `ModelNode` kinds. */
export function isBuiltinNodeKind(kind: string): boolean {
  return BUILTIN_MODEL_NODE_KINDS.has(kind);
}

/**
 * Returns true if `kind` / `node` represents a plugin-contributed node (namespaced `ns:name`,
 * explicitly carrying `pluginId` or `fallbackSnapshot`, or registered in `FeatureNodeRegistry` / `PartOperationRegistry`).
 */
export function isPluginNodeKind(
  kind: string,
  node?: Readonly<Record<string, unknown>>,
): boolean {
  if (!kind || BUILTIN_MODEL_NODE_KINDS.has(kind)) return false;
  if (PLUGIN_NAMESPACED_KIND_RE.test(kind)) return true;
  if (PartOperationRegistry.has(kind) || getFeatureNodeSpec(kind) !== undefined) return true;
  if (node) {
    if (typeof node.pluginId === 'string' && node.pluginId.trim().length > 0) return true;
    if (node.fallbackSnapshot && typeof node.fallbackSnapshot === 'object') return true;
  }
  return false;
}

/** Validates that a cached fallback B-Rep payload is a well-formed, strict-valid mm `barocss-brep` solid. */
export function isValidFallbackBrep(raw: unknown): raw is Brep {
  if (!raw || typeof raw !== 'object') return false;
  const b = raw as Record<string, unknown>;
  if (
    b.format !== 'barocss-brep'
    || b.version !== 0
    || b.lengthUnit !== 'mm'
    || !Array.isArray(b.bodies) || b.bodies.length === 0
    || !Array.isArray(b.shells) || b.shells.length === 0
    || !Array.isArray(b.faces) || b.faces.length === 0
    || !Array.isArray(b.loops)
    || !Array.isArray(b.coedges)
    || !Array.isArray(b.edges)
    || !Array.isArray(b.vertices)
  ) {
    return false;
  }
  try {
    return checkBrep(raw as Brep, { strict: true }).valid;
  } catch {
    return false;
  }
}

/** Extracts the namespace prefix (e.g. `'parts'` from `'parts:gear'`) or explicit `pluginId` of a plugin node. */
export function extractPluginNamespace(
  kind: string,
  node?: Readonly<Record<string, unknown>>,
): string | null {
  const colon = kind.indexOf(':');
  if (colon > 0) return kind.slice(0, colon);
  if (node) {
    if (typeof node.pluginId === 'string' && node.pluginId.trim()) return node.pluginId.trim();
    const snap = node.fallbackSnapshot as PluginNodeFallbackSnapshot | undefined;
    if (snap && typeof snap.pluginId === 'string' && snap.pluginId.trim()) return snap.pluginId.trim();
  }
  return null;
}

function explicitPluginIdOf(node: Readonly<Record<string, unknown>>): string | undefined {
  if (typeof node.pluginId === 'string' && node.pluginId.trim()) return node.pluginId.trim();
  const snap = node.fallbackSnapshot as PluginNodeFallbackSnapshot | undefined;
  if (snap && typeof snap.pluginId === 'string' && snap.pluginId.trim()) return snap.pluginId.trim();
  return undefined;
}

/** Returns true if a non-builtin plugin node kind currently has an active executable handler registered. */
export function isPluginNodeRegistered(kind: string): boolean {
  if (BUILTIN_MODEL_NODE_KINDS.has(kind)) return true;
  if (PartOperationRegistry.has(kind)) return true;
  return getFeatureNodeSpec(kind)?.evaluate !== undefined;
}

/**
 * Returns true when `node` references a sandboxed WASM plugin (#3873).
 * Design documents are strictly data — WASM plugin code MUST NEVER auto-execute on document open.
 */
export function isWasmPluginNode(node: Readonly<Record<string, unknown>> | undefined): boolean {
  if (!node) return false;
  if (typeof node.kind === 'string' && node.kind.toLowerCase().startsWith('wasm:')) return true;
  if (node.runtime === 'wasm') return true;
  if (typeof node.wasmPluginId === 'string' && node.wasmPluginId.trim().length > 0) return true;
  if (typeof node.wasmArchiveHash === 'string' && node.wasmArchiveHash.trim().length > 0) return true;
  return false;
}

/** Scans `doc.nodes` and returns all unregistered plugin node requirements. */
export function findMissingPluginNodes(
  doc: PluginDocLike,
  options: EnsureNodePluginsLoadedOptions = {},
): readonly MissingPluginNodeRequirement[] {
  const out: MissingPluginNodeRequirement[] = [];
  const nodes = doc.nodes as readonly (ModelNode & Record<string, unknown>)[];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node || typeof node.kind !== 'string') continue;
    if (!options.includeSuppressed && node.suppressed) continue;
    if (isPluginNodeRegistered(node.kind)) continue;
    const snap = node.fallbackSnapshot as PluginNodeFallbackSnapshot | undefined;
    const wasmPlugin = isWasmPluginNode(node);
    out.push({
      nodeIndex: i,
      featureId: featureId(nodes as readonly ModelNode[], i),
      kind: node.kind,
      namespace: extractPluginNamespace(node.kind, node),
      ...(explicitPluginIdOf(node) ? { pluginId: explicitPluginIdOf(node) } : {}),
      hasFallbackSnapshot: isValidFallbackBrep(snap?.brep),
      ...(wasmPlugin ? { isWasmPlugin: true } : {}),
    });
  }
  return out;
}

/** Collects `PLUGIN_MISSING_READONLY` diagnostics for all currently unregistered non-suppressed plugin nodes in `doc`. */
export function collectPluginFallbackDiagnostics(doc: PluginDocLike): readonly PluginNodeDiagnostic[] {
  const missing = findMissingPluginNodes(doc);
  return missing.map((req): PluginNodeDiagnostic => {
    const mode = req.hasFallbackSnapshot ? 'cached-brep' : 'skipped';
    const provider = req.pluginId ?? req.namespace ?? req.kind;
    const message = mode === 'cached-brep'
      ? `Plugin "${provider}" for feature ${req.featureId} (${req.kind}) is not installed; rendering cached B-Rep snapshot in read-only mode.`
      : `Plugin "${provider}" for feature ${req.featureId} (${req.kind}) is not installed and no cached B-Rep snapshot is stored; skipped in read-only mode.`;
    return Object.freeze({
      code: 'PLUGIN_MISSING_READONLY',
      nodeIndex: req.nodeIndex,
      featureId: req.featureId,
      kind: req.kind,
      namespace: req.namespace,
      ...(req.pluginId ? { pluginId: req.pluginId } : {}),
      mode,
      readOnly: true,
      message,
    });
  });
}

function isCadPluginV3Like(v: unknown): v is CadPluginV3 {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return r.apiVersion === 3 && typeof r.id === 'string' && r.contributes !== null && typeof r.contributes === 'object';
}

function autoRegisterResolvedPlugin(plugin: CadPluginV3): void {
  attachCadPluginV3ToModelRegistry(plugin);
  for (const spec of plugin.contributes.nodes ?? []) {
    if (spec.evaluate) {
      registerPartOperation(spec.kind, spec.evaluate, { domain: plugin.id, replace: true });
    }
  }
}

/**
 * Scans `doc.nodes` for unregistered plugin feature kinds, groups them by provider key
 * (`pluginId ?? namespace ?? kind`), and invokes `resolver` once per missing provider so
 * official/local plugins can lazy-load and register BEFORE document evaluation (#3583).
 *
 * Never throws on offline or failing resolvers — failures are captured in `errors` and
 * reflected in `diagnostics` (`PLUGIN_MISSING_READONLY`).
 */
export async function ensureNodePluginsLoaded(
  doc: PluginDocLike,
  resolver?: PluginNodeResolver | null,
  options: EnsureNodePluginsLoadedOptions = {},
): Promise<EnsureNodePluginsLoadedResult> {
  const initialMissing = findMissingPluginNodes(doc, options);
  if (!initialMissing.length) {
    return { allResolved: true, loaded: [], missing: [], errors: {}, diagnostics: [] };
  }

  const loaded: string[] = [];
  const errors: Record<string, string> = {};

  if (resolver) {
    // Deduplicate resolver calls by provider key so 10 nodes from `parts:*` invoke the resolver once.
    const groups = new Map<string, MissingPluginNodeRequirement[]>();
    for (const req of initialMissing) {
      const key = req.pluginId ?? req.namespace ?? req.kind;
      const list = groups.get(key);
      if (list) list.push(req);
      else groups.set(key, [req]);
    }

    for (const [providerKey, reqs] of groups.entries()) {
      const first = reqs[0];
      // "Design documents are data, not execution instructions" (#3873):
      // Never auto-load or auto-execute sandboxed WASM plugins during document open.
      if (reqs.some(r => r.isWasmPlugin)) {
        errors[providerKey] =
          `WASM_AUTO_EXEC_BLOCKED: Sandboxed WASM plugin "${providerKey}" cannot auto-execute on document open; explicit approval and invocation required.`;
        continue;
      }
      try {
        const res = await resolver({
          kind: first.kind,
          namespace: first.namespace,
          ...(first.pluginId ? { pluginId: first.pluginId } : {}),
          nodes: reqs,
        });
        if (isCadPluginV3Like(res)) {
          autoRegisterResolvedPlugin(res);
        } else if (res && typeof res === 'object') {
          if (res.plugin && isCadPluginV3Like(res.plugin)) {
            autoRegisterResolvedPlugin(res.plugin);
          }
          if (typeof res.error === 'string' && res.error) {
            errors[providerKey] = res.error;
          }
        }
      } catch (err) {
        errors[providerKey] = err instanceof Error ? err.message : String(err);
      }

      // Check which kinds in this provider group became registered.
      const resolvedInGroup = new Set<string>();
      for (const req of reqs) {
        if (isPluginNodeRegistered(req.kind)) resolvedInGroup.add(req.kind);
      }
      for (const kind of resolvedInGroup) loaded.push(kind);
    }
  }

  const remaining = findMissingPluginNodes(doc, options);
  const diagnostics = collectPluginFallbackDiagnostics(doc);
  return {
    allResolved: remaining.length === 0,
    loaded,
    missing: remaining,
    errors,
    diagnostics,
  };
}

export {
  PLUGIN_NAMESPACE_SYMBOL,
  buildPluginNamespacePath,
  createPluginNamespaceEntry,
  deletePluginNamespaceEntry,
  getPluginNamespaceEntries,
  getPluginNamespaceEntry,
  isValidPluginNamespaceId,
  listPluginNamespaceEntries,
  mergePluginNamespaceEntries,
  normalizePluginRelativePath,
  parsePluginNamespacePath,
  setPluginNamespaceEntry,
  withPluginNamespaceEntries,
  type PluginNamespaceEntry,
  type PluginNamespaceEntrySummary,
} from './pluginNamespace';

/**
 * Deterministic cache-key suffix capturing plugin registration state for any non-builtin nodes in `doc`.
 * Returns `''` for pure built-in documents (zero overhead).
 */
export function pluginEvaluationKeySuffix(doc: PluginDocLike): string {
  let parts: string[] | null = null;
  for (let i = 0; i < doc.nodes.length; i++) {
    const n = doc.nodes[i] as Record<string, unknown> | undefined;
    if (!n || typeof n.kind !== 'string' || BUILTIN_MODEL_NODE_KINDS.has(n.kind)) continue;
    if (!parts) parts = [];
    parts.push(`${i}:${n.kind}:${isPluginNodeRegistered(n.kind) ? 1 : 0}`);
  }
  return parts ? `|plugins=${parts.join(',')}` : '';
}
