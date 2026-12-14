/**
 * Shared deterministic adversarial 2D/3D geometry, B-Rep topology, and numerical
 * boundary fixtures for `@barocss/cad` unit and integration tests.
 *
 * Covers the 5-Pillar Adversarial Rigor Matrix (`.agents/skills/cad-kernel-rigor/SKILL.md`):
 *   - Non-convex centroid-outside 2D profiles (`makeLShapePolygon2D`)
 *   - Non-star-shaped empty-kernel 2D profiles (`makeUShapePolygon2D`)
 *   - High-aspect-ratio (`>= 10:1`) slender profiles (`makeSlenderRect2D`)
 *   - Explicit clockwise winding reversal (`makeCwPolygon2D`)
 *   - Coplanar concentric annular open sheet (`makeHollowTubeSheet`)
 *   - Closed solid with non-adjacent inner-hole faces (`makeThroughHolePlate`)
 *   - Multi-shell disjoint open sheet B-Rep (`makeTwoDisjointOpenCups`)
 *   - `(k + 0.5) * tol +/- eps` cell-boundary vertex pairs (`makeHalfCellShift`)
 *   - Non-finite & degenerate numeric sentinel inputs (`makeNonFiniteValues`)
 */
import {
  buildBrep,
  emptyCadPart,
  evaluateCadPart,
} from '../../dist/index.js';

function evalFeatureBrep(features, outputId) {
  const res = evaluateCadPart({ ...emptyCadPart(), features });
  const out = res.outputs.find(o => o.id === outputId);
  if (!out || !out.brep) {
    throw new Error(`adversarial-fixtures: expected B-Rep output "${outputId}", got [${res.outputs.map(o => o.id).join(', ')}]`);
  }
  return out.brep;
}

function mergeSheetBreps(sheets, id = 'merged_adversarial_sheet') {
  const vertices = [];
  const edges = [];
  const shells = [];

  sheets.forEach((b, idx) => {
    const prefix = `s${idx}`;
    const loopById = new Map(b.loops.map(l => [l.id, l]));
    const coedgeById = new Map(b.coedges.map(c => [c.id, c]));

    for (const v of b.vertices) {
      vertices.push({
        id: `${prefix}_${v.id}`,
        point: [v.point[0], v.point[1], v.point[2]],
        tolerance: v.tolerance,
      });
    }
    for (const e of b.edges) {
      edges.push({
        id: `${prefix}_${e.id}`,
        curve: e.curve,
        vertices: [`${prefix}_${e.vertices[0]}`, `${prefix}_${e.vertices[1]}`],
        tolerance: e.tolerance,
      });
    }
    for (const sh of b.shells) {
      const shFaces = sh.faces.map(fid => {
        const f = b.faces.find(x => x.id === fid);
        return {
          id: `${prefix}_${f.id}`,
          ...(f.name ? { name: `${prefix}.${f.name}` } : {}),
          ...(f.color ? { color: f.color } : {}),
          ...(f.analytic ? { analytic: f.analytic } : {}),
          surface: f.surface,
          sense: f.sense,
          loops: f.loops.map(lid => {
            const lp = loopById.get(lid);
            return {
              kind: lp.kind,
              uses: lp.coedges.map(cid => {
                const ce = coedgeById.get(cid);
                return { edge: `${prefix}_${ce.edge}`, sense: ce.sense };
              }),
            };
          }),
        };
      });
      shells.push({ id: `${prefix}_${sh.id}`, closed: sh.closed, faces: shFaces });
    }
  });

  return buildBrep({
    source: { family: 'adversarial-fixture', id },
    vertices,
    edges,
    bodies: [{ id: `${id}_body`, kind: 'sheet', shells }],
    tolerance: 1e-4,
  });
}

/**
 * Signed 2D shoelace area (`> 0` for CCW, `< 0` for CW).
 * @param {readonly (readonly [number, number])[]} pts
 */
export function signedPolygonArea2D(pts) {
  let twoArea = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    twoArea += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * twoArea;
}

/**
 * Area-weighted 2D polygon centroid `[cx, cy]`.
 * @param {readonly (readonly [number, number])[]} pts
 */
export function polygonAreaCentroid2D(pts) {
  let sixArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const cross = a[0] * b[1] - b[0] * a[1];
    sixArea += cross;
    cx += (a[0] + b[0]) * cross;
    cy += (a[1] + b[1]) * cross;
  }
  const denom = 3 * sixArea;
  return [cx / denom, cy / denom];
}

/**
 * Non-convex CCW L-shaped 2D polygon whose area centroid `[95 / 7, 95 / 7]` (`~[13.571, 13.571]`)
 * lies strictly OUTSIDE the polygon (`x > 10 && y > 10` cutout quadrant).
 *
 * Outer span: `40 x 40 mm` with `10 mm` leg thickness; exact area = `700 mm^2`.
 */
export function makeLShapePolygon2D() {
  return [
    [0, 0],
    [40, 0],
    [40, 10],
    [10, 10],
    [10, 40],
    [0, 40],
  ];
}

/**
 * Non-star-shaped CCW U-channel 2D polygon with an empty star kernel
 * (no single interior point has unobstructed line-of-sight to every boundary vertex).
 *
 * Outer span: `60 x 50 mm`, wall/base thickness `10 mm`, inner slot `x in [10, 50], y in [10, 50]`;
 * exact area = `60 * 50 - 40 * 40 = 1400 mm^2`.
 */
export function makeUShapePolygon2D() {
  return [
    [0, 0],
    [60, 0],
    [60, 50],
    [50, 50],
    [50, 10],
    [10, 10],
    [10, 50],
    [0, 50],
  ];
}

/**
 * Reverses a 2D polygon loop to explicit clockwise (CW) winding (`signedPolygonArea2D < 0`).
 * If input is already CW, preserves CW winding cleanly without mutating the caller's array.
 *
 * @param {readonly (readonly [number, number])[]} pts
 */
export function makeCwPolygon2D(pts) {
  const copy = pts.map(p => [p[0], p[1]]);
  return signedPolygonArea2D(copy) > 0 ? copy.reverse() : copy;
}

/**
 * High-aspect-ratio (`10:1` by default) slender 2D rectangle.
 * Separates mean vertex height from maximum ridge height on tapered roofs/skeletons
 * and catches square-only (`1:1`) coincidences.
 *
 * @param {number} [width=100]
 * @param {number} [height=10]
 * @param {{ origin?: readonly [number, number]; winding?: 'ccw' | 'cw' }} [options]
 */
export function makeSlenderRect2D(width = 100, height = 10, options = {}) {
  const [ox, oy] = options.origin ?? [0, 0];
  const ccw = [
    [ox, oy],
    [ox + width, oy],
    [ox + width, oy + height],
    [ox, oy + height],
  ];
  return options.winding === 'cw' ? makeCwPolygon2D(ccw) : ccw;
}

/**
 * Open sheet B-Rep of a hollow cylindrical tube (`outerRadius = R`, `innerRadius = r`, `height = H`)
 * with top and bottom planar annular caps removed, leaving coplanar concentric circular boundary
 * openings at `z = 0` and `z = H`.
 *
 * When capped into a solid, exact enclosed volume is `Math.PI * (R * R - r * r) * H`.
 */
export function makeHollowTubeSheet(R = 20, r = 10, H = 50) {
  const baseFeatures = [
    { id: 'sk_out', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R },
    { id: 'cyl_out', kind: 'extrude', sketch: 'sk_out', height: H },
    { id: 'bore', kind: 'hole', target: 'cyl_out', face: 'cyl_out.top', center: [0, 0], radius: r },
  ];
  const boredSolid = evalFeatureBrep(baseFeatures, 'bore');
  const wallNames = boredSolid.faces
    .filter(f => f.analytic?.kind === 'cylinder')
    .map(f => f.name ?? f.id);

  return evalFeatureBrep([
    ...baseFeatures,
    { id: 'hollow_tube_sheet', kind: 'offset-surface', target: 'bore', faces: wallNames, distance: 0 },
  ], 'hollow_tube_sheet');
}

/**
 * Closed manifold solid B-Rep of a rectangular plate (`w x d x h`) with a centered circular
 * through-hole (`radius = holeR`), producing two non-adjacent planar faces (`plate.top`, `plate.bottom`)
 * that each carry an `inner` circular hole loop.
 *
 * Exact analytic volume = `(w * d - Math.PI * holeR * holeR) * h`.
 */
export function makeThroughHolePlate(w = 60, d = 40, h = 8, holeR = 6) {
  return evalFeatureBrep([
    { id: 'sk_plate', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
    { id: 'plate', kind: 'extrude', sketch: 'sk_plate', height: h },
    { id: 'through_hole', kind: 'hole', target: 'plate', face: 'plate.top', center: [w / 2, d / 2], radius: holeR },
  ], 'through_hole');
}

/**
 * Single open sheet `Brep` containing 2 spatially disjoint 5-face open-top cup shells:
 *   - Cup A: `[0, 10] x [0, 10] x [0, 12]` (open top at `z = 12`, enclosed volume when capped = `1200 mm^3`)
 *   - Cup B: `[40, 55] x [0, 10] x [0, 8]` (open top at `z = 8`, enclosed volume when capped = `1200 mm^3`)
 *
 * Total capped volume across both closed shells = `2400 mm^3`.
 */
export function makeTwoDisjointOpenCups() {
  const cupA = evalFeatureBrep([
    { id: 'sk_a', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
    { id: 'box_a', kind: 'extrude', sketch: 'sk_a', height: 12 },
    {
      id: 'cup_a',
      kind: 'offset-surface',
      target: 'box_a',
      faces: ['box_a.bottom', 'box_a.side0', 'box_a.side1', 'box_a.side2', 'box_a.side3'],
      distance: 0,
    },
  ], 'cup_a');

  const cupB = evalFeatureBrep([
    { id: 'sk_b', kind: 'sketch', profile: 'rectangle', min: [40, 0], max: [55, 10] },
    { id: 'box_b', kind: 'extrude', sketch: 'sk_b', height: 8 },
    {
      id: 'cup_b',
      kind: 'offset-surface',
      target: 'box_b',
      faces: ['box_b.bottom', 'box_b.side0', 'box_b.side1', 'box_b.side2', 'box_b.side3'],
      distance: 0,
    },
  ], 'cup_b');

  return mergeSheetBreps([cupA, cupB], 'two_disjoint_open_cups');
}

/**
 * Returns 3D point fixtures straddling the `(k + 0.5) * tol` rounding boundary AND the
 * `k * tol` floor cell boundary by `+/- eps` (`1e-9 mm` by default, well inside `tol`).
 *
 * - `roundBoundaryPair`: straddles `(k + 0.5) * tol` so naive `Math.round(x / tol)` maps them
 *   to different integer keys (`k` vs `k + 1`) even though their 3D distance is `2 * sqrt(3) * eps << tol`.
 * - `floorBoundaryPair`: straddles `k * tol` so naive single-cell `Math.floor(x / tol)` maps them
 *   to different integer keys (`k - 1` vs `k`) unless 27-neighbor (`{-1, 0, 1}^3`) lookup is performed.
 */
export function makeHalfCellShift(tol = 1e-4, { cellIndex = 10, eps = 1e-9 } = {}) {
  if (!(Number.isFinite(tol) && tol > 0)) {
    throw new RangeError(`makeHalfCellShift: tol must be finite and > 0, got ${tol}`);
  }
  const effectiveEps = Math.min(eps, tol * 0.01);
  const halfBoundary = (cellIndex + 0.5) * tol;
  const floorBoundary = cellIndex * tol;

  const pointMinus = [
    halfBoundary - effectiveEps,
    halfBoundary - effectiveEps,
    halfBoundary - effectiveEps,
  ];
  const pointPlus = [
    halfBoundary + effectiveEps,
    halfBoundary + effectiveEps,
    halfBoundary + effectiveEps,
  ];
  const floorMinus = [
    floorBoundary - effectiveEps,
    floorBoundary - effectiveEps,
    floorBoundary - effectiveEps,
  ];
  const floorPlus = [
    floorBoundary + effectiveEps,
    floorBoundary + effectiveEps,
    floorBoundary + effectiveEps,
  ];

  return {
    tol,
    eps: effectiveEps,
    halfBoundary,
    floorBoundary,
    pointMinus,
    pointPlus,
    roundBoundaryPair: [pointMinus, pointPlus],
    floorBoundaryPair: [floorMinus, floorPlus],
    euclideanDistance: Math.hypot(
      pointPlus[0] - pointMinus[0],
      pointPlus[1] - pointMinus[1],
      pointPlus[2] - pointMinus[2],
    ),
  };
}

/**
 * Frozen array of non-finite and boundary numeric values (`[NaN, Infinity, -Infinity, 0, -1]`)
 * that public dimension/tolerance admission guards must refuse cleanly with `BarocssError`.
 */
export function makeNonFiniteValues() {
  return Object.freeze([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -1]);
}
