export type SaveFileOutcome = 'saved' | 'cancelled' | 'unconfirmed';

export interface SaveFilePickerAcceptType {
  description?: string;
  accept: Record<string, string[]>;
}

export interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: SaveFilePickerAcceptType[];
  excludeAcceptAllOption?: boolean;
}

export interface SaveFileWritable {
  write(data: BufferSource | Blob | string): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

export interface SaveFileHandle {
  createWritable(): Promise<SaveFileWritable>;
}

type SavePickerWindow = {
  showSaveFilePicker?(options?: SaveFilePickerOptions): Promise<SaveFileHandle>;
};

export function downloadBytes(bytes: Uint8Array, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizeSuggestedName(name: string): string {
  const cleaned = [...name].map(ch => (ch.charCodeAt(0) < 0x20 || '\\/:*?"<>|'.includes(ch) ? '_' : ch)).join('').trim();
  return cleaned && cleaned !== '.bcad' ? cleaned : 'part.bcad';
}

/**
 * Save bytes using the native File System Access save dialog when available, returning:
 * - `'saved'` only after `writable.close()` succeeds
 * - `'cancelled'` when the user dismisses the native save dialog (`AbortError`)
 * - `'unconfirmed'` when falling back to `<a download>` (unsupported browser or missing/blocked user activation)
 */
export async function saveBytes(
  bytes: Uint8Array,
  name: string,
  type: string,
  pickerOptions?: SaveFilePickerOptions,
): Promise<SaveFileOutcome> {
  const picker = typeof window !== 'undefined'
    ? (window as unknown as SavePickerWindow).showSaveFilePicker
    : undefined;
  if (typeof picker !== 'function') {
    downloadBytes(bytes, name, type);
    return 'unconfirmed';
  }

  const options: SaveFilePickerOptions = pickerOptions ?? {
    suggestedName: sanitizeSuggestedName(name),
    ...(name.toLowerCase().endsWith('.bcad')
      ? {
          types: [
            {
              description: 'BaroCSS CAD Model',
              accept: { [type]: ['.bcad'] },
            },
          ],
        }
      : {}),
  };

  let handle: SaveFileHandle;
  try {
    handle = await picker(options);
  } catch (error) {
    const errorName = (error as { name?: string } | null)?.name;
    if (errorName === 'AbortError') return 'cancelled';
    if (errorName === 'SecurityError' || errorName === 'NotAllowedError') {
      downloadBytes(bytes, name, type);
      return 'unconfirmed';
    }
    throw error;
  }

  const writable = await handle.createWritable();
  const payload = bytes.buffer instanceof ArrayBuffer
    ? (bytes as Uint8Array<ArrayBuffer>)
    : new Uint8Array(bytes);
  let closed = false;
  try {
    await writable.write(payload);
    await writable.close();
    closed = true;
    return 'saved';
  } catch (error) {
    if (!closed) await writable.abort?.().catch(() => {});
    throw error;
  }
}

export { meshToStl } from '@barocss/cad-model/engine/stl';
// (O8: a body whose lumps touch, one STL per lump.)
export { lumpStls } from '@barocss/cad-model/engine/stl';
