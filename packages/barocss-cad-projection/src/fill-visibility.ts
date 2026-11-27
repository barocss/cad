import { tessellateBrep, type Brep, type BrepProjection, type ProjectedXY } from '@barocss/cad';

/** Opaque final-color unions. Each convex polygon is counter-clockwise in view coordinates.
 * These are visibility-clipped tessellation polygons, not exact curved face boundaries.
 */
export interface ProjectedFill { color: string; polygons: readonly (readonly ProjectedXY[])[] }
export interface FillVisibilityResult { fills: ProjectedFill[]; triangleCount: number; polygonCount: number }
export interface FillVisibilityOptions { segmentsPerQuarter?: number }
export class FillVisibilityError extends Error {
  constructor(readonly code: 'INPUT' | 'NUMERIC' | 'BUDGET', message: string) { super(`Fill visibility: ${message}`); this.name = 'FillVisibilityError'; }
}
type XY = [number, number];
export type FillDepthPoint = readonly [number, number, number];
/** Internal projected triangle entry point also makes depth-crossing tests independent of tessellation. */
export interface FillTriangle { points: readonly [FillDepthPoint, FillDepthPoint, FillDepthPoint]; color?: string }
export interface FillWorkLimits { triangles: number; gridReferences: number; indexVisits: number; candidateVisits: number; trianglePairs: number; fragments: number; vertices: number }
export const FILL_VISIBILITY_LIMITS: Readonly<FillWorkLimits> = Object.freeze({ triangles: 200000, gridReferences: 2000000, indexVisits: 2000000, candidateVisits: 4000000, trianglePairs: 2000000, fragments: 200000, vertices: 4000000 });
interface Triangle {
  points: [XY, XY, XY]; z: [number, number, number]; color?: string; index: number;
  x0: number; y0: number; x1: number; y1: number; z0: number; z1: number;
  du: number; dv: number;
}
const fail = (code: FillVisibilityError['code'], message: string): never => { throw new FillVisibilityError(code, message); };
const colorOf = (color: string): string => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : fail('INPUT', 'colors must be opaque #rrggbb values.');
function area(polygon: readonly XY[]): number {
  let sum = 0;
  const origin = polygon[0];
  for (let i = 1; i + 1 < polygon.length; i++) sum += (polygon[i][0] - origin[0]) * (polygon[i + 1][1] - origin[1]) - (polygon[i][1] - origin[1]) * (polygon[i + 1][0] - origin[0]);
  return sum;
}
function compact(polygon: XY[]): XY[] {
  const result: XY[] = [];
  for (const point of polygon) {
    const previous = result[result.length - 1];
    if (!previous || point[0] !== previous[0] || point[1] !== previous[1]) result.push(point);
  }
  if (result.length > 1 && result[0][0] === result[result.length - 1][0] && result[0][1] === result[result.length - 1][1]) result.pop();
  return result.length >= 3 && area(result) > 0 ? result : [];
}
/** Split a convex polygon by one affine half-plane, retaining identical shared crossing coordinates. */
function split(polygon: readonly XY[], value: (point: XY) => number): { inside: XY[]; outside: XY[] } {
  const inside: XY[] = [], outside: XY[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length], av = value(a), bv = value(b), ain = av >= 0, bin = bv >= 0;
    if (!Number.isFinite(av) || !Number.isFinite(bv)) fail('NUMERIC', 'a clipping depth or half-plane overflowed.');
    (ain ? inside : outside).push(a);
    if (ain !== bin) {
      const t = av / (av - bv), crossing: XY = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (!crossing.every(Number.isFinite)) fail('NUMERIC', 'a polygon crossing is not representable.');
      inside.push(crossing); outside.push(crossing);
    }
  }
  return { inside: compact(inside), outside: compact(outside) };
}
function subtract(polygon: XY[], occluder: readonly XY[], spend: (count: number) => void): XY[][] {
  let retained = polygon;
  const result: XY[][] = [];
  for (let i = 0; i < occluder.length && retained.length; i++) {
    spend(retained.length);
    const a = occluder[i], b = occluder[(i + 1) % occluder.length], dx = b[0] - a[0], dy = b[1] - a[1];
    const parts = split(retained, point => {
      const first = dx * (point[1] - a[1]), second = dy * (point[0] - a[0]), value = first - second;
      return Math.abs(value) <= 64 * Number.EPSILON * (Math.abs(first) + Math.abs(second)) ? 0 : value;
    });
    // No point survives all occluder half-planes: it has no area intersection
    // with the original polygon. Earlier outside pieces must not partition an
    // unchanged polygon along unrelated tessellation edges.
    if (!parts.inside.length) return [polygon];
    if (parts.outside.length) result.push(parts.outside);
    retained = parts.inside;
  }
  return result;
}
function workLimits(requested: Partial<FillWorkLimits>): FillWorkLimits {
  const result = { ...FILL_VISIBILITY_LIMITS, ...requested };
  for (const key of Object.keys(result) as (keyof FillWorkLimits)[]) if (!Number.isInteger(result[key]) || result[key] < 1 || result[key] > FILL_VISIBILITY_LIMITS[key]) fail('INPUT', `invalid ${key} work limit.`);
  return result;
}

/** Visible final-color unions against all opaque triangles, without painter-order assumptions.
 * Positive depth is nearer. Earlier input triangles own coplanar depth ties within a
 * 64-ULP coordinate-scaled band. Same selected colors may overlap safely in one
 * nonzero compound SVG path; unselected triangles always remain opaque occluders.
 */
export function visibleTriangleFills(input: readonly FillTriangle[], requestedLimits: Partial<FillWorkLimits> = {}): FillVisibilityResult {
  const limits = workLimits(requestedLimits);
  if (input.length > limits.triangles) fail('BUDGET', 'triangle budget exceeded.');
  if (!input.length) return { fills: [], triangleCount: 0, polygonCount: 0 };
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let magnitude = 1;
  for (const triangle of input) {
    if (triangle.points.length !== 3) fail('INPUT', 'three projected vertices are required per triangle.');
    if (triangle.color !== undefined) colorOf(triangle.color);
    for (const point of triangle.points) {
      if (point.length !== 3 || !point.every(Number.isFinite)) fail('INPUT', 'finite projected XYZ triangle vertices are required.');
      for (let axis = 0; axis < 3; axis++) { lo[axis] = Math.min(lo[axis], point[axis]); hi[axis] = Math.max(hi[axis], point[axis]); magnitude = Math.max(magnitude, Math.abs(point[axis])); }
    }
  }
  const origin = lo.map((value, axis) => value / 2 + hi[axis] / 2), scale = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  if (!Number.isFinite(scale)) fail('NUMERIC', 'projected coordinate extent overflowed.');
  if (!(scale > 0)) return { fills: [], triangleCount: 0, polygonCount: 0 };
  const tolerance = 64 * Number.EPSILON * Math.max(1, magnitude / scale), triangles: Triangle[] = [];
  if (!Number.isFinite(tolerance)) fail('NUMERIC', 'projected depth precision is not representable.');
  for (let index = 0; index < input.length; index++) {
    const entry = input[index], vertices = entry.points.map(point => point.map((value, axis) => (value - origin[axis]) / scale));
    let points: [XY, XY, XY] = vertices.map(point => [point[0], point[1]] as XY) as [XY, XY, XY], z: [number, number, number] = vertices.map(point => point[2]) as [number, number, number];
    let determinant = area(points);
    if (determinant === 0) continue; // An exactly edge-on projected triangle covers no area.
    if (!Number.isFinite(determinant)) fail('NUMERIC', 'a projected triangle area overflowed.');
    if (determinant < 0) { points = [points[0], points[2], points[1]]; z = [z[0], z[2], z[1]]; determinant = -determinant; }
    const dx1 = points[1][0] - points[0][0], dy1 = points[1][1] - points[0][1], dx2 = points[2][0] - points[0][0], dy2 = points[2][1] - points[0][1];
    const du = ((z[1] - z[0]) * dy2 - (z[2] - z[0]) * dy1) / determinant, dv = (dx1 * (z[2] - z[0]) - dx2 * (z[1] - z[0])) / determinant;
    if (!Number.isFinite(du) || !Number.isFinite(dv)) fail('NUMERIC', 'a projected triangle depth plane is not representable.');
    triangles.push({ points, z, color: entry.color === undefined ? undefined : colorOf(entry.color), index, du, dv,
      x0: Math.min(points[0][0], points[1][0], points[2][0]), y0: Math.min(points[0][1], points[1][1], points[2][1]),
      x1: Math.max(points[0][0], points[1][0], points[2][0]), y1: Math.max(points[0][1], points[1][1], points[2][1]), z0: Math.min(z[0], z[1], z[2]), z1: Math.max(z[0], z[1], z[2]) });
  }
  if (!triangles.length) return { fills: [], triangleCount: 0, polygonCount: 0 };
  const gridSize = Math.max(4, Math.min(64, Math.ceil(Math.sqrt(triangles.length / 4))));
  const xmin = (lo[0] - origin[0]) / scale, ymin = (lo[1] - origin[1]) / scale, width = (hi[0] - lo[0]) / scale, height = (hi[1] - lo[1]) / scale;
  const gx = (x: number) => Math.max(0, Math.min(gridSize - 1, Math.floor((x - xmin) / (width || 1) * gridSize))), gy = (y: number) => Math.max(0, Math.min(gridSize - 1, Math.floor((y - ymin) / (height || 1) * gridSize)));
  const grids = new Map<string, { cells: number[][]; count: number }>();
  let references = 0, indexVisits = 0, candidateVisits = 0;
  const gridFor = (color: string) => {
    const existing = grids.get(color); if (existing) return existing;
    const cells = Array.from({ length: gridSize * gridSize }, () => [] as number[]);
    let count = 0;
    for (let index = 0; index < triangles.length; index++) {
      if (++indexVisits > limits.indexVisits) fail('BUDGET', 'color-grid index visit budget exceeded.');
      const triangle = triangles[index]; if (triangle.color === color) continue;
      count++;
      for (let y = gy(triangle.y0); y <= gy(triangle.y1); y++) for (let x = gx(triangle.x0); x <= gx(triangle.x1); x++) {
        if (++references > limits.gridReferences) fail('BUDGET', 'spatial-grid reference budget exceeded.');
        cells[y * gridSize + x].push(index);
      }
    }
    const grid = { cells, count }; grids.set(color, grid); return grid;
  };
  const depth = (triangle: Triangle, point: XY) => triangle.z[0] + triangle.du * (point[0] - triangle.points[0][0]) + triangle.dv * (point[1] - triangle.points[0][1]);
  let pairs = 0, verticesSpent = 0, fragmentsSpent = 0, polygonCount = 0;
  const spend = (count: number) => { verticesSpent += count; if (verticesSpent > limits.vertices) fail('BUDGET', 'polygon vertex work budget exceeded.'); };
  const polygonBounds = new WeakMap<XY[], { x0: number; y0: number; x1: number; y1: number }>();
  const bounds = (polygon: XY[]) => {
    const existing = polygonBounds.get(polygon); if (existing) return existing;
    spend(polygon.length);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const point of polygon) { x0 = Math.min(x0, point[0]); y0 = Math.min(y0, point[1]); x1 = Math.max(x1, point[0]); y1 = Math.max(y1, point[1]); }
    const result = { x0, y0, x1, y1 }; polygonBounds.set(polygon, result); return result;
  };
  const grouped = new Map<string, XY[][]>();
  for (const target of triangles) {
    if (!target.color) continue;
    let pieces: XY[][] = [target.points];
    const candidates = new Set<number>(), grid = gridFor(target.color);
    // Charge empty cell scans and duplicate references before filtering/deduplication.
    // Otherwise coincident same-color triangles can evade a later pair counter.
    if (grid.count) for (let y = gy(target.y0); y <= gy(target.y1); y++) for (let x = gx(target.x0); x <= gx(target.x1); x++) {
      if (++candidateVisits > limits.candidateVisits) fail('BUDGET', 'spatial candidate visit budget exceeded.');
      for (const index of grid.cells[y * gridSize + x]) {
        if (++candidateVisits > limits.candidateVisits) fail('BUDGET', 'spatial candidate visit budget exceeded.');
        candidates.add(index);
      }
    }
    for (const index of [...candidates].sort((a, b) => triangles[a].index - triangles[b].index)) {
      const occluder = triangles[index];
      if (occluder === target || occluder.color === target.color || occluder.z1 < target.z0 - tolerance || occluder.x0 >= target.x1 || occluder.x1 <= target.x0 || occluder.y0 >= target.y1 || occluder.y1 <= target.y0) continue;
      if (++pairs > limits.trianglePairs) fail('BUDGET', 'triangle-pair visibility budget exceeded.');
      const threshold = occluder.index < target.index ? -tolerance : tolerance;
      spend(3);
      const footprint = split(occluder.points, point => depth(occluder, point) - depth(target, point) - threshold).inside;
      if (!footprint.length) continue;
      const cover = bounds(footprint);
      const next: XY[][] = [];
      for (const piece of pieces) {
        spend(1); // Charge every piece visit, including bounds-only rejections.
        const box = bounds(piece);
        if (box.x0 >= cover.x1 || box.x1 <= cover.x0 || box.y0 >= cover.y1 || box.y1 <= cover.y0) { next.push(piece); continue; }
        const remaining = subtract(piece, footprint, spend);
        if (remaining.length !== 1 || remaining[0] !== piece) fragmentsSpent += remaining.length;
        if (fragmentsSpent > limits.fragments) fail('BUDGET', 'polygon-fragment budget exceeded.');
        for (const polygon of remaining) next.push(polygon);
      }
      pieces = next;
      if (!pieces.length) break;
    }
    if (!pieces.length) continue;
    let polygons = grouped.get(target.color); if (!polygons) grouped.set(target.color, polygons = []);
    for (const piece of pieces) {
      spend(piece.length);
      const polygon = piece.map(point => [origin[0] + point[0] * scale, origin[1] + point[1] * scale] as XY);
      if (!polygon.every(point => point.every(Number.isFinite))) fail('NUMERIC', 'an output polygon is not representable.');
      const signedArea = area(polygon);
      if (!Number.isFinite(signedArea)) fail('NUMERIC', 'an output polygon area is not representable.');
      if (signedArea === 0) continue; // Rounded-back coordinates cover exactly no represented area.
      if (signedArea < 0) polygon.reverse();
      polygonCount++;
      if (polygonCount > limits.fragments) fail('BUDGET', 'output polygon budget exceeded.');
      polygons.push(compact(polygon));
    }
  }
  return { fills: Array.from(grouped, ([color, polygons]) => ({ color, polygons })).filter(fill => fill.polygons.length), triangleCount: triangles.length, polygonCount };
}

/** Every prepared native face is opaque, whether or not selected for a color. */
export function projectFillVisibility(breps: readonly Brep[], basis: Pick<BrepProjection, 'right' | 'up' | 'toward'>, faceColors: readonly ReadonlyMap<string, string>[], options: FillVisibilityOptions = {}): FillVisibilityResult {
  if (faceColors.length !== breps.length) fail('INPUT', 'face-color maps must be parallel to the input B-reps.');
  for (const vector of [basis.right, basis.up, basis.toward]) if (vector.length !== 3 || !vector.every(Number.isFinite)) fail('INPUT', 'a finite projection basis is required.');
  const triangles: FillTriangle[] = [];
  for (let bodyIndex = 0; bodyIndex < breps.length; bodyIndex++) {
    const brep = breps[bodyIndex], colors = faceColors[bodyIndex], ids = new Set(brep.faces.map(face => face.id));
    for (const [face, color] of colors) { if (!ids.has(face)) fail('INPUT', `body ${bodyIndex} has no native face ${face}.`); colorOf(color); }
    const mesh = tessellateBrep(brep, { segmentsPerQuarter: options.segmentsPerQuarter ?? 12 });
    const projected = Array.from({ length: mesh.positions.length / 3 }, (_, index): [number, number, number] => {
      const x = mesh.positions[index * 3], y = mesh.positions[index * 3 + 1], z = mesh.positions[index * 3 + 2];
      const dot = (vector: readonly number[]) => x * vector[0] + y * vector[1] + z * vector[2];
      return [dot(basis.right), dot(basis.up), dot(basis.toward)];
    });
    for (const face of mesh.faces) for (let index = face.indexOffset; index < face.indexOffset + face.indexCount; index += 3) {
      if (triangles.length >= FILL_VISIBILITY_LIMITS.triangles) fail('BUDGET', 'triangle budget exceeded.');
      triangles.push({ points: [projected[mesh.indices[index]], projected[mesh.indices[index + 1]], projected[mesh.indices[index + 2]]], color: colors.get(face.faceId) });
    }
  }
  return visibleTriangleFills(triangles);
}
