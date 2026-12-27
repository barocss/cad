// Exact closed-form Draft for open-top (or through-open) planar-walled shelled prisms:
// decomposes selected vertical quad walls into one outer boundary loop plus one or more inner
// cavity loops, builds exact drafted frustums for each loop along the authored neutral plane,
// and subtracts the cavity frustums in one clean Boolean instead of sequential overlapping wedges.
import { brepMaps, checkBrepStrict, coedgeEndVertex, coedgeStartVertex, isLineCurve, isSingleClosedSolid, type Brep, type BrepFace } from '../brep/brep-core.js';
import { booleanAnalytic } from '../brep/analytic-boolean.js';
import { len, pointInPolygon2D, reject3, signedArea2D, unit } from '../core/vec3.js';
import { indexFieldById } from '../core/kernel-ssot-utils.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import { draftedExtrusion } from './drafted-extrusion.js';
import type { ProfileSegmentInput, XY } from './extruded-profile-solid.js';
import { affineChart } from './prism-wall-offset.js';

interface WallQuad {
  readonly face: BrepFace;
  readonly name: string;
  readonly normal2: readonly [number, number];
  readonly zBot: number;
  readonly zTop: number;
  readonly pA: XY;
  readonly pB: XY;
}

interface WallRing {
  readonly pts: XY[];
  readonly normals: (readonly [number, number])[];
  readonly names: string[];
  readonly zBot: number;
  readonly zTop: number;
  readonly absArea: number;
}

function normalPointsInside(ring: WallRing, linTol: number): boolean {
  const [p0, p1] = ring.pts, [nx, ny] = ring.normals[0];
  const step = Math.min(0.1 * Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), Math.max(linTol * 10, 1e-3));
  return pointInPolygon2D([0.5 * (p0[0] + p1[0]) + nx * step, 0.5 * (p0[1] + p1[1]) + ny * step], ring.pts);
}

function buildDraftedRing(
  ring: WallRing,
  zStart: number,
  zEnd: number,
  zN: number,
  slope: number,
  draftDeg: number,
  tag: string,
  id: string,
  linTol: number,
  bottomName?: string,
  topName?: string,
): Brep | undefined {
  const startPts = offsetRing2D(ring.pts, ring.normals, -(zStart - zN) * slope, linTol);
  if (!startPts) return undefined;
  const segs: ProfileSegmentInput[] = startPts.map(start => ({ kind: 'line', start }));
  const raw = draftedExtrusion({ profile: segs, z0: zStart, z1: zEnd, draft: draftDeg, tag, id });
  const rename = new Map<string, string>();
  for (let i = 0; i < ring.names.length; i++) rename.set(`${tag}.side${i}`, ring.names[i]);
  if (bottomName) rename.set(`${tag}.bottom`, bottomName);
  if (topName) rename.set(`${tag}.top`, topName);
  return renameFaces(raw, rename);
}

function offsetRing2D(
  pts: readonly XY[],
  normals: readonly (readonly [number, number])[],
  shift: number,
  linTol: number,
): XY[] | undefined {
  if (shift === 0) return pts.map(p => [p[0], p[1]]);
  const n = pts.length;
  const out: XY[] = [];
  for (let i = 0; i < n; i++) {
    const prev = (i - 1 + n) % n;
    const np = normals[prev], nc = normals[i];
    const pp = pts[prev], pc = pts[i];
    const rp = np[0] * pp[0] + np[1] * pp[1] + shift;
    const rc = nc[0] * pc[0] + nc[1] * pc[1] + shift;
    const det = np[0] * nc[1] - np[1] * nc[0];
    if (Math.abs(det) <= 1e-10) {
      if (np[0] * nc[0] + np[1] * nc[1] < 1 - 1e-9) return undefined;
      out.push([pc[0] + nc[0] * shift, pc[1] + nc[1] * shift]);
    } else {
      const x = (rp * nc[1] - rc * np[1]) / det;
      const y = (np[0] * rc - nc[0] * rp) / det;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
      out.push([x, y]);
    }
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ox = pts[j][0] - pts[i][0], oy = pts[j][1] - pts[i][1];
    const nx = out[j][0] - out[i][0], ny = out[j][1] - out[i][1];
    if (!(Math.hypot(nx, ny) > linTol) || nx * ox + ny * oy <= 0) return undefined;
  }
  return out;
}

function renameFaces(brep: Brep, map: ReadonlyMap<string, string>): Brep {
  if (map.size === 0) return brep;
  return {
    ...brep,
    faces: brep.faces.map(f => (f.name && map.has(f.name) ? { ...f, name: map.get(f.name)! } : f)),
  };
}

function buildRing(comp: readonly WallQuad[], tol: number): WallRing | undefined {
  const n = comp.length;
  if (n < 3) return undefined;
  const near = (p: XY, q: XY) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= tol;
  const byVertex = comp.map(() => [] as number[]);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a0 = comp[i].pA, a1 = comp[i].pB, b0 = comp[j].pA, b1 = comp[j].pB;
      if (near(a0, b0) || near(a0, b1) || near(a1, b0) || near(a1, b1)) {
        byVertex[i].push(j);
        byVertex[j].push(i);
      }
    }
  }
  if (byVertex.some(list => list.length !== 2)) return undefined;

  const order: WallQuad[] = [];
  const pts: XY[] = [];
  const visited = new Set<number>();
  let curIdx = 0;
  const firstNbr = comp[byVertex[0][0]];
  const flip0 = !(near(comp[0].pB, firstNbr.pA) || near(comp[0].pB, firstNbr.pB));
  let curStart: XY = flip0 ? comp[0].pB : comp[0].pA;
  let curEnd: XY = flip0 ? comp[0].pA : comp[0].pB;

  for (let step = 0; step < n; step++) {
    visited.add(curIdx);
    order.push(comp[curIdx]);
    pts.push([curStart[0], curStart[1]]);
    if (step === n - 1) {
      if (!near(curEnd, pts[0])) return undefined;
      break;
    }
    const nextIdx = byVertex[curIdx].find(j => !visited.has(j));
    if (nextIdx === undefined) return undefined;
    const nq = comp[nextIdx];
    if (near(curEnd, nq.pA)) {
      curStart = nq.pA;
      curEnd = nq.pB;
    } else if (near(curEnd, nq.pB)) {
      curStart = nq.pB;
      curEnd = nq.pA;
    } else {
      return undefined;
    }
    curIdx = nextIdx;
  }

  const area = signedArea2D(pts);
  if (!(Math.abs(area) > tol * tol)) return undefined;
  let normals = order.map(q => q.normal2);
  let names = order.map(q => q.name);
  if (area < 0) {
    // Reverse loop to CCW while keeping edge i paired with (pts[i] -> pts[i+1]).
    pts.reverse();
    pts.unshift(pts.pop()!);
    normals = order.map(q => q.normal2).reverse();
    names = order.map(q => q.name).reverse();
  }
  return { pts, normals, names, zBot: comp[0].zBot, zTop: comp[0].zTop, absArea: Math.abs(area) };
}

/**
 * Draft all vertical walls of an open-top (or through-open) planar-walled shelled prism
 * in local +Z pull space using exact frustum subtraction (`outer - inner_i`).
 * Returns `undefined` when the target is not a clean multi-ring planar open shell.
 */
export function draftOpenShelledPrism(
  brep: Brep,
  resolvedFaces: readonly BrepFace[],
  zN: number,
  angleRad: number,
  id: string,
): Brep | undefined {
  if (!(angleRad > 0) || !isSingleClosedSolid(brep) || resolvedFaces.length < 6) return undefined;
  const vMap = indexFieldById(brep.vertices, 'point');
  const { edges: eMap, loops: lMap, coedges: cMap } = brepMaps(brep);
  const extent = geometryScaleMM(brep.vertices.map(v => v.point));
  const roundoff = 64 * Number.EPSILON * Math.max(1, extent);
  const linTol = linearToleranceMM(extent);
  let zMin = Infinity, zMax = -Infinity;
  for (const v of brep.vertices) {
    const z = v.point[2];
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
  }
  if (!(zMax - zMin > linTol) || zN < zMin - 1e-6) return undefined;

  const selectedIds = new Set(resolvedFaces.map(f => f.id));
  if (selectedIds.size !== resolvedFaces.length) return undefined;

  // Every unselected face must be horizontal (never silently drop undrafted walls/bosses/pockets).
  let bottomFaceName: string | undefined;
  let topFaceName: string | undefined;
  const floorFaces: { z: number; name: string }[] = [];
  for (const face of brep.faces) {
    if (selectedIds.has(face.id)) continue;
    const ch = affineChart(face.surface, face.sense);
    if (!ch || Math.abs(ch.normal[2]) < 1 - 1e-6) return undefined;
    const fz = ch.origin[2];
    if (face.name) {
      if (Math.abs(fz - zMin) <= roundoff && ch.normal[2] < 0) bottomFaceName = face.name;
      else if (Math.abs(fz - zMax) <= roundoff && ch.normal[2] > 0) topFaceName = face.name;
      else if (ch.normal[2] > 0) floorFaces.push({ z: fz, name: face.name });
    }
  }

  // Classify each selected vertical quad wall and track vertical rail edge adjacency.
  const quads: WallQuad[] = [];
  const railOwners = new Map<string, number[]>();
  for (const face of resolvedFaces) {
    if (face.loops.length !== 1) return undefined;
    const lp = lMap.get(face.loops[0]);
    if (!lp || lp.coedges.length !== 4) return undefined;
    const ch = affineChart(face.surface, face.sense);
    if (!ch || Math.abs(ch.normal[2]) > 1e-9) return undefined;
    const nPerp = unit(reject3(ch.normal, [0, 0, 1]));
    if (!(len(nPerp) > 1 - 1e-6)) return undefined;

    const zs: number[] = [];
    const rails: string[] = [];
    for (const cid of lp.coedges) {
      const c = cMap.get(cid)!, e = eMap.get(c.edge)!;
      if (!isLineCurve(e.curve)) return undefined;
      const a = vMap.get(coedgeStartVertex(c, e))!;
      const b = vMap.get(coedgeEndVertex(c, e))!;
      zs.push(a[2]);
      if (Math.abs(a[2] - b[2]) > roundoff) {
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) > roundoff) return undefined;
        rails.push(e.id);
      }
    }
    if (rails.length !== 2) return undefined;
    const zBot = Math.min(...zs), zTop = Math.max(...zs);
    if (!(zTop - zBot > linTol) || Math.abs(zTop - zMax) > roundoff) return undefined;
    // Re-read the exact bottom edge endpoints at zBot.
    let pA: XY | undefined;
    let pB: XY | undefined;
    for (const cid of lp.coedges) {
      const c = cMap.get(cid)!, e = eMap.get(c.edge)!;
      const a = vMap.get(e.vertices[0])!, b = vMap.get(e.vertices[1])!;
      if (Math.abs(a[2] - zBot) <= roundoff && Math.abs(b[2] - zBot) <= roundoff) {
        pA = [a[0], a[1]];
        pB = [b[0], b[1]];
        break;
      }
    }
    if (!pA || !pB) return undefined;
    const qIdx = quads.length;
    quads.push({ face, name: face.name ?? face.id, normal2: [nPerp[0], nPerp[1]], zBot, zTop, pA, pB });
    for (const eid of rails) {
      const list = railOwners.get(eid) ?? [];
      list.push(qIdx);
      railOwners.set(eid, list);
    }
  }

  for (const owners of railOwners.values()) {
    if (owners.length !== 2) return undefined;
  }

  // Partition quads into connected wall rings along shared vertical rail edges.
  const adj = quads.map(() => [] as number[]);
  for (const [a, b] of railOwners.values()) {
    adj[a].push(b);
    adj[b].push(a);
  }
  const seen = new Set<number>();
  const rings: WallRing[] = [];
  for (let i = 0; i < quads.length; i++) {
    if (seen.has(i)) continue;
    const stack = [i];
    const comp: WallQuad[] = [];
    seen.add(i);
    while (stack.length > 0) {
      const u = stack.pop()!;
      comp.push(quads[u]);
      for (const v of adj[u]) {
        if (!seen.has(v)) {
          seen.add(v);
          stack.push(v);
        }
      }
    }
    const zBot0 = comp[0].zBot;
    if (comp.some(q => Math.abs(q.zBot - zBot0) > roundoff)) return undefined;
    const ring = buildRing(comp, Math.max(1e-5, roundoff));
    if (!ring) return undefined;
    rings.push(ring);
  }
  if (rings.length < 2) return undefined;

  rings.sort((a, b) => b.absArea - a.absArea);
  const outer = rings[0];
  const inners = rings.slice(1);
  if (Math.abs(outer.zBot - zMin) > roundoff || zN > outer.zBot + 1e-6) return undefined;

  // Verify every inner ring sits strictly inside outer and its wall normals point into the cavity.
  for (const inner of inners) {
    if (inner.zBot < outer.zBot - roundoff || inner.zBot >= outer.zTop - linTol) return undefined;
    if (!pointInPolygon2D(inner.pts[0], outer.pts) || !normalPointsInside(inner, linTol)) return undefined;
  }

  // Verify outer wall normals point outward (opposite of inner cavity rings).
  if (normalPointsInside(outer, linTol)) return undefined;

  const slope = Math.tan(angleRad);
  const angleDeg = (angleRad * 180) / Math.PI;
  if (!(angleDeg < 89)) return undefined;

  let cur: Brep | undefined;
  try {
    cur = buildDraftedRing(outer, outer.zBot, outer.zTop, zN, slope, angleDeg, `${id}.out`, `${id}_out`, linTol, bottomFaceName, topFaceName);
    if (!cur) return undefined;
    for (let ci = 0; ci < inners.length; ci++) {
      const inner = inners[ci];
      const isBlind = inner.zBot > outer.zBot + linTol;
      const zStart = isBlind ? inner.zBot : outer.zBot - 1;
      const matchedFloor = isBlind ? floorFaces.find(ff => Math.abs(ff.z - inner.zBot) <= roundoff) : undefined;
      const innerBrep = buildDraftedRing(inner, zStart, outer.zTop + 1, zN, slope, -angleDeg, `${id}.in${ci}`, `${id}_in${ci}`, linTol, matchedFloor?.name);
      if (!innerBrep) return undefined;
      cur = booleanAnalytic(cur, innerBrep, 'difference', { id });
    }
  } catch {
    return undefined;
  }

  if (cur.bodies.length !== 1 || cur.shells.length !== 1) return undefined;
  const report = checkBrepStrict(cur);
  if (!report.valid) return undefined;
  return cur;
}
