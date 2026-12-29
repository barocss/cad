export interface FlexPipeSolverInput {
  readonly from: readonly [number, number, number];
  readonly to: readonly [number, number, number];
  readonly dirFrom?: readonly [number, number, number];
  readonly dirTo?: readonly [number, number, number];
  readonly length?: number;
  readonly sag?: number;
  readonly samples?: number;
}

export interface FlexPipeCubicBezier {
  readonly p0: readonly [number, number, number];
  readonly p1: readonly [number, number, number];
  readonly p2: readonly [number, number, number];
  readonly p3: readonly [number, number, number];
}

export interface FlexPipeCenterlineResult {
  readonly points: readonly (readonly [number, number, number])[];
  readonly tangents: readonly (readonly [number, number, number])[];
  readonly bezier: FlexPipeCubicBezier;
  readonly dirFrom: readonly [number, number, number];
  readonly dirTo: readonly [number, number, number];
  readonly handleScaleMm: number;
  readonly chordLengthMm: number;
  readonly arcLengthMm: number;
  readonly minBendRadiusMm: number;
}

function norm3(v: readonly [number, number, number], label: string): [number, number, number] {
  const [x, y, z] = v;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new Error(`${label} must have finite coordinates`);
  }
  const len = Math.hypot(x, y, z);
  if (!(len > 1e-9)) {
    throw new Error(`${label} must be a non-zero direction vector`);
  }
  return [x / len, y / len, z / len];
}

function buildCubicBezier(
  p0: readonly [number, number, number],
  p1: readonly [number, number, number],
  t0: readonly [number, number, number],
  t1: readonly [number, number, number],
  handleScale: number,
  sag: number,
): FlexPipeCubicBezier {
  const s3 = handleScale / 3;
  const sagCtrl = (-4 * sag) / 3;
  return {
    p0: [p0[0], p0[1], p0[2]],
    p1: [p0[0] + t0[0] * s3, p0[1] + t0[1] * s3, p0[2] + t0[2] * s3 + sagCtrl],
    p2: [p1[0] - t1[0] * s3, p1[1] - t1[1] * s3, p1[2] - t1[2] * s3 + sagCtrl],
    p3: [p1[0], p1[1], p1[2]],
  };
}

function evalBezierPoint(b: FlexPipeCubicBezier, t: number): [number, number, number] {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return [
    w0 * b.p0[0] + w1 * b.p1[0] + w2 * b.p2[0] + w3 * b.p3[0],
    w0 * b.p0[1] + w1 * b.p1[1] + w2 * b.p2[1] + w3 * b.p3[1],
    w0 * b.p0[2] + w1 * b.p1[2] + w2 * b.p2[2] + w3 * b.p3[2],
  ];
}

function evalBezierD1(b: FlexPipeCubicBezier, t: number): [number, number, number] {
  const u = 1 - t;
  const c0 = 3 * u * u;
  const c1 = 6 * u * t;
  const c2 = 3 * t * t;
  return [
    c0 * (b.p1[0] - b.p0[0]) + c1 * (b.p2[0] - b.p1[0]) + c2 * (b.p3[0] - b.p2[0]),
    c0 * (b.p1[1] - b.p0[1]) + c1 * (b.p2[1] - b.p1[1]) + c2 * (b.p3[1] - b.p2[1]),
    c0 * (b.p1[2] - b.p0[2]) + c1 * (b.p2[2] - b.p1[2]) + c2 * (b.p3[2] - b.p2[2]),
  ];
}

function evalBezierD2(b: FlexPipeCubicBezier, t: number): [number, number, number] {
  const u = 1 - t;
  const c0 = 6 * u;
  const c1 = 6 * t;
  return [
    c0 * (b.p2[0] - 2 * b.p1[0] + b.p0[0]) + c1 * (b.p3[0] - 2 * b.p2[0] + b.p1[0]),
    c0 * (b.p2[1] - 2 * b.p1[1] + b.p0[1]) + c1 * (b.p3[1] - 2 * b.p2[1] + b.p1[1]),
    c0 * (b.p2[2] - 2 * b.p1[2] + b.p0[2]) + c1 * (b.p3[2] - 2 * b.p2[2] + b.p1[2]),
  ];
}

function bezierArcLength(b: FlexPipeCubicBezier, intervals = 128): number {
  let acc = 0;
  let prev = evalBezierD1(b, 0);
  let prevLen = Math.hypot(prev[0], prev[1], prev[2]);
  for (let i = 1; i <= intervals; i++) {
    const t = i / intervals;
    const d1 = evalBezierD1(b, t);
    const curLen = Math.hypot(d1[0], d1[1], d1[2]);
    acc += 0.5 * (prevLen + curLen);
    prev = d1;
    prevLen = curLen;
  }
  return acc / intervals;
}

/**
 * Splits a cubic Bézier curve exactly at parameter `t = 0.5` via De Casteljau subdivision.
 */
export function splitCubicBezierMid(b: FlexPipeCubicBezier): [FlexPipeCubicBezier, FlexPipeCubicBezier] {
  const mid = (
    a: readonly [number, number, number],
    c: readonly [number, number, number],
  ): [number, number, number] => [0.5 * (a[0] + c[0]), 0.5 * (a[1] + c[1]), 0.5 * (a[2] + c[2])];
  const m01 = mid(b.p0, b.p1);
  const m12 = mid(b.p1, b.p2);
  const m23 = mid(b.p2, b.p3);
  const m012 = mid(m01, m12);
  const m123 = mid(m12, m23);
  const m0123 = mid(m012, m123);
  return [
    { p0: b.p0, p1: m01, p2: m012, p3: m0123 },
    { p0: m0123, p1: m123, p2: m23, p3: b.p3 },
  ];
}

/**
 * Solves an exact arc-length-preserving 3D cubic Hermite centerline with optional gravity sag.
 * Pure framework-free math exported directly for both `@barocss/barocad` compilation and
 * 60 fps live kinematic flexing inside CAD Studio motion tests (#4937).
 */
export function mirrorFlexDirAcrossChord(
  dirFrom: readonly [number, number, number],
  chordUnit: readonly [number, number, number],
): [number, number, number] {
  const proj = dirFrom[0] * chordUnit[0] + dirFrom[1] * chordUnit[1] + dirFrom[2] * chordUnit[2];
  const mx = 2 * proj * chordUnit[0] - dirFrom[0];
  const my = 2 * proj * chordUnit[1] - dirFrom[1];
  const mz = 2 * proj * chordUnit[2] - dirFrom[2];
  const ml = Math.hypot(mx, my, mz);
  return ml > 1e-9 ? [mx / ml, my / ml, mz / ml] : [-dirFrom[0], -dirFrom[1], -dirFrom[2]];
}

export function solveFlexPipeCenterline(input: FlexPipeSolverInput): FlexPipeCenterlineResult {
  const { from, to } = input;
  if (!from.every(Number.isFinite) || !to.every(Number.isFinite)) {
    throw new Error('flex_pipe endpoints must have finite coordinates');
  }
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const chordLengthMm = Math.hypot(dx, dy, dz);
  if (!(chordLengthMm >= 1e-3)) {
    throw new Error(`flex_pipe chord distance must be >= 0.001 mm (got ${chordLengthMm})`);
  }
  const sag = input.sag ?? 0;
  if (!Number.isFinite(sag) || sag < 0) {
    throw new Error(`flex_pipe sag must be a finite number >= 0 (got ${sag})`);
  }
  const rawSamples = input.samples ?? 24;
  if (!Number.isFinite(rawSamples) || rawSamples < 2) {
    throw new Error(`flex_pipe samples must be a finite number >= 2 (got ${rawSamples})`);
  }
  const samples = Math.max(2, Math.min(256, Math.round(rawSamples)));

  const chordUnit: [number, number, number] = [
    dx / chordLengthMm,
    dy / chordLengthMm,
    dz / chordLengthMm,
  ];
  const isNearVertical = Math.abs(dz / chordLengthMm) > 0.99;
  const hasExcessLength =
    input.length !== undefined && Number.isFinite(input.length) && input.length > chordLengthMm + 1e-3;
  // Natural gravity drape (sag > 0 without excess length) on a non-vertical span uses chord-aligned
  // endpoints so B(t) = lerp(from, to, t) + [0, 0, -4*sag*t*(1-t)] has gentle curvature and never
  // forms a vertical endpoint cusp (#5854). Excess-length slack loops (or purely vertical sagged
  // spans where -Z is collinear with the chord) arch perpendicular to the chord.
  const needsSlackArch = hasExcessLength || (sag > 0 && isNearVertical);
  const useChordDefault = !needsSlackArch;
  const defaultFrom: [number, number, number] = useChordDefault
    ? chordUnit
    : isNearVertical
      ? [1, 0, 0]
      : [0, 0, 1];
  const t0 = input.dirFrom ? norm3(input.dirFrom, 'flex_pipe dir_from') : defaultFrom;
  const t1 = input.dirTo
    ? norm3(input.dirTo, 'flex_pipe dir_to')
    : input.dirFrom
      ? mirrorFlexDirAcrossChord(t0, chordUnit)
      : useChordDefault
        ? chordUnit
        : ([-t0[0], -t0[1], -t0[2]] as const);

  let handleScaleMm = !input.dirFrom && !input.dirTo && useChordDefault
    ? chordLengthMm
    : !input.dirFrom && !input.dirTo && !hasExcessLength && sag > 0 && isNearVertical
      ? Math.max(chordLengthMm, 5.2 * sag)
      : 0.45 * chordLengthMm;
  if (input.length === undefined && sag > 0 && (input.dirFrom || input.dirTo)) {
    // Compensate sagCtrl = -4*sag/3 so explicit upward tangents retain healthy curvature at endpoints.
    const upwardComponent = Math.max(t0[2], -t1[2]);
    if (upwardComponent > 0.2) {
      handleScaleMm = Math.max(handleScaleMm, 0.6 * chordLengthMm + (4 * sag) / upwardComponent);
    }
  }
  if (input.length !== undefined) {
    const targetLen = input.length;
    if (!Number.isFinite(targetLen) || targetLen < chordLengthMm - 1e-6) {
      throw new Error(
        `flex_pipe length (${targetLen} mm) must be >= chord distance (${chordLengthMm.toFixed(3)} mm)`,
      );
    }
    const lenAt = (s: number): number => bezierArcLength(buildCubicBezier(from, to, t0, t1, s, sag), 128);
    let lo = 1e-3;
    let hi = Math.max(chordLengthMm, targetLen);
    const lenLo = lenAt(lo);
    if (lenLo > targetLen + 0.05) {
      throw new Error(
        `flex_pipe length (${targetLen} mm) is shorter than minimum sagged curve length (${lenLo.toFixed(3)} mm)`,
      );
    }
    let doublings = 0;
    while (lenAt(hi) < targetLen && doublings < 32) {
      hi *= 2;
      doublings++;
    }
    if (lenAt(hi) < targetLen) {
      throw new Error(`flex_pipe solver could not reach target length ${targetLen} mm`);
    }
    for (let iter = 0; iter < 56; iter++) {
      const mid = 0.5 * (lo + hi);
      if (lenAt(mid) < targetLen) lo = mid;
      else hi = mid;
    }
    handleScaleMm = 0.5 * (lo + hi);
  }

  const bezier = buildCubicBezier(from, to, t0, t1, handleScaleMm, sag);
  const arcLengthMm = bezierArcLength(bezier, 128);

  let minBendRadiusMm = Infinity;
  let prevTan: [number, number, number] | null = null;
  const curvatureSteps = 128;
  for (let i = 0; i <= curvatureSteps; i++) {
    const t = i / curvatureSteps;
    const d1 = evalBezierD1(bezier, t);
    const d2 = evalBezierD2(bezier, t);
    const vLen = Math.hypot(d1[0], d1[1], d1[2]);
    if (vLen <= 1e-9) {
      minBendRadiusMm = 0;
      break;
    }
    const curTan: [number, number, number] = [d1[0] / vLen, d1[1] / vLen, d1[2] / vLen];
    if (prevTan !== null && prevTan[0] * curTan[0] + prevTan[1] * curTan[1] + prevTan[2] * curTan[2] < 0) {
      minBendRadiusMm = 0;
      break;
    }
    prevTan = curTan;
    const cx = d1[1] * d2[2] - d1[2] * d2[1];
    const cy = d1[2] * d2[0] - d1[0] * d2[2];
    const cz = d1[0] * d2[1] - d1[1] * d2[0];
    const cLen = Math.hypot(cx, cy, cz);
    if (cLen > 1e-10 * vLen * vLen) {
      const rad = (vLen * vLen * vLen) / cLen;
      if (rad < minBendRadiusMm) minBendRadiusMm = rad;
    }
  }

  const points: [number, number, number][] = [];
  const tangents: [number, number, number][] = [];
  for (let i = 0; i < samples; i++) {
    const t = i / (samples - 1);
    points.push(evalBezierPoint(bezier, t));
    const d1 = evalBezierD1(bezier, t);
    const dl = Math.hypot(d1[0], d1[1], d1[2]);
    tangents.push(dl > 1e-9 ? [d1[0] / dl, d1[1] / dl, d1[2] / dl] : [t0[0], t0[1], t0[2]]);
  }

  return {
    points,
    tangents,
    bezier,
    dirFrom: t0,
    dirTo: t1,
    handleScaleMm,
    chordLengthMm,
    arcLengthMm,
    minBendRadiusMm,
  };
}
