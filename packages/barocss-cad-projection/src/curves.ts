import type { ProjectedCurve } from '@barocss/cad';
/** Sample kernel curves at the existing Agent display resolution (64 steps per turn). */
export function validateCurve(c: ProjectedCurve): void {
  const values = c.kind === 'line' ? [...c.a, ...c.b] : c.kind === 'polyline' ? c.points.flat() : [...c.center, ...c.u, ...c.v, c.t0, c.t1];
  if (!values.every(n => Number.isFinite(n) && Math.abs(n) <= 1e12)) throw new Error('Curve coordinates and angles must be finite and within the supported magnitude (1e12).');
  if (c.kind === 'arc' && Math.abs(c.t1 - c.t0) > Math.PI * 10000) throw new Error('Arc sweep exceeds the supported render limit.');
}
/** Evaluate a 2D projected elliptical/circular arc at parameter `t`. */
export function arcPointAt(c: Extract<ProjectedCurve, { kind: 'arc' }>, t: number): [number, number] {
  validateCurve(c);
  if (!Number.isFinite(t)) {
    throw new RangeError(`Arc parameter t must be finite (received ${String(t)})`);
  }
  return [
    c.center[0] + c.u[0] * Math.cos(t) + c.v[0] * Math.sin(t),
    c.center[1] + c.u[1] * Math.cos(t) + c.v[1] * Math.sin(t),
  ];
}

export function curvePoints(c: ProjectedCurve): [number, number][] {
  validateCurve(c);
  if (c.kind === 'line') return [[c.a[0], c.a[1]], [c.b[0], c.b[1]]];
  if (c.kind === 'polyline') return c.points.map(p => [p[0], p[1]]);
  const n = Math.max(4, Math.ceil(Math.abs(c.t1 - c.t0) / (Math.PI / 32))), out: [number, number][] = [];
  for (let k = 0; k <= n; k++) { const t = c.t0 + (c.t1 - c.t0) * k / n; out.push([c.center[0] + c.u[0] * Math.cos(t) + c.v[0] * Math.sin(t), c.center[1] + c.u[1] * Math.cos(t) + c.v[1] * Math.sin(t)]); }
  return out;
}
