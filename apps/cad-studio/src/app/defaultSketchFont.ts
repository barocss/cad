import { patchValues } from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { SketchTextShape } from '@barocss/cad-model/sketch';
import type { Active } from './commandState';
import type { FontFile, FontUpload } from './fontUpload';
import type { ValueStore } from '../state/valueStore';

export const DEFAULT_SKETCH_FONT_NAME = 'ABeeZee-Regular.ttf';
export const DEFAULT_HUD_TEXT = 'CAD';

export type DefaultFontLoadResult =
  | { status: 'loaded'; source: SketchTextShape['font'] }
  | { status: 'superseded' | 'unavailable' };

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

/** Return the first authored font descriptor present in the document, if any. */
export function firstDocumentFont(doc: StudioDoc): SketchTextShape['font'] | null {
  for (const node of doc.nodes) {
    if (node.kind === 'text' || node.kind === 'text-relief') return node.font;
    if (node.kind === 'sketch' && node.texts?.length) return node.texts[0].font;
  }
  return null;
}

/** Load the bundled default TrueType font and distinguish superseded uploads from unavailable assets. */
export async function loadDefaultFontResult(
  uploader: FontUpload,
  session: object,
): Promise<DefaultFontLoadResult> {
  const buffer = await fetchDefaultFontBytes();
  if (!buffer) return { status: 'unavailable' };
  const bytes = buffer.slice(0);
  const file: FontFile = {
    name: DEFAULT_SKETCH_FONT_NAME,
    size: bytes.byteLength,
    arrayBuffer: async () => bytes,
  };
  try {
    const source = await uploader.load(session, file);
    return source ? { status: 'loaded', source } : { status: 'superseded' };
  } catch {
    return { status: 'unavailable' };
  }
}

/** Load the bundled default TrueType font into a FontUpload session so Sketch Text works out of the box. */
export async function loadDefaultSketchFont(
  uploader: FontUpload,
  session: object,
): Promise<SketchTextShape['font'] | null> {
  const result = await loadDefaultFontResult(uploader, session);
  return result.status === 'loaded' ? result.source : null;
}

/**
 * Sync FontUpload ownership with the active command session and auto-load the built-in default font
 * (or an already-loaded document font) whenever a command HUD opens with an empty `font` file field.
 */
export function attachCommandDefaultFont(
  activeStore: ValueStore<Active | null>,
  fontUpload: FontUpload,
  loadFont: (uploader: FontUpload, session: object) => Promise<DefaultFontLoadResult> = loadDefaultFontResult,
): () => void {
  const attempted = new WeakSet<object>();
  const sync = () => {
    const active = activeStore.get();
    fontUpload.sync(active?.ctx ?? null);
    if (!active || active.upload || attempted.has(active.ctx)) return;
    const fields = active.cmd.fields?.(active.ctx, active.values) ?? [];
    const fontField = fields.find(field => field.kind === 'file' && field.key === 'font');
    if (!fontField || fontField.kind !== 'file') return;
    if (typeof active.values.font === 'string' && active.values.font.trim()) return;
    attempted.add(active.ctx);

    const { cmd, ctx } = active;
    const docFont = firstDocumentFont(ctx.doc);
    if (docFont) {
      const serialized = JSON.stringify(docFont);
      if (fontField.filename(serialized) !== null) {
        activeStore.set(a => {
          if (!a || a.cmd !== cmd || a.ctx !== ctx || a.upload || String(a.values.font ?? '').trim()) return a;
          const values = patchValues(a.cmd, a.ctx, a.values, { font: serialized });
          return { ...a, values, upload: undefined, preview: 'busy', error: undefined };
        });
        return;
      }
    }

    activeStore.set(a => (
      a && a.cmd === cmd && a.ctx === ctx && !a.upload && !String(a.values.font ?? '').trim()
        ? { ...a, upload: 'busy', preview: 'busy', error: undefined }
        : a
    ));
    void loadFont(fontUpload, ctx).then(result => {
      if (result.status === 'superseded') return;
      if (result.status === 'loaded') {
        const serialized = JSON.stringify(result.source);
        activeStore.set(a => {
          if (!a || a.cmd !== cmd || a.ctx !== ctx || a.upload !== 'busy' || String(a.values.font ?? '').trim()) return a;
          const values = patchValues(a.cmd, a.ctx, a.values, { font: serialized });
          return { ...a, values, upload: undefined, preview: 'busy', error: undefined };
        });
        return;
      }
      activeStore.set(a => {
        if (!a || a.cmd !== cmd || a.ctx !== ctx || a.upload !== 'busy' || String(a.values.font ?? '').trim()) return a;
        return { ...a, values: { ...a.values }, upload: undefined };
      });
    });
  };

  sync();
  const unsubscribe = activeStore.subscribe(sync);
  return () => {
    unsubscribe();
    fontUpload.sync(null);
  };
}
