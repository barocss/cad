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
import { BrepError, buildBrep, nurbsOf, type Brep, type BrepFace } from '../brep/brep-core.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import { booleanAnalytic, faceGeometry } from '../brep/analytic-boolean.js';
import { glueAtSharedFace, withCavities } from '../brep/brep-glue.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { brepFromPrismatic, prismaticExtrude } from '../features/prismatic-solid.js';
import { transformBrep } from '../brep/brep-transform.js';
import { joined } from './general-shell.js';
import { chunksOf, curvePiece, edgeAngles, offsetFace, regionSlab, SMOOTH_EDGE, type OffsetCavityReport } from './offset-cavity.js';
import { basis, curveDomain, evaluateCurve, surfaceDomain, surfaceEvaluator } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { CurveSegment2, XY } from '../brep/curved-arrangement.js';
import type { Curve, Point, Surface } from '../types.js';

const refuse = (detail: string, diagnostic?: KernelDiagnostic): never => { throw new BrepError('GEOMETRY', `CAPABILITY: shell: ${detail}`, undefined, undefined, diagnostic); };
/** How far a slab reaches out of the body, in walls (the slab route's). */
const OUT = 1.37;

/** The shell of `body` t thick, the faces named in `open` opened, by bounding planes' bands and regions' slabs, with the real measured offset deviation report. */
export function regionShellWithReport(body: Brep, t: number, open: ReadonlySet<string>, id: string): { brep: Brep; report: OffsetCavityReport } {
  try { return shellBy(body, t, open, id); }
  catch (cause) {
    if (cause instanceof BrepError && /CAPABILITY: shell:/.test(cause.message)) throw cause;
    return refuse(`[SHELL_NOT_CLOSED] a wall of ${t} mm cannot be closed on this body by its regions' slabs: ${cause instanceof Error ? cause.message.replace(/^B-rep: /, '') : String(cause)}`, {
      diagnosticCode: 'SHELL_NOT_CLOSED',
      measured: t,
      unit: 'mm',
      recoveryHint: 'Try a smaller Wall. If Shell still fails, inspect the kernel detail for the affected boundary.',
    });
  }
}

/** The shell of `body` t thick, the faces named in `open` opened, by bounding planes' bands and regions' slabs. */
export function regionShell(body: Brep, t: number, open: ReadonlySet<string>, id: string): Brep {
  return regionShellWithReport(body, t, open, id).brep;
}

function shellBy(body: Brep, t: number, open: ReadonlySet<string>, id: string): { brep: Brep; report: OffsetCavityReport } {
  if (!(t > 0)) refuse('the wall must be positive');
  let parts = partsOf(body, open);
  // A face opened beside a region: the body run out through it (a tangent-continuous extension on it), the parts the extended body's.
  let work = body;
  const opened = new Set(open);
  const besideRegion = (b: Brep, p: ReturnType<typeof partsOf>) => b.faces.filter(f => f.name && opened.has(f.name) && p.neighbours(f).some(g => p.regionOf.has(g.id)));
  const exits = besideRegion(body, parts);
  if (exits.length) {
    for (const f0 of exits) {
      // (Each on the body as extended so far: an earlier extension's glue renames its faces.)
      const fInit = work.faces.find(x => x.name === f0.name)!, g = planeOf(fInit) ?? refuse(`[SHELL_OPENING_NOT_PLANAR] the opened face ${fInit.name} lies beside a smooth region and is not a plane: opening there is not supported yet`);
      work = splitDenseFaceEdges(work, fInit);
      const f = work.faces.find(x => x.name === f0.name)!;
      const prism = prismOn(work, f, g.n, g.o, 2 * t, `${id}_x${exits.indexOf(f0)}`);
      work = glueAtSharedFace(work, prism, work.source) ?? refuse(`[SHELL_OPENING_NOT_PLANAR] the opened face ${f.name} could not be extended through`);
      opened.delete(f.name!); opened.add(`${f.name}.ext`);
    }
    parts = partsOf(work, opened);
  }
  const size = parts.size, slabs: Brep[] = [], reports: OffsetCavityReport[] = [];
  parts.bands.forEach((P, k) => slabs.push(bandOf(P.n, P.o, t, 4 * size * (1 + 0.013 * k), `${id}_p${k}`)));
  parts.regions.forEach((R, k) => {
    const built = regionSlab(work, R, t, `${id}_g${k}`, id);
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
  // Nothing opened: the union's voids are the hollow (its slabs reach out of the body everywhere), the body's cavities.
  if (!open.size) {
    const brep = wall.bodies.flatMap(b => b.shells.slice(1)).reduce((acc, sh, k) => withCavities(acc, voidSolid(wall, sh, `${id}_h${k}`), { family: 'shell', id }), body);
    return { brep, report };
  }
  return { brep: booleanAnalytic(body, wall, 'intersection', { id, exactEdges: true }), report };
}

/** A void of a solid (one of its inner shells) as a solid of its own: its faces turned to face out of it. */
function voidSolid(b: Brep, shellId: string, id: string): Brep {
  const sh = b.shells.find(x => x.id === shellId)!, faces = sh.faces.map(fid => b.faces.find(f => f.id === fid)!);
  const loops = new Map(b.loops.map(l => [l.id, l])), coedges = new Map(b.coedges.map(c => [c.id, c]));
  const usedEdges = new Set(faces.flatMap(f => f.loops.flatMap(lid => loops.get(lid)!.coedges.map(cid => coedges.get(cid)!.edge))));
  const edges = b.edges.filter(e => usedEdges.has(e.id)), usedVerts = new Set(edges.flatMap(e => [...e.vertices]));
  return buildBrep({
    source: { family: 'shell', id },
    vertices: b.vertices.filter(v => usedVerts.has(v.id)).map(v => ({ id: v.id, point: v.point, tolerance: v.tolerance })),
    edges: edges.map(e => ({ id: e.id, curve: e.curve, vertices: [e.vertices[0], e.vertices[1]] as [string, string], tolerance: e.tolerance, ...(e.name === undefined ? {} : { name: e.name }) })),
    bodies: [{ id, kind: 'solid', shells: [{ id: `${id}_s`, closed: true, faces: faces.map(f => ({ id: f.id, surface: f.surface as Surface, sense: (f.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed', ...(f.name === undefined ? {} : { name: f.name }),
      loops: f.loops.map(lid => { const l = loops.get(lid)!; return { kind: l.kind, uses: [...l.coedges].reverse().map(cid => { const c = coedges.get(cid)!; return { edge: c.edge, sense: (c.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed' }; }) }; }) })) }] }],
  });
}

/** A face's plane (outward unit normal, a point on it), or null. */
function planeOf(f: BrepFace): { n: Point; o: Point } | null {
  try { const g = faceGeometry(f); return g.kind === 'plane' ? { n: unit(g.n), o: g.o } : null; } catch { return null; }
}

/**
 * The kept faces in their parts: smooth components (faces joined by edges within SMOOTH_EDGE) that are faces of one
 * bounding plane (bands), or regions of the offset route's faces. Every sharp edge between kept faces has a band on a
 * side.
 */
function partsOf(body: Brep, open: ReadonlySet<string>) {
  let size = 1;
  for (const v of body.vertices) for (const x of v.point) size = Math.max(size, Math.abs(x));
  const loops = new Map(body.loops.map(l => [l.id, l])), coedges = new Map(body.coedges.map(c => [c.id, c]));
  const kept = body.faces.filter(f => !(f.name && open.has(f.name))), keptIds = new Set(kept.map(f => f.id));
  const facesOf = new Map<string, BrepFace[]>();
  for (const f of body.faces) for (const lid of f.loops) for (const cid of loops.get(lid)!.coedges) { const e = coedges.get(cid)!.edge; facesOf.set(e, [...(facesOf.get(e) ?? []), f]); }
  const angles = edgeAngles(body, keptIds), planes = new Map(kept.map(f => [f.id, planeOf(f)])), offsetable = new Map(kept.map(f => [f.id, offsetFace(body, f)]));
  // Two kept faces' edge is smooth: its normals within SMOOTH_EDGE (two planes: their normals the same).
  const smooth = (e: string, a: BrepFace, b: BrepFace) => {
    const pa = planes.get(a.id), pb = planes.get(b.id);
    if (pa && pb && !offsetable.get(a.id) && !offsetable.get(b.id)) return len(cross(pa.n, pb.n)) < SMOOTH_EDGE && dot(pa.n, pb.n) > 0;
    const angle = angles.get(e);
    return angle !== undefined ? angle <= SMOOTH_EDGE : !!(pa && pb && len(cross(pa.n, pb.n)) < SMOOTH_EDGE && dot(pa.n, pb.n) > 0);
  };
  // Components by union–find over the smooth edges.
  const root = new Map(kept.map(f => [f.id, f.id])), find = (x: string): string => { let r = x; while (root.get(r) !== r) r = root.get(r)!; root.set(x, r); return r; };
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
  const bands: { n: Point; o: Point; faces: BrepFace[] }[] = [], regions: Set<string>[] = [], bandOf = new Map<string, number>(), regionOf = new Map<string, number>(), crossed = new Set<string>();
  for (const fs of groups.values()) {
    const p0 = planes.get(fs[0].id);
    const flat = !!p0 && fs.every(f => { const p = planes.get(f.id); return !!p && len(cross(p.n, p0.n)) < SMOOTH_EDGE && Math.abs(dot(sub(p.o, p0.o), p0.n)) < 1e-7 * size; });
    if (flat && bounds(p0!.n, p0!.o)) { for (const f of fs) bandOf.set(f.id, bands.length); bands.push({ n: p0!.n, o: p0!.o, faces: fs }); continue; }
    // (A plane the body crosses — a step, a pocket — is a region of its own: its sharp edges must border bands.)
    if (flat) for (const f of fs) crossed.add(f.id);
    for (const f of fs) if (!offsetable.get(f.id)) {
      const faceId = f.name ?? f.id;
      refuse(`[SHELL_FACE_KIND] face ${faceId} is not an untrimmed patch, a plane or a cylinder beside a sharp edge: shelling it is not supported yet`, {
        diagnosticCode: 'SHELL_FACE_KIND',
        entityIds: [faceId],
        recoveryHint: `Shell cannot offset face ${faceId} in this configuration. This is not a Wall thickness error. Cancel Shell, then try another source or Shell before the finishing feature; check the new preview.`,
      });
    }
    for (const f of fs) regionOf.set(f.id, regions.length);
    regions.push(new Set(fs.map(f => f.id)));
  }
  for (const { e, a, b } of sharp) {
    if (bandOf.has(a.id) || bandOf.has(b.id)) continue;
    const at = facesOf.get(e) && body.edges.find(x => x.id === e), p = at ? evaluateCurve(at.curve, (curveDomain(at.curve)[0] + curveDomain(at.curve)[1]) / 2) : [0, 0, 0];
    const loc: [number, number, number] = [+p[0].toFixed(4), +p[1].toFixed(4), +p[2].toFixed(4)];
    const flatOne = [a, b].find(f => crossed.has(f.id));
    if (flatOne) {
      const flatId = flatOne.name ?? flatOne.id;
      refuse(`[SHELL_PLANE_NOT_BOUNDING] face ${flatId} is a plane the body crosses (a step, a pocket, a boss's base), at a sharp edge beside a smooth region: not supported yet`, {
        diagnosticCode: 'SHELL_PLANE_NOT_BOUNDING',
        entityIds: [flatId],
        location: loc,
      });
    }
    const faceA = a.name ?? a.id, faceB = b.name ?? b.id;
    refuse(`[SHELL_REGIONS_SHARP] faces ${faceA} and ${faceB} of two smooth regions meet at a sharp edge (at ${p.map(x => +x.toFixed(4)).join(', ')}): shelling there is not supported yet`, {
      diagnosticCode: 'SHELL_REGIONS_SHARP',
      entityIds: [faceA, faceB],
      location: loc,
      recoveryHint: `Two smooth regions meet at a sharp edge near ${loc.join(', ')} mm. Shell does not support this junction.`,
    });
  }
  const neighbours = (f: BrepFace) => f.loops.flatMap(lid => loops.get(lid)!.coedges.flatMap(cid => (facesOf.get(coedges.get(cid)!.edge) ?? []).filter(g => g !== f)));
  return { size, bands, regions, regionOf, neighbours };
}

/** A plane's band: from t inside it to 1.37 t out, a square of half-side L round the origin's foot. */
function bandOf(n: Point, o: Point, t: number, L: number, id: string): Brep {
  const e1 = unit(Math.abs(n[0]) < 0.9 ? cross([1, 0, 0], n) : cross([0, 1, 0], n)), e2 = cross(n, e1), foot = scale(n, dot(o, n));
  const sq: XY[] = [[-L, -L], [L, -L], [L, L], [-L, L]], ring: CurveSegment2[] = sq.map((a, i) => ({ kind: 'line' as const, a, b: sq[(i + 1) % 4] }));
  const box = brepFromPrismatic(prismaticExtrude([ring], -t, OUT * t), { id });
  return transformBrep(box, { matrix: [e1[0], e2[0], n[0], e1[1], e2[1], n[1], e1[2], e2[2], n[2]], offset: [foot[0], foot[1], foot[2]] });
}

/**
 * Split any boundary edge of planar face `f` whose curve has more than 16 control points into exact <=16-pole pieces so
 * `prismOn` builds valid ruled side surfaces (within validateSurface's 2..16 U control point cap) that glue 1-to-1.
 */
function splitDenseFaceEdges(body: Brep, f: BrepFace): Brep {
  const loops = new Map(body.loops.map(l => [l.id, l])), coedges = new Map(body.coedges.map(c => [c.id, c])), edges = new Map(body.edges.map(e => [e.id, e]));
  const splitMap = new Map<string, { id: string; curve: Curve; vertices: [string, string]; tolerance: number; name?: string }[]>();
  const extraVerts: { id: string; point: Point; tolerance: number }[] = [];
  const usedIds = new Set(f.loops.flatMap(lid => loops.get(lid)!.coedges.map(cid => coedges.get(cid)!.edge)));
  for (const eid of usedIds) {
    const e = edges.get(eid)!;
    if (e.curve.controlPoints.length <= 16) continue;
    const ts = chunksOf(e.curve);
    if (ts.length <= 2) continue;
    const pieces: { id: string; curve: Curve; vertices: [string, string]; tolerance: number; name?: string }[] = [];
    const vids: string[] = [e.vertices[0]];
    for (let k = 1; k + 1 < ts.length; k++) {
      const vid = `${e.id}_spv${k}`;
      vids.push(vid);
      extraVerts.push({ id: vid, point: evaluateCurve(e.curve, ts[k]), tolerance: e.tolerance });
    }
    vids.push(e.vertices[1]);
    for (let k = 0; k + 1 < ts.length; k++) {
      const pid = `${e.id}_sp${k}`;
      const cid = pid.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^(?=[^A-Za-z_])/, '_');
      const piece: { id: string; curve: Curve; vertices: [string, string]; tolerance: number; name?: string } = {
        id: pid,
        curve: curvePiece(e.curve, ts[k], ts[k + 1], cid),
        vertices: [vids[k], vids[k + 1]],
        tolerance: e.tolerance,
      };
      if (e.name !== undefined) piece.name = `${e.name}#sp${k + 1}`;
      pieces.push(piece);
    }
    splitMap.set(eid, pieces);
  }
  if (!splitMap.size) return body;
  const newEdges: { id: string; curve: Curve; vertices: [string, string]; tolerance: number; name?: string }[] = [];
  for (const e of body.edges) {
    const pieces = splitMap.get(e.id);
    if (pieces) {
      for (const p of pieces) newEdges.push(p);
    } else {
      const item: { id: string; curve: Curve; vertices: [string, string]; tolerance: number; name?: string } = {
        id: e.id, curve: e.curve, vertices: [e.vertices[0], e.vertices[1]], tolerance: e.tolerance,
      };
      if (e.name !== undefined) item.name = e.name;
      newEdges.push(item);
    }
  }
  return buildBrep({
    source: body.source,
    vertices: [...body.vertices.map(v => ({ id: v.id, point: v.point, tolerance: v.tolerance })), ...extraVerts],
    edges: newEdges,
    bodies: body.bodies.map(b => ({
      id: b.id,
      kind: b.kind,
      shells: b.shells.map(shId => {
        const sh = body.shells.find(s => s.id === shId)!;
        return {
          id: sh.id,
          closed: sh.closed,
          faces: sh.faces.map(fid => {
            const face = body.faces.find(x => x.id === fid)!;
            const faceLoops = face.loops.map(lid => {
              const l = loops.get(lid)!;
              const uses: { edge: string; sense: 'forward' | 'reversed'; pcurve?: typeof body.coedges[number]['pcurve'] }[] = [];
              for (const cid of l.coedges) {
                const c = coedges.get(cid)!, pieces = splitMap.get(c.edge);
                if (!pieces) { uses.push({ edge: c.edge, sense: c.sense, pcurve: c.pcurve }); continue; }
                if (c.sense === 'forward') {
                  for (let i = 0; i < pieces.length; i++) uses.push({ edge: pieces[i].id, sense: c.sense });
                } else {
                  for (let i = pieces.length - 1; i >= 0; i--) uses.push({ edge: pieces[i].id, sense: c.sense });
                }
              }
              return { kind: l.kind, uses };
            });
            return { id: face.id, surface: face.surface, sense: face.sense, loops: faceLoops, name: face.name, analytic: face.analytic };
          }),
        };
      }),
    })),
  });
}

/** Outward unit normal of face `face` at 3D point `p` on its boundary. */
function faceNormalAtPoint(face: BrepFace, p: Point): Point | null {
  const pl = planeOf(face);
  if (pl) return pl.n;
  const S = nurbsOf(face);
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S);
  const evalS = surfaceEvaluator(S);
  let bestU = (u0 + u1) / 2, bestV = (v0 + v1) / 2, bestD2 = Infinity;
  // Coarse search over the 4 boundary edges first (untrimmed patches meet the opening along an isoparameter), then interior grid.
  const nGrid = 16;
  const check = (u: number, v: number) => {
    const q = evalS(u, v);
    const dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestD2) { bestD2 = d2; bestU = u; bestV = v; }
  };
  for (let i = 0; i <= nGrid; i++) {
    const tu = u0 + (u1 - u0) * i / nGrid, tv = v0 + (v1 - v0) * i / nGrid;
    check(tu, v0); check(tu, v1); check(u0, tv); check(u1, tv);
  }
  if (bestD2 > 1e-6) {
    for (let i = 1; i < 8; i++) for (let j = 1; j < 8; j++) {
      check(u0 + (u1 - u0) * i / 8, v0 + (v1 - v0) * j / 8);
    }
  }
  // Gauss-Newton refinement in (u, v) clamped to domain.
  const duSpan = u1 - u0, dvSpan = v1 - v0;
  const epsU = 1e-6 * duSpan, epsV = 1e-6 * dvSpan;
  const deriv = (u: number, v: number) => {
    const uLo = Math.max(u0, u - epsU), uHi = Math.min(u1, u + epsU);
    const vLo = Math.max(v0, v - epsV), vHi = Math.min(v1, v + epsV);
    const P = evalS(u, v);
    const Su = scale(sub(evalS(uHi, v), evalS(uLo, v)), 1 / (uHi - uLo));
    const Sv = scale(sub(evalS(u, vHi), evalS(u, vLo)), 1 / (vHi - vLo));
    return { P, Su, Sv };
  };
  let u = bestU, v = bestV;
  for (let iter = 0; iter < 12; iter++) {
    const { P, Su, Sv } = deriv(u, v);
    const r = sub(P, p);
    if (dot(r, r) < 1e-20) break;
    const a11 = dot(Su, Su), a12 = dot(Su, Sv), a22 = dot(Sv, Sv);
    const b1 = -dot(Su, r), b2 = -dot(Sv, r);
    const det = a11 * a22 - a12 * a12;
    if (!(Math.abs(det) > 1e-24)) break;
    const du = (b1 * a22 - b2 * a12) / det;
    const dv = (a11 * b2 - a12 * b1) / det;
    u = Math.max(u0, Math.min(u1, u + du));
    v = Math.max(v0, Math.min(v1, v + dv));
    if (Math.abs(du) < 1e-12 * duSpan && Math.abs(dv) < 1e-12 * dvSpan) break;
  }
  const { Su, Sv } = deriv(u, v);
  const raw = cross(Su, Sv);
  if (!(len(raw) > 1e-12)) return null;
  const n = unit(raw);
  return face.sense === 'forward' ? n : scale(n, -1);
}

/** Solve small n×n linear system A * X = B (each row of B is a 3D point) via Gaussian elimination with partial pivoting. */
function solvePointSystem(A: number[][], B: Point[]): Point[] {
  const n = A.length;
  const M = A.map((row, i) => [...row, B[i][0], B[i][1], B[i][2]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-14) throw new Error('singular rational curve interpolation');
    if (piv !== col) { const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp; }
    const diag = M[col][col];
    for (let c = col; c < n + 3; c++) M[col][c] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let c = col; c < n + 3; c++) M[r][c] -= factor * M[col][c];
    }
  }
  return M.map(row => [row[n], row[n + 1], row[n + 2]] as Point);
}

/** Tangent extension vector along an adjacent face with outward normal `N` onto the parallel plane `d` beyond opening normal `n`. */
function tangentShift(n: Point, N: Point, d: number, faceLabel: string): Point {
  const c = dot(n, N);
  const denom = 1 - c * c;
  if (!(denom > 2e-3)) {
    refuse(`[SHELL_OPENING_TANGENT] face ${faceLabel} meets the opened face nearly tangentially: opening extension is not supported yet`);
  }
  return scale(sub(n, scale(N, c)), d / denom);
}

/** Project `p` strictly onto the plane passing through `planeOrigin` with unit normal `n`. */
function snapToPlane(p: Point, planeOrigin: Point, n: Point): Point {
  const err = dot(sub(p, planeOrigin), n);
  return sub(p, scale(n, err));
}

/**
 * A tangent-continuous extension on planar opened face `f`, `d` deep along its outward normal `n`: the face turned over
 * (to glue onto the body's), its top cap on the parallel plane `o + d·n` (named `<face>.ext`), and a ruled side on each
 * edge tangent (C¹) to the adjacent face of the body. For perpendicular adjacent walls this reduces identically to a
 * straight prism along `n`; for flared or tapered NURBS lofts it keeps the extension inside the same smooth region.
 */
function prismOn(body: Brep, f: BrepFace, n: Point, o: Point, d: number, id: string): Brep {
  const loops = new Map(body.loops.map(l => [l.id, l])), coedges = new Map(body.coedges.map(c => [c.id, c])), edges = new Map(body.edges.map(e => [e.id, e])), vertices = new Map(body.vertices.map(v => [v.id, v]));
  const adjOfEdge = new Map<string, BrepFace>();
  for (const face of body.faces) {
    if (face.id === f.id) continue;
    for (const lid of face.loops) for (const cid of loops.get(lid)!.coedges) {
      adjOfEdge.set(coedges.get(cid)!.edge, face);
    }
  }
  const usedEdges = [...new Set(f.loops.flatMap(lid => loops.get(lid)!.coedges.map(cid => coedges.get(cid)!.edge)))];
  const usedVerts = [...new Set(usedEdges.flatMap(e => [...edges.get(e)!.vertices]))];
  const topPlaneOrigin = add(o, scale(n, d));

  // Determine the exact extension top point for each boundary vertex from its incident adjacent faces.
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
    let shift: Point;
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
    topVert.set(vid, snapToPlane(add(p, shift), topPlaneOrigin, n));
  }

  // Build each top curve Q(s) sharing the exact degree, knots, and weights of its base curve P(s).
  const topCurveOf = new Map<string, Curve>();
  const allTopPoles: Point[] = [];
  for (const eid of usedEdges) {
    const e = edges.get(eid)!, C = e.curve, adj = adjOfEdge.get(eid);
    const m = C.controlPoints.length, deg = C.degree;
    const q0 = topVert.get(e.vertices[0])!, q1 = topVert.get(e.vertices[1])!;
    let qPoles: Point[];
    if (m === 2 && deg === 1) {
      qPoles = [q0, q1];
    } else if (!adj) {
      const off = scale(n, d);
      qPoles = C.controlPoints.map((pt, idx) => idx === 0 ? q0 : idx === m - 1 ? q1 : snapToPlane(add(pt, off), topPlaneOrigin, n));
    } else {
      // Greville abscissae interpolation preserving exact rational weights & knots of C.
      const taus: number[] = [];
      for (let i = 0; i < m; i++) {
        let sum = 0;
        for (let k = 1; k <= deg; k++) sum += C.knots[i + k];
        taus.push(sum / deg);
      }
      const targets: Point[] = taus.map((tau, i) => {
        if (i === 0) return q0;
        if (i === m - 1) return q1;
        const pt = evaluateCurve(C, tau);
        const N = faceNormalAtPoint(adj, pt);
        const shift = N ? tangentShift(n, N, d, adj.name ?? adj.id) : scale(n, d);
        return snapToPlane(add(pt, shift), topPlaneOrigin, n);
      });
      const A: number[][] = taus.map(tau => {
        const { start, values } = basis(C.knots, deg, m, tau);
        const row = new Array<number>(m).fill(0);
        let wSum = 0;
        for (let k = 0; k <= deg; k++) {
          const j = start + k;
          if (j >= 0 && j < m) {
            const wv = values[k] * C.weights[j];
            row[j] = wv;
            wSum += wv;
          }
        }
        if (wSum !== 0) for (let j = 0; j < m; j++) row[j] /= wSum;
        return row;
      });
      qPoles = solvePointSystem(A, targets).map((pt, idx) => idx === 0 ? q0 : idx === m - 1 ? q1 : snapToPlane(pt, topPlaneOrigin, n));
    }
    for (const pt of qPoles) allTopPoles.push(pt);
    topCurveOf.set(eid, { ...C, id: `${id}_t_${eid}`.replace(/[^A-Za-z0-9_-]/g, '_'), controlPoints: qPoles });
  }

  // Build top planar surface covering all top curve control points with outward normal `n`.
  const e1 = unit(Math.abs(n[0]) < 0.9 ? cross([1, 0, 0], n) : cross([0, 1, 0], n)), e2 = cross(n, e1);
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const pt of allTopPoles) {
    const rel = sub(pt, topPlaneOrigin);
    const u = dot(rel, e1), v = dot(rel, e2);
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  const pad = Math.max(1, 0.25 * Math.max(uMax - uMin, vMax - vMin));
  uMin -= pad; uMax += pad; vMin -= pad; vMax += pad;
  const ptOnTop = (u: number, v: number): Point => add(topPlaneOrigin, add(scale(e1, u), scale(e2, v)));
  const S = nurbsOf(f);
  const top: Surface = {
    kind: 'surface',
    id: `${id}_top`,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [ptOnTop(uMin, vMin), ptOnTop(uMin, vMax)],
      [ptOnTop(uMax, vMin), ptOnTop(uMax, vMax)],
    ],
    weights: [[1, 1], [1, 1]],
  };

  const sides: { id: string; name: string; surface: Surface; sense: 'forward' | 'reversed'; loops: { kind: 'outer'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] }[] = [];
  let k = 0;
  for (const lid of f.loops) for (const cid of loops.get(lid)!.coedges) {
    const c = coedges.get(cid)!, e = edges.get(c.edge)!, C = e.curve, Q = topCurveOf.get(e.id)!;
    // u along the edge, v out along the tangent extension: du × dv faces out of the extension where the face's loop runs with the edge.
    const surface: Surface = {
      kind: 'surface',
      id: `${id}_s${k}`,
      degreeU: C.degree,
      degreeV: 1,
      knotsU: [...C.knots],
      knotsV: [0, 0, 1, 1],
      controlPoints: C.controlPoints.map((p, idx) => [p, Q.controlPoints[idx]]),
      weights: C.weights.map(w => [w, w]),
    };
    const loop = [{ edge: `b_${e.id}`, sense: 'forward' as const }, { edge: `l_${e.vertices[1]}`, sense: 'forward' as const }, { edge: `t_${e.id}`, sense: 'reversed' as const }, { edge: `l_${e.vertices[0]}`, sense: 'reversed' as const }];
    const flipped = loop.slice().reverse().map(u => ({ edge: u.edge, sense: (u.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed' }));
    sides.push({ id: `${id}_f${k}`, name: `${f.name}.ext.side${k}`, surface, sense: c.sense, loops: [{ kind: 'outer', uses: c.sense === 'forward' ? loop : flipped }] });
    k++;
  }
  const faceLoops = (pre: string, reverse: boolean) => f.loops.map(lid => {
    const l = loops.get(lid)!, uses = l.coedges.map(cid => { const c = coedges.get(cid)!; return { edge: `${pre}${c.edge}`, sense: c.sense }; });
    return { kind: l.kind, uses: reverse ? uses.reverse().map(u => ({ edge: u.edge, sense: (u.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed' })) : uses };
  });
  return buildBrep({
    source: { family: 'shell', id },
    vertices: [...usedVerts.map(v => ({ id: `b_${v}`, point: vertices.get(v)!.point })), ...usedVerts.map(v => ({ id: `t_${v}`, point: topVert.get(v)! }))],
    edges: [
      ...usedEdges.map(e => ({ id: `b_${e}`, curve: { ...edges.get(e)!.curve, id: `${id}_b_${e}`.replace(/[^A-Za-z0-9_-]/g, '_') }, vertices: [`b_${edges.get(e)!.vertices[0]}`, `b_${edges.get(e)!.vertices[1]}`] as [string, string] })),
      ...usedEdges.map(e => ({ id: `t_${e}`, curve: topCurveOf.get(e)!, vertices: [`t_${edges.get(e)!.vertices[0]}`, `t_${edges.get(e)!.vertices[1]}`] as [string, string] })),
      ...usedVerts.map(v => ({ id: `l_${v}`, curve: { kind: 'curve' as const, id: `${id}_l_${v}`.replace(/[^A-Za-z0-9_-]/g, '_'), degree: 1, knots: [0, 0, 1, 1], controlPoints: [vertices.get(v)!.point, topVert.get(v)!], weights: [1, 1] }, vertices: [`b_${v}`, `t_${v}`] as [string, string] })),
    ],
    bodies: [{ id, kind: 'solid', shells: [{ id: `${id}_s`, closed: true, faces: [
      { id: `${id}_base`, surface: S, sense: (f.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed', loops: faceLoops('b_', true) },
      { id: `${id}_top`, name: `${f.name}.ext`, surface: top, sense: 'forward', loops: faceLoops('t_', false) },
      ...sides,
    ] }] }],
  });
}
