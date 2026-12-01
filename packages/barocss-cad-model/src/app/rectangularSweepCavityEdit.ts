import { parentsOf } from '../doc/graph';
import type { LoopSegment, ModelNode } from '../doc/types';
import type { EditField } from './editFields';
import { racetrackPathPattern } from './profileCommands';

export const rectangularSweepCavityWidthKey = 'cavityWidth';
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Keep a History field tied to the accepted sketch while the worker checks candidate wall clearance. */
export function rectangularSweepCavityWidthField(nodes: readonly ModelNode[], index: number): EditField | undefined {
  const sweep = nodes[index];
  if (sweep?.kind !== 'sweep-curve' || sweep.mode !== 'exact' || sweep.suppressed || sweep.held
    || sweep.sketch >= index || !racetrackPathPattern(sweep.path)) return;
  const sketch = nodes[sweep.sketch];
  if (sketch?.kind !== 'sketch' || sketch.profile !== 'rectangle' || sketch.association || sketch.on || sketch.pocketFloor
    || sketch.regions?.length || sketch.holeOutlines?.length || sketch.holes?.length !== 1 || sketch.holes[0].length !== 4) return;

  const [x0, y0, x1, y1] = [...sketch.min, ...sketch.max];
  if (!finite(x0) || !finite(y0) || !finite(x1) || !finite(y1)) return;
  const points = sketch.holes[0].flatMap(({ kind, start: [x, y] }): [number, number][] =>
    kind === 'line' && finite(x) && finite(y) ? [[x, y]] : []);
  if (points.length !== 4) return;
  const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
  const left = Math.min(...xs), right = Math.max(...xs), bottom = Math.min(...ys), top = Math.max(...ys);
  if (!(x0 < left && left < right && right < x1 && y0 < bottom && bottom < top && top < y1)) return;
  const tolerance = 8 * Number.EPSILON * Math.max(1, Math.abs(x0), Math.abs(y0), Math.abs(x1), Math.abs(y1));
  if (Math.abs(left + right - (x0 + x1)) > tolerance || Math.abs(bottom + top - (y0 + y1)) > tolerance) return;

  const sides = points.map(([x, y]) => [x === left ? -1 : x === right ? 1 : 0, y === bottom ? -1 : y === top ? 1 : 0]);
  if (new Set(sides.map(([x, y]) => 2 * x + y)).size !== 4 || sides.some(([x, y], i) => {
    const [nextX, nextY] = sides[(i + 1) % 4];
    return !x || !y || (x === nextX) === (y === nextY);
  })) return;
  if (nodes.some((node, i) => i !== index && parentsOf(node).includes(sweep.sketch))) return;

  const center = (x0 + x1) / 2, lowIndex = sides.findIndex(([side]) => side < 0), highIndex = sides.findIndex(([side]) => side > 0);
  const owner = (draft: readonly ModelNode[]) => {
    const profile = draft[sweep.sketch];
    if (draft[index] === sweep && profile?.kind === 'sketch' && profile.profile === 'rectangle'
      && profile.id === sketch.id && profile.min === sketch.min && profile.max === sketch.max
      && profile.sideTags === sketch.sideTags && profile.holes?.length === 1 && profile.holes[0].length === 4) {
      const [hole] = profile.holes;
      if (hole.every(({ kind, start: [x, y] }, i) => kind === 'line' && finite(x) && y === points[i][1]
        && x === hole[sides[i][0] < 0 ? lowIndex : highIndex].start[0])) return profile;
    }
  };
  return {
    kind: 'number', key: rectangularSweepCavityWidthKey, label: 'Cavity width', unit: 'mm',
    get: draft => {
      const hole = owner(draft)?.holes?.[0];
      const low = hole?.[lowIndex].start[0], high = hole?.[highIndex].start[0];
      return finite(low) && finite(high) ? high - low : NaN;
    },
    set: (draft, width) => {
      const profile = owner(draft);
      if (!profile || !Number.isFinite(width) || width <= 0) return [...draft];
      const hole = points.map(([, y], i): LoopSegment => ({ kind: 'line', start: [center + sides[i][0] * width / 2, y] }));
      return draft.map((node, i) => i === sweep.sketch ? { ...profile, holes: [hole] } : node);
    },
  };
}

export const pairedRacetrackCavityDepthKey = 'cavity2AxialDepth';

/** Move only the second cavity's web-facing wall; keep its opposite wall fixed. */
export function pairedRacetrackCavityDepthField(nodes: readonly ModelNode[], index: number): EditField | undefined {
  const sweep = nodes[index];
  if (sweep?.kind !== 'sweep-curve' || sweep.mode !== 'exact' || sweep.suppressed || sweep.held !== undefined
    || !Number.isSafeInteger(sweep.sketch) || sweep.sketch < 0 || sweep.sketch >= index
    || !sweep.path || !Array.isArray(sweep.path.knots) || !Array.isArray(sweep.path.weights)
    || !Array.isArray(sweep.path.controlPoints) || !racetrackPathPattern(sweep.path)
    || !sweep.path.controlPoints.every(point => Array.isArray(point) && point.length === 3 && point.every(finite))
    || !sweep.path.weights.every(finite) || !sweep.path.knots.every((value, i, knots) => finite(value) && (!i || value >= knots[i - 1]))
    || !(sweep.path.knots[2] < sweep.path.knots[13])) return;
  const sketch = nodes[sweep.sketch];
  if (sketch?.kind !== 'sketch' || sketch.profile !== 'rectangle' || sketch.suppressed || sketch.held !== undefined
    || sketch.association || sketch.on || sketch.pocketFloor || sketch.outline
    || sketch.regions?.length || sketch.holeOutlines?.length || !Array.isArray(sketch.holes) || sketch.holes.length !== 2
    || !Array.isArray(sketch.min) || sketch.min.length !== 2 || !Array.isArray(sketch.max) || sketch.max.length !== 2
    || ![...sketch.min, ...sketch.max].every(finite)
    || nodes.some((node, i) => i !== index && parentsOf(node).includes(sweep.sketch))) return;
  const bounds = sketch.holes.map(hole => {
    if (!Array.isArray(hole) || hole.length !== 4 || hole.some(segment => !segment || segment.kind !== 'line'
      || Object.keys(segment).sort().join(',') !== 'kind,start' || !Array.isArray(segment.start)
      || segment.start.length !== 2 || !segment.start.every(finite))) return;
    const points = hole.map(segment => [...segment.start] as [number, number]);
    const low = [0, 1].map(axis => Math.min(...points.map(point => point[axis])));
    const high = [0, 1].map(axis => Math.max(...points.map(point => point[axis])));
    if (new Set(points.map(point => point.join(','))).size !== 4
      || low.some((value, axis) => !(Number(sketch.min[axis]) < value && value < high[axis] && high[axis] < Number(sketch.max[axis])))
      || points.some((point, i) => point.some((value, axis) => value !== low[axis] && value !== high[axis])
        || point.filter((value, axis) => value !== points[(i + 1) % 4][axis]).length !== 1)) return;
    return { points, low, high };
  });
  const [first, second] = bounds;
  if (!first || !second) return;
  const tolerance = 8 * Number.EPSILON * Math.max(1, ...[...sketch.min, ...sketch.max].map(value => Math.abs(Number(value))));
  const axes = [0, 1].filter(axis => {
    const radial = 1 - axis;
    return (first.high[axis] < second.low[axis] || second.high[axis] < first.low[axis])
      && bounds.every(box => box && Math.abs(box.low[radial] + box.high[radial]
        - Number(sketch.min[radial]) - Number(sketch.max[radial])) <= tolerance);
  });
  if (axes.length !== 1) return;
  const axis = axes[0], radial = 1 - axis;
  const towardLow = first.high[axis] < second.low[axis];
  const moving = towardLow ? second.low[axis] : second.high[axis];
  const anchor = towardLow ? second.high[axis] : second.low[axis];
  const movingIndices = second.points.flatMap((point, i) => point[axis] === moving ? [i] : []);
  const outerBounds = [...sketch.min, ...sketch.max];
  const owner = (draft: readonly ModelNode[]) => {
    const profile = draft[sweep.sketch];
    if (draft[index] !== sweep || profile?.kind !== 'sketch' || profile.profile !== 'rectangle'
      || Object.keys(profile).some(key => key !== 'holes' && profile[key as keyof typeof profile] !== sketch[key as keyof typeof sketch])
      || Object.keys(sketch).some(key => key !== 'holes' && profile[key as keyof typeof profile] !== sketch[key as keyof typeof sketch])
      || !Array.isArray(profile.holes) || profile.holes.length !== 2 || profile.holes[0] !== sketch.holes![0]
      || !Array.isArray(profile.holes[1]) || profile.holes[1].length !== 4
      || [...profile.min, ...profile.max].some((value, i) => value !== outerBounds[i])
      || profile.holes[0].length !== 4 || profile.holes[0].some((segment, i) => segment?.kind !== 'line'
        || Object.keys(segment).sort().join(',') !== 'kind,start' || !Array.isArray(segment.start)
        || segment.start.length !== 2 || segment.start.some((value, axis) => value !== first.points[i][axis]))
      || draft.some((node, i) => i !== index && parentsOf(node).includes(sweep.sketch))) return;
    const hole = profile.holes[1], wall = hole[movingIndices[0]]?.start?.[axis];
    if (!finite(wall)) return;
    if (hole.every((segment, i) => segment && segment.kind === 'line' && Object.keys(segment).sort().join(',') === 'kind,start'
      && Array.isArray(segment.start) && segment.start.length === 2 && segment.start[radial] === second.points[i][radial]
      && segment.start[axis] === (movingIndices.includes(i) ? wall : anchor))) return profile;
  };
  return {
    kind: 'number', key: pairedRacetrackCavityDepthKey, label: 'Cavity 2 axial depth', unit: 'mm',
    get: draft => {
      const hole = owner(draft)?.holes?.[1];
      const wall = hole?.[movingIndices[0]].start[axis];
      return finite(wall) ? (towardLow ? anchor - wall : wall - anchor) : NaN;
    },
    set: (draft, depth) => {
      const profile = owner(draft);
      if (!profile || !finite(depth) || depth <= 0) return [...draft];
      const wall = anchor + (towardLow ? -depth : depth);
      if (!finite(wall) || wall === anchor) return [...draft];
      const hole = second.points.map((point, i): LoopSegment => ({ kind: 'line', start: axis === 0
        ? [movingIndices.includes(i) ? wall : anchor, point[1]] : [point[0], movingIndices.includes(i) ? wall : anchor] }));
      return draft.map((node, i) => i === sweep.sketch ? { ...profile, holes: [profile.holes![0], hole] } : node);
    },
  };
}
