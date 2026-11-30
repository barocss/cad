import { maxOf } from '../core/extent.js';
import { add, dot, len, scale, sub } from '../core/vec3.js';
import { buildProfileLoop, type ProfileSegmentInput, type XY } from '../features/extruded-profile-solid.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Curve, Point } from '../types.js';

type Four<T> = [T, T, T, T];
const four = <T>(at: (i: number) => T): Four<T> => [at(0), at(1), at(2), at(3)];
type Refuse = (code: 'CAPABILITY' | 'GEOMETRY', message: string) => never;

export function squareSection(loop: readonly ProfileSegmentInput[], tags: readonly string[] | undefined, refuse: Refuse, label: string) {
  if (loop.length !== 4 || loop.some(side => side.kind !== 'line'))
    return refuse('CAPABILITY', `[OPEN_SWEEP_PROFILE] ${label} needs one square with straight sides.`);
  const profile = buildProfileLoop(loop);
  const center: Point = [...profile.centroid, 0];
  const corners = four(i => sub([...profile.segments[i].start, 0], center));
  const sides = four(i => sub(corners[(i + 1) % 4], corners[i]));
  const side = len(sides[0]);
  const roundoff = 256 * Number.EPSILON * Math.max(1, geometryScaleMM(corners, loop.map(s => s.start)));
  if (sides.some((vector, i) => Math.abs(len(vector) - side) > roundoff
    || Math.abs(dot(vector, sides[(i + 1) % 4])) > roundoff * side))
    return refuse('CAPABILITY', `[OPEN_SWEEP_PROFILE] ${label} needs one square.`);
  return { center, corners, side, radius: maxOf(corners.map(len)), roundoff, tags: profile.reversed ? tags?.slice().reverse() : tags };
}

export function closedSquareOpening(outer: ReturnType<typeof squareSection>, holes: readonly (readonly ProfileSegmentInput[])[],
  tags: readonly string[] | undefined, clearance: number, refuse: Refuse) {
  if (!holes.length) return;
  if (holes.length !== 1)
    return refuse('CAPABILITY', '[OPEN_SWEEP_PROFILE] Fitted closed sweep accepts one centered square opening.');
  const inner = squareSection(holes[0], tags, refuse, 'The closed Sweep opening');
  const delta = sub(inner.center, outer.center);
  if (len(delta) > Math.max(outer.roundoff, inner.roundoff))
    return refuse('CAPABILITY', '[OPEN_SWEEP_PROFILE] The opening must share the outer square center.');
  const [origin, right, , top] = outer.corners;
  const x = sub(right, origin), y = sub(top, origin);
  const det = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0], area = det(x, y);
  const uv = four<XY>(i => {
    const p = sub(add(inner.corners[i], delta), origin);
    return [det(p, y) / area, det(x, p) / area];
  });
  const margin = clearance / outer.side;
  if (inner.side <= clearance || !uv.every(p => p.every(t => t > margin && t < 1 - margin)))
    return refuse('GEOMETRY', '[OPEN_SWEEP_PROFILE] The square opening and its surrounding wall need positive clearance.');
  return { uv, tags: inner.tags };
}

/** Restrict the proved bilinear volume chart to the four sides of the interior square. */
export function fittedOpeningTracks(tracks: Four<Curve>, uv: Four<XY>, id: string) {
  const blend = (a: XY, b: XY, name: string): Curve => {
    const [u, v] = a, [s, t] = b;
    // The mixed Bernstein coefficient of each bilinear weight along the section side.
    const weights = [(1 - u) * (1 - t) + (1 - s) * (1 - v), u * (1 - t) + s * (1 - v),
      u * t + s * v, (1 - u) * t + (1 - s) * v].map(w => w / 2);
    const zero: Point = [0, 0, 0];
    const controlPoints = tracks[0].controlPoints.map((_, k) =>
      tracks.reduce((p, track, i) => add(p, scale(track.controlPoints[k], weights[i])), zero));
    return { ...tracks[0], id: name, controlPoints };
  };
  return {
    corners: four(i => blend(uv[i], uv[i], id + '_track' + i)),
    middles: four(i => blend(uv[i], uv[(i + 1) % 4], id + '_middle' + i)),
  };
}
