// Cosmetic threads in the viewport: a bolt's shank, a nut's bore, a tapped hole, and a `face-thread`
// (`mode: 'cosmetic'`) carry no helical geometry, so their threads are drawn as thin pitch-spaced rings
// along the cylindrical face (and exposed via `cosmeticThreadOverlays` for viewport HUD/callout hooks).
import type { ModelNode } from '../doc/types';
import type { DisplayMesh, Vec3 } from '../engine/mesh';
import type { FastenerSizes } from '../doc/rowTypes';
import { roundFaceAxis } from './measure';
import { featureId } from '../doc/ids';
import {
  formatThreadCallout,
  parseThreadDesignation,
  type CadPartCosmeticThread,
  type ThreadCalloutStandard,
  type ThreadHand,
  type ThreadStandardSeries,
} from '../standards/threads';

/** At most this many rings on one face (a long thread shows every few pitches). */
const MOST = 40;

/** A cosmetic thread binding: nominal diameter, pitch, optional target face name, depth span, and designation metadata. */
export interface FaceThread {
  d: number;
  pitch: number;
  radius?: number;
  /** True for internal tapped bores, false for external shafts, undefined when ambiguous without evaluated B-Rep ground truth. */
  internal?: boolean;
  /** Target cylindrical face name when bound via `face-thread` (`mode: 'cosmetic'`). */
  face?: string;
  /** Canonical standard designation (e.g. "M8x1.25-6H", "1/4-20 UNC-2B", "G1/4", "1/2-14 NPT"). */
  designation?: string;
  standard?: ThreadStandardSeries;
  toleranceClass?: string;
  hand?: ThreadHand;
  /** Effective threaded axial depth in mm (undefined = full cylindrical face length). */
  length?: number;
  startOffset?: number;
  end?: '+' | '-';
  fullLength?: boolean;
  /** Optional unit cylinder axis direction from evaluated kernel ground truth (preserves negative-axis `end` orientation). */
  axisDirection?: readonly [number, number, number];
}

/** Lightweight viewport overlay geometry & callout anchor for a single cosmetic threaded cylindrical face (#3858). */
export interface CosmeticThreadOverlay {
  readonly faceName: string;
  readonly designation: string;
  readonly callout: string;
  readonly internal: boolean;
  readonly hand: ThreadHand;
  readonly majorDiameterMM: number;
  readonly pitchMM: number;
  readonly effectiveDepthMM: number;
  readonly fullLength: boolean;
  readonly axisOrigin: Vec3;
  readonly axisDirection: Vec3;
  readonly ringRadius: number;
  /** Flattened [x0, y0, z0, x1, y1, z1, ...] line segments for GPU line rendering. */
  readonly lineSegments: readonly number[];
}

function resolveStaticDim(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** Match a mesh/projection face name against `threads` map (direct `face-thread` binding or `hole`/fastener feature ID). */
export function matchFaceThread(
  faceName: string,
  radius: number | undefined,
  threads: ReadonlyMap<string, FaceThread>,
): FaceThread | undefined {
  const baseName = faceName.split('#')[0];
  const direct = threads.get(`face:${faceName}`) ?? threads.get(`face:${baseName}`) ?? threads.get(faceName) ?? threads.get(baseName);
  if (direct) return direct;
  return [...faceName.matchAll(/\b(n\d+(?:_p\d+)?)\./g)]
    .map(m => threads.get(m[1]))
    .find(x => x && (x.radius === undefined || radius === undefined || Math.abs(x.radius - radius) < 0.01 * x.radius + 1e-3));
}

/** The threads features carry, by feature IDs (`hole.thread`, fasteners) and direct `face:<name>` keys (`face-thread` cosmetic). */
export function threadsOf(
  nodes: readonly ModelNode[],
  sizes: FastenerSizes,
  cosmeticThreads?: readonly CadPartCosmeticThread[],
): Map<string, FaceThread> {
  const out = new Map<string, FaceThread>();
  const truthByFace = new Map<string, CadPartCosmeticThread>();
  for (const ct of cosmeticThreads ?? []) {
    truthByFace.set(ct.face, ct);
    const base = ct.face.split('#')[0];
    if (base && !truthByFace.has(base)) truthByFace.set(base, ct);
  }
  nodes.forEach((n, i) => {
    if (n.suppressed) return;
    if (n.kind === 'hole' && n.thread) {
      const parsed = parseThreadDesignation(n.thread);
      const legacy = !parsed.ok ? /^M([\d.]+)[×x]([\d.]+)/i.exec(n.thread) : null;
      if (parsed.ok) {
        const s = parsed.spec;
        const id = featureId(nodes, i);
        const depth = resolveStaticDim(n.depth);
        const thread: FaceThread = {
          d: s.majorDiameterMM,
          pitch: s.pitchMM,
          radius: typeof n.radius === 'number' ? n.radius : undefined,
          internal: true,
          designation: s.designation,
          standard: s.series,
          ...(s.toleranceClass ? { toleranceClass: s.toleranceClass } : {}),
          hand: s.hand,
          ...(depth !== undefined ? { length: depth, fullLength: false } : { fullLength: true }),
        };
        out.set(id, thread);
        for (let copy = 0; copy < (n.pattern?.count ?? 1) - 1; copy++) out.set(`${id}_p${copy}`, thread);
      } else if (legacy) {
        const id = featureId(nodes, i);
        const d = Number(legacy[1]), pitch = Number(legacy[2]);
        const thread: FaceThread = {
          d,
          pitch,
          radius: typeof n.radius === 'number' ? n.radius : undefined,
          internal: true,
          designation: n.thread,
          standard: 'iso-metric',
          hand: 'right',
          fullLength: n.depth === undefined,
        };
        out.set(id, thread);
        for (let copy = 0; copy < (n.pattern?.count ?? 1) - 1; copy++) out.set(`${id}_p${copy}`, thread);
      }
    }
    if (n.kind === 'face-thread' && n.mode === 'cosmetic') {
      const truth = truthByFace.get(n.face) ?? truthByFace.get(n.face.split('#')[0]);
      if (truth) {
        const thread: FaceThread = {
          d: truth.majorDiameterMM,
          pitch: truth.pitchMM,
          internal: truth.internal,
          face: truth.face,
          designation: truth.designation,
          standard: truth.standard,
          ...(truth.toleranceClass ? { toleranceClass: truth.toleranceClass } : {}),
          hand: truth.hand,
          ...(truth.fullLength ? { fullLength: true } : { length: truth.effectiveDepthMM, fullLength: false }),
          ...(truth.startOffsetMM > 0 ? { startOffset: truth.startOffsetMM } : {}),
          end: truth.end,
          axisDirection: truth.axisDirection,
        };
        out.set(`face:${truth.face}`, thread);
        return;
      }
      const parsed = n.designation ? parseThreadDesignation(n.designation) : null;
      const spec = parsed?.ok ? parsed.spec : undefined;
      const pitch = resolveStaticDim(n.pitch) ?? spec?.pitchMM;
      const d = resolveStaticDim(n.diameter) ?? spec?.majorDiameterMM;
      if (pitch !== undefined && pitch > 0 && d !== undefined && d > 0) {
        const lenVal = resolveStaticDim(n.length);
        const startOffset = resolveStaticDim(n.startOffset) ?? 0;
        const hand: ThreadHand = n.hand ?? spec?.hand ?? 'right';
        const designation = spec?.designation ?? `M${d}x${Number.isInteger(pitch) ? `${pitch}.0` : pitch}${n.toleranceClass ? `-${n.toleranceClass}` : ''}${hand === 'left' ? ' LH' : ''}`;
        const thread: FaceThread = {
          d,
          pitch,
          ...(spec?.internalHint !== undefined ? { internal: spec.internalHint } : {}),
          face: n.face,
          designation,
          standard: spec?.series ?? 'iso-metric',
          ...(n.toleranceClass || spec?.toleranceClass ? { toleranceClass: n.toleranceClass ?? spec?.toleranceClass } : {}),
          hand,
          ...(lenVal !== undefined ? { length: lenVal, fullLength: false } : { fullLength: startOffset <= 1e-6 }),
          ...(startOffset > 0 ? { startOffset } : {}),
          end: n.end ?? '+',
        };
        out.set(`face:${n.face}`, thread);
      }
    }
    const made = 'made' in n ? n.made : undefined;
    if (made?.command === 'fastener' && made.values.kind !== 'washer') {
      const size = sizes[String(made.values.size)]; if (!size) return;
      // (A nut's bore is a hole in its sketch; a shank's circle has none.)
      for (let k = i - (made.nodes ?? 2) + 1; k <= i; k++) {
        const e = nodes[k], sk = e?.kind === 'extrude' ? nodes[e.sketch] : undefined;
        out.set(featureId(nodes, k), { d: size.d, pitch: size.pitch, radius: size.d / 2, internal: !!(sk?.kind === 'sketch' ? sk.holes?.length : sk?.kind === 'driven-sketch' ? sk.seed.holes?.length : false) });
      }
    }
  });
  return out;
}

function buildFaceRingSegments(
  t: FaceThread,
  mesh: DisplayMesh,
  faceIndex: number,
  faceRadius: number,
  n: number,
): {
  segments: number[];
  axisOrigin: Vec3;
  axisDirection: Vec3;
  ringRadius: number;
  effectiveDepthMM: number;
  internal: boolean;
  fullLength: boolean;
} | null {
  const ax = roundFaceAxis(mesh, faceIndex); if (!ax) return null;
  // Align axis direction sign to kernel `t.axisDirection` when available (or dominant-component positive convention),
  // matching `part-face-finish.ts` & `drawing/threads.ts` so `end: '+' | '-'` lands on the exact physical end.
  const alignAxisDir = (raw: Vec3, preferred?: readonly [number, number, number]): Vec3 => {
    if (preferred) {
      const pDot = raw[0] * preferred[0] + raw[1] * preferred[1] + raw[2] * preferred[2];
      if (Math.abs(pDot) > 1e-6) {
        return pDot >= 0 ? raw : [-raw[0], -raw[1], -raw[2]];
      }
    }
    const k0 = [0, 1, 2].reduce((m, k) => (Math.abs(raw[k]) > Math.abs(raw[m]) ? k : m), 0);
    return raw[k0] < 0 ? [-raw[0], -raw[1], -raw[2]] : raw;
  };
  // Its extent along the axis, and which way it faces (out: external; in: a bore).
  let lo = Infinity, hi = -Infinity, inward = 0;
  const P = mesh.positions, N = mesh.normals, d = alignAxisDir(ax.dir, t.axisDirection);
  for (let v = 0; v < mesh.faceOfVertex.length; v++) {
    if (mesh.faceOfVertex[v] !== faceIndex) continue;
    const q = [P[3 * v] - ax.point[0], P[3 * v + 1] - ax.point[1], P[3 * v + 2] - ax.point[2]];
    const s = q[0] * d[0] + q[1] * d[1] + q[2] * d[2];
    lo = Math.min(lo, s); hi = Math.max(hi, s);
    inward += (q[0] - d[0] * s) * N[3 * v] + (q[1] - d[1] * s) * N[3 * v + 1] + (q[2] - d[2] * s) * N[3 * v + 2];
  }
  const faceLen = hi - lo;
  if (!(faceLen > 1e-6)) return null;
  const startOff = Math.max(0, t.startOffset ?? 0);
  const wantLen = t.length !== undefined ? Math.min(t.length, Math.max(0, faceLen - startOff)) : Math.max(0, faceLen - startOff);
  if (!(wantLen >= t.pitch - 1e-6)) return null;
  const spanLo = (t.end ?? '+') === '+' ? hi - startOff - wantLen : lo + startOff;
  const spanHi = spanLo + wantLen;
  const r = faceRadius * (inward < 0 ? 0.985 : 1.015);
  const step = t.pitch * Math.max(1, Math.ceil(wantLen / t.pitch / MOST));
  const e: Vec3 = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  let u: Vec3 = [d[1] * e[2] - d[2] * e[1], d[2] * e[0] - d[0] * e[2], d[0] * e[1] - d[1] * e[0]];
  const ul = Math.hypot(...u); u = u.map(x => x / ul) as Vec3;
  const w: Vec3 = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
  const segments: number[] = [];
  for (let s = spanLo + step / 2; s < spanHi; s += step) {
    const at = (j: number) => {
      const a = (2 * Math.PI * j) / n;
      return [0, 1, 2].map(k => ax.point[k] + d[k] * s + (u[k] * Math.cos(a) + w[k] * Math.sin(a)) * r);
    };
    for (let j = 0; j < n; j++) segments.push(...at(j), ...at(j + 1));
  }
  const isInternal = inward < 0;
  const isFull = t.fullLength ?? (Math.abs(wantLen - faceLen) <= 1e-4 && startOff <= 1e-4);
  return {
    segments,
    axisOrigin: [ax.point[0] + d[0] * spanLo, ax.point[1] + d[1] * spanLo, ax.point[2] + d[2] * spanLo],
    axisDirection: [d[0], d[1], d[2]],
    ringRadius: r,
    effectiveDepthMM: Math.round(wantLen * 1000) / 1000,
    internal: isInternal,
    fullLength: isFull,
  };
}

/** The rings (line segments) of the threads on a body's round faces. */
export function threadLines(threads: ReadonlyMap<string, FaceThread>, mesh: DisplayMesh, n = 32): number[] {
  const out: number[] = [];
  if (!threads.size) return out;
  for (const f of mesh.faces) {
    if (f.kind !== 'curved' || !f.radius) continue;
    const t = matchFaceThread(f.name, f.radius, threads);
    if (!t) continue;
    const built = buildFaceRingSegments(t, mesh, f.index, f.radius, n);
    if (built) out.push(...built.segments);
  }
  return out;
}

/**
 * Structured lightweight viewport overlay hook (#3858): returns pitch-spaced ring line segments,
 * effective depth, and canonical callout metadata per cosmetic threaded cylindrical face without
 * modifying B-Rep faces or triangle counts.
 */
export function cosmeticThreadOverlays(
  threads: ReadonlyMap<string, FaceThread>,
  mesh: DisplayMesh,
  options: { readonly segmentsPerRing?: number; readonly calloutStandard?: ThreadCalloutStandard } = {},
): readonly CosmeticThreadOverlay[] {
  if (!threads.size) return [];
  const n = options.segmentsPerRing ?? 32;
  const byBaseFace = new Map<string, CosmeticThreadOverlay>();
  for (const f of mesh.faces) {
    if (f.kind !== 'curved' || !f.radius) continue;
    const t = matchFaceThread(f.name, f.radius, threads);
    if (!t) continue;
    const baseName = f.name.split('#')[0];
    if (byBaseFace.has(baseName)) continue;
    const built = buildFaceRingSegments(t, mesh, f.index, f.radius, n);
    if (!built) continue;
    const designation = t.designation ?? `M${t.d}x${Number.isInteger(t.pitch) ? `${t.pitch}.0` : t.pitch}`;
    const std = options.calloutStandard ?? (t.standard === 'unc' || t.standard === 'unf' || t.standard === 'npt' ? 'ANSI' : 'ISO');
    const callout = formatThreadCallout(
      {
        designation,
        effectiveDepthMM: built.effectiveDepthMM,
        fullLength: built.fullLength,
        hand: t.hand ?? 'right',
        series: t.standard,
      },
      std,
    );
    byBaseFace.set(baseName, Object.freeze({
      faceName: baseName,
      designation,
      callout,
      internal: built.internal,
      hand: t.hand ?? 'right',
      majorDiameterMM: t.d,
      pitchMM: t.pitch,
      effectiveDepthMM: built.effectiveDepthMM,
      fullLength: built.fullLength,
      axisOrigin: built.axisOrigin,
      axisDirection: built.axisDirection,
      ringRadius: built.ringRadius,
      lineSegments: Object.freeze(built.segments),
    }));
  }
  return Object.freeze([...byBaseFace.values()]);
}
