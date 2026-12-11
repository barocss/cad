/**
 * Cross-platform export/part filename stem sanitizer (SolidCraft #30324, zero `node:*` imports).
 *
 * Produces a portable file stem safe on macOS, Linux, and Windows by:
 *   1. Replacing path separators, Windows-forbidden punctuation, and ASCII control characters with `_`.
 *   2. Trimming leading/trailing whitespace and dots (Windows forbids trailing dots/spaces).
 *   3. Prefixing Windows reserved device stems (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`,
 *      case-insensitive, with or without a dotted suffix) with `_`.
 *   4. Truncating strictly on UTF-8 codepoint boundaries so the encoded UTF-8 byte length never exceeds
 *      `maxUtf8Bytes` (default: 120 bytes, leaving comfortable room for extensions and suffixes on 255-byte FSes).
 */

export const DEFAULT_MAX_EXPORT_STEM_BYTES = 120;

const INVALID_STEM_PUNCT_RE = /[<>:"/\\|?*]/g;
const EDGE_SPACE_OR_DOT_RE = /^[\s.]+|[\s.]+$/g;
const WINDOWS_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

function replaceControlAndForbidden(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) out += '_';
    else out += raw[i];
  }
  return out.replace(INVALID_STEM_PUNCT_RE, '_');
}

function utf8CodePointBytes(codePoint: number): number {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

function truncateUtf8CodePoints(text: string, maxBytes: number): string {
  let bytes = 0;
  let endIndex = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const width = utf8CodePointBytes(cp);
    if (bytes + width > maxBytes) break;
    bytes += width;
    endIndex += ch.length;
  }
  return text.slice(0, endIndex);
}

/**
 * Sanitize an arbitrary part or export name into a portable, cross-platform filename stem
 * bounded to `maxUtf8Bytes` UTF-8 bytes on clean codepoint boundaries.
 */
export function sanitizeExportFileStem(
  raw: string,
  maxUtf8Bytes: number = DEFAULT_MAX_EXPORT_STEM_BYTES,
): string {
  const budget = Number.isFinite(maxUtf8Bytes) && maxUtf8Bytes >= 1
    ? Math.floor(maxUtf8Bytes)
    : DEFAULT_MAX_EXPORT_STEM_BYTES;

  const fallback = budget >= 4 ? 'part' : 'p'.repeat(budget);
  let stem = replaceControlAndForbidden(String(raw ?? ''))
    .replace(EDGE_SPACE_OR_DOT_RE, '');

  if (!stem) return fallback;

  if (WINDOWS_RESERVED_DEVICE_RE.test(stem)) {
    stem = `_${stem}`;
  }

  stem = truncateUtf8CodePoints(stem, budget).replace(EDGE_SPACE_OR_DOT_RE, '');
  if (!stem) return fallback;

  if (WINDOWS_RESERVED_DEVICE_RE.test(stem)) {
    stem = truncateUtf8CodePoints(`_${stem}`, budget).replace(EDGE_SPACE_OR_DOT_RE, '');
    if (!stem) return fallback;
  }

  return stem;
}
