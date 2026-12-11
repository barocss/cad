// Centre marks and centrelines: a cross on every whole circle (a hole, a boss) that shows round in the
// view, and a line along the axis of every whole circle seen edge-on (a hole from the side), each
// reaching a little past the feature. Circles are grouped by their axis, so a hole's two rims give one
// mark; arcs that are not a whole turn together (a fillet's corner) get none.
import type { BrepProjection } from '@barocss/cad';
import type { Mark } from './sheet';
import { toSheet, type ViewPlacement } from './views';
import type { XY } from './types';
import { r6Signed as r6 } from '../util/round';

/** How far past the feature a centre mark or centreline reaches (sheet mm). */
const PAST = 2.5;

interface CentreGeometry {
  edges: BrepProjection['edges'];
  len: number;
  crosses: readonly { at: XY; r: number }[];
  axes: readonly { dir: XY; n: XY; off: number; lo: number; hi: number }[];
}
const centreCache = new WeakMap<BrepProjection, CentreGeometry>();

function centreGeometry(pr: BrepProjection): CentreGeometry {
  const cached = centreCache.get(pr);
  if (cached && cached.edges === pr.edges && cached.len === pr.edges.length) return cached;
  const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const P = (p: readonly number[]): XY => [dot(p, pr.right), dot(p, pr.up)];
  // Whole circles: the arcs of one circle (centre, radius, plane) together a full turn.
  const turns = new Map<string, { center: readonly number[]; radius: number; normal: readonly number[]; sweep: number }>();
  for (const e of pr.edges) {
    const c = e.circle; if (!c) continue;
    const n = c.normal[0] < 0 || (c.normal[0] === 0 && (c.normal[1] < 0 || (c.normal[1] === 0 && c.normal[2] < 0))) ? c.normal.map(x => -x) : [...c.normal];
    const key = `${r6(c.center[0])},${r6(c.center[1])},${r6(c.center[2])},${r6(c.radius)},${r6(n[0])},${r6(n[1])},${r6(n[2])}`;
    const t = turns.get(key) ?? { center: c.center, radius: c.radius, normal: n, sweep: 0 };
    t.sweep += c.sweep; turns.set(key, t);
  }
  const whole: { center: readonly number[]; radius: number; normal: readonly number[]; sweep: number }[] = [];
  for (const t of turns.values()) if (t.sweep >= 2 * Math.PI - 1e-6) whole.push(t);
  const crossesMap = new Map<string, { at: XY; r: number }>();
  for (const t of whole) {
    if (Math.abs(dot(t.normal, pr.toward)) < 1 - 1e-6) continue;
    const at = P(t.center), key = `${r6(at[0])},${r6(at[1])}`, have = crossesMap.get(key);
    if (!have || have.r < t.radius) crossesMap.set(key, { at, r: t.radius });
  }
  const axesMap = new Map<string, { dir: XY; n: XY; off: number; lo: number; hi: number }>();
  for (const t of whole) {
    if (Math.abs(dot(t.normal, pr.toward)) > 1e-6) continue;
    let d = P(t.normal); const l = Math.hypot(d[0], d[1]); if (l < 1e-9) continue;
    d = [d[0] / l, d[1] / l]; if (d[0] < -1e-9 || (Math.abs(d[0]) <= 1e-9 && d[1] < 0)) d = [-d[0], -d[1]];
    const c = P(t.center), off = c[0] * -d[1] + c[1] * d[0], along = c[0] * d[0] + c[1] * d[1];
    const key = `${r6(d[0])},${r6(d[1])},${r6(off)}`, a = axesMap.get(key);
    if (a) { a.lo = Math.min(a.lo, along); a.hi = Math.max(a.hi, along); } else axesMap.set(key, { dir: d, n: [-d[1], d[0]], off, lo: along, hi: along });
  }
  const geom: CentreGeometry = {
    edges: pr.edges,
    len: pr.edges.length,
    crosses: [...crossesMap.values()],
    axes: [...axesMap.values()].filter(a => a.hi - a.lo >= 1e-9),
  };
  centreCache.set(pr, geom);
  return geom;
}

export function centreMarks(v: ViewPlacement, pr: BrepProjection): Mark[] {
  const { crosses, axes } = centreGeometry(pr);
  const marks: Mark[] = [];
  // Seen round: one cross per centre, as wide as its largest circle.
  for (let i = 0; i < crosses.length; i++) {
    const { at, r } = crosses[i];
    const c = toSheet(v, at), R = r * v.scale + PAST;
    marks.push({ kind: 'line', a: [c[0] - R, c[1]], b: [c[0] + R, c[1]], pen: 'center' }, { kind: 'line', a: [c[0], c[1] - R], b: [c[0], c[1] + R], pen: 'center' });
  }
  // Seen edge-on: one centreline per axis, spanning its circles' centres.
  const k = PAST / v.scale;
  for (let i = 0; i < axes.length; i++) {
    const { dir, n, off, lo, hi } = axes[i];
    const s0 = lo - k, s1 = hi + k;
    marks.push({
      kind: 'line',
      a: toSheet(v, [n[0] * off + dir[0] * s0, n[1] * off + dir[1] * s0]),
      b: toSheet(v, [n[0] * off + dir[0] * s1, n[1] * off + dir[1] * s1]),
      pen: 'center',
    });
  }
  return marks;
}
