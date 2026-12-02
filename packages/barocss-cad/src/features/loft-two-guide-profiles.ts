import { BrepError, buildBrep, checkBrep, lineCurve, type Brep, type BrepFace, type BrepFaceInput, type BrepLoopInput } from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { glueAtSharedFace } from '../brep/brep-glue.js';
import { combineMassProperties, solidMassFromIntegrals, type MassProperties } from '../brep/solid-mass.js';
import { unsupportedSIInertia } from '../brep/mass-si.js';
import { gauss } from '../core/quadrature.js';
import type { Curve, Point } from '../types.js';
import { buildProfileLoop, capSurface, ExtrudedProfileLimits, type ProfileSegmentInput, type XY } from './extruded-profile-solid.js';
import { loftFramePoint, type LoftCommonFrame } from './loft-common-frame.js';
import { splitQuadraticGuideExact, staysInSlab } from './loft-three-section-two-guides.js';
import { twoGuideRectangle } from './loft-two-guide-rectangle.js';
import type { LoftInput, LoftSectionInput } from './loft.js';

export type TwoGuideProfileFamily = 'rectangle' | 'conic' | 'polygon' | 'mixed';
type BuiltLoft = { brep: Brep; mass: (density: number) => MassProperties };
type Fail = (reason: string) => never;
type Controls = [Point, Point, Point];
type GuideReader = (value: unknown, index: number) => Controls;
interface Bezier2D { readonly p: readonly XY[]; readonly w: readonly number[] }
type Piece2D =
  | { readonly kind: 'line'; readonly a: XY; readonly b: XY }
  | { readonly kind: 'arc'; readonly c: XY; readonly r: number; readonly t0: number; readonly dt: number };

const linearKnots = [0, 0, 1, 1], quadraticKnots = [0, 0, 0, 1, 1, 1], cubicKnots = [0, 0, 0, 0, 1, 1, 1, 1];
const QUARTER_WEIGHT = Math.SQRT1_2;
const G5 = gauss(5), G6 = gauss(6), G7 = gauss(7), G8 = gauss(8), G24 = gauss(24);
const limit = ExtrudedProfileLimits.coordinateMM;
const minLength = ExtrudedProfileLimits.minimumLengthMM;
const minRadius = ExtrudedProfileLimits.minimumRadiusMM;
const SHAPE_EPS = 1e-12;

const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const pointInRange = (p: readonly number[]): boolean => p.length === 3 && p.every(x => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= limit);
const turn = (a: XY, b: XY, c: XY) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

function minimumOnSpan(f: (t: number) => number): number {
  const y0 = f(0), ym = f(0.5), y1 = f(1), A = 2 * (y1 + y0 - 2 * ym), B = y1 - y0 - A;
  const t = A > 0 ? -B / (2 * A) : -1;
  return Math.min(y0, y1, t > 0 && t < 1 ? f(t) : Infinity);
}

function elevateQuadratic([start, middle, end]: Controls): [Point, Point, Point, Point] {
  const inner = (p: Point): Point => p.map((x, i) => x + (middle[i] - x) * (2 / 3)) as Point;
  return [start, inner(start), inner(end), end];
}

function add3(a: Point, b: Point): Point { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function sub3(a: Point, b: Point): Point { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function scale3(a: Point, s: number): Point { return [a[0] * s, a[1] * s, a[2] * s]; }
function mid3(a: Point, b: Point): Point { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]; }

function edge(id: string, curve: Curve, a: string, b: string, left: string, right: string) {
  return { id, curve, vertices: [a, b] as [string, string], name: [left, right].sort().join('|') };
}

function sideUse(face: string, edgeId: string, sense: 'forward' | 'reversed', start: XY, end: XY): BrepLoopInput['uses'][number] {
  return { edge: edgeId, sense, pcurve: lineCurve(`uv_${face}_${edgeId}`, [...start, 0], [...end, 0]) };
}

function capPcurve(face: string, edgeId: string, curve: Curve, bounds: { min: XY; max: XY }, up: boolean): Curve {
  const [x0, y0] = bounds.min, [x1, y1] = bounds.max, dx = x1 - x0, dy = y1 - y0;
  const controlPoints = curve.controlPoints.map((p): Point => {
    const u = (p[0] - x0) / dx, v = (p[1] - y0) / dy;
    return up ? [u, v, 0] : [v, u, 0];
  });
  return { kind: 'curve', id: `uv_${face}_${edgeId}`, degree: curve.degree, knots: [...curve.knots], controlPoints, weights: [...curve.weights] };
}

function readHeight(section: LoftSectionInput, fail: Fail): number {
  if (!section || Object.hasOwn(section, 'frame') || typeof section.z !== 'number' || !Number.isFinite(section.z) || Math.abs(section.z) > limit)
    return fail(`need finite z heights within ±${limit} mm on all sections`);
  return section.z;
}

function isAxisAlignedRectangle(profile: LoftSectionInput['profile']): boolean {
  if (!Array.isArray(profile) || profile.length !== 4 || !Array.from(profile).every(seg => seg?.kind === 'line')) return false;
  try {
    const loop = buildProfileLoop(profile as readonly ProfileSegmentInput[]), { min, max } = loop.bounds;
    const positions: XY[] = [min, [max[0], min[1]], max, [min[0], max[1]]];
    const start = loop.segments.findIndex(seg => seg.start[0] === min[0] && seg.start[1] === min[1]);
    return start >= 0 && positions.every((p, i) => p[0] === loop.segments[(start + i) % 4].start[0] && p[1] === loop.segments[(start + i) % 4].start[1]);
  } catch { return false; }
}

function isConicProfile(profile: LoftSectionInput['profile']): boolean {
  if (!Array.isArray(profile)) return profile !== null && typeof profile === 'object' && 'kind' in profile && profile.kind === 'ellipse';
  return profile.length === 1 && profile[0]?.kind === 'arc';
}

function isPolygonProfile(profile: LoftSectionInput['profile']): boolean {
  return Array.isArray(profile) && profile.length >= 3 && Array.from(profile).every(seg => seg?.kind === 'line');
}

function isMixedProfile(profile: LoftSectionInput['profile']): boolean {
  return Array.isArray(profile) && profile.length >= 2
    && Array.from(profile).some(seg => seg?.kind === 'line')
    && Array.from(profile).some(seg => seg?.kind === 'arc');
}

/** Classify homogeneous two-guide profile families; rectangles retain their exact existing producer. */
export function classifyTwoGuideSections(sections: readonly LoftSectionInput[], fail: Fail): TwoGuideProfileFamily {
  if (sections.every(s => s && isAxisAlignedRectangle(s.profile))) return 'rectangle';
  if (sections.every(s => s && isConicProfile(s.profile))) return 'conic';
  if (sections.every(s => s && isPolygonProfile(s.profile))) return 'polygon';
  if (sections.every(s => s && isMixedProfile(s.profile))) return 'mixed';
  return fail('require matching supported section profiles (axis-aligned rectangles, full circles/ellipses, convex polygons, or mixed line-and-arc loops)');
}

interface ParsedConic {
  readonly z: number;
  readonly center: XY;
  readonly radii: XY;
  readonly bounds: { min: XY; max: XY };
  readonly anchors: [Point, Point];
}

function parseConic(section: LoftSectionInput, index: number, fail: Fail): ParsedConic {
  const z = readHeight(section, fail);
  const profile = section.profile;
  if (Array.isArray(profile)) {
    const loop = buildProfileLoop(profile as readonly ProfileSegmentInput[]);
    const arc = loop.segments[0];
    if (loop.segments.length !== 1 || arc.kind !== 'arc')
      return fail(`need one full-circle arc or inline ellipse on section ${index + 1}`);
    if (arc.start[1] !== arc.center[1] || !(arc.start[0] > arc.center[0]))
      return fail(`need a full-circle +X seam on section ${index + 1}`);
    const [cx, cy] = arc.center, r = arc.radius;
    return {
      z, center: [cx, cy], radii: [r, r],
      bounds: { min: [cx - r - 1, cy - r - 1], max: [cx + r + 1, cy + r + 1] },
      anchors: [[cx - r, cy, z], [cx + r, cy, z]],
    };
  }
  const value = profile as Exclude<LoftSectionInput['profile'], readonly ProfileSegmentInput[]>;
  if (!value || typeof value !== 'object' || value.kind !== 'ellipse')
    return fail(`need a full-circle arc or inline ellipse on section ${index + 1}`);
  const pair = (p: unknown, label: string): XY => {
    if (!Array.isArray(p) || p.length !== 2 || !p.every(x => typeof x === 'number' && Number.isFinite(x)))
      return fail(`need a finite two-component ellipse ${label} on section ${index + 1}`);
    return [p[0], p[1]];
  };
  const center = pair(value.center, 'center'), radii = pair(value.radii, 'radii');
  if (value.direction !== undefined && value.direction !== 'ccw' && value.direction !== 'cw')
    return fail(`need ellipse direction ccw or cw on section ${index + 1}`);
  if (radii.some(r => r < minRadius || r > limit))
    return fail(`need positive ellipse radii within ±${limit} mm on section ${index + 1}`);
  if (center.some(x => Math.abs(x) > limit))
    return fail(`ellipse center on section ${index + 1} leaves the modeling coordinate range`);
  return {
    z, center, radii,
    bounds: { min: [center[0] - radii[0] - 1, center[1] - radii[1] - 1], max: [center[0] + radii[0] + 1, center[1] + radii[1] + 1] },
    anchors: [[center[0] - radii[0], center[1], z], [center[0] + radii[0], center[1], z]],
  };
}

interface ParsedPolygon {
  readonly z: number;
  readonly n: number;
  readonly points: Point[];
  readonly tags: number[];
  readonly width: number;
  readonly xi: number[];
  readonly eta: number[];
  readonly bounds: { min: XY; max: XY };
  readonly anchors: [Point, Point];
}

function parsePolygon(section: LoftSectionInput, index: number, fail: Fail): ParsedPolygon {
  const z = readHeight(section, fail);
  if (!Array.isArray(section.profile) || section.profile.length < 3 || !Array.from(section.profile).every(seg => seg?.kind === 'line'))
    return fail(`need a closed convex polygon on section ${index + 1}`);
  const loop = buildProfileLoop(section.profile as readonly ProfileSegmentInput[]);
  const pts = loop.segments.map(seg => seg.kind === 'line' ? [...seg.start] as XY : fail(`need straight polygon edges on section ${index + 1}`));
  const n = pts.length;
  const scale = Math.max(1, ...pts.flat().map(Math.abs));
  for (let i = 0; i < n; i++) {
    if (!(turn(pts[i], pts[(i + 1) % n], pts[(i + 2) % n]) > 1e-9 * scale * scale))
      return fail(`need a strictly convex polygon without collinear edges on section ${index + 1}`);
  }
  const yMin = Math.min(...pts.map(p => p[1]));
  const bottom = pts.flatMap((p, i) => p[1] === yMin ? [i] : []);
  if (bottom.length !== 2) return fail(`need a horizontal min-Y base edge on section ${index + 1}`);
  const [i0, i1] = bottom;
  let start = -1;
  if ((i0 + 1) % n === i1) start = i0;
  else if ((i1 + 1) % n === i0) start = i1;
  if (start < 0) return fail(`need a horizontal min-Y base edge on section ${index + 1}`);
  const ordered = Array.from({ length: n }, (_, k) => pts[(start + k) % n]);
  const width = ordered[1][0] - ordered[0][0];
  if (!(width >= minLength)) return fail(`need a positive horizontal min-Y base edge on section ${index + 1}`);
  const [ax, ay] = ordered[0];
  const xi = ordered.map(p => (p[0] - ax) / width);
  const eta = ordered.map(p => (p[1] - ay) / width);
  const points = ordered.map(([x, y]): Point => [x, y, z]);
  const tags = Array.from({ length: n }, (_, k) => (start + k) % n).map(i => loop.reversed ? n - 1 - i : i);
  const bounds = { min: [loop.bounds.min[0] - 1, loop.bounds.min[1] - 1] as XY, max: [loop.bounds.max[0] + 1, loop.bounds.max[1] + 1] as XY };
  return { z, n, points, tags, width, xi, eta, bounds, anchors: [points[0], points[1]] };
}

interface ParsedMixed {
  readonly z: number;
  readonly pieces: Bezier2D[];
  readonly norm: XY[][];
  readonly src: number[];
  readonly width: number;
  readonly bounds: { min: XY; max: XY };
  readonly anchors: [Point, Point];
}

const startOfPiece = (q: Piece2D): XY => q.kind === 'line' ? q.a : [q.c[0] + q.r * Math.cos(q.t0), q.c[1] + q.r * Math.sin(q.t0)];
function pieceToBezier(q: Piece2D, nextStart: XY): Bezier2D {
  if (q.kind === 'line') return { p: [q.a, nextStart], w: [1, 1] };
  const tm = q.t0 + q.dt / 2, w = Math.cos(Math.abs(q.dt) / 2), rm = q.r / w;
  return { p: [startOfPiece(q), [q.c[0] + rm * Math.cos(tm), q.c[1] + rm * Math.sin(tm)], nextStart], w: [1, w, 1] };
}

function parseMixed(section: LoftSectionInput, index: number, fail: Fail): ParsedMixed {
  const z = readHeight(section, fail);
  if (!Array.isArray(section.profile)) return fail(`need a mixed line-and-arc profile on section ${index + 1}`);
  const loop = buildProfileLoop(section.profile as readonly ProfileSegmentInput[]);
  const m = loop.segments.length;
  const raw: Piece2D[] = [], src: number[] = [];
  loop.segments.forEach((g, gi) => {
    const from = loop.reversed ? m - 1 - gi : gi;
    if (g.kind === 'line') { src.push(from); raw.push({ kind: 'line', a: g.start, b: g.end }); return; }
    if (g.kind !== 'arc') return fail(`need a mixed line-and-arc profile on section ${index + 1}`);
    const count = Math.max(1, Math.ceil(Math.abs(g.sweep) / (Math.PI / 2) - 1e-9));
    for (let k = 0; k < count; k++) {
      src.push(from);
      raw.push({ kind: 'arc', c: g.center, r: g.radius, t0: g.startAngle + g.sweep * k / count, dt: g.sweep / count });
    }
  });
  const yMin = loop.bounds.min[1];
  const baseIndices = raw.flatMap((q, i) => q.kind === 'line' && q.a[1] === yMin && q.b[1] === yMin && q.b[0] - q.a[0] >= minLength ? [i] : []);
  if (baseIndices.length !== 1) return fail(`need one horizontal min-Y straight base edge on section ${index + 1}`);
  const start = baseIndices[0];
  const rotated = [...raw.slice(start), ...raw.slice(0, start)];
  const rotatedSrc = [...src.slice(start), ...src.slice(0, start)];
  const pieces = rotated.map((q, i) => pieceToBezier(q, startOfPiece(rotated[(i + 1) % rotated.length])));
  const a0 = pieces[0].p[0], b0 = pieces[0].p[1], width = b0[0] - a0[0];
  if (!(width >= minLength)) return fail(`need a positive horizontal min-Y straight base edge on section ${index + 1}`);
  const norm = pieces.map(b => b.p.map(([x, y]): XY => [(x - a0[0]) / width, (y - a0[1]) / width]));
  const bounds = { min: [loop.bounds.min[0] - 1, loop.bounds.min[1] - 1] as XY, max: [loop.bounds.max[0] + 1, loop.bounds.max[1] + 1] as XY };
  return { z, pieces, norm, src: rotatedSrc, width, bounds, anchors: [[a0[0], a0[1], z], [b0[0], b0[1], z]] };
}

function readMidControl(readGuide: GuideReader, value: unknown, index: number, start: Point, end: Point, anchorLabel: string, fail: Fail): Point {
  const points = readGuide(value, index);
  if (!same(start, points[0]) || !same(end, points[2]))
    return fail(`require guide ${index} endpoints to exactly match the ${anchorLabel} of both sections`);
  if (points[1][2] !== (start[2] + end[2]) / 2)
    return fail(`require the middle control of guide ${index} to lie on the section midplane`);
  return [...points[1]] as Point;
}

/** Exact two-guide circular or elliptical loft: degree (2,2) for equal aspect, degree (2,3) for varying aspect. */
export function buildTwoGuideConicLoft(input: LoftInput, guides: NonNullable<LoftInput['guides']>, readGuide: GuideReader, fail: Fail): BuiltLoft {
  const [lo, hi] = input.sections.map((section, i) => parseConic(section, i, fail));
  if (!(hi.z - lo.z >= minLength)) return fail('require two separated heights in increasing order');
  const tags = input.sideTags;
  if (tags && (tags.length !== 1 || typeof tags[0] !== 'string' || !tags[0].length))
    return fail('need one nonempty tag for the single conic contour');

  const a = readMidControl(readGuide, guides[0], 1, lo.anchors[0], hi.anchors[0], 'min X (-X) conic antipodes', fail);
  const b = readMidControl(readGuide, guides[1], 2, lo.anchors[1], hi.anchors[1], 'max X (+X) conic antipodes', fail);
  const g1: Controls = [lo.anchors[0], a, hi.anchors[0]];
  const g2: Controls = [lo.anchors[1], b, hi.anchors[1]];
  const cQuad: Controls = [mid3(g1[0], g2[0]), mid3(g1[1], g2[1]), mid3(g1[2], g2[2])];
  const exQuad: Controls = [scale3(sub3(g2[0], g1[0]), 0.5), scale3(sub3(g2[1], g1[1]), 0.5), scale3(sub3(g2[2], g1[2]), 0.5)];
  const aspectLo = lo.radii[1] / lo.radii[0], aspectHi = hi.radii[1] / hi.radii[0];
  const cubic = aspectLo !== aspectHi;
  const dx = b[0] - a[0], exMidX = exQuad[1][0], exMidY = exQuad[1][1];
  const eyRows: Point[] = cubic ? [
    [0, lo.radii[1], 0],
    [(-2 * aspectLo * exMidY) / 3, (2 * aspectLo * exMidX + aspectHi * lo.radii[0]) / 3, 0],
    [(-2 * aspectHi * exMidY) / 3, (2 * aspectHi * exMidX + aspectLo * hi.radii[0]) / 3, 0],
    [0, hi.radii[1], 0],
  ] : [
    [0, lo.radii[1], 0],
    [-aspectLo * exMidY, aspectLo * exMidX, 0],
    [0, hi.radii[1], 0],
  ];
  if (!(dx >= minLength && exMidX >= minRadius && eyRows.every(p => p[1] >= minRadius)))
    return fail('require guide 2 to stay to the right of guide 1 by a positive control gap');

  const cRows: Point[] = cubic ? elevateQuadratic(cQuad) : cQuad;
  const exRows: Point[] = cubic ? elevateQuadratic(exQuad) : exQuad;
  const degV = cubic ? 3 : 2;
  const quarterSigns: readonly [number, number, number, number][] = [
    [1, 0, 0, 1], [0, 1, -1, 0], [-1, 0, 0, -1], [0, -1, 1, 0],
  ];
  const combineRow = (sx: number, sy: number): Point[] => cRows.map((c, j) => [
    c[0] + sx * exRows[j][0] + sy * eyRows[j][0],
    c[1] + sx * exRows[j][1] + sy * eyRows[j][1],
    c[2],
  ] as Point);
  const patches = quarterSigns.map(([sx0, sy0, sx1, sy1]) => [
    combineRow(sx0, sy0),
    combineRow(sx0 + sx1, sy0 + sy1),
    combineRow(sx1, sy1),
  ]);
  if (patches.some(grid => grid.some(row => row.some(p => !pointInRange(p)))))
    return fail('would move the section outside the modeling coordinate range');

  // Exact authored quadratic rails on +X (rail 0 = guide 2) and -X (rail 2 = guide 1).
  const railRows: Point[][] = [g2, patches[1][0], g1, patches[3][0]];
  const { id, name } = input;
  const vertex = (k: number, i: number) => `v${k}_${i % 4}`, ring = (k: number, i: number) => `r${k}_${i % 4}`, rail = (i: number) => `l0_${i % 4}`;
  const side = (i: number) => `${name}.${tags ? `side[${tags[0]}]#${(i % 4) + 1}` : `side${i % 4}`}`;
  const vertices = [0, 1].flatMap(k => {
    const endIdx = k === 0 ? 0 : degV;
    return [0, 1, 2, 3].map(i => ({ id: vertex(k, i), point: patches[i][0][endIdx] }));
  });
  const ringCurves: [Curve[], Curve[]] = [[], []];
  const edges: { id: string; curve: Curve; vertices: [string, string]; name?: string }[] = [];
  for (const k of [0, 1] as const) {
    const endIdx = k === 0 ? 0 : degV;
    for (let i = 0; i < 4; i++) {
      const curve: Curve = {
        kind: 'curve', id: ring(k, i), degree: 2, knots: [...quadraticKnots],
        controlPoints: [patches[i][0][endIdx], patches[i][1][endIdx], patches[i][2][endIdx]],
        weights: [1, QUARTER_WEIGHT, 1],
      };
      ringCurves[k].push(curve);
      edges.push(edge(ring(k, i), curve, vertex(k, i), vertex(k, i + 1), side(i), `${name}.${k ? 'top' : 'bottom'}`));
    }
  }
  for (let i = 0; i < 4; i++) {
    const controlPoints = railRows[i], degree = controlPoints.length - 1;
    edges.push(edge(rail(i), {
      kind: 'curve', id: rail(i), degree, knots: [...(degree === 2 ? quadraticKnots : cubicKnots)],
      controlPoints, weights: controlPoints.map(() => 1),
    }, vertex(0, i), vertex(1, i), side(i + 3), side(i)));
  }

  const ones = Array(degV + 1).fill(1), midWeights = Array(degV + 1).fill(QUARTER_WEIGHT);
  const faces: BrepFaceInput[] = [0, 1, 2, 3].map((i): BrepFaceInput => {
    const face = `f0_${i}`;
    return {
      id: face, name: side(i), sense: 'forward',
      surface: {
        kind: 'surface', id: face, degreeU: 2, degreeV: degV,
        knotsU: [...quadraticKnots], knotsV: [...(cubic ? cubicKnots : quadraticKnots)],
        controlPoints: patches[i], weights: [[...ones], [...midWeights], [...ones]],
      },
      loops: [{ kind: 'outer', uses: [
        sideUse(face, ring(0, i), 'forward', [0, 0], [1, 0]),
        sideUse(face, rail(i + 1), 'forward', [1, 0], [1, 1]),
        sideUse(face, ring(1, i), 'reversed', [0, 1], [1, 1]),
        sideUse(face, rail(i), 'reversed', [0, 0], [0, 1]),
      ] }],
    };
  });
  for (const [k, section] of [lo, hi].entries()) {
    const face = k ? 'top' : 'bottom';
    faces.push({
      id: face, name: `${name}.${face}`, sense: 'forward',
      surface: capSurface(section.bounds, section.z, face, k === 1),
      loops: [{ kind: 'outer', uses: [0, 1, 2, 3].map(j => k ? j : 3 - j).map(i => ({
        edge: ring(k, i), sense: k ? 'forward' as const : 'reversed' as const,
        pcurve: capPcurve(face, ring(k, i), ringCurves[k][i], section.bounds, k === 1),
      })) }],
    });
  }
  const brep = buildBrep({ source: { family: 'loft', id }, vertices, edges, bodies: [{ id, kind: 'solid', shells: [{ id: `${id}.shell`, faces, closed: true }] }] });
  const origin: Point = [lo.center[0], lo.center[1], lo.z];
  const integrals = conicSliceIntegrals(cRows, exRows, eyRows, origin, hi.z - lo.z);
  return {
    brep,
    mass: (density: number) => {
      const local = solidMassFromIntegrals(integrals, density, 'quadrature');
      return { ...local, centroid: local.centroid.map((x, i) => x + origin[i]) as Point };
    },
  };
}

function bernsteinWeights(cubic: boolean, t: number): number[] {
  const v = 1 - t;
  return cubic ? [v ** 3, 3 * t * v * v, 3 * t * t * v, t ** 3] : [v * v, 2 * t * v, t * t];
}

function evalRowXY(row: readonly Point[], weights: readonly number[], ox = 0, oy = 0): XY {
  let x = 0, y = 0;
  for (let j = 0; j < row.length; j++) { x += weights[j] * (row[j][0] - ox); y += weights[j] * (row[j][1] - oy); }
  return [x, y];
}

function conicSliceIntegrals(cRows: readonly Point[], exRows: readonly Point[], eyRows: readonly Point[], origin: Point, height: number): number[] {
  const integrals = Array<number>(10).fill(0), cubic = cRows.length === 4, rule = cubic ? G8 : G6;
  rule.x.forEach((t, i) => {
    const bw = bernsteinWeights(cubic, t), z = t * height;
    const [cx, cy] = evalRowXY(cRows, bw, origin[0], origin[1]);
    const [exx, exy] = evalRowXY(exRows, bw), [eyx, eyy] = evalRowXY(eyRows, bw);
    const area = Math.PI * (exx * eyy - exy * eyx);
    const xx = area * (cx * cx + (exx * exx + eyx * eyx) / 4);
    const yy = area * (cy * cy + (exy * exy + eyy * eyy) / 4);
    const xy = area * (cx * cy + (exx * exy + eyx * eyy) / 4);
    const w = height * rule.w[i];
    [area, area * cx, area * cy, z * area, xx, yy, z * z * area, xy, z * area * cx, z * area * cy]
      .forEach((moment, j) => { integrals[j] += w * moment; });
  });
  return integrals;
}

/** Exact two-guide convex polygon loft: degree (1,2) for similar polygons, degree (1,3) with certified strict convexity otherwise. */
export function buildTwoGuidePolygonLoft(input: LoftInput, guides: NonNullable<LoftInput['guides']>, readGuide: GuideReader, fail: Fail): BuiltLoft {
  const [lo, hi] = input.sections.map((section, i) => parsePolygon(section, i, fail));
  if (!(hi.z - lo.z >= minLength)) return fail('require two separated heights in increasing order');
  if (lo.n !== hi.n) return fail('require the same vertex count on all polygon sections');
  const n = lo.n;
  const sideTags = input.sideTags;
  if (sideTags && (sideTags.length !== n || !Array.from(sideTags).every(tag => typeof tag === 'string' && tag.length > 0) || new Set(sideTags).size !== n))
    return fail('require a unique side tag for each polygon edge');

  const a = readMidControl(readGuide, guides[0], 1, lo.anchors[0], hi.anchors[0], 'min X, min Y base corners', fail);
  const b = readMidControl(readGuide, guides[1], 2, lo.anchors[1], hi.anchors[1], 'max X, min Y base corners', fail);
  const g1: Controls = [lo.anchors[0], a, hi.anchors[0]];
  const g2: Controls = [lo.anchors[1], b, hi.anchors[1]];
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (!(dx >= minLength)) return fail('require guide 2 to stay to the right of guide 1 by a positive control gap');

  const uQuad: Controls = [[lo.width, 0, 0], [dx, dy, 0], [hi.width, 0, 0]];
  const uPerpQuad: Controls = [[0, lo.width, 0], [-dy, dx, 0], [0, hi.width, 0]];
  const uniform = lo.xi.every((x, i) => Math.abs(x - hi.xi[i]) <= SHAPE_EPS && Math.abs(lo.eta[i] - hi.eta[i]) <= SHAPE_EPS);
  if (!uniform) {
    const qAt = (i: number, t: number): XY => [lo.xi[i] + t * (hi.xi[i] - lo.xi[i]), lo.eta[i] + t * (hi.eta[i] - lo.eta[i])];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      if (j === i || j === (i + 1) % n) continue;
      const minTurn = minimumOnSpan(t => turn(qAt(i, t), qAt((i + 1) % n, t), qAt(j, t)));
      if (!Number.isFinite(minTurn) || !(minTurn > 1e-9))
        throw new BrepError('GEOMETRY', 'loft: two guides polygon sections lose strict convexity between caps');
    }
  }
  const cubic = !uniform;
  const g1Elev = cubic ? elevateQuadratic(g1) : g1;
  const g2Elev = cubic ? elevateQuadratic(g2) : g2;
  const rows: Point[][] = [g1Elev, g2Elev];
  const railRows: Point[][] = [g1, g2];
  for (let i = 2; i < n; i++) {
    let row: Point[];
    if (!cubic) {
      const xi = lo.xi[i], eta = lo.eta[i];
      const mid: Point = [
        g1[1][0] + xi * uQuad[1][0] + eta * uPerpQuad[1][0],
        g1[1][1] + xi * uQuad[1][1] + eta * uPerpQuad[1][1],
        g1[1][2],
      ];
      row = [lo.points[i], mid, hi.points[i]];
    } else {
      const xi0 = lo.xi[i], xi1 = hi.xi[i], eta0 = lo.eta[i], eta1 = hi.eta[i];
      const r1: Point = [(2 * xi0 * uQuad[1][0] + xi1 * uQuad[0][0]) / 3, (2 * xi0 * uQuad[1][1] + xi1 * uQuad[0][1]) / 3, 0];
      const r2: Point = [(2 * xi1 * uQuad[1][0] + xi0 * uQuad[2][0]) / 3, (2 * xi1 * uQuad[1][1] + xi0 * uQuad[2][1]) / 3, 0];
      const s1: Point = [(2 * eta0 * uPerpQuad[1][0] + eta1 * uPerpQuad[0][0]) / 3, (2 * eta0 * uPerpQuad[1][1] + eta1 * uPerpQuad[0][1]) / 3, 0];
      const s2: Point = [(2 * eta1 * uPerpQuad[1][0] + eta0 * uPerpQuad[2][0]) / 3, (2 * eta1 * uPerpQuad[1][1] + eta0 * uPerpQuad[2][1]) / 3, 0];
      row = [lo.points[i], add3(g1Elev[1], add3(r1, s1)), add3(g1Elev[2], add3(r2, s2)), hi.points[i]];
    }
    rows.push(row);
    railRows.push(row);
  }
  if (!rows.every(row => row.every(pointInRange))) return fail('would move the section outside the modeling coordinate range');

  const { id, name } = input;
  const vertex = (k: number, i: number) => `v${k}_${i % n}`, ring = (k: number, i: number) => `r${k}_${i % n}`, rail = (i: number) => `l0_${i % n}`;
  const side = (i: number) => `${name}.${sideTags ? `side[${sideTags[lo.tags[i % n]]}]` : `side${i % n}`}`;
  const vertices = [lo, hi].flatMap(({ points }, k) => points.map((point, i) => ({ id: vertex(k, i), point })));
  const ringCurves: [Curve[], Curve[]] = [[], []];
  const edges: { id: string; curve: Curve; vertices: [string, string]; name?: string }[] = [];
  [lo, hi].forEach(({ points }, k) => points.forEach((p, i) => {
    const curve = lineCurve(ring(k, i), p, points[(i + 1) % n]);
    ringCurves[k].push(curve);
    edges.push(edge(ring(k, i), curve, vertex(k, i), vertex(k, i + 1), side(i), `${name}.${k ? 'top' : 'bottom'}`));
  }));
  for (let i = 0; i < n; i++) {
    const controlPoints = railRows[i], degree = controlPoints.length - 1;
    edges.push(edge(rail(i), {
      kind: 'curve', id: rail(i), degree, knots: [...(degree === 2 ? quadraticKnots : cubicKnots)],
      controlPoints, weights: controlPoints.map(() => 1),
    }, vertex(0, i), vertex(1, i), side(i + n - 1), side(i)));
  }

  const faces: BrepFaceInput[] = Array.from({ length: n }, (_, i): BrepFaceInput => {
    const face = `f0_${i}`, weights = rows[i].map(() => 1);
    return {
      id: face, name: side(i), sense: 'forward',
      surface: {
        kind: 'surface', id: face, degreeU: 1, degreeV: cubic ? 3 : 2,
        knotsU: [...linearKnots], knotsV: [...(cubic ? cubicKnots : quadraticKnots)],
        controlPoints: [rows[i], rows[(i + 1) % n]], weights: [weights, [...weights]],
      },
      loops: [{ kind: 'outer', uses: [
        sideUse(face, ring(0, i), 'forward', [0, 0], [1, 0]),
        sideUse(face, rail(i + 1), 'forward', [1, 0], [1, 1]),
        sideUse(face, ring(1, i), 'reversed', [0, 1], [1, 1]),
        sideUse(face, rail(i), 'reversed', [0, 0], [0, 1]),
      ] }],
    };
  });
  for (const [k, section] of [lo, hi].entries()) {
    const face = k ? 'top' : 'bottom';
    faces.push({
      id: face, name: `${name}.${face}`, sense: 'forward',
      surface: capSurface(section.bounds, section.z, face, k === 1),
      loops: [{ kind: 'outer', uses: Array.from({ length: n }, (_, j) => k ? j : n - 1 - j).map(i => ({
        edge: ring(k, i), sense: k ? 'forward' as const : 'reversed' as const,
        pcurve: capPcurve(face, ring(k, i), ringCurves[k][i], section.bounds, k === 1),
      })) }],
    });
  }
  const brep = buildBrep({ source: { family: 'loft', id }, vertices, edges, bodies: [{ id, kind: 'solid', shells: [{ id: `${id}.shell`, faces, closed: true }] }] });
  const origin = lo.points[0], integrals = polygonSliceIntegrals(rows, origin, hi.z - lo.z);
  return {
    brep,
    mass: (density: number) => {
      const local = solidMassFromIntegrals(integrals, density, 'quadrature');
      return { ...local, centroid: local.centroid.map((x, i) => x + origin[i]) as Point };
    },
  };
}

function polygonSliceIntegrals(rows: readonly Point[][], origin: Point, height: number): number[] {
  const n = rows.length, integrals = Array<number>(10).fill(0), cubic = rows[0].length === 4, rule = cubic ? G7 : G5;
  rule.x.forEach((t, i) => {
    const bw = bernsteinWeights(cubic, t), z = t * height;
    const slice = rows.map(row => evalRowXY(row, bw, origin[0], origin[1]));
    let area = 0, x = 0, y = 0, xx = 0, yy = 0, xy = 0;
    for (let j = 0; j < n; j++) {
      const [a, b] = slice[j], [c, d] = slice[(j + 1) % n], cross = a * d - b * c;
      area += cross / 2;
      x += cross * (a + c) / 6; y += cross * (b + d) / 6;
      xx += cross * (a * a + a * c + c * c) / 12; yy += cross * (b * b + b * d + d * d) / 12;
      xy += cross * (2 * a * b + a * d + b * c + 2 * c * d) / 24;
    }
    const w = height * rule.w[i];
    [area, x, y, z * area, xx, yy, z * z * area, xy, z * x, z * y].forEach((moment, j) => { integrals[j] += w * moment; });
  });
  return integrals;
}

function evalBezier2D(b: Bezier2D, s: number): [XY, XY] {
  const n = b.p.length - 1;
  const B = n === 1 ? [1 - s, s] : [(1 - s) ** 2, 2 * s * (1 - s), s * s];
  const dB = n === 1 ? [-1, 1] : [-2 * (1 - s), 2 - 4 * s, 2 * s];
  let W = 0, dW = 0, X = 0, Y = 0, dX = 0, dY = 0;
  for (let j = 0; j <= n; j++) {
    const c = B[j] * b.w[j], d = dB[j] * b.w[j];
    W += c; dW += d; X += c * b.p[j][0]; Y += c * b.p[j][1]; dX += d * b.p[j][0]; dY += d * b.p[j][1];
  }
  const x = X / W, y = Y / W;
  return [[x, y], [(dX - x * dW) / W, (dY - y * dW) / W]];
}

function normalizedLoopMoments(pieces: readonly Bezier2D[], norm: readonly XY[][]): [number, number, number, number, number, number] {
  let A = 0, Sx = 0, Sy = 0, Sxx = 0, Syy = 0, Sxy = 0;
  for (let i = 0; i < pieces.length; i++) {
    const b: Bezier2D = { p: norm[i], w: pieces[i].w };
    G24.x.forEach((s, j) => {
      const [p, d] = evalBezier2D(b, s), w = G24.w[j], [x, y] = p;
      A += w * x * d[1]; Sx += w * x * x / 2 * d[1]; Sy -= w * y * y / 2 * d[0];
      Sxx += w * x ** 3 / 3 * d[1]; Syy -= w * y ** 3 / 3 * d[0]; Sxy += w * x * x * y / 2 * d[1];
    });
  }
  return [A, Sx, Sy, Sxx, Syy, Sxy];
}

function taggedSides(src: readonly number[], tags: readonly string[] | undefined): string[] | null {
  if (!tags) return null;
  const count = new Map<number, number>(), seen = new Map<number, number>();
  for (const g of src) count.set(g, (count.get(g) ?? 0) + 1);
  return src.map(g => { const k = (seen.get(g) ?? 0) + 1; seen.set(g, k); return count.get(g)! > 1 ? `side[${tags[g]}]#${k}` : `side[${tags[g]}]`; });
}

/** Exact two-guide mixed line-and-arc loft under uniform similarity: degree (1|2, 2) rational NURBS. */
export function buildTwoGuideMixedLoft(input: LoftInput, guides: NonNullable<LoftInput['guides']>, readGuide: GuideReader, fail: Fail): BuiltLoft {
  const [lo, hi] = input.sections.map((section, i) => parseMixed(section, i, fail));
  if (!(hi.z - lo.z >= minLength)) return fail('require two separated heights in increasing order');
  if (lo.pieces.length !== hi.pieces.length) return fail('require matching mixed line-and-arc topology on all sections');
  const m = lo.pieces.length;
  for (let i = 0; i < m; i++) {
    if (lo.pieces[i].p.length !== hi.pieces[i].p.length) return fail('require matching mixed line-and-arc topology on all sections');
    for (let j = 0; j < lo.pieces[i].p.length; j++) {
      if (Math.abs(lo.norm[i][j][0] - hi.norm[i][j][0]) > SHAPE_EPS
        || Math.abs(lo.norm[i][j][1] - hi.norm[i][j][1]) > SHAPE_EPS
        || Math.abs(lo.pieces[i].w[j] - hi.pieces[i].w[j]) > SHAPE_EPS)
        return fail('require uniform similarity between mixed line-and-arc sections');
    }
  }
  const origCount = new Set(lo.src).size;
  if (input.sideTags && (input.sideTags.length !== origCount || !Array.from(input.sideTags).every(t => typeof t === 'string' && t.length > 0) || new Set(input.sideTags).size !== origCount))
    return fail('require a unique side tag for each authored contour segment');

  const a = readMidControl(readGuide, guides[0], 1, lo.anchors[0], hi.anchors[0], 'min X, min Y base corners', fail);
  const b = readMidControl(readGuide, guides[1], 2, lo.anchors[1], hi.anchors[1], 'max X, min Y base corners', fail);
  const g1: Controls = [lo.anchors[0], a, hi.anchors[0]];
  const g2: Controls = [lo.anchors[1], b, hi.anchors[1]];
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (!(dx >= minLength)) return fail('require guide 2 to stay to the right of guide 1 by a positive control gap');

  const uMid: XY = [dx, dy], uPerpMid: XY = [-dy, dx];
  const rowOf = (loXY: XY, hiXY: XY, xi: number, eta: number, pieceIndex: number, poleIndex: number): Controls => {
    if (pieceIndex === 0 && poleIndex === 0) return g1;
    if (pieceIndex === 1 && poleIndex === 0) return g2;
    const mid: Point = [g1[1][0] + xi * uMid[0] + eta * uPerpMid[0], g1[1][1] + xi * uMid[1] + eta * uPerpMid[1], g1[1][2]];
    return [[loXY[0], loXY[1], lo.z], mid, [hiXY[0], hiXY[1], hi.z]];
  };
  const grids = lo.pieces.map((loPiece, i) => loPiece.p.map((loXY, j) => {
    const hiXY = hi.pieces[i].p[j], [xi, eta] = lo.norm[i][j];
    const isEnd = j === loPiece.p.length - 1;
    if (isEnd) {
      const next = (i + 1) % m;
      return rowOf(lo.pieces[next].p[0], hi.pieces[next].p[0], lo.norm[next][0][0], lo.norm[next][0][1], next, 0);
    }
    return rowOf(loXY, hiXY, xi, eta, i, j);
  }));
  if (grids.some(grid => grid.some(row => row.some(p => !pointInRange(p)))))
    return fail('would move the section outside the modeling coordinate range');

  const { id, name } = input;
  const tagged = taggedSides(lo.src, input.sideTags);
  const vertex = (k: number, i: number) => `v${k}_${i % m}`, ring = (k: number, i: number) => `r${k}_${i % m}`, rail = (i: number) => `l0_${i % m}`;
  const side = (i: number) => `${name}.${tagged ? tagged[i % m] : `side${i % m}`}`;
  const vertices = [lo, hi].flatMap((sec, k) => sec.pieces.map((piece, i) => ({
    id: vertex(k, i), point: [piece.p[0][0], piece.p[0][1], sec.z] as Point,
  })));
  const ringCurves: [Curve[], Curve[]] = [[], []];
  const edges: { id: string; curve: Curve; vertices: [string, string]; name?: string }[] = [];
  [lo, hi].forEach((sec, k) => sec.pieces.forEach((piece, i) => {
    const degU = piece.p.length - 1;
    const curve: Curve = {
      kind: 'curve', id: ring(k, i), degree: degU,
      knots: [...(degU === 1 ? linearKnots : quadraticKnots)],
      controlPoints: piece.p.map(([x, y]): Point => [x, y, sec.z]),
      weights: [...piece.w],
    };
    ringCurves[k].push(curve);
    edges.push(edge(ring(k, i), curve, vertex(k, i), vertex(k, i + 1), side(i), `${name}.${k ? 'top' : 'bottom'}`));
  }));
  for (let i = 0; i < m; i++) {
    const controlPoints = grids[i][0];
    edges.push(edge(rail(i), {
      kind: 'curve', id: rail(i), degree: 2, knots: [...quadraticKnots],
      controlPoints, weights: [1, 1, 1],
    }, vertex(0, i), vertex(1, i), side(i + m - 1), side(i)));
  }

  const faces: BrepFaceInput[] = lo.pieces.map((piece, i): BrepFaceInput => {
    const face = `f0_${i}`, degU = piece.p.length - 1;
    return {
      id: face, name: side(i), sense: 'forward',
      surface: {
        kind: 'surface', id: face, degreeU: degU, degreeV: 2,
        knotsU: [...(degU === 1 ? linearKnots : quadraticKnots)], knotsV: [...quadraticKnots],
        controlPoints: grids[i], weights: piece.w.map(w => [w, w, w]),
      },
      loops: [{ kind: 'outer', uses: [
        sideUse(face, ring(0, i), 'forward', [0, 0], [1, 0]),
        sideUse(face, rail(i + 1), 'forward', [1, 0], [1, 1]),
        sideUse(face, ring(1, i), 'reversed', [0, 1], [1, 1]),
        sideUse(face, rail(i), 'reversed', [0, 0], [0, 1]),
      ] }],
    };
  });
  for (const [k, sec] of [lo, hi].entries()) {
    const face = k ? 'top' : 'bottom';
    faces.push({
      id: face, name: `${name}.${face}`, sense: 'forward',
      surface: capSurface(sec.bounds, sec.z, face, k === 1),
      loops: [{ kind: 'outer', uses: Array.from({ length: m }, (_, j) => k ? j : m - 1 - j).map(i => ({
        edge: ring(k, i), sense: k ? 'forward' as const : 'reversed' as const,
        pcurve: capPcurve(face, ring(k, i), ringCurves[k][i], sec.bounds, k === 1),
      })) }],
    });
  }
  const brep = buildBrep({ source: { family: 'loft', id }, vertices, edges, bodies: [{ id, kind: 'solid', shells: [{ id: `${id}.shell`, faces, closed: true }] }] });
  const origin = lo.anchors[0], baseMoments = normalizedLoopMoments(lo.pieces, lo.norm);
  const uQuad: Controls = [[lo.width, 0, 0], [dx, dy, 0], [hi.width, 0, 0]];
  const integrals = similaritySliceIntegrals(g1, uQuad, baseMoments, origin, hi.z - lo.z);
  return {
    brep,
    mass: (density: number) => {
      const local = solidMassFromIntegrals(integrals, density, 'quadrature');
      return { ...local, centroid: local.centroid.map((x, i) => x + origin[i]) as Point };
    },
  };
}

function similaritySliceIntegrals(
  g1: Controls, uQuad: Controls,
  [A0, Sxi, Seta, Sxx0, Syy0, Sxy0]: [number, number, number, number, number, number],
  origin: Point, height: number,
): number[] {
  const integrals = Array<number>(10).fill(0);
  G6.x.forEach((t, i) => {
    const bw = bernsteinWeights(false, t), z = t * height;
    const [gx, gy] = evalRowXY(g1, bw, origin[0], origin[1]);
    const [ux, uy] = evalRowXY(uQuad, bw), J = ux * ux + uy * uy;
    const A = J * A0;
    const Sx = J * (gx * A0 + ux * Sxi - uy * Seta);
    const Sy = J * (gy * A0 + uy * Sxi + ux * Seta);
    const Sxx = J * (gx * gx * A0 + 2 * gx * (ux * Sxi - uy * Seta) + ux * ux * Sxx0 - 2 * ux * uy * Sxy0 + uy * uy * Syy0);
    const Syy = J * (gy * gy * A0 + 2 * gy * (uy * Sxi + ux * Seta) + uy * uy * Sxx0 + 2 * ux * uy * Sxy0 + ux * ux * Syy0);
    const Sxy = J * (gx * gy * A0 + (gx * uy + gy * ux) * Sxi + (gx * ux - gy * uy) * Seta + ux * uy * (Sxx0 - Syy0) + (ux * ux - uy * uy) * Sxy0);
    const w = height * G6.w[i];
    [A, Sx, Sy, z * A, Sxx, Syy, z * z * A, Sxy, z * Sx, z * Sy].forEach((moment, j) => { integrals[j] += w * moment; });
  });
  return integrals;
}

function exactGeneralMiddleCap(brep: Brep, name: string, z: number, expectedCount: number, normal: 1 | -1): BrepFace | undefined {
  const matches = brep.faces.filter(face => face.name === name), face = matches[0];
  if (matches.length !== 1 || face.loops.length !== 1 || face.surface.kind !== 'surface') return;
  const surface = face.surface, plane = faceGeometry(face);
  if (plane.kind !== 'plane' || !same(plane.n, [0, 0, normal]) || plane.o[2] !== z
    || surface.degreeU !== 1 || surface.degreeV !== 1 || surface.controlPoints.length !== 2
    || !surface.controlPoints.every(row => row.length === 2 && row.every(p => p[2] === z))
    || !same(surface.knotsU, [0, 0, 1, 1]) || !same(surface.knotsV, [0, 0, 1, 1])
    || surface.weights.length !== 2 || !surface.weights.every(row => same(row, [1, 1]))) return;
  const loop = brep.loops.find(l => l.id === face.loops[0]);
  if (!loop || loop.face !== face.id || loop.kind !== 'outer' || loop.coedges.length !== expectedCount) return;
  const uses = new Map(brep.coedges.map(use => [use.id, use])), edges = new Map(brep.edges.map(e => [e.id, e]));
  const vertices = new Map(brep.vertices.map(v => [v.id, v.point]));
  for (const cid of loop.coedges) {
    const use = uses.get(cid), e = use && edges.get(use.edge), c = e?.curve;
    if (!use || use.loop !== loop.id || !use.pcurve || !e || !c
      || !c.controlPoints.every(p => p[2] === z)
      || !same(vertices.get(e.vertices[0]) ?? [], c.controlPoints[0])
      || !same(vertices.get(e.vertices[1]) ?? [], c.controlPoints[c.controlPoints.length - 1])) return;
  }
  return face;
}

/** Three-section exact two-guide loft for conic, convex polygon, and mixed line-and-arc families. */
export function threeSectionTwoGuideProfileLoft(
  family: Exclude<TwoGuideProfileFamily, 'rectangle'>,
  input: LoftInput, readGuide: GuideReader, fail: Fail,
): BuiltLoft {
  if (!Array.isArray(input.sections) || input.sections.length !== 3 || !Array.isArray(input.guides) || input.guides.length !== 2
    || Object.hasOwn(input, 'guide') || (input.smooth !== undefined && input.smooth !== false))
    return fail('need exactly three ruled sections and two quadratic Béziers');
  if (Array.from(input.sections).some(section => !section || Object.hasOwn(section, 'frame')))
    return fail('need horizontal sections with no explicit frames for three sections');

  let loZ: number, midZ: number, hiZ: number, midAnchors: [Point, Point], edgeCount: number;
  let middleTags: string[] | undefined;
  if (family === 'conic') {
    const [lo, mid, hi] = input.sections.map((s, i) => parseConic(s, i, fail));
    loZ = lo.z; midZ = mid.z; hiZ = hi.z; midAnchors = mid.anchors; edgeCount = 4;
    middleTags = input.sideTags ? [...input.sideTags] : undefined;
  } else if (family === 'polygon') {
    const [lo, mid, hi] = input.sections.map((s, i) => parsePolygon(s, i, fail));
    if (lo.n !== mid.n || mid.n !== hi.n) return fail('require the same vertex count on all polygon sections');
    loZ = lo.z; midZ = mid.z; hiZ = hi.z; midAnchors = mid.anchors; edgeCount = lo.n;
    if (input.sideTags) {
      if (input.sideTags.length !== lo.n || !Array.from(input.sideTags).every(t => typeof t === 'string' && t.length > 0) || new Set(input.sideTags).size !== lo.n)
        return fail('require a unique side tag for each polygon edge');
      middleTags = Array<string>(lo.n);
      for (let i = 0; i < lo.n; i++) middleTags[mid.tags[i]] = input.sideTags[lo.tags[i]];
    }
  } else {
    const [lo, mid, hi] = input.sections.map((s, i) => parseMixed(s, i, fail));
    if (lo.pieces.length !== mid.pieces.length || mid.pieces.length !== hi.pieces.length)
      return fail('require matching mixed line-and-arc topology on all sections');
    loZ = lo.z; midZ = mid.z; hiZ = hi.z; midAnchors = mid.anchors; edgeCount = lo.pieces.length;
    if (input.sideTags) {
      const origCount = new Set(lo.src).size;
      if (input.sideTags.length !== origCount || !Array.from(input.sideTags).every(t => typeof t === 'string' && t.length > 0) || new Set(input.sideTags).size !== origCount)
        return fail('require a unique side tag for each authored contour segment');
      middleTags = Array<string>(origCount);
      for (let i = 0; i < lo.pieces.length; i++) middleTags[mid.src[i]] = input.sideTags[lo.src[i]];
    }
  }

  const height = hiZ;
  if (loZ !== 0 || !(height / 2 >= minLength) || midZ !== height / 2)
    return fail('need a lower section at 0 mm and a middle section exactly halfway to the end height');
  const source = input.guides.map((guide, i) => readGuide(guide, i + 1));
  if (source.some(points => points[0][2] !== 0 || points[1][2] !== midZ || points[2][2] !== height))
    return fail('need both quadratic guides to have height controls at the lower, middle and upper stations');
  if (!(source[1][1][0] - source[0][1][0] >= minLength))
    return fail('guide 2 must stay to the right of guide 1 by a positive full-guide control gap');
  const halves = source.map(points => splitQuadraticGuideExact(points, fail));
  if (!same(halves[0][0][2], midAnchors[0]) || !same(halves[1][0][2], midAnchors[1]))
    return fail(family === 'conic'
      ? 'need both guides to match the middle conic antipodes exactly at parameter 1/2'
      : 'need both guides to match the middle section base corners exactly at parameter 1/2');

  const spanGuides = (span: 0 | 1): NonNullable<LoftInput['guides']> => [
    { kind: 'quadratic-bezier', controlPoints: halves[0][span] },
    { kind: 'quadratic-bezier', controlPoints: halves[1][span] },
  ];
  const buildSpan = family === 'conic' ? buildTwoGuideConicLoft : family === 'polygon' ? buildTwoGuidePolygonLoft : buildTwoGuideMixedLoft;
  const firstName = `${input.name}.s0`, secondName = `${input.name}.s1`;
  const first = buildSpan({ ...input, name: firstName, sections: input.sections.slice(0, 2) }, spanGuides(0), readGuide, fail);
  const second = buildSpan({ ...input, name: secondName, sections: input.sections.slice(1), ...(middleTags ? { sideTags: middleTags } : {}) }, spanGuides(1), readGuide, fail);
  const firstCap = exactGeneralMiddleCap(first.brep, `${firstName}.top`, midZ, edgeCount, 1);
  const secondCap = exactGeneralMiddleCap(second.brep, `${secondName}.bottom`, midZ, edgeCount, -1);
  if (!firstCap || !secondCap || !staysInSlab(first.brep, 0, midZ) || !staysInSlab(second.brep, midZ, height))
    return fail('the exact middle cap and separated native span carriers could not be certified');
  const glued = glueAtSharedFace(first.brep, second.brep, { family: 'loft', id: input.id });
  if (!glued) return fail('the exact middle cap could not be joined without a Boolean fallback');

  const rename = (name: string | undefined) => name?.replaceAll(`${firstName}.bottom`, `${input.name}.bottom`)
    .replaceAll(`${secondName}.top`, `${input.name}.top`);
  const brep: Brep = {
    ...glued,
    faces: glued.faces.map(face => ({ ...face, name: rename(face.name) })),
    edges: glued.edges.map(e => ({ ...e, name: rename(e.name) })),
  };
  const report = checkBrep(brep, { strict: true, pcurveSamples: 13 }), counts = report.counts;
  if (!report.valid || report.topology.length !== 1 || report.topology[0].genus !== 0
    || counts.bodies !== 1 || counts.shells !== 1
    || counts.faces !== 2 * edgeCount + 2 || counts.loops !== 2 * edgeCount + 2
    || counts.coedges !== 10 * edgeCount || counts.edges !== 5 * edgeCount || counts.vertices !== 3 * edgeCount
    || brep.faces.some(face => face.name === `${firstName}.top` || face.name === `${secondName}.bottom`)
    || brep.coedges.some(use => use.pcurve === null))
    return fail('the joined three-section loft must retain one strict solid, the shared middle ring and every pcurve');

  return {
    brep,
    mass: density => {
      const axes: [Point, Point, Point] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], offset: Point = [0, 0, 0];
      const combined = combineMassProperties([{ props: first.mass(density), axes, offset }, { props: second.mass(density), axes, offset }]);
      return { ...combined, method: 'quadrature', siInertia: unsupportedSIInertia('combined') };
    },
  };
}

/** Shift an explicit-frame section profile into the common frame with exact world reconstruction checks. */
export function shiftFramedTwoGuideSection(
  family: TwoGuideProfileFamily,
  profile: LoftSectionInput['profile'],
  index: number,
  common: LoftCommonFrame,
  origin: Point,
  shift: XY,
  z: number,
  label: string,
  fail: Fail,
): LoftSectionInput {
  const verifyPoint = (x: number, y: number, what: string, exactOnly = false) => {
    const world = loftFramePoint({ ...common, origin }, [x, y, 0]);
    const mapped = loftFramePoint(common, [x + shift[0], y + shift[1], z]);
    const ok = exactOnly
      ? mapped.every((p, axis) => p === world[axis])
      : mapped.every((p, axis) => Math.abs(p - world[axis]) <= 16 * Number.EPSILON * Math.max(1, Math.abs(world[axis]), Math.abs(common.origin[axis])));
    if (!ok) return fail(`need to reconstruct each ${label} ${what} exactly`);
  };
  if (family === 'rectangle') {
    if (!Array.isArray(profile)) return fail(`need a four-line rectangle on section ${index + 1}`);
    twoGuideRectangle({ profile, z: 0 }, index, fail);
    const placed = (profile as readonly ProfileSegmentInput[]).map(segment => {
      const [x, y] = segment.start;
      verifyPoint(x, y, 'rectangle corner', true);
      return { kind: 'line' as const, start: [x + shift[0], y + shift[1]] as XY };
    });
    return { profile: placed, z };
  }
  if (family === 'conic') {
    const parsed = parseConic({ profile, z: 0 } as LoftSectionInput, index, fail);
    const [cx, cy] = parsed.center, [rx, ry] = parsed.radii;
    for (const [px, py] of [[cx, cy], [cx - rx, cy], [cx + rx, cy], [cx, cy - ry], [cx, cy + ry]] as XY[])
      verifyPoint(px, py, 'conic cardinal point');
    if (Array.isArray(profile)) {
      const seg = (profile as readonly ProfileSegmentInput[])[0];
      if (seg.kind !== 'arc') return fail(`need a full-circle arc on section ${index + 1}`);
      return {
        profile: [{
          kind: 'arc',
          start: [seg.start[0] + shift[0], seg.start[1] + shift[1]],
          center: [seg.center[0] + shift[0], seg.center[1] + shift[1]],
          direction: seg.direction,
        }],
        z,
      };
    }
    const ellipse = profile as Exclude<LoftSectionInput['profile'], readonly ProfileSegmentInput[]>;
    return { profile: { ...ellipse, center: [cx + shift[0], cy + shift[1]] }, z } as unknown as LoftSectionInput;
  }
  if (family === 'polygon') {
    if (!Array.isArray(profile)) return fail(`need a closed convex polygon on section ${index + 1}`);
    parsePolygon({ profile, z: 0 }, index, fail);
    const placed = (profile as readonly ProfileSegmentInput[]).map(segment => {
      const [x, y] = segment.start;
      verifyPoint(x, y, 'polygon vertex');
      return { kind: 'line' as const, start: [x + shift[0], y + shift[1]] as XY };
    });
    return { profile: placed, z };
  }
  if (!Array.isArray(profile)) return fail(`need a mixed line-and-arc profile on section ${index + 1}`);
  const originalLoop = buildProfileLoop(profile as readonly ProfileSegmentInput[]);
  parseMixed({ profile, z: 0 }, index, fail);
  const placed = (profile as readonly ProfileSegmentInput[]).map((segment): ProfileSegmentInput => {
    verifyPoint(segment.start[0], segment.start[1], 'mixed profile vertex');
    if (segment.kind === 'line') return { kind: 'line', start: [segment.start[0] + shift[0], segment.start[1] + shift[1]] };
    if (segment.kind !== 'arc') return fail(`need a mixed line-and-arc profile on section ${index + 1}`);
    verifyPoint(segment.center[0], segment.center[1], 'mixed profile arc center');
    return {
      kind: 'arc',
      start: [segment.start[0] + shift[0], segment.start[1] + shift[1]],
      center: [segment.center[0] + shift[0], segment.center[1] + shift[1]],
      direction: segment.direction,
    };
  });
  const movedLoop = buildProfileLoop(placed);
  if (movedLoop.reversed !== originalLoop.reversed
    || movedLoop.segments.some((seg, idx) => {
      const orig = originalLoop.segments[idx];
      return seg.kind !== orig.kind || (seg.kind === 'arc' && (orig.kind !== 'arc' || seg.startAngle !== orig.startAngle || seg.sweep !== orig.sweep));
    })) return fail(`lose arc correspondence under the ${label} frame shift`);
  return { profile: placed, z };
}
