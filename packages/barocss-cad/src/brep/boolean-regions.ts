// Face classification, ray-casting, piece merging/joining, and cylinder seam splitting.
import type { Brep } from './brep-core.js';
import { tessellateBrep } from './brep-tessellate.js';
import { locateInRegion, type CurveRegion2, segAt as segAtAny, type XY, regionBox, regionInteriorPoint, type CurveSegment2, regionRings, segDistance, segReverse, booleanCurveRegions, curveFaceRegions, regionArea } from './curved-arrangement.js';
import type { BooleanTolerances } from '../numeric-policy.js';
import { scale, sub, unit, cross, dot, len, addScaled, subScaled, dist2, neg, unitCross, lenSq, lineSeg2 } from '../core/vec3.js';
import { Bvh3, Bvh2 } from '../core/bvh.js';
import { type P3, to2, type GFace, to3, normalOut, type Nurbs, type Cylinder, TWO_PI } from './analytic-surface.js';
import { facesOf, offSurface, buildFaceBvh, DegenerateRays, type Where, _abP1, _abP0, _abP2, type FrozenFaceMeta, type Piece, type SourcedCut, type BooleanFaceSourceTrace, curve2, curve3Of, sourcesOfCluster, sourcesOfPiece, frozenFaceCache, type FrozenFace } from './boolean-geometry.js';
import { cachedBrepEntityMaps, isCertifiedBooleanBrep } from './brep-types-internal.js';
import { indexFieldById, incMapCount } from '../core/kernel-ssot-utils.js';

/**
 * Whether a result's boundary touches itself at x (normal n of a surface there): the points a step either side along n
 * both outside it, or both inside one body of it.
 */
export function selfTouch(result: Brep, x: P3, n: P3, tols: BooleanTolerances): boolean {
  const tol = tols.baseTol, faces = facesOf(result, 0, tol), body = indexFieldById(result.shells, 'body'), step = tols.broadPhasePadTol;
  // An input touch point eliminated by the Boolean (strictly inside or strictly outside the result,
  // e.g. a hollow pipe inner bore engulfed by a solid sweep in union, or a tangent rim removed by
  // difference) is not on the result's boundary and cannot be a boundary self-touch (#3878).
  const touchTol = tols.marchEndSnapTol;
  const onResultBoundary = faces.some(f => {
    if (x[0] < f.min[0] - touchTol || x[0] > f.max[0] + touchTol
      || x[1] < f.min[1] - touchTol || x[1] > f.max[1] + touchTol
      || x[2] < f.min[2] - touchTol || x[2] > f.max[2] + touchTol) return false;
    if (offSurface(f, x, touchTol) > touchTol) return false;
    return locateInRegion(to2(f, x), f.region, touchTol) !== 'out';
  });
  if (!onResultBoundary) return false;
  const of = result.faces.map(f => body.get(f.shell)), bodies = [...new Set(of)];
  const bodyEntries = bodies.map(bd => { const fs = faces.filter((_, k) => of[k] === bd); return { bd, fs, bvh: buildFaceBvh(fs) }; });
  const touchAt = (x: P3, shifted = false): boolean | null => {
    let boundaryProbe: DegenerateRays | undefined;
    const sideIn = (p: P3) => bodyEntries.filter(e => {
      try { return classify(p, null, e.fs, tols, e.bvh) === 'in'; }
      catch (error) {
        if (!(error instanceof DegenerateRays) || bodies.length !== 2 || boundaryProbe) throw error;
        // At a clipped tangent tip the normal probe may lie inside one planar face
        // (20261024:27). Its body owns the boundary. Require clearance from every
        // other support and a strict interior witness in the other body opposite it.
        const near = e.fs.filter(f => offSurface(f, p, tols.curveSnapTol) <= tols.curveSnapTol);
        if (near.length !== 1 || near[0].surf.kind !== 'plane'
          || locateInRegion(to2(near[0], p), near[0].region, tols.curveSnapTol) !== 'in') throw error;
        boundaryProbe = error;
        return true;
      }
    }).map(e => e.bd);
    const a = sideIn(addScaled(x, n, step)), b = sideIn(subScaled(x, n, step));
    if (boundaryProbe && !(a.length === 1 && b.length === 1 && a[0] !== b[0])) throw boundaryProbe;
    // (A shifted point with nothing either side may have left the boundary: it decides nothing.)
    if (shifted && !a.length && !b.length) return null;
    return (!a.length && !b.length) || a.some(bd => b.includes(bd));
  };
  try { return touchAt(x) === true; }
  catch (error) {
    if (!(error instanceof DegenerateRays)) throw error;
    // (A touch on another face's edge — a tangent graze within tolerance crossing a rim, #30866 — sends a probe along
    // that face's wall, on its boundary, where every ray is degenerate. The touch runs on along the surface: it is
    // judged a quarter step along it instead, by the first of four directions there whose probes are clear and find a
    // body on at least one side.)
    const e1 = unitCross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]), e2 = cross(n, e1);
    for (const d of [e1, neg(e1), e2, neg(e2)]) {
      try { const got = touchAt(addScaled(x, d, step / 4), true); if (got !== null) return got; }
      catch (retry) { if (!(retry instanceof DegenerateRays)) throw retry; }
    }
    throw error;
  }
}
/** Mesh edges (by position) not used exactly twice within one body's triangles, at 8 segments a quarter: how many. */
export function openByBody(brep: Brep): number {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 }), P = mesh.positions, shellBody = indexFieldById(brep.shells, 'body'), faceBody = new Map(brep.faces.map(f => [f.id, shellBody.get(f.shell)])), uses = new Map<string, number>();
  for (const f of mesh.faces) for (let t = f.indexOffset; t < f.indexOffset + f.indexCount; t += 3) for (let k = 0; k < 3; k++) {
    const i = mesh.indices[t + k], j = mesh.indices[t + (k + 1) % 3], a = `${P[3 * i]},${P[3 * i + 1]},${P[3 * i + 2]}`, b = `${P[3 * j]},${P[3 * j + 1]},${P[3 * j + 2]}`, key = `${faceBody.get(f.faceId)}|${a < b ? a + '|' + b : b + '|' + a}`;
    incMapCount(uses, key);
  }
  let open = 0; for (const u of uses.values()) if (u !== 2) open++;
  return open;
}
/** A piece's class at points of a 6 × 6 grid over its domain box that lie in it: the first in or out, or null. */
export function clearWhere(f: GFace, region: CurveRegion2, faces: readonly GFace[], tols: BooleanTolerances, bvh: Bvh3): Where | null {
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const ring of [region.outer, ...region.holes]) for (const g of ring) for (let i = 0; i <= 8; i++) { const q = segAtAny(g, i / 8); u0 = Math.min(u0, q[0]); u1 = Math.max(u1, q[0]); v0 = Math.min(v0, q[1]); v1 = Math.max(v1, q[1]); }
  for (let i = 1; i <= 6; i++) for (let j = 1; j <= 6; j++) {
    const q: XY = [u0 + (u1 - u0) * (i - 0.5) / 6, v0 + (v1 - v0) * (j - 0.5) / 6];
    if (locateInRegion(q, region, tols.curveSnapTol) !== 'in') continue;
    const x = to3(f, q);
    let w: Where;
    try { w = classify(x, normalOut(f, x), faces, tols, bvh); }
    catch (e) { if (e instanceof DegenerateRays) continue; throw e; }
    if (w === 'in' || w === 'out') return w;
  }
  return null;
}
/** Whether a domain point lies outside a region's box by more than `pad`. */
const outsideRegionBox = (region: CurveRegion2, q: XY, pad: number) => { const b = regionBox(region); return q[0] < b[0] - pad || q[0] > b[2] + pad || q[1] < b[1] - pad || q[1] > b[3] + pad; };
const RAYS: P3[] = [[0.5377, 0.3138, 0.7832], [-0.2961, 0.8573, 0.4213], [0.6993, -0.5126, 0.4982], [-0.4436, -0.3714, 0.8155], [0.1172, 0.9563, -0.2677], [0.8811, 0.2219, -0.4175]].map(v => unit(v as P3));
const classifyHits: number[] = [];
export function classify(x: P3, normal: P3 | null, faces: readonly GFace[], tols: BooleanTolerances, bvh?: Bvh3): Where {
  const index = bvh ?? buildFaceBvh(faces);
  const { curveSnapTol, vertexMergeTol } = tols;
  if (normal) {
    classifyHits.length = 0;
    index.queryPoint(x[0], x[1], x[2], curveSnapTol, classifyHits);
    if (classifyHits.length > 1) classifyHits.sort((a, b) => a - b);
    for (let hi = 0; hi < classifyHits.length; hi++) {
      const g = faces[classifyHits[hi]];
      if (g.surf.kind === 'nurbs') void g.region;
      const dist = offSurface(g, x, curveSnapTol);
      if (dist > curveSnapTol || locateInRegion(to2(g, x), g.region, curveSnapTol) === 'out') continue;
      return dot(normal, normalOut(g, x)) > 0 ? 'same' : 'opposite';
    }
  }
  // (Two rays that agree decide; where they disagree — a ray passing a hair beside a patch it nearly touches, a tool
  // tangent to a cone along a circle, its grid's triangles missing the graze — the majority of all of them, R10.B, D99.)
  const votes: Where[] = [];
  for (const dir of RAYS) {
    let count = 0, bad = false;
    classifyHits.length = 0;
    index.queryRay(x[0], x[1], x[2], dir[0], dir[1], dir[2], vertexMergeTol, classifyHits);
    for (let hi = 0; hi < classifyHits.length; hi++) {
      const g = faces[classifyHits[hi]];
      const s = g.surf, hits: number[] = [];
      let hitQs: XY[] | null = null;
      if (s.kind === 'plane') {
        const den = dot(s.n, dir); if (Math.abs(den) < 1e-9) { if (Math.abs(dot(s.n, sub(x, s.o))) <= curveSnapTol && locateInRegion(to2(g, x), g.region, curveSnapTol) !== 'out') bad = true; continue; }
        hits.push(dot(s.n, sub(s.o, x)) / den);
      } else if (s.kind === 'nurbs') {
        const r = rayHits(s, g.region, x, dir, tols); if (r === null) { bad = true; break; }
        hitQs = [];
        for (let ri = 0; ri < r.length; ri++) { hits.push(r[ri].t); hitQs.push(r[ri].q); }
      } else {
        const w = sub(x, s.c), wp = subScaled(w, s.a, dot(w, s.a)), dp = subScaled(dir, s.a, dot(dir, s.a));
        const A = lenSq(dp), B = 2 * dot(wp, dp), C = lenSq(wp) - s.r * s.r;
        if (A < 1e-12) { if (Math.abs(C) <= curveSnapTol * s.r) bad = true; continue; }
        const disc = B * B - 4 * A * C; if (disc < 0) continue;
        if (disc < 1e-12 * B * B + 1e-18) { bad = true; continue; }
        hits.push((-B - Math.sqrt(disc)) / (2 * A), (-B + Math.sqrt(disc)) / (2 * A));
      }
      for (let ki = 0; ki < hits.length; ki++) {
        const t = hits[ki];
        if (t < -curveSnapTol) continue;
        // Reuse the Newton-converged (u, v) on NURBS hits instead of re-projecting from 3D via nurbsParam.
        // (A hit outside the face's region box, by more than vertexMergeTol, is out of the region as locateInRegion reads it.)
        const q = hitQs ? hitQs[ki] : to2(g, addScaled(x, dir, t)), where = outsideRegionBox(g.region, q, vertexMergeTol) ? 'out' : locateInRegion(q, g.region, curveSnapTol);
        // A hit at the origin only matters inside the face (outside it, the ray just starts on its plane).
        if (t <= curveSnapTol) { if (where !== 'out') bad = true; continue; }
        if (where === 'boundary') bad = true; else if (where === 'in') count++;
      }
      if (bad) break;
    }
    if (bad) continue;
    votes.push(count % 2 ? 'in' : 'out');
    if (votes.length === 2 && votes[0] === votes[1]) return votes[0];
  }
  if (votes.length) { const ins = votes.filter(w => w === 'in').length; return 2 * ins > votes.length ? 'in' : 2 * ins < votes.length ? 'out' : votes[0]; }
  throw new DegenerateRays();
}

const _abD1 = new Float64Array(9);
// 6x6 macro-cell AABBs (each covering 4x4 grid quads of the 24x24 NURBS grid, padded by 12% of cell span for the
// u,v in [-0.1, 1.1] Möller–Trumbore triangle tolerance), cached lazily per grid array.
const gridMacroBoxes = new WeakMap<object, Float64Array>();
function macroBoxesOf(grid: readonly { readonly x: P3 }[]): Float64Array {
  let boxes = gridMacroBoxes.get(grid);
  if (boxes) return boxes;
  boxes = new Float64Array(36 * 6);
  for (let bi = 0; bi < 6; bi++) {
    const i0 = bi * 4, i1 = i0 + 4;
    for (let bj = 0; bj < 6; bj++) {
      const j0 = bj * 4, j1 = j0 + 4;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = i0; i <= i1; i++) {
        const row = i * 25;
        for (let j = j0; j <= j1; j++) {
          const p = grid[row + j].x;
          if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
          if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
          if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
        }
      }
      const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
      const pad = 0.12 * span + 1e-9;
      const o = (bi * 6 + bj) * 6;
      boxes[o] = minX - pad; boxes[o + 1] = minY - pad; boxes[o + 2] = minZ - pad;
      boxes[o + 3] = maxX + pad; boxes[o + 4] = maxY + pad; boxes[o + 5] = maxZ + pad;
    }
  }
  gridMacroBoxes.set(grid, boxes);
  return boxes;
}

/**
 * Ray parameters where x + t·dir meets a NURBS patch: candidate triangles of its grid, each refined by
 * Newton on (u, v, t). Null when a hit grazes the surface (degenerate ray).
 */
function rayHits(s: Nurbs, region: CurveRegion2, x: P3, dir: P3, tols: BooleanTolerances): { t: number; q: XY }[] | null {
  const { curveSnapTol, vertexMergeTol, solveTol } = tols;
  // (The patch lies in its control points' box: a ray that misses the box, widened, meets nothing.)
  if (rayMissesBox(s.hullMin, s.hullMax, x, dir, curveSnapTol)) return [];
  const solveTolerance = solveTol;
  const atExcludedPole = (p0: number, p1: number, p2: number, f0: number, f1: number, f2: number, u: number, v: number) => {
    if (!s.poles.length || !(Math.hypot(f0, f1, f2) < solveTolerance)) return false;
    const bounds = regionBox(region);
    for (let pi = 0; pi < s.poles.length; pi++) {
      const pole = s.poles[pi];
      // The varying coordinate is undefined at a pole. Its fixed coordinate must exclude the whole collapsed side.
      const axis = pole.along === 0 ? 1 : 0;
      const fixed = axis === 1 ? v * s.kv : u * s.ku;
      if ((pole.at < bounds[axis] - vertexMergeTol || pole.at > bounds[axis + 2] + vertexMergeTol)
        && Math.abs(fixed - pole.at) <= solveTolerance
        && Math.hypot(p0 - pole.point[0], p1 - pole.point[1], p2 - pole.point[2]) <= solveTolerance) return true;
    }
    return false;
  };
  const atSkippedPole = (p0: number, p1: number, p2: number) => {
    if (!s.poles.length) return false;
    for (let pi = 0; pi < s.poles.length; pi++) {
      const pole = s.poles[pi];
      if (Math.hypot(p0 - pole.point[0], p1 - pole.point[1], p2 - pole.point[2]) > solveTolerance) continue;
      // If the ray misses this pole (or only approaches it strictly behind the origin), the vanishing Jacobian
      // is a collapsed-pole chart artifact from clamping a neighbouring pole triangle, not a forward graze.
      const rx = pole.point[0] - x0, ry = pole.point[1] - x1, rz = pole.point[2] - x2;
      const tPole = rx * dx + ry * dy + rz * dz;
      const px = rx - tPole * dx, py = ry - tPole * dy, pz = rz - tPole * dz;
      if (tPole < -curveSnapTol || px * px + py * py + pz * pz > curveSnapTol * curveSnapTol) return true;
    }
    return false;
  };
  const grid = s.grid, boxes = macroBoxesOf(grid), out: { t: number; q: XY }[] = [];
  const x0 = x[0], x1 = x[1], x2 = x[2];
  const dx = dir[0], dy = dir[1], dz = dir[2];
  const hasDx = Math.abs(dx) >= 1e-300, hasDy = Math.abs(dy) >= 1e-300, hasDz = Math.abs(dz) >= 1e-300;
  const invDx = hasDx ? 1 / dx : 0, invDy = hasDy ? 1 / dy : 0, invDz = hasDz ? 1 / dz : 0;
  const uMin = s.U[0], uMax = s.U[1], vMin = s.V[0], vMax = s.V[1];
  const dU = 1e-7 * (uMax - uMin), dV = 1e-7 * (vMax - vMin);
  // High-aspect-ratio curved patches (e.g. narrow chamfers/fillets on large cylinders) bow away from their
  // flat 24x24 grid boundary chords by sagitta ~ 0.016 * longSpan, which can exceed 0.1 of a short-axis cell (#5997).
  const lu = Math.abs(s.ku) * (uMax - uMin), lv = s.kv * (vMax - vMin);
  const bPadU = Math.min(6, Math.max(0.1, 0.05 * lv / (lu || 1)));
  const bPadV = Math.min(6, Math.max(0.1, 0.05 * lu / (lv || 1)));
  const evInto = s.evInto;
  let d1Into: Nurbs['d1Into'] | null = null;

  const refineTri = (
    a: { readonly p: readonly [number, number]; readonly x: P3 },
    b: { readonly p: readonly [number, number]; readonly x: P3 },
    c: { readonly p: readonly [number, number]; readonly x: P3 },
    pU: number,
    pV: number,
    isT2: boolean,
  ): boolean => {
    const ax = a.x[0], ay = a.x[1], az = a.x[2];
    const e1x = b.x[0] - ax, e1y = b.x[1] - ay, e1z = b.x[2] - az;
    const e2x = c.x[0] - ax, e2y = c.x[1] - ay, e2z = c.x[2] - az;
    const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
    const detA = e1x * hx + e1y * hy + e1z * hz;
    if (Math.abs(detA) < 1e-300) return true;
    const invA = 1 / detA;
    const q0x = x0 - ax, q0y = x1 - ay, q0z = x2 - az;
    const u = invA * (q0x * hx + q0y * hy + q0z * hz);
    const stdPad = pU === 0.1 && pV === 0.1;
    if (stdPad && u < -0.1) return true;
    const q1x = q0y * e1z - q0z * e1y, q1y = q0z * e1x - q0x * e1z, q1z = q0x * e1y - q0y * e1x;
    const v = invA * (dx * q1x + dy * q1y + dz * q1z);
    if (stdPad) {
      if (v < -0.1 || u + v > 1.1) return true;
    } else if (isT2) {
      const dv = u + v;
      if (u < -pU || u > 1.1 || dv < -0.1 || dv > 1 + pV) return true;
    } else {
      const du = u + v;
      if (du < -0.1 || du > 1 + pU || v < -pV || v > 1.1) return true;
    }

    let pu = a.p[0] + (b.p[0] - a.p[0]) * u + (c.p[0] - a.p[0]) * v;
    let pv = a.p[1] + (b.p[1] - a.p[1]) * u + (c.p[1] - a.p[1]) * v;
    let t = invA * (e2x * q1x + e2y * q1y + e2z * q1z);
    pu = Math.min(uMax, Math.max(uMin, pu));
    pv = Math.min(vMax, Math.max(vMin, pv));
    let ok = false;
    if (d1Into === null) d1Into = s.d1Into;
    for (let it = 0; it < 30; it++) {
      let p0: number, p1: number, p2: number;
      let su0: number, su1: number, su2: number, sv0: number, sv1: number, sv2: number;
      if (d1Into && d1Into(pu, pv, _abD1)) {
        p0 = _abD1[0]; p1 = _abD1[1]; p2 = _abD1[2];
        su0 = _abD1[3]; su1 = _abD1[4]; su2 = _abD1[5];
        sv0 = _abD1[6]; sv1 = _abD1[7]; sv2 = _abD1[8];
      } else {
        const ia = pu + dU <= uMax ? pu + dU : pu - dU;
        const ib = pv + dV <= vMax ? pv + dV : pv - dV;
        const invDu = 1 / (ia - pu), invDv = 1 / (ib - pv);
        if (evInto) {
          evInto(ia, pv, _abP1); evInto(pu, pv, _abP0); evInto(pu, ib, _abP2);
          p0 = _abP0[0]; p1 = _abP0[1]; p2 = _abP0[2];
          su0 = (_abP1[0] - p0) * invDu; su1 = (_abP1[1] - p1) * invDu; su2 = (_abP1[2] - p2) * invDu;
          sv0 = (_abP2[0] - p0) * invDv; sv1 = (_abP2[1] - p1) * invDv; sv2 = (_abP2[2] - p2) * invDv;
        } else {
          const P = s.ev(pu, pv), Pu = s.ev(ia, pv), Pv = s.ev(pu, ib);
          p0 = P[0]; p1 = P[1]; p2 = P[2];
          su0 = (Pu[0] - p0) * invDu; su1 = (Pu[1] - p1) * invDu; su2 = (Pu[2] - p2) * invDu;
          sv0 = (Pv[0] - p0) * invDv; sv1 = (Pv[1] - p1) * invDv; sv2 = (Pv[2] - p2) * invDv;
        }
      }
      const f0 = p0 - (x0 + dx * t), f1 = p1 - (x1 + dy * t), f2 = p2 - (x2 + dz * t);
      const m02 = -dx, m12 = -dy, m22 = -dz;
      const c00 = sv1 * m22 - m12 * sv2;
      const c10 = m02 * sv2 - sv0 * m22;
      const c20 = sv0 * m12 - m02 * sv1;
      const det = su0 * c00 + su1 * c10 + su2 * c20;
      if (det === 0 || Math.abs(det) < 1e-12 * Math.hypot(su0, su1, su2) * Math.hypot(sv0, sv1, sv2)) {
        if (atExcludedPole(p0, p1, p2, f0, f1, f2, pu, pv) || atSkippedPole(p0, p1, p2)) break;
        return false; // grazing
      }
      const invDet = 1 / det;
      const c01 = m12 * su2 - su1 * m22;
      const c11 = su0 * m22 - m02 * su2;
      const c21 = m02 * su1 - su0 * m12;
      const c02 = su1 * sv2 - sv1 * su2;
      const c12 = sv0 * su2 - su0 * sv2;
      const c22 = su0 * sv1 - sv0 * su1;
      const du = (c00 * f0 + c10 * f1 + c20 * f2) * invDet;
      const dv = (c01 * f0 + c11 * f1 + c21 * f2) * invDet;
      const dt = (c02 * f0 + c12 * f1 + c22 * f2) * invDet;
      if (!Number.isFinite(du) || !Number.isFinite(dv) || !Number.isFinite(dt)) {
        if (atExcludedPole(p0, p1, p2, f0, f1, f2, pu, pv) || atSkippedPole(p0, p1, p2)) break;
        return false;
      }
      const npu = Math.min(uMax, Math.max(uMin, pu - du));
      const npv = Math.min(vMax, Math.max(vMin, pv - dv));
      t -= dt;
      if (Math.hypot(f0, f1, f2) < solveTolerance) { ok = true; break; }
      if (it >= 2 && (npu === uMin || npu === uMax || npv === vMin || npv === vMax) && Math.abs(npu - pu) <= 1e-12 && Math.abs(npv - pv) <= 1e-12) break;
      pu = npu;
      pv = npv;
    }
    if (!ok || pu < uMin - 1e-9 || pu > uMax + 1e-9 || pv < vMin - 1e-9 || pv > vMax + 1e-9) return true;
    for (let k = 0; k < out.length; k++) if (Math.abs(out[k].t - t) <= curveSnapTol) return true;
    out.push({ t, q: [pu * s.ku, pv * s.kv] });
    return true;
  };

  for (let bi = 0; bi < 6; bi++) {
    for (let bj = 0; bj < 6; bj++) {
      const bo = (bi * 6 + bj) * 6;
      // Full-line AABB rejection against the padded 4x4 macro-cell box (preserves negative-t grazing behavior).
      let near = -Infinity, far = Infinity;
      if (hasDx) {
        let t0 = (boxes[bo] - x0) * invDx, t1 = (boxes[bo + 3] - x0) * invDx;
        if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
        if (t0 > near) near = t0; if (t1 < far) far = t1;
        if (near > far) continue;
      } else if (x0 < boxes[bo] || x0 > boxes[bo + 3]) continue;
      if (hasDy) {
        let t0 = (boxes[bo + 1] - x1) * invDy, t1 = (boxes[bo + 4] - x1) * invDy;
        if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
        if (t0 > near) near = t0; if (t1 < far) far = t1;
        if (near > far) continue;
      } else if (x1 < boxes[bo + 1] || x1 > boxes[bo + 4]) continue;
      if (hasDz) {
        let t0 = (boxes[bo + 2] - x2) * invDz, t1 = (boxes[bo + 5] - x2) * invDz;
        if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
        if (t0 > near) near = t0; if (t1 < far) far = t1;
        if (near > far) continue;
      } else if (x2 < boxes[bo + 2] || x2 > boxes[bo + 5]) continue;

      const iEnd = bi * 4 + 4, jEnd = bj * 4 + 4;
      for (let i = bi * 4; i < iEnd; i++) {
        const row0 = i * 25, row1 = row0 + 25;
        for (let j = bj * 4; j < jEnd; j++) {
          const g00 = grid[row0 + j], g10 = grid[row1 + j], g11 = grid[row1 + j + 1], g01 = grid[row0 + j + 1];
          if (!refineTri(g00, g10, g11, i === 23 ? bPadU : 0.1, j === 0 ? bPadV : 0.1, false)) return null;
          if (!refineTri(g00, g11, g01, i === 0 ? bPadU : 0.1, j === 23 ? bPadV : 0.1, true)) return null;
        }
      }
    }
  }
  return out;
}

/** Whether the half-line x + t·dir (t ≥ −pad) misses the box [lo − pad, hi + pad]. */
function rayMissesBox(lo: P3, hi: P3, x: P3, dir: P3, pad: number): boolean {
  let near = -pad, far = Infinity;
  for (let k = 0; k < 3; k++) {
    const a = lo[k] - pad, b = hi[k] + pad;
    if (Math.abs(dir[k]) < 1e-300) { if (x[k] < a || x[k] > b) return true; continue; }
    let t0 = (a - x[k]) / dir[k], t1 = (b - x[k]) / dir[k]; if (t0 > t1) { const t = t0; t0 = t1; t1 = t; }
    if (t0 > near) near = t0; if (t1 < far) far = t1;
    if (near > far) return true;
  }
  return false;
}
/** A B-rep's faces by id (shared via `cachedBrepEntityMaps`). */
export function faceById(b: Brep): Map<string, Brep['faces'][number]> { return cachedBrepEntityMaps(b).faces; }
/** The box of a set of faces. */
export function facesBox(F: readonly GFace[]): { min: P3; max: P3 } {
  const min: P3 = [Infinity, Infinity, Infinity], max: P3 = [-Infinity, -Infinity, -Infinity];
  for (const f of F) for (let k = 0; k < 3; k++) { if (f.min[k] < min[k]) min[k] = f.min[k]; if (f.max[k] > max[k]) max[k] = f.max[k]; }
  return { min, max };
}
/** Whether two boxes lie more than `gap` apart along some axis. */
export const boxesApart = (a: { min: P3; max: P3 }, b: { min: P3; max: P3 }, gap: number) => a.max[0] + gap < b.min[0] || b.max[0] + gap < a.min[0] || a.max[1] + gap < b.min[1] || b.max[1] + gap < a.min[1] || a.max[2] + gap < b.min[2] || b.max[2] + gap < a.min[2];
class LazyFarPiece {
  readonly face: GFace;
  readonly out = 1 as const;
  where: Where = 'out';
  private _key: P3 | null;
  private readonly _meta?: FrozenFaceMeta;
  constructor(face: GFace, meta?: FrozenFaceMeta) {
    this.face = face;
    this._key = meta?.key ?? null;
    this._meta = meta;
  }
  get region(): CurveRegion2 {
    return this.face.region;
  }
  get key(): P3 {
    let k = this._key;
    if (k === null) {
      k = to3(this.face, regionInteriorPoint(this.face.region) ?? [0, 0]);
      this._key = k;
      if (this._meta && this._meta.key === undefined) this._meta.key = k;
    }
    return k;
  }
}

class LazyKeptPiece {
  readonly face: GFace;
  readonly out = 1 as const;
  private readonly _src: Piece & { where: Where };
  constructor(src: Piece & { where: Where }) {
    this.face = src.face;
    this._src = src;
  }
  get region(): CurveRegion2 {
    return this._src.region;
  }
  get key(): P3 {
    return this._src.key;
  }
}

class LazyFaceView {
  readonly solid: 0 | 1;
  readonly surf: GFace['surf'];
  readonly out: 1 | -1;
  readonly min: P3;
  readonly max: P3;
  cuts: CurveSegment2[];
  readonly id: string;
  private readonly _piece: Piece;
  constructor(p: Piece) {
    const src = p.face;
    this.solid = src.solid;
    this.surf = src.surf;
    this.out = p.out;
    this.min = src.min;
    this.max = src.max;
    this.cuts = src.cuts;
    this.id = src.id;
    this._piece = p;
  }
  get region(): CurveRegion2 {
    return this._piece.region;
  }
}

/** A far piece whose region and interior key are both read lazily (untouched frozen faces avoid building 2D curves). */
export function lazyFarPiece(face: GFace, meta?: FrozenFaceMeta): Piece & { where: Where } {
  return new LazyFarPiece(face, meta) as unknown as Piece & { where: Where };
}
/** A kept far piece preserving lazy region and key getters without eagerly materializing them. */
export function lazyKeptPiece(p: Piece & { where: Where }): Piece {
  return new LazyKeptPiece(p) as unknown as Piece;
}
/** A shell face view for BVH ray casting that keeps min/max eager and region lazy. */
export function faceViewOf(p: Piece): GFace {
  return new LazyFaceView(p) as unknown as GFace;
}

/** The part of a segment between fractions u0 and u1. */
function subSegment(g: CurveSegment2, u0: number, u1: number): CurveSegment2 {
  if (g.kind === 'line') return { ...g, a: segAtAny(g, u0), b: segAtAny(g, u1) };
  if (g.kind === 'arc') return { ...g, t0: g.t0 + g.sweep * u0, sweep: g.sweep * (u1 - u0) };
  return { ...g, t0: g.t0 + (g.t1 - g.t0) * u0, t1: g.t0 + (g.t1 - g.t0) * u1 };
}
/**
 * A cut without its runs along the face's boundary (an isocline along a face's flat edge, where n·d = 0, before it turns in):
 * 256 samples, a run on the boundary (within curveSnapTol) longer than marchTol left out, its ends found by bisection to
 * boundaryBisectTol so the pieces left still end on the boundary. A cut wholly on it is left out.
 */
export function offBoundary(f: GFace, c: SourcedCut, tols: BooleanTolerances): SourcedCut[] {
  const rings = regionRings(f.region), g = c.seg, N = 256;
  const { curveSnapTol, boundaryBisectTol, marchTol } = tols;
  const d = (u: number) => { const p = segAtAny(g, u); let m = Infinity; for (const ring of rings) for (const h of ring) m = Math.min(m, segDistance(h, p)); return m; };
  const on = Array.from({ length: N + 1 }, (_, k) => d(k / N) <= curveSnapTol);
  if (!on.some(x => x)) return [c];
  if (on.every(x => x)) return [];
  // Runs on the boundary, by sample index.
  const runs: [number, number][] = [];
  for (let k = 0; k <= N; k++) if (on[k] && (k === 0 || !on[k - 1])) { let e = k; while (e < N && on[e + 1]) e++; runs.push([k, e]); }
  const edge = (a: number, b: number) => { let lo = a, hi = b; for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (d(m) <= boundaryBisectTol) lo = m; else hi = m; } return lo; };
  const cuts: [number, number][] = [];
  let from = 0;
  for (const [a, b] of runs) {
    const u0 = a === 0 ? 0 : edge(a / N, (a - 1) / N), u1 = b === N ? 1 : edge(b / N, (b + 1) / N);
    if (len(sub(to3(f, segAtAny(g, u1)), to3(f, segAtAny(g, u0)))) <= marchTol) continue;
    if (u0 > from) cuts.push([from, u0]);
    from = u1;
  }
  if (from < 1) cuts.push([from, 1]);
  return cuts.filter(([a, b]) => len(sub(to3(f, segAtAny(g, b)), to3(f, segAtAny(g, a)))) > curveSnapTol || len(sub(to3(f, segAtAny(g, (a + b) / 2)), to3(f, segAtAny(g, a)))) > curveSnapTol)
    .map(([a, b]) => ({ source: c.source, seg: a === 0 && b === 1 ? g : subSegment(g, a, b) }));
}

// ---- merging ----------------------------------------------------------------------------------------
/**
 * Pieces on one plane, or one cylinder, facing the same way become one face: their regions are joined
 * in a common domain (the first piece's; for a cylinder, centred so its seam falls in a gap between
 * the pieces). Only pieces that meet are joined (their domain boxes, padded by 10 tolerances, meeting directly or
 * through others): each joined face keeps the name of the first piece in it, and a piece apart from the rest keeps its
 * own — the top faces of a row of bosses, one plane, stay each boss's own (they were all renamed after the first piece
 * at every Boolean, and a union of all of them was made each time). A full turn of pieces stays as it is.
 */
/**
 * A domain box [x0, y0, x1, y1] of rings, padded by `pad`: a line's ends; an arc's ends and the extremes of its circle it
 * passes; a general curve's samples (eighths) padded by its longest chord.
 */
function ringsBox(rings: readonly (readonly CurveSegment2[])[], pad: number): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const take = (q: readonly number[], r: number) => { if (q[0] - r < x0) x0 = q[0] - r; if (q[0] + r > x1) x1 = q[0] + r; if (q[1] - r < y0) y0 = q[1] - r; if (q[1] + r > y1) y1 = q[1] + r; };
  for (const ring of rings) for (const g of ring) {
    if (g.kind === 'line') { take(g.a, 0); take(g.b, 0); continue; }
    if (g.kind === 'arc') {
      take(segAtAny(g, 0), 0); take(segAtAny(g, 1), 0);
      const lo = Math.min(g.t0, g.t0 + g.sweep), hi = Math.max(g.t0, g.t0 + g.sweep);
      for (let k = Math.ceil(lo / (Math.PI / 2)); k * (Math.PI / 2) <= hi; k++) take([g.c[0] + g.r * Math.cos(k * Math.PI / 2), g.c[1] + g.r * Math.sin(k * Math.PI / 2)], 0);
      continue;
    }
    let prev: XY | null = null, chord = 0; const qs: XY[] = [];
    for (let i = 0; i <= 8; i++) { const q = segAtAny(g, i / 8); qs.push(q); if (prev) chord = Math.max(chord, dist2(q, prev)); prev = q; }
    for (const q of qs) take(q, chord);
  }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}
/** Whether every ring of a region closes: each segment's end at the next one's start (to 1e-12 of their size). */
function regionCloses(region: CurveRegion2): boolean {
  for (const ring of [region.outer, ...region.holes]) for (let i = 0; i < ring.length; i++) {
    const a = segAtAny(ring[i], 1), b = segAtAny(ring[(i + 1) % ring.length], 0);
    if (!(dist2(a, b) <= 1e-12 * (1 + Math.abs(a[0]) + Math.abs(a[1])))) return false;
  }
  return true;
}
/** Index clusters of boxes that meet, directly or through others; each cluster ascending, clusters by their first index. */
function clustersOf(boxes: readonly (readonly number[])[]): number[][] {
  const n = boxes.length;
  const up = new Int32Array(n);
  for (let i = 0; i < n; i++) up[i] = i;
  const root = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  if (n <= 8) {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = boxes[i], b = boxes[j];
      // (Apart only when provably apart: a NaN coordinate keeps them together.)
      if (!(a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1])) { const x = root(i), y = root(j); if (x !== y) up[x > y ? x : y] = x < y ? x : y; }
    }
  } else {
    Bvh2.fromTuples(boxes).querySelfPairs(0, (i, j) => {
      const x = root(i), y = root(j);
      if (x !== y) up[x > y ? x : y] = x < y ? x : y;
    });
  }
  const byRoot = new Map<number, number[]>(), out: number[][] = [];
  for (let i = 0; i < n; i++) { const r = root(i); let c = byRoot.get(r); if (!c) { c = []; byRoot.set(r, c); out.push(c); } c.push(i); }
  return out;
}
/** A bucket key of four integers (collisions only cost a check). */
const planeKey = (a: number, b: number, c: number, d: number) => (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791) ^ Math.imul(d, 2654435761)) >>> 0;
export function mergePieces(pieces: Piece[], tols: BooleanTolerances, trace?: BooleanFaceSourceTrace, frozen?: ReadonlyMap<Piece, FrozenFace>): Piece[] {
  const tol = tols.baseTol;
  const facing = (p: Piece): P3 => { const s = p.face.surf; return s.kind === 'plane' ? scale(s.n, p.out) : s.kind === 'cylinder' ? scale(s.a, s.s * p.out) : [0, 0, 0]; };
  const same = (a: Piece, b: Piece) => {
    const A = a.face.surf, B = b.face.surf;
    if (A.kind === 'plane' && B.kind === 'plane') {
      if (dot(facing(a), facing(b)) <= 1 - 1e-12) return false;
      // Symmetric coplanarity check over the combined piece extent so micro-tilted faces
      // (e.g. 1e-6 rad over 20 mm = 2e-5 mm > tol) are never asymmetrically merged (#4249).
      const sinTilt = len(cross(A.n, B.n));
      if (sinTilt > 0) {
        const dx = Math.max(a.face.max[0], b.face.max[0]) - Math.min(a.face.min[0], b.face.min[0]);
        const dy = Math.max(a.face.max[1], b.face.max[1]) - Math.min(a.face.min[1], b.face.min[1]);
        const dz = Math.max(a.face.max[2], b.face.max[2]) - Math.min(a.face.min[2], b.face.min[2]);
        if (sinTilt * Math.hypot(dx, dy, dz) > tol) return false;
      }
      return Math.abs(dot(A.n, sub(b.key, A.o))) <= tol && Math.abs(dot(B.n, sub(a.key, B.o))) <= tol;
    }
    if (A.kind === 'nurbs' || B.kind === 'nurbs') return false;
    if (A.kind === 'cylinder' && B.kind === 'cylinder') {
      const d = sub(B.c, A.c);
      return Math.abs(Math.abs(dot(A.a, B.a)) - 1) <= 1e-12 && Math.abs(A.r - B.r) <= tol && len(subScaled(d, A.a, dot(d, A.a))) <= tol && dot(facing(a), facing(b)) > 0;
    }
    return false;
  };
  // (Planes indexed by facing normal & offset; cylinders indexed by axis foot & radius, quantized coarsely:
  // each piece checks its bucket and neighbours and joins the earliest matching group; NURBS pieces never merge.)
  let planeSize = 1, cylSize = 1;
  let primaryCertBrep: Brep | null = null;
  let certFrozenCount = 0;
  if (frozen && frozen.size >= 16) {
    for (let pi = 0; pi < pieces.length; pi++) {
      const z = frozen.get(pieces[pi]);
      if (!z) continue;
      if (primaryCertBrep === null) {
        if (isCertifiedBooleanBrep(z.brep)) {
          primaryCertBrep = z.brep;
          certFrozenCount = 1;
        }
      } else if (z.brep === primaryCertBrep) {
        certFrozenCount++;
      }
    }
    if (certFrozenCount < 16) primaryCertBrep = null;
  }
  for (let pi = 0; pi < pieces.length; pi++) {
    const S = pieces[pi].face.surf;
    if (S.kind === 'plane') planeSize = Math.max(planeSize, Math.abs(dot(S.n, S.o)));
    else if (S.kind === 'cylinder') cylSize = Math.max(cylSize, Math.abs(S.c[0]), Math.abs(S.c[1]), Math.abs(S.c[2]), S.r);
  }
  const qn = 1e-4, qc = Math.max(1e-4 * planeSize, tols.broadPhasePadTol);
  const qCylFoot = Math.max(1e-3 * cylSize, tols.broadPhasePadTol), qCylR = Math.max(1e-4 * cylSize, tols.broadPhasePadTol);

  // Pre-collect the 3^4 neighbor buckets of all pieces NOT frozen from `primaryCertBrep`. Any frozen piece from
  // `primaryCertBrep` outside these buckets can only ever meet other frozen pieces of `primaryCertBrep` (which
  // `joinPieces` preserves unmerged), skipping per-hole `same(...)` math and `[p]` group array allocations (#5148).
  let activePlaneBuckets: Set<number> | null = null;
  let activeCylBuckets: Set<number> | null = null;
  if (primaryCertBrep !== null && frozen) {
    activePlaneBuckets = new Set<number>();
    activeCylBuckets = new Set<number>();
    for (let pi = 0; pi < pieces.length; pi++) {
      const p = pieces[pi];
      if (frozen.get(p)?.brep === primaryCertBrep) continue;
      const S = p.face.surf;
      if (S.kind === 'cylinder') {
        const ca = dot(S.c, S.a);
        const fx = Math.round((S.c[0] - S.a[0] * ca) / qCylFoot);
        const fy = Math.round((S.c[1] - S.a[1] * ca) / qCylFoot);
        const fz = Math.round((S.c[2] - S.a[2] * ca) / qCylFoot);
        const fr = Math.round(S.r / qCylR);
        for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) for (let e = -1; e <= 1; e++) {
          activeCylBuckets.add(planeKey(fx + a, fy + b, fz + d, fr + e));
        }
      } else if (S.kind === 'plane') {
        const f = facing(p), c = dot(f, S.o);
        const kx = Math.round(f[0] / qn), ky = Math.round(f[1] / qn), kz = Math.round(f[2] / qn), kc = Math.round(c / qc);
        for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) for (let e = -1; e <= 1; e++) {
          activePlaneBuckets.add(planeKey(kx + a, ky + b, kz + d, kc + e));
        }
      }
    }
  }

  const groupFirst: Piece[] = [];
  let groupExtra: Map<number, Piece[]> | null = null;
  const planes = new Map<number, number[]>(), cylinders = new Map<number, number[]>();
  const pushToGroup = (g: number, p: Piece): void => {
    if (!groupExtra) groupExtra = new Map();
    let list = groupExtra.get(g);
    if (!list) { list = [groupFirst[g], p]; groupExtra.set(g, list); }
    else list.push(p);
  };
  for (let pi = 0; pi < pieces.length; pi++) {
    const p = pieces[pi];
    const S = p.face.surf;
    if (S.kind === 'nurbs') { groupFirst.push(p); continue; }
    const isPrimaryCert = primaryCertBrep !== null && frozen!.get(p)?.brep === primaryCertBrep;
    if (S.kind === 'cylinder') {
      const ca = dot(S.c, S.a);
      const vx = (S.c[0] - S.a[0] * ca) / qCylFoot, fx = Math.round(vx);
      const vy = (S.c[1] - S.a[1] * ca) / qCylFoot, fy = Math.round(vy);
      const vz = (S.c[2] - S.a[2] * ca) / qCylFoot, fz = Math.round(vz);
      const vr = S.r / qCylR, fr = Math.round(vr);
      const k = planeKey(fx, fy, fz, fr);
      if (isPrimaryCert && !activeCylBuckets!.has(k)) {
        groupFirst.push(p);
        continue;
      }
      const ax0 = vx - fx < -0.4 ? -1 : 0, ax1 = vx - fx > 0.4 ? 1 : 0;
      const ay0 = vy - fy < -0.4 ? -1 : 0, ay1 = vy - fy > 0.4 ? 1 : 0;
      const az0 = vz - fz < -0.4 ? -1 : 0, az1 = vz - fz > 0.4 ? 1 : 0;
      const ar0 = vr - fr < -0.4 ? -1 : 0, ar1 = vr - fr > 0.4 ? 1 : 0;
      let g = -1;
      for (let a = ax0; a <= ax1; a++) for (let b = ay0; b <= ay1; b++) for (let d = az0; d <= az1; d++) for (let e = ar0; e <= ar1; e++) {
        const list = cylinders.get(planeKey(fx + a, fy + b, fz + d, fr + e)); if (!list) continue;
        for (const i of list) if ((g < 0 || i < g) && same(groupFirst[i], p)) g = i;
      }
      if (g >= 0) { pushToGroup(g, p); continue; }
      const list = cylinders.get(k);
      if (list) list.push(groupFirst.length); else cylinders.set(k, [groupFirst.length]);
      groupFirst.push(p);
      continue;
    }
    const f = facing(p), c = dot(f, S.o);
    const vx = f[0] / qn, kx = Math.round(vx), vy = f[1] / qn, ky = Math.round(vy), vz = f[2] / qn, kz = Math.round(vz), vc = c / qc, kc = Math.round(vc);
    const k = planeKey(kx, ky, kz, kc);
    if (isPrimaryCert && !activePlaneBuckets!.has(k)) {
      groupFirst.push(p);
      continue;
    }
    const ax0 = vx - kx < -0.4 ? -1 : 0, ax1 = vx - kx > 0.4 ? 1 : 0;
    const ay0 = vy - ky < -0.4 ? -1 : 0, ay1 = vy - ky > 0.4 ? 1 : 0;
    const az0 = vz - kz < -0.4 ? -1 : 0, az1 = vz - kz > 0.4 ? 1 : 0;
    const ac0 = vc - kc < -0.4 ? -1 : 0, ac1 = vc - kc > 0.4 ? 1 : 0;
    let g = -1;
    for (let a = ax0; a <= ax1; a++) for (let b = ay0; b <= ay1; b++) for (let d = az0; d <= az1; d++) for (let e = ac0; e <= ac1; e++) {
      const list = planes.get(planeKey(kx + a, ky + b, kz + d, kc + e)); if (!list) continue;
      for (const i of list) if ((g < 0 || i < g) && same(groupFirst[i], p)) g = i;
    }
    if (g >= 0) { pushToGroup(g, p); continue; }
    const list = planes.get(k);
    if (list) list.push(groupFirst.length); else planes.set(k, [groupFirst.length]);
    groupFirst.push(p);
  }
  if (!groupExtra) return groupFirst;
  const mergedOut: Piece[] = [];
  for (let gi = 0; gi < groupFirst.length; gi++) {
    const multi = (groupExtra as Map<number, Piece[]>).get(gi);
    if (!multi) {
      mergedOut.push(groupFirst[gi]);
    } else {
      const joined = joinPieces(multi, tols, true, trace, frozen);
      for (let ji = 0; ji < joined.length; ji++) mergedOut.push(joined[ji]);
    }
  }
  return mergedOut;
}
/** Clone a GFace with an updated bounding box (helper outside iteration callbacks for code-shape). */
function withFaceBox(face: GFace, min: P3, max: P3): GFace {
  return { ...face, region: face.region, min, max };
}
/** Clone a GFace with a different name (helper outside iteration callbacks for code-shape). */
function withFaceName(face: GFace, name: string | undefined): GFace {
  return name === face.name ? face : { ...face, region: face.region, name };
}
/** One group's pieces (one plane or cylinder) joined into as few faces as their union makes. */
function joinPieces(group: Piece[], tols: BooleanTolerances, split: boolean, trace?: BooleanFaceSourceTrace, frozen?: ReadonlyMap<Piece, FrozenFace>): Piece[] {
  if (group.length === 1) return group;
  if (frozen) {
    const z0 = frozen.get(group[0]);
    if (z0 && isCertifiedBooleanBrep(z0.brep)) {
      let allSameFrozen = true;
      for (let i = 1; i < group.length; i++) {
        if (frozen.get(group[i])?.brep !== z0.brep) { allSameFrozen = false; break; }
      }
      if (allSameFrozen) return group;
    }
  }
  const tol = tols.baseTol, first = group[0], s0 = first.face.surf;
  let host: GFace = { ...first.face, region: first.face.region, cuts: [] };
  if (s0.kind === 'cylinder') {
    // Angular coverage: each piece's θ interval (exact in its own domain), joined around the circle;
    // the domain's seam goes in the middle of the largest uncovered gap.
    const spans = group.map(p => {
      const sf = p.face.surf as Cylinder;
      const z = frozen?.get(p);
      const meta = z ? frozenFaceCache.get(z.face) : undefined;
      if (meta && meta.tol === tol && meta.cylSpan !== undefined && meta.initRef === sf.ref) {
        return [meta.cylSpan[0], meta.cylSpan[1]] as [number, number];
      }
      let minU = Infinity, maxU = -Infinity;
      for (const ring of regionRings(p.region)) {
        for (const g of ring) {
          if (g.kind === 'line') {
            const u0 = g.a[0], u1 = g.b[0];
            if (u0 < minU) minU = u0;
            if (u0 > maxU) maxU = u0;
            if (u1 < minU) minU = u1;
            if (u1 > maxU) maxU = u1;
          } else {
            // 128 samples catch sharp du/dt extrema on tilted cylinder intersections without inflating spans by chord padding.
            for (let i = 0; i <= 128; i++) {
              const u = segAtAny(g, i / 128)[0];
              if (u < minU) minU = u;
              if (u > maxU) maxU = u;
            }
          }
        }
      }
      const a = minU / (sf.s * sf.r), b = maxU / (sf.s * sf.r);
      const span: [number, number] = [Math.min(a, b), Math.max(a, b)];
      if (meta && meta.tol === tol && meta.initRef === sf.ref) meta.cylSpan = span;
      return span;
    });
    if (spans.some(([a, b]) => b - a >= TWO_PI - 1e-9)) return group;
    const norm = spans.map(([a, b]) => { const a0 = ((a % TWO_PI) + TWO_PI) % TWO_PI; return [a0, a0 + (b - a)] as [number, number]; }).sort((x, y) => x[0] - y[0]);
    const merged: [number, number][] = [];
    for (const iv of norm) { const last = merged[merged.length - 1]; if (last && iv[0] <= last[1] + 1e-9) last[1] = Math.max(last[1], iv[1]); else merged.push([iv[0], iv[1]]); }
    if (merged.length > 1 && merged[merged.length - 1][1] >= merged[0][0] + TWO_PI - 1e-9) {
      const lastIv = merged.pop()!;
      merged[0] = [lastIv[0] - TWO_PI, Math.max(merged[0][1], lastIv[1] - TWO_PI)];
      while (merged.length > 1 && merged[1][0] <= merged[0][1] + 1e-9) {
        merged[0][1] = Math.max(merged[0][1], merged[1][1]);
        merged.splice(1, 1);
      }
    }
    let gap = 0, at = 0;
    for (let i = 0; i < merged.length; i++) { const next = i + 1 < merged.length ? merged[i + 1][0] : merged[0][0] + TWO_PI, g = next - merged[i][1]; if (g > gap) { gap = g; at = merged[i][1] + g / 2; } }
    // (Round the whole turn — a pipe's wall in a restored corner's pieces, F2, D287 — there is no gap for one face's
    // seam: the pieces are cut at two seams half a turn apart, the widest piece's start and its opposite, and each half
    // joined on its own, as an extruded circle's wall is two faces.)
    if (gap < 1e-6) { const halves = split ? seamHalves(group, spans, tols, trace) : null; return halves ? halves.flatMap(h => joinPieces(h, tols, false, trace)) : group; }
    host = { ...host, surf: { ...s0, ref: at + Math.PI } };
  }
  // Rings in the host domain, made counter-clockwise (material left) for the union.
  const flipped = first.out < 0, orient = (r: CurveSegment2[]) => flipped ? [...r].reverse().map(segReverse) : r;
  const ringsOf = group.map(p => regionRings(p.region).map(r => orient(r.map(g => curve2(host, curve3Of(p.face, g, tol), tol)))));
  // (The pieces' rings as `curveFaceRegions` made them: where it joined a cut's loose end, a few tolerances short of a
  // segment, a ring is closed to within that. The union closes them so, or drops the piece: L4 fuzz 20261026 #112, D252,
  // a wall's piece inside the other copy's cavity, its ring 6.7e-6 open. A piece alone goes through it too.)
  return clustersOf(ringsOf.map(rs => ringsBox(rs, tols.curveSnapTol))).flatMap(cluster => {
    // (A piece apart from the rest whose rings close is its own face as it is; one left open goes through the union.)
    if (cluster.length === 1 && regionCloses(group[cluster[0]].region)) return [group[cluster[0]]];
    const joined = booleanCurveRegions(cluster.flatMap(i => ringsOf[i]), [], 'union', tol, true);
    // Conservative union AABB over all faces in the cluster so downstream BVH queries cover the merged region.
    const cMin: P3 = [Infinity, Infinity, Infinity], cMax: P3 = [-Infinity, -Infinity, -Infinity];
    for (let ci = 0; ci < cluster.length; ci++) {
      const fm = group[cluster[ci]].face;
      if (fm.min[0] < cMin[0]) cMin[0] = fm.min[0]; if (fm.min[1] < cMin[1]) cMin[1] = fm.min[1]; if (fm.min[2] < cMin[2]) cMin[2] = fm.min[2];
      if (fm.max[0] > cMax[0]) cMax[0] = fm.max[0]; if (fm.max[1] > cMax[1]) cMax[1] = fm.max[1]; if (fm.max[2] > cMax[2]) cMax[2] = fm.max[2];
    }
    const clusterHost = withFaceBox(host, cMin, cMax);
    // One cluster can yield several regions. Its source union is a conservative bound for every returned region.
    const sources = trace ? sourcesOfCluster(group, cluster, trace) : null;
    return joined.map(region => {
      const back = flipped ? { outer: region.outer.slice().reverse().map(segReverse), holes: region.holes.map(h => h.slice().reverse().map(segReverse)) } : region;
      const p2 = regionInteriorPoint(region) ?? [0, 0];
      // (Named after the first piece lying in it: a cluster can join into more than one face.)
      const own = cluster.length === 1 ? group[cluster[0]] : cluster.map(i => group[i]).find(p => locateInRegion(to2(host, p.key), region, tols.curveSnapTol) === 'in') ?? group[cluster[0]];
      const piece: Piece = { face: withFaceName(clusterHost, own.face.name), region: back, out: first.out, key: to3(host, p2) };
      if (trace && sources) trace.pieces.set(piece, sources);
      return piece;
    });
  });
}
/**
 * A whole turn's pieces of one cylinder in two halves, cut at the widest piece's start and half a turn on (each piece in
 * its own domain, only where a seam crosses it); null when a cut leaves nothing, the pieces then kept as they are.
 */
function seamHalves(group: readonly Piece[], spans: readonly (readonly [number, number])[], tols: BooleanTolerances, trace?: BooleanFaceSourceTrace): Piece[][] | null {
  const tol = tols.baseTol;
  let w = 0; for (let i = 1; i < spans.length; i++) if (spans[i][1] - spans[i][0] > spans[w][1] - spans[w][0]) w = i;
  const sw = group[w].face.surf as Cylinder, a0 = spans[w][0], dir = addScaled(scale(sw.e1, Math.cos(a0)), sw.e2, Math.sin(a0)), axis = sw.a;
  const halves: Piece[][] = [[], []];
  const sideOf = (p: Piece) => { const sf = p.face.surf as Cylinder, d = sub(p.key, sf.c); return dot(cross(dir, d), axis) >= 0 ? 0 : 1; };
  for (let i = 0; i < group.length; i++) {
    const p = group[i], sf = p.face.surf as Cylinder, [a, b] = spans[i], margin = tols.curveSnapTol / sf.r;
    const seamAngles: number[] = [];
    // The two seams' angles in this piece's own frame, each where it falls strictly inside the piece's span.
    for (const sgn of [1, -1]) {
      const d = scale(dir, sgn), phi = Math.atan2(dot(d, sf.e2), dot(d, sf.e1));
      for (let k = -2; k <= 2; k++) { const t = phi + k * TWO_PI; if (t > a + margin && t < b - margin) seamAngles.push(t); }
    }
    if (!seamAngles.length) {
      // Uncut piece lies wholly on one side of the seam plane; derive side from span midpoint without materializing p.key.
      let side: 0 | 1;
      if (b - a > 2 * margin && b - a < TWO_PI - 2 * margin) {
        const mid = 0.5 * (a + b), rad = addScaled(scale(sf.e1, Math.cos(mid)), sf.e2, Math.sin(mid));
        const s = dot(cross(dir, rad), axis);
        side = Math.abs(s) > 1e-3 ? (s >= 0 ? 0 : 1) : sideOf(p);
      } else {
        side = sideOf(p);
      }
      halves[side].push(p);
      continue;
    }
    let v0 = Infinity, v1 = -Infinity;
    for (const ring of regionRings(p.region)) for (const g of ring) for (let k = 0; k <= 8; k++) { const q = segAtAny(g, k / 8); v0 = Math.min(v0, q[1]); v1 = Math.max(v1, q[1]); }
    const cuts: CurveSegment2[] = [];
    for (let si = 0; si < seamAngles.length; si++) { const U = sf.s * sf.r * seamAngles[si]; cuts.push(lineSeg2([U, v0 - 1], [U, v1 + 1])); }
    const reverseRing = (ring: readonly CurveSegment2[]) => [...ring].reverse().map(segReverse);
    const inputRings = p.out < 0 ? regionRings(p.region).map(reverseRing) : regionRings(p.region);
    const regions = curveFaceRegions(inputRings, cuts, tol).filter(r => regionInteriorPoint(r) !== null && Math.abs(regionArea(r)) > tol * tol);
    if (!regions.length) return null;
    for (const r of regions) {
      // Preserve CW winding for flipped (p.out < 0) pieces since curveFaceRegions always emits CCW regions (#5271).
      const region = p.out < 0 ? { outer: reverseRing(r.outer), holes: r.holes.map(reverseRing) } : r;
      const q: Piece = { face: p.face, region, out: p.out, key: to3(p.face, regionInteriorPoint(r)!) };
      if (trace) trace.pieces.set(q, sourcesOfPiece(p, trace));
      halves[sideOf(q)].push(q);
    }
  }
  return halves.filter(h => h.length);
}
