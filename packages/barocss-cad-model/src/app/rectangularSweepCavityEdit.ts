import { parentsOf, type LoopSegment, type ModelNode } from '../engine/doc';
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
