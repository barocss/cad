// Splits verbose parenthetical field labels (e.g. `Bore Ø (0: none)`, `Length (0: whole face)`,
// `Links (a chain)`) into a concise visible label plus structured zero-meaning or info hint,
// while allowing inputs to keep their canonical `aria-label` for existing test stability.

export interface ParsedFieldLabel {
  /** Concise visible label rendered in the inspector row. */
  displayLabel: string;
  /** Present when the label documents a magic-zero meaning like `(0: none)`. */
  zeroMeaning?: string;
  /** Short non-unit parenthetical note like `copied` or `a chain`. */
  hint?: string;
}

const UNIT_ONLY = /^(?:mm|cm|m|in|deg|°|%|N|N·mm|g|kg|Hz|s|ms)$/i;

export function splitFieldLabel(raw: string): ParsedFieldLabel {
  const zeroMatch = /^(.*?)\s*\(0:\s*([^)]+)\)\s*$/.exec(raw);
  if (zeroMatch && zeroMatch[1].trim()) {
    return {
      displayLabel: zeroMatch[1].trim(),
      zeroMeaning: zeroMatch[2].trim(),
    };
  }
  const parenMatch = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(raw);
  if (parenMatch && parenMatch[1].trim()) {
    const inside = parenMatch[2].trim();
    if (!UNIT_ONLY.test(inside)) {
      return {
        displayLabel: parenMatch[1].trim(),
        hint: inside,
      };
    }
  }
  return { displayLabel: raw };
}
