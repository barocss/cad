import { curveEvaluator } from '../core/math.js';
import { add, cross, dist, dot, len, lerp, scale, sub, addScaled, subScaled } from '../core/vec3.js';
import type { Curve, Point } from '../types.js';
import type { OpenRmfStation } from './open-rmf-rational-rail.js';
import { varyClosedSweepSection, type ClosedSweepSectionLaw } from './closed-sweep-section-law.js';
import { transportedSweepAxes } from './rmf-sweep-frames.js';

export type SweepRailSpan = { start: number; end: number; poles: Point[] };
type Four<T> = [T, T, T, T];
type Section = Four<Point>;
type FitStation = { parameter: number; corners: Section; derivatives: Section };
type Refuse = (code: 'GEOMETRY', message: string) => never;
const four = <T>(at: (i: number) => T): Four<T> => [at(0), at(1), at(2), at(3)];
interface AlignedFrame {
  frame(span: number, u: number, tangent: Point, tangentDerivative: Point): { x: Point; dx: Point };
}
export interface ClosedSweepGuide extends AlignedFrame {
  minimumTransverseMM: number;
}
export type CurvatureFrameLaw = 'frenet' | 'binormal';
export interface ClosedSweepCurvatureFrame extends AlignedFrame {
  law: CurvatureFrameLaw;
  minimumCurvaturePerMM: number;
}
export interface ClosedSweepFixed extends AlignedFrame {
  minimumFixedTransverse: number;
}
export type ClosedSweepFrameLaw = CurvatureFrameLaw | { readonly kind: 'fixed'; readonly direction: Point };
type ClosedSweepFrame = ClosedSweepGuide | ClosedSweepCurvatureFrame | ClosedSweepFixed;

export function cubicMotion({ start, end, poles }: SweepRailSpan) {
  const factor = 3 / (end - start);
  const velocity = poles.slice(1).map((p, i) => scale(sub(p, poles[i]), factor));
  const a = scale(sub(velocity[1], velocity[0]), 2 / (end - start));
  const b = scale(sub(velocity[2], velocity[1]), 2 / (end - start));
  return (u: number) => ({
    velocity: lerp(lerp(velocity[0], velocity[1], u), lerp(velocity[1], velocity[2], u), u),
    acceleration: lerp(a, b, u),
  });
}

export function checkClosedSweepJoins(spans: readonly SweepRailSpan[], refuse: Refuse, source: 'rail' | 'guide' = 'rail'): void {
  const motions = spans.map(cubicMotion);
  const matches = (a: Point, b: Point) => dist(a, b) <= 512 * Number.EPSILON * Math.max(1, len(a), len(b));
  for (const [i, span] of motions.entries()) {
    const a = span(1), b = motions[(i + 1) % motions.length](0);
    if (!matches(a.velocity, b.velocity) || !matches(a.acceleration, b.acceleration))
      refuse('GEOMETRY', source === 'guide' ? '[SWEEP_GUIDE] The closed guide needs matching velocity and acceleration at each join.'
        : '[OPEN_SWEEP_RAIL] Fitted closed sweep needs matching velocity and acceleration at every rail join, including the seam.');
  }
}

function closedFrames(stations: readonly OpenRmfStation[], spans: readonly SweepRailSpan[], corners: Section, initialX: Point, frame?: ClosedSweepFrame, law?: ClosedSweepSectionLaw) {
  const intervalsPerSpan = (stations.length - 1) / spans.length;
  const motions = spans.map(cubicMotion);
  const raw = frame ? [] : transportedSweepAxes(stations, initialX), last = stations.length - 1;
  const correctionRadians = frame ? 0 : Math.atan2(dot(stations[0].tangent, cross(raw[last], raw[0])), dot(raw[last], raw[0]));
  // Integrate the original cubic speed. Each interval stays in one authored knot span.
  const lengths = [0];
  for (const [k, span] of spans.entries()) {
    const motion = motions[k], step = (span.end - span.start) / intervalsPerSpan;
    for (let i = 0; i < intervalsPerSpan; i++) {
      const speed = (offset: number) => len(motion((i + offset) / intervalsPerSpan).velocity);
      lengths.push(lengths[lengths.length - 1] + step * (speed(0) + 4 * speed(0.5) + speed(1)) / 6);
    }
  }
  const railLengthMM = lengths[last], start = spans[0].start, width = spans[spans.length - 1].end - start;
  const at = (i: number, incoming = false): FitStation => {
    const j = i === last ? 0 : i, next = Math.floor(j / intervalsPerSpan);
    const index = incoming ? (next + spans.length - 1) % spans.length : next;
    const { center, tangent, parameter } = stations[j];
    const u = incoming ? 1 : (j % intervalsPerSpan) / intervalsPerSpan;
    const { velocity, acceleration } = motions[index](u);
    const speed = len(velocity), tangentDerivative = scale(subScaled(acceleration, tangent, dot(tangent, acceleration)), 1 / speed);
    const angle = correctionRadians * lengths[j] / railLengthMM, roll = correctionRadians * speed / railLengthMM;
    const aligned = frame?.frame(index, u, tangent, tangentDerivative);
    const x = aligned?.x ?? addScaled(scale(raw[j], Math.cos(angle)), cross(tangent, raw[j]), Math.sin(angle));
    const y = cross(tangent, x);
    // The Bishop derivative is tangent-only. The distributed roll adds the in-plane derivative.
    const dx = aligned?.dx ?? addScaled(scale(tangent, -dot(x, tangentDerivative)), y, roll);
    const dy = aligned ? add(cross(tangentDerivative, x), cross(tangent, dx)) : subScaled(scale(tangent, -dot(y, tangentDerivative)), x, roll);
    const basis = law && j !== 0 ? varyClosedSweepSection({ x, y, dx, dy }, law, (parameter - start) / width, width) : { x, y, dx, dy };
    const carry = (origin: Point, u: Point, v: Point, k: number): Point => add(origin, addScaled(scale(u, corners[k][0]), v, corners[k][1]));
    return { parameter: i === last ? stations[last].parameter : parameter,
      corners: four(k => carry(center, basis.x, basis.y, k)), derivatives: four(k => carry(velocity, basis.dx, basis.dy, k)) };
  };
  // A C2 rail makes the Frenet axes continuous, but one-sided torsion can change at a cubic join.
  const incomingAt = frame && 'minimumCurvaturePerMM' in frame
    ? (i: number) => i % intervalsPerSpan === 0 ? at(i, true).derivatives : undefined : undefined;
  return { sections: stations.map((_, i) => at(i)), correctionRadians, railLengthMM, incomingAt };
}

/** Fit a quintic with the original corrected section positions and first derivatives fixed at the joins. */
function fitCarrier(id: string, samples: readonly FitStation[], incoming?: Section): Four<Curve> {
  const first = samples[0], last = samples[samples.length - 1], width = last.parameter - first.parameter;
  const knots = [...Array<number>(6).fill(first.parameter), ...Array<number>(6).fill(last.parameter)];
  const controls = four(k => [first.corners[k], addScaled(first.corners[k], first.derivatives[k], width / 5),
    subScaled(last.corners[k], (incoming ?? last.derivatives)[k], width / 5), last.corners[k]]);
  const sums = four((): [Point, Point] => [[0, 0, 0], [0, 0, 0]]);
  let aa = 0, ab = 0, bb = 0;
  for (const sample of samples.slice(1, -1)) {
    const t = (sample.parameter - first.parameter) / width, q = 1 - t;
    const a = 10 * q ** 3 * t ** 2, b = 10 * q ** 2 * t ** 3;
    aa += a * a; ab += a * b; bb += b * b;
    for (const [k, [p0, p1, p4, p5]] of controls.entries()) {
      const fixed = add(addScaled(scale(p0, q ** 5), p1, 5 * q ** 4 * t), addScaled(scale(p4, 5 * q * t ** 4), p5, t ** 5));
      const rhs = sub(sample.corners[k], fixed);
      sums[k][0] = addScaled(sums[k][0], rhs, a);
      sums[k][1] = addScaled(sums[k][1], rhs, b);
    }
  }
  const det = aa * bb - ab * ab;
  return four(k => {
    const [p0, p1, p4, p5] = controls[k], [a, b] = sums[k];
    const p2 = scale(subScaled(scale(a, bb), b, ab), 1 / det), p3 = scale(subScaled(scale(b, aa), a, ab), 1 / det);
    return { kind: 'curve', id: id + '_track' + k, degree: 5, knots, controlPoints: [p0, p1, p2, p3, p4, p5], weights: [1, 1, 1, 1, 1, 1] };
  });
}

export function fitClosedSweep(id: string, stations: readonly OpenRmfStation[], spans: readonly SweepRailSpan[],
  corners: Section, initialX: Point, fitTargetMM: number, refuse: Refuse, frame?: ClosedSweepFrame, law?: ClosedSweepSectionLaw) {
  const coarse = closedFrames(stations.filter((_, i) => i % 2 === 0), spans, corners, initialX, frame, law);
  const dense = closedFrames(stations, spans, corners, initialX, frame, law);
  let frameConvergenceMM = 0;
  coarse.sections.forEach((s, i) => s.corners.forEach((p, k) => { frameConvergenceMM = Math.max(frameConvergenceMM, dist(p, dense.sections[2 * i].corners[k])); }));
  if (!(frameConvergenceMM <= fitTargetMM / 16))
    return refuse('GEOMETRY', '[APPROX_TOLERANCE_NOT_MET] The closed Sweep frame did not converge within the station limit.');
  const { correctionRadians, railLengthMM } = dense;
  const closure: {
    correctionRadians: number; railLengthMM: number; guideMinimumTransverseMM?: number; fixedMinimumTransverse?: number;
    frenetMinimumCurvaturePerMM?: number; binormalMinimumCurvaturePerMM?: number;
  } = { correctionRadians, railLengthMM };
  if (frame && 'minimumTransverseMM' in frame) closure.guideMinimumTransverseMM = frame.minimumTransverseMM;
  if (frame && 'minimumFixedTransverse' in frame) closure.fixedMinimumTransverse = frame.minimumFixedTransverse;
  if (frame && 'minimumCurvaturePerMM' in frame) {
    if (frame.law === 'binormal') closure.binormalMinimumCurvaturePerMM = frame.minimumCurvaturePerMM;
    else closure.frenetMinimumCurvaturePerMM = frame.minimumCurvaturePerMM;
  }
  let sampledDeviationMM = Infinity;
  const intervals = dense.sections.length - 1;
  // Guide and section-law edits keep the same longitudinal face and edge intervals.
  for (const divisions of frame || law ? [4] : [1, 2, 4]) {
    const count = spans.length * divisions, step = intervals / count;
    const carriers: Four<Curve>[] = [];
    sampledDeviationMM = 0;
    for (let i = 0; i < count; i++) {
      const reference = dense.sections.slice(i * step, (i + 1) * step + 1);
      const tracks = fitCarrier(id + '_segment' + (i + 1), reference, dense.incomingAt?.((i + 1) * step));
      const at = tracks.map(curveEvaluator);
      for (const { parameter, corners } of reference) for (const [k, p] of corners.entries()) {
        sampledDeviationMM = Math.max(sampledDeviationMM, dist(p, at[k](parameter)));
      }
      carriers.push(tracks);
    }
    if (sampledDeviationMM <= fitTargetMM) return {
      carriers, report: { sampledDeviationMM, fitTargetMM, spanCount: count, frameConvergenceMM,
        sampleCount: stations.length, closure },
    };
  }
  return refuse('GEOMETRY', `[APPROX_TOLERANCE_NOT_MET] The closed Sweep fit error is ${sampledDeviationMM.toPrecision(4)} mm. The target is ${fitTargetMM.toPrecision(4)} mm.`);
}
