import { extractFacePlaneInfo as planeOf } from '../brep/brep-hygiene-internal.js';
// Shell of a body whose smooth regions hold freeform or trimmed faces and meet at sharp edges (R11.2c-2, D113): the wall
// as the union of a slab per piece of the boundary, and the shell the body within it (the slab route's way, D105–D108),
// with two kinds of slab that need no growth across an edge:
//
//   a plane that bounds the body (every point of the body on its inner side): its band, from the wall inside to 1.37
//     walls out, unbounded along the plane. Inside the body, a point within the wall of the plane is within the wall of
//     the boundary (the segment to the plane leaves the body), so the band needs neither the face's outline nor any
//     growth — a plane bounded by a conic or a trimmed curve is as any other;
//   a smooth region of the offset route's faces (untrimmed patches, planes and cylinders however trimmed): its slab, the
//     region offset in by the wall and out by its reach, closed along its edges by bands ruled along its normals.
//
// At a sharp edge between a region and a bounding plane, the region's end lies inside the plane's band (its normal there
// lies in the plane, or near it); so every face of the union inside the body is the hollow's, and the slabs, the body
// and each other meet transversally. A face opened next to a region: the body is first extended through it (a prism
// on the face glued to it), the slabs are those of the extended body — the region's run out past the opening — and the
// shell is the original body within them. Refused by name: a sharp edge between two regions, a plane that does not
// bound the body beside a region, a face of another kind, an opened face beside a region that is not a plane.
import { BrepError, buildBrep, nurbsOf, type Brep, type BrepFace, brepEdgeMaps, flipSense, brepInput, brepGeometry, isForward, brepOuterLoop, brepUse } from '../brep/brep-core.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import { booleanAnalytic } from '../brep/analytic-boolean.js';

import { brepMassProperties } from '../brep/solid-mass.js';
import { glueAtSharedFace, withCavities } from '../brep/brep-glue.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { brepFromPrismatic, prismaticExtrude } from '../brep/prismatic-solid.js';
import { transformBrep } from '../brep/brep-transform.js';
import { frameMat, grownRegion, joined, orthoBasis, parsePlanarRing2D, unifyArcRing2D } from './general-shell.js';
import { alignG1DerivativePair, chunksOf, curvePiece, edgeAngles, faceNormalNear, interpolateRationalCurve, isTrimmedPatchFace, offsetFace, regionSlab, retrimIsoBoxNurbsFaces, SMOOTH_EDGE, untrimNurbsRegion, type OffsetCavityReport } from './offset-cavity.js';
import { insertCurveKnotCoefficientsTrusted } from '../nurbs/curves/curve-knot-insertion.js';
import { tryStackedLoftShell } from './stacked-loft-shell.js';
import { curveDomain, evaluateCurve, evaluateSurface, makeCurve, makeSurface, surfaceDomain } from '../core/math.js';
import { evaluateCurveD1, evaluateSurfaceD1 } from '../core/derivatives.js';
import { add, cross, dist, dot, len, scale, sub, unit, addScaled, subScaled, dotSub, clamp, dir3, neg, clone3, lineSeg2 } from '../core/vec3.js';
import { booleanCurveRegions, type CurveRegion2, type CurveSegment2, type XY } from '../brep/curved-arrangement.js';
import type { Curve, Point, Surface } from '../types.js';
import { addToMapSet, indexById, indexFieldById } from '../core/kernel-ssot-utils.js';

import { makeDiagnostic } from '../core/barocss-error.js';

const ringsOfRegions = (rs: readonly CurveRegion2[]) => rs.flatMap(r => [r.outer, ...r.holes]);

const refuse = (detail: string, diagnostic?: KernelDiagnostic): never => { brepGeometry(`CAPABILITY: shell: ${detail}`, undefined, undefined, diagnostic); };
/** How far a slab reaches out of the body, in walls (the slab route's). */
const OUT = 1.37;

const STACKED_FALLBACK_SKIP_RE = /\[(?:OFFSET_FOLDS|WALL_TOO_THIN|WALL_NEAR_RADIUS|OPENING_AT_A_VERTEX|SHELL_OPENING_NOT_PLANAR|SHELL_FACE_KIND|SHELL_PLANE_NOT_BOUNDING)\]/;

/** The shell of `body` t thick, the faces named in `open` opened, by bounding planes' bands and regions' slabs, with the real measured offset deviation report. */
export function regionShellWithReport(body: Brep, t: number, open: ReadonlySet<string>, id: string): { brep: Brep; report: OffsetCavityReport } {
  try { return shellBy(body, t, open, id); }
  catch (cause) {
    if (cause instanceof BrepError && cause.code === 'INPUT') throw cause;
    const msg = cause instanceof Error ? cause.message : String(cause);
    if (!STACKED_FALLBACK_SKIP_RE.test(msg)) {
      const stacked = tryStackedLoftShell(body, t, open, id, true);
      if (stacked) return stacked;
    }
    if (cause instanceof BrepError && /CAPABILITY: shell:/.test(msg)) throw cause;
    return refuse(`[SHELL_NOT_CLOSED] a wall of ${t} mm cannot be closed on this body by its regions' slabs: ${msg.replace(/^B-rep: /, '')}`, makeDiagnostic('SHELL_NOT_CLOSED', undefined, 'Try a smaller Wall. If Shell still fails, inspect the kernel detail for the affected boundary.', t, undefined, 'mm'));
  }
}

/** The shell of `body` t thick, the faces named in `open` opened, by bounding planes' bands and regions' slabs. */
export function regionShell(body: Brep, t: number, open: ReadonlySet<string>, id: string): Brep {
  return regionShellWithReport(body, t, open, id).brep;
}

function shellBy(body: Brep, t: number, open: ReadonlySet<string>, id: string): { brep: Brep; report: OffsetCavityReport } {
  if (!(t > 0)) refuse('the wall must be positive');
  const stacked = tryStackedLoftShell(body, t, open, id);
  if (stacked) return stacked;
  // Clip iso-box-trimmed NURBS faces (e.g. elliptical/spline walls trimmed by a fillet) to exact untrimmed sub-patches.
  let work = retrimIsoBoxNurbsFaces(body);
  let parts = partsOf(work, open);
  // A face opened beside a region: the body run out through it (a tangent-continuous extension on it), the parts the extended body's.
  const opened = new Set(open);
  const besideRegion = (b: Brep, p: ReturnType<typeof partsOf>) => b.faces.filter(f => f.name && opened.has(f.name) && p.neighbours(f).some(g => p.regionOf.has(g.id)));
  const exits = besideRegion(work, parts);
  let extendedWork = false;
  if (exits.length) {
    for (const f0 of exits) {
      // (Each on the body as extended so far: an earlier extension's glue renames its faces.)
      const fInit = work.faces.find(x => x.name === f0.name)!;
      const g = planeOf(fInit);
      if (!g) {
        // Curved opened face (e.g. SubD patch): normal-ruled rim bands on adjacent smooth regions are already
        // transversal along smooth edges; sharp edges to adjacent regions are extended tangentially via rimExtend.
        if (parts.curvedOpenSupported(fInit)) continue;
        return refuse(`[SHELL_OPENING_NOT_PLANAR] the opened face ${fInit.name} lies beside a smooth region and is not a plane: opening there is not supported yet`);
      }
      // A planar cap meeting every adjacent kept face smoothly (e.g. filleted loft cap opened) needs no prism extension:
      // the adjacent smooth region's normal-ruled rim bands already exit perpendicularly through the cap plane.
      if (parts.allSmoothOpen(fInit)) continue;
      work = splitDenseFaceEdges(work, fInit);
      const f = work.faces.find(x => x.name === f0.name)!;
      const prism = prismOn(work, f, g.n, g.o, 2 * t, `${id}_x${exits.indexOf(f0)}`);
      work = glueAtSharedFace(work, prism, work.source) ?? refuse(`[SHELL_OPENING_NOT_PLANAR] the opened face ${f.name} could not be extended through`);
      opened.delete(f.name!); opened.add(`${f.name}.ext`);
      extendedWork = true;
    }
    if (extendedWork) {
      work = retrimIsoBoxNurbsFaces(work);
      parts = partsOf(work, opened);
    }
  }
  const size = parts.size, slabs: Brep[] = [], reports: OffsetCavityReport[] = [];
  parts.bands.forEach((P, k) => slabs.push(bandOf(P.n, P.o, t, 4 * size * (1 + 0.013 * k), `${id}_p${k}`)));
  parts.planarSlabs.forEach((P, k) => slabs.push(planarSlabOf(P, t, size, `${id}_s${k}`)));
  parts.regions.forEach((R, k) => {
    const rimExtend = new Map<string, number>();
    const regionConcave = parts.concaveRegionEdges.get(k);
    if (regionConcave) {
      for (const [eid, maxAlpha] of regionConcave) {
        rimExtend.set(eid, t * (Math.tan(maxAlpha / 2) + 0.35));
      }
    }
    const openSharp = parts.openSharpRegionEdges.get(k);
    if (openSharp) {
      for (const eid of openSharp) rimExtend.set(eid, Math.max(rimExtend.get(eid) ?? 0, t));
    }
    let built: { slab: Brep; report: OffsetCavityReport };
    if (parts.trimmedRegions.has(k)) {
      const hasNativeTrimmed = [...R].every(fid => offsetFace(work, work.faces.find(x => x.id === fid)!, true));
      const hasInteriorSmoothTrim = hasNativeTrimmed && [...R].some(fid => {
        const f = work.faces.find(x => x.id === fid)!;
        return !offsetFace(work, f) && parts.neighbours(f).some(g => R.has(g.id) && offsetFace(work, g));
      });
      const untrimmed = hasInteriorSmoothTrim ? null : untrimNurbsRegion(work, R, `${id}_ut${k}`);
      if (untrimmed) {
        built = regionSlab(untrimmed, new Set(untrimmed.faces.map(f => f.id)), t, `${id}_g${k}`, id);
      } else if (hasNativeTrimmed) {
        built = regionSlab(work, R, t, `${id}_g${k}`, id, rimExtend.size ? { rimExtend } : undefined);
      } else {
        return refuse(`[SHELL_FACE_KIND] trimmed NURBS region ${k} cannot be untrimmed for shelling`);
      }
    } else {
      built = regionSlab(work, R, t, `${id}_g${k}`, id, rimExtend.size ? { rimExtend } : undefined);
    }
    slabs.push(built.slab);
    reports.push(built.report);
  });
  if (!slabs.length) refuse('every face is opened');
  const wall = joined(slabs, `${id}_wall`);
  const report: OffsetCavityReport = {
    deviationMM: reports.length ? Math.max(...reports.map(r => r.deviationMM)) : 0,
    targetMM: reports.length ? Math.max(...reports.map(r => r.targetMM)) : 1e-6 * size,
    faces: reports.reduce((acc, r) => acc + r.faces, 0),
    minRadiusMM: reports.length ? Math.min(...reports.map(r => r.minRadiusMM)) : Infinity,
  };
  // Nothing opened and no recessed planar slabs or untrimmed NURBS regions: every void of `wall` lies strictly inside `body`.
  // When finite planar slabs or untrimmed NURBS regions exist, `wall` may also enclose an external air pocket outside `body`,
  // so intersect `body` with `wall` to keep only true interior cavities.
  const noHollow = (): never => {
    brepInput(`PARAMETER: [WALL_TOO_THIN] shell: a wall of ${t} mm leaves no hollow inside this body`, undefined, undefined, makeDiagnostic('WALL_TOO_THIN', undefined, 'Use a smaller Wall thickness so an interior cavity remains.', t, undefined, 'mm'));
  };
  if (!open.size && !parts.planarSlabs.length) {
    let voids = wall.bodies.flatMap(b => b.shells.slice(1));
    if (parts.trimmedRegions.size && voids.length) {
      const { positions: P, indices: I } = tessellateBrep(body, { segmentsPerQuarter: 8 });
      const dir: Point = [1, 0.314159265, 0.271828182];
      const pt = (k: number): Point => [P[k], P[k + 1], P[k + 2]];
      const inBody = (q: Point): boolean => {
        let hits = 0;
        for (let i = 0; i < I.length; i += 3) {
          const a = pt(I[i] * 3), e1 = sub(pt(I[i + 1] * 3), a), e2 = sub(pt(I[i + 2] * 3), a);
          const h = cross(dir, e2), det = dot(e1, h);
          if (Math.abs(det) < 1e-12) continue;
          const s = sub(q, a), u = dot(s, h) / det;
          if (u < 0 || u > 1) continue;
          const qv = cross(s, e1), v = dot(dir, qv) / det;
          if (v >= 0 && u + v <= 1 && dot(e2, qv) / det > 0) hits++;
        }
        return (hits & 1) === 1;
      };
      const { loops: wL, coedges: wC, edges: wE } = brepEdgeMaps(wall), wV = indexById(wall.vertices);
      voids = voids.filter(shId => {
        const sh = wall.shells.find(s => s.id === shId);
        const pts: Point[] = [];
        for (const fid of sh?.faces ?? []) {
          const f = wall.faces.find(x => x.id === fid);
          for (const lid of f?.loops ?? []) for (const cid of wL.get(lid)!.coedges) {
            const v = wV.get(wE.get(wC.get(cid)!.edge)!.vertices[0]);
            if (v && pts.length < 3) pts.push(v.point);
          }
          if (pts.length >= 3) break;
        }
        return pts.length > 0 && pts.filter(inBody).length * 2 > pts.length;
      });
    }
    if (!voids.length) noHollow();
    const brep = voids.reduce((acc, sh, k) => withCavities(acc, voidSolid(wall, sh, `${id}_h${k}`), { family: 'shell', id }), body);
    return { brep, report };
  }
  const origVol = brepMassProperties(body, 1).volume;
  const brep = booleanAnalytic(body, wall, 'intersection', { id, exactEdges: true });
  const outVol = brepMassProperties(brep, 1).volume;
  if (Number.isFinite(origVol) && origVol > 0 && !(origVol - outVol > 1e-6 * origVol)) noHollow();
  return { brep, report };
}

/** A void of a solid (one of its inner shells) as a solid of its own: its faces turned to face out of it. */
function voidSolid(b: Brep, shellId: string, id: string): Brep {
  const sh = b.shells.find(x => x.id === shellId)!, faces = sh.faces.map(fid => b.faces.find(f => f.id === fid)!);
  const loops = indexById(b.loops), coedges = indexById(b.coedges);
  const usedEdges = new Set(faces.flatMap(f => f.loops.flatMap(lid => loops.get(lid)!.coedges.map(cid => coedges.get(cid)!.edge))));
  const edges = b.edges.filter(e => usedEdges.has(e.id)), usedVerts = new Set(edges.flatMap(e => [...e.vertices]));
  return buildBrep({
    source: { family: 'shell', id },
    vertices: b.vertices.filter(v => usedVerts.has(v.id)).map(v => ({ id: v.id, point: v.point, tolerance: v.tolerance })),
    edges: edges.map(e => ({ id: e.id, curve: e.curve, vertices: [e.vertices[0], e.vertices[1]] as [string, string], tolerance: e.tolerance, ...(e.name === undefined ? {} : { name: e.name }) })),
    bodies: [{ id, kind: 'solid', shells: [{ id: `${id}_s`, closed: true, faces: faces.map(f => ({ id: f.id, surface: f.surface as Surface, sense: (flipSense(f.sense)) as 'forward' | 'reversed', ...(f.name === undefined ? {} : { name: f.name }),
      loops: f.loops.map(lid => { const l = loops.get(lid)!; return { kind: l.kind, uses: [...l.coedges].reverse().map(cid => { const c = coedges.get(cid)!; return { edge: c.edge, sense: (flipSense(c.sense)) as 'forward' | 'reversed' }; }) }; }) })) }] }],
  });
}

/** A face's plane (outward unit normal, a point on it), or null. */

interface PlanarSlabSpec {
  readonly n: Point;
  readonly o: Point;
  readonly e1: Point;
  readonly e2: Point;
  readonly regions: CurveRegion2[];
  readonly edgeKind: ReadonlyMap<string, { readonly kind: 'convex' | 'concave' | 'open'; readonly cosAngle: number }>;
}

/** Extract line/circular-arc 2D rings for a planar face in local `(e1, e2)` around `o`, or null if any edge is non-line/non-arc. */
function planarFaceRegion2D(
  _body: Brep,
  f: BrepFace,
  o: Point,
  e1: Point,
  e2: Point,
  size: number,
  loops: ReadonlyMap<string, Brep['loops'][number]>,
  coedges: ReadonlyMap<string, Brep['coedges'][number]>,
  edges: ReadonlyMap<string, Brep['edges'][number]>,
): CurveRegion2 | null {
  const to2 = (p: Point): XY => { const d = sub(p, o); return [dot(d, e1), dot(d, e2)]; };
  let outer: CurveSegment2[] | null = null;
  const holes: CurveSegment2[][] = [];
  for (const lid of f.loops) {
    const l = loops.get(lid)!;
    const uses = l.coedges.map(cid => { const c = coedges.get(cid)!; return { edge: c.edge, curve: edges.get(c.edge)!.curve, forward: isForward(c) }; });
    const parsed = parsePlanarRing2D(uses, to2, size, false);
    if (!parsed) return null;
    const unified = unifyArcRing2D(parsed, size);
    if (l.kind === 'outer') outer = unified;
    else holes.push(unified);
  }
  return outer ? { outer, holes } : null;
}

/** Build a finite grown planar slab for a non-bounding plane (step, pocket floor/wall, boss side) in `regionShell`. */
function planarSlabOf(P: PlanarSlabSpec, t: number, size: number, id: string): Brep {
  const tol = 1e-9 * size;
  const regions = booleanCurveRegions(P.regions.flatMap(r => [r.outer].concat(r.holes)), [], 'union', tol);
  const grown = grownRegion(
    regions,
    tag => {
      if (tag === undefined) return t;
      const info = P.edgeKind.get(tag);
      if (!info || info.kind === 'convex') return t;
      if (info.kind === 'open') {
        const c = Math.abs(info.cosAngle);
        return c > 1e-6 && c < 1 - 1e-6 ? t * Math.max(1, c / Math.sqrt(1 - c * c) + 0.5) : t;
      }
      // Concave plane-plane edge (angle <= 90 deg): grow by t * tan(theta / 2) to mitre cleanly.
      const c = info.cosAngle;
      return Math.abs(c) < 1e-12 ? t : t * Math.tan(Math.acos(Math.min(1, c)) / 2);
    },
    tag => tag !== undefined && P.edgeKind.get(tag)?.kind === 'concave',
    t,
    tol,
  );
  const prism = brepFromPrismatic(prismaticExtrude(ringsOfRegions(grown), -t, OUT * t), { id });
  const { e1, e2, n, o } = P;
  return transformBrep(prism, { matrix: frameMat(e1, e2, n), offset: clone3(o) });
}

/**
 * The kept faces in their parts: smooth components (faces joined by edges within SMOOTH_EDGE) that are faces of one
 * bounding plane (bands), non-bounding planes bounded by lines/arcs meeting planar or convex sharp edges (planarSlabs),
 * or regions of the offset route's faces.
 */
function partsOf(body: Brep, open: ReadonlySet<string>) {
  let size = 1;
  for (const v of body.vertices) for (const x of v.point) size = Math.max(size, Math.abs(x));
  const { loops, coedges, edges } = brepEdgeMaps(body);
  const kept = body.faces.filter(f => !(f.name && open.has(f.name))), keptIds = new Set(kept.map(f => f.id));
  const facesOf = new Map<string, BrepFace[]>();
  const coedgeFaceUse = new Map<string, { face: BrepFace; forward: boolean }[]>();
  for (const f of body.faces) for (const lid of f.loops) for (const cid of loops.get(lid)!.coedges) {
    const c = coedges.get(cid)!, e = c.edge;
    facesOf.set(e, [...(facesOf.get(e) ?? []), f]);
    const list = coedgeFaceUse.get(e) ?? [];
    list.push({ face: f, forward: isForward(c) });
    coedgeFaceUse.set(e, list);
  }
  const angles = edgeAngles(body, keptIds), planes = new Map(kept.map(f => [f.id, planeOf(f)])), offsetable = new Map(kept.map(f => [f.id, offsetFace(body, f)]));
  const trimmedPatch = new Map(kept.map(f => [f.id, !offsetable.get(f.id) && isTrimmedPatchFace(body, f)]));
  const allAngles = open.size ? edgeAngles(body, new Set(body.faces.map(f => f.id))) : angles;
  const allPlanes = new Map(body.faces.map(f => [f.id, planeOf(f)]));
  // Two kept faces' edge is smooth: its normals within SMOOTH_EDGE (two planes: their normals the same).
  const smooth = (e: string, a: BrepFace, b: BrepFace) => {
    const pa = planes.get(a.id), pb = planes.get(b.id);
    if (pa && pb && !offsetable.get(a.id) && !offsetable.get(b.id)) return len(cross(pa.n, pb.n)) < SMOOTH_EDGE && dot(pa.n, pb.n) > 0;
    const angle = angles.get(e);
    return angle !== undefined ? angle <= SMOOTH_EDGE : !!(pa && pb && len(cross(pa.n, pb.n)) < SMOOTH_EDGE && dot(pa.n, pb.n) > 0);
  };
  // Components by union–find over the smooth edges.
  const root = indexFieldById(kept, 'id'), find = (x: string): string => { let r = x; while (root.get(r) !== r) r = root.get(r)!; root.set(x, r); return r; };
  const sharp: { e: string; a: BrepFace; b: BrepFace }[] = [];
  for (const [e, fs] of facesOf) {
    if (fs.length !== 2 || fs[0] === fs[1] || !keptIds.has(fs[0].id) || !keptIds.has(fs[1].id)) continue;
    if (smooth(e, fs[0], fs[1])) root.set(find(fs[0].id), find(fs[1].id)); else sharp.push({ e, a: fs[0], b: fs[1] });
  }
  const groups = new Map<string, BrepFace[]>();
  for (const f of kept) groups.set(find(f.id), [...(groups.get(find(f.id)) ?? []), f]);
  // The body's points (its tessellation's, on its faces) for the bounding test.
  const P = tessellateBrep(body, { segmentsPerQuarter: 8 }).positions;
  const bounds = (n: Point, o: Point) => { const tol = 1e-6 * size; for (let i = 0; i < P.length; i += 3) if ((P[i] - o[0]) * n[0] + (P[i + 1] - o[1]) * n[1] + (P[i + 2] - o[2]) * n[2] > tol) return false; return true; };
  const edgeAngleSample = (eid: string, faceA: BrepFace, faceB: BrepFace, frac: number): { crossDot: number; cosA: number } | null => {
    const useA = coedgeFaceUse.get(eid)?.find(u => u.face.id === faceA.id), edge = edges.get(eid);
    if (!useA || !edge) return null;
    const [t0, t1] = curveDomain(edge.curve), dt = t1 - t0;
    if (!(dt > 0)) return null;
    const tm = t0 + frac * dt, h = 1e-6 * dt, pm = evaluateCurve(edge.curve, tm);
    const T0 = dir3(evaluateCurve(edge.curve, Math.min(t1, tm + h)), evaluateCurve(edge.curve, Math.max(t0, tm - h)));
    const nA = faceNormalAtPoint(faceA, pm), nB = faceNormalAtPoint(faceB, pm);
    if (!nA || !nB) return null;
    return { crossDot: dot(cross(nA, nB), useA.forward ? T0 : neg(T0)), cosA: clamp(dot(nA, nB), -1, 1) };
  };
  const edgeConvexity = (eid: string, faceA: BrepFace, faceB: BrepFace): { kind: 'convex' | 'concave'; cosAngle: number } | null => {
    const s = edgeAngleSample(eid, faceA, faceB, 0.5);
    return s && { kind: s.crossDot > 0 ? 'convex' : 'concave', cosAngle: s.cosA };
  };
  const bands: { n: Point; o: Point; faces: BrepFace[] }[] = [], planarSlabs: PlanarSlabSpec[] = [], regions: Set<string>[] = [];
  const trimmedRegions = new Set<number>();
  const bandOf = new Map<string, number>(), planarSlabOfMap = new Map<string, number>(), regionOf = new Map<string, number>(), crossed = new Set<string>();
  const regionZeroPt: Point = [0, 0, 0];
  for (const fs of groups.values()) {
    const p0 = planes.get(fs[0].id);
    const flat = !!p0 && fs.every(f => { const p = planes.get(f.id); return !!p && len(cross(p.n, p0.n)) < SMOOTH_EDGE && Math.abs(dotSub(p.o, p0.o, p0.n)) < 1e-7 * size; });
    if (flat && bounds(p0!.n, p0!.o)) { for (const f of fs) bandOf.set(f.id, bands.length); bands.push({ n: p0!.n, o: p0!.o, faces: fs }); continue; }
    // Try finite grown planar slab for a non-bounding plane (step, boss side, pocket floor/wall) whose boundary is
    // line/arc and whose sharp concave neighbours are planar within 90°.
    if (flat) {
      const n = p0!.n, o = scale(n, dot(p0!.o, n)), [e1, e2] = orthoBasis(n);
      const parsedRegions: CurveRegion2[] = [];
      let canUsePlanarSlab = true;
      for (const f of fs) {
        const reg = planarFaceRegion2D(body, f, o, e1, e2, size, loops, coedges, edges);
        if (!reg) { canUsePlanarSlab = false; break; }
        parsedRegions.push(reg);
      }
      const edgeKind = new Map<string, { kind: 'convex' | 'concave' | 'open'; cosAngle: number }>();
      if (canUsePlanarSlab) {
        for (const f of fs) {
          for (const lid of f.loops) for (const cid of loops.get(lid)!.coedges) {
            const eid = coedges.get(cid)!.edge;
            const other = (facesOf.get(eid) ?? []).find(g => g.id !== f.id);
            if (!other) continue;
            if (!keptIds.has(other.id)) {
              const op = allPlanes.get(other.id);
              edgeKind.set(eid, { kind: 'open', cosAngle: op ? dot(n, op.n) : 0 });
              continue;
            }
            if (fs.some(x => x.id === other.id)) continue;
            const conv = edgeConvexity(eid, f, other);
            if (!conv) { canUsePlanarSlab = false; break; }
            if (conv.kind === 'concave') {
              const otherPlane = planes.get(other.id);
              const otherOffsetable = offsetable.get(other.id);
              if ((!otherPlane && !otherOffsetable) || conv.cosAngle < (otherPlane ? -1e-12 : -0.15)) { canUsePlanarSlab = false; break; }
            }
            edgeKind.set(eid, conv);
          }
          if (!canUsePlanarSlab) break;
        }
      }
      if (canUsePlanarSlab) {
        for (const f of fs) planarSlabOfMap.set(f.id, planarSlabs.length);
        planarSlabs.push({ n, o, e1, e2, regions: parsedRegions, edgeKind });
        continue;
      }
      for (const f of fs) crossed.add(f.id);
    }
    let hasTrimmed = false;
    for (const f of fs) {
      if (offsetable.get(f.id)) continue;
      if (trimmedPatch.get(f.id)) { hasTrimmed = true; continue; }
      const faceId = f.name ?? f.id;
      refuse(`[SHELL_FACE_KIND] face ${faceId} is not an untrimmed patch, a plane or a cylinder beside a sharp edge: shelling it is not supported yet`, makeDiagnostic('SHELL_FACE_KIND', [faceId], `Shell cannot offset face ${faceId} in this configuration. This is not a Wall thickness error. Cancel Shell, then try another source or Shell before the finishing feature; check the new preview.`));
    }
    if (hasTrimmed) trimmedRegions.add(regions.length);
    for (const f of fs) regionOf.set(f.id, regions.length);
    regions.push(new Set(fs.map(f => f.id)));
  }
  const edgeConcaveMaxAlpha = (eid: string, faceA: BrepFace, faceB: BrepFace): number | null => {
    let maxAlpha = 0;
    for (const frac of [0.02, 0.25, 0.5, 0.75, 0.98]) {
      const s = edgeAngleSample(eid, faceA, faceB, frac);
      // Must stay concave (or locally smooth) with bend <= ~98.6 deg (matching planarSlabOf concave limit).
      if (!s || s.crossDot > 1e-6 || s.cosA < -0.15) return null;
      const alpha = Math.acos(s.cosA);
      if (alpha > maxAlpha) maxAlpha = alpha;
    }
    return maxAlpha;
  };
  const concaveRegionEdges = new Map<number, Map<string, number>>();
  for (const { e, a, b } of sharp) {
    const aTrim = trimmedPatch.get(a.id) === true, bTrim = trimmedPatch.get(b.id) === true;
    const conv = edgeConvexity(e, a, b);
    // Untrimming a trimmed NURBS patch is exact only across convex sharp edges (where the untrimmed extension lies outside the body).
    if ((aTrim || bTrim) && !(conv && conv.kind === 'convex' && conv.cosAngle > -0.85)) {
      const tf = aTrim ? a : b;
      const faceId = tf.name ?? tf.id;
      refuse(`[SHELL_FACE_KIND] face ${faceId} is a trimmed NURBS patch meeting a non-convex sharp edge: shelling it is not supported yet`, makeDiagnostic('SHELL_FACE_KIND', [faceId]));
    }
    if (bandOf.has(a.id) || bandOf.has(b.id)) continue;
    if (planarSlabOfMap.has(a.id) || planarSlabOfMap.has(b.id)) continue;
    // At a convex sharp edge between two smooth regions (right-angle/obtuse, or any convex edge where one side is an
    // untrimmed NURBS patch whose slab extends across the cut), the two region slabs overlap and miter cleanly (#5287, #5305).
    if (conv && conv.kind === 'convex' && (conv.cosAngle >= -1e-6 || ((aTrim || bTrim) && conv.cosAngle > -0.85))) continue;
    const flatOne = [a, b].find(f => crossed.has(f.id));
    if (!flatOne && conv && conv.kind === 'concave' && conv.cosAngle >= -0.15) {
      const ra = regionOf.get(a.id), rb = regionOf.get(b.id);
      if (ra !== undefined && rb !== undefined && ra !== rb) {
        const maxAlpha = edgeConcaveMaxAlpha(e, a, b);
        if (maxAlpha !== null) {
          for (const ri of [ra, rb]) {
            const map = concaveRegionEdges.get(ri) ?? new Map<string, number>();
            concaveRegionEdges.set(ri, map);
            map.set(e, Math.max(map.get(e) ?? 0, maxAlpha));
          }
          continue;
        }
      }
    }
    const at = facesOf.get(e) && body.edges.find(x => x.id === e), p = at ? evaluateCurve(at.curve, (curveDomain(at.curve)[0] + curveDomain(at.curve)[1]) / 2) : regionZeroPt;
    const loc: [number, number, number] = [+p[0].toFixed(4), +p[1].toFixed(4), +p[2].toFixed(4)];
    if (flatOne) {
      const flatId = flatOne.name ?? flatOne.id;
      refuse(`[SHELL_PLANE_NOT_BOUNDING] face ${flatId} is a plane the body crosses (a step, a pocket, a boss's base), at a sharp edge beside a smooth region: not supported yet`, makeDiagnostic('SHELL_PLANE_NOT_BOUNDING', [flatId], undefined, undefined, undefined, undefined, loc));
    }
    const faceA = a.name ?? a.id, faceB = b.name ?? b.id;
    refuse(`[SHELL_REGIONS_SHARP] faces ${faceA} and ${faceB} of two smooth regions meet at a sharp edge (at ${p.map(x => +x.toFixed(4)).join(', ')}): shelling there is not supported yet`, makeDiagnostic('SHELL_REGIONS_SHARP', [faceA, faceB], `Two smooth regions meet at a sharp edge near ${loc.join(', ')} mm. Shell does not support this junction.`, undefined, undefined, undefined, loc));
  }
  const openSharpRegionEdges = new Map<number, Set<string>>();
  const curvedOpenSupported = (fOpen: BrepFace): boolean => {
    if (!(isTrimmedPatchFace(body, fOpen) || offsetFace(body, fOpen))) return false;
    let hasSmooth = false;
    for (const lid of fOpen.loops) {
      for (const cid of loops.get(lid)!.coedges) {
        const eid = coedges.get(cid)!.edge;
        const other = (facesOf.get(eid) ?? []).find(g => g !== fOpen && keptIds.has(g.id));
        if (!other) continue;
        if (bandOf.has(other.id) || planarSlabOfMap.has(other.id)) return false;
        const ri = regionOf.get(other.id);
        if (ri === undefined) continue;
        const ang = allAngles.get(eid);
        if (ang !== undefined && ang <= SMOOTH_EDGE) { hasSmooth = true; continue; }
        if (trimmedRegions.has(ri)) return false;
        addToMapSet(openSharpRegionEdges, ri, eid);
      }
    }
    return hasSmooth;
  };
  const allSmoothOpen = (fOpen: BrepFace): boolean => {
    let count = 0;
    for (const lid of fOpen.loops) for (const cid of loops.get(lid)!.coedges) {
      const eid = coedges.get(cid)!.edge;
      const other = (facesOf.get(eid) ?? []).find(g => g !== fOpen && keptIds.has(g.id));
      if (!other) continue;
      if (bandOf.has(other.id) || planarSlabOfMap.has(other.id) || !regionOf.has(other.id)) return false;
      const ang = allAngles.get(eid);
      if (ang === undefined || ang > SMOOTH_EDGE) return false;
      count++;
    }
    return count > 0;
  };
  const neighbours = (f: BrepFace) => f.loops.flatMap(lid => loops.get(lid)!.coedges.flatMap(cid => (facesOf.get(coedges.get(cid)!.edge) ?? []).filter(g => g !== f)));
  return { size, bands, planarSlabs, regions, regionOf, neighbours, concaveRegionEdges, trimmedRegions, openSharpRegionEdges, curvedOpenSupported, allSmoothOpen };
}

/** A plane's band: from t inside it to 1.37 t out, a square of half-side L round the origin's foot. */
function bandOf(n: Point, o: Point, t: number, L: number, id: string): Brep {
  const [e1, e2] = orthoBasis(n), foot = scale(n, dot(o, n));
  const sq: XY[] = [[-L, -L], [L, -L], [L, L], [-L, L]], ring: CurveSegment2[] = sq.map((a, i) => (lineSeg2(a, sq[(i + 1) % 4])));
  const box = brepFromPrismatic(prismaticExtrude([ring], -t, OUT * t), { id });
  return transformBrep(box, { matrix: frameMat(e1, e2, n), offset: clone3(foot) });
}

function splitDenseFaceEdges(body: Brep, f: BrepFace): Brep {
  const { loops, coedges, edges } = brepEdgeMaps(body);
  type EdgeIn = { id: string; curve: Curve; vertices: [string, string]; tolerance: number; name?: string };
  const splitMap = new Map<string, EdgeIn[]>(), extraVerts: { id: string; point: Point; tolerance: number }[] = [];
  for (const eid of new Set(f.loops.flatMap(lid => loops.get(lid)!.coedges.map(cid => coedges.get(cid)!.edge)))) {
    const e = edges.get(eid)!;
    if (e.curve.controlPoints.length <= 16) continue;
    const ts = chunksOf(e.curve);
    if (ts.length <= 2) continue;
    const vids = [e.vertices[0]];
    for (let k = 1; k + 1 < ts.length; k++) { const vid = `${e.id}_spv${k}`; vids.push(vid); extraVerts.push({ id: vid, point: evaluateCurve(e.curve, ts[k]), tolerance: e.tolerance }); }
    vids.push(e.vertices[1]);
    splitMap.set(eid, ts.slice(0, -1).map((t0, k) => {
      const pid = `${e.id}_sp${k}`, cid = pid.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^(?=[^A-Za-z_])/, '_');
      return { id: pid, curve: curvePiece(e.curve, t0, ts[k + 1], cid), vertices: [vids[k], vids[k + 1]] as [string, string], tolerance: e.tolerance, ...(e.name === undefined ? {} : { name: `${e.name}#sp${k + 1}` }) };
    }));
  }
  if (!splitMap.size) return body;
  const newEdges: EdgeIn[] = body.edges.flatMap(e => splitMap.get(e.id) ?? [{ id: e.id, curve: e.curve, vertices: [e.vertices[0], e.vertices[1]] as [string, string], tolerance: e.tolerance, ...(e.name === undefined ? {} : { name: e.name }) }]);
  return buildBrep({
    source: body.source,
    vertices: [...body.vertices.map(v => ({ id: v.id, point: v.point, tolerance: v.tolerance })), ...extraVerts],
    edges: newEdges,
    bodies: body.bodies.map(b => ({
      id: b.id, kind: b.kind,
      shells: b.shells.map(shId => {
        const sh = body.shells.find(s => s.id === shId)!;
        return {
          id: sh.id, closed: sh.closed,
          faces: sh.faces.map(fid => {
            const face = body.faces.find(x => x.id === fid)!;
            return {
              id: face.id, surface: face.surface, sense: face.sense, name: face.name, analytic: face.analytic,
              loops: face.loops.map(lid => {
                const l = loops.get(lid)!;
                return {
                  kind: l.kind,
                  uses: l.coedges.flatMap(cid => {
                    const c = coedges.get(cid)!, pcs = splitMap.get(c.edge);
                    if (!pcs) return [{ edge: c.edge, sense: c.sense, pcurve: c.pcurve }];
                    return (isForward(c) ? pcs : [...pcs].reverse()).map(p => ({ edge: p.id, sense: c.sense }));
                  }),
                };
              }),
            };
          }),
        };
      }),
    })),
  });
}

/** Outward unit normal of face `face` at 3D point `p` on its boundary. */
function faceNormalAtPoint(face: BrepFace, p: Point): Point | null {
  return faceNormalNear(face, p, Math.max(1, len(p)));
}

/** Tangent extension vector along an adjacent face with outward normal `N` onto the parallel plane `d` beyond opening normal `n`. */
function tangentShift(n: Point, N: Point, d: number, faceLabel: string): Point {
  const c = dot(n, N);
  const denom = 1 - c * c;
  if (!(denom > 2e-3)) {
    refuse(`[SHELL_NOT_CLOSED] face ${faceLabel} meets the opened face nearly tangentially: opening extension is not supported yet`);
  }
  return scale(subScaled(n, N, c), d / denom);
}

/** Project `p` strictly onto the plane passing through `planeOrigin` with unit normal `n`. */
function snapToPlane(p: Point, planeOrigin: Point, n: Point): Point {
  const err = dotSub(p, planeOrigin, n);
  return subScaled(p, n, err);
}

/**
 * A tangent-continuous extension on planar opened face `f`, `d` deep along its outward normal `n`: the face turned over
 * (to glue onto the body's), its top cap on the parallel plane `o + d·n` (named `<face>.ext`), and a ruled side on each
 * edge tangent (C¹) to the adjacent face of the body. For perpendicular adjacent walls this reduces identically to a
 * straight prism along `n`; for flared or tapered NURBS lofts it keeps the extension inside the same smooth region.
 */
function prismOn(body: Brep, f: BrepFace, n: Point, o: Point, d: number, id: string): Brep {
  const loops = indexById(body.loops), coedges = indexById(body.coedges), edges = indexById(body.edges), vertices = indexById(body.vertices);
  const adjOfEdge = new Map<string, BrepFace>();
  for (const face of body.faces) {
    if (face.id === f.id) continue;
    for (const lid of face.loops) for (const cid of loops.get(lid)!.coedges) {
      adjOfEdge.set(coedges.get(cid)!.edge, face);
    }
  }
  const usedEdges = [...new Set(f.loops.flatMap(lid => loops.get(lid)!.coedges.map(cid => coedges.get(cid)!.edge)))];
  const usedVerts = [...new Set(usedEdges.flatMap(e => [...edges.get(e)!.vertices]))];
  const topPlaneOrigin = addScaled(o, n, d);

  // Determine the exact extension top point for each boundary vertex from its incident adjacent faces.
  const usedEdgeSet = new Set(usedEdges);
  const hasStraightEdge = usedEdges.some(eid => {
    const c = edges.get(eid)!.curve;
    return c.degree === 1 && c.controlPoints.length === 2;
  });
  const sideEdgesOfVert = new Map<string, string[]>();
  for (const edge of body.edges) {
    if (usedEdgeSet.has(edge.id)) continue;
    for (const vid of edge.vertices) {
      if (!usedVerts.includes(vid)) continue;
      const list = sideEdgesOfVert.get(vid) ?? [];
      if (!list.includes(edge.id)) list.push(edge.id);
      sideEdgesOfVert.set(vid, list);
    }
  }
  const incidentFaces = new Map<string, BrepFace[]>();
  for (const eid of usedEdges) {
    const adj = adjOfEdge.get(eid);
    if (!adj) continue;
    for (const vid of edges.get(eid)!.vertices) {
      const list = incidentFaces.get(vid) ?? [];
      if (!list.includes(adj)) list.push(adj);
      incidentFaces.set(vid, list);
    }
  }
  const topVert = new Map<string, Point>();
  for (const vid of usedVerts) {
    const p = vertices.get(vid)!.point;
    const faces = incidentFaces.get(vid) ?? [];
    const normals: Point[] = [];
    for (const adj of faces) {
      const N = faceNormalAtPoint(adj, p);
      if (N) normals.push(N);
    }
    let shift: Point | null = null;
    // Prefer the exact tangent continuation of a single straight ruled side edge incident to `vid` when it stays
    // tangent to all incident kept faces and exits cleanly along `+n` (preserves exact loft/cone rulings
    // without pinching curved corner arcs into ellipses on tapered lofts, #6267).
    const sideEdges = sideEdgesOfVert.get(vid);
    if (sideEdges && sideEdges.length === 1 && normals.length >= 1) {
      const se = edges.get(sideEdges[0])!;
      if (se.vertices[0] !== se.vertices[1] && (hasStraightEdge || se.curve.degree === 1)) {
        const [st0, st1] = curveDomain(se.curve);
        const atEnd = se.vertices[1] === vid;
        const rawT = atEnd ? evaluateCurveD1(se.curve, st1).derivative : neg(evaluateCurveD1(se.curve, st0).derivative);
        const tLen = len(rawT);
        if (tLen > 1e-9) {
          const dirSe = scale(rawT, 1 / tLen);
          const dn = dot(dirSe, n);
          const nonGrazing = normals.every(N => 1 - dot(n, N) * dot(n, N) > 2e-3);
          if (dn > 0.1 && nonGrazing && normals.every(N => Math.abs(dot(dirSe, N)) < 1e-2)) {
            shift = scale(dirSe, d / dn);
          }
        }
      }
    }
    if (!shift) {
      if (!normals.length) {
        shift = scale(n, d);
      } else if (normals.length === 1) {
        shift = tangentShift(n, normals[0], d, faces[0].name ?? faces[0].id);
      } else {
        // Check if incident faces meet smoothly at this vertex; if so average their normals, otherwise intersect their tangent planes.
        const n0 = normals[0], n1 = normals[1];
        const cr = cross(n0, n1);
        if (len(cr) < SMOOTH_EDGE && dot(n0, n1) > 0) {
          shift = tangentShift(n, unit(add(n0, n1)), d, faces[0].name ?? faces[0].id);
        } else {
          const denom = dot(cr, n);
          if (Math.abs(denom) > 1e-6) shift = scale(cr, d / denom);
          else shift = tangentShift(n, n0, d, faces[0].name ?? faces[0].id);
        }
      }
    }
    topVert.set(vid, snapToPlane(add(p, shift), topPlaneOrigin, n));
  }

  // Build an exact cross-boundary ruling continuation evaluator when edge `C` runs along an iso-boundary
  // of NURBS face `adj`, preventing tangential pinch on tapered loft corner arcs (#6267).
  const buildIsoRulingShift = (C: Curve, adj: BrepFace): ((tau: number, pt: Point, N: Point | null) => Point | null) | null => {
    if (adj.surface.kind !== 'surface') return null;
    const S = adj.surface;
    const dom = surfaceDomain(S);
    const [ct0, ct1] = curveDomain(C);
    const cSpan = ct1 - ct0;
    if (!(cSpan > 1e-12)) return null;
    const p0 = evaluateCurve(C, ct0), pMid = evaluateCurve(C, 0.5 * (ct0 + ct1)), p1 = evaluateCurve(C, ct1);
    const tol = 1e-4 * Math.max(1, dist(p0, p1), len(p0));
    type IsoMatch = { readonly varying: 'u' | 'v'; readonly fixedVal: number; readonly outSign: 1 | -1; readonly a: number; readonly b: number };
    const candidates: IsoMatch[] = [
      { varying: 'u', fixedVal: dom.v[1], outSign: 1, a: dom.u[0], b: dom.u[1] },
      { varying: 'u', fixedVal: dom.v[1], outSign: 1, a: dom.u[1], b: dom.u[0] },
      { varying: 'u', fixedVal: dom.v[0], outSign: -1, a: dom.u[0], b: dom.u[1] },
      { varying: 'u', fixedVal: dom.v[0], outSign: -1, a: dom.u[1], b: dom.u[0] },
      { varying: 'v', fixedVal: dom.u[1], outSign: 1, a: dom.v[0], b: dom.v[1] },
      { varying: 'v', fixedVal: dom.u[1], outSign: 1, a: dom.v[1], b: dom.v[0] },
      { varying: 'v', fixedVal: dom.u[0], outSign: -1, a: dom.v[0], b: dom.v[1] },
      { varying: 'v', fixedVal: dom.u[0], outSign: -1, a: dom.v[1], b: dom.v[0] },
    ];
    let match: IsoMatch | null = null;
    for (const cand of candidates) {
      // Follow exact cross-boundary surface tangent on straight ruled faces (degree 1) and on
      // line+arc mixed loops (e.g. 2- or 3-station corner_r lofts) so corner arcs extrapolate without
      // elliptical pinching, while preserving tangentShift + G1 alignment for pure spline vases (#6210, #6267).
      if (!hasStraightEdge && (cand.varying === 'u' ? S.degreeV : S.degreeU) !== 1) continue;
      const sAt = (f01: number) => {
        const w = cand.a + (cand.b - cand.a) * f01;
        return cand.varying === 'u' ? evaluateSurface(S, w, cand.fixedVal) : evaluateSurface(S, cand.fixedVal, w);
      };
      if (dist(sAt(0), p0) <= tol && dist(sAt(1), p1) <= tol && dist(sAt(0.5), pMid) <= tol) {
        match = cand;
        break;
      }
    }
    if (!match) return null;
    const m = match;
    return (tau: number, pt: Point, N: Point | null): Point | null => {
      const f01 = clamp((tau - ct0) / cSpan, 0, 1);
      const w = m.a + (m.b - m.a) * f01;
      const d1 = m.varying === 'u' ? evaluateSurfaceD1(S, w, m.fixedVal) : evaluateSurfaceD1(S, m.fixedVal, w);
      if (dist(d1.point, pt) > tol) return null;
      const rawT = m.varying === 'u' ? d1.dv : d1.du;
      const outT = m.outSign === 1 ? rawT : neg(rawT);
      const tLen = len(outT);
      if (!(tLen > 1e-9)) return null;
      const dirT = scale(outT, 1 / tLen);
      const dn = dot(dirT, n);
      if (!(dn > 0.1)) return null;
      if (N && (!(1 - dot(n, N) * dot(n, N) > 2e-3) || Math.abs(dot(dirT, N)) >= 1e-2)) return null;
      return scale(dirT, d / dn);
    };
  };

  // Build each top curve Q(s) sharing the exact degree, knots, and weights of its (possibly knot-refined) base curve P(s).
  const baseCurveOf = new Map<string, Curve>();
  const topCurveOf = new Map<string, Curve>();
  const allTopPoles: Point[] = [];
  for (const eid of usedEdges) {
    const e = edges.get(eid)!, C = e.curve, adj = adjOfEdge.get(eid);
    const m = C.controlPoints.length, deg = C.degree;
    const q0 = topVert.get(e.vertices[0])!, q1 = topVert.get(e.vertices[1])!;
    let baseC = C, qPoles: Point[];
    if (m === 2 && deg === 1) {
      qPoles = [q0, q1];
    } else if (!adj) {
      const off = scale(n, d);
      qPoles = C.controlPoints.map((pt, idx) => idx === 0 ? q0 : idx === m - 1 ? q1 : snapToPlane(add(pt, off), topPlaneOrigin, n));
    } else {
      const isoShift = buildIsoRulingShift(C, adj);
      // Only subdivide 3-pole degree >= 2 curves when no exact iso-ruling continuation is available,
      // so exact circular corner arcs extrapolate cleanly without distorting their 3-pole rational arc (#6267).
      if (!isoShift && deg >= 2 && baseC.controlPoints.length < 4) {
        const [t0, t1] = curveDomain(baseC);
        baseC = insertCurveKnotCoefficientsTrusted(baseC, 0.5 * (t0 + t1), 1).candidate;
      }
      const fitQ = (cur: Curve): Point[] => interpolateRationalCurve(cur, tau => {
        const pt = evaluateCurve(cur, tau), N = faceNormalAtPoint(adj, pt);
        const shift = isoShift?.(tau, pt, N) ?? (N ? tangentShift(n, N, d, adj.name ?? adj.id) : scale(n, d));
        return snapToPlane(add(pt, shift), topPlaneOrigin, n);
      }, q0, q1).map((pt, idx, arr) => idx === 0 ? q0 : idx === arr.length - 1 ? q1 : snapToPlane(pt, topPlaneOrigin, n));
      qPoles = fitQ(baseC);
      for (let round = 0; round < 3; round++) {
        const qCand: Curve = { ...baseC, controlPoints: qPoles };
        const uniq: number[] = [];
        for (const k of baseC.knots) if (!uniq.length || k > uniq[uniq.length - 1] + 1e-12) uniq.push(k);
        let maxErr = 0;
        for (let s = 0; s + 1 < uniq.length; s++) {
          for (const f01 of [0.25, 0.75]) {
            const tau = uniq[s] + f01 * (uniq[s + 1] - uniq[s]);
            const pt = evaluateCurve(baseC, tau), qt = evaluateCurve(qCand, tau), N = faceNormalAtPoint(adj, pt);
            if (!N) continue;
            const dv = sub(qt, pt), dl = len(dv);
            if (dl > 1e-12) maxErr = Math.max(maxErr, Math.abs(dot(dv, N)) / dl);
          }
        }
        if ((maxErr <= 0.2 * SMOOTH_EDGE && (round === 0 || baseC.controlPoints.length >= 6)) || baseC.controlPoints.length + uniq.length - 1 > 16) break;
        for (let s = 0; s + 1 < uniq.length; s++) {
          baseC = insertCurveKnotCoefficientsTrusted(baseC, 0.5 * (uniq[s] + uniq[s + 1]), 1).candidate;
        }
        qPoles = fitQ(baseC);
      }
    }
    baseCurveOf.set(eid, baseC);
    topCurveOf.set(eid, { ...baseC, id: `${id}_t_${eid}`.replace(/[^A-Za-z0-9_-]/g, '_'), controlPoints: qPoles });
  }
  // Enforce exact G1 derivative ratio Q'_next(0) = lambda * Q'_prev(1) across smooth extension vertices
  // so adjacent ruled extension faces meet smoothly along their shared vertical seam l_v (#6210).
  const endSlot = (C: Curve, atEnd: boolean) => {
    const p = C.degree, m = C.controlPoints.length, [t0, t1] = curveDomain(C), iM = atEnd ? m - 1 : 0, iN = atEnd ? m - 2 : 1;
    return { iM, iN, k: (p * (C.weights[iN] / (C.weights[iM] || 1))) / Math.max(1e-12, atEnd ? t1 - C.knots[m - 1] : C.knots[p + 1] - t0) };
  };
  for (const lid of f.loops) {
    const ces = loops.get(lid)!.coedges.map(cid => coedges.get(cid)!), nCe = ces.length;
    const upd = (Q: Curve, idx: number, pt: Point) => { const cp = Q.controlPoints.slice(); cp[idx] = snapToPlane(pt, topPlaneOrigin, n); return { ...Q, controlPoints: cp }; };
    for (let i = 0; i < nCe; i++) {
      const cA = ces[i], cB = ces[(i + 1) % nCe], bA = baseCurveOf.get(cA.edge)!, bB = baseCurveOf.get(cB.edge)!;
      const mA = bA.controlPoints.length, mB = bB.controlPoints.length;
      if (mA < 4 && mB < 4) continue;
      const qA = topCurveOf.get(cA.edge)!, qB = topCurveOf.get(cB.edge)!, sA = endSlot(bA, isForward(cA)), sB = endSlot(bB, !isForward(cB));
      if (mA >= 4 && mB >= 4) {
        const adj = alignG1DerivativePair(bA.controlPoints[sA.iN], bA.controlPoints[sA.iM], bB.controlPoints[sB.iN], qA.controlPoints[sA.iN], qA.controlPoints[sA.iM], qB.controlPoints[sB.iN], sA.k, sB.k, 0.1 * SMOOTH_EDGE);
        if (!adj) continue;
        topCurveOf.set(cA.edge, upd(qA, sA.iN, adj[0]));
        topCurveOf.set(cB.edge, upd(qB, sB.iN, adj[1]));
      } else {
        // Line-to-curve smooth junction (e.g. polygon corner_r loft): keep the straight line fixed and
        // project the adjacent curve's interior tangent pole onto the exact top-line direction (#6267).
        const pDA = sub(bA.controlPoints[sA.iM], bA.controlPoints[sA.iN]);
        const pDB = sub(bB.controlPoints[sB.iN], bB.controlPoints[sB.iM]);
        const lA = len(pDA), lB = len(pDB);
        if (!(lA > 1e-9 && lB > 1e-9 && dot(pDA, pDB) / (lA * lB) >= 1 - 1e-5)) continue;
        if (mA === 2 && mB >= 4) {
          const lineVec = sub(qA.controlPoints[sA.iM], qA.controlPoints[sA.iN]);
          if (len(lineVec) <= 1e-9) continue;
          const dir = unit(lineVec);
          const proj = dot(sub(qB.controlPoints[sB.iN], qB.controlPoints[sB.iM]), dir);
          if (proj > 1e-9) topCurveOf.set(cB.edge, upd(qB, sB.iN, addScaled(qB.controlPoints[sB.iM], dir, proj)));
        } else if (mB === 2 && mA >= 4) {
          const lineVec = sub(qB.controlPoints[sB.iN], qB.controlPoints[sB.iM]);
          if (len(lineVec) <= 1e-9) continue;
          const dir = unit(lineVec);
          const proj = dot(sub(qA.controlPoints[sA.iM], qA.controlPoints[sA.iN]), dir);
          if (proj > 1e-9) topCurveOf.set(cA.edge, upd(qA, sA.iN, subScaled(qA.controlPoints[sA.iM], dir, proj)));
        }
      }
    }
  }
  for (const Q of topCurveOf.values()) for (const pt of Q.controlPoints) allTopPoles.push(pt);

  // Build top planar surface covering all top curve control points with outward normal `n`.
  const [e1, e2] = orthoBasis(n);
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const pt of allTopPoles) {
    const rel = sub(pt, topPlaneOrigin), u = dot(rel, e1), v = dot(rel, e2);
    if (u < uMin) uMin = u; if (u > uMax) uMax = u; if (v < vMin) vMin = v; if (v > vMax) vMax = v;
  }
  const pad = Math.max(1, 0.25 * Math.max(uMax - uMin, vMax - vMin));
  uMin -= pad; uMax += pad; vMin -= pad; vMax += pad;
  const ptOnTop = (u: number, v: number): Point => add(topPlaneOrigin, addScaled(scale(e1, u), e2, v));
  const top: Surface = makeSurface(`${id}_top`, 1, 1, [0, 0, 1, 1], [0, 0, 1, 1], [[ptOnTop(uMin, vMin), ptOnTop(uMin, vMax)], [ptOnTop(uMax, vMin), ptOnTop(uMax, vMax)]], [[1, 1], [1, 1]]);
  const sides = f.loops.flatMap(lid => loops.get(lid)!.coedges).map((cid, k) => {
    const c = coedges.get(cid)!, e = edges.get(c.edge)!, B = baseCurveOf.get(e.id) ?? e.curve, Q = topCurveOf.get(e.id)!;
    const surface: Surface = makeSurface(`${id}_s${k}`, B.degree, 1, B.knots.slice(), [0, 0, 1, 1], B.controlPoints.map((p, idx) => [p, Q.controlPoints[idx]]), B.weights.map(w => [w, w]));
    const loop = [brepUse(`b_${e.id}`, 'forward'), brepUse(`l_${e.vertices[1]}`, 'forward'), brepUse(`t_${e.id}`, 'reversed'), brepUse(`l_${e.vertices[0]}`, 'reversed')];
    return { id: `${id}_f${k}`, name: `${f.name}.ext.side${k}`, surface, sense: c.sense, loops: [brepOuterLoop(isForward(c) ? loop : loop.slice().reverse().map(u => ({ edge: u.edge, sense: flipSense(u.sense) as 'forward' | 'reversed' })))] };
  });
  const faceLoops = (pre: string, reverse: boolean) => f.loops.map(lid => {
    const l = loops.get(lid)!, uses = l.coedges.map(cid => { const c = coedges.get(cid)!; return { edge: `${pre}${c.edge}`, sense: c.sense }; });
    return { kind: l.kind, uses: reverse ? uses.reverse().map(u => ({ edge: u.edge, sense: flipSense(u.sense) as 'forward' | 'reversed' })) : uses };
  });
  const cleanId = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_');
  return buildBrep({
    source: { family: 'shell', id },
    vertices: [...usedVerts.map(v => ({ id: `b_${v}`, point: vertices.get(v)!.point })), ...usedVerts.map(v => ({ id: `t_${v}`, point: topVert.get(v)! }))],
    edges: [
      ...usedEdges.map(e => ({ id: `b_${e}`, curve: { ...edges.get(e)!.curve, id: cleanId(`${id}_b_${e}`) }, vertices: [`b_${edges.get(e)!.vertices[0]}`, `b_${edges.get(e)!.vertices[1]}`] as [string, string] })),
      ...usedEdges.map(e => ({ id: `t_${e}`, curve: topCurveOf.get(e)!, vertices: [`t_${edges.get(e)!.vertices[0]}`, `t_${edges.get(e)!.vertices[1]}`] as [string, string] })),
      ...usedVerts.map(v => ({ id: `l_${v}`, curve: makeCurve(cleanId(`${id}_l_${v}`), 1, [0, 0, 1, 1], [vertices.get(v)!.point, topVert.get(v)!], [1, 1]), vertices: [`b_${v}`, `t_${v}`] as [string, string] })),
    ],
    bodies: [{ id, kind: 'solid', shells: [{ id: `${id}_s`, closed: true, faces: [
      { id: `${id}_base`, surface: nurbsOf(f), sense: flipSense(f.sense) as 'forward' | 'reversed', loops: faceLoops('b_', true) },
      { id: `${id}_top`, name: `${f.name}.ext`, surface: top, sense: 'forward', loops: faceLoops('t_', false) },
      ...sides,
    ] }] }],
  });
}
