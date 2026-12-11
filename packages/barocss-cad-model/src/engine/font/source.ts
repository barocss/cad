import { BarocssError } from '@barocss/cad/api';
import { fontSourceDataOf as dataOf, fontSourceError, fontSourceIssue as issue, type FontSource, type FontSourceData as Data, type FontSourceMetadata } from '../../doc/fontSource';
import { getBlob, putBlob, type BlobArray } from '../blobs';
import { readTrueTypeFont, type TrueTypeFont } from './trueType';

export { fontSourceError, type FontSource, type FontSourceMetadata };
export type FontSourceErrorCode = 'FONT_SOURCE_INPUT' | 'FONT_SOURCE_MISSING' | 'FONT_SOURCE_CONFLICT';
export type FontSourceError = BarocssError & { readonly code: FontSourceErrorCode };

function fail(code: FontSourceErrorCode, message: string): never {
  throw new BarocssError(code, message, undefined, { source: 'font-source' });
}
export function isFontSourceError(error: unknown): error is FontSourceError {
  return error instanceof BarocssError && error.details?.source === 'font-source';
}
function metadataOf(data: Data): FontSourceMetadata {
  return { filename: data.filename as string, ...(data.source === undefined ? {} : { source: data.source as string }), ...(data.license === undefined ? {} : { license: data.license as string }) };
}
function byteView(array: BlobArray): Uint8Array | null {
  try { return new Uint8Array(array.buffer, array.byteOffset, array.byteLength); }
  catch { return null; }
}
function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Validates and copies before the first await. Original metadata is preserved without normalization. */
export async function fontFromBytes(bytes: Uint8Array, metadata: FontSourceMetadata): Promise<FontSource> {
  const data = dataOf(metadata), error = issue(data, false);
  if (error) fail('FONT_SOURCE_INPUT', error);
  const authored = metadataOf(data!), own = readTrueTypeFont(bytes).copyBytes();
  const blob = await putBlob(own), stored = getBlob(blob), actual = stored ? byteView(stored) : null;
  if (!actual || !equalBytes(own, actual)) {
    fail('FONT_SOURCE_CONFLICT', 'The stored font content does not match the imported bytes.');
  }
  return Object.freeze({ blob, ...authored });
}

/** The store may retain another array class for identical bytes; the font reader always takes a byte view. */
export function readFontSource(source: FontSource): TrueTypeFont {
  const data = dataOf(source), error = issue(data, true);
  if (error) fail('FONT_SOURCE_INPUT', error);
  const stored = getBlob(data!.blob as string);
  if (!stored) fail('FONT_SOURCE_MISSING', 'The original font bytes are not loaded.');
  const bytes = byteView(stored);
  if (!bytes) fail('FONT_SOURCE_INPUT', 'The stored font bytes are not readable.');
  return readTrueTypeFont(bytes);
}
