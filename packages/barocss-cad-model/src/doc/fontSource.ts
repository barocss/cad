/** Authored source metadata. The content key names the original bytes, never an OS font lookup. */
export interface FontSource {
  readonly blob: string;
  readonly filename: string;
  readonly source?: string;
  readonly license?: string;
}
export type FontSourceMetadata = Omit<FontSource, 'blob'>;

const SOURCE_KEYS = new Set(['blob', 'filename', 'source', 'license']);
const METADATA_KEYS = new Set(['filename', 'source', 'license']);
const HASH = /^[a-f0-9]{64}$/;
export type FontSourceData = Record<string, unknown>;

export function fontSourceDataOf(value: unknown): FontSourceData | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const descriptors = Object.getOwnPropertyDescriptors(value), data: FontSourceData = Object.create(null);
    for (const key of Reflect.ownKeys(descriptors)) {
      if (typeof key !== 'string') return null;
      const descriptor = descriptors[key];
      if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) return null;
      data[key] = descriptor.value;
    }
    return data;
  } catch { return null; }
}

export function fontSourceIssue(data: FontSourceData | null, source: boolean): string | null {
  if (!data) return 'Font metadata must be a plain data record.';
  const keys = source ? SOURCE_KEYS : METADATA_KEYS;
  for (const key of Object.keys(data)) if (!keys.has(key)) return 'Font metadata has an unsupported field.';
  if (source && (typeof data.blob !== 'string' || !HASH.test(data.blob))) return 'A lowercase SHA-256 font content key is required.';
  if (typeof data.filename !== 'string' || !data.filename.trim() || data.filename.length > 256 || data.filename.includes('\0')) return 'A bounded original font filename is required.';
  if (data.source !== undefined && (typeof data.source !== 'string' || data.source.length > 4096 || data.source.includes('\0'))) return 'The font source description exceeds its text bound.';
  if (data.license !== undefined && (typeof data.license !== 'string' || data.license.length > 65536 || data.license.includes('\0'))) return 'The supplied font license exceeds its text bound.';
  return null;
}

/** Shape validation only. This does not load bytes, check a license, or inspect glyph coverage. */
export function fontSourceError(value: unknown): string | null { return fontSourceIssue(fontSourceDataOf(value), true); }
