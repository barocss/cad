import type { SketchTextShape } from '@barocss/cad-model/sketch';
import type { FontFile, FontUpload } from './fontUpload';

export const DEFAULT_SKETCH_FONT_NAME = 'ABeeZee-Regular.ttf';

let cachedFontBytes: Promise<ArrayBuffer | null> | null = null;

function defaultFontUrl(): string {
  const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
  return `${base.endsWith('/') ? base : `${base}/`}fonts/${DEFAULT_SKETCH_FONT_NAME}`;
}

function fetchDefaultFontBytes(): Promise<ArrayBuffer | null> {
  if (typeof fetch !== 'function') return Promise.resolve(null);
  if (!cachedFontBytes) {
    cachedFontBytes = fetch(defaultFontUrl())
      .then(res => (res.ok ? res.arrayBuffer() : null))
      .catch(() => null);
  }
  return cachedFontBytes;
}

/** Load the bundled default TrueType font into a FontUpload session so Sketch Text works out of the box. */
export async function loadDefaultSketchFont(
  uploader: FontUpload,
  session: object,
): Promise<SketchTextShape['font'] | null> {
  const buffer = await fetchDefaultFontBytes();
  if (!buffer) return null;
  const bytes = buffer.slice(0);
  const file: FontFile = {
    name: DEFAULT_SKETCH_FONT_NAME,
    size: bytes.byteLength,
    arrayBuffer: async () => bytes,
  };
  return uploader.load(session, file);
}
