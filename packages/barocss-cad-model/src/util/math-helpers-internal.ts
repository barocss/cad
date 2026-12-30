/** Internal 3D math & tuple guards shared across `@barocss/cad-model`. */
export function unitVec3(v: readonly number[]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}

export function isFiniteTuple3(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x));
}

export function sameNumberArray(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

export function nearNumberArray(a: readonly number[], b: readonly number[], tolerance: number): boolean {
  return a.length === b.length
    && a.every((value, i) => Number.isFinite(value) && Math.abs(value - b[i]) <= tolerance);
}
