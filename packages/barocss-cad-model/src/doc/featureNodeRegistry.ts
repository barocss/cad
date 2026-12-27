/**
 * Central Feature Node Capability Registry (`#3577` Wave 1 K2 / `#3562`).
 *
 * Replaces duplicated `if (node.kind === ...)` metadata chains across `graph.ts`, `rematch.ts`,
 * `references.ts`, and `renumber.ts` with a single declarative registry supporting both built-in
 * `ModelNode` kinds and dynamically registered `CadPluginV3` custom feature nodes.
 */
import type {
  CadPluginV3,
  FeatureNodeCategory,
  FeatureNodeNamedRefSpec,
  FeatureNodeSpec,
} from '@barocss/cad/spi';
import type { ModelNode } from './nodeTypes';

export type { FeatureNodeCategory, FeatureNodeNamedRefSpec, FeatureNodeSpec };

const STATIC_BODY_ROOT_SPECS: readonly { readonly kind: string; readonly category: FeatureNodeCategory }[] = [
  // Sketch & datum / curve roots
  { kind: 'sketch', category: 'sketch' },
  { kind: 'driven-sketch', category: 'sketch' },
  { kind: 'skeleton', category: 'sketch' },
  { kind: 'plane-along-path', category: 'datum' },
  { kind: 'tangent-plane', category: 'datum' },
  { kind: 'plane-at-angle', category: 'datum' },
  { kind: 'three-point-plane', category: 'datum' },
  { kind: 'midplane', category: 'datum' },
  { kind: 'offset-plane', category: 'datum' },
  { kind: 'project-curve', category: 'datum' },
  { kind: 'fit-mesh-section', category: 'sketch' },
  { kind: 'text', category: 'solid' },
  // Core generative solids & imports
  { kind: 'extrude', category: 'solid' },
  { kind: 'carve-views', category: 'solid' },
  { kind: 'revolve', category: 'solid' },
  { kind: 'sweep', category: 'solid' },
  { kind: 'sweep-curve', category: 'solid' },
  { kind: 'loft', category: 'solid' },
  { kind: 'import', category: 'import' },
  { kind: 'base-feature', category: 'import' },
  { kind: 'mesh', category: 'mesh' },
  { kind: 'point-cloud', category: 'mesh' },
  { kind: 'subd', category: 'mesh' },
  { kind: 'library', category: 'solid' },
  { kind: 'thread', category: 'solid' },
  // Domain mechanical / hardware parts
  { kind: 'gear', category: 'solid' },
  { kind: 'internal-gear', category: 'solid' },
  { kind: 'bevel-gear', category: 'solid' },
  { kind: 'worm', category: 'solid' },
  { kind: 'worm-wheel', category: 'solid' },
  { kind: 'bolt', category: 'solid' },
  { kind: 'nut', category: 'solid' },
  { kind: 'spring', category: 'solid' },
  { kind: 'cam', category: 'solid' },
  { kind: 'pipe-flange', category: 'solid' },
  { kind: 'lobed-knob', category: 'solid' },
  { kind: 'ratchet-wheel', category: 'solid' },
  { kind: 'geneva-wheel', category: 'solid' },
  { kind: 'handwheel', category: 'solid' },
  { kind: 'eye-bolt', category: 'solid' },
  { kind: 'shaft-collar', category: 'solid' },
  { kind: 'bellcrank', category: 'solid' },
  { kind: 't-slot-nut', category: 'solid' },
  { kind: 'clevis-fork', category: 'solid' },
  { kind: 'turnbuckle', category: 'solid' },
  { kind: 'jaw-coupling', category: 'solid' },
  { kind: 'pillow-block', category: 'solid' },
  { kind: 'frame-corner-bracket', category: 'frame' },
  { kind: 'wing-nut', category: 'solid' },
  { kind: 'rod-end', category: 'solid' },
  { kind: 'sprocket', category: 'solid' },
  { kind: 'pulley', category: 'solid' },
  { kind: 'belt', category: 'solid' },
  { kind: 'coupling', category: 'solid' },
  { kind: 'connector-body', category: 'solid' },
  { kind: 'gusset', category: 'frame' },
  { kind: 'end-cap', category: 'frame' },
  { kind: 'weld-bead', category: 'frame' },
  { kind: 'shaft', category: 'solid' },
  { kind: 'key', category: 'solid' },
  { kind: 'retaining-ring', category: 'solid' },
  { kind: 'pin', category: 'solid' },
  { kind: 'bearing', category: 'solid' },
  { kind: 'oring', category: 'solid' },
  { kind: 'rack', category: 'solid' },
  // Surfacing, sheet metal & frame roots
  { kind: 'band-surface', category: 'surface' },
  { kind: 'blend-surface', category: 'surface' },
  { kind: 'surface-patch', category: 'surface' },
  { kind: 'network-surface', category: 'surface' },
  { kind: 'surface-extrude', category: 'surface' },
  { kind: 'surface-revolve', category: 'surface' },
  { kind: 'rail-revolve', category: 'solid' },
  { kind: 'surface-loft', category: 'surface' },
  { kind: 'surface-sweep', category: 'surface' },
  { kind: 'offset-surface', category: 'surface' },
  { kind: 'ruled-surface', category: 'surface' },
  { kind: 'sheet-base', category: 'sheet' },
  { kind: 'sheet-contour', category: 'sheet' },
  { kind: 'sheet-lofted-flange', category: 'sheet' },
  { kind: 'frame-member', category: 'frame' },
  { kind: 'frame', category: 'frame' },
];

const EDGE_REF: FeatureNodeNamedRefSpec = Object.freeze({ key: 'edges', edge: true });
const OPEN_REF: FeatureNodeNamedRefSpec = Object.freeze({ key: 'open', edge: false });
const FACE_REF: FeatureNodeNamedRefSpec = Object.freeze({ key: 'faces', edge: false });

const BUILTIN_SPECS: readonly FeatureNodeSpec[] = [
  ...STATIC_BODY_ROOT_SPECS.map(({ kind, category }): FeatureNodeSpec => ({
    kind,
    category,
    isBodyRoot: true,
    ...(kind === 'project-curve' || kind === 'offset-surface' ? { namedRefSpec: FACE_REF } : {}),
    ...(kind === 'surface-extrude'
      ? {
          namedRefSpec: n => (n.parent && Array.isArray(n.edges) && n.edges.length > 0 ? EDGE_REF : null),
        }
      : {}),
  })),
  // Conditional body roots
  ...(['frame-base-plate', 'frame-lug', 'frame-clamp', 'frame-splice'] as const).map(
    (kind): FeatureNodeSpec => ({ kind, category: 'frame', isBodyRoot: n => !n.join }),
  ),
  { kind: 'thicken', category: 'surface', isBodyRoot: n => !n.parent },
  {
    kind: 'sheet-path-flange',
    category: 'sheet',
    isBodyRoot: n => !n.parent,
    namedRefSpec: n => (n.parent && Array.isArray(n.edges) && n.edges.length > 0 ? EDGE_REF : null),
  },
  { kind: 'boundary-fill', category: 'surface', isBodyRoot: n => !n.consume },
  { kind: 'sew', category: 'surface', isBodyRoot: n => !(Array.isArray(n.targets) && n.targets.length > 0) },
  // Edge-referencing modifiers
  ...(['fillet', 'chamfer', 'direct-move-edge'] as const).map(
    (kind): FeatureNodeSpec => ({ kind, category: 'modify', isBodyRoot: false, namedRefSpec: EDGE_REF }),
  ),
  ...(['sheet-flange', 'sheet-corner-relief'] as const).map(
    (kind): FeatureNodeSpec => ({ kind, category: 'sheet', isBodyRoot: false, namedRefSpec: EDGE_REF }),
  ),
  {
    kind: 'dogbone',
    category: 'modify',
    isBodyRoot: false,
    namedRefSpec: n =>
      Array.isArray(n.edges) && n.edges.length > 0
        ? EDGE_REF
        : Array.isArray(n.faces) && n.faces.length > 0
          ? FACE_REF
          : null,
  },
  // Shell opening modifiers
  { kind: 'shell', category: 'modify', isBodyRoot: false, namedRefSpec: OPEN_REF },
  { kind: 'shell-corner', category: 'modify', isBodyRoot: false, namedRefSpec: OPEN_REF },
  {
    kind: 'shell-walls',
    category: 'modify',
    isBodyRoot: false,
    namedRefSpec: n => (n.version === 2 ? OPEN_REF : null),
  },
  // Open-surface modification nodes
  ...(
    [
      'trim-surface',
      'extend-surface',
      'reverse-surface',
      'unstitch-surface',
      'untrim-surface',
    ] as const
  ).map((kind): FeatureNodeSpec => ({ kind, category: 'surface', isBodyRoot: false })),
  // Face-referencing modifiers
  ...(
    [
      'draft',
      'full-round',
      'face-fillet',
      'text-relief',
      'profile-relief',
      'cylindrical-wrap',
      'surface-emboss',
      'offset-face',
      'replace-face',
      'delete-face',
      'transform-face',
    ] as const
  ).map((kind): FeatureNodeSpec => ({ kind, category: 'modify', isBodyRoot: false, namedRefSpec: FACE_REF })),
];

/** Open-surface node kinds excluded from solid STEP exports as sheet bodies (#3598). */
const STEP_SHEET_OUTPUT_KINDS: ReadonlySet<string> = new Set([
  'band-surface',
  'blend-surface',
  'network-surface',
  'surface-patch',
  'surface-extrude',
  'surface-revolve',
  'surface-loft',
  'surface-sweep',
  'offset-surface',
  'ruled-surface',
  'trim-surface',
  'extend-surface',
  'reverse-surface',
  'unstitch-surface',
  'untrim-surface',
]);

/** Non-history root kinds (`import`, `mesh`, `base-feature`) ignored when checking parametric history presence (#3598). */
const NON_HISTORY_IMPORT_KINDS: ReadonlySet<string> = new Set([
  'import',
  'mesh',
  'base-feature',
]);

/** Note or warning attached to a `BodyResult` by a node's evaluation slot. */
export interface FeatureNodeEvalNote {
  readonly text: string;
  readonly warning?: boolean;
}

/**
 * Declarative evaluation-dispatch slot registered per feature node `kind` (#3598).
 * Both built-in `ModelNode` kinds and `CadPluginV3` custom plugin nodes execute through
 * this single registry slot during model evaluation, eliminating giant `node.kind === ...`
 * chains inside `engine/evaluate.ts`.
 */
export interface FeatureNodeEvaluateSlot<
  TBodyCtx = Readonly<Record<string, unknown>>,
  TBodyPatch = Readonly<Record<string, unknown>>,
  TSingleMeshCtx = Readonly<Record<string, unknown>>,
  TMultiMeshCtx = Readonly<Record<string, unknown>>,
  TMesh = unknown,
  TErrorCtx = Readonly<Record<string, unknown>>,
  TError = unknown,
  TPlacement = unknown,
  TPreviewCtx = Readonly<Record<string, unknown>>,
> {
  /** Collects node-kind-specific body notes / diagnostics appended to `BodyResult.notes`. */
  readonly collectBodyNotes?: (ctx: TBodyCtx) => readonly FeatureNodeEvalNote[];
  /** Enriches `BodyResult` with node-kind-specific metadata fields (e.g. native fillet descriptors, imported look). */
  readonly enrichBody?: (ctx: TBodyCtx) => TBodyPatch | undefined;
  /** Refines a single-body display mesh during `finalizeDocResult` (quality 8). */
  readonly refineSingleBodyMesh?: (ctx: TSingleMeshCtx) => TMesh | undefined;
  /** Refines a body's display mesh during multi-body display refinement passes (e.g. loft/smooth-turn). */
  readonly refineBodyMesh?: (ctx: TMultiMeshCtx) => TMesh | undefined;
  /** Enriches a failed evaluation's `FriendlyError` with node-kind-specific title/hint diagnostics. */
  readonly formatEvalError?: (ctx: TErrorCtx) => TError | undefined;
  /** Returns the display label for a projected curve emitted by this node kind. */
  readonly projectedCurveLabel?: (node: Readonly<Record<string, unknown>>, featureId: string) => string | undefined;
  /** Extracts a pure rigid placement step (`parent` + forward matrix/translation composer) for placed-instance fast paths. */
  readonly rigidPlacementStep?: (node: Readonly<Record<string, unknown>>) => TPlacement | null;
  /** Computes preview section caps for this node kind when evaluating a `'section'` preview slot. */
  readonly previewSectionCaps?: (ctx: TPreviewCtx) => readonly unknown[] | undefined;
  /** Mutates optional preview-only advisory metadata on a preview `BodyResult` (e.g. sheet-flange flat check). */
  readonly applyPreviewAdvisory?: (ctx: TPreviewCtx) => void;
  /** Whether outputs of this node kind are open-surface sheet bodies excluded from solid STEP exports. */
  readonly isStepSheetOutput?: boolean;
  /** Whether this node kind is a non-history root (`import`, `mesh`, `base-feature`). */
  readonly isNonHistoryImport?: boolean;
}

const builtinMap = new Map<string, FeatureNodeSpec>();
for (let i = 0; i < BUILTIN_SPECS.length; i++) {
  builtinMap.set(BUILTIN_SPECS[i].kind, Object.freeze(BUILTIN_SPECS[i]));
}

const customMap = new Map<string, FeatureNodeSpec>();
const builtinEvalMap = new Map<string, FeatureNodeEvaluateSlot>();
const customEvalMap = new Map<string, FeatureNodeEvaluateSlot>();

/** Registers a built-in evaluation dispatch slot for `kind` (overridable by custom plugin registrations). */
export function registerBuiltinFeatureNodeEvaluate(kind: string, slot: FeatureNodeEvaluateSlot): void {
  const normalized = kind.trim();
  if (!normalized) throw new RangeError('registerBuiltinFeatureNodeEvaluate: kind must be a non-empty string');
  builtinEvalMap.set(normalized, Object.freeze({ ...slot }));
}

/**
 * Registers a custom/plugin evaluation dispatch slot for `kind` (#3598), returning an idempotent disposer.
 * Custom slots share the exact same evaluation dispatch path as built-in nodes and take priority over built-ins.
 */
export function registerFeatureNodeEvaluate(kind: string, slot: FeatureNodeEvaluateSlot): () => void {
  const normalized = kind.trim();
  if (!normalized) throw new RangeError('registerFeatureNodeEvaluate: kind must be a non-empty string');
  const frozen = Object.freeze({ ...slot });
  customEvalMap.set(normalized, frozen);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (customEvalMap.get(normalized) === frozen) {
      customEvalMap.delete(normalized);
    }
  };
}

/** Unregisters a dynamically registered custom evaluation dispatch slot for `kind`. */
export function unregisterFeatureNodeEvaluate(kind: string): boolean {
  return customEvalMap.delete(kind);
}

/** Looks up the active evaluation dispatch slot for `kind` (custom plugin registrations take priority over built-ins). */
export function getFeatureNodeEvaluate(kind: string | undefined): FeatureNodeEvaluateSlot | undefined {
  if (!kind) return undefined;
  return customEvalMap.get(kind) ?? builtinEvalMap.get(kind);
}

/** Lists all node kinds that currently have a built-in or custom evaluation dispatch slot registered. */
export function listFeatureNodeEvaluateKinds(): readonly string[] {
  const kinds = new Set<string>(builtinEvalMap.keys());
  for (const k of customEvalMap.keys()) kinds.add(k);
  return Array.from(kinds);
}

function kindOfNodeOrString(nodeOrKind: ModelNode | Readonly<Record<string, unknown>> | string | undefined): string {
  if (typeof nodeOrKind === 'string') return nodeOrKind;
  if (nodeOrKind && typeof nodeOrKind === 'object') {
    const k = (nodeOrKind as Readonly<Record<string, unknown>>).kind;
    return typeof k === 'string' ? k : '';
  }
  return '';
}

/** Returns true if `nodeOrKind` emits an open-surface sheet body excluded from solid STEP exports. */
export function isStepSheetOutputNode(
  nodeOrKind: ModelNode | Readonly<Record<string, unknown>> | string | undefined,
): boolean {
  const kind = kindOfNodeOrString(nodeOrKind);
  if (!kind) return false;
  const slot = getFeatureNodeEvaluate(kind);
  if (slot?.isStepSheetOutput !== undefined) return slot.isStepSheetOutput;
  return STEP_SHEET_OUTPUT_KINDS.has(kind);
}

/** Returns true if `nodeOrKind` is a non-history root (`import`, `mesh`, `base-feature`). */
export function isNonHistoryImportNode(
  nodeOrKind: ModelNode | Readonly<Record<string, unknown>> | string | undefined,
): boolean {
  const kind = kindOfNodeOrString(nodeOrKind);
  if (!kind) return false;
  const slot = getFeatureNodeEvaluate(kind);
  if (slot?.isNonHistoryImport !== undefined) return slot.isNonHistoryImport;
  return NON_HISTORY_IMPORT_KINDS.has(kind);
}

/** Registers a custom `FeatureNodeSpec` (e.g. from a `CadPluginV3`), returning an idempotent disposer. */
export function registerFeatureNode(spec: FeatureNodeSpec): () => void {
  const kind = spec.kind?.trim();
  if (!kind) throw new RangeError('registerFeatureNode: spec.kind must be a non-empty string');
  const frozen = Object.freeze({ ...spec, kind });
  customMap.set(kind, frozen);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (customMap.get(kind) === frozen) {
      customMap.delete(kind);
    }
  };
}

/** Unregisters a dynamically registered custom `FeatureNodeSpec`. */
export function unregisterFeatureNode(kind: string): boolean {
  return customMap.delete(kind);
}

/** Looks up a feature node capability spec (custom registrations take priority over built-ins). */
export function getFeatureNodeSpec(kind: string): FeatureNodeSpec | undefined {
  return customMap.get(kind) ?? builtinMap.get(kind);
}

/** Lists all registered built-in and custom `FeatureNodeSpec` definitions. */
export function listFeatureNodeSpecs(): readonly FeatureNodeSpec[] {
  const merged = new Map<string, FeatureNodeSpec>(builtinMap);
  for (const [k, v] of customMap.entries()) merged.set(k, v);
  return Array.from(merged.values());
}

/**
 * Returns true if `node` creates a standalone root body (does not consume an upstream `parent` body in `leafBodies`).
 */
export function isBodyRootNode(node: ModelNode | Readonly<Record<string, unknown>>): boolean {
  const rec = node as Readonly<Record<string, unknown>>;
  const kind = typeof rec.kind === 'string' ? rec.kind : '';
  const spec = getFeatureNodeSpec(kind);
  if (!spec || spec.isBodyRoot === undefined) return false;
  return typeof spec.isBodyRoot === 'function' ? spec.isBodyRoot(rec) : spec.isBodyRoot;
}

/**
 * Returns the persistent face/edge named-reference slot for `node`, or `null` if none applies.
 */
export function getNamedRefSpec(
  node: ModelNode | Readonly<Record<string, unknown>>,
): FeatureNodeNamedRefSpec | null {
  const rec = node as Readonly<Record<string, unknown>>;
  const kind = typeof rec.kind === 'string' ? rec.kind : '';
  const spec = getFeatureNodeSpec(kind);
  if (!spec?.namedRefSpec) return null;
  return typeof spec.namedRefSpec === 'function' ? spec.namedRefSpec(rec) : spec.namedRefSpec;
}

/**
 * Invokes a registered custom `remapRefs` handler for `node` if one is present, else returns `null`.
 */
export function remapRegisteredNodeRefs(
  node: ModelNode | Readonly<Record<string, unknown>>,
  map: (index: number) => number,
): ModelNode | null {
  const rec = node as Readonly<Record<string, unknown>>;
  const kind = typeof rec.kind === 'string' ? rec.kind : '';
  const spec = getFeatureNodeSpec(kind);
  if (!spec?.remapRefs) return null;
  return spec.remapRefs(rec, map) as unknown as ModelNode;
}

/**
 * Attaches all `nodes` contributed by a `CadPluginV3` into `@barocss/cad-model`'s `FeatureNodeRegistry`,
 * returning a single idempotent disposer that removes them all.
 */
export function attachCadPluginV3ToModelRegistry(plugin: CadPluginV3): () => void {
  const disposers: (() => void)[] = [];
  for (const spec of plugin.contributes.nodes ?? []) {
    disposers.push(registerFeatureNode(spec));
  }
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    for (let i = disposers.length - 1; i >= 0; i--) disposers[i]();
  };
}

/** Facade object for inspecting and extending `@barocss/cad-model`'s feature node registry. */
export const FeatureNodeRegistry = Object.freeze({
  register: registerFeatureNode,
  unregister: unregisterFeatureNode,
  get: getFeatureNodeSpec,
  list: listFeatureNodeSpecs,
  isBodyRoot: isBodyRootNode,
  namedRefSpec: getNamedRefSpec,
  remapRefs: remapRegisteredNodeRefs,
  attachPlugin: attachCadPluginV3ToModelRegistry,
  registerBuiltinEvaluate: registerBuiltinFeatureNodeEvaluate,
  registerEvaluate: registerFeatureNodeEvaluate,
  unregisterEvaluate: unregisterFeatureNodeEvaluate,
  getEvaluate: getFeatureNodeEvaluate,
  listEvaluateKinds: listFeatureNodeEvaluateKinds,
  isStepSheetOutput: isStepSheetOutputNode,
  isNonHistoryImport: isNonHistoryImportNode,
});
