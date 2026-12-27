// Shared ISO 68-1 thread profile geometry and request types used by both the helical and faceted builders.
import { kernelRefusal } from '../core/barocss-error.js';

export interface ThreadSolidRequest {
  readonly id?: string;
  /** Nominal (major) diameter and pitch, mm. */
  readonly diameter: number; readonly pitch: number;
  /** The axis (parallel to Z) through [x, y]; `seat` the Z where a head or nut stands (default 0). */
  readonly center?: readonly [number, number]; readonly seat?: number;
  /** A rod or a bolt's shank: its length below the seat. */
  readonly length?: number;
  /** A hex head above the seat (bolt), or a hex nut above the seat with the thread through it (internal). */
  readonly hex?: { readonly across: number; readonly height: number; readonly internal?: boolean };
  /**
   * Radial flank clearance in mm (`>= 0`, below `pitch / 4`).
   * Shifts internal (nut / tapped hole) thread flanks outward by `+clearance` and external
   * (rod / bolt / shaft) thread flanks inward by `-clearance` so 3D-printed mating threads clear cleanly.
   * Default `0.04` for an internal nut, `0` for an external rod or bolt (0 is bit-identical to nominal ISO 68-1).
   */
  readonly clearance?: number;
  /** Internal tap-cutter polarity (used by tapped-hole builders to push clearance outward on a headless rod). */
  readonly internal?: boolean;
  /** Steps round a turn (a multiple of 12, default 48) and along a pitch (default 12). */
  readonly around?: number; readonly along?: number;
  /**
   * How the thread is built: `helical` (the default) as half-turn B-spline faces between helices, named
   * `${id}.thread#k`, `.end`, `.seat`, `.head`, `.hex0–5`, `.top`, `.bottom`; or `faceted`, one closed mesh of
   * flat facets named `${id}.facet${k}` (the form documents written before 2026-10-18 keep).
   */
  readonly form?: 'faceted' | 'helical';
  /** Included thread flank angle in degrees (default 60 per ISO 68-1; e.g. 90 for 3D-printable 45° overhang flanks). */
  readonly flankAngleDeg?: number;
  /** Alias for `flankAngleDeg` following R7.7b unit-free naming. */
  readonly flankAngle?: number;
  /** Optional ISO metric tolerance class metadata (e.g. 'M8-6g', 'M8-6H', '6g', '6H'). */
  readonly toleranceClass?: string;
  /** Offset from the start end face before the thread helix begins (mm >= 0; leaves an unthreaded pilot land). */
  readonly startOffset?: number;
}

export interface ParsedThreadToleranceClass {
  readonly designation: string;
  readonly nominalMM?: number;
  readonly pitchMM?: number;
  readonly toleranceClass: string;
  readonly external: boolean;
}

const TOLERANCE_CLASS_RE = /^(?:M(\d+(?:\.\d+)?)(?:[x×](\d+(?:\.\d+)?))?-)?([3-9][efgh](?:[3-9][efgh])?|[3-9][GH](?:[3-9][GH])?)$/;

export function parseThreadToleranceClass(value: string): ParsedThreadToleranceClass | null {
  const trimmed = value.trim();
  const match = TOLERANCE_CLASS_RE.exec(trimmed);
  if (!match) return null;
  const nominalMM = match[1] !== undefined ? Number(match[1]) : undefined;
  const pitchMM = match[2] !== undefined ? Number(match[2]) : undefined;
  const cls = match[3];
  const letter = cls.replace(/^\d+/, '')[0];
  return {
    designation: trimmed,
    ...(nominalMM !== undefined ? { nominalMM } : {}),
    ...(pitchMM !== undefined ? { pitchMM } : {}),
    toleranceClass: cls,
    external: letter === letter.toLowerCase(),
  };
}

/** Fundamental thread triangle height H for pitch and included flank angle (degrees, ISO 68-1 default 60°). */
export function threadFundamentalHeight(pitch: number, flankAngleDeg = 60): number {
  if (!(Number.isFinite(pitch) && pitch > 0)) {
    throw kernelRefusal('thread-profile', 'INPUT', `thread pitch must be a positive finite number (got ${pitch})`);
  }
  if (!(Number.isFinite(flankAngleDeg) && flankAngleDeg > 0 && flankAngleDeg < 180)) {
    throw new RangeError(`[THREAD_FLANK_ANGLE] flankAngleDeg must lie strictly between 0 and 180 degrees (got ${flankAngleDeg})`);
  }
  if (Math.abs(flankAngleDeg - 60) <= 1e-12) return Math.sqrt(3) / 2 * pitch;
  return pitch / (2 * Math.tan((flankAngleDeg * Math.PI) / 360));
}

/** The basic profile's radius at a phase along one pitch (0: the middle of a crest). */
export function isoThreadRadius(d: number, pitch: number, phase: number, flankAngleDeg = 60): number {
  if (!(Number.isFinite(d) && d > 0)) {
    throw kernelRefusal('thread-profile', 'INPUT', `thread diameter must be a positive finite number (got ${d})`);
  }
  if (!Number.isFinite(phase)) {
    throw kernelRefusal('thread-profile', 'INPUT', `thread phase must be a finite number (got ${phase})`);
  }
  const H = threadFundamentalHeight(pitch, flankAngleDeg), rMaj = d / 2, rMin = rMaj - 5 * H / 8;
  if (!(rMin > 0)) {
    throw kernelRefusal('thread-profile', 'INPUT', `thread root radius must be positive for diameter ${d}, pitch ${pitch}, flankAngleDeg ${flankAngleDeg}`);
  }
  let u = phase - Math.floor(phase); if (u > 0.5) u -= 1;
  const a = Math.abs(u), crest = 1 / 16, flank = 0.3125;
  return a <= crest ? rMaj : a <= crest + flank ? rMaj - (rMaj - rMin) * (a - crest) / flank : rMin;
}

/** The radial clearance magnitude (mm >= 0; a nut's 0.04 mm by default, 0 for external threads). */
export function clearanceOf(req: ThreadSolidRequest, nut: boolean): number {
  const c = req.clearance ?? (nut ? 0.04 : 0);
  if (!(Number.isFinite(c) && c >= 0 && c < req.pitch / 4)) throw new RangeError('a thread\'s clearance is at least 0 and below a quarter of its pitch');
  return c;
}

/** Signed radial flank offset: `+clearance` for internal threads/taps, `-clearance` for external rods/bolts. */
export function signedClearanceOf(req: ThreadSolidRequest, internal: boolean): number {
  const c = clearanceOf(req, internal);
  return c === 0 ? 0 : internal ? c : -c;
}

/** Shared validation for helical and faceted ISO metric thread builders. */
export function validateThreadRequest(req: ThreadSolidRequest, requireAroundMultiple12 = false) {
  const d = req.diameter, P = req.pitch, [cx, cy] = req.center ?? [0, 0], seat = req.seat ?? 0, hex = req.hex, nut = !!hex?.internal;
  const flankAngleDeg = req.flankAngleDeg ?? req.flankAngle ?? 60;
  const startOffset = req.startOffset ?? 0;
  if (!(d > 0 && P > 0 && P < d / 2)) throw new RangeError('a thread needs a diameter and a pitch below half of it');
  if (requireAroundMultiple12) {
    const N = req.around ?? 48;
    if (!(N >= 12 && N % 12 === 0)) throw new RangeError('steps round a turn must be a multiple of 12');
  }
  const H = threadFundamentalHeight(P, flankAngleDeg);
  if (hex && !(hex.across > d && hex.height > 0)) throw new RangeError('a hex must be wider across flats than the thread and have a height');
  if (!nut && !((req.length ?? 0) > 0)) throw new RangeError('a threaded rod or shank needs a length');
  if (req.toleranceClass !== undefined && !parseThreadToleranceClass(req.toleranceClass)) {
    throw new RangeError(`[THREAD_TOLERANCE_CLASS] invalid ISO metric tolerance class "${req.toleranceClass}"`);
  }
  if (!(Number.isFinite(startOffset) && startOffset >= 0)) {
    throw new RangeError('[THREAD_START_OFFSET] startOffset must be a non-negative finite number');
  }
  const isInternal = nut || req.internal === true;
  const clear = signedClearanceOf(req, isInternal), rMin = d / 2 - (5 * H) / 8 + clear;
  if (!(rMin > 1e-6 * d)) {
    throw new RangeError(`[THREAD_FLANK_ANGLE] flankAngleDeg ${flankAngleDeg}° makes root diameter non-positive for diameter ${d} and pitch ${P}`);
  }
  return { d, P, cx, cy, seat, hex, nut, flankAngleDeg, startOffset, H, isInternal, clear, rMin };
}
