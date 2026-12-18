export interface PluginManifestLike {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly capabilities?: readonly string[];
}

export type ManifestValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly errors: readonly string[] };

const PLUGIN_ID_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]{0,63}$/;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const CAPABILITY_RE = /^[a-z][a-z0-9]*(?:[.:-][a-z0-9]+)*$/;

/**
 * Checks whether a plugin identifier matches lowercase package naming rules (1–64 chars per segment).
 */
export function isValidPluginId(id: string): boolean {
  if (typeof id !== 'string' || id.length === 0 || id.length > 128) {
    return false;
  }
  return PLUGIN_ID_RE.test(id);
}

/**
 * Checks whether a version string conforms to strict Semantic Versioning 2.0.0.
 */
export function isValidSemver(version: string): boolean {
  if (typeof version !== 'string' || version.length === 0) {
    return false;
  }
  return SEMVER_RE.test(version);
}

/**
 * Validates a plugin manifest descriptor and collects all structural/format errors.
 */
export function validatePluginManifest(manifest: PluginManifestLike): ManifestValidationResult {
  const errors: string[] = [];
  if (!manifest || typeof manifest !== 'object') {
    return { ok: false, errors: ['manifest must be a non-null object'] };
  }
  if (!isValidPluginId(manifest.id)) {
    errors.push(`invalid plugin id: ${String(manifest.id)}`);
  }
  if (typeof manifest.name !== 'string' || manifest.name.trim().length === 0) {
    errors.push('name must be a non-empty string');
  }
  if (!isValidSemver(manifest.version)) {
    errors.push(`invalid semver version: ${String(manifest.version)}`);
  }
  if (manifest.capabilities !== undefined) {
    if (!Array.isArray(manifest.capabilities)) {
      errors.push('capabilities must be an array of capability identifiers');
    } else {
      const seen = new Set<string>();
      for (let i = 0; i < manifest.capabilities.length; i += 1) {
        const cap = manifest.capabilities[i];
        if (typeof cap !== 'string' || !CAPABILITY_RE.test(cap)) {
          errors.push(`invalid capability at index ${i}: ${String(cap)}`);
        } else if (seen.has(cap)) {
          errors.push(`duplicate capability: ${cap}`);
        } else {
          seen.add(cap);
        }
      }
    }
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

/**
 * Validates a plugin manifest and throws a `RangeError` summarizing any violations.
 */
export function assertValidPluginManifest(manifest: PluginManifestLike): void {
  const result = validatePluginManifest(manifest);
  if (!result.ok) {
    throw new RangeError(`Invalid plugin manifest: ${result.errors.join('; ')}`);
  }
}
