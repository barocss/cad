/**
 * Format numeric HUD field values for display, stripping IEEE-754 representation drift
 * (e.g. `-38.400000000000006` -> `-38.4`, `-0` -> `0`) while leaving raw string drafts untouched.
 */
export function formatHudNumberValue(value: number | string | undefined): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (!Number.isFinite(value)) return '';
  const cleaned = Number(value.toPrecision(12));
  return String(Object.is(cleaned, -0) ? 0 : cleaned);
}
