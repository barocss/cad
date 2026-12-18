// Cosmetic threads on the drawing, as ISO 6410 draws them: an external thread's root (minor diameter) as
// thin lines along it and, seen end on, a thin three-quarter circle; an internal thread's crest (major
// diameter) the same way round its tap drill — hidden lines along a bore seen from the side, clipped to
// effective thread depth with a thin termination line when partial, plus ISO/ANSI callout annotations (#3858).
import type { BrepProjection } from '@barocss/cad';
import type { FaceThread } from '../util/threads';
import type { Mark } from './sheet';
import { toSheet, type ViewPlacement } from './views';
import type { XY } from './types';
import { r6Signed as r6 } from '../util/round';
import { formatThreadCallout, type ThreadCalloutStandard } from '../standards/threads';

/** ISO 68-1: the minor diameter of an external thread, d − 1.226869 P. */
export const minorDiameter = (d: number, pitch: number) => Math.round((d - 1.226869 * pitch) * 1000) / 1000;

export interface DrawingThreadCallout {
  readonly text: string;
  readonly designation: string;
  readonly effectiveDepthMM: number;
  readonly fullLength: boolean;
  readonly internal: boolean;
  readonly anchor: XY;
  readonly viewKind: 'end' | 'side';
}

interface ProjectedThreadAxis {
  readonly t: FaceThread;
  readonly dir: readonly number[];
  readonly centres: (readonly number[])[];
  readonly radius: number;
  visible: boolean;
}

function matchProjectedEdgeThread(
  edgeName: string,
  circleRadius: number,
  threads: ReadonlyMap<string, FaceThread>,
): FaceThread | undefined {
  // Edges are typically named `<faceA>|<faceB>` (or `<faceA>#1|<faceB>`). Check direct face bindings first.
  for (const part of edgeName.split('|')) {
    const trimmed = part.trim();
    const base = trimmed.split('#')[0];
    const direct = threads.get(`face:${trimmed}`) ?? threads.get(`face:${base}`) ?? threads.get(trimmed) ?? threads.get(base);
    if (direct) return direct;
  }
  return [...edgeName.matchAll(/\b(n\d+(?:_p\d+)?)\.side/g)]
    .map(m => threads.get(m[1]))
    .find(x => x && (x.radius === undefined || Math.abs(x.radius - circleRadius) < 0.01 * x.radius + 1e-3));
}

function canonicalAxisDirection(
  raw: readonly number[],
  preferred?: readonly [number, number, number],
): readonly number[] {
  const l = Math.hypot(raw[0], raw[1], raw[2]);
  const u = l > 1e-12 ? [raw[0] / l, raw[1] / l, raw[2] / l] : [0, 0, 1];
  if (preferred) {
    const pDot = u[0] * preferred[0] + u[1] * preferred[1] + u[2] * preferred[2];
    if (Math.abs(pDot) > 1e-6) {
      return pDot >= 0 ? u : [-u[0], -u[1], -u[2]];
    }
  }
  // Match kernel `part-face-finish.ts` dominant-component positive sign convention.
  const k0 = [0, 1, 2].reduce((m, k) => (Math.abs(u[k]) > Math.abs(u[m]) ? k : m), 0);
  return u[k0] < 0 ? [-u[0], -u[1], -u[2]] : u;
}

function collectThreadAxes(
  pr: BrepProjection,
  threads: ReadonlyMap<string, FaceThread>,
): Map<string, ProjectedThreadAxis> {
  const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const axes = new Map<string, ProjectedThreadAxis>();
  for (const e of pr.edges) {
    const c = e.circle; if (!c) continue;
    const t = matchProjectedEdgeThread(e.name, c.radius, threads);
    if (!t) continue;
    // Key uses sign-invariant axis direction so both end circles of a cylinder merge into one axis.
    const nKey = c.normal[0] < 0 || (c.normal[0] === 0 && (c.normal[1] < 0 || (c.normal[1] === 0 && c.normal[2] < 0)))
      ? c.normal.map(x => -x)
      : [...c.normal];
    const dir = canonicalAxisDirection(c.normal, t.axisDirection);
    const s = dot(c.center, nKey), foot = c.center.map((x, k) => x - nKey[k] * s);
    const key = [...nKey, ...foot, c.radius].map(r6).join(',');
    const a = axes.get(key) ?? { t, dir, centres: [], radius: c.radius, visible: false };
    a.centres.push(c.center);
    a.visible ||= e.pieces.some(p => p.visible);
    axes.set(key, a);
  }
  return axes;
}

function computeAxisThreadSpan(
  t: FaceThread,
  centres: readonly (readonly number[])[],
  dir: readonly number[],
): { lo: number; hi: number; spanStart: number; spanEnd: number; faceLen: number; partial: boolean } | null {
  const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const along = centres.map(c => dot(c, dir));
  const lo = Math.min(...along), hi = Math.max(...along);
  const faceLen = hi - lo;
  if (faceLen < 1e-9) return null;
  const startOff = Math.max(0, t.startOffset ?? 0);
  const avail = Math.max(0, faceLen - startOff);
  const eff = t.length !== undefined ? Math.min(t.length, avail) : avail;
  if (eff < 1e-9) return null;
  const spanStart = (t.end ?? '+') === '+' ? hi - startOff - eff : lo + startOff;
  const spanEnd = spanStart + eff;
  const partial = eff < faceLen - 1e-4;
  return { lo, hi, spanStart, spanEnd, faceLen, partial };
}

function resolveThreadInternal(t: FaceThread, circleRadius: number): boolean {
  if (t.internal !== undefined) return t.internal;
  // When neither evaluated B-Rep ground truth nor a tolerance-class suffix resolved thread side,
  // an internal tapped bore's tap-drill radius sits strictly below the nominal major radius (d/2),
  // whereas an external shaft matches the nominal major radius.
  return circleRadius < t.d / 2 - 1e-3;
}

export function threadMarks(v: ViewPlacement, pr: BrepProjection, threads: ReadonlyMap<string, FaceThread>, showHidden: boolean): Mark[] {
  if (!threads.size) return [];
  const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const P = (p: readonly number[]): XY => [dot(p, pr.right), dot(p, pr.up)];
  const axes = collectThreadAxes(pr, threads);
  const marks: Mark[] = [];
  for (const { t, dir, centres, radius, visible } of axes.values()) {
    const isInternal = resolveThreadInternal(t, radius);
    // The thread's line: the root of an external thread, the crest round a bore.
    const r = isInternal ? t.d / 2 : Math.min(radius, minorDiameter(t.d, t.pitch) / 2);
    const end = Math.abs(dot(dir, pr.toward));
    if (end > 1 - 1e-6) {
      // Seen end on: ISO 6410 three-quarters of a circle, open at the upper right.
      if (!visible && !showHidden) continue;
      const c = toSheet(v, P(centres[0])), R = r * v.scale;
      marks.push({ kind: 'arc', center: c, u: [R, 0], v: [0, R], t0: 0, t1: 1.5 * Math.PI, pen: visible ? 'thin' : 'hidden' });
      continue;
    }
    if (end > 1e-6) continue; // (an oblique view: none)
    const span = computeAxisThreadSpan(t, centres, dir);
    if (!span) continue;
    const pen = isInternal || !visible ? 'hidden' : 'thin';
    if (pen === 'hidden' && !showHidden) continue;
    const along = centres.map(c => dot(c, dir));
    const base = centres[along.indexOf(span.lo)];
    const d2 = P(dir), l = Math.hypot(d2[0], d2[1]);
    if (l < 1e-12) continue;
    const u: XY = [d2[0] / l, d2[1] / l], across: XY = [-u[1], u[0]], b = P(base);
    const s0 = span.spanStart - span.lo;
    const s1 = span.spanEnd - span.lo;
    const at = (s: number, off: number): XY => [b[0] + u[0] * s + across[0] * off, b[1] + u[1] * s + across[1] * off];
    for (const side of [-1, 1]) {
      marks.push({ kind: 'line', a: toSheet(v, at(s0, side * r)), b: toSheet(v, at(s1, side * r)), pen });
    }
    // ISO 6410 thread limit line across the minor/major diameter when the thread stops short of an end.
    if (span.partial) {
      const limitS = (t.end ?? '+') === '+' ? s0 : s1;
      const limitRadius = Math.max(radius, r);
      marks.push({
        kind: 'line',
        a: toSheet(v, at(limitS, -limitRadius)),
        b: toSheet(v, at(limitS, limitRadius)),
        pen,
      });
    }
  }
  return marks;
}

/**
 * Generates ISO or ANSI thread/hole callout annotations for projected cosmetic threads (#3858).
 * Guarantees the same canonical designation and effective depth as STEP AP242 thread PMI.
 */
export function threadCallouts(
  v: ViewPlacement,
  pr: BrepProjection,
  threads: ReadonlyMap<string, FaceThread>,
  standard: ThreadCalloutStandard = 'ISO',
): DrawingThreadCallout[] {
  if (!threads.size) return [];
  const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const P = (p: readonly number[]): XY => [dot(p, pr.right), dot(p, pr.up)];
  const axes = collectThreadAxes(pr, threads);
  const out: DrawingThreadCallout[] = [];
  for (const { t, dir, centres, radius } of axes.values()) {
    const isInternal = resolveThreadInternal(t, radius);
    const end = Math.abs(dot(dir, pr.toward));
    const viewKind = end > 1 - 1e-6 ? 'end' : end <= 1e-6 ? 'side' : null;
    if (!viewKind) continue;
    const span = computeAxisThreadSpan(t, centres, dir);
    const effectiveDepthMM = span
      ? Math.round((span.spanEnd - span.spanStart) * 1000) / 1000
      : (t.length ?? 0);
    const fullLength = t.fullLength ?? (span ? !span.partial : true);
    const designation = t.designation ?? `M${t.d}x${Number.isInteger(t.pitch) ? `${t.pitch}.0` : t.pitch}`;
    const text = formatThreadCallout(
      {
        designation,
        effectiveDepthMM: effectiveDepthMM > 0 ? effectiveDepthMM : undefined,
        fullLength,
        hand: t.hand ?? 'right',
        series: t.standard,
      },
      standard,
    );
    const anchor = toSheet(v, P(centres[0]));
    out.push(Object.freeze({
      text,
      designation,
      effectiveDepthMM,
      fullLength,
      internal: isInternal,
      anchor,
      viewKind,
    }));
  }
  return out;
}
