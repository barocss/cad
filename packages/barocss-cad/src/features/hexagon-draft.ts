import { checkBrep, type Brep } from '../brep/brep-core.js';
import { add, dot, len, scale, sub, unit } from '../core/vec3.js';
import { CadNumericPolicy, geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { Point } from '../types.js';
import {
  admittedPrism, affineChart, coverAffineTrim, keepsPrismSection, meetPrismSupports, rebindPrismTrim, type PrismTrimFace,
} from './prism-wall-offset.js';

type Refuse = (code: 'GEOMETRY' | 'PARAMETER', detail: string) => never;

/** Turn a consecutive group or all six original wall supports about an interior horizontal plane. */
export function draftOriginalHexagonWalls(brep: Brep, names: readonly string[], neutral: number,
  angle: number, pull: 'z' | '-z', id: string, refuse: Refuse): Brep | undefined {
  const sideCount = 6;
  if (brep.faces.length !== sideCount + 2 || names.length < 2 || names.length > sideCount ||
    brep.coedges.some(use => !use.pcurve)) return;
  const prism = admittedPrism(brep);
  if (!prism) return;
  const { lower, upper, walls, caps } = prism;
  const previousSide = (i: number) => (i + sideCount - 1) % sideCount;
  const matches = names.map(name => walls.filter(wall => wall.face.original.name === name));
  if (matches.some(found => found.length !== 1)) return;
  const selected = new Set(matches.map(([wall]) => wall));
  if (selected.size !== names.length) return;
  if (selected.size < sideCount && walls.filter((wall, i) => selected.has(wall) && !selected.has(walls[previousSide(i)])).length !== 1) return;
  if (!(lower[0].point[2] < neutral && neutral < upper[0].point[2])) return;

  const slope = Math.tan(angle) * (pull === 'z' ? 1 : -1);
  const shiftAt = (z: number) => -(z - neutral) * slope;
  const parallel = () => refuse('GEOMETRY', 'Draft cannot intersect the selected and adjacent wall supports.');
  const sections = [lower, upper].map(corners => {
    const shift = shiftAt(corners[0].point[2]);
    const supports = walls.map(wall => selected.has(wall) ? { ...wall, origin: add(wall.origin, scale(wall.normal, shift)) } : wall);
    const points = corners.map(({ point }, i) => {
      const previous = previousSide(i);
      return selected.has(walls[previous]) || selected.has(walls[i])
        ? meetPrismSupports(supports[previous], supports[i], point, 0, parallel) : point;
    });
    return { corners, points, supports };
  });
  const extent = Math.max(prism.extent, geometryScaleMM(...sections.map(section => section.points)));
  if (!(extent <= CadNumericPolicy.coordinateAbs))
    return refuse('PARAMETER', 'The drafted hexagon exceeds the modeling coordinate range.');
  if (Math.abs(slope) * (upper[0].point[2] - lower[0].point[2]) <= linearToleranceMM(extent))
    return refuse('GEOMETRY', 'The angle is too small to move the selected hexagon walls.');
  // Both corner positions and signed support gaps vary affinely between the caps.
  if (sections.some(({ points, supports }) => !keepsPrismSection(points, supports, extent)))
    return refuse('GEOMETRY', 'The draft would collapse or cross a wall of the hexagonal section.');

  const moved = new Map<string, Point>();
  for (const { corners, points } of sections) for (const [i, vertex] of corners.entries()) {
    if (points[i] !== vertex.point) moved.set(vertex.id, points[i]);
  }
  const charts = new Map<PrismTrimFace, NonNullable<ReturnType<typeof affineChart>>>();
  const roundoff = 64 * Number.EPSILON * Math.max(1, extent);
  const fit = (face: (typeof caps)[number], wall?: (typeof walls)[number]) => {
    if (!face.corners.some(vertex => moved.has(vertex.id))) return;
    const sense = face.original.sense, tilted = wall && selected.has(wall) ? wall : undefined;
    const surface = face.chart.surface;
    const seed = tilted ? affineChart({ ...surface, controlPoints: surface.controlPoints.map(row =>
      row.map(point => add(point, scale(tilted.normal, shiftAt(point[2]))))) }, sense) : face.chart;
    const corners = face.corners.map(vertex => moved.get(vertex.id) ?? vertex.point);
    const chart = seed && coverAffineTrim(seed, sense, corners, roundoff);
    if (!chart) return refuse('GEOMETRY', 'Draft cannot preserve the planar supports and their trims.');
    if (tilted) {
      const [nx, ny] = tilted.normal, normal = unit([nx, ny, slope]);
      const poles = chart.surface.controlPoints.flat();
      const supportRoundoff = 64 * Number.EPSILON * Math.max(extent, geometryScaleMM(poles));
      if (len(sub(chart.normal, normal)) > 128 * Number.EPSILON ||
        poles.some(point => Math.abs(dot(sub(point, tilted.origin), tilted.normal) - shiftAt(point[2])) > supportRoundoff))
        return refuse('GEOMETRY', 'Draft cannot preserve a selected wall support.');
    }
    charts.set(face, chart);
  };
  for (const cap of caps) fit(cap);
  for (const wall of walls) fit(wall.face, wall);
  const result: Brep = { ...rebindPrismTrim(brep, moved, charts), source: { family: 'draft', id } };
  const report = checkBrep(result, { strict: true });
  if (!report.valid) return refuse('GEOMETRY', `The drafted hexagon is invalid: ${report.issues[0]}`);
  return result;
}
