// Revolved solids (brep-core step 9): a closed line + arc profile in the XY sketch plane turned about
// an axis lying in that plane. Every face is an exact rational surface of revolution: a line parallel
// to the axis gives a cylinder, one across it a planar annulus, any other line a cone; an arc gives a
// torus patch (a sphere zone when its centre is on the axis). A full turn is made of two halves (no
// seams); a partial turn gets two planar end caps. The profile may reach the axis at vertices (poles:
// spheres, cone tips, discs) and run along it (axis segments bound no wall; the caps of a partial turn
// share them), but not touch or cross it anywhere else.
import { buildBrep, mergeBreps, type AnalyticSurfaceDescriptor, type Brep, type BrepFaceInput, type BrepLoopInput, flipSense, bilinearSurface, brepInput, brepGeometry, brepOuterLoop, brepUse, brepSolidBody } from './brep-core.js';
import { analyticCone, analyticCylinder, analyticPlane, analyticSphere, analyticTorus, flipAnalyticDescriptor } from './analytic-descriptor.js';
import { exactPoint2, exactPoint2FromXY, exactOrient2, type ExactPoint2 } from './planar-arrangement.js';
import { sideName, SIDE_TAG } from '../document/side-names.js';
import { buildProfileLoop, segmentCurve, type ProfileSegment, type ProfileSegmentInput, type XY } from './profile-loop-core.js';
import { classifyNestedProfileLoops, type NestedProfileRegion } from './holed-profile.js';
import { evaluateCurve, curveDomain, makeCurve, makeSurface } from '../core/math.js';
import {
  evaluateNurbs2,
  evaluateNurbs2D1,
  nurbs2Domain,
  nurbs2KnotBreaks,
  nurbs2LengthAndMoments,
  splitNurbs2ToMaxPoles,
} from '../nurbs/curves/nurbs-subcurve-2d.js';
import { unsupportedSIInertia, type NativeSIInertiaResult } from './mass-si.js';
import { add, dot, scale, sub, unit, addScaled, clamp, dir3, neg } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';
import { indexById, indexFieldById, isFiniteNum, incMapCount } from '../core/kernel-ssot-utils.js';

export interface RevolveInput {
  readonly id?: string;
  readonly profile: readonly ProfileSegmentInput[];
  /** Strictly interior, pairwise non-intersecting bore/island loops classified by even-odd nesting parity. */
  readonly holes?: readonly (readonly ProfileSegmentInput[])[];
  /** One side-tag list per authored bore loop (SideTags.holes). */
  readonly holeTags?: readonly (readonly string[])[];
  /** The axis: a point on it and its direction, both in the sketch plane (z = 0). */
  readonly axis: { readonly origin: XY; readonly direction: XY };
  /** 0 < angle ≤ 360; positive turns the profile from the sketch plane towards +Z. */
  readonly angle: number;
  /** Optional start angle in degrees (-360 < startAngle < 360, default 0) for symmetric or two-sided revolves. */
  readonly startAngle?: number;
  /** The sketch's segment tags (R10a, D86): sides named `${id}.side[t]` instead of by position. */
  readonly sideTags?: readonly string[];
}

/** Validate and classify outer + bore/island loops using even-odd nesting parity (outer -> hole -> nested island -> ...). */
function profileLoops(input: RevolveInput): {
  readonly loops: readonly (readonly ProfileSegment[])[];
  readonly regions: readonly NestedProfileRegion[];
  readonly depths: readonly number[];
} {
  const builtLoops = [input.profile, ...Array.from(input.holes ?? [])].map(p => buildProfileLoop(p, { maximumSegments: 1024 }));
  const loops = builtLoops.map(l => l.segments);
  if (loops.length === 1) {
    return { loops, regions: [], depths: [0] };
  }
  const seenTags = new Set<string>();
  if (input.holeTags && input.holeTags.length !== loops.length - 1) brepInput('revolve: holeTags must have one list per bore');
  for (const [i, tags] of [input.sideTags, ...Array.from(input.holeTags ?? [])].entries()) if (tags) {
    const authored = i === 0 ? input.profile : input.holes![i - 1];
    if (tags.length !== authored.length) brepInput('revolve: side tags must match their authored loop');
    for (const tag of Array.from(tags)) {
      if (typeof tag !== 'string' || !SIDE_TAG.test(tag) || seenTags.has(tag)) brepInput('revolve: side tags must be valid and unique across all loops');
      seenTags.add(tag);
    }
  }
  const { regions } = classifyNestedProfileLoops(builtLoops[0], builtLoops.slice(1), 'revolve: bore');
  const depths = new Array<number>(loops.length).fill(0);
  for (const reg of regions) {
    depths[reg.outerIndex] = reg.depth;
    for (const hIdx of reg.holeIndices) depths[hIdx] = reg.depth + 1;
  }
  return { loops, regions, depths };
}

/** 8-point Gauss-Legendre quadrature nodes and weights on [0, 1]. */
const GL8: readonly (readonly [number, number])[] = [
  [0.0198550717512319, 0.0506142681451881],
  [0.1016667612931866, 0.1111905172266872],
  [0.2372337950418355, 0.1568533229389436],
  [0.4082826787521751, 0.1813418916891810],
  [0.5917173212478249, 0.1813418916891810],
  [0.7627662049581645, 0.1568533229389436],
  [0.8983332387068134, 0.1111905172266872],
  [0.9801449282487681, 0.0506142681451881],
];

/** Exact/quadrature line-integral contribution ∮ h^(m+1) ρ^k / (m+1) dρ for a single profile segment. */
function segmentMoment(seg: ProfileSegment, hrOf: (x: number, y: number) => XY, drDot: XY, m: number, k: number): number {
  let acc = 0;
  if (seg.kind === 'nurbs') {
    const breaks = nurbs2KnotBreaks(seg);
    for (let b = 0; b + 1 < breaks.length; b++) {
      const du = breaks[b + 1] - breaks[b];
      for (const [x, w] of GL8) {
        const { point: [X, Y], derivative: [dx0, dy0] } = evaluateNurbs2D1(seg, breaks[b] + du * x);
        const [h, r] = hrOf(X, Y), dr = (dx0 * drDot[0] + dy0 * drDot[1]) * du;
        acc += w * h ** (m + 1) * r ** k / (m + 1) * dr;
      }
    }
    return acc;
  }
  const pieces = seg.kind === 'line' ? 1 : Math.max(1, Math.ceil(Math.abs(seg.sweep) / (Math.PI / 8)));
  for (let p = 0; p < pieces; p++) for (const [x, w] of GL8) {
    const t = (p + x) / pieces;
    let X: number, Y: number, dX: number, dY: number;
    if (seg.kind === 'line') {
      X = seg.start[0] + (seg.end[0] - seg.start[0]) * t;
      Y = seg.start[1] + (seg.end[1] - seg.start[1]) * t;
      dX = seg.end[0] - seg.start[0];
      dY = seg.end[1] - seg.start[1];
    } else {
      const a = seg.startAngle + seg.sweep * t;
      X = seg.center[0] + seg.radius * Math.cos(a);
      Y = seg.center[1] + seg.radius * Math.sin(a);
      dX = -seg.radius * Math.sin(a) * seg.sweep;
      dY = seg.radius * Math.cos(a) * seg.sweep;
    }
    const [h, r] = hrOf(X, Y), dr = dX * drDot[0] + dY * drDot[1];
    acc += w / pieces * h ** (m + 1) * r ** k / (m + 1) * dr;
  }
  return acc;
}

/** Partition faces into topologically connected components using shared edge adjacency. */
function partitionConnectedFaceComponents<T extends { readonly loops: readonly { readonly uses: readonly { readonly edge: string }[] }[] }>(faces: readonly T[]): number[][] {
  const n = faces.length;
  if (n <= 1) return n === 0 ? [] : [[0]];
  const parent = new Int32Array(n);
  const size = new Int32Array(n);
  for (let i = 0; i < n; i++) { parent[i] = i; size[i] = 1; }
  const find = (r: number): number => {
    while (parent[r] !== r) { parent[r] = parent[parent[r]]; r = parent[r]; }
    return r;
  };
  const owner = new Map<string, number>();
  for (let fi = 0; fi < n; fi++) {
    for (const lp of faces[fi].loops) {
      for (const u of lp.uses) {
        const prev = owner.get(u.edge);
        if (prev === undefined) {
          owner.set(u.edge, fi);
        } else if (prev !== fi) {
          let ra = find(prev), rb = find(fi);
          if (ra !== rb) {
            if (size[ra] < size[rb]) { const tmp = ra; ra = rb; rb = tmp; }
            parent[rb] = ra;
            size[ra] += size[rb];
          }
        }
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (let fi = 0; fi < n; fi++) {
    const root = find(fi);
    let g = groups.get(root);
    if (!g) { g = []; groups.set(root, g); }
    g.push(fi);
  }
  return [...groups.values()];
}

/** Assemble one non-nested hollow revolved solid (one outer loop with 1+ direct inner bore loops). */
function revolveSingleHollow(input: RevolveInput, clearance?: SweepClearance, prefixShellIds = false): Brep {
  const id = input.id ?? 'revolve', full = input.angle === 360;
  const outer = revolveOuterProfile({ ...input, holes: undefined, holeTags: undefined }, clearance);
  const bores = input.holes!.map((profile, i) => revolveOuterProfile({
    ...input, id: `${id}_hole${i}`, profile, sideTags: input.holeTags?.[i], holes: undefined, holeTags: undefined,
  }, clearance));
  const reverse = (sense: 'forward' | 'reversed'): 'forward' | 'reversed' => flipSense(sense);
  const faceInputs = (b: Brep, inward: boolean): BrepFaceInput[] => {
    const loops = indexById(b.loops), coedges = indexById(b.coedges);
    return b.faces.map(f => ({ id: f.id, name: f.name, surface: f.surface, sense: inward ? reverse(f.sense) : f.sense,
      ...(f.analytic ? { analytic: inward ? flipAnalyticDescriptor(f.analytic) : f.analytic } : {}),
      loops: f.loops.map(lid => {
        const loop = loops.get(lid)!, uses = loop.coedges.map(cid => { const c = coedges.get(cid)!; return { edge: c.edge, sense: c.sense }; });
        return { kind: loop.kind, uses: inward ? uses.reverse().map(u => ({ edge: u.edge, sense: reverse(u.sense) })) : uses };
      }) }));
  };
  const faces = faceInputs(outer, false), boreFaces = bores.map(b => faceInputs(b, true));
  if (!full) for (const end of ['start', 'end']) {
    const capIndex = faces.findIndex(f => f.name === `${id}.${end}`), cap = faces[capIndex];
    const inner: BrepLoopInput[] = [];
    boreFaces.forEach((walls, i) => {
      const index = walls.findIndex(f => f.name === `${id}_hole${i}.${end}`), boreCap = walls[index];
      inner.push(...boreCap.loops.map(l => ({ ...l, kind: 'inner' as const })));
      walls.splice(index, 1);
    });
    faces[capIndex] = { ...cap, loops: [...cap.loops, ...inner] };
  }
  // Keep authored tag naming consistent across all loops; absent tags retain a stable hole prefix.
  for (let i = 0; i < boreFaces.length; i++) if (input.holeTags?.[i]) {
    boreFaces[i] = boreFaces[i].map(f => ({ ...f, name: f.name?.replace(`${id}_hole${i}.side[`, `${id}.side[`) }));
  }
  const all = [outer, ...bores];
  const shellId = prefixShellIds ? `${id}_s` : 's';
  const holeShellId = (i: number) => (prefixShellIds ? `${id}_hole${i}` : `hole${i}`);
  const bodies = full
    ? (() => {
        const outerComps = partitionConnectedFaceComponents(faces);
        const shells: { id: string; closed: boolean; faces: BrepFaceInput[] }[] = [];
        if (outerComps.length <= 1) {
          shells.push({ id: shellId, closed: true, faces });
        } else {
          outerComps.forEach((idxs, ci) => {
            shells.push({
              id: ci === 0 ? shellId : holeShellId(boreFaces.length + ci - 1),
              closed: true,
              faces: idxs.map(fi => faces[fi]),
            });
          });
        }
        boreFaces.forEach((f, i) => shells.push({ id: holeShellId(i), closed: true, faces: f }));
        return [brepSolidBody(`${id}_body`, shells)];
      })()
    : [brepSolidBody(`${id}_body`, [{ id: shellId, closed: true, faces: [...faces, ...boreFaces.flat()] }])];
  const brep = buildBrep({ source: { family: 'revolve', id }, vertices: all.flatMap(b => b.vertices), edges: all.flatMap(b => b.edges), bodies });
  return nameRevolvedEdges(brep);
}

/** Assemble the outer and bore walls directly, supporting nested concentric islands via even-odd nesting regions. */
function revolveHollow(input: RevolveInput, clearance?: SweepClearance): Brep {
  const { regions } = profileLoops(input);
  if (regions.length <= 1) return revolveSingleHollow(input, clearance);
  const id = input.id ?? 'revolve';
  const holes = input.holes!;
  const built = regions.map((reg, rIdx) => {
    const regId = rIdx === 0 ? id : `${id}_island${rIdx}`;
    const regOuter = reg.outerIndex === 0 ? input.profile : holes[reg.outerIndex - 1];
    const regHoles = reg.holeIndices.length ? reg.holeIndices.map(idx => holes[idx - 1]) : undefined;
    const regSideTags = reg.outerIndex === 0 ? input.sideTags : input.holeTags?.[reg.outerIndex - 1];
    const regHoleTags = input.holeTags && reg.holeIndices.length
      ? reg.holeIndices.map(idx => input.holeTags![idx - 1])
      : undefined;
    const sub: RevolveInput = {
      ...input,
      id: regId,
      profile: regOuter,
      holes: regHoles,
      sideTags: regSideTags,
      holeTags: regHoleTags,
    };
    return regHoles?.length
      ? revolveSingleHollow(sub, clearance, rIdx > 0)
      : revolveOuterProfile(sub, clearance, rIdx > 0);
  });
  return mergeBreps(built, { family: 'revolve', id });
}

/** Unit circle arc from 0 through `sweep` (≤ 2π) as rational quadratic control points (x, y) and weights. */
function unitArc(sweep: number): { pts: XY[]; w: number[]; knots: number[] } {
  const spans = Math.max(1, Math.ceil(sweep / (Math.PI / 2) - 1e-12)), dt = sweep / spans, wm = Math.cos(dt / 2);
  const pts: XY[] = [[1, 0]], w = [1], knots = [0, 0, 0];
  for (let s = 0; s < spans; s++) {
    const a = dt * (s + 0.5), b = dt * (s + 1);
    pts.push([Math.cos(a) / wm, Math.sin(a) / wm], [Math.cos(b), Math.sin(b)]); w.push(wm, 1);
    if (s < spans - 1) knots.push((s + 1) / spans, (s + 1) / spans);
  }
  knots.push(1, 1, 1);
  return { pts, w, knots };
}

function validateRevolveInput(input: RevolveInput): void {
  if (!input || typeof input !== 'object' || !Array.isArray(input.profile)) {
    brepInput('revolve: input must be an object with a profile array');
  }
  if (
    !input.axis ||
    typeof input.axis !== 'object' ||
    !Array.isArray(input.axis.origin) ||
    input.axis.origin.length < 2 ||
    !Number.isFinite(input.axis.origin[0]) ||
    !Number.isFinite(input.axis.origin[1]) ||
    !Array.isArray(input.axis.direction) ||
    input.axis.direction.length < 2 ||
    !Number.isFinite(input.axis.direction[0]) ||
    !Number.isFinite(input.axis.direction[1])
  ) {
    brepInput('revolve: input.axis must have finite 2D origin and direction arrays');
  }
}

export function revolveProfile(input: RevolveInput): Brep {
  validateRevolveInput(input);
  if (input.holes?.length) return revolveHollow(input);
  return revolveOuterProfile(input);
}

interface SweepClearance {
  readonly minimum: number;
  readonly refuse: () => never;
}

/** Revolve a Sweep section while keeping every point strictly on the outward side of the axis. */
export function revolveSweepProfile(input: RevolveInput, clearance: SweepClearance): Brep {
  validateRevolveInput(input);
  return input.holes?.length ? revolveHollow(input, clearance) : revolveOuterProfile(input, clearance);
}

/**
 * When a closed spline profile has all authored vertices on one side of the revolve axis (r >= 0 or
 * r <= 0, with at least one vertex strictly off-axis), periodic spline interpolation across two
 * consecutive axis vertices (`[0, z1] -> [0, z0]`) bows into the opposite half-plane (r < 0).
 * Replace such axis-spanning spline chords with exact straight axial lines so they bound no wall
 * while preserving strict rejection whenever any authored vertex or off-axis curve crosses the axis.
 */
function sanitizeAxisBoundaryNurbs(
  segments: readonly ProfileSegment[],
  axisOrigin: Point,
  sVec: Point,
): ProfileSegment[] {
  if (!segments.some(seg => seg.kind === 'nurbs')) return [...segments];
  const rhoOf = (p: readonly number[]): number => (p[0] - axisOrigin[0]) * sVec[0] + (p[1] - axisOrigin[1]) * sVec[1];
  const tolOf = (p: readonly number[]): number => 1e-9 * Math.max(1, Math.abs(p[0]), Math.abs(p[1]));
  let vertexSide = 0;
  for (const seg of segments) {
    const r = rhoOf(seg.start);
    if (Math.abs(r) <= tolOf(seg.start)) continue;
    const sg = Math.sign(r);
    if (vertexSide && sg !== vertexSide) return [...segments];
    vertexSide = sg;
  }
  if (!vertexSide) return [...segments];
  return segments.map((seg): ProfileSegment => {
    if (seg.kind !== 'nurbs') return seg;
    if (Math.abs(rhoOf(seg.start)) > tolOf(seg.start) || Math.abs(rhoOf(seg.end)) > tolOf(seg.end)) {
      return seg;
    }
    const allNonPositive = seg.controlPoints.every(cp => rhoOf(cp) * vertexSide <= tolOf(cp));
    if (!allNonPositive) return seg;
    const length = Math.hypot(seg.end[0] - seg.start[0], seg.end[1] - seg.start[1]);
    return { kind: 'line', start: seg.start, end: seg.end, length };
  });
}

function revolveOuterProfile(input: RevolveInput, clearance?: SweepClearance, prefixShellIds = false): Brep {
  const id = input.id ?? 'revolve', deg = input.angle;
  if (!(typeof deg === 'number' && deg > 0 && deg <= 360)) brepInput('revolve: the angle must be in (0, 360] degrees');
  const startDeg = input.startAngle ?? 0;
  if (!(isFiniteNum(startDeg) && Math.abs(startDeg) < 360)) {
    brepInput('revolve: startAngle must be in (-360, 360) degrees');
  }
  const alpha = deg * Math.PI / 180, startPhi = startDeg * Math.PI / 180, full = deg === 360;
  const [dx, dy] = input.axis.direction, dl = Math.hypot(dx, dy);
  if (!(dl > 0)) brepInput('revolve: the axis needs a direction');
  const d: Point = [dx / dl, dy / dl, 0], s: Point = [-d[1], d[0], 0], z: Point = [0, 0, 1], A0: Point = [input.axis.origin[0], input.axis.origin[1], 0];
  const loop0 = buildProfileLoop(input.profile, { maximumSegments: 1024 }), built = sanitizeAxisBoundaryNurbs(loop0.segments, A0, s);
  // (Tagged sides by the authored segment, a clockwise loop having been reversed; a circle's two halves its one tag.)
  const tags = input.sideTags, sideOf = (i: number) => tags ? sideName(id, built.length > 1 ? (loop0.reversed ? built.length - 1 - i : i) : 0, tags) : `${id}.side${i}`;
  // A single closed arc (a circle) or NURBS loop becomes two halves, so every profile edge has two vertices.
  const loop: ProfileSegment[] = built.length > 1 ? [...built] : (() => {
    const first = built[0];
    if (first.kind === 'nurbs') {
      return splitNurbs2ToMaxPoles(first, 16, 2).map(c => ({
        kind: 'nurbs' as const,
        start: [c.controlPoints[0][0], c.controlPoints[0][1]] as XY,
        end: [c.controlPoints[c.controlPoints.length - 1][0], c.controlPoints[c.controlPoints.length - 1][1]] as XY,
        degree: c.degree,
        knots: c.knots,
        controlPoints: c.controlPoints,
        weights: c.weights,
        length: nurbs2LengthAndMoments(c).length,
      }));
    }
    if (first.kind !== 'arc') brepGeometry('revolve: a profile needs at least two segments');
    const arc = first, half = arc.sweep / 2, mid = arc.startAngle + half, m: XY = [arc.center[0] + arc.radius * Math.cos(mid), arc.center[1] + arc.radius * Math.sin(mid)];
    return [{ ...arc, end: m, sweep: half, length: arc.length / 2 }, { ...arc, start: m, startAngle: mid, sweep: half, length: arc.length / 2 }];
  })(), n = loop.length;
  // Profile coordinates: h along the axis, ρ off it (towards s). The profile lies on one side, ρ > 0.
  const p3 = (p: readonly number[]): Point => [p[0], p[1], p[2] ?? 0];
  const hr = (p: readonly number[]): XY => { const q = sub(p3(p), A0); return [dot(q, d), dot(q, s)]; };
  // The profile lies on one side, ρ > 0, except at vertices on the axis (poles) and along whole lines
  // on it (the axis segments, which bound no wall).
  let side = 0;
  const axisToleranceAt = (p: readonly number[]) => 1e-9 * Math.max(1, Math.abs(p[0]), Math.abs(p[1]));
  const onAxisAt = (p: readonly number[]) => Math.abs(hr(p)[1]) <= axisToleranceAt(p);
  const axial = loop.map(seg => seg.kind === 'line' && onAxisAt(seg.start) && onAxisAt(seg.end));
  loop.forEach((seg, i) => {
    if (axial[i]) {
      if (clearance) clearance.refuse();
      return;
    }
    // A line's signed radius is affine. A circular arc's extrema are its carrier points along ±s.
    const candidates: { p: XY; interior: boolean }[] = [{ p: seg.start, interior: false }, { p: seg.end, interior: false }];
    if (seg.kind === 'arc') {
      const centre = exactPoint2FromXY([...seg.center]), zero = exactPoint2FromXY([0, 0]);
      // Subtract authored coordinates as exact homogeneous rationals, before any Number rounding.
      const ray = (q: XY): ExactPoint2 => {
        const e = exactPoint2FromXY(q), denominator = e.w * centre.w;
        return exactPoint2(e.x * centre.w - centre.x * e.w, denominator,
          e.y * centre.w - centre.y * e.w, denominator);
      };
      // The same half-plane/cross ordering as the exact planar arrangement, from +X counter-clockwise.
      const half = (v: ExactPoint2) => v.y > 0n || (v.y === 0n && v.x > 0n) ? 0 : 1;
      const less = (a: ExactPoint2, b: ExactPoint2) => half(a) !== half(b)
        ? half(a) < half(b) : exactOrient2(zero, a, b) > 0;
      const sameRay = (a: ExactPoint2, b: ExactPoint2) => half(a) === half(b) && exactOrient2(zero, a, b) === 0;
      const first = ray(seg.start), last = ray(seg.end), [start, end] = seg.sweep > 0 ? [first, last] : [last, first];
      if ((start.x === 0n && start.y === 0n) || (end.x === 0n && end.y === 0n) || sameRay(start, end)) {
        brepGeometry('revolve: the arc direction cannot be determined from its endpoint rays');
      }
      for (const sign of [-1, 1]) {
        const critical = exactPoint2FromXY([sign * s[0], sign * s[1]]);
        if (critical.x === 0n && critical.y === 0n) {
          brepGeometry('revolve: the arc direction cannot be determined from its endpoint rays');
        }
        if (sameRay(start, critical) || sameRay(end, critical)) continue;
        // Circular order handles both minor and major arcs, including the wrap across +X.
        const interior = less(start, end) ? less(start, critical) && less(critical, end)
          : less(start, critical) || less(critical, end);
        if (interior) {
          const p: XY = [seg.center[0] + sign * seg.radius * s[0], seg.center[1] + sign * seg.radius * s[1]];
          candidates.push({ p, interior: true });
        }
      }
    } else if (seg.kind === 'nurbs') {
      const [u0, u1] = nurbs2Domain(seg);
      const count = 48;
      for (let k = 1; k < count; k++) {
        const pt = evaluateNurbs2(seg, u0 + ((u1 - u0) * k) / count);
        candidates.push({ p: [pt[0], pt[1]], interior: true });
      }
    }
    for (const { p, interior } of candidates) {
      const rho = hr(p)[1];
      if (clearance && rho <= Math.max(clearance.minimum, axisToleranceAt(p))) clearance.refuse();
      if (onAxisAt(p)) { if (!interior) continue; brepGeometry('revolve: the profile touches the axis between its vertices'); }
      if (side && Math.sign(rho) !== side) brepGeometry('revolve: the profile crosses the axis');
      side = Math.sign(rho);
    }
  });
  if (!side) brepGeometry('revolve: the profile lies on the axis');
  const pole = loop.map(seg => onAxisAt(seg.start));
  // Two walls meeting on the axis at one vertex pinch a full turn to a point (not a manifold solid).
  if (full) loop.forEach((_, v) => { if (pole[v] && !axial[v] && !axial[(v + n - 1) % n]) brepGeometry('revolve: the profile meets the axis at a single vertex between two walls (the solid would pinch to a point there)'); });
  // Keep ρ positive: flip s (and so the turning direction stays towards +Z by flipping d as well).
  const S: Point = side > 0 ? s : neg(s), D: Point = side > 0 ? d : neg(d);
  const toHR = (p: readonly number[]): XY => { const q = sub(p3(p), A0); return [dot(q, D), dot(q, S)]; };
  const at = (h: number, rho: number, phi: number): Point => add(addScaled(A0, D, h), addScaled(scale(S, rho * Math.cos(phi)), z, rho * Math.sin(phi)));
  const stations = full
    ? [startPhi, startPhi + Math.PI, startPhi + 2 * Math.PI]
    : alpha <= Math.PI
      ? [startPhi, startPhi + alpha]
      : [startPhi, startPhi + alpha / 2, startPhi + alpha];
  const parts = stations.length - 1;
  const station = (k: number) => full && k === parts ? 0 : k;
  // A pole is one vertex at every station; an axis segment is one edge (a cap edge of a partial turn).

  // Profile curves (in XY, z = 0) and their (h, ρ) control points.
  const profileCurves = loop.map((seg, i) => segmentCurve(seg as ProfileSegment, 0, `${id}_p${i}`));
  const rotateCurve = (c: Curve, phi: number, cid: string): Curve => ({ ...c, id: cid, controlPoints: c.controlPoints.map(p => { const [h, r] = toHR(p); return at(h, r, phi); }) });
  const vertices: { id: string; point: Point }[] = [], vid = (k: number, v: number) => pole[v % n] ? `${id}_pole${v % n}` : `${id}_v${station(k)}_${v % n}`;
  for (let k = 0; k < (full ? parts : parts + 1); k++) for (let v = 0; v < n; v++) { if (pole[v] && k > 0) continue; const [h, r] = toHR([loop[v].start[0], loop[v].start[1], 0]); vertices.push({ id: vid(k, v), point: pole[v] ? at(h, 0, 0) : at(h, r, stations[k]) }); }
  const edges: { id: string; curve: Curve; vertices: [string, string] }[] = [];
  const pid = (k: number, i: number) => axial[i] ? `${id}_axis${i}` : `${id}_pe${station(k)}_${i}`, aid = (k: number, v: number) => `${id}_ae${k}_${v}`;
  for (let k = 0; k < (full ? parts : parts + 1); k++) loop.forEach((_, i) => {
    if (axial[i] && (full || k > 0)) return;
    edges.push({ id: pid(k, i), curve: rotateCurve(profileCurves[i], axial[i] ? 0 : stations[k], pid(k, i)), vertices: [vid(k, i), vid(k, i + 1)] });
  });
  for (let k = 0; k < parts; k++) for (let v = 0; v < n; v++) {
    if (pole[v]) continue;
    const [h, r] = toHR([loop[v].start[0], loop[v].start[1], 0]), arc = unitArc(stations[k + 1] - stations[k]), c0 = Math.cos(stations[k]), s0 = Math.sin(stations[k]);
    const cps = arc.pts.map(([x, y]): Point => { const X = x * c0 - y * s0, Y = x * s0 + y * c0; return add(addScaled(A0, D, h), addScaled(scale(S, r * X), z, r * Y)); });
    edges.push({ id: aid(k, v), curve: makeCurve(aid(k, v), 2, arc.knots, cps, arc.w), vertices: [vid(k, v), vid(k + 1, v)] });
  }
  // Every edge starts and ends exactly on its vertices (rotations computed two ways differ in the last bits).
  const pointOf = indexFieldById(vertices, 'point');
  for (const e of edges) { const cp = e.curve.controlPoints as Point[]; cp[0] = pointOf.get(e.vertices[0])!; cp[cp.length - 1] = pointOf.get(e.vertices[1])!; }

  // Faces: the wall of every profile segment over every part, and the end caps of a partial turn.
  // Orient analytically from the right-handed (D, S, z) revolution frame and CCW (h, ρ) profile:
  // - Non-planar revolved walls have ∂P/∂u × ∂P/∂v = −ρ (dφ/du) n_out, so sense is always 'reversed'.
  // - Planar annulus walls (e1 = S, e2 = z) have ∂P/∂u × ∂P/∂v = S × z = +D, so sense matches nh >= 0.
  // - Every wall's outer loop follows (+v at φ0, +u at v1, −v at φ1, −u at v0), guaranteeing opposite-sense
  //   edge pairing across all neighboring walls and end caps even for strongly curved NURBS control polygons.
  const faces: { id: string; name: string; surface: Surface; sense: 'forward' | 'reversed'; analytic?: AnalyticSurfaceDescriptor; loops: { kind: 'outer' | 'inner'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] }[] = [];
  const faceSegIdx: number[] = [];
  loop.forEach((seg, i) => {
    if (axial[i]) return;
    const c = profileCurves[i], [t0, t1] = curveDomain(c), mid = evaluateCurve(c, (t0 + t1) / 2), ahead = evaluateCurve(c, (t0 + t1) / 2 + (t1 - t0) * 1e-4);
    const tan = dir3(ahead, mid), right: Point = [tan[1], -tan[0], 0]; // outward in the sketch plane (material on the left)
    const [nh, nr] = [dot(right, D), dot(right, S)], [h0, r0] = toHR(seg.start), [h1, r1] = toHR(seg.end);
    const isPlanarAnnulus = seg.kind === 'line' && Math.abs(h1 - h0) <= 1e-8 * Math.max(1, Math.abs(h0), Math.abs(h1), Math.abs(r1 - r0));
    const hAnnulus = 0.5 * (h0 + h1);
    let wallAnalytic: AnalyticSurfaceDescriptor | undefined;
    if (seg.kind === 'line') {
      if (isPlanarAnnulus) {
        wallAnalytic = analyticPlane(addScaled(A0, D, hAnnulus), scale(D, nh >= 0 ? 1 : -1));
      } else if (Math.abs(r1 - r0) <= 1e-8 * Math.max(1, r0, r1, Math.abs(h1 - h0))) {
        const radius = (r0 + r1) / 2;
        if (radius > 0) wallAnalytic = analyticCylinder(A0, D, radius, nr >= 0 ? 1 : -1);
      } else {
        const dh = h1 - h0, dr = r1 - r0, halfAngle = Math.atan2(Math.abs(dr), Math.abs(dh));
        if (halfAngle > 0 && halfAngle < Math.PI / 2) {
          const incAxis = dr * dh > 0 ? D : neg(D);
          const minH = r0 <= r1 ? h0 : h1, minR = clamp(r1, 0, r0);
          wallAnalytic = analyticCone(addScaled(A0, D, minH), incAxis, minR, halfAngle, nr >= 0 ? 1 : -1);
        }
      }
    } else if (seg.kind === 'arc') {
      const [hc, rc] = toHR(seg.center), [hm, rm] = toHR(mid);
      const outSign: 1 | -1 = (hm - hc) * nh + (rm - rc) * nr >= 0 ? 1 : -1;
      const center = addScaled(A0, D, hc);
      if (Math.abs(rc) <= 1e-9 * Math.max(1, seg.radius)) wallAnalytic = analyticSphere(center, seg.radius, outSign);
      else if (rc > 0) wallAnalytic = analyticTorus(center, D, rc, seg.radius, outSign);
    }
    for (let k = 0; k < parts; k++) {
      const phi0 = stations[k], phi1 = stations[k + 1];
      let surface: Surface;
      const arc = unitArc(phi1 - phi0), c0 = Math.cos(phi0), s0 = Math.sin(phi0);
      const ring = (h: number, r: number) => arc.pts.map(([x, y]): Point => { const X = x * c0 - y * s0, Y = x * s0 + y * c0; return add(addScaled(A0, D, h), addScaled(scale(S, r * X), z, r * Y)); });
      if (isPlanarAnnulus) {
        // Across the axis: a planar annulus sector, as a bilinear patch over its bounds in its plane.
        const rmax = Math.max(r0, r1) / Math.cos(Math.min(Math.PI / 2, phi1 - phi0) / 2) * 1.01, centre = addScaled(A0, D, hAnnulus);
        const e1 = S, e2 = z, p = (a: number, b: number): Point => add(centre, addScaled(scale(e1, a), e2, b));
        surface = bilinearSurface(`${id}_f${i}_${k}`, p(-rmax, -rmax), p(-rmax, rmax), p(rmax, -rmax), p(rmax, rmax));
      } else {
        // U around the axis (the arc), V along the profile segment; weights multiply.
        const prof = c.controlPoints.map(toHR), pw = c.weights;
        surface = makeSurface(`${id}_f${i}_${k}`, 2, c.degree, arc.knots, c.knots, arc.pts.map((_, a) => prof.map(([h, r]) => ring(h, r)[a])), arc.w.map(wa => pw.map(wp => wa * wp)));
      }
      // A pole end has no arc edge: the loop passes through the pole vertex.
      const uses = ([brepUse(pid(k, i), 'forward'), pole[(i + 1) % n] ? null : brepUse(aid(k, (i + 1) % n), 'forward'), brepUse(pid(k + 1, i), 'reversed'), pole[i] ? null : brepUse(aid(k, i), 'reversed')] as const)
        .filter(u => u !== null).map(u => ({ edge: u!.edge, sense: u!.sense as 'forward' | 'reversed' }));
      const sense: 'forward' | 'reversed' = isPlanarAnnulus ? (nh >= 0 ? 'forward' : 'reversed') : 'reversed';
      faces.push({ id: `${id}_f${i}_${k}`, name: tags && built.length === 1 ? `${sideOf(i)}#${i * parts + k + 1}` : parts > 1 ? `${sideOf(i)}#${k + 1}` : sideOf(i), surface, sense, ...(wallAnalytic ? { analytic: wallAnalytic } : {}), loops: [brepOuterLoop(uses)] });
      faceSegIdx.push(i);
    }
  });
  if (!full) for (const [k, name] of [[0, 'start'], [parts, 'end']] as const) {
    const phi = stations[k], radial = addScaled(scale(S, Math.cos(phi)), z, Math.sin(phi)), outward = k === 0 ? neg(addScaled(scale(S, -Math.sin(phi)), z, Math.cos(phi))) : addScaled(scale(S, -Math.sin(phi)), z, Math.cos(phi));
    const capPts: readonly XY[] = loop.flatMap(sg => sg.kind === 'nurbs' ? sg.controlPoints : [sg.start]);
    const hs = capPts.map(pt => toHR(pt)[0]), rs = capPts.map(pt => toHR(pt)[1]), pad = 1 + Math.max(...rs);
    const [ha, hb] = [Math.min(...hs) - pad, Math.max(...hs) + pad], [ra, rb] = [0, Math.max(...rs) + pad];
    const p = (h: number, r: number): Point => addScaled(addScaled(A0, D, h), radial, r);
    const surface: Surface = bilinearSurface(`${id}_${name}`, p(ha, ra), p(ha, rb), p(hb, ra), p(hb, rb));
    // End-cap surface has ∂P/∂u × ∂P/∂v = D × radial = +T_phi(φ).
    const uses = k === 0
      ? loop.map((_, idx) => (brepUse(pid(0, n - 1 - idx), 'reversed')))
      : loop.map((_, i) => (brepUse(pid(parts, i), 'forward')));
    const sense: 'forward' | 'reversed' = k === 0 ? 'reversed' : 'forward';
    faces.push({ id: `${id}_${name}`, name: `${id}.${name}`, surface, sense, analytic: analyticPlane(A0, unit(outward)), loops: [brepOuterLoop(uses)] });
    faceSegIdx.push(-1);
  }
  const components = partitionConnectedFaceComponents(faces);
  const shellId = prefixShellIds ? `${id}_s` : 's';
  const shells = components.length <= 1
    ? [{ id: shellId, closed: true, faces }]
    : (() => {
        // When a full-turn profile touches the axis on ≥ 2 disjoint intervals, each contiguous
        // non-axial wall chain forms its own closed shell (1 outer + k inner cavity shells).
        // Rank shells by signed Pappus volume ∮ h ρ dρ (axial edges contribute 0 because ρ = 0)
        // so the positive outer shell is always emitted first as `s`.
        const hrOf2D = (x: number, y: number): XY => { const q = sub([x, y, 0], A0); return [dot(q, D), dot(q, S)]; };
        const drDot: XY = [S[0], S[1]];
        const scored = components.map(idxs => {
          const seenSeg = new Set<number>();
          let signedMoment = 0;
          for (const fi of idxs) {
            const si = faceSegIdx[fi];
            if (si < 0 || seenSeg.has(si)) continue;
            seenSeg.add(si);
            signedMoment += segmentMoment(loop[si], hrOf2D, drDot, 0, 1);
          }
          return { idxs, signedMoment };
        });
        scored.sort((a, b) => b.signedMoment - a.signedMoment);
        return scored.map((comp, ci) => ({
          id: ci === 0 ? shellId : (prefixShellIds ? `${id}_hole${ci - 1}` : `hole${ci - 1}`),
          closed: true,
          faces: comp.idxs.map(fi => faces[fi]),
        }));
      })();
  const brep = buildBrep({ source: { family: 'revolve', id }, vertices, edges: edges.map(e => ({ ...e, name: e.id })),
    bodies: [brepSolidBody(`${id}_body`, shells)] });
  return nameRevolvedEdges(brep);
}

/** Name each edge from its current face owners in native revolve order. */
export function nameRevolvedEdges(brep: Brep): Brep {
  const faceName = new Map(brep.faces.map(face => [face.id, face.name!]));
  const loopFace = indexFieldById(brep.loops, 'face');
  const owners = new Map<string, string[]>();
  for (const use of brep.coedges) {
    const names = owners.get(use.edge) ?? [];
    names.push(faceName.get(loopFace.get(use.loop)!)!);
    owners.set(use.edge, names);
  }
  const base = (edge: Brep['edges'][number]) => [...new Set(owners.get(edge.id))].sort().join('|');
  const counts = new Map<string, number>(), seen = new Map<string, number>();
  for (const edge of brep.edges) {
    const name = base(edge);
    incMapCount(counts, name);
  }
  const edges = brep.edges.map(edge => {
    const name = base(edge), index = (seen.get(name) ?? 0) + 1;
    seen.set(name, index);
    return { ...edge, name: counts.get(name)! > 1 ? `${name}#${index}` : name };
  });
  return { ...brep, edges };
}

/**
 * Mass properties of a revolved profile in closed form: dV = ρ dφ dA over the profile in (h, ρ), with
 * the φ integrals done exactly and the profile moments ∫∫ hᵐρᵏ dA by Green's theorem (Gauss–Legendre
 * on each segment: exact for lines, far below rounding for arcs).
 */
/** The revolved solid's mass properties in closed form (MMGS: density g/cm³; R7.3b). */
export function revolveMassProperties(input: RevolveInput, density: number): { volume: number; mass: number; centroid: Point; inertia: [[number, number, number], [number, number, number], [number, number, number]]; method: 'closed-form'; siInertia: NativeSIInertiaResult } {
  if (!(density > 0 && Number.isFinite(density))) brepInput('a positive finite density is required');
  const alpha = input.angle * Math.PI / 180, [dx, dy] = input.axis.direction, dl = Math.hypot(dx, dy);
  let D: Point = [dx / dl, dy / dl, 0], S: Point = [-D[1], D[0], 0]; const Z: Point = [0, 0, 1], A0: Point = [input.axis.origin[0], input.axis.origin[1], 0];
  const { loops: rawLoops, depths } = profileLoops(input);
  const loops = rawLoops.map(l => sanitizeAxisBoundaryNurbs(l, A0, S)), loop = loops[0];
  const hrOf = (x: number, y: number): XY => { const q: Point = [x - A0[0], y - A0[1], 0]; return [dot(q, D), dot(q, S)]; };
  // The side of the axis the profile lies on (from a point off it: a vertex may be on the axis).
  const off = loop.map(sg => {
    if (sg.kind === 'line') return [(sg.start[0] + sg.end[0]) / 2, (sg.start[1] + sg.end[1]) / 2] as const;
    if (sg.kind === 'arc') return [sg.center[0] + sg.radius * Math.cos(sg.startAngle + sg.sweep / 2), sg.center[1] + sg.radius * Math.sin(sg.startAngle + sg.sweep / 2)] as const;
    const [a, b] = nurbs2Domain(sg);
    return evaluateNurbs2(sg, 0.5 * (a + b));
  }).map(([x, y]) => hrOf(x, y)[1]).find(r => Math.abs(r) > 1e-9) ?? 1;
  if (off < 0) { D = neg(D); S = neg(S); }
  // ∫∫ hᵐ ρᵏ dA = ∮ hᵐ⁺¹ ρᵏ / (m + 1) dρ (the profile runs counter-clockwise in x, y; in (h, ρ) the
  // orientation is the same when (D, S) is right-handed in the plane, which it is: S = D rotated +90°).
  const drDot: XY = [S[0], S[1]];
  const moment = (m: number, k: number) => {
    let acc = 0;
    for (const [index, boundary] of loops.entries()) {
      const sign = depths[index] % 2 === 0 ? 1 : -1;
      for (const seg of boundary) acc += sign * segmentMoment(seg, hrOf, drDot, m, k);
    }
    return acc;
  };
  // φ integrals over [φ₀, φ₀ + α].
  const phi0 = ((input.startAngle ?? 0) * Math.PI) / 180, phi1 = phi0 + alpha;
  const c1 = phi0 === 0 ? Math.sin(alpha) : Math.sin(phi1) - Math.sin(phi0);
  const s1 = phi0 === 0 ? 1 - Math.cos(alpha) : Math.cos(phi0) - Math.cos(phi1);
  const cc = phi0 === 0 ? alpha / 2 + Math.sin(2 * alpha) / 4 : alpha / 2 + (Math.sin(2 * phi1) - Math.sin(2 * phi0)) / 4;
  const ss = phi0 === 0 ? alpha / 2 - Math.sin(2 * alpha) / 4 : alpha / 2 - (Math.sin(2 * phi1) - Math.sin(2 * phi0)) / 4;
  const sc = phi0 === 0 ? Math.sin(alpha) ** 2 / 2 : (Math.cos(2 * phi0) - Math.cos(2 * phi1)) / 4;
  // In the local frame (h along D, a = ρ cos φ along S, b = ρ sin φ along Z), dV = ρ dφ dA.
  const V = alpha * moment(0, 1), Ih = alpha * moment(1, 1), Ia = c1 * moment(0, 2), Ib = s1 * moment(0, 2);
  const Ihh = alpha * moment(2, 1), Iaa = cc * moment(0, 3), Ibb = ss * moment(0, 3), Iha = c1 * moment(1, 2), Ihb = s1 * moment(1, 2), Iab = sc * moment(0, 3);
  const ch = Ih / V, ca = Ia / V, cb = Ib / V;
  const k = density * 1e-3;
  const hh = Ihh - V * ch * ch, aa = Iaa - V * ca * ca, bb = Ibb - V * cb * cb, ha = Iha - V * ch * ca, hb = Ihb - V * ch * cb, ab = Iab - V * ca * cb;
  // Local inertia tensor (products stored as −∫xy dm), rotated to world: columns D, S, Z.
  const L = [[k * (aa + bb), -k * ha, -k * hb], [-k * ha, k * (hh + bb), -k * ab], [-k * hb, -k * ab, k * (hh + aa)]], R = [D, S, Z];
  const world = [0, 1, 2].map(i => [0, 1, 2].map(j => { let v = 0; for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) v += R[p][i] * L[p][q] * R[q][j]; return v; })) as [[number, number, number], [number, number, number], [number, number, number]];
  const centroid = add(addScaled(A0, D, ch), addScaled(scale(S, ca), Z, cb));
  return { volume: V, mass: density * V * 1e-3, centroid, inertia: world, method: 'closed-form', siInertia: unsupportedSIInertia('revolved') };
}
