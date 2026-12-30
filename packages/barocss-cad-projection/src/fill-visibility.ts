import { assertValidBrep, tessellateBrep } from '@barocss/cad/brep';
import { meshVolume, type Brep, type BrepProjection, type ProjectedXY } from '@barocss/cad';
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
  let head: number | null = 0, sequence = 1, residentReferences = 0;
  let grid: (number[] | null)[] | null = null;
  let seen = new Int32Array(32);
  let queryStamp = 0;
  let target: Bounds;
  const compareAsc = (a: number, b: number) => a - b;
  const cell = (value: number, min: number, max: number) => Math.max(0, Math.min(7, Math.floor((value - min) / (max - min) * 8)));
  const eachCell = (box: Bounds, action: (key: number) => void) => {
    const y0 = cell(box.y0, target.y0, target.y1), y1 = cell(box.y1, target.y0, target.y1);
    const x0 = cell(box.x0, target.x0, target.x1), x1 = cell(box.x1, target.x0, target.x1);
    for (let y = y0; y <= y1; y++) {
      const row = y * 8;
      for (let x = x0; x <= x1; x++) {
        visit();
        action(row + x);
      }
    }
  };
  const insert = (id: number, piece: RetainedPiece) => {
    const cells: number[] = [];
    piece.cells = cells;
    eachCell(bounds(piece.polygon), key => {
      let bucket = grid![key];
      if (!bucket) grid![key] = bucket = [];
      reference(1);
      residentReferences++;
      bucket.push(id);
      cells.push(key);
    });
  };
  const activate = () => {
    if (grid || pieces.size <= 8) return;
    target = bounds(initial);
    grid = new Array<number[] | null>(64).fill(null);
    for (const [id, piece] of pieces) insert(id, piece);
  };
  return {
    get size() { return pieces.size; },
    get(id: number) { return pieces.get(id)!.polygon; },
    query(box: Bounds): number[] {
      if (!grid) {
        const ids: number[] = [];
        for (const [id, piece] of pieces) {
          visit();
          const own = bounds(piece.polygon);
          if (own.x0 < box.x1 && own.x1 > box.x0 && own.y0 < box.y1 && own.y1 > box.y0) ids.push(id);
        }
        return ids;
      }
      if (sequence > seen.length) {
        let nextCap = seen.length;
        while (nextCap < sequence) nextCap *= 2;
        seen = new Int32Array(nextCap);
        queryStamp = 0;
      }
      if (++queryStamp === 0x7fffffff) {
        seen.fill(0);
        queryStamp = 1;
      }
      const stamp = queryStamp;
      const ids: number[] = [];
      eachCell(box, key => {
        const bucket = grid![key];
        if (!bucket) return;
        for (let i = 0; i < bucket.length; i++) {
          visit();
          const id = bucket[i];
          if (seen[id] !== stamp) {
            seen[id] = stamp;
            ids.push(id);
          }
        }
      });
      if (ids.length > 1) ids.sort(compareAsc);
      return ids;
    },
    replace(id: number, polygons: XY[][]) {
      const original = pieces.get(id)!;
      if (polygons.length === 1 && polygons[0] === original.polygon) return;
      if (grid) {
        const origCells = original.cells!;
        for (let ci = 0; ci < origCells.length; ci++) {
          const key = origCells[ci];
          visit();
          const bucket = grid[key]!;
          const idx = bucket.indexOf(id);
          if (idx >= 0) {
            const last = bucket.length - 1;
            if (idx !== last) bucket[idx] = bucket[last];
            bucket.pop();
          }
          reference(-1);
          residentReferences--;
          if (!bucket.length) grid[key] = null;
        }
      }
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
    dispose() { reference(-residentReferences); residentReferences = 0; grid = null; pieces.clear(); head = null; },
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
let _splitVals = new Float64Array(64);
function ensureSplitVals(n: number): Float64Array {
  if (n > _splitVals.length) _splitVals = new Float64Array(Math.max(n, _splitVals.length * 2));
  return _splitVals;
}
function subtract(polygon: XY[], occluder: readonly XY[], spend: (count: number) => void): XY[][] {
  let retained = polygon;
  const result: XY[][] = [];
  for (let i = 0; i < occluder.length && retained.length; i++) {
    const n = retained.length;
    spend(n);
    const a = occluder[i], b = occluder[(i + 1) % occluder.length];
    const ax = a[0], ay = a[1], dx = b[0] - ax, dy = b[1] - ay;
    const vals = ensureSplitVals(n);
    let inCount = 0;
    for (let k = 0; k < n; k++) {
      const point = retained[k];
      const first = dx * (point[1] - ay), second = dy * (point[0] - ax), value = first - second;
      const v = Math.abs(value) <= 64 * Number.EPSILON * (Math.abs(first) + Math.abs(second)) ? 0 : value;
      if (!Number.isFinite(v)) fail('NUMERIC', 'a clipping depth or half-plane overflowed.');
      vals[k] = v;
      if (v >= 0) inCount++;
    }
    // No point survives all occluder half-planes: it has no area intersection
    // with the original polygon. Earlier outside pieces must not partition an
    // unchanged polygon along unrelated tessellation edges.
    if (inCount === 0) return [polygon];
    if (inCount === n) {
      if (i === 0) {
        const compacted = compact(retained);
        if (!compacted.length) return [polygon];
        retained = compacted;
      }
      continue;
    }
    const inside: XY[] = [], outside: XY[] = [];
    for (let k = 0; k < n; k++) {
      const next = k + 1 < n ? k + 1 : 0;
      const pa = retained[k], pb = retained[next], av = vals[k], bv = vals[next];
      const ain = av >= 0, bin = bv >= 0;
      if (ain) inside.push(pa); else outside.push(pa);
      if (ain !== bin) {
        const t = av / (av - bv);
        const cx = pa[0] + (pb[0] - pa[0]) * t, cy = pa[1] + (pb[1] - pa[1]) * t;
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) fail('NUMERIC', 'a polygon crossing is not representable.');
        const crossing: XY = [cx, cy];
        inside.push(crossing); outside.push(crossing);
      }
    }
    const insideCompact = compact(inside);
    if (!insideCompact.length) return [polygon];
    const outsideCompact = compact(outside);
    if (outsideCompact.length) result.push(outsideCompact);
    retained = insideCompact;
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
  let lo0 = Infinity, lo1 = Infinity, lo2 = Infinity, hi0 = -Infinity, hi1 = -Infinity, hi2 = -Infinity;
  let magnitude = 1;
  let selectedColor: string | undefined, singleSelectedColor = true;
  for (let i = 0; i < input.length; i++) {
    const triangle = input[i];
    if (triangle.points.length !== 3) fail('INPUT', 'three projected vertices are required per triangle.');
    if (triangle.color !== undefined) {
      const color = colorOf(triangle.color);
      if (selectedColor === undefined) selectedColor = color;
      else if (color !== selectedColor) singleSelectedColor = false;
    } else singleSelectedColor = false;
    for (let k = 0; k < 3; k++) {
      const point = triangle.points[k];
      if (point.length !== 3) fail('INPUT', 'finite projected XYZ triangle vertices are required.');
      const x = point[0], y = point[1], z = point[2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) fail('INPUT', 'finite projected XYZ triangle vertices are required.');
      if (x < lo0) lo0 = x; if (x > hi0) hi0 = x;
      if (y < lo1) lo1 = y; if (y > hi1) hi1 = y;
      if (z < lo2) lo2 = z; if (z > hi2) hi2 = z;
      const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
      if (ax > magnitude) magnitude = ax;
      if (ay > magnitude) magnitude = ay;
      if (az > magnitude) magnitude = az;
    }
  }
  const ox = lo0 / 2 + hi0 / 2, oy = lo1 / 2 + hi1 / 2, oz = lo2 / 2 + hi2 / 2;
  const origin = [ox, oy, oz];
  const scale = Math.max(hi0 - lo0, hi1 - lo1, hi2 - lo2);
  if (!Number.isFinite(scale)) fail('NUMERIC', 'projected coordinate extent overflowed.');
  if (!(scale > 0)) return { fills: [], triangleCount: 0, polygonCount: 0 };
  const tolerance = 64 * Number.EPSILON * Math.max(1, magnitude / scale), triangles: Triangle[] = [];
  if (!Number.isFinite(tolerance)) fail('NUMERIC', 'projected depth precision is not representable.');
  // Shared exact existing normalization; the eligible path does not retain its returned objects.
  const normalizeTriangle = (entry: FillTriangle, index: number): Triangle | undefined => {
    const ep = entry.points, ep0 = ep[0], ep1 = ep[1], ep2 = ep[2];
    const p0x = (ep0[0] - ox) / scale, p0y = (ep0[1] - oy) / scale, z0v = (ep0[2] - oz) / scale;
    const p1x = (ep1[0] - ox) / scale, p1y = (ep1[1] - oy) / scale, z1v = (ep1[2] - oz) / scale;
    const p2x = (ep2[0] - ox) / scale, p2y = (ep2[1] - oy) / scale, z2v = (ep2[2] - oz) / scale;
    let determinant = (p1x - p0x) * (p2y - p0y) - (p1y - p0y) * (p2x - p0x);
    if (determinant === 0) return undefined; // An exactly edge-on projected triangle covers no area.
    if (!Number.isFinite(determinant)) fail('NUMERIC', 'a projected triangle area overflowed.');
    let points: [XY, XY, XY], z: [number, number, number];
    if (determinant < 0) {
      points = [[p0x, p0y], [p2x, p2y], [p1x, p1y]];
      z = [z0v, z2v, z1v];
      determinant = -determinant;
    } else {
      points = [[p0x, p0y], [p1x, p1y], [p2x, p2y]];
      z = [z0v, z1v, z2v];
    }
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

  const seenStamp = new Int32Array(triangles.length);
  let stamp = 0;
  const candBuf: number[] = [];
  const compareAsc = (a: number, b: number) => a - b;

  for (let ti = 0; ti < triangles.length; ti++) {
    const target = triangles[ti];
    if (!target.color || target.target === false) continue;
    const pieces = retainedPieces(target.points, bounds, visitPieceIndex, reservePieceReferences);
    const grid = gridFor(target.color);
    let candList: readonly number[] = candBuf;
    let candLen = 0;
    // Charge empty cell scans and duplicate references before filtering/deduplication.
    // Otherwise coincident same-color triangles can evade a later pair counter.
    if (grid.count && target.x1 > grid.x0 && target.x0 < grid.x1 && target.y1 > grid.y0 && target.y0 < grid.y1) {
      const gx0 = cellIndex(Math.max(target.x0, grid.x0), grid.x0, grid.w, grid.size);
      const gx1 = cellIndex(Math.min(target.x1, grid.x1), grid.x0, grid.w, grid.size);
      const gy0 = cellIndex(Math.max(target.y0, grid.y0), grid.y0, grid.h, grid.size);
      const gy1 = cellIndex(Math.min(target.y1, grid.y1), grid.y0, grid.h, grid.size);
      if (!grid.coarseCells && gx0 === gx1 && gy0 === gy1) {
        const cell = grid.cells[gy0 * grid.size + gx0];
        candidateVisits += 1 + cell.length;
        if (candidateVisits > limits.candidateVisits) fail('BUDGET', 'spatial candidate visit budget exceeded.');
        candList = cell;
        candLen = cell.length;
      } else {
        if (++stamp === 0x7fffffff) { seenStamp.fill(0); stamp = 1; }
        candBuf.length = 0;
        for (let y = gy0; y <= gy1; y++) for (let x = gx0; x <= gx1; x++) {
          if (++candidateVisits > limits.candidateVisits) fail('BUDGET', 'spatial candidate visit budget exceeded.');
          const cell = grid.cells[y * grid.size + x];
          for (let ci = 0; ci < cell.length; ci++) {
            if (++candidateVisits > limits.candidateVisits) fail('BUDGET', 'spatial candidate visit budget exceeded.');
            const index = cell[ci];
            if (seenStamp[index] !== stamp) { seenStamp[index] = stamp; candBuf.push(index); }
          }
        }
        if (grid.coarseCells) {
          const cx0 = cellIndex(Math.max(target.x0, grid.x0), grid.x0, grid.w, grid.coarseSize);
          const cx1 = cellIndex(Math.min(target.x1, grid.x1), grid.x0, grid.w, grid.coarseSize);
          const cy0 = cellIndex(Math.max(target.y0, grid.y0), grid.y0, grid.h, grid.coarseSize);
          const cy1 = cellIndex(Math.min(target.y1, grid.y1), grid.y0, grid.h, grid.coarseSize);
          for (let y = cy0; y <= cy1; y++) for (let x = cx0; x <= cx1; x++) {
            if (++candidateVisits > limits.candidateVisits) fail('BUDGET', 'spatial candidate visit budget exceeded.');
            const coarseCell: number[] = grid.coarseCells[y * grid.coarseSize + x];
            for (let ci = 0; ci < coarseCell.length; ci++) {
              if (++candidateVisits > limits.candidateVisits) fail('BUDGET', 'spatial candidate visit budget exceeded.');
              const index = coarseCell[ci];
              if (seenStamp[index] !== stamp) { seenStamp[index] = stamp; candBuf.push(index); }
            }
          }
        }
        candLen = candBuf.length;
        if (candLen > 1) candBuf.sort(compareAsc);
      }
    }
    const tp0x = target.points[0][0], tp0y = target.points[0][1], tz0 = target.z[0], tdu = target.du, tdv = target.dv;
    for (let ci = 0; ci < candLen; ci++) {
      const occluder = triangles[candList[ci]];
      if (occluder === target || occluder.color === target.color || occluder.z1 < target.z0 - tolerance || occluder.x0 >= target.x1 || occluder.x1 <= target.x0 || occluder.y0 >= target.y1 || occluder.y1 <= target.y0) continue;
      if (++pairs > limits.trianglePairs) fail('BUDGET', 'triangle-pair visibility budget exceeded.');
      const threshold = occluder.index < target.index ? -tolerance : tolerance;
      spend(3);
      const op = occluder.points, op0 = op[0], op1 = op[1], op2 = op[2];
      const v0 = depth(occluder, op0) - (tz0 + tdu * (op0[0] - tp0x) + tdv * (op0[1] - tp0y)) - threshold;
      const v1 = depth(occluder, op1) - (tz0 + tdu * (op1[0] - tp0x) + tdv * (op1[1] - tp0y)) - threshold;
      const v2 = depth(occluder, op2) - (tz0 + tdu * (op2[0] - tp0x) + tdv * (op2[1] - tp0y)) - threshold;
      if (!Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(v2)) fail('NUMERIC', 'a clipping depth or half-plane overflowed.');
      let footprint: XY[];
      let cover: Bounds;
      if (v0 < 0 && v1 < 0 && v2 < 0) continue;
      if (v0 >= 0 && v1 >= 0 && v2 >= 0) {
        if (polygonAreaSign(op) <= 0) continue;
        spend(3);
        footprint = op;
        cover = occluder;
      } else {
        const inside: XY[] = [];
        const vs0 = v0, vs1 = v1, vs2 = v2;
        const pts: readonly XY[] = op;
        const vs: readonly [number, number, number] = [vs0, vs1, vs2];
        for (let k = 0; k < 3; k++) {
          const next = k < 2 ? k + 1 : 0;
          const pa = pts[k], pb = pts[next], av = vs[k], bv = vs[next];
          const ain = av >= 0, bin = bv >= 0;
          if (ain) inside.push(pa);
          if (ain !== bin) {
            const t = av / (av - bv);
            const cx = pa[0] + (pb[0] - pa[0]) * t, cy = pa[1] + (pb[1] - pa[1]) * t;
            if (!Number.isFinite(cx) || !Number.isFinite(cy)) fail('NUMERIC', 'a polygon crossing is not representable.');
            inside.push([cx, cy]);
          }
        }
        footprint = compact(inside);
        if (!footprint.length) continue;
        cover = bounds(footprint);
      }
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
function isValidBrepTopology(brep: Brep): boolean {
  try {
    assertValidBrep(brep);
    return true;
  } catch {
    return false;
  }
}

function closedOutwardNative(brep: Brep, mesh: ReturnType<typeof tessellateBrep>): boolean {
  if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid' || brep.bodies[0].shells.length !== 1 || brep.shells.length !== 1 || !brep.shells[0].closed
    || /mesh|facet|triangle/i.test(brep.source.family) || brep.faces.some(face => face.surface.kind === 'facets' || /\.facet\d+$/.test(face.name ?? '')) || !isValidBrepTopology(brep)) return false;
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
    const pos = mesh.positions, vertCount = pos.length / 3;
    const r0 = r[0], r1 = r[1], r2 = r[2], u0 = u[0], u1 = u[1], u2 = u[2], t0 = t[0], t1 = t[1], t2 = t[2];
    const projected: [number, number, number][] = new Array(vertCount);
    for (let index = 0, o = 0; index < vertCount; index++, o += 3) {
      const x = pos[o], y = pos[o + 1], z = pos[o + 2];
      projected[index] = [x * r0 + y * r1 + z * r2, x * u0 + y * u1 + z * u2, x * t0 + y * t1 + z * t2];
    }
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
