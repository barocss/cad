import type { Brep, ProjectedXY } from '@barocss/cad';
import type { ProjectedFill } from './fill-visibility.js';

export interface ProjectionFillSelection { bodyIndex: number; face?: string; color: string }
/** Effective final colors, retained even when every selected face is occluded. */
export interface FillSelectionReceipt { bodyIndex: number; faces: readonly string[]; color: string; item?: string }
export interface ResolvedFillSelections { faceColors: readonly ReadonlyMap<string, string>[]; receipts: FillSelectionReceipt[] }
export function fillColor(color: unknown): string {
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Fill color must be an opaque #rrggbb value.');
  return color.toLowerCase();
}
/** Native face selectors accept an exact face ID or unambiguous persistent name. */
export function fillFaces(brep: Brep, face: unknown): Brep['faces'] {
  if (face === undefined) {
    if (!brep.faces.length) throw new Error('The fill selection has no area faces.');
    return brep.faces;
  }
  if (typeof face !== 'string' || !face.length) throw new Error('Fill face must be a nonempty native face ID or name.');
  const matches = brep.faces.filter(candidate => candidate.id === face || candidate.name === face);
  if (matches.length !== 1) throw new Error(matches.length ? `Fill face ${face} is ambiguous.` : `Fill face ${face} does not exist.`);
  return matches;
}
export function resolveFillSelections(breps: readonly Brep[], selections: readonly ProjectionFillSelection[] | undefined): ResolvedFillSelections | undefined {
  if (selections === undefined) return undefined;
  if (!Array.isArray(selections)) throw new Error('Fills must be an array of selections.');
  if (!selections.length) return undefined;
  const faceColors = breps.map(() => new Map<string, string>());
  for (const selection of selections) {
    if (!selection || typeof selection !== 'object' || !Number.isInteger(selection.bodyIndex) || selection.bodyIndex < 0 || selection.bodyIndex >= breps.length) throw new Error('Fill bodyIndex must identify an input B-rep.');
    const color = fillColor(selection.color);
    for (const face of fillFaces(breps[selection.bodyIndex], selection.face)) faceColors[selection.bodyIndex].set(face.id, color);
  }
  const receipts: FillSelectionReceipt[] = [];
  breps.forEach((brep, bodyIndex) => {
    const groups = new Map<string, string[]>();
    for (const face of brep.faces) {
      const color = faceColors[bodyIndex].get(face.id);
      if (color === undefined) continue;
      const faces = groups.get(color) ?? []; faces.push(face.id); groups.set(color, faces);
    }
    for (const [color, faces] of groups) receipts.push({ bodyIndex, faces, color });
  });
  return { faceColors, receipts };
}

/** Validate and normalize convex render polygons so SVG winding and CPU fans agree. */
export function checkedProjectedFills(fills: readonly ProjectedFill[]): readonly ProjectedFill[] {
  if (!Array.isArray(fills)) throw new Error('Projected fills must be an array.');
  let work = 0;
  return fills.map(fill => {
    if (!fill || !Array.isArray(fill.polygons)) throw new Error('Projected fill polygons must be an array.');
    const color = fillColor(fill.color);
    const polygons = fill.polygons.map((polygon: readonly ProjectedXY[]) => {
      if (!Array.isArray(polygon) || polygon.length < 3 || polygon.length > 256 || !polygon.every(point => Array.isArray(point) && point.length === 2 && point.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e12))) throw new Error('Projected fill polygons require 3 to 256 finite XY vertices.');
      const origin = polygon[0]; let area = 0;
      for (let i = 1; i + 1 < polygon.length; i++) area += (polygon[i][0] - origin[0]) * (polygon[i + 1][1] - origin[1]) - (polygon[i][1] - origin[1]) * (polygon[i + 1][0] - origin[0]);
      if (!Number.isFinite(area) || area === 0) throw new Error('Projected fill polygons must have nonzero area.');
      const points = area > 0 ? polygon : [...polygon].reverse();
      for (let i = 0; i < points.length; i++) {
        const a = points[i], b = points[(i + 1) % points.length], dx = b[0] - a[0], dy = b[1] - a[1];
        for (let j = 0; j < points.length; j++) {
          if (++work > 16000000) throw new Error('Projected fill polygon validation budget exceeded.');
          if (j !== i && a[0] === points[j][0] && a[1] === points[j][1]) throw new Error('Projected fill polygons cannot repeat vertices.');
          const point = points[j], px = point[0] - a[0], py = point[1] - a[1], first = dx * py, second = dy * px;
          // Clipped vertices can differ by one coordinate ULP. Include subtraction error at their original world magnitude.
          const error = 64 * Number.EPSILON * ((Math.abs(b[0]) + Math.abs(a[0])) * Math.abs(py) + Math.abs(dx) * (Math.abs(point[1]) + Math.abs(a[1])) + (Math.abs(b[1]) + Math.abs(a[1])) * Math.abs(px) + Math.abs(dy) * (Math.abs(point[0]) + Math.abs(a[0])) + Math.abs(first) + Math.abs(second));
          if (first - second < -error) throw new Error('Projected fill polygons must be convex and non-self-intersecting.');
        }
      }
      return points;
    });
    return { color, polygons };
  });
}
