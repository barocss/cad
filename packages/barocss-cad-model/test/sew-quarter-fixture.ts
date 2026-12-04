import { emptyDoc, type StudioDoc } from '../src/engine/doc';
import { surfacesSource } from '../src/engine/curveSource';

export function quarterHousing(): StudioDoc {
  type Point = [number, number, number];
  const arc = [[5, 0], [5, 5], [0, 5]];
  const weights = [[1, 1], [Math.SQRT1_2, Math.SQRT1_2], [1, 1]];
  const patch = (points: Point[][], rational = false) => ({
    points, degreeU: rational ? 2 : 1, degreeV: 1,
    knotsU: rational ? [0, 0, 0, 1, 1, 1] : [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
    weights: rational ? weights : [[1, 1], [1, 1]],
  });
  const wall = patch(arc.map(([x, y]) => [[x, y, -4], [x, y, 12]]), true);
  const cap = (z: number) => patch(arc.map(([x, y]) => [[0, 0, z], [x, y, z]]), true);
  const radial = (x: number, y: number) => patch([[[0, 0, 0], [0, 0, 8]], [[x, y, 0], [x, y, 8]]]);
  const sources = { housing: surfacesSource('Housing', [wall, cap(0), cap(8), radial(5, 0), radial(0, 5)]) };
  const objects = ['Radius wall', 'Bottom cap', 'Top cap', 'X wall', 'Y wall'].map((name, i) => ({
    id: 'face' + i, name, source: 'housing', geometry: 's' + (i + 1),
    ...(i === 0 ? { trims: [{ keep: 'inside' as const, uv: [[1, .75], [1, .25], [0, .25], [0, .75]] as [number, number][] }] } : {}),
  }));
  return { ...emptyDoc(), direct: { sources, objects } };
}
