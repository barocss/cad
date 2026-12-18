// Pure Tier-0 cosmetic thread helpers and structural types extracted from `app/threads.ts` (#4852 Phase 0).
import type { Vec3 } from '../doc/refTypes';

type ThreadStandardSeries = 'iso-metric' | 'unc' | 'unf' | 'bspp' | 'bspt' | 'npt';
type ThreadHand = 'right' | 'left';

/** At most this many rings on one face (a long thread shows every few pitches). */
export const MAX_COSMETIC_THREAD_RINGS = 40;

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

export function resolveStaticDim(v: unknown): number | undefined {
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

/** Align axis direction sign to preferred ground-truth direction when available, else dominant-component positive convention. */
export function alignThreadAxisDir(raw: Vec3, preferred?: readonly [number, number, number]): Vec3 {
  if (preferred) {
    const pDot = raw[0] * preferred[0] + raw[1] * preferred[1] + raw[2] * preferred[2];
    if (Math.abs(pDot) > 1e-6) {
      return pDot >= 0 ? raw : [-raw[0], -raw[1], -raw[2]];
    }
  }
  const k0 = [0, 1, 2].reduce((m, k) => (Math.abs(raw[k]) > Math.abs(raw[m]) ? k : m), 0);
  return raw[k0] < 0 ? [-raw[0], -raw[1], -raw[2]] : raw;
}
