import {
  kernelRefusal,
  type EnclosureFaceFrame,
  type EnclosureFail,
  type ProfileSegmentInput,
} from '@barocss/cad/plugin';

type XY = readonly [number, number];

export type FrameHardwareFail = (
  code: 'INPUT' | 'PARAMETER' | 'GEOMETRY',
  message: string,
) => never;

function isFiniteVec3(v: unknown): v is readonly [number, number, number] {
  return (
    Array.isArray(v)
    && v.length >= 3
    && Number.isFinite(v[0])
    && Number.isFinite(v[1])
    && Number.isFinite(v[2])
  );
}

export const fmtVal = (v: unknown): string =>
  typeof v === 'string'
    ? v
    : typeof v === 'number' || typeof v === 'boolean' || v == null
      ? String(v)
      : '[object]';

/** Ensures frame hardware builders always have a structured `KernelError`/`BarocssError` refusal sink even when `fail` is omitted. */
export function resolveFrameFail(fail: unknown, source: string): EnclosureFail {
  if (typeof fail === 'function') return fail as EnclosureFail;
  return (code, message) => {
    const prefix = code === 'INPUT' ? '[INVALID_INPUT] ' : '';
    throw kernelRefusal(source, code, `${prefix}${source}: ${message}`, undefined, {
      diagnosticCode: `${source.replace(/-/g, '_').toUpperCase()}_${code}`,
      recoveryHint: `Provide valid ${source} frame, specification object, and finite positive dimensions.`,
    });
  };
}

/** Validates that `spec` is a non-null plain object before destructuring parameters. */
export function assertFrameSpecObject<T extends object>(
  spec: unknown,
  label: string,
  fail: FrameHardwareFail,
): asserts spec is T {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    fail('INPUT', `${label} requires a specification object`);
  }
}

/** Validates upfront that `frame` is a non-null plain object (before `params` domain checks). */
export function assertFrameObject(
  frame: unknown,
  label: string,
  fail: FrameHardwareFail,
): void {
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
    fail('INPUT', `${label} requires a valid placement frame object`);
  }
}

/** Validates that `frame` carries finite placement axes and `vSign` before computing `frameAffine`. */
export function assertFramePlacement(
  frame: unknown,
  label: string,
  fail: FrameHardwareFail,
): asserts frame is EnclosureFaceFrame {
  assertFrameObject(frame, label, fail);
  const f = frame as Partial<EnclosureFaceFrame>;
  if (
    !isFiniteVec3(f.origin)
    || !isFiniteVec3(f.uAxis)
    || !isFiniteVec3(f.vAxis)
    || !isFiniteVec3(f.basisX)
    || !isFiniteVec3(f.basisY)
    || !isFiniteVec3(f.normal)
    || (f.vSign !== 1 && f.vSign !== -1)
  ) {
    fail('INPUT', `${label} placement frame must have finite origin, uAxis, vAxis, basisX, basisY, normal, and vSign (±1)`);
  }
}

/** Normalizes optional feature tag `at`, refusing non-string values when explicitly supplied. */
export function resolveFrameTag(
  at: unknown,
  fallback: string,
  label: string,
  fail: FrameHardwareFail,
): string {
  if (at === undefined) return fallback;
  if (typeof at !== 'string' || at.trim().length === 0) {
    fail('INPUT', `${label} tag "at" must be a non-empty string`);
  }
  return at;
}

/** Two-semicircle closed circular profile in 2D (`ccw`) for holes and bosses. */
export function circleHoleProfile(center: XY, radius: number): ProfileSegmentInput[] {
  const c: [number, number] = [center[0], center[1]];
  return [
    { kind: 'arc', start: [c[0] + radius, c[1]], center: c, direction: 'ccw' },
    { kind: 'arc', start: [c[0] - radius, c[1]], center: c, direction: 'ccw' },
  ];
}
