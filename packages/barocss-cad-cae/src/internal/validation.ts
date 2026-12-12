/** Internal validation helpers shared across `@barocss/cad-cae` engineering solvers. */
export function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}
