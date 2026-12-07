/**
 * Pure width-fitting math for the top toolbar's variable-width ToolsTray.
 * Extracted into its own module so unit tests can verify responsive folding
 * without pulling in Vite-only `import.meta.glob` modules from TemplatePicker.
 */
export function computeVariableWidthFit(
  widths: readonly number[],
  availableRoom: number,
  gap: number,
  overflowTriggerWidth: number,
): number {
  const count = widths.length;
  if (count === 0) return 0;
  let totalAll = 0;
  for (let i = 0; i < count; i++) {
    totalAll += widths[i] + (i > 0 ? gap : 0);
  }
  if (totalAll <= availableRoom + 0.5) return count;

  let used = 0;
  let fit = 0;
  for (let i = 0; i < count; i++) {
    const nextUsed = used + (i > 0 ? gap : 0) + widths[i];
    const withOverflow = nextUsed + gap + overflowTriggerWidth;
    if (withOverflow <= availableRoom + 0.5) {
      used = nextUsed;
      fit = i + 1;
    } else {
      break;
    }
  }
  return fit;
}
