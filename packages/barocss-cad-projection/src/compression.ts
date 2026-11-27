const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
/** CRC-32 (ISO-HDLC, as ZIP and PNG use) of the bytes. */
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A part a Blob is made of, read off the Blob constructor itself (PKG-g2: the same under the DOM's lib and Node's). */
type BlobPiece = NonNullable<ConstructorParameters<typeof Blob>[0]> extends Iterable<infer P> ? P : never;
export async function compress(raw: Uint8Array, format: 'deflate' | 'deflate-raw'): Promise<Uint8Array> {
  const stream = new Blob([raw as unknown as BlobPiece]).stream().pipeThrough(new CompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
/** zlib deflate (a 2-byte header and an Adler-32 trailer around the raw stream), as PNG's IDAT holds. */
export const deflateZlib = (raw: Uint8Array): Promise<Uint8Array> => compress(raw, 'deflate');
