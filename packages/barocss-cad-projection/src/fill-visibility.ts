import { checkBrep, meshVolume, tessellateBrep, type Brep, type BrepProjection, type ProjectedXY } from '@barocss/cad';
import { polygonAreaSign, roundedZeroAreaHull, removeExactPolygonSpurs } from './polygon-area.js';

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
export interface FillTriangle {
  points: readonly [FillDepthPoint, FillDepthPoint, FillDepthPoint]; color?: string;
  /** Internal native-solid qualification can disable a target, never its opacity. */
  target?: false;
  /** Internal verified closed uniform-color solid back faces are strictly behind same-color front faces. */
  occluder?: false;
}
export interface FillWorkLimits { triangles: number; gridReferences: number; indexVisits: number; candidateVisits: number; trianglePairs: number; fragments: number; vertices: number }
// Dense native gear-cap clipping was measured at 14.66m vertex operations and
// 12.60m spatial visits for a 56-part fixture. 16m bounds that CPU work separately
// from resident grid references, triangle counts and fragment storage.
// Measured Wheel input:404464 triangles and202380 output polygons. Other work caps remain unchanged.
export const FILL_VISIBILITY_LIMITS: Readonly<FillWorkLimits> = Object.freeze({ triangles: 500000, gridReferences: 2000000, indexVisits: 2000000, candidateVisits: 16000000, trianglePairs: 2000000, fragments: 250000, vertices: 16000000 });
interface Triangle {
  points: [XY, XY, XY]; z: [number, number, number]; color?: string; target?: false; occluder?: false; index: number;
  x0: number; y0: number; x1: number; y1: number; z0: number; z1: number;
  du: number; dv: number;
}
interface Bounds { x0: number; y0: number; x1: number; y1: number }
interface RetainedPiece { polygon: XY[]; previous: number | null; next: number | null; cells?: number[] }
/** A persistent index for the current target's disjoint retained pieces.
 * Small cases keep their original short scan. A linked list preserves the old
 * replacement/output order; deleted records and cell references are removed.
 */
function retainedPieces(initial: XY[], bounds: (polygon: XY[]) => Bounds, visit: () => void, reference: (change: number) => void) {
  const pieces = new Map<number, RetainedPiece>([[0, { polygon: initial, previous: null, next: null }]]);
  let head: number | null = 0, sequence = 1, residentReferences = 0, grid: Map<number, Set<number>> | null = null, target: Bounds;
  const cell = (value: number, min: number, max: number) => Math.max(0, Math.min(7, Math.floor((value - min) / (max - min) * 8)));
  const eachCell = (box: Bounds, action: (key: number) => void) => {
    for (let y = cell(box.y0, target.y0, target.y1); y <= cell(box.y1, target.y0, target.y1); y++) for (let x = cell(box.x0, target.x0, target.x1); x <= cell(box.x1, target.x0, target.x1); x++) { visit(); action(y * 8 + x); }
  };
  const insert = (id: number, piece: RetainedPiece) => {
    piece.cells = [];
    eachCell(bounds(piece.polygon), key => {
      let bucket = grid!.get(key); if (!bucket) grid!.set(key, bucket = new Set());
      reference(1); residentReferences++;
      bucket.add(id); piece.cells!.push(key);
    });
  };
  const activate = () => {
    if (grid || pieces.size <= 8) return;
    target = bounds(initial); grid = new Map();
    for (const [id, piece] of pieces) insert(id, piece);
  };
  return {
    get size() { return pieces.size; },
    get(id: number) { return pieces.get(id)!.polygon; },
    query(box: Bounds): number[] {
      if (!grid) {
        const ids: number[] = [];
        for (const [id, piece] of pieces) {
          visit(); const own = bounds(piece.polygon);
          if (own.x0 < box.x1 && own.x1 > box.x0 && own.y0 < box.y1 && own.y1 > box.y0) ids.push(id);
        }
        return ids;
      }
      const ids = new Set<number>();
      eachCell(box, key => { for (const id of grid!.get(key) ?? []) { visit(); ids.add(id); } });
      return [...ids].sort((a, b) => a - b);
    },
    replace(id: number, polygons: XY[][]) {
      const original = pieces.get(id)!;
      if (polygons.length === 1 && polygons[0] === original.polygon) return;
      if (grid) for (const key of original.cells!) { visit(); const bucket = grid.get(key)!; bucket.delete(id); reference(-1); residentReferences--; if (!bucket.size) grid.delete(key); }
      pieces.delete(id);
      let previous = original.previous;
      for (const polygon of polygons) {
        const nextId = sequence++, piece: RetainedPiece = { polygon, previous, next: null };
        pieces.set(nextId, piece);
        if (previous === null) head = nextId; else pieces.get(previous)!.next = nextId;
        if (grid) insert(nextId, piece);
        previous = nextId;
      }
      if (previous === null) head = original.next; else pieces.get(previous)!.next = original.next;
      if (original.next !== null) pieces.get(original.next)!.previous = previous;
      activate();
    },
    *polygons(): Generator<XY[]> {
      let id = head;
      while (id !== null) { const piece = pieces.get(id)!; yield piece.polygon; id = piece.next; }
    },
    dispose() { reference(-residentReferences); residentReferences = 0; grid?.clear(); pieces.clear(); head = null; },
  };
}
const fail = (code: FillVisibilityError['code'], message: string): never => { throw new FillVisibilityError(code, message); };
const colorOf = (color: string): string => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : fail('INPUT', 'colors must be opaque #rrggbb values.');
function area(polygon: readonly XY[]): number {
  let sum = 0;
  const origin = polygon[0];
  for (let i = 1; i + 1 < polygon.length; i++) sum += (polygon[i][0] - origin[0]) * (polygon[i + 1][1] - origin[1]) - (polygon[i][1] - origin[1]) * (polygon[i + 1][0] - origin[0]);
  return sum;
}
function distinctConsecutive(polygon: XY[]): XY[] {
  const result: XY[] = [];
  for (const point of polygon) {
    const previous = result[result.length - 1];
    if (!previous || point[0] !== previous[0] || point[1] !== previous[1]) result.push(point);
  }
  if (result.length > 1 && result[0][0] === result[result.length - 1][0] && result[0][1] === result[result.length - 1][1]) result.pop();
  return result;
}
function convexWithinClipRoundoff(points: readonly XY[], spend: (count: number) => void): boolean {
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length], dx = b[0] - a[0], dy = b[1] - a[1];
    for (let j = 0; j < points.length; j++) {
      spend(1);
      const point = points[j], px = point[0] - a[0], py = point[1] - a[1], first = dx * py, second = dy * px;
      const error = 64 * Number.EPSILON * ((Math.abs(b[0]) + Math.abs(a[0])) * Math.abs(py) + Math.abs(dx) * (Math.abs(point[1]) + Math.abs(a[1])) + (Math.abs(b[1]) + Math.abs(a[1])) * Math.abs(px) + Math.abs(dy) * (Math.abs(point[0]) + Math.abs(a[0])) + Math.abs(first) + Math.abs(second));
      if (first - second < -error) return false;
    }
  }
  return true;
}
function monotoneHull(points: readonly XY[], spend: (count: number) => void): XY[] {
  const turn = (a: XY, b: XY, c: XY) => { spend(3); return polygonAreaSign([a, b, c]); };
  const sorted = [...points].sort((p, q) => { spend(1); return p[0] - q[0] || p[1] - q[1]; });
  const distinct = sorted.filter((point, i) => !i || point[0] !== sorted[i - 1][0] || point[1] !== sorted[i - 1][1]);
  if (distinct.length < 3) return [];
  const lower: XY[] = [], upper: XY[] = [];
  for (const point of distinct) {
    while (lower.length > 1 && turn(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
    lower.push(point);
  }
  for (let i = distinct.length - 1; i >= 0; i--) {
    const point = distinct[i];
    while (upper.length > 1 && turn(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop(); upper.pop();
  const hull = lower.concat(upper);
  return hull.length >= 3 && polygonAreaSign(hull) !== 0 ? hull : [];
}
function compact(polygon: XY[]): XY[] {
  const result = distinctConsecutive(polygon);
  return result.length >= 3 && area(result) > 0 && polygonAreaSign(result) > 0 ? result : [];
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
  let selectedColor: string | undefined, singleSelectedColor = true;
  for (const triangle of input) {
    if (triangle.points.length !== 3) fail('INPUT', 'three projected vertices are required per triangle.');
    if (triangle.color !== undefined) {
      const color = colorOf(triangle.color);
      if (selectedColor === undefined) selectedColor = color;
      else if (color !== selectedColor) singleSelectedColor = false;
    } else singleSelectedColor = false;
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
  // Shared exact existing normalization; the eligible path does not retain its returned objects.
  const normalizeTriangle = (entry: FillTriangle, index: number): Triangle | undefined => {
    const vertices = entry.points.map(point => point.map((value, axis) => (value - origin[axis]) / scale));
    let points: [XY, XY, XY] = vertices.map(point => [point[0], point[1]] as XY) as [XY, XY, XY], z: [number, number, number] = vertices.map(point => point[2]) as [number, number, number];
    let determinant = area(points);
    if (determinant === 0) return undefined; // An exactly edge-on projected triangle covers no area.
    if (!Number.isFinite(determinant)) fail('NUMERIC', 'a projected triangle area overflowed.');
    if (determinant < 0) { points = [points[0], points[2], points[1]]; z = [z[0], z[2], z[1]]; determinant = -determinant; }
    const dx1 = points[1][0] - points[0][0], dy1 = points[1][1] - points[0][1], dx2 = points[2][0] - points[0][0], dy2 = points[2][1] - points[0][1];
    const du = ((z[1] - z[0]) * dy2 - (z[2] - z[0]) * dy1) / determinant, dv = (dx1 * (z[2] - z[0]) - dx2 * (z[1] - z[0])) / determinant;
    if (!Number.isFinite(du) || !Number.isFinite(dv)) fail('NUMERIC', 'a projected triangle depth plane is not representable.');
    return { points, z, color: entry.color === undefined ? undefined : colorOf(entry.color), target: entry.target, occluder: entry.occluder, index, du, dv,
      x0: Math.min(points[0][0], points[1][0], points[2][0]), y0: Math.min(points[0][1], points[1][1], points[2][1]),
      x1: Math.max(points[0][0], points[1][0], points[2][0]), y1: Math.max(points[0][1], points[1][1], points[2][1]), z0: Math.min(z[0], z[1], z[2]), z1: Math.max(z[0], z[1], z[2]) };
  };
  let normalizedCount = 0, hasActiveTarget = false;
  // Validate EVERY normalized depth plane before output work, including inactive targets.
  // This preserves the old precedence of a late numeric error over an earlier output budget.
  for (let index = 0; index < input.length; index++) {
    const triangle = normalizeTriangle(input[index], index);
    if (!triangle) continue;
    normalizedCount++;
    if (triangle.color && triangle.target !== false) hasActiveTarget = true;
    if (!singleSelectedColor) triangles.push(triangle);
  }
  if (!normalizedCount) return { fills: [], triangleCount: 0, polygonCount: 0 };
  const targetBounds = new Map<string, Bounds>();
  if (!singleSelectedColor) {
    for (const triangle of triangles) {
      if (!triangle.color || triangle.target === false) continue;
      const box = targetBounds.get(triangle.color);
      if (box) {
        if (triangle.x0 < box.x0) box.x0 = triangle.x0;
        if (triangle.y0 < box.y0) box.y0 = triangle.y0;
        if (triangle.x1 > box.x1) box.x1 = triangle.x1;
        if (triangle.y1 > box.y1) box.y1 = triangle.y1;
      } else {
        targetBounds.set(triangle.color, { x0: triangle.x0, y0: triangle.y0, x1: triangle.x1, y1: triangle.y1 });
      }
    }
  }
  interface ColorGrid {
    cells: number[][];
    coarseCells: number[][] | null;
    coarseSize: number;
    count: number;
    size: number;
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    w: number;
    h: number;
  }
  const grids = new Map<string, ColorGrid>();
  let references = 0, livePieceReferences = 0, indexVisits = 0, candidateVisits = 0;
  const visitColorIndex = () => { if (++indexVisits > limits.indexVisits) fail('BUDGET', 'color-grid index visit budget exceeded.'); };
  const cellIndex = (value: number, min: number, span: number, size: number) =>
    Math.max(0, Math.min(size - 1, Math.floor((value - min) / (span || 1) * size)));
  const gridFor = (color: string): ColorGrid => {
    const existing = grids.get(color); if (existing) return existing;
    const tb = targetBounds.get(color);
    const relevant: number[] = [];
    let ox0 = Infinity, oy0 = Infinity, ox1 = -Infinity, oy1 = -Infinity;
    for (let index = 0; index < triangles.length; index++) {
      visitColorIndex();
      const triangle = triangles[index];
      if (triangle.color === color || triangle.occluder === false) continue;
      if (tb && (triangle.x1 <= tb.x0 || triangle.x0 >= tb.x1 || triangle.y1 <= tb.y0 || triangle.y0 >= tb.y1)) continue;
      relevant.push(index);
      if (triangle.x0 < ox0) ox0 = triangle.x0;
      if (triangle.y0 < oy0) oy0 = triangle.y0;
      if (triangle.x1 > ox1) ox1 = triangle.x1;
      if (triangle.y1 > oy1) oy1 = triangle.y1;
    }
    if (!relevant.length) {
      const empty: ColorGrid = { cells: [], coarseCells: null, coarseSize: 1, count: 0, size: 1, x0: 0, y0: 0, x1: 0, y1: 0, w: 1, h: 1 };
      grids.set(color, empty);
      return empty;
    }
    const x0 = tb ? Math.max(tb.x0, ox0) : ox0;
    const y0 = tb ? Math.max(tb.y0, oy0) : oy0;
    const x1 = tb ? Math.min(tb.x1, ox1) : ox1;
    const y1 = tb ? Math.min(tb.y1, oy1) : oy1;
    const w = x1 - x0 || 1, h = y1 - y0 || 1;
    const maxGrid = relevant.length > 16384 ? 256 : 64;
    const size = Math.max(4, Math.min(maxGrid, Math.ceil(Math.sqrt(relevant.length / 4))));
    const coarseSize = size > 16 ? 16 : 0;
    const cells = Array.from({ length: size * size }, () => [] as number[]);
    let coarseCells: number[][] | null = null;
    for (let i = 0; i < relevant.length; i++) {
      const index = relevant[i], triangle = triangles[index];
      const gx0 = cellIndex(Math.max(triangle.x0, x0), x0, w, size), gx1 = cellIndex(Math.min(triangle.x1, x1), x0, w, size);
      const gy0 = cellIndex(Math.max(triangle.y0, y0), y0, h, size), gy1 = cellIndex(Math.min(triangle.y1, y1), y0, h, size);
      // Route wide spanning occluders (e.g. large planar caps) to a coarse 16x16 tier so tiny
      // curved-surface triangles keep fine 256x256 spatial locality without inflating references.
      if (coarseSize > 0 && (gx1 - gx0 + 1) * (gy1 - gy0 + 1) > 16) {
        if (!coarseCells) coarseCells = Array.from({ length: coarseSize * coarseSize }, () => [] as number[]);
        const cx0 = cellIndex(Math.max(triangle.x0, x0), x0, w, coarseSize), cx1 = cellIndex(Math.min(triangle.x1, x1), x0, w, coarseSize);
        const cy0 = cellIndex(Math.max(triangle.y0, y0), y0, h, coarseSize), cy1 = cellIndex(Math.min(triangle.y1, y1), y0, h, coarseSize);
        for (let y = cy0; y <= cy1; y++) for (let x = cx0; x <= cx1; x++) {
          if (++references + livePieceReferences > limits.gridReferences) fail('BUDGET', 'spatial-grid reference budget exceeded.');
          coarseCells[y * coarseSize + x].push(index);
        }
        continue;
      }
      for (let y = gy0; y <= gy1; y++) for (let x = gx0; x <= gx1; x++) {
        if (++references + livePieceReferences > limits.gridReferences) fail('BUDGET', 'spatial-grid reference budget exceeded.');
        cells[y * size + x].push(index);
      }
    }
    const grid: ColorGrid = { cells, coarseCells, coarseSize, count: relevant.length, size, x0, y0, x1, y1, w, h };
    grids.set(color, grid);
    return grid;
  };
  const depth = (triangle: Triangle, point: XY) => triangle.z[0] + triangle.du * (point[0] - triangle.points[0][0]) + triangle.dv * (point[1] - triangle.points[0][1]);
  let pairs = 0, verticesSpent = 0, fragmentsSpent = 0, polygonCount = 0;
  const spend = (count: number) => { verticesSpent += count; if (verticesSpent > limits.vertices) fail('BUDGET', 'polygon vertex work budget exceeded.'); };
  const polygonBounds = new WeakMap<XY[], Bounds>();
  const bounds = (polygon: XY[]) => {
    const existing = polygonBounds.get(polygon); if (existing) return existing;
    spend(polygon.length);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const point of polygon) { x0 = Math.min(x0, point[0]); y0 = Math.min(y0, point[1]); x1 = Math.max(x1, point[0]); y1 = Math.max(y1, point[1]); }
    const result = { x0, y0, x1, y1 }; polygonBounds.set(polygon, result); return result;
  };
  const visitPieceIndex = () => { if (++candidateVisits > limits.candidateVisits) fail('BUDGET', 'retained-piece spatial visit budget exceeded.'); };
  const reservePieceReferences = (change: number) => {
    livePieceReferences += change;
    if (livePieceReferences < 0) fail('NUMERIC', 'retained-piece reference accounting is inconsistent.');
    if (references + livePieceReferences > limits.gridReferences) fail('BUDGET', 'resident spatial-grid reference budget exceeded.');
  };
  // Both routes share the original world mapping, hull/spur predicates and output charges.
  const appendPolygon = (piece: XY[], polygons: XY[][]) => {
    spend(piece.length);
    let polygon = distinctConsecutive(piece.map(point => [origin[0] + point[0] * scale, origin[1] + point[1] * scale] as XY));
    if (!polygon.every(point => point.every(Number.isFinite))) fail('NUMERIC', 'an output polygon is not representable.');
    let sign = polygonAreaSign(polygon);
    if (sign === 0) {
      // Multiply/add rounding can turn a microscopically thin convex piece
      // into a bowtie with cancelling signed area but two nonempty lobes.
      // Certify its convex source and preserve the represented vertex hull;
      // omit only genuinely collinear returned coordinates.
      try { polygon = roundedZeroAreaHull(piece, polygon, spend); }
      catch (cause) {
        if (cause instanceof RangeError) {
          if (convexWithinClipRoundoff(piece, spend)) {
            polygon = monotoneHull(polygon, spend);
          } else {
            fail('NUMERIC', cause.message);
          }
        } else {
          throw cause;
        }
      }
      if (!polygon.length) return;
      sign = polygonAreaSign(polygon);
      if (sign === 0) fail('NUMERIC', 'a noncollinear output hull has no represented area.');
    }
    // Preserve the source/world pairing of the preceding zero-area hull proof.
    // Only afterward cancel exact retraced output edges; no area-bearing loop is dropped.
    polygon = removeExactPolygonSpurs(polygon, spend);
    if (polygon.length < 3) fail('NUMERIC', 'nonzero fill collapsed during exact spur cancellation.');
    if (sign < 0) polygon.reverse();
    // Clipping or world-map rounding near zero can leave a sub-ULP concave kink (e.g. 1e-20 mm
    // next to an axis-aligned corner) on a convex clipped polygon. Repair only if an adjacent
    // turn is strictly negative; strictly convex polygons stay byte-identical.
    if (polygon.length > 3) {
      let hasReflex = false;
      for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i], b = polygon[(i + 1) % polygon.length], c = polygon[(i + 2) % polygon.length];
        if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < 0) { hasReflex = true; break; }
      }
      if (hasReflex) {
        polygon = monotoneHull(polygon, spend);
        if (!polygon.length) return;
      }
    }
    polygonCount++;
    if (polygonCount > limits.fragments) fail('BUDGET', 'output polygon budget exceeded.');
    polygons.push(polygon);
  };
  const grouped = new Map<string, XY[][]>();
  if (singleSelectedColor && selectedColor !== undefined) {
    // A single defined normalized color has no differently-colored or unselected occluder.
    // Preserve the old grid's full index charge even though its cells would all be empty.
    if (!hasActiveTarget) return { fills: [], triangleCount: normalizedCount, polygonCount };
    for (let index = 0; index < normalizedCount; index++) visitColorIndex();
    const polygons: XY[][] = [];
    grouped.set(selectedColor, polygons);
    // A second pass streams one active target at a time; no normalized Triangle array is retained.
    for (let index = 0; index < input.length; index++) {
      if (input[index].target === false) continue;
      const target = normalizeTriangle(input[index], index);
      if (target) appendPolygon(target.points, polygons);
    }
    return { fills: Array.from(grouped, ([color, polygons]) => ({ color, polygons })).filter(fill => fill.polygons.length), triangleCount: normalizedCount, polygonCount };
  }

  for (const target of triangles) {
    if (!target.color || target.target === false) continue;
    const pieces = retainedPieces(target.points, bounds, visitPieceIndex, reservePieceReferences);
    const candidates = new Set<number>(), grid = gridFor(target.color);
    // Charge empty cell scans and duplicate references before filtering/deduplication.
    // Otherwise coincident same-color triangles can evade a later pair counter.
    if (grid.count && target.x1 > grid.x0 && target.x0 < grid.x1 && target.y1 > grid.y0 && target.y0 < grid.y1) {
      const gx0 = cellIndex(Math.max(target.x0, grid.x0), grid.x0, grid.w, grid.size);
      const gx1 = cellIndex(Math.min(target.x1, grid.x1), grid.x0, grid.w, grid.size);
      const gy0 = cellIndex(Math.max(target.y0, grid.y0), grid.y0, grid.h, grid.size);
      const gy1 = cellIndex(Math.min(target.y1, grid.y1), grid.y0, grid.h, grid.size);
      for (let y = gy0; y <= gy1; y++) for (let x = gx0; x <= gx1; x++) {
        if (++candidateVisits > limits.candidateVisits) fail('BUDGET', 'spatial candidate visit budget exceeded.');
        for (const index of grid.cells[y * grid.size + x]) {
          if (++candidateVisits > limits.candidateVisits) fail('BUDGET', 'spatial candidate visit budget exceeded.');
          candidates.add(index);
        }
      }
      if (grid.coarseCells) {
        const cx0 = cellIndex(Math.max(target.x0, grid.x0), grid.x0, grid.w, grid.coarseSize);
        const cx1 = cellIndex(Math.min(target.x1, grid.x1), grid.x0, grid.w, grid.coarseSize);
        const cy0 = cellIndex(Math.max(target.y0, grid.y0), grid.y0, grid.h, grid.coarseSize);
        const cy1 = cellIndex(Math.min(target.y1, grid.y1), grid.y0, grid.h, grid.coarseSize);
        for (let y = cy0; y <= cy1; y++) for (let x = cx0; x <= cx1; x++) {
          if (++candidateVisits > limits.candidateVisits) fail('BUDGET', 'spatial candidate visit budget exceeded.');
          for (const index of grid.coarseCells[y * grid.coarseSize + x]) {
            if (++candidateVisits > limits.candidateVisits) fail('BUDGET', 'spatial candidate visit budget exceeded.');
            candidates.add(index);
          }
        }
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
      for (const id of pieces.query(cover)) {
        const piece = pieces.get(id);
        spend(1); // Charge every piece visit, including bounds-only rejections.
        const box = bounds(piece);
        if (box.x0 >= cover.x1 || box.x1 <= cover.x0 || box.y0 >= cover.y1 || box.y1 <= cover.y0) continue;
        const remaining = subtract(piece, footprint, spend);
        if (remaining.length !== 1 || remaining[0] !== piece) fragmentsSpent += remaining.length;
        if (fragmentsSpent > limits.fragments) fail('BUDGET', 'polygon-fragment budget exceeded.');
        pieces.replace(id, remaining);
      }
      if (!pieces.size) break;
    }
    if (!pieces.size) { pieces.dispose(); continue; }
    let polygons = grouped.get(target.color); if (!polygons) grouped.set(target.color, polygons = []);
    for (const piece of pieces.polygons()) {
      appendPolygon(piece, polygons);
    }
    pieces.dispose();
  }
  return { fills: Array.from(grouped, ([color, polygons]) => ({ color, polygons })).filter(fill => fill.polygons.length), triangleCount: triangles.length, polygonCount };
}

/** A coherent, embedded single-shell solid has two global orientations; reliably
 * positive signed volume chooses the outward one. Native B-rep face senses and
 * tessellateBrep's winding contract preserve it, including orientation-reversing
 * transforms. Unknown/raw mesh winding, open/multiple shells and uncertain volume
 * deliberately keep the ordinary two-sided visibility path.
 */
function closedOutwardNative(brep: Brep, mesh: ReturnType<typeof tessellateBrep>): boolean {
  if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid' || brep.bodies[0].shells.length !== 1 || brep.shells.length !== 1 || !brep.shells[0].closed
    || /mesh|facet|triangle/i.test(brep.source.family) || brep.faces.some(face => face.surface.kind === 'facets' || /\.facet\d+$/.test(face.name ?? '')) || !checkBrep(brep).valid) return false;
  if (!mesh.positions.length) return false;
  const centered = new Float64Array(mesh.positions.length), origin = mesh.positions.subarray(0, 3);
  let span = 0;
  for (let index = 0; index < centered.length; index++) { centered[index] = mesh.positions[index] - origin[index % 3]; span = Math.max(span, Math.abs(centered[index])); }
  const volume = meshVolume(centered, mesh.indices), uncertainty = 64 * Number.EPSILON * Math.max(1, mesh.indices.length) * span * span * span;
  return Number.isFinite(volume) && Number.isFinite(uncertainty) && volume > uncertainty;
}
function strictlyBackFacing(a: FillDepthPoint, b: FillDepthPoint, c: FillDepthPoint): boolean {
  const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - a[0], vy = c[1] - a[1], first = ux * vy, second = uy * vx;
  const magnitude = Math.max(Math.abs(a[0]), Math.abs(a[1]), Math.abs(b[0]), Math.abs(b[1]), Math.abs(c[0]), Math.abs(c[1]));
  const uncertainty = 64 * Number.EPSILON * (Math.abs(first) + Math.abs(second) + magnitude * (Math.abs(ux) + Math.abs(uy) + Math.abs(vx) + Math.abs(vy)));
  return first - second < -uncertainty;
}

interface PreparedBrepMesh {
  readonly mesh: ReturnType<typeof tessellateBrep>;
  readonly outward: boolean;
}
const preparedBrepMeshes = new WeakMap<Brep, Map<number, PreparedBrepMesh>>();
export function preparedMeshFor(brep: Brep, segmentsPerQuarter: number): PreparedBrepMesh {
  let byQuality = preparedBrepMeshes.get(brep);
  if (!byQuality) preparedBrepMeshes.set(brep, byQuality = new Map());
  let entry = byQuality.get(segmentsPerQuarter);
  if (!entry) {
    const mesh = tessellateBrep(brep, { segmentsPerQuarter });
    entry = { mesh, outward: closedOutwardNative(brep, mesh) };
    byQuality.set(segmentsPerQuarter, entry);
  }
  return entry;
}

/** Every prepared native face is opaque, whether or not selected for a color. */
export function projectFillVisibility(breps: readonly Brep[], basis: Pick<BrepProjection, 'right' | 'up' | 'toward'>, faceColors: readonly ReadonlyMap<string, string>[], options: FillVisibilityOptions = {}): FillVisibilityResult {
  if (faceColors.length !== breps.length) fail('INPUT', 'face-color maps must be parallel to the input B-reps.');
  for (const vector of [basis.right, basis.up, basis.toward]) if (vector.length !== 3 || !vector.every(Number.isFinite)) fail('INPUT', 'a finite projection basis is required.');
  const r = basis.right, u = basis.up, t = basis.toward;
  const determinantTerms = [r[0] * u[1] * t[2], -r[0] * u[2] * t[1], r[1] * u[2] * t[0], -r[1] * u[0] * t[2], r[2] * u[0] * t[1], -r[2] * u[1] * t[0]];
  const determinant = determinantTerms.reduce((sum, value) => sum + value, 0), determinantUncertainty = 64 * Number.EPSILON * determinantTerms.reduce((sum, value) => sum + Math.abs(value), 0);
  const rightHanded = determinant > determinantUncertainty;
  const segmentsPerQuarter = options.segmentsPerQuarter ?? 12;
  const triangles: FillTriangle[] = [];
  for (let bodyIndex = 0; bodyIndex < breps.length; bodyIndex++) {
    const brep = breps[bodyIndex], colors = faceColors[bodyIndex], ids = new Set(brep.faces.map(face => face.id));
    for (const [face, color] of colors) { if (!ids.has(face)) fail('INPUT', `body ${bodyIndex} has no native face ${face}.`); colorOf(color); }
    const { mesh, outward } = preparedMeshFor(brep, segmentsPerQuarter);
    const projected = Array.from({ length: mesh.positions.length / 3 }, (_, index): [number, number, number] => {
      const x = mesh.positions[index * 3], y = mesh.positions[index * 3 + 1], z = mesh.positions[index * 3 + 2];
      const dot = (vector: readonly number[]) => x * vector[0] + y * vector[1] + z * vector[2];
      return [dot(basis.right), dot(basis.up), dot(basis.toward)];
    });
    const nativeFrontOnly = rightHanded && colors.size > 0 && outward;
    // On a verified closed outward solid whose faces all share one uniform color (or are
    // uniformly unselected), every strictly back-facing triangle is strictly behind a same-color
    // front-facing triangle of the same solid and can be skipped as an occluder.
    let uniformBodyColor = rightHanded && outward && brep.faces.length > 0;
    if (uniformBodyColor) {
      const first = colors.get(brep.faces[0].id);
      for (let fi = 1; fi < brep.faces.length; fi++) {
        if (colors.get(brep.faces[fi].id) !== first) { uniformBodyColor = false; break; }
      }
    }
    for (const face of mesh.faces) for (let index = face.indexOffset; index < face.indexOffset + face.indexCount; index += 3) {
      if (triangles.length >= FILL_VISIBILITY_LIMITS.triangles) fail('BUDGET', 'triangle budget exceeded.');
      const points: FillTriangle['points'] = [projected[mesh.indices[index]], projected[mesh.indices[index + 1]], projected[mesh.indices[index + 2]]];
      const back = (nativeFrontOnly || uniformBodyColor) && strictlyBackFacing(...points);
      triangles.push({
        points,
        color: colors.get(face.faceId),
        target: nativeFrontOnly && back ? false : undefined,
        occluder: uniformBodyColor && back ? false : undefined,
      });
    }
  }
  return visibleTriangleFills(triangles);
}
