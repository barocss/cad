// Analytic corner, straight, translational, coaxial, and circular arc rolling-ball tool builders.
import { buildBrep, checkBrep, lineCurve, type Brep, type BrepFace, bilinearSurface, isForward, brepSolidBody } from '../brep/brep-core.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import { reportStageProgress, throwIfCancelled } from '../core/cancel.js';
import { planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { booleanAnalytic, booleanAnalyticTraced, faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { planHalfRingFillet, planQuarterSweepRimFillet, retainHalfRingFilletCharts, separateHalfRingFilletTools } from '../brep/exact-ring-intersect.js';
import { bindQuarterSweepFilletContacts } from '../brep/quarter-sweep-fillet-bindings.js';
import { bindFittedHelixFilletContacts, planFittedHelixFilletContact } from '../brep/fitted-helix-fillet-bindings.js';
import { bindStraightSweepRimFilletBindings, straightSweepRimFilletCandidate } from '../brep/straight-sweep-rim-fillet-bindings.js';
import { retainCircularFilletContacts, retainSweepCircularJoinBindings, retainTracedCircularJoinBindings } from '../brep/sweep-circular-join-bindings.js';
import { recordSphericalBoxArea } from '../brep/spherical-box-area.js';
import { brepFromPrismatic, nameEdges, prismaticFromProfile } from '../brep/prismatic-solid.js';
import { revolveProfile } from '../brep/revolve.js';
import { transformBrep } from '../brep/brep-transform.js';
import { circleOf, planar } from '../brep/brep-tessellate.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { findDownstreamPlanarFace, isCliffEndConcave, solveChamferOverflowSection, solveCliffSection, solveSmoothFilletOverflowSection, type CliffSectionResult } from './cliff-fillet.js';
import { acrossOf, chamferSection, filletSection, refuseFillet, type SectionSide } from './fillet-section.js';
import { contactFacesOf, invertOn, normalOn, ringFillet, sheetOf, type CornerInput, type EndPlane, type EndSurface, type FilletReport, type RadiusAt, type RingChamfer, type RingInput, type SectionShape } from './rolling-ball.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, dist2, clamp, dir3, neg, len2, triCross, unitCross, reject3, clone3, addScaled2 } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Point, Surface, XY } from '../types.js';
import type { ProfileSegmentInput } from '../brep/profile-loop-core.js';

import {
  chamferLegs, concaveSupportTurnAwayIndex, convexAt, cornerProfile, faceReach, findCompetingFilletOnPlane, finishSize, fitsFaces, geoOf, intoFaces, isStraightCurve, normalOf, onCurve, outwardNormal, Overflow, planeReach, squareRefusal, trueReach,
  type ChamferProfile, type Chart, type EdgeFinishKind, type Geo, type PlaneFilletCandidate, type Use,
} from './edge-finish-reach.js';
import { resolvePerEdgeRadii, tryBuildLocalSetbackSolid } from './setback-corner.js';

import { TAU, refuse, named, type Edge, type StraightCliffPlan } from './edge-finish-diagnostics.js';
import { indexById } from '../core/kernel-ssot-utils.js';

import { makeDiagnostic } from '../core/barocss-error.js';

const UNIT_ORTHO_CORNER_ID = '__ortho_corner_unit__';
const UNIT_ORTHO_V_RH: Point = [-1, -1, -1];
const UNIT_ORTHO_V_LH: Point = [-1, -1, 1];
const UNIT_ORTHO_C: Point = [0, 0, 0];
const UNIT_ORTHO_OUTS_RH: readonly Point[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const UNIT_ORTHO_OUTS_LH: readonly Point[] = [[1, 0, 0], [0, 1, 0], [0, 0, -1]];
let cachedUnitOrthoCornerRH: Brep | null = null;
let cachedUnitOrthoCornerLH: Brep | null = null;
let cachedUnitBall: Brep | null = null;

function unitCornerBall(): Brep {
  if (!cachedUnitBall) {
    cachedUnitBall = revolveProfile({
      id: '__corner_unit_ball__',
      profile: [{ kind: 'arc', start: [0, -1], center: [0, 0], direction: 'ccw' }, { kind: 'line', start: [0, 1] }],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    });
  }
  return cachedUnitBall;
}

function buildCornerTool(V: Point, C: Point, outs: readonly Point[], r: number, id: string): Brep {
  const rays = [[0, 1, 2], [1, 2, 0], [2, 0, 1]].map(([i, j, k]) => { const u = unitCross(outs[i], outs[j]); return dot(u, outs[k]) < 0 ? u : neg(u); });
  const reach = 4 * (dist(V, C) + r), pts: Point[] = [C, ...rays.map(u => addScaled(C, u, reach))];
  const cone = tetrahedron(pts, `${id}.tool`);
  // The ball turned so its poles and seam lie off the corner patch: its axis square to the direction towards V (the
  // patch lies within the cone's 55° of that direction, the poles 90° from it), its seam opposite V. On the pole — the
  // corner's apex, as before — the quadrature over the trimmed domain did not converge (1e-5 of a rounded box). Tried at
  // D93, the Boolean then failed on some boxes; since R10.B it does not (D99).
  const toward = dir3(V, C), any = unit(addScaled(outs[0], outs[1], 0.37)), side = unit(reject3(any, toward));
  const axis = unitCross(toward, side), e1 = neg(toward), e3 = cross(e1, axis);
  const placed = transformBrep(unitCornerBall(), {
    matrix: [r * e1[0], r * axis[0], r * e3[0], r * e1[1], r * axis[1], r * e3[1], r * e1[2], r * axis[2], r * e3[2]],
    offset: clone3(C),
  });
  return booleanAnalytic(cone, { ...placed, faces: placed.faces.map(f => Object.assign({}, f, { name: `${id}.face` })) }, 'difference', { id: `${id}_c` });
}

/**
 * The corner tool of three fillets meeting at V: the cone from the ball's centre C bounded by the planes
 * through C square to the three edges (leaving V along `outs`), capped well beyond V, less the ball.
 * Mutually orthogonal trihedral corners share cached unit right/left-handed corner templates scaled and
 * rotated into place with positive determinant so orientation, seam alignment, descriptors, and patches match.
 */
export function cornerTool(V: Point, C: Point, outs: Point[], r: number, id: string): Brep {
  if (
    outs.length === 3
    && Math.abs(len(outs[0]) - 1) <= 1e-12
    && Math.abs(len(outs[1]) - 1) <= 1e-12
    && Math.abs(len(outs[2]) - 1) <= 1e-12
    && Math.abs(dot(outs[0], outs[1])) <= 1e-12
    && Math.abs(dot(outs[1], outs[2])) <= 1e-12
    && Math.abs(dot(outs[2], outs[0])) <= 1e-12
  ) {
    const expectedVC = scale(add(add(outs[0], outs[1]), outs[2]), -r);
    if (dist(sub(V, C), expectedVC) <= 1e-9 * Math.max(1, r)) {
      const rh = dot(cross(outs[0], outs[1]), outs[2]) >= 0;
      const u0 = outs[0];
      const u1 = outs[1];
      const u2 = rh ? outs[2] : neg(outs[2]);
      const template = rh
        ? (cachedUnitOrthoCornerRH ??= buildCornerTool(UNIT_ORTHO_V_RH, UNIT_ORTHO_C, UNIT_ORTHO_OUTS_RH, 1, UNIT_ORTHO_CORNER_ID))
        : (cachedUnitOrthoCornerLH ??= buildCornerTool(UNIT_ORTHO_V_LH, UNIT_ORTHO_C, UNIT_ORTHO_OUTS_LH, 1, UNIT_ORTHO_CORNER_ID));
      const renamed = transformBrep(
        template,
        {
          matrix: [r * u0[0], r * u1[0], r * u2[0], r * u0[1], r * u1[1], r * u2[1], r * u0[2], r * u1[2], r * u2[2]],
          offset: clone3(C),
        },
        name => name.startsWith(`${UNIT_ORTHO_CORNER_ID}.`) ? `${id}${name.slice(UNIT_ORTHO_CORNER_ID.length)}` : name,
      );
      return { ...renamed, source: { ...renamed.source, id: `${id}_c` } };
    }
  }
  return buildCornerTool(V, C, outs, r, id);
}

/** A tetrahedron as a planar B-rep, faces pointing out. */
function tetrahedron(p: Point[], name: string): Brep {
  const faces = [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]].map(f => {
    const opposite = p[[0, 1, 2, 3].find(i => !f.includes(i))!], n = triCross(p[f[0]], p[f[1]], p[f[2]]);
    return dot(n, sub(opposite, p[f[0]])) > 0 ? [f[0], f[2], f[1]] : f;
  });
  const plane = (ids: number[]) => {
    const q = ids.map(i => p[i]), n = unit(triCross(q[0], q[1], q[2])), e1 = dir3(q[1], q[0]), e2 = cross(n, e1);
    const uv = q.map(x => [dotSub(x, q[0], e1), dotSub(x, q[0], e2)]), pad = 1 + Math.max(...uv.flat().map(Math.abs));
    const at = (u: number, v: number): Point => add(q[0], addScaled(scale(e1, u), e2, v));
    return bilinearSurface('tf', at(-pad, -pad), at(-pad, pad), at(pad, -pad), at(pad, pad));
  };
  const edgeIds = new Map<string, { id: string; v: [number, number] }>();
  const use = (i: number, j: number) => { const k = i < j ? `${i}-${j}` : `${j}-${i}`; let e = edgeIds.get(k); if (!e) { e = { id: 'te' + edgeIds.size, v: i < j ? [i, j] : [j, i] }; edgeIds.set(k, e); } return { edge: e.id, sense: (e.v[0] === i ? 'forward' : 'reversed') as 'forward' | 'reversed' }; };
  const faceInputs = faces.map((ids, fi) => {
    const surface = plane(ids);
    const analytic = planeDescriptorFromBilinear(surface, 'forward');
    return { id: 'tf' + fi, name, surface, sense: 'forward' as const, analytic, loops: [{ kind: 'outer' as const, uses: ids.map((v, k) => use(v, ids[(k + 1) % 3])) }] };
  });
  return buildBrep({ source: { family: 'corner-tool', id: 'corner' }, vertices: p.map((x, i) => ({ id: 'tv' + i, point: x })),
    edges: [...edgeIds.values()].map(e => ({ id: e.id, curve: lineCurve(e.id, p[e.v[0]], p[e.v[1]]), vertices: ['tv' + e.v[0], 'tv' + e.v[1]] as [string, string] })),
    bodies: [brepSolidBody('corner', [{ id: 's', closed: true, faces: faceInputs }])] });
}

/**
 * Tool faces: the finishing surface is `${id}.face`, the rest (outside the body, or inside it) `${id}.tool`.
 * The finishing face is the one through `marker` (a point of the fillet arc or chamfer line), or with no
 * marker the one that is neither a plane nor a cylinder (a revolved fillet or chamfer).
 */
export function straightTool(e: Brep['edges'][number], uses: Use[], P: Point, Q: Point, reach: number[], size: number, kind: EdgeFinishKind, id: string, trim: number[] = [0, 0], chamfer?: ChamferProfile, cliff?: StraightCliffPlan): { brep: Brep; convex: boolean } {
  const along = dir3(Q, P), sides = intoFaces(e, uses, P, along), L = dist(Q, P);
  if (dot(sides[0].w, sides[1].w) < -1 + 1e-9) refuseFillet('TANGENT_FACES', `edge ${e.name}: its faces meet tangentially; there is no corner to finish`);
  const u = cliff ? cliff.u : sides[0].w, v = cliff ? cliff.v : unit(subScaled(sides[1].w, u, dot(sides[1].w, u))), z = cross(u, v);
  const to2 = (w: Point): XY => [dot(w, u), dot(w, v)];
  const alpha = Math.acos(clamp(dot(sides[0].w, sides[1].w), -1, 1));
  const [t1, t2] = cliff
    ? [cliff.result.wideContact, cliff.result.wideContact] as [number, number]
    : kind === 'chamfer'
      ? chamferLegs(uses[0].face.name, uses[1].face.name, alpha, size, chamfer, e.name ?? e.id)
      : (() => { const t0 = finishSize(sides, size, kind); return [t0, t0] as [number, number]; })();
  const t = Math.max(t1, t2), g = cliff ? cliff.result.growth : Math.max(t, size) * 0.5;
  const profile = cliff ? cliff.result.profile : cornerProfile([0, 0], to2(sides[0].w), to2(sides[1].w), kind === 'chamfer' ? t1 : size, kind, g, e.name ?? e.id, kind === 'chamfer' ? t2 : undefined);
  // The section's extent past each end: enough to clear a cap face leaning back over the tool.
  // (A corner blend takes over the last stretch before a vertex: there the tool is cut back by `trim`.)
  const extent = (t + 2 * g) * 2, zq = dotSub(Q, P, z), ext0 = reach[0] * extent - trim[0], ext1 = reach[1] * extent - trim[1];
  const [z0, z1] = zq > 0 ? [-ext0, L + ext1] : [-L - ext1, ext0];
  const prism = brepFromPrismatic(prismaticFromProfile({ outer: profile, height: z1 - z0, from: z0, tag: `${id}_t`, ...(cliff ? { sideTags: { outer: cliff.result.tags } } : {}) }), { id: `${id}_t` });
  const tool = transformBrep(prism, { matrix: [u[0], v[0], z[0], u[1], v[1], z[1], u[2], v[2], z[2]], offset: clone3(P) });
  if (cliff) return { brep: byTag(tool, id), convex: convexAt(sides) };
  // A point of the finishing surface: midpoint of the chamfer bevel, or on the bisector for a fillet arc.
  const midAlong = addScaled(P, along, trim[0] + (L - trim[0] - trim[1]) / 2);
  const marker = kind === 'chamfer'
    ? addScaled(midAlong, addScaled(scale(sides[0].w, t1), sides[1].w, t2), 0.5)
    : addScaled(midAlong, unit(add(sides[0].w, sides[1].w)), size / Math.sin(alpha / 2) - size);
  return { brep: named(tool, id, marker), convex: convexAt(sides) };
}

/** Which closed form finishes the edge: two planes, the translational or coaxial pair, or a plane and a cylinder square to it. */
export function pairOf(e: Brep['edges'][number], uses: Use[], straight: boolean, kind: EdgeFinishKind, tol: number, soft = false): 'planes' | 'translational' | 'plane-cylinder' | 'coaxial' | 'general' {
  const gs = uses.map(u => u.geometry), none = (detail: string) => soft ? 'general' as const : refuseFillet('NOT_ANALYTIC_PAIR', detail);
  if (straight) {
    if (gs.every(g => g.kind === 'plane')) return 'planes';
    const p = e.curve.controlPoints, d = dir3(p[p.length - 1] as Point, p[0] as Point);
    if (!gs.every(g => g.kind === 'plane' ? Math.abs(dot(g.n, d)) < 1e-9 : g.kind === 'cylinder' && len(cross(g.a, d)) < 1e-9)) return none(`edge ${e.name}: its faces do not both run along it (planes along the edge, cylinders with their axis along it), and its chain is not closed; open general chains arrive with R10.2b`);
    return 'translational';
  }
  const k = circleOf(e.curve);
  if (!k) return none(`edge ${e.name}: the edge is neither a line nor a circle, and its chain is not closed; open general chains arrive with R10.2b`);
  const pl = gs.find(g => g.kind === 'plane') as Extract<FaceGeometry, { kind: 'plane' }> | undefined, cy = gs.find(g => g.kind === 'cylinder') as Extract<FaceGeometry, { kind: 'cylinder' }> | undefined;
  if (pl && cy && Math.abs(Math.abs(dot(cy.a, pl.n)) - 1) <= 1e-9 && Math.abs(k.r - cy.r) <= 1e3 * tol) return 'plane-cylinder';
  const axis = unitCross(k.e1, k.e2), onAxis = (c: Point, a: Point) => len(cross(a, axis)) < 1e-9 && len(cross(sub(c, k.c), axis)) <= 1e3 * tol;
  const coaxial = gs.every(g => g.kind === 'plane' ? Math.abs(dot(g.n, axis)) > 1 - 1e-9 : g.kind === 'cylinder' ? onAxis(g.c, g.a) : g.kind === 'revolution' && onAxis(g.R.c, g.R.a));
  if (!coaxial) return none(`edge ${e.name}: its faces are not surfaces of revolution about the circle's axis, and its chain is not closed; open general chains arrive with R10.2b`);
  return 'coaxial';
}
/** The tool's faces named by the section's tags: the fillet arc's `${id}.face`, every other `${id}.tool`. */
export function byTag(tool: Brep, id: string): Brep {
  return { ...tool, faces: tool.faces.map(f => ({ ...f, name: f.name?.includes('.side[f]') ? `${id}.face` : `${id}.tool` })) };
}

/** R10.1 (a): a straight edge between planes along it and cylinders with their axis along it — the section across, extruded. */
export function translationalTool(body: Brep, e: Brep['edges'][number], uses: Use[], P: Point, Q: Point, reach: number[], size: number, kind: EdgeFinishKind, id: string, scaleMM: number, chamfer?: ChamferProfile): { brep: Brep; convex: boolean } {
  const along = dir3(Q, P), L = dist(Q, P), sides = intoFaces(e, uses, P, along);
  const u = sides[0].w, across = subScaled(sides[1].w, u, dot(sides[1].w, u));
  if (len(across) < 1e-12) refuseFillet('TANGENT_FACES', `edge ${e.name}: its faces meet tangentially; there is no corner to finish`);
  const v = unit(across), z = cross(u, v), to2v = (w: Point): XY => [dot(w, u), dot(w, v)];
  const sec: SectionSide[] = uses.map((us, k) => {
    const g = us.geometry, w = to2v(sides[k].w), n = to2v(sides[k].n);
    return { curve: g.kind === 'cylinder' ? { kind: 'circle', c: to2v(sub(g.c, P)), r: g.r } : { kind: 'line', p: [0, 0], d: w }, w, n };
  });
  let fs: ReturnType<typeof filletSection>;
  let label: string;
  if (kind === 'chamfer') {
    const alpha = Math.acos(clamp(dot(sides[0].w, sides[1].w), -1, 1));
    const [d1, d2] = chamferLegs(uses[0].face.name, uses[1].face.name, alpha, size, chamfer, e.name ?? e.id);
    fs = chamferSection([0, 0], sec[0], sec[1], d1, d2, Math.max(d1, d2) * 0.5, e.name ?? e.id, scaleMM);
    label = `a chamfer of ${Math.max(d1, d2)} mm`;
  } else {
    fs = filletSection([0, 0], sec[0], sec[1], size, size * 0.5, e.name ?? e.id, scaleMM);
    label = `a fillet of ${size} mm`;
  }
  fitsFaces(body, e, uses, { kind: 'straight', P, d: along, u, v, L }, sec, [0, 0], fs.contacts, label, scaleMM, fs.convex, size);
  // Past each end, as a straight edge's tool.
  const t = Math.max(...fs.contacts.map(c => len2(c))), extent = (t + 2 * fs.g) * 2, zq = dotSub(Q, P, z);
  const [z0, z1] = zq > 0 ? [-reach[0] * extent, L + reach[1] * extent] : [-L - reach[1] * extent, reach[0] * extent];
  const prism = brepFromPrismatic(prismaticFromProfile({ outer: fs.profile, height: z1 - z0, from: z0, tag: `${id}_t`, sideTags: { outer: fs.tags } }), { id: `${id}_t` });
  const tool = transformBrep(prism, { matrix: [u[0], v[0], z[0], u[1], v[1], z[1], u[2], v[2], z[2]], offset: clone3(P) });
  return { brep: byTag(tool, id), convex: fs.convex };
}

/** The least ρ (first coordinate) of a closed profile of lines and arcs: its points, and each arc's leftmost point when it passes it. */
function circleAxisDiagnostic(id: string, kind: EdgeFinishKind, size: number, t: number, R: number): KernelDiagnostic {
  const safeMax = +(t > 0 ? size * (R / t) : R).toFixed(6), rad = +R.toFixed(6);
  return makeDiagnostic('RADIUS_EXCEEDS_CIRCLE', [id], `Use a ${kind} size strictly smaller than ${safeMax} mm.`, +size.toFixed(6), safeMax, 'mm', undefined, { safeMax, circleRadiusMM: rad });
}

function leastRho(profile: readonly ProfileSegmentInput[]): number {
  let least = Infinity;
  profile.forEach((s, i) => {
    least = Math.min(least, s.start[0]);
    if (s.kind !== 'arc') return;
    const end = profile[(i + 1) % profile.length].start, c = s.center, r = dist2(s.start, c);
    const a0 = Math.atan2(s.start[1] - c[1], s.start[0] - c[0]), a1 = Math.atan2(end[1] - c[1], end[0] - c[0]);
    // The sweep from a0 to a1 the arc's way; whether it passes the angle π (pointing to −ρ).
    const sweep = s.direction === 'ccw' ? ((a1 - a0) % TAU + TAU) % TAU : ((a0 - a1) % TAU + TAU) % TAU, to = s.direction === 'ccw' ? ((Math.PI - a0) % TAU + TAU) % TAU : ((a0 - Math.PI) % TAU + TAU) % TAU;
    if (to <= sweep) least = Math.min(least, c[0] - r);
  });
  return least;
}

/** Admit only a convex full-circle cap rim (small or large) of one solid frustum, independent of axis sign. */
function coneTopChamfer(body: Brep, e: Brep['edges'][number], uses: Use[], P: Point, fullCircle: boolean, sides: { n: Point; w: Point }[], tol: number, scaleMM: number): void {
  const scope = () => refuse('CAPABILITY', `[CONE_TOP_CHAMFER_SCOPE] edge ${e.name}: only a convex full-circle cap rim of one solid conical frustum is supported`);
  const cap = uses.find(u => u.geometry.kind === 'plane'), cone = uses.find(u => u.geometry.kind === 'revolution');
  if (!fullCircle || !cap || !cone || cap.geometry.kind !== 'plane' || cone.geometry.kind !== 'revolution' || cone.geometry.R.profile.kind !== 'line' || !convexAt(sides)) return scope();
  if (body.bodies.length !== 1 || body.bodies[0].kind !== 'solid' || body.bodies[0].shells.length !== 1 || body.shells.length !== 1 || !body.shells[0].closed || body.loops.some(l => l.kind !== 'outer') || body.faces.some(f => f.loops.length !== 1)) return scope();
  const circle = circleOf(e.curve)!, n = cap.geometry.n, centre = circle.c, er = dir3(P, centre), R = circle.r, margin = 1e3 * tol;
  const wc = sides[uses.indexOf(cone)].w, wp = sides[uses.indexOf(cap)].w, nc = normalOf(cone.geometry, P)!;
  if (!(dot(nc, er) > 1e-9 && dot(wc, n) < -1e-9 && dot(wp, er) < -1 + 1e-9)) return scope();
  const ends = (g: Extract<Geo, { kind: 'revolution' }>): XY[] => g.R.profile.kind === 'line' ? [g.R.profile.p, g.R.profile.q].map(p => [p[0], dotSub(addScaled(g.R.c, g.R.a, p[1]), centre, n)] as XY).sort((a, b) => b[1] - a[1]) : [];
  const [top, bottom] = ends(cone.geometry);
  if (!(Math.abs(top[0] - R) <= margin && Math.abs(top[1]) <= margin && bottom[1] < -margin)) return scope();
  const isSmall = bottom[0] > R + margin, isLarge = bottom[0] > margin && bottom[0] < R - margin;
  if (!(isSmall ? dot(nc, n) > 1e-9 && dot(wc, er) > 1e-9 : isLarge && dot(nc, n) < -1e-9 && dot(wc, er) < -1e-9)) return scope();
  let wallAngle = 0;
  const capAngle = [0, 0], edgeById = indexById(body.edges), loopById = indexById(body.loops), coedgeById = indexById(body.coedges);
  for (const face of body.faces) {
    const g = geoOf(face, scaleMM);
    if (g.kind === 'revolution') {
      const ep = ends(g);
      if (ep.length !== 2 || !g.R.patch || len(cross(g.R.a, n)) > 1e-9 || len(cross(sub(g.R.c, centre), n)) > margin || ep.some((p, i) => Math.abs(p[0] - [top, bottom][i][0]) > margin || Math.abs(p[1] - [top, bottom][i][1]) > margin) || !(dot(normalOf(g, P)!, er) > 0)) return scope();
      wallAngle += g.R.patch.span;
      continue;
    }
    if (g.kind !== 'plane') return scope();
    const h = dotSub(g.o, centre, n), k = Math.abs(h) <= margin ? 0 : Math.abs(h - bottom[1]) <= margin ? 1 : -1;
    if (k < 0 || dot(g.n, n) * (k === 0 ? 1 : -1) < 1 - 1e-9) return scope();
    const radius = k === 0 ? R : bottom[0], c = addScaled(centre, n, k === 0 ? 0 : bottom[1]);
    // A disk may have several plane patches. Its only outer boundary is the full rim;
    // shared straight seams must pass through the axis, never form a chord or a bore.
    for (const cid of loopById.get(face.loops[0])!.coedges) {
      const edge = edgeById.get(coedgeById.get(cid)!.edge)!, arc = circleOf(edge.curve);
      if (arc) {
        if (dist(arc.c, c) > margin || Math.abs(arc.r - radius) > margin || len(cross(unitCross(arc.e1, arc.e2), n)) > 1e-9) return scope();
        capAngle[k] += arc.spans.reduce((sum, s) => sum + s.phi, 0);
      } else {
        const ps = edge.curve.controlPoints;
        if (edge.curve.degree !== 1 || ps.length !== 2 || ps.some(p => Math.abs(dotSub(p, c, n)) > margin || dist(p, c) > radius + margin) || len(triCross(c, ps[0], ps[1])) > margin * radius) return scope();
      }
    }
  }
  if (Math.abs(wallAngle - TAU) > 1e-9 || capAngle.some(a => Math.abs(a - TAU) > 1e-9) || body.vertices.some(v => dotSub(v.point, centre, n) > margin || dotSub(v.point, centre, n) < bottom[1] - margin)) return scope();
}

/** Build a vertical backing prism extruded from a supporting planar face's outer boundary (SolidCraft #30516). */
function buildSupportOutlinePrism(
  body: Brep,
  face: BrepFace,
  planeGeo: Extract<Geo, { kind: 'plane' }>,
  extDown: number,
  extUp: number,
  tag: string,
): Brep | null {
  const outerLoop = body.loops.find(l => l.face === face.id && l.kind === 'outer');
  if (!outerLoop || outerLoop.coedges.length < 2) return null;

  const coedgeById = new Map<string, Brep['coedges'][number]>();
  for (let i = 0; i < body.coedges.length; i++) coedgeById.set(body.coedges[i].id, body.coedges[i]);
  const edgeById = new Map<string, Brep['edges'][number]>();
  for (let i = 0; i < body.edges.length; i++) edgeById.set(body.edges[i].id, body.edges[i]);

  const n = unit(planeGeo.n);
  const ref: Point = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const uAxis = unitCross(ref, n);
  const vAxis = cross(n, uAxis);
  const o = planeGeo.o;
  const project2 = (p: Point): XY => {
    const d = sub(p, o);
    return [dot(d, uAxis), dot(d, vAxis)];
  };

  const segments: ProfileSegmentInput[] = [];
  for (let i = 0; i < outerLoop.coedges.length; i++) {
    const co = coedgeById.get(outerLoop.coedges[i]);
    if (!co) return null;
    const edge = edgeById.get(co.edge);
    if (!edge) return null;
    const [t0, t1] = curveDomain(edge.curve);
    const pStart = evaluateCurve(edge.curve, isForward(co) ? t0 : t1);
    const pEnd = evaluateCurve(edge.curve, isForward(co) ? t1 : t0);
    if (isStraightCurve(edge.curve)) {
      segments.push({ kind: 'line', start: project2(pStart) });
      continue;
    }
    const circ = circleOf(edge.curve);
    if (!circ) return null;
    const circAxis = unitCross(circ.e1, circ.e2);
    if (len(cross(circAxis, n)) > 1e-6) return null;
    const pMid = evaluateCurve(edge.curve, 0.5 * (t0 + t1));
    const s2 = project2(pStart);
    const m2 = project2(pMid);
    const e2 = project2(pEnd);
    const c2 = project2(circ.c);
    const a0 = Math.atan2(s2[1] - c2[1], s2[0] - c2[0]);
    const aMid = Math.atan2(m2[1] - c2[1], m2[0] - c2[0]);
    const a1 = Math.atan2(e2[1] - c2[1], e2[0] - c2[0]);
    const ccwMid = ((aMid - a0) % TAU + TAU) % TAU;
    const ccwEnd = ((a1 - a0) % TAU + TAU) % TAU;
    const direction = ccwMid > 0 && ccwMid < (ccwEnd > 1e-9 ? ccwEnd : TAU) ? 'ccw' : 'cw';
    segments.push({ kind: 'arc', start: s2, center: c2, direction });
  }

  try {
    const prism = prismaticFromProfile({
      outer: segments,
      from: -extDown,
      height: extDown + extUp,
      tag,
    });
    const localBrep = brepFromPrismatic(prism);
    return transformBrep(localBrep, {
      matrix: [uAxis[0], vAxis[0], n[0], uAxis[1], vAxis[1], n[1], uAxis[2], vAxis[2], n[2]],
      offset: clone3(o),
    });
  } catch {
    return null;
  }
}

/** R10.1 (b): a circular edge between surfaces of revolution about its axis — the meridian section, revolved. */
export function coaxialTool(body: Brep, e: Brep['edges'][number], uses: Use[], P: Point, Q: Point, reach: number[], size: number, kind: EdgeFinishKind, id: string, tol: number, scaleMM: number, fullCircle: boolean, chamfer?: ChamferProfile, otherConeLeg = 0): { brep: Brep; convex: boolean } {
  const circle = circleOf(e.curve)!, axis0 = unitCross(circle.e1, circle.e2), centre = circle.c;
  const off = (x: Point) => { const d = sub(x, centre); return reject3(d, axis0); };
  const [t0, t1] = curveDomain(e.curve), travel = dir3(evaluateCurve(e.curve, t0 + 1e-6 * (t1 - t0)), P);
  const er0 = unit(off(P)), axis = dot(cross(er0, axis0), travel) > 0 ? axis0 : neg(axis0), et0 = cross(er0, axis);
  const angleOf = (x: Point) => { const r = unit(off(x)); return ((Math.atan2(dot(r, et0), dot(r, er0)) % TAU) + TAU) % TAU; };
  const closed = dist(Q, P) <= tol;
  let sweep = closed ? TAU : angleOf(Q);
  if (!closed && sweep <= 1e-12) sweep = TAU;
  const sides = intoFaces(e, uses, P, travel), R = len(off(P)), X: XY = [R, 0];
  const to2v = (w: Point): XY => [dot(w, er0), dot(w, axis)];
  const mer = (x: Point): XY => { const d = sub(x, centre), h = dot(d, axis); return [dist(d, scale(axis, h)), h]; };
  const sec: SectionSide[] = uses.map((us, k) => {
    const g = us.geometry, w = to2v(sides[k].w), n = to2v(sides[k].n);
    if (g.kind === 'revolution' && g.R.profile.kind === 'arc') {
      // The profile's circle in this edge's meridian (its centre placed in the meridian through P).
      const pc = g.R.profile.c, C3 = addScaled(addScaled(g.R.c, g.R.a, pc[1]), er0, pc[0]);
      return { curve: { kind: 'circle', c: mer(C3), r: g.R.profile.r }, w, n };
    }
    return { curve: { kind: 'line', p: X, d: w }, w, n };
  });
  // Grown outside the corner, but never across the axis (only the profile turns: the ball's far side may cross it).
  let fs: Pick<ReturnType<typeof filletSection>, 'profile' | 'tags' | 'contacts' | 'convex' | 'g'>;
  if (kind === 'chamfer') {
    const planeUse = uses.find(u => u.geometry.kind === 'plane');
    const coneUse = uses.find(u => u.geometry.kind === 'revolution' && u.geometry.R.profile.kind === 'line'
      && Math.abs(u.geometry.R.profile.q[0] - u.geometry.R.profile.p[0]) > tol
      && Math.abs(u.geometry.R.profile.q[1] - u.geometry.R.profile.p[1]) > tol);
    const isPlaneCone = !!(planeUse && coneUse);
    // Pointed cone base rim (apex r === 0, single planar cap, convex full-circle rim) uses the general coaxial chamfer path (#30778).
    const isPointedConeBase = isPlaneCone && fullCircle && convexAt(sides) && coneUse.geometry.kind === 'revolution'
      && coneUse.geometry.R.profile.kind === 'line'
      && Math.min(coneUse.geometry.R.profile.p[0], coneUse.geometry.R.profile.q[0]) <= 1e3 * tol;
    if (isPlaneCone && !isPointedConeBase) {
      coneTopChamfer(body, e, uses, P, fullCircle, sides, tol, scaleMM);
      const tooLarge = () => refuse('PARAMETER', `[CONE_TOP_CHAMFER_SIZE] edge ${e.name}: the distance must stay strictly inside both faces and away from the axis`);
      if (!(Number.isFinite(size) && size > 0)) return tooLarge();
      const alpha = Math.acos(clamp(sec[0].w[0] * sec[1].w[0] + sec[0].w[1] * sec[1].w[1], -1, 1));
      const [d0, d1] = chamferLegs(uses[0].face.name, uses[1].face.name, alpha, size, chamfer, e.name ?? e.id);
      if (!(Number.isFinite(d0) && d0 > 0 && Number.isFinite(d1) && d1 > 0)) return tooLarge();
      const legs = [d0, d1] as const;
      const contacts = sec.map((s, k) => [R + legs[k] * s.w[0], legs[k] * s.w[1]] as XY) as [XY, XY], ch: Chart = { kind: 'circle', c: centre, a: axis, er0, et0, sweep };
      if (contacts.some(c => c[0] <= 1e-9 * R)) return tooLarge();
      const coneIdx = uses.indexOf(coneUse);
      sec.forEach((s, k) => {
        const need = acrossOf(s, X, contacts[k]), limit = trueReach(body, uses[k].face.id, e, ch, s, X, scaleMM, true, { smooth: Infinity });
        if (!(need < (k === coneIdx ? limit - otherConeLeg : limit) - 1e-6 * scaleMM)) tooLarge();
      });
      let g = Math.max(d0, d1) * 0.5, profile = cornerProfile(X, sec[0].w, sec[1].w, d0, kind, g, e.name ?? e.id, d1);
      for (let k = 0; k < 8 && leastRho(profile) < -1e-9 * R; k++) { g /= 2; profile = cornerProfile(X, sec[0].w, sec[1].w, d0, kind, g, e.name ?? e.id, d1); }
      if (leastRho(profile) <= 1e-9 * R) return tooLarge();
      fs = { profile, tags: ['t0', 't1', 't2', 't3', 'f'], contacts, convex: true, g };
    } else {
      const alpha = Math.acos(clamp(sec[0].w[0] * sec[1].w[0] + sec[0].w[1] * sec[1].w[1], -1, 1));
      const [d0, d1] = chamferLegs(uses[0].face.name, uses[1].face.name, alpha, size, chamfer, e.name ?? e.id);
      let g = Math.max(d0, d1) * 0.5;
      fs = chamferSection(X, sec[0], sec[1], d0, d1, g, e.name ?? e.id, scaleMM);
      for (let k = 0; k < 8 && leastRho(fs.profile) < -1e-9 * R; k++) {
        g = fs.g / 2;
        fs = chamferSection(X, sec[0], sec[1], d0, d1, g, e.name ?? e.id, scaleMM);
      }
      if (fs.contacts.some(c => c[0] <= 1e-9 * R) || leastRho(fs.profile) < -1e-9 * R) {
        refuse('PARAMETER', `edge ${e.name}: the chamfer reaches the axis`);
      }
    }
  } else {
    fs = filletSection(X, sec[0], sec[1], size, size * 0.5, e.name ?? e.id, scaleMM);
    for (let k = 0; k < 8 && leastRho(fs.profile) < -1e-9 * R; k++) fs = filletSection(X, sec[0], sec[1], size, fs.g / 2, e.name ?? e.id, scaleMM);
    if (leastRho(fs.profile) < -1e-9 * R) refuse('PARAMETER', `edge ${e.name}: the fillet reaches the axis`, circleAxisDiagnostic(e.name ?? e.id, kind, size, size, R));
  }
  const circleChart: Chart = { kind: 'circle', c: centre, a: axis, er0, et0, sweep };
  const supportTurnAwayIdx = kind === 'fillet' && closed && !fs.convex
    ? concaveSupportTurnAwayIndex(body, e, uses, circleChart, sec, X, fs.contacts, scaleMM)
    : -1;
  if (supportTurnAwayIdx < 0) {
    fitsFaces(body, e, uses, circleChart, sec, X, fs.contacts, `a ${kind} of ${size} mm`, scaleMM, fs.convex, size);
  }
  // Snap points within rounding of the axis onto it.
  const snap = (x: XY): XY => [Math.abs(x[0]) <= 1e-9 * R ? 0 : x[0], x[1]];
  const profile = fs.profile.map(s => s.kind === 'arc' ? Object.assign({}, s, { start: snap(s.start as XY), center: snap(s.center as XY) }) : Object.assign({}, s, { start: snap(s.start as XY) })) as ProfileSegmentInput[];
  let t = 0;
  for (let i = 0; i < fs.contacts.length; i++) {
    const d = Math.hypot(fs.contacts[i][0] - X[0], fs.contacts[i][1] - X[1]);
    if (d > t) t = d;
  }
  const extent = (t + 2 * fs.g) * 2 / R;
  const back = closed ? 0 : reach[0] * extent, on = closed ? 0 : reach[1] * extent;
  const total = Math.min(TAU, sweep + back + on), start = total >= TAU ? 0 : back;
  const c0 = Math.cos(-start), s0 = Math.sin(-start), erS = addScaled(scale(er0, c0), et0, s0), etS = cross(erS, axis);
  const turned = revolveProfile({ id: `${id}_t`, profile, axis: { origin: [0, 0], direction: [0, 1] }, angle: total * 180 / Math.PI, sideTags: fs.tags });
  const tool = transformBrep(turned, { matrix: [erS[0], axis[0], etS[0], erS[1], axis[1], etS[1], erS[2], axis[2], etS[2]], offset: clone3(centre) });
  const taggedTool = byTag(tool, id);
  if (supportTurnAwayIdx >= 0) {
    const flatUse = uses[supportTurnAwayIdx];
    const ext = size + 2 * fs.g + 1;
    const supportPrism = flatUse.geometry.kind === 'plane'
      ? buildSupportOutlinePrism(body, flatUse.face, flatUse.geometry, ext, ext, `${id}_support`)
      : null;
    if (supportPrism) {
      try {
        const trimmed = booleanAnalytic(taggedTool, supportPrism, 'intersection');
        if (checkBrep(trimmed).valid) {
          return { brep: trimmed, convex: fs.convex };
        }
      } catch {
        // Fall through to canonical RADIUS_EXCEEDS_FACE refusal below.
      }
    }
    fitsFaces(body, e, uses, circleChart, sec, X, fs.contacts, `a ${kind} of ${size} mm`, scaleMM, fs.convex, size);
  }
  return { brep: taggedTool, convex: fs.convex };
}

/** The original straight inlet of the bounded four-piece annular Exact Sweep, read from native loops and carriers. */
function perpendicularSweepInletWall(body: Brep, edge: Edge, uses: Use[], closed: boolean, scaleMM: number) {
  if (!closed || body.source.family !== 'sweep-curve' || body.faces.length !== 18 || body.loops.length !== 20
    || body.coedges.length !== 72 || body.edges.length !== 36 || body.vertices.length !== 20
    || body.bodies.length !== 1 || body.shells.length !== 1 || !body.shells[0].closed) return;
  const cap = uses.find(use => use.geometry.kind === 'plane'), wall = uses.find(use => use.geometry.kind === 'cylinder');
  if (!cap || cap.face.name !== `${body.source.id}.start` || cap.face.loops.length !== 2 || wall?.geometry.kind !== 'cylinder'
    || wall.geometry.out !== -1 || cap.geometry.kind !== 'plane' || cap.face.surface.kind !== 'surface') return;
  const cylinder = wall.geometry, plane = cap.geometry, roundoff = 512 * Number.EPSILON * Math.max(1, scaleMM);
  if (len(cross(plane.n, cylinder.a)) * cylinder.r > roundoff) return;
  const loops = cap.face.loops.map(id => body.loops.find(loop => loop.id === id));
  const inner = loops.find(loop => loop?.kind === 'inner'), outer = loops.find(loop => loop?.kind === 'outer');
  if (!inner || !outer || inner.coedges.length !== 2 || outer.coedges.length !== 2
    || !inner.coedges.some(id => body.coedges.find(use => use.id === id)?.edge === edge.id)) return;
  const circle = circleOf(edge.curve);
  if (!circle || Math.abs(circle.r - cylinder.r) > roundoff
    || len(cross(sub(circle.c, cylinder.c), cylinder.a)) > roundoff
    || cap.face.surface.controlPoints.flat().some(point => Math.abs(dotSub(point, circle.c, plane.n)) > roundoff)) return;
  const ring = (loop: NonNullable<typeof inner>, expectedOut: 1 | -1) => {
    const halves = loop.coedges.map(id => {
      const use = body.coedges.find(use => use.id === id), edge = use && body.edges.find(edge => edge.id === use.edge);
      if (!use || !edge || edge.curve.degree !== 2 || edge.curve.controlPoints.length !== 5) return;
      const arc = circleOf(edge.curve), peers = body.coedges.filter(peer => peer.edge === edge.id && peer.id !== use.id);
      const peer = peers.length === 1 && body.faces.find(face => face.loops.includes(peers[0].loop));
      if (!arc || !peer || use.twin !== peers[0].id || peers[0].twin !== use.id || use.sense === peers[0].sense) return;
      const support = faceGeometry(peer, scaleMM);
      if (support.kind !== 'cylinder' || support.out !== expectedOut || Math.abs(support.r - arc.r) > roundoff
        || len(cross(support.a, cylinder.a)) * arc.r > roundoff || len(cross(sub(support.c, circle.c), cylinder.a)) > roundoff
        || dist(arc.c, circle.c) > roundoff || Math.abs(arc.spans.reduce((sum, span) => sum + span.phi, 0) - Math.PI) > 512 * Number.EPSILON) return;
      const [a, b] = curveDomain(edge.curve), start = evaluateCurve(edge.curve, a), end = evaluateCurve(edge.curve, b);
      if (dist(add(start, end), scale(circle.c, 2)) > roundoff) return;
      return { radius: arc.r, middle: evaluateCurve(edge.curve, (a + b) / 2) };
    });
    if (!halves[0] || !halves[1] || Math.abs(halves[0].radius - halves[1].radius) > roundoff
      || dist(add(halves[0].middle, halves[1].middle), scale(circle.c, 2)) > roundoff) return;
    return halves[0].radius;
  };
  const bore = ring(inner, -1), outside = ring(outer, 1);
  if (bore === undefined || outside === undefined || Math.abs(bore - cylinder.r) > roundoff || !(outside > bore)) return;
  return { width: outside - bore, margin: Math.max(10 * linearToleranceMM(scaleMM), 2 * roundoff) };
}

export function arcTool(body: Brep, e: Brep['edges'][number], uses: Use[], P: Point, Q: Point, reach: number[], size: number, kind: EdgeFinishKind, id: string, tol: number, scaleMM: number, chamfer?: ChamferProfile, allowCliff = false, geom?: (fid: string) => Geo): { brep: Brep; convex: boolean } {
  const wall = uses.find(u => u.geometry.kind === 'cylinder')!;
  const cyl = wall.geometry as Extract<FaceGeometry, { kind: 'cylinder' }>;
  // The circle's centre on the axis; the radial direction at the start; the axis oriented so that
  // radial × axis is the edge's direction of travel there (the revolve's frame is right-handed).
  const centre = addScaled(cyl.c, cyl.a, dotSub(P, cyl.c, cyl.a)), radial = (x: Point) => unit(subScaled(sub(x, centre), cyl.a, dotSub(x, centre, cyl.a)));
  const [t0, t1] = curveDomain(e.curve), travel = dir3(evaluateCurve(e.curve, t0 + 1e-6 * (t1 - t0)), P);
  const er0 = radial(P), axis = dot(cross(er0, cyl.a), travel) > 0 ? cyl.a : neg(cyl.a), et0 = cross(er0, axis);
  const angleOf = (x: Point) => { const r = radial(x); return ((Math.atan2(dot(r, et0), dot(r, er0)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI); };
  const closed = dist(Q, P) <= tol;
  let sweep = closed ? 2 * Math.PI : angleOf(Q);
  if (!closed && sweep <= 1e-12) sweep = 2 * Math.PI;
  const sides = intoFaces(e, uses, P, travel), R = dist(sub(P, centre), scale(axis, dotSub(P, centre, axis)));
  const to2 = (w: Point): XY => [dot(w, er0), dot(w, axis)];
  const alpha = Math.acos(clamp(dot(sides[0].w, sides[1].w), -1, 1));
  const [leg1, leg2] = kind === 'chamfer'
    ? chamferLegs(uses[0].face.name, uses[1].face.name, alpha, size, chamfer, e.name ?? e.id)
    : (() => { const t0 = finishSize(sides, size, kind); return [t0, t0] as [number, number]; })();
  let t = Math.max(leg1, leg2);
  const inlet = kind === 'fillet' && perpendicularSweepInletWall(body, e, uses, closed, scaleMM);
  if (inlet && !(t < inlet.width - inlet.margin))
    refuseFillet('RADIUS_EXCEEDS_FACE', `edge ${e.name}: the inlet bore fillet must stay strictly inside the ${+inlet.width.toPrecision(9)} mm annular cap wall`, makeDiagnostic('RADIUS_EXCEEDS_FACE', [e.name ?? e.id], `Use a fillet radius smaller than ${+inlet.width.toPrecision(9)} mm.`, t, inlet.width, 'mm'));
  // Grown outside the corner, but never across the axis.
  let g = Math.max(t, size) * 0.5;
  const w1 = to2(sides[0].w), w2 = to2(sides[1].w);
  let profile = cornerProfile([R, 0], w1, w2, kind === 'chamfer' ? leg1 : size, kind, g, e.name ?? e.id, kind === 'chamfer' ? leg2 : undefined);
  const minRho = (p: ProfileSegmentInput[]) => {
    let m = Infinity;
    for (let i = 0; i < p.length; i++) if (p[i].start[0] < m) m = p[i].start[0];
    return m;
  };
  for (let k = 0; k < 8 && minRho(profile) < -1e-9 * R; k++) { g /= 2; profile = cornerProfile([R, 0], w1, w2, kind === 'chamfer' ? leg1 : size, kind, g, e.name ?? e.id, kind === 'chamfer' ? leg2 : undefined); }
  const tip = Math.min(R + w1[0] * leg1, R + w2[0] * leg2);
  const sec: SectionSide[] = [w1, w2].map((w, k) => ({ curve: { kind: 'line', p: [R, 0], d: w }, w, n: to2(sides[k].n) }));
  const contacts: XY[] = [[R + w1[0] * leg1, w1[1] * leg1], [R + w2[0] * leg2, w2[1] * leg2]];
  const ch: Chart = { kind: 'circle', c: centre, a: axis, er0, et0, sweep: closed ? 2 * Math.PI : sweep };
  const convex = convexAt(sides);
  let cliffTags: string[] | undefined;

  if (allowCliff && kind === 'fillet' && geom) {
    const lim0 = trueReach(body, uses[0].face.id, e, ch, sec[0], [R, 0], scaleMM, convex, { smooth: Infinity });
    const lim1 = trueReach(body, uses[1].face.id, e, ch, sec[1], [R, 0], scaleMM, convex, { smooth: Infinity });
    const need0 = acrossOf(sec[0], [R, 0], contacts[0]);
    const need1 = acrossOf(sec[1], [R, 0], contacts[1]);
    if (need0 > lim0 - 1e-6 * scaleMM || need1 > lim1 - 1e-6 * scaleMM) {
      const c0 = isCliffEndConcave(body, e, uses[0].face, sides[0].w, lim0, geom, scaleMM);
      const c1 = isCliffEndConcave(body, e, uses[1].face, sides[1].w, lim1, geom, scaleMM);
      const cliffRes = solveCliffSection([R, 0], w1, to2(sides[0].n), w2, to2(sides[1].n), lim0, lim1, size, convex, c0, c1, 1e-6 * scaleMM, true);
      if (cliffRes && minRho(cliffRes.profile) >= -1e-9 * R) {
        const wideContactPoint = add2R([R, 0], cliffRes.wideIndex === 0 ? w1 : w2, cliffRes.wideContact);
        const wideNeed = acrossOf(sec[cliffRes.wideIndex], [R, 0], wideContactPoint);
        const wideLim = cliffRes.wideIndex === 0 ? lim0 : lim1;
        if (wideNeed < wideLim + 1e-6 * scaleMM) {
          profile = cliffRes.profile;
          g = cliffRes.growth;
          t = Math.max(cliffRes.wideContact, cliffRes.narrowIndex === 0 ? lim0 : lim1);
          cliffTags = cliffRes.tags;
        }
      }
    }
  }

  let supportTurnAwayIdx = -1;
  let clippedApexChamfer = false;
  if (!cliffTags) {
    const planeIdx = uses.findIndex(u => u.geometry.kind === 'plane');
    const cylIdx = uses.findIndex(u => u.geometry.kind === 'cylinder');
    const wP = planeIdx >= 0 ? (planeIdx === 0 ? w1 : w2) : null;
    const wC = cylIdx >= 0 ? (cylIdx === 0 ? w1 : w2) : null;
    const legP = planeIdx === 0 ? leg1 : leg2;
    const legC = cylIdx === 0 ? leg1 : leg2;
    if (
      kind === 'chamfer'
      && !closed
      && convex
      && sweep <= Math.PI + 1e-6
      && tip < 1e-9 * R
      && wP && wC
      && wP[0] < -1 + 1e-6
      && Math.abs(wC[0]) < 1e-6
      && Math.abs(wC[1]) > 1 - 1e-6
      && legP >= R - 1e-9 * R
    ) {
      // Open convex corner arc where chamfer leg exceeds arc radius R (e.g. rounded rect corner):
      // the chamfer cone terminates at an exact apex on the revolution axis at zApex, and the adjacent
      // straight chamfer prisms form the exact miter ridge from the apex up to the planar cap (#5906).
      fitsFaces(body, e, uses, ch, sec, [R, 0], contacts, `a ${kind} of ${+t.toFixed(6)} mm`, scaleMM, convex, size);
      const sZ = Math.sign(wC[1]);
      const zApex = sZ * legC * (1 - R / legP);
      const zCyl = sZ * legC;
      const gClip = Math.max(t, size) * 0.5;
      const zOut = -sZ * gClip;
      // Build exact CCW 2D revolve profile in (rho, z) with side[f] marking the chamfer cone face.
      const pts: XY[] = sZ < 0
        ? [[0, zApex], [R, zCyl], [R + gClip, zCyl], [R + gClip, zOut], [0, zOut]]
        : [[0, zOut], [R + gClip, zOut], [R + gClip, zCyl], [R, zCyl], [0, zApex]];
      profile = pts.map(start => ({ kind: 'line' as const, start }));
      cliffTags = sZ < 0
        ? ['side[f]', 'side[t0]', 'side[t1]', 'side[t2]', 'side[t3]']
        : ['side[t0]', 'side[t1]', 'side[t2]', 'side[f]', 'side[t3]'];
      g = gClip;
      clippedApexChamfer = true;
    } else {
      if (tip < 1e-9 * R) refuse('PARAMETER', `edge ${e.name}: a ${kind} of ${+t.toFixed(6)} mm does not fit inside a circle of radius ${+R.toFixed(6)} mm (a full round, as large as the circle, is not supported yet)`, circleAxisDiagnostic(e.name ?? e.id, kind, size, t, R));
      if (minRho(profile) < -1e-9 * R) refuse('PARAMETER', `edge ${e.name}: the ${kind} reaches the axis`, circleAxisDiagnostic(e.name ?? e.id, kind, size, t, R));
      supportTurnAwayIdx = kind === 'fillet' && closed && !convex
        ? concaveSupportTurnAwayIndex(body, e, uses, ch, sec, [R, 0], contacts, scaleMM)
        : -1;
      // It must fit on both faces (D88): its contacts, leg along each face from the edge, within their true reach.
      if (supportTurnAwayIdx < 0) {
        fitsFaces(body, e, uses, ch, sec, [R, 0], contacts, `a ${kind} of ${+t.toFixed(6)} mm`, scaleMM, convex, size);
      }
    }
  }
  // Snap points within rounding of the axis onto it (a fillet as large as the boss: a sphere zone).
  profile = profile.map(s => {
    const start: XY = [Math.abs(s.start[0]) <= 1e-9 * R ? 0 : s.start[0], s.start[1]];
    if (s.kind === 'arc') {
      const center: XY = [Math.abs(s.center[0]) <= 1e-9 * R ? 0 : s.center[0], s.center[1]];
      return Object.assign({}, s, { start, center });
    }
    return Object.assign({}, s, { start });
  }) as ProfileSegmentInput[];
  // Past the ends: by angle, as for a straight edge (except clipped-apex corner cones, which must stop at [0, sweep]
  // to stay tangent to adjacent straight chamfer planes without gouging past the radial end planes).
  const extent = (t + 2 * g) * 2 / R, back = closed || clippedApexChamfer ? 0 : reach[0] * extent, on = closed || clippedApexChamfer ? 0 : reach[1] * extent;
  const total = Math.min(2 * Math.PI, sweep + back + on), start = total >= 2 * Math.PI ? 0 : back;
  const c0 = Math.cos(-start), s0 = Math.sin(-start), erS = addScaled(scale(er0, c0), et0, s0), etS = cross(erS, axis);
  const turned = revolveProfile({ id: `${id}_t`, profile, axis: { origin: [0, 0], direction: [0, 1] }, angle: total * 180 / Math.PI, ...(cliffTags ? { sideTags: cliffTags } : {}) });
  const tool = transformBrep(turned, { matrix: [erS[0], axis[0], etS[0], erS[1], axis[1], etS[1], erS[2], axis[2], etS[2]], offset: clone3(centre) });
  const resultTool = cliffTags ? byTag(tool, id) : named(tool, id, null);
  if (supportTurnAwayIdx >= 0) {
    const flatUse = uses[supportTurnAwayIdx];
    const ext = Math.max(t, size) + 2 * g + 1;
    const supportPrism = flatUse.geometry.kind === 'plane'
      ? buildSupportOutlinePrism(body, flatUse.face, flatUse.geometry, ext, ext, `${id}_support`)
      : null;
    if (supportPrism) {
      try {
        const trimmed = booleanAnalytic(resultTool, supportPrism, 'intersection');
        if (checkBrep(trimmed).valid) {
          return { brep: trimmed, convex };
        }
      } catch {
        // Fall through to canonical RADIUS_EXCEEDS_FACE refusal below.
      }
    }
    fitsFaces(body, e, uses, ch, sec, [R, 0], contacts, `a ${kind} of ${+t.toFixed(6)} mm`, scaleMM, convex, size);
  }
  return { brep: resultTool, convex };
}
function add2R(p: XY, d: XY, k: number): XY { return addScaled2(p, d, k); }
