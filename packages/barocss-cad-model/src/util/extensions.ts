// Lightweight Tier-0 extension registry for inverting plugin dependencies out of @barocss/cad-model (#4852 Phase 1).
// Zero runtime or type imports so every layer (util, doc, engine, print, app) can depend on it safely.

export const EXTENSION_KEYS = {
  aiDiff: 'plugin:ai-diff',
  convergentMesh: 'plugin:convergent-mesh',
  lattice3mf: 'plugin:lattice-3mf',
  vcarveText: 'plugin:vcarve-text',
} as const;

export type ExtensionKey = (typeof EXTENSION_KEYS)[keyof typeof EXTENSION_KEYS] | (string & {});

const registry = new Map<string, unknown>();

function assertValidKey(key: string): string {
  if (typeof key !== 'string' || key.trim().length === 0) {
    throw new RangeError('Extension key must be a non-empty string');
  }
  return key;
}

/** Register (or replace) an optional extension implementation by key. */
export function registerExtension<T>(key: ExtensionKey, implementation: T): void {
  registry.set(assertValidKey(key), implementation);
}

/** Retrieve a registered extension implementation, or undefined if not registered. */
export function getExtension<T>(key: ExtensionKey): T | undefined {
  return registry.get(assertValidKey(key)) as T | undefined;
}

/** Retrieve a registered extension implementation, throwing a clear error if missing. */
export function requireExtension<T>(key: ExtensionKey): T {
  const normalized = assertValidKey(key);
  if (!registry.has(normalized)) {
    throw new Error(`Extension "${normalized}" is not registered. Call registerExtension("${normalized}", impl) before invoking this capability.`);
  }
  return registry.get(normalized) as T;
}

/** Check whether an extension implementation is currently registered. */
export function hasExtension(key: ExtensionKey): boolean {
  return registry.has(assertValidKey(key));
}

/** Remove a registered extension implementation. Returns true if an entry was removed. */
export function unregisterExtension(key: ExtensionKey): boolean {
  return registry.delete(assertValidKey(key));
}

/** Return the sorted list of currently registered extension keys. */
export function listExtensions(): string[] {
  return [...registry.keys()].sort();
}
