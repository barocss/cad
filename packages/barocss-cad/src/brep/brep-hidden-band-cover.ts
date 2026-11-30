import { binary64Dyadic } from '../core/dyadic.js';
import { dot } from '../core/vec3.js';
import type { Point, Surface } from '../types.js';
import type { Brep } from './brep-core.js';
import { createRectangularIsoBinder, NativeIsoBudgetError } from './brep-hidden-native-iso-binding.js';

type Dyadic = ReturnType<typeof binary64Dyadic>;
type XY = readonly [number, number];
type Track = readonly bigint[][];
type Pole = { weight: Dyadic; position: readonly Dyadic[] };
type Span = { body: number; rails: readonly Pole[][]; low: number[]; high: number[] };

const binomial = [1n, 2n, 1n], axes = [0, 1];
const maxVisits = 48, maxDepth = 14, maxSpans = 64, maxRayWork = 2_000_000;

function add(a: Dyadic, b: Dyadic): Dyadic {
  const k = Math.max(a.k, b.k);
  return { m: (a.m << BigInt(k - a.k)) + (b.m << BigInt(k - b.k)), k };
}
const product = (a: Dyadic, b: Dyadic): Dyadic => ({ m: a.m * b.m, k: a.k + b.k });
const minus = (a: Dyadic, b: Dyadic): Dyadic => add(a, { m: -b.m, k: b.k });
const scalar = (a: readonly Dyadic[], b: readonly Dyadic[]): Dyadic => a.reduce((s, x, i) => add(s, product(x, b[i])), { m: 0n, k: 0 });
const opposite = (a: bigint, b: bigint) => a < 0n && b > 0n || a > 0n && b < 0n;

/** Signs of the five degree-four Bernstein coefficients, with positive binomial denominators omitted. */
function wedge(a: Track, b: Track, x: number, y: number): bigint[] {
  const result = Array<bigint>(5).fill(0n);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    result[i + j] += binomial[i] * binomial[j] * (a[i][x] * b[j][y] - a[i][y] * b[j][x]);
  }
  return result;
}

/** Exact homogeneous subdivision at the midpoint. Both children are scaled by four. */
function bisect([a, b, c]: Track): [Track, Track] {
  const middle = a.map((x, i) => x + 2n * b[i] + c[i]);
  return [[a.map(x => 4n * x), a.map((x, i) => 2n * (x + b[i])), middle],
    [middle, c.map((x, i) => 2n * (x + b[i])), c.map(x => 4n * x)]];
}

function relativeTracks(span: Span, query: readonly Dyadic[]): Track[] {
  const shifted = span.rails.map(rail => rail.map(({ weight, position }) => position.map((x, i) => minus(x, product(weight, query[i])))));
  let exponent = 0;
  for (const track of shifted) for (const p of track) for (const x of p) exponent = Math.max(exponent, x.k);
  return shifted.map(track => track.map(p => p.map(({ m, k }) => m << BigInt(exponent - k))));
}

function crossesInFront(a: Track, b: Track, crossing: readonly bigint[]): boolean {
  if (!opposite(crossing[0], crossing[4])) return false;
  // Opposite rail signs on one transverse axis give an interior point on every ruling in the bracket.
  // At a zero of the transverse determinant that point is on the view ray. The depth determinant
  // has the signed depth numerator of that point. Its whole Bernstein hull must be strictly forward.
  for (const axis of axes) {
    const side = a.every(p => p[axis] > 0n) && b.every(p => p[axis] < 0n) ? 1n
      : a.every(p => p[axis] < 0n) && b.every(p => p[axis] > 0n) ? -1n : 0n;
    if (side && wedge(a, b, axis, 2).every(d => d * side > 0n)) return true;
  }
  return false;
}

function covers(spans: readonly Span[], point: XY, depth: number, exclude: number): boolean {
  let work = maxVisits;
  let query: readonly Dyadic[] | undefined;
  for (const span of spans) {
    if (span.body === exclude || point[0] < span.low[0] || point[0] > span.high[0]
      || point[1] < span.low[1] || point[1] > span.high[1] || depth >= span.high[2]) continue;
    query ??= [binary64Dyadic(point[0]), binary64Dyadic(point[1]), binary64Dyadic(depth)];
    const [a, b] = relativeTracks(span, query);
    const pending = [{ a, b, depth: 0 }];
    while (pending.length) {
      if (work-- === 0) return false;
      const patch = pending.pop()!;
      const a = patch.a, b = patch.b;
      const crossing = wedge(a, b, 0, 1);
      if (crossing.every(v => v > 0n) || crossing.every(v => v < 0n)) continue;
      if (crossesInFront(a, b, crossing)) return true;
      if (patch.depth === maxDepth || crossing.every(v => v === 0n)) continue;
      const [a0, a1] = bisect(a), [b0, b1] = bisect(b), next = patch.depth + 1;
      pending.push({ a: a1, b: b1, depth: next }, { a: a0, b: b0, depth: next });
    }
  }
  return false;
}

function quadraticSpans(surface: Surface): number {
  if (surface.degreeU !== 2 || surface.degreeV !== 1 || surface.knotsV.length !== 4
    || surface.knotsV[0] !== surface.knotsV[1] || surface.knotsV[2] !== surface.knotsV[3]
    || surface.knotsV[0] >= surface.knotsV[3]) return 0;
  const count = (surface.controlPoints.length - 1) / 2, knots = surface.knotsU;
  if (!Number.isInteger(count) || count < 1 || count > 8 || knots.length !== 2 * count + 4
    || knots[0] !== knots[1] || knots[1] !== knots[2] || knots.at(-1) !== knots.at(-2)) return 0;
  for (let k = 0; k < count; k++) {
    const start = 2 + 2 * k;
    if (!(knots[start] < knots[start + 1] && knots[start + 1] === knots[start + 2])) return 0;
  }
  return count;
}

/** Positive foreign-ray evidence for explicitly bounded native ruled Band sheets. */
export function createNativeBandCover(breps: readonly Brep[], right: Point, up: Point, toward: Point) {
  if (!breps.some(body => body.source?.family === 'band-surface')) return;
  const frame = [right, up, toward], exactFrame = frame.map(v => v.map(binary64Dyadic));
  const binder = createRectangularIsoBinder(), spans: Span[] = [];
  let reserved = 0;
  for (const [index, body] of breps.entries()) {
    if (body.source?.family !== 'band-surface' || body.faces.length > 32) continue;
    try {
      const faces = body.faces.filter(face => face.surface.kind === 'surface' && quadraticSpans(face.surface) > 0);
      if (!faces.length) continue;
      for (const surface of binder.exactSheetSurfaces(body, faces)) {
        const count = quadraticSpans(surface);
        for (let k = 0; k < count; k++) {
          if (spans.length >= maxSpans) return;
          const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
          let magnitude = 1;
          const rails = axes.map(side => surface.controlPoints.slice(2 * k, 2 * k + 3).map((row, i) => {
            const p = row[side], weight = binary64Dyadic(surface.weights[2 * k + i][side]);
            const exact = p.map(binary64Dyadic);
            for (let axis = 0; axis < frame.length; axis++) {
              magnitude = Math.max(magnitude, Math.abs(p[axis]));
              const v = dot(p, frame[axis]); low[axis] = Math.min(low[axis], v); high[axis] = Math.max(high[axis], v);
            }
            return { weight, position: exactFrame.map(axis => product(weight, scalar(exact, axis))) };
          }));
          const pad = 128 * Number.EPSILON * magnitude;
          spans.push({ body: index, rails, low: low.map(x => x - pad), high: high.map(x => x + pad) });
        }
      }
    } catch (error) {
      if (error instanceof NativeIsoBudgetError) return;
      throw error;
    }
  }
  if (!spans.length) return;
  return (body: number, queries: number) => {
    const cost = queries * maxVisits;
    if (!spans.some(span => span.body !== body) || reserved + cost > maxRayWork) return;
    reserved += cost;
    return (point: XY, depth: number) => covers(spans, point, depth, body);
  };
}
