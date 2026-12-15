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

/** Supported built-in MIT vector fonts shipped with `@barocss/cad-model` (zero TTF upload required). */
export const BUILTIN_FONT_IDS = ['cad-sans-single'] as const;
export type BuiltinFontId = (typeof BUILTIN_FONT_IDS)[number];

/** Text rendering/geometry styles supported on `text` and `text-relief` features. */
export const TEXT_STYLES = ['outline', 'single-line', 'skeleton'] as const;
export type TextStyle = (typeof TEXT_STYLES)[number];

/** Authored built-in vector font descriptor (serializable JSON, zero binary blob dependency). */
export interface BuiltinFontSource {
  readonly builtin: BuiltinFontId;
  readonly filename?: string;
  readonly source?: string;
  readonly license?: string;
}

/** Either an uploaded TrueType font (`FontSource`) or a built-in MIT vector font (`BuiltinFontSource`). */
export type TextFontSource = FontSource | BuiltinFontSource;

const BUILTIN_SOURCE_KEYS = new Set(['builtin', 'filename', 'source', 'license']);
const BUILTIN_ID_SET = new Set<string>(BUILTIN_FONT_IDS);

/** Returns a frozen `BuiltinFontSource` descriptor for the named built-in MIT vector font. */
export function builtinFontSource(id: BuiltinFontId = 'cad-sans-single'): BuiltinFontSource {
  if (!BUILTIN_ID_SET.has(id)) {
    throw new RangeError(`Unknown built-in vector font "${String(id)}".`);
  }
  return Object.freeze({
    builtin: id,
    filename: `${id}.vec`,
    source: 'BaroCSS CAD built-in engineering vector font',
    license: 'MIT',
  });
}

/** Type guard distinguishing a built-in vector font descriptor from an uploaded TrueType `FontSource`. */
export function isBuiltinFontSource(value: unknown): value is BuiltinFontSource {
  const data = fontSourceDataOf(value);
  return data !== null && typeof data.builtin === 'string' && BUILTIN_ID_SET.has(data.builtin);
}

/** Shape validation for built-in vector font descriptors. */
export function builtinFontSourceError(value: unknown): string | null {
  const data = fontSourceDataOf(value);
  if (!data) return 'Built-in font descriptor must be a plain data record.';
  for (const key of Object.keys(data)) {
    if (!BUILTIN_SOURCE_KEYS.has(key)) return 'Built-in font descriptor has an unsupported field.';
  }
  if (typeof data.builtin !== 'string' || !BUILTIN_ID_SET.has(data.builtin)) {
    return `Built-in font must be one of: ${BUILTIN_FONT_IDS.join(', ')}.`;
  }
  if (data.filename !== undefined && (typeof data.filename !== 'string' || !data.filename.trim() || data.filename.length > 256 || data.filename.includes('\0'))) {
    return 'A bounded built-in font filename is required when provided.';
  }
  if (data.source !== undefined && (typeof data.source !== 'string' || data.source.length > 4096 || data.source.includes('\0'))) {
    return 'The font source description exceeds its text bound.';
  }
  if (data.license !== undefined && (typeof data.license !== 'string' || data.license.length > 65536 || data.license.includes('\0'))) {
    return 'The supplied font license exceeds its text bound.';
  }
  return null;
}

/** Accepts either an uploaded TrueType `FontSource` or a built-in `BuiltinFontSource`. */
export function textFontSourceError(value: unknown): string | null {
  const data = fontSourceDataOf(value);
  if (!data) return 'Font metadata must be a plain data record.';
  if ('builtin' in data) return builtinFontSourceError(value);
  return fontSourceIssue(data, true);
}
