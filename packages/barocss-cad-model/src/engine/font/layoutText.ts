const S_BASE = 0xac00;
const L_BASE = 0x1100;
const L_COUNT = 19; // U+1100..U+1112
const V_BASE = 0x1161;
const V_COUNT = 21; // U+1161..U+1175
const T_BASE = 0x11a7;
const T_COUNT = 28; // U+11A8..U+11C2 map to TIndex 1..27
const N_COUNT = V_COUNT * T_COUNT; // 588
const S_COUNT = L_COUNT * N_COUNT; // 11172 (U+AC00..U+D7A3)

function isInvalidLayoutScalar(codePoint: number): boolean {
  return (codePoint >= 0xd800 && codePoint <= 0xdfff) || codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f);
}

/**
 * Read the next Unicode scalar for static font layout from `text` at `offset`, composing
 * canonically equivalent Hangul conjoining jamo sequences (`<L, V, [T]>` and `<LV, T>`) into
 * precomposed Hangul syllables (`U+AC00..U+D7A3`) per Unicode UAX #15 without mutating `text`.
 */
export function nextHangulLayoutScalar(
  text: string,
  offset: number,
  onInvalidScalar: () => never,
): { readonly codePoint: number; readonly nextOffset: number } {
  let codePoint = text.codePointAt(offset)!;
  if (isInvalidLayoutScalar(codePoint)) {
    onInvalidScalar();
  }
  let nextOffset = offset + (codePoint > 0xffff ? 2 : 1);

  if (codePoint >= L_BASE && codePoint < L_BASE + L_COUNT && nextOffset < text.length) {
    const vowel = text.codePointAt(nextOffset)!;
    if (vowel >= V_BASE && vowel < V_BASE + V_COUNT) {
      codePoint = S_BASE + ((codePoint - L_BASE) * V_COUNT + (vowel - V_BASE)) * T_COUNT;
      nextOffset += 1;
    }
  }

  if (
    codePoint >= S_BASE
    && codePoint < S_BASE + S_COUNT
    && (codePoint - S_BASE) % T_COUNT === 0
    && nextOffset < text.length
  ) {
    const trailing = text.codePointAt(nextOffset)!;
    if (trailing > T_BASE && trailing < T_BASE + T_COUNT) {
      codePoint += trailing - T_BASE;
      nextOffset += 1;
    }
  }

  return { codePoint, nextOffset };
}
