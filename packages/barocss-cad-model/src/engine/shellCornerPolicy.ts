import { NODE_EXTRA_FIELDS, type BodyRef, type Dim, type ModelNode, type StudioDoc } from '../doc/types';

export const SHELL_CORNER_KIND = 'shell-corner' as const;
export const SHELL_CORNER_VERSION = 1 as const;
export const SHELL_CORNER_CAPABILITY = 'shell-corner-v1' as const;

export const SHELL_CORNER_POLICY = {
  kind: SHELL_CORNER_KIND,
  version: SHELL_CORNER_VERSION,
  capability: SHELL_CORNER_CAPABILITY,
  supportedJoins: ['sharp', 'arc'] as const,
} as const;

export type ShellCornerJoin = (typeof SHELL_CORNER_POLICY.supportedJoins)[number];
export type ShellLikeKind = 'shell' | typeof SHELL_CORNER_KIND;

export interface LegacyShellNode {
  kind: 'shell';
  parent: BodyRef;
  thickness: Dim;
  open: string[];
  join?: ShellCornerJoin;
  floorThickness?: number;
  ceilingThickness?: number;
}

export interface ShellCornerNode {
  kind: typeof SHELL_CORNER_KIND;
  version: typeof SHELL_CORNER_VERSION;
  parent: BodyRef;
  thickness: Dim;
  open: string[];
  join: ShellCornerJoin;
  floorThickness?: number;
  ceilingThickness?: number;
}

let cachedShellCornerFields: ReadonlySet<string> | null = null;
function shellCornerFields(): ReadonlySet<string> {
  if (!cachedShellCornerFields) {
    cachedShellCornerFields = new Set([
      'kind',
      'version',
      'parent',
      'thickness',
      'open',
      'join',
      'floorThickness',
      'ceilingThickness',
      ...NODE_EXTRA_FIELDS,
    ]);
  }
  return cachedShellCornerFields;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isPositiveFinite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/** Returns whether a feature kind is a uniform/capped Shell (`shell` or versioned `shell-corner`). */
export const isShellKind = (kind: unknown): kind is ShellLikeKind =>
  kind === 'shell' || kind === SHELL_CORNER_KIND;

export type AnyShellModelNode = Extract<ModelNode, { kind: 'shell' | typeof SHELL_CORNER_KIND }>;

/** Narrows a ModelNode (or undefined) to `shell` or `shell-corner`. */
export const isShellNode = (node: ModelNode | undefined): node is AnyShellModelNode =>
  node !== undefined && node !== null && isShellKind(node.kind);

/** Returns the supported versioned or legacy representation for a Shell node given its inner corner join. */
export function canonicalizeShellCornerNode<T extends Record<string, unknown>>(
  node: T,
  join?: 'default' | ShellCornerJoin,
): T {
  if (!isRecord(node) || !isShellKind(node.kind)) return node;
  const effectiveJoin = join === undefined ? node.join : join === 'default' ? undefined : join;
  if (effectiveJoin === 'sharp' || effectiveJoin === 'arc') {
    return {
      ...node,
      kind: SHELL_CORNER_KIND,
      version: SHELL_CORNER_VERSION,
      join: effectiveJoin,
    } as T;
  }
  const next = { ...node, kind: 'shell' } as Record<string, unknown>;
  delete next.join;
  delete next.version;
  return next as T;
}

function sharedShellCornerConstraintsProblem(node: Record<string, unknown>): string | null {
  if (!isShellKind(node.kind)) return null;
  if (Object.hasOwn(node, 'join') && node.join !== 'sharp' && node.join !== 'arc') {
    return 'A Shell inner corner must be Sharp or Round.';
  }
  if (Object.hasOwn(node, 'floorThickness') && !isPositiveFinite(node.floorThickness)) {
    return 'A separate Shell floor needs a positive finite thickness.';
  }
  if (Object.hasOwn(node, 'ceilingThickness')) {
    if (Object.hasOwn(node, 'floorThickness') && (!Array.isArray(node.open) || node.open.length)) {
      return 'A Shell with separate floor and ceiling thickness needs no open faces.';
    }
    if (!isPositiveFinite(node.ceilingThickness)) {
      return 'A separate Shell ceiling needs a positive finite thickness.';
    }
  }
  return null;
}

/** Validate a versioned `shell-corner` node (version, capability fields, join mode, and cap thicknesses). */
export function shellCornerNodeProblem(node: unknown): string | null {
  if (!isRecord(node) || node.kind !== SHELL_CORNER_KIND) {
    return 'Shell inner corner requires a shell-corner node.';
  }
  const allowedFields = shellCornerFields();
  for (const key of Object.keys(node)) {
    if (!allowedFields.has(key)) {
      return `Shell inner corner (${SHELL_CORNER_KIND}) has unknown field ${key}.`;
    }
  }
  if (!Object.hasOwn(node, 'version') || node.version === undefined) {
    return `Shell inner corner (${SHELL_CORNER_KIND}) requires version ${SHELL_CORNER_VERSION}.`;
  }
  if (typeof node.version !== 'number' || !Number.isInteger(node.version) || node.version < 1) {
    return `Shell inner corner (${SHELL_CORNER_KIND}) version must be integer ${SHELL_CORNER_VERSION}.`;
  }
  if (node.version > SHELL_CORNER_VERSION) {
    return `Shell inner corner (${SHELL_CORNER_KIND} version ${node.version}) requires a newer cad-studio (supported: version ${SHELL_CORNER_VERSION}).`;
  }
  if (node.join !== 'sharp' && node.join !== 'arc') {
    return 'A Shell inner corner must be Sharp or Round.';
  }
  return sharedShellCornerConstraintsProblem(node);
}

/** Validate either `shell` or `shell-corner` node fields during document read. */
export function shellNodeFieldsProblem(node: unknown): string | null {
  if (!isRecord(node)) return null;
  if (node.kind === SHELL_CORNER_KIND) return shellCornerNodeProblem(node);
  if (node.kind !== 'shell') return null;
  if (Object.hasOwn(node, 'version') && node.version !== undefined) {
    return `A legacy shell node must not carry version; use ${SHELL_CORNER_KIND} version ${SHELL_CORNER_VERSION}.`;
  }
  return sharedShellCornerConstraintsProblem(node);
}

function walkDocumentScopes(
  root: unknown,
  visit: (doc: Record<string, unknown>, where: string) => string | null,
): string | null {
  const stack: { raw: unknown; where: string }[] = [{ raw: root, where: '' }];
  const seen = new Set<object>();
  while (stack.length) {
    const { raw, where } = stack.pop()!;
    if (!isRecord(raw) || seen.has(raw)) continue;
    seen.add(raw);
    const problem = visit(raw, where);
    if (problem) return problem;
    if (Array.isArray(raw.instances)) {
      raw.instances.forEach((instance, i) => {
        if (isRecord(instance)) stack.push({ raw: instance.doc, where: `${where}instances[${i}].doc.` });
      });
    }
    if (isRecord(raw.pendingParts)) {
      for (const [id, pending] of Object.entries(raw.pendingParts)) {
        if (isRecord(pending)) stack.push({ raw: pending.doc, where: `${where}pendingParts[${JSON.stringify(id)}].doc.` });
      }
    }
  }
  return null;
}

/** Validate `shell` and `shell-corner` nodes across top-level, placed, and pending documents on read. */
export function shellCornerDocumentProblem(raw: unknown): string | null {
  return walkDocumentScopes(raw, doc => {
    if (!Array.isArray(doc.nodes)) return null;
    for (const node of doc.nodes) {
      const problem = shellNodeFieldsProblem(node);
      if (problem) return problem;
    }
    return null;
  });
}

/**
 * Enforce the explicit-corner save policy: never allow an unguarded `shell` node with `join`
 * to be written where older readers could silently drop `join` and rebuild Sharp as Round.
 */
export function shellCornerSaveProblem(raw: unknown): string | null {
  return walkDocumentScopes(raw, doc => {
    if (!Array.isArray(doc.nodes)) return null;
    for (const node of doc.nodes) {
      if (!isRecord(node)) continue;
      if (node.kind === SHELL_CORNER_KIND) {
        const problem = shellCornerNodeProblem(node);
        if (problem) return problem;
      } else if (node.kind === 'shell' && Object.hasOwn(node, 'join') && node.join !== undefined) {
        return `Shell with an explicit inner corner (${String(node.join)}) must be saved as ${SHELL_CORNER_KIND} (version ${SHELL_CORNER_VERSION}) so older readers cannot silently change it.`;
      }
    }
    return null;
  });
}

function upgradeNodesInDoc(
  doc: Record<string, unknown>,
  notes: string[],
  scopePrefix: string,
): Record<string, unknown> {
  if (!Array.isArray(doc.nodes)) return doc;
  let changed = false;
  const nextNodes = doc.nodes.map((node, index) => {
    if (!isRecord(node) || node.kind !== 'shell' || (node.join !== 'sharp' && node.join !== 'arc')) {
      return node;
    }
    changed = true;
    const label = typeof node.id === 'string' && node.id ? node.id : `feature ${index + 1}`;
    const mode = node.join === 'sharp' ? 'Sharp' : 'Round';
    notes.push(
      `${scopePrefix}updated Shell ${label} explicit ${mode} corner to ${SHELL_CORNER_KIND} (version ${SHELL_CORNER_VERSION})`,
    );
    return canonicalizeShellCornerNode(node);
  });

  let nextInstances = doc.instances;
  if (Array.isArray(doc.instances)) {
    let instancesChanged = false;
    const mappedInstances = doc.instances.map((instance, i) => {
      if (!isRecord(instance) || !isRecord(instance.doc)) return instance;
      const upgraded = upgradeNodesInDoc(instance.doc, notes, `${scopePrefix}instances[${i}]: `);
      if (upgraded === instance.doc) return instance;
      instancesChanged = true;
      return { ...instance, doc: upgraded };
    });
    if (instancesChanged) nextInstances = mappedInstances;
  }

  let nextPending = doc.pendingParts;
  if (isRecord(doc.pendingParts)) {
    let pendingChanged = false;
    const mappedPending: Record<string, unknown> = {};
    for (const [id, pending] of Object.entries(doc.pendingParts)) {
      if (isRecord(pending) && isRecord(pending.doc)) {
        const upgraded = upgradeNodesInDoc(pending.doc, notes, `${scopePrefix}pending ${id}: `);
        if (upgraded !== pending.doc) {
          pendingChanged = true;
          mappedPending[id] = { ...pending, doc: upgraded };
          continue;
        }
      }
      mappedPending[id] = pending;
    }
    if (pendingChanged) nextPending = mappedPending;
  }

  if (!changed && nextInstances === doc.instances && nextPending === doc.pendingParts) return doc;
  return {
    ...doc,
    ...(changed ? { nodes: nextNodes } : {}),
    ...(nextInstances !== doc.instances ? { instances: nextInstances } : {}),
    ...(nextPending !== doc.pendingParts ? { pendingParts: nextPending } : {}),
  };
}

/**
 * Upgrade pre-guard D2107 `shell` nodes that carry explicit `join` into `shell-corner` v1 while
 * leaving legacy no-join `shell` files and current `shell-corner` v1 files completely untouched.
 */
export function upgradeLegacyShellCorners(doc: StudioDoc, notes: string[]): StudioDoc {
  return upgradeNodesInDoc(doc as unknown as Record<string, unknown>, notes, '') as unknown as StudioDoc;
}
