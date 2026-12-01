/** Mirror Hole creation's outer-diameter and blind-depth relations without changing native admission. */
export function countersinkHistoryProblem(diameter: string | number, countersink: string | number, depth?: string | number): string | null {
  // Empty fields already have the editor's required-number feedback.
  if (String(diameter).trim() === '' || String(countersink).trim() === '') return null;
  const hole = Number(diameter), outer = Number(countersink);
  if (!(Number.isFinite(hole) && Number.isFinite(outer) && outer > hole)) {
    return `Countersink Ø must be greater than Diameter${Number.isFinite(hole) ? ` (${hole} mm)` : ''}. Increase Countersink Ø or reduce Diameter.`;
  }
  if (depth !== undefined && String(depth).trim() !== '') {
    const blindDepth = Number(depth), coneDepth = (outer - hole) / 2;
    if (!Number.isFinite(blindDepth) || !(blindDepth > coneDepth)) {
      return `Depth must be greater than the 90° countersink depth (${+coneDepth.toFixed(3)} mm). Increase Depth or reduce Countersink Ø.`;
    }
  }
  return null;
}
