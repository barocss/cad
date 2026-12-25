// Direct topological offset shelling for stacked multi-section lofts (2+ sections, homogeneous or heterogeneous
// profiles, convex or concave inter-span rings, open top/bottom/both or closed cavity) without 3D NURBS slab unions.
import { buildBrep, nurbsOf, type Brep, type BrepFace, type BrepFaceInput, type BrepLoopInput, flipSense, brepInput, senseSign, coedgeStartVertex, coedgeEndVertex, isForward, checkBrepStrict, brepOuterLoop, brepInnerLoop, brepUse, brepSolidBody } from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { withCavities } from '../brep/brep-glue.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { basis, surfaceDomain, surfaceEvaluator, makeCurve, makeSurface } from '../core/math.js';
import { indexById, appendToMapArray } from '../core/kernel-ssot-utils.js';
import { add, addScaled, clamp, cross, dist, dot, len, scale, sub, subScaled, unit, midpoint3, solveDenseLinearMulti, lenSq } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';
import { edgeAngles, offsetFace, SMOOTH_EDGE, thickenFoldCheck, type OffsetCavityReport } from './offset-cavity.js';

import { makeDiagnostic } from '../core/barocss-error.js';

interface PatchEval {
  readonly face: BrepFace;
  readonly evalRaw: (un: number, vn: number) => { P: Point; Su: Point; Sv: Point; N: Point; uc: number; vc: number };
  readonly evalOffset: (un: number, vn: number, t: number) => { Q: Point; N: Point; Su: Point; Sv: Point; P: Point };
}

function solveLinearPoints(A: readonly (readonly number[])[], B: readonly Point[]): Point[] | null {
  return solveDenseLinearMulti(A, B, 1e-14) as Point[] | null;
}

function solve3x3(n0: Point, d0: number, n1: Point, d1: number, n2: Point, d2: number): Point | null {
  const c12 = cross(n1, n2);
  const det = dot(n0, c12);
  if (Math.abs(det) < 1e-14) return null;
  const c20 = cross(n2, n0);
  const c01 = cross(n0, n1);
  return scale(addScaled(add(scale(c12, d0), scale(c20, d1)), c01, d2), 1 / det);
}

function uniformClampedKnots(nCtrl: number, deg: number): number[] {
  const m = nCtrl + deg + 1;
  const knots = new Array<number>(m);
  const nInner = nCtrl - deg - 1;
  for (let i = 0; i <= deg; i++) knots[i] = 0;
  for (let i = 1; i <= nInner; i++) knots[deg + i] = i / (nInner + 1);
  for (let i = 0; i <= deg; i++) knots[m - 1 - i] = 1;
  return knots;
}

function greville(knots: readonly number[], deg: number, nCtrl: number): number[] {
  const taus: number[] = [];
  for (let i = 0; i < nCtrl; i++) {
    let s = 0;
    for (let k = 1; k <= deg; k++) s += knots[i + k];
    taus.push(s / deg);
  }
  return taus;
}

function basisMatrix(knots: number[], deg: number, nCtrl: number, taus: readonly number[]): number[][] {
  return taus.map(tau => {
    const { start, values } = basis(knots, deg, nCtrl, tau);
    const row = new Array<number>(nCtrl).fill(0);
    for (let k = 0; k <= deg; k++) {
      const col = start + k;
      if (col >= 0 && col < nCtrl) row[col] = values[k];
    }
    return row;
  });
}

function fitTensorBspline(
  gridPts: readonly (readonly Point[])[],
  knotsU: readonly number[],
  degU: number,
  knotsV: readonly number[],
  degV: number,
  Au: readonly (readonly number[])[],
  Av: readonly (readonly number[])[],
  id: string,
): Surface | null {
  const nu = gridPts.length, nv = gridPts[0].length;
  const mid: Point[][] = [];
  for (let i = 0; i < nu; i++) {
    const row = solveLinearPoints(Av, gridPts[i]);
    if (!row) return null;
    mid.push(row);
  }
  const ctrl: Point[][] = Array.from({ length: nu }, () => new Array<Point>(nv));
  for (let j = 0; j < nv; j++) {
    const solved = solveLinearPoints(Au, mid.map(row => row[j]));
    if (!solved) return null;
    for (let i = 0; i < nu; i++) ctrl[i][j] = solved[i];
  }
  return makeSurface(id, degU, degV, [...knotsU], [...knotsV], ctrl, Array.from({ length: nu }, () => Array<number>(nv).fill(1)));
}

function isoCurve(S: Surface, dir: 'u' | 'v', end: 0 | 1, id: string): Curve {
  if (dir === 'u') {
    const j = end === 0 ? 0 : S.controlPoints[0].length - 1;
    return makeCurve(id, S.degreeU, [...S.knotsU], S.controlPoints.map(r => r[j]), S.weights.map(r => r[j]));
  }
  const i = end === 0 ? 0 : S.controlPoints.length - 1;
  return makeCurve(id, S.degreeV, [...S.knotsV], [...S.controlPoints[i]], [...S.weights[i]]);
}

/**
 * Orient a 4-sided untrimmed NURBS patch into canonical normalized `(un, vn) in [0, 1]^2` where:
 * `(0,0) = pBL`, `(1,0) = pBR`, `(0,1) = pTL`, `(1,1) = pTR`.
 */
function makeOrientedPatchEval(face: BrepFace, pBL: Point, pBR: Point, pTL: Point, pTR: Point, tol: number): PatchEval | null {
  const S = nurbsOf(face);
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S);
  const ev = surfaceEvaluator(S);
  const corners: { su: 0 | 1; sv: 0 | 1; p: Point }[] = [
    { su: 0, sv: 0, p: ev(u0, v0) },
    { su: 1, sv: 0, p: ev(u1, v0) },
    { su: 0, sv: 1, p: ev(u0, v1) },
    { su: 1, sv: 1, p: ev(u1, v1) },
  ];
  const findCorner = (target: Point) => corners.find(c => dist(c.p, target) <= tol);
  const cBL = findCorner(pBL), cBR = findCorner(pBR), cTL = findCorner(pTL), cTR = findCorner(pTR);
  if (!cBL || !cBR || !cTL || !cTR) return null;
  if (new Set([cBL, cBR, cTL, cTR]).size !== 4) return null;
  // Determine whether canonical `un` maps along surface U or surface V, and signs.
  const uAlongSu = cBL.sv === cBR.sv;
  if (uAlongSu && cBL.su !== cTL.su) return null;
  if (!uAlongSu && (cBL.su !== cBR.su || cBL.sv !== cTL.sv)) return null;
  const du = u1 - u0, dv = v1 - v0;
  const hu = 1e-6 * du, hv = 1e-6 * dv;
  const sense = senseSign(face.sense);

  const mapToRaw = (un: number, vn: number): [number, number] => {
    if (uAlongSu) {
      const su = cBL.su === 0 ? un : 1 - un;
      const sv = cBL.sv === 0 ? vn : 1 - vn;
      return [u0 + su * du, v0 + sv * dv];
    }
    const su = cBL.su === 0 ? vn : 1 - vn;
    const sv = cBL.sv === 0 ? un : 1 - un;
    return [u0 + su * du, v0 + sv * dv];
  };
  const signU = uAlongSu ? (cBL.su === 0 ? 1 : -1) : (cBL.sv === 0 ? 1 : -1);
  const signV = uAlongSu ? (cBL.sv === 0 ? 1 : -1) : (cBL.su === 0 ? 1 : -1);

  const evalRaw = (un: number, vn: number) => {
    const uc = clamp(un, 0, 1), vc = clamp(vn, 0, 1);
    const [u, v] = mapToRaw(uc, vc);
    const P = ev(u, v);
    const uLo = Math.max(u0, u - hu), uHi = Math.min(u1, u + hu);
    const vLo = Math.max(v0, v - hv), vHi = Math.min(v1, v + hv);
    const rawSu = scale(sub(ev(uHi, v), ev(uLo, v)), du / (uHi - uLo));
    const rawSv = scale(sub(ev(u, vHi), ev(u, vLo)), dv / (vHi - vLo));
    const cr = cross(rawSu, rawSv);
    const N = scale(unit(cr), sense);
    const Su = scale(uAlongSu ? rawSu : rawSv, signU);
    const Sv = scale(uAlongSu ? rawSv : rawSu, signV);
    return { P, Su, Sv, N, uc, vc };
  };
  const evalOffset = (un: number, vn: number, t: number) => {
    const { P, Su, Sv, N, uc, vc } = evalRaw(un, vn);
    const Q0 = subScaled(P, N, t);
    const Q = addScaled(addScaled(Q0, Su, un - uc), Sv, vn - vc);
    return { Q, N, Su, Sv, P };
  };
  return { face, evalRaw, evalOffset };
}

function projectToPatchOffset(pe: PatchEval, target: Point, uInit: number, vInit: number, t: number): [number, number] {
  let u = uInit, v = vInit;
  for (let it = 0; it < 12; it++) {
    const { Q, Su, Sv } = pe.evalOffset(u, v, t);
    const r = sub(Q, target);
    if (lenSq(r) < 1e-24) break;
    const a11 = lenSq(Su), a12 = dot(Su, Sv), a22 = lenSq(Sv);
    const b1 = -dot(Su, r), b2 = -dot(Sv, r);
    const det = a11 * a22 - a12 * a12;
    if (Math.abs(det) < 1e-24) break;
    const du = (b1 * a22 - b2 * a12) / det;
    const dv = (a11 * b2 - a12 * b1) / det;
    u += du;
    v += dv;
    if (Math.abs(du) < 1e-12 && Math.abs(dv) < 1e-12) break;
  }
  return [u, v];
}

function solvePlaneTwoOffsets(
  peA: PatchEval,
  uA0: number,
  vA0: number,
  peB: PatchEval,
  uB0: number,
  vB0: number,
  nAxis: Point,
  zT: number,
  t: number,
): { q: Point; uA: number; vA: number; uB: number; vB: number } | null {
  let uA = uA0, vA = vA0, uB = uB0, vB = vB0;
  for (let it = 0; it < 16; it++) {
    const a = peA.evalOffset(uA, vA, t);
    const b = peB.evalOffset(uB, vB, t);
    if (len(cross(a.N, b.N)) < 1e-5) {
      const dz = dot(a.Q, nAxis) - zT;
      const dSv = dot(a.Sv, nAxis);
      if (Math.abs(dSv) < 1e-12) return null;
      const dv = -dz / dSv;
      vA += dv;
      vB += dv;
      if (Math.abs(dv) < 1e-12) return { q: peA.evalOffset(uA, vA, t).Q, uA, vA, uB, vB };
      continue;
    }
    const q = solve3x3(nAxis, zT, a.N, dot(a.Q, a.N), b.N, dot(b.Q, b.N));
    if (!q) return null;
    const [nuA, nvA] = projectToPatchOffset(peA, q, uA, vA, t);
    const [nuB, nvB] = projectToPatchOffset(peB, q, uB, vB, t);
    const err = Math.hypot(nuA - uA, nvA - vA, nuB - uB, nvB - vB);
    uA = nuA; vA = nvA; uB = nuB; vB = nvB;
    if (err < 1e-12) return { q, uA, vA, uB, vB };
  }
  const a = peA.evalOffset(uA, vA, t);
  const b = peB.evalOffset(uB, vB, t);
  const q = len(cross(a.N, b.N)) < 1e-5 ? a.Q : solve3x3(nAxis, zT, a.N, dot(a.Q, a.N), b.N, dot(b.Q, b.N));
  return q ? { q, uA, vA, uB, vB } : null;
}

function solvePlaneSingleOffset(pe: PatchEval, u: number, v0: number, nAxis: Point, zT: number, t: number): { q: Point; u: number; v: number } | null {
  let v = v0;
  for (let it = 0; it < 16; it++) {
    const a = pe.evalOffset(u, v, t);
    const dz = dot(a.Q, nAxis) - zT;
    if (Math.abs(dz) < 1e-13) break;
    const dSv = dot(a.Sv, nAxis);
    if (Math.abs(dSv) < 1e-12) return null;
    v -= dz / dSv;
  }
  return { q: pe.evalOffset(u, v, t).Q, u, v };
}

function solveRingMiter(peLo: PatchEval, peHi: PatchEval, u: number, t: number): { q: Point; uLo: number; vLo: number; uHi: number; vHi: number } | null {
  const ref = peLo.evalRaw(u, 1);
  if (len(ref.Su) < 1e-12) return null;
  const tRing = unit(ref.Su);
  const dRing = dot(ref.P, tRing);
  let uLo = u, vLo = 1, uHi = u, vHi = 0;
  for (let it = 0; it < 16; it++) {
    const a = peLo.evalOffset(uLo, vLo, t);
    const b = peHi.evalOffset(uHi, vHi, t);
    if (len(cross(a.N, b.N)) < 1e-5) {
      return { q: midpoint3(a.Q, b.Q), uLo, vLo, uHi, vHi };
    }
    const q = solve3x3(tRing, dRing, a.N, dot(a.Q, a.N), b.N, dot(b.Q, b.N));
    if (!q) return null;
    const [nuL, nvL] = projectToPatchOffset(peLo, q, uLo, vLo, t);
    const [nuH, nvH] = projectToPatchOffset(peHi, q, uHi, vHi, t);
    const err = Math.hypot(nuL - uLo, nvL - vLo, nuH - uHi, nvH - vHi);
    uLo = nuL; vLo = nvL; uHi = nuH; vHi = nvH;
    if (err < 1e-12) return { q, uLo, vLo, uHi, vHi };
  }
  const a = peLo.evalOffset(uLo, vLo, t);
  const b = peHi.evalOffset(uHi, vHi, t);
  const q = solve3x3(tRing, dRing, a.N, dot(a.Q, a.N), b.N, dot(b.Q, b.N));
  return q ? { q, uLo, vLo, uHi, vHi } : null;
}

function solveMidCorner(
  peLoL: PatchEval,
  peLoR: PatchEval,
  peHiL: PatchEval,
  peHiR: PatchEval,
  t: number,
): { q: Point; uLoL: number; vLoL: number; uLoR: number; vLoR: number; uHiL: number; vHiL: number; uHiR: number; vHiR: number } | null {
  let uLoL = 1, vLoL = 1, uLoR = 0, vLoR = 1, uHiL = 1, vHiL = 0, uHiR = 0, vHiR = 0;
  const a0 = peLoL.evalRaw(1, 1), b0 = peLoR.evalRaw(0, 1);
  if (len(cross(a0.N, b0.N)) < 1e-5) {
    const r = solveRingMiter(peLoR, peHiR, 0, t);
    if (!r) return null;
    const [uLL, vLL] = projectToPatchOffset(peLoL, r.q, 1, 1, t);
    const [uHL, vHL] = projectToPatchOffset(peHiL, r.q, 1, 0, t);
    return { q: r.q, uLoL: uLL, vLoL: vLL, uLoR: r.uLo, vLoR: r.vLo, uHiL: uHL, vHiL: vHL, uHiR: r.uHi, vHiR: r.vHi };
  }
  for (let it = 0; it < 16; it++) {
    const a = peLoL.evalOffset(uLoL, vLoL, t);
    const b = peLoR.evalOffset(uLoR, vLoR, t);
    const c = peHiR.evalOffset(uHiR, vHiR, t);
    const q = solve3x3(a.N, dot(a.Q, a.N), b.N, dot(b.Q, b.N), c.N, dot(c.Q, c.N));
    if (!q) return null;
    const [nuLL, nvLL] = projectToPatchOffset(peLoL, q, uLoL, vLoL, t);
    const [nuLR, nvLR] = projectToPatchOffset(peLoR, q, uLoR, vLoR, t);
    const [nuHL, nvHL] = projectToPatchOffset(peHiL, q, uHiL, vHiL, t);
    const [nuHR, nvHR] = projectToPatchOffset(peHiR, q, uHiR, vHiR, t);
    const err = Math.hypot(nuLL - uLoL, nvLL - vLoL, nuLR - uLoR, nvLR - vLoR, nuHR - uHiR, nvHR - vHiR);
    uLoL = nuLL; vLoL = nvLL; uLoR = nuLR; vLoR = nvLR; uHiL = nuHL; vHiL = nvHL; uHiR = nuHR; vHiR = nvHR;
    if (err < 1e-12) return { q, uLoL, vLoL, uLoR, vLoR, uHiL, vHiL, uHiR, vHiR };
  }
  const a = peLoL.evalOffset(uLoL, vLoL, t), b = peLoR.evalOffset(uLoR, vLoR, t), c = peHiR.evalOffset(uHiR, vHiR, t);
  const q = solve3x3(a.N, dot(a.Q, a.N), b.N, dot(b.Q, b.N), c.N, dot(c.Q, c.N));
  return q ? { q, uLoL, vLoL, uLoR, vLoR, uHiL, vHiL, uHiR, vHiR } : null;
}

function planeInfo(f: BrepFace): { n: Point; o: Point } | null {
  try {
    const g = faceGeometry(f);
    return g.kind === 'plane' ? { n: unit(g.n), o: g.o } : null;
  } catch {
    return null;
  }
}

/**
 * Detect whether `body` is a single closed solid organized as `K >= 1` stacked rings of `M >= 2` 4-sided
 * untrimmed NURBS side faces between two parallel single-loop planar caps, with `open` containing only cap(s).
 */
function detectStackedLoftGrid(
  body: Brep,
  open: ReadonlySet<string>,
): {
  botFace: BrepFace;
  topFace: BrepFace;
  nAxis: Point;
  z0: number;
  zK: number;
  grid: PatchEval[][];
  size: number;
} | null {
  if (body.bodies.length !== 1 || body.shells.length !== 1 || !body.shells[0].closed) return null;
  let size = 1;
  for (const v of body.vertices) for (const x of v.point) size = Math.max(size, Math.abs(x));
  const loops = indexById(body.loops), coedges = indexById(body.coedges), edges = indexById(body.edges), verts = indexById(body.vertices);

  // Build edge -> incident faces map.
  const facesOfEdge = new Map<string, BrepFace[]>();
  for (const f of body.faces) {
    for (const lid of f.loops) {
      for (const cid of loops.get(lid)!.coedges) {
        const eid = coedges.get(cid)!.edge;
        appendToMapArray(facesOfEdge, eid, f);
      }
    }
  }

  // Find candidate planar cap faces (single outer loop, >= 2 edges).
  const planarCaps: { face: BrepFace; n: Point; o: Point }[] = [];
  for (const f of body.faces) {
    if (f.loops.length !== 1) continue;
    const l = loops.get(f.loops[0])!;
    if (l.kind !== 'outer' || l.coedges.length < 2) continue;
    const pl = planeInfo(f);
    if (pl) planarCaps.push({ face: f, n: pl.n, o: pl.o });
  }
  // Try opposite-normal pairs of planar caps (prefer pairs containing any opened face).
  const capPairs: { bot: typeof planarCaps[number]; top: typeof planarCaps[number] }[] = [];
  for (let i = 0; i < planarCaps.length; i++) {
    for (let j = i + 1; j < planarCaps.length; j++) {
      const a = planarCaps[i], b = planarCaps[j];
      if (dot(a.n, b.n) > -1 + 1e-6) continue;
      // Ensure every opened face is one of {a, b}.
      let openOk = true;
      for (const name of open) {
        if (name !== a.face.name && name !== b.face.name) { openOk = false; break; }
      }
      if (!openOk) continue;
      const nAxis = b.n;
      const za = dot(a.o, nAxis), zb = dot(b.o, nAxis);
      if (zb > za) capPairs.push({ bot: a, top: b });
      else capPairs.push({ bot: b, top: a });
    }
  }
  const tol = 1e-4 * size;
  for (const { bot, top } of capPairs) {
    const nAxis = top.n;
    const z0 = dot(bot.o, nAxis), zK = dot(top.o, nAxis);
    if (!(zK - z0 > 1e-6 * size)) continue;

    // Extract bottom cap loop edges in CCW order viewed from +nAxis (reversed from bottom cap's own -nAxis loop).
    const botLoop = loops.get(bot.face.loops[0])!;
    const botCoedges = [...botLoop.coedges].reverse().map(cid => {
      const c = coedges.get(cid)!;
      const e = edges.get(c.edge)!;
      const flipped = isForward(c);
      return { edgeId: e.id, vStart: flipped ? e.vertices[1] : e.vertices[0], vEnd: flipped ? e.vertices[0] : e.vertices[1] };
    });
    const M = botCoedges.length;
    if (M < 2) continue;

    const topEdgeSet = new Set(loops.get(top.face.loops[0])!.coedges.map(cid => coedges.get(cid)!.edge));
    const usedFaces = new Set<string>([bot.face.id, top.face.id]);
    const grid: PatchEval[][] = [];

    let curRing = botCoedges;
    let valid = true;
    while (true) {
      const row: PatchEval[] = [];
      const nextRing: { edgeId: string; vStart: string; vEnd: string }[] = [];
      for (let i = 0; i < M; i++) {
        const cur = curRing[i];
        const inc = facesOfEdge.get(cur.edgeId) ?? [];
        const sideFace = inc.find(f => !usedFaces.has(f.id));
        if (!sideFace || sideFace.loops.length !== 1 || !offsetFace(body, sideFace)) { valid = false; break; }
        const fl = loops.get(sideFace.loops[0])!;
        if (fl.coedges.length !== 4) { valid = false; break; }
        const ring = fl.coedges.map(cid => {
          const c = coedges.get(cid)!, e = edges.get(c.edge)!;
          return {
            edgeId: e.id,
            vStart: coedgeStartVertex(c, e),
            vEnd: coedgeEndVertex(c, e),
          };
        });
        const botIdx = ring.findIndex(r => r.edgeId === cur.edgeId);
        if (botIdx < 0) { valid = false; break; }
        // In sideFace's outer loop (CCW around outward normal), the bottom edge runs from vStart -> vEnd!
        if (ring[botIdx].vStart !== cur.vStart || ring[botIdx].vEnd !== cur.vEnd) { valid = false; break; }
        const topSeg = ring[(botIdx + 2) % 4];
        const pBL = verts.get(cur.vStart)!.point;
        const pBR = verts.get(cur.vEnd)!.point;
        const pTR = verts.get(topSeg.vStart)!.point;
        const pTL = verts.get(topSeg.vEnd)!.point;
        const pe = makeOrientedPatchEval(sideFace, pBL, pBR, pTL, pTR, tol);
        if (!pe) { valid = false; break; }
        usedFaces.add(sideFace.id);
        row.push(pe);
        nextRing.push({ edgeId: topSeg.edgeId, vStart: topSeg.vEnd, vEnd: topSeg.vStart });
      }
      if (!valid) break;
      grid.push(row);
      const allOnTop = nextRing.every(r => topEdgeSet.has(r.edgeId));
      if (allOnTop) break;
      if (nextRing.some(r => topEdgeSet.has(r.edgeId))) { valid = false; break; }
      if (grid.length > 64) { valid = false; break; }
      curRing = nextRing;
    }
    if (!valid || usedFaces.size !== body.faces.length) continue;
    // Only take this stacked-span miter route when side faces actually meet at sharp edges (e.g. square-to-circle
    // vertical corners or multi-span C0 inter-span rings). Purely smooth loft walls belong to the smooth-region
    // adaptive offset route which certifies 1e-6 * size deviation.
    const sideIds = new Set<string>();
    for (const row of grid) for (const pe of row) sideIds.add(pe.face.id);
    const sideAngles = edgeAngles(body, sideIds);
    let hasSharpSideEdge = false;
    for (const ang of sideAngles.values()) {
      if (ang > SMOOTH_EDGE) { hasSharpSideEdge = true; break; }
    }
    if (!hasSharpSideEdge) continue;
    const hasCurvedSide = grid.some(row => row.some(pe => planeInfo(pe.face) === null));
    if (!hasCurvedSide && grid.length < 2) continue;
    return { botFace: bot.face, topFace: top.face, nAxis, z0, zK, grid, size };
  }
  return null;
}

/**
 * Direct topological shell for stacked multi-section lofts (2+ sections, homogeneous or heterogeneous profiles).
 * Returns `null` when `body` does not match the stacked-span topology (caller falls back to general regionShell).
 * Throws typed `[WALL_TOO_THIN]` when `t` collapses the interior cavity.
 */
export function tryStackedLoftShell(
  body: Brep,
  t: number,
  open: ReadonlySet<string>,
  id: string,
): { brep: Brep; report: OffsetCavityReport } | null {
  const detected = detectStackedLoftGrid(body, open);
  if (!detected) return null;
  const { botFace, topFace, nAxis, z0, zK, grid, size } = detected;
  const K = grid.length, M = grid[0].length;
  const openBot = !!(botFace.name && open.has(botFace.name));
  const openTop = !!(topFace.name && open.has(topFace.name));
  const zBotIn = openBot ? z0 : z0 + t;
  const zTopIn = openTop ? zK : zK - t;

  const noHollow = (): never => {
    brepInput(`PARAMETER: [WALL_TOO_THIN] shell: a wall of ${t} mm leaves no hollow inside this body`, undefined, undefined, makeDiagnostic('WALL_TOO_THIN', undefined, 'Use a smaller Wall thickness so an interior cavity remains.', t, undefined, 'mm'));
  };
  if (!(zTopIn - zBotIn > 1e-4 * size)) noHollow();

  // Enforce curvature fold check on every side face before offsetting inward by t.
  for (const row of grid) {
    for (const pe of row) {
      const f = pe.face;
      const lo = isForward(f) ? -t : 0;
      const hi = isForward(f) ? 0 : t;
      thickenFoldCheck(nurbsOf(f), f.name ?? f.id, lo, hi);
    }
  }

  const nu = 7, nv = 7, degU = 3, degV = 3;
  const knotsU = uniformClampedKnots(nu, degU);
  const knotsV = uniformClampedKnots(nv, degV);
  const tauU = greville(knotsU, degU, nu);
  const tauV = greville(knotsV, degV, nv);
  const Au = basisMatrix(knotsU, degU, nu, tauU);
  const Av = basisMatrix(knotsV, degV, nv, tauV);

  // 1. Solve corners V[k][i]
  const V: Point[][] = Array.from({ length: K + 1 }, () => new Array<Point>(M));
  type CornerUV = { bl: [number, number]; br: [number, number]; tl: [number, number]; tr: [number, number] };
  const pUV: CornerUV[][] = Array.from({ length: K }, () =>
    Array.from({ length: M }, () => ({ bl: [0, 0], br: [1, 0], tl: [0, 1], tr: [1, 1] })),
  );
  for (let i = 0; i < M; i++) {
    const iPrev = (i + M - 1) % M;
    const vb = solvePlaneTwoOffsets(grid[0][iPrev], 1, 0, grid[0][i], 0, 0, nAxis, zBotIn, t);
    if (!vb) return null;
    V[0][i] = vb.q;
    pUV[0][iPrev].br = [vb.uA, vb.vA];
    pUV[0][i].bl = [vb.uB, vb.vB];

    const vt = solvePlaneTwoOffsets(grid[K - 1][iPrev], 1, 1, grid[K - 1][i], 0, 1, nAxis, zTopIn, t);
    if (!vt) return null;
    V[K][i] = vt.q;
    pUV[K - 1][iPrev].tr = [vt.uA, vt.vA];
    pUV[K - 1][i].tl = [vt.uB, vt.vB];

    for (let k = 1; k < K; k++) {
      const vm = solveMidCorner(grid[k - 1][iPrev], grid[k - 1][i], grid[k][iPrev], grid[k][i], t);
      if (!vm) return null;
      V[k][i] = vm.q;
      pUV[k - 1][iPrev].tr = [vm.uLoL, vm.vLoL];
      pUV[k - 1][i].tl = [vm.uLoR, vm.vLoR];
      pUV[k][iPrev].br = [vm.uHiL, vm.vHiL];
      pUV[k][i].bl = [vm.uHiR, vm.vHiR];
    }
  }

  // Verify every inner ring preserves positive enclosed 2D area in the cap plane (wall not too thick / inverted).
  const e1 = unit(Math.abs(nAxis[0]) < 0.9 ? cross([1, 0, 0], nAxis) : cross([0, 1, 0], nAxis));
  const e2 = cross(nAxis, e1);
  const ringArea2D = (pts: readonly Point[]): number => {
    let a2 = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      a2 += dot(p, e1) * dot(q, e2) - dot(q, e1) * dot(p, e2);
    }
    return 0.5 * a2;
  };

  // 2. Solve horizontal rings R[k][i][a]
  const R: Point[][][] = Array.from({ length: K + 1 }, () => Array.from({ length: M }, () => new Array<Point>(nu)));
  const uvBot: [number, number][][][] = Array.from({ length: K }, () => Array.from({ length: M }, () => new Array<[number, number]>(nu)));
  const uvTop: [number, number][][][] = Array.from({ length: K }, () => Array.from({ length: M }, () => new Array<[number, number]>(nu)));
  for (let i = 0; i < M; i++) {
    const iNext = (i + 1) % M;
    for (let a = 0; a < nu; a++) {
      const s = tauU[a];
      if (a === 0) { R[0][i][a] = V[0][i]; uvBot[0][i][a] = pUV[0][i].bl; }
      else if (a === nu - 1) { R[0][i][a] = V[0][iNext]; uvBot[0][i][a] = pUV[0][i].br; }
      else {
        const uG = pUV[0][i].bl[0] * (1 - s) + pUV[0][i].br[0] * s;
        const vG = pUV[0][i].bl[1] * (1 - s) + pUV[0][i].br[1] * s;
        const r = solvePlaneSingleOffset(grid[0][i], uG, vG, nAxis, zBotIn, t);
        if (!r) return null;
        R[0][i][a] = r.q; uvBot[0][i][a] = [r.u, r.v];
      }

      if (a === 0) { R[K][i][a] = V[K][i]; uvTop[K - 1][i][a] = pUV[K - 1][i].tl; }
      else if (a === nu - 1) { R[K][i][a] = V[K][iNext]; uvTop[K - 1][i][a] = pUV[K - 1][i].tr; }
      else {
        const uG = pUV[K - 1][i].tl[0] * (1 - s) + pUV[K - 1][i].tr[0] * s;
        const vG = pUV[K - 1][i].tl[1] * (1 - s) + pUV[K - 1][i].tr[1] * s;
        const r = solvePlaneSingleOffset(grid[K - 1][i], uG, vG, nAxis, zTopIn, t);
        if (!r) return null;
        R[K][i][a] = r.q; uvTop[K - 1][i][a] = [r.u, r.v];
      }

      for (let k = 1; k < K; k++) {
        if (a === 0) {
          R[k][i][a] = V[k][i];
          uvTop[k - 1][i][a] = pUV[k - 1][i].tl;
          uvBot[k][i][a] = pUV[k][i].bl;
        } else if (a === nu - 1) {
          R[k][i][a] = V[k][iNext];
          uvTop[k - 1][i][a] = pUV[k - 1][i].tr;
          uvBot[k][i][a] = pUV[k][i].br;
        } else {
          const r = solveRingMiter(grid[k - 1][i], grid[k][i], s, t);
          if (!r) return null;
          R[k][i][a] = r.q;
          uvTop[k - 1][i][a] = [r.uLo, r.vLo];
          uvBot[k][i][a] = [r.uHi, r.vHi];
        }
      }
    }
  }

  for (let k = 0; k <= K; k++) {
    const ringPts: Point[] = [];
    for (let i = 0; i < M; i++) {
      // Reject medial-axis crossover / ring inversion: each inner span chord must keep positive alignment with its outer chord.
      const pe = k < K ? grid[k][i] : grid[K - 1][i];
      const vRef = k < K ? 0 : 1;
      const outerChord = sub(pe.evalRaw(1, vRef).P, pe.evalRaw(0, vRef).P);
      const innerChord = sub(R[k][i][nu - 1], R[k][i][0]);
      if (!(dot(innerChord, outerChord) > 1e-6 * lenSq(outerChord))) noHollow();
      for (let a = 0; a < nu - 1; a++) ringPts.push(R[k][i][a]);
    }
    if (!(ringArea2D(ringPts) > 1e-6 * size * size)) noHollow();
  }

  // 3. Solve vertical seams Mseam[k][i][b]
  const Mseam: Point[][][] = Array.from({ length: K }, () => Array.from({ length: M }, () => new Array<Point>(nv)));
  const uvLeft: [number, number][][][] = Array.from({ length: K }, () => Array.from({ length: M }, () => new Array<[number, number]>(nv)));
  const uvRight: [number, number][][][] = Array.from({ length: K }, () => Array.from({ length: M }, () => new Array<[number, number]>(nv)));
  for (let k = 0; k < K; k++) {
    for (let i = 0; i < M; i++) {
      const iPrev = (i + M - 1) % M;
      const zA = dot(V[k][i], nAxis), zB = dot(V[k + 1][i], nAxis);
      if (!(zB - zA > 1e-6 * size)) noHollow();
      for (let b = 0; b < nv; b++) {
        const s = tauV[b];
        if (b === 0) {
          Mseam[k][i][b] = V[k][i];
          uvRight[k][iPrev][b] = pUV[k][iPrev].br;
          uvLeft[k][i][b] = pUV[k][i].bl;
        } else if (b === nv - 1) {
          Mseam[k][i][b] = V[k + 1][i];
          uvRight[k][iPrev][b] = pUV[k][iPrev].tr;
          uvLeft[k][i][b] = pUV[k][i].tl;
        } else {
          const zT = zA * (1 - s) + zB * s;
          const uA0 = pUV[k][iPrev].br[0] * (1 - s) + pUV[k][iPrev].tr[0] * s;
          const vA0 = pUV[k][iPrev].br[1] * (1 - s) + pUV[k][iPrev].tr[1] * s;
          const uB0 = pUV[k][i].bl[0] * (1 - s) + pUV[k][i].tl[0] * s;
          const vB0 = pUV[k][i].bl[1] * (1 - s) + pUV[k][i].tl[1] * s;
          const r = solvePlaneTwoOffsets(grid[k][iPrev], uA0, vA0, grid[k][i], uB0, vB0, nAxis, zT, t);
          if (!r) return null;
          Mseam[k][i][b] = r.q;
          uvRight[k][iPrev][b] = [r.uA, r.vA];
          uvLeft[k][i][b] = [r.uB, r.vB];
        }
      }
    }
  }

  // 4. Fit inner tensor-product B-spline patches and measure real offset deviation at cell midpoints.
  const innerSurfs: Surface[][] = Array.from({ length: K }, () => new Array<Surface>(M));
  let maxDev = 0;
  for (let k = 0; k < K; k++) {
    for (let i = 0; i < M; i++) {
      const iNext = (i + 1) % M;
      const { bl, br, tl, tr } = pUV[k][i];
      const mapUV = (u: number, v: number, aIdx: number, bIdx: number): [number, number] => {
        const ub = uvBot[k][i][aIdx], ut = uvTop[k][i][aIdx], ul = uvLeft[k][i][bIdx], ur = uvRight[k][i][bIdx];
        const uSrc = (1 - v) * ub[0] + v * ut[0] + (1 - u) * ul[0] + u * ur[0]
          - ((1 - u) * (1 - v) * bl[0] + u * (1 - v) * br[0] + (1 - u) * v * tl[0] + u * v * tr[0]);
        const vSrc = (1 - v) * ub[1] + v * ut[1] + (1 - u) * ul[1] + u * ur[1]
          - ((1 - u) * (1 - v) * bl[1] + u * (1 - v) * br[1] + (1 - u) * v * tl[1] + u * v * tr[1]);
        return [uSrc, vSrc];
      };
      const pts: Point[][] = Array.from({ length: nu }, (_, a) => {
        const u = tauU[a];
        return Array.from({ length: nv }, (_, b) => {
          const v = tauV[b];
          if (b === 0) return R[k][i][a];
          if (b === nv - 1) return R[k + 1][i][a];
          if (a === 0) return Mseam[k][i][b];
          if (a === nu - 1) return Mseam[k][iNext][b];
          const [uSrc, vSrc] = mapUV(u, v, a, b);
          return grid[k][i].evalOffset(uSrc, vSrc, t).Q;
        });
      });
      const surf = fitTensorBspline(pts, knotsU, degU, knotsV, degV, Au, Av, `${id}_in_s${k}_${i}`);
      if (!surf) return null;
      innerSurfs[k][i] = surf;
      const evSurf = surfaceEvaluator(surf);
      for (let a = 0; a + 1 < nu; a++) {
        for (let b = 0; b + 1 < nv; b++) {
          const um = 0.5 * (tauU[a] + tauU[a + 1]), vm = 0.5 * (tauV[b] + tauV[b + 1]);
          const qFit = evSurf(um, vm);
          const uSrc = 0.5 * (mapUV(tauU[a], tauV[b], a, b)[0] + mapUV(tauU[a + 1], tauV[b + 1], a + 1, b + 1)[0]);
          const vSrc = 0.5 * (mapUV(tauU[a], tauV[b], a, b)[1] + mapUV(tauU[a + 1], tauV[b + 1], a + 1, b + 1)[1]);
          const [pu, pv] = projectToPatchOffset(grid[k][i], qFit, uSrc, vSrc, t);
          const d = dist(qFit, grid[k][i].evalOffset(pu, pv, t).Q);
          if (d > maxDev) maxDev = d;
        }
      }
    }
  }

  // 5. Assemble watertight B-Rep directly (no 3D NURBS Booleans!).
  const innerEdgeName = (a: string, b: string, suffix = ''): string => `${[a, b].sort().join('|')}${suffix}`;
  const remapOuterEdgeName = (name: string | undefined): string | undefined => {
    if (!name || (!openBot && !openTop)) return name;
    const suffixMatch = name.match(/(#\d+)$/);
    const suffix = suffixMatch ? suffixMatch[1] : '';
    const base = suffix ? name.slice(0, -suffix.length) : name;
    const parts = base.split('|');
    if (parts.length !== 2) return name;
    let changed = false;
    const mapped = parts.map(part => {
      if (openBot && botFace.name && part === botFace.name) {
        changed = true;
        return `${id}.open.bottom`;
      }
      if (openTop && topFace.name && part === topFace.name) {
        changed = true;
        return `${id}.open.top`;
      }
      return part;
    });
    return changed ? `${mapped.sort().join('|')}${suffix}` : name;
  };
  const innerVerts: { id: string; point: Point }[] = [];
  const innerEdges: { id: string; name: string; curve: Curve; vertices: [string, string] }[] = [];
  for (let k = 0; k <= K; k++) for (let i = 0; i < M; i++) innerVerts.push({ id: `${id}_iv_${k}_${i}`, point: V[k][i] });
  for (let k = 0; k <= K; k++) for (let i = 0; i < M; i++) {
    const iNext = (i + 1) % M;
    const S = k < K ? innerSurfs[k][i] : innerSurfs[K - 1][i];
    const c = isoCurve(S, 'u', k < K ? 0 : 1, `${id}_ir_${k}_${i}`);
    const edgeName = k === 0
      ? innerEdgeName(`${id}.in.s0.side${i}`, openBot ? `${id}.open.bottom` : `${id}.in.bottom`)
      : k === K
        ? innerEdgeName(`${id}.in.s${K - 1}.side${i}`, openTop ? `${id}.open.top` : `${id}.in.top`)
        : innerEdgeName(`${id}.in.s${k - 1}.side${i}`, `${id}.in.s${k}.side${i}`);
    innerEdges.push({ id: `${id}_ir_${k}_${i}`, name: edgeName, curve: c, vertices: [`${id}_iv_${k}_${i}`, `${id}_iv_${k}_${iNext}`] });
  }
  for (let k = 0; k < K; k++) for (let i = 0; i < M; i++) {
    const c = isoCurve(innerSurfs[k][i], 'v', 0, `${id}_il_${k}_${i}`);
    const edgeName = innerEdgeName(`${id}.in.s${k}.side${(i + M - 1) % M}`, `${id}.in.s${k}.side${i}`, M <= 2 ? `#${i}` : '');
    innerEdges.push({ id: `${id}_il_${k}_${i}`, name: edgeName, curve: c, vertices: [`${id}_iv_${k}_${i}`, `${id}_iv_${k + 1}_${i}`] });
  }

  const shiftedCapSurface = (cap: BrepFace, deltaAlongAxis: number, sid: string): Surface => {
    const s = nurbsOf(cap);
    return { ...s, id: sid, controlPoints: s.controlPoints.map(row => row.map(p => addScaled(p, nAxis, deltaAlongAxis))) };
  };

  const report: OffsetCavityReport = {
    deviationMM: maxDev,
    targetMM: 1e-6 * size,
    faces: K * M + (openBot ? 0 : 1) + (openTop ? 0 : 1),
    minRadiusMM: Infinity,
  };

  // Closed shell (no open faces): build inner cavity as a standalone closed solid and embed via withCavities.
  if (!openBot && !openTop) {
    const cavFaces: BrepFaceInput[] = [];
    for (let k = 0; k < K; k++) for (let i = 0; i < M; i++) {
      const iNext = (i + 1) % M;
      cavFaces.push({
        id: `${id}_cf_${k}_${i}`,
        name: `${id}.in.s${k}.side${i}`,
        surface: innerSurfs[k][i],
        sense: 'forward',
        loops: [brepOuterLoop([
            brepUse(`${id}_ir_${k}_${i}`, 'forward'),
            brepUse(`${id}_il_${k}_${iNext}`, 'forward'),
            brepUse(`${id}_ir_${k + 1}_${i}`, 'reversed'),
            brepUse(`${id}_il_${k}_${i}`, 'reversed'),
          ])],
      });
    }
    cavFaces.push({
      id: `${id}_cbot`,
      name: `${id}.in.bottom`,
      surface: shiftedCapSurface(botFace, t, `${id}_cbot_s`),
      sense: botFace.sense,
      loops: [brepOuterLoop(Array.from({ length: M }, (_, i) => (brepUse(`${id}_ir_0_${M - 1 - i}`, 'reversed'))))],
    });
    cavFaces.push({
      id: `${id}_ctop`,
      name: `${id}.in.top`,
      surface: shiftedCapSurface(topFace, -t, `${id}_ctop_s`),
      sense: topFace.sense,
      loops: [brepOuterLoop(Array.from({ length: M }, (_, i) => (brepUse(`${id}_ir_${K}_${i}`, 'forward'))))],
    });
    const cavity = buildBrep({
      source: { family: 'shell', id: `${id}_cav` },
      vertices: innerVerts,
      edges: innerEdges,
      bodies: [brepSolidBody(`${id}_cav`, [{ id: `${id}_cav_s`, closed: true, faces: cavFaces }])],
    });
    const out = withCavities(body, cavity, { family: 'shell', id });
    if (!checkBrepStrict(out).valid) return null;
    return { brep: out, report };
  }

  // Open shell (top, bottom, or both opened): stitch outer kept faces, inner reversed cavity, and annular planar cap(s).
  const loops = indexById(body.loops), coedges = indexById(body.coedges);
  const vertices = [...body.vertices.map(v => ({ id: v.id, point: v.point, tolerance: v.tolerance })), ...innerVerts];
  const edges = [
    ...body.edges.map(e => {
      const remapped = remapOuterEdgeName(e.name);
      return { id: e.id, curve: e.curve, vertices: [e.vertices[0], e.vertices[1]] as [string, string], tolerance: e.tolerance, ...(remapped ? { name: remapped } : {}) };
    }),
    ...innerEdges,
  ];
  const faces: BrepFaceInput[] = [];

  for (const f of body.faces) {
    if (f.name && open.has(f.name)) continue;
    faces.push({
      id: f.id,
      surface: f.surface as Surface,
      sense: f.sense,
      ...(f.name ? { name: f.name } : {}),
      loops: f.loops.map((lid): BrepLoopInput => {
        const l = loops.get(lid)!;
        return { kind: l.kind, uses: l.coedges.map(cid => { const c = coedges.get(cid)!; return { edge: c.edge, sense: c.sense }; }) };
      }),
    });
  }

  for (let k = 0; k < K; k++) for (let i = 0; i < M; i++) {
    const iNext = (i + 1) % M;
    faces.push({
      id: `${id}_if_${k}_${i}`,
      name: `${id}.in.s${k}.side${i}`,
      surface: innerSurfs[k][i],
      sense: 'reversed',
      loops: [brepOuterLoop([
          brepUse(`${id}_il_${k}_${i}`, 'forward'),
          brepUse(`${id}_ir_${k + 1}_${i}`, 'forward'),
          brepUse(`${id}_il_${k}_${iNext}`, 'reversed'),
          brepUse(`${id}_ir_${k}_${i}`, 'reversed'),
        ])],
    });
  }

  if (!openBot) {
    faces.push({
      id: `${id}_floor`,
      name: `${id}.in.bottom`,
      surface: shiftedCapSurface(botFace, t, `${id}_floor_s`),
      sense: flipSense(botFace.sense),
      loops: [brepOuterLoop(Array.from({ length: M }, (_, i) => (brepUse(`${id}_ir_0_${i}`, 'forward'))))],
    });
  } else {
    const origOuter = loops.get(botFace.loops[0])!;
    faces.push({
      id: `${id}_bot_rim`,
      name: `${id}.open.bottom`,
      surface: botFace.surface as Surface,
      sense: botFace.sense,
      loops: [
        brepOuterLoop(origOuter.coedges.map(cid => { const c = coedges.get(cid)!; return { edge: c.edge, sense: c.sense }; })),
        brepInnerLoop(Array.from({ length: M }, (_, i) => (brepUse(`${id}_ir_0_${i}`, 'forward')))),
      ],
    });
  }

  if (!openTop) {
    faces.push({
      id: `${id}_ceil`,
      name: `${id}.in.top`,
      surface: shiftedCapSurface(topFace, -t, `${id}_ceil_s`),
      sense: flipSense(topFace.sense),
      loops: [brepOuterLoop(Array.from({ length: M }, (_, i) => (brepUse(`${id}_ir_${K}_${M - 1 - i}`, 'reversed'))))],
    });
  } else {
    const origOuter = loops.get(topFace.loops[0])!;
    faces.push({
      id: `${id}_top_rim`,
      name: `${id}.open.top`,
      surface: topFace.surface as Surface,
      sense: topFace.sense,
      loops: [
        brepOuterLoop(origOuter.coedges.map(cid => { const c = coedges.get(cid)!; return { edge: c.edge, sense: c.sense }; })),
        brepInnerLoop(Array.from({ length: M }, (_, i) => (brepUse(`${id}_ir_${K}_${M - 1 - i}`, 'reversed')))),
      ],
    });
  }

  const out = buildBrep({
    source: { family: 'shell', id },
    vertices,
    edges,
    bodies: [{ id, kind: 'solid', shells: [{ id: `${id}_s`, closed: true, faces }] }],
  });
  if (!checkBrepStrict(out).valid) return null;
  const origVol = brepMassProperties(body, 1).volume;
  const outVol = brepMassProperties(out, 1).volume;
  if (!(outVol > 0) || !(origVol - outVol > 1e-6 * origVol)) noHollow();
  return { brep: out, report };
}
