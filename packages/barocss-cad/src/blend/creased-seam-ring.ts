// Single-ring C2-blended rolling-ball fillet tool for closed convex multi-patch loops
// whose adjacent curved side patches are G1 at the shared planar rim edge but have a
// subtle convex crease below the rim (e.g., smooth loft from rounded rectangle to circle).
import { type Brep, type BrepFace } from '../brep/brep-core.js';
import { makeDiagnostic } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, cross, dist, dot, len, neg, reject3, scale, sub, unit } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Point, XY } from '../types.js';
import { refuseFillet } from './fillet-section.js';
import { chainPath, invertOn, loftTool, normalOn, pointOn, sectionOf, solveStation, type EndPlane, type FilletReport, type Section, type Station } from './rolling-ball.js';
import { contactsOf, pastSignedDistance, sideOf, strictlyInside, type Side } from './rolling-ball-chain.js';
import type { Edge } from './edge-finish-diagnostics.js';
import type { Use } from './edge-finish-reach.js';

export interface CreasedSeamConvexRing {
  readonly brep: Brep;
  readonly convex: true;
  readonly contactFaces: string[];
  readonly sides: string[];
  readonly report: FilletReport;
}

interface SeamBridge {
  readonly sL: number;
  readonly sR: number;
  readonly stL: Station;
  readonly stR: Station;
  readonly pAseam: Point;
  readonly pBpl: Point;
  readonly c: Point;
  readonly nAavg: Point;
  readonly sec: Section;
  readonly uvOnPrev: readonly [number, number];
  readonly uvOnNext: readonly [number, number];
}

function quinticFade(t: number, band: number): number {
  if (t >= band) return 0;
  if (t <= 0) return 1;
  const x = t / band;
  return 1 - x * x * x * (10 + x * (-15 + 6 * x));
}

function closestPointOnCurve(curve: Edge['curve'], target: Point): Point {
  const [et0, et1] = curveDomain(curve);
  const span = et1 - et0;
  const samples = 200;
  let bestT = et1;
  let bestD = Infinity;
  for (let i = 0; i <= samples; i++) {
    const t = et0 + (span * i) / samples;
    const d = dist(evaluateCurve(curve, t), target);
    if (d < bestD) {
      bestD = d;
      bestT = t;
    }
  }
  let lo = Math.max(et0, bestT - span / (samples * 0.5));
  let hi = Math.min(et1, bestT + span / (samples * 0.5));
  for (let i = 0; i < 60; i++) {
    const t1 = lo + (hi - lo) / 3;
    const t2 = hi - (hi - lo) / 3;
    if (dist(evaluateCurve(curve, t1), target) < dist(evaluateCurve(curve, t2), target)) hi = t2;
    else lo = t1;
  }
  return evaluateCurve(curve, 0.5 * (lo + hi));
}

/**
 * Builds a single closed watertight rolling-ball tool for a convex closed multi-patch loop
 * meeting a single shared planar face when adjacent curved side patches share an exact vertical
 * seam edge with a subtle crease (<= 10 deg) below the rim.
 *
 * Each stretch solves exact rolling-ball stations on `(side[k], sharedPlane)` and applies a
 * C2 quintic UV-preserving seam bridge across the narrow neighborhood of each vertical seam so
 * every contact curve lies strictly on its own face (contact <= tolMM) with zero inter-strip
 * grazing boolean intersections. Returns `null` if the loop does not match or tight tolerances
 * cannot be met.
 */
export function tryBuildCreasedSeamConvexRing(
  body: Brep,
  loop: readonly { readonly e: Edge; readonly reversed: boolean }[],
  usesOf: ReadonlyMap<string, Use[]>,
  radius: number,
  id: string,
  scaleMM: number,
  openOptions?: { readonly past: readonly (EndPlane | null)[] },
): CreasedSeamConvexRing | null {
  const closed = !openOptions;
  const m = loop.length;
  if (m < (closed ? 3 : 2) || !Number.isFinite(radius) || !(radius > 0)) return null;

  // 1. Identify the single shared planar face across every edge in the loop.
  const firstUses = usesOf.get(loop[0].e.id);
  if (!firstUses || firstUses.length !== 2) return null;
  let sharedPlane: BrepFace | null = null;
  for (const u of firstUses) {
    if (u.geometry.kind !== 'plane') continue;
    if (loop.every(item => (usesOf.get(item.e.id) ?? []).some(x => x.face.id === u.face.id))) {
      sharedPlane = u.face;
      break;
    }
  }
  if (!sharedPlane) return null;

  // 2. Collect side faces (curved and/or planar walls, requiring at least one curved wall) and verify convexity.
  const sides: Side[] = [];
  const sideUses: Use[] = [];
  let hasCurvedSide = false;
  for (let k = 0; k < m; k++) {
    const uses = usesOf.get(loop[k].e.id);
    if (!uses || uses.length !== 2) return null;
    const sideUse = uses.find(u => u.face.id !== sharedPlane!.id);
    const planeUse = uses.find(u => u.face.id === sharedPlane!.id);
    if (!sideUse || !planeUse) return null;
    if (sideUse.geometry.kind !== 'plane') hasCurvedSide = true;
    const extendSide = !closed && (k === 0 || k === m - 1);
    sides.push(sideOf(body, sideUse.face, extendSide, scaleMM));
    sideUses.push(sideUse);
  }
  if (!hasCurvedSide) return null;

  const sTop = sideOf(body, sharedPlane, !closed, scaleMM);
  const path = chainPath(loop.map(l => ({ curve: l.e.curve, reversed: l.reversed })), closed);
  const L = path.length;
  if (!Number.isFinite(L) || !(L > 1e-6)) return null;

  // Verify convexity at the start of loop[0].
  const startPt = path.at(0);
  const uvTop0 = invertOn(sTop.sheet, startPt.X);
  const nPlane = normalOn(sTop.sheet, uvTop0[0], uvTop0[1]);
  const pPlane0 = pointOn(sTop.sheet, uvTop0[0], uvTop0[1]);
  const uvSide0 = invertOn(sides[0].sheet, startPt.X);
  const nSide0 = normalOn(sides[0].sheet, uvSide0[0], uvSide0[1]);
  const u0 = usesOf.get(loop[0].e.id)!;
  const sideUse0 = u0.find(u => u.face.id !== sharedPlane!.id)!;
  const planeUse0 = u0.find(u => u.face.id === sharedPlane!.id)!;
  const t0Dir = loop[0].reversed ? neg(startPt.t) : startPt.t;
  const wA0 = cross(nSide0, sideUse0.sense === 'forward' ? t0Dir : neg(t0Dir));
  const wB0 = cross(nPlane, planeUse0.sense === 'forward' ? t0Dir : neg(t0Dir));
  if (!(len(wA0) > 1e-12 && len(wB0) > 1e-12)) return null;
  if (!(dot(unit(wA0), nPlane) < -1e-6 && dot(unit(wB0), nSide0) < -1e-6)) return null;

  const g = (closed ? 0.05 : 0.25) * radius;
  // Detect equal-radius convex corner cylinders orthogonal to `sharedPlane` (r === R from vertical-first Wave 0, #6078):
  // their planar contact collapses to one exact pole `axisPt` on `sharedPlane`, enabling exact spherical octant patches.
  // Refuse strictly oversized radii (r > R) immediately so `solveStation` never builds an inverted horn-torus tool.
  const eqCylPole: ({ readonly axisPt: Point; readonly axis: Point; readonly center: Point; readonly r: number; readonly uvTop: XY } | null)[] = sideUses.map((su, k) => {
    const geo = su.geometry;
    if (geo.kind !== 'cylinder' || geo.out !== 1) return null;
    const ax = unit(geo.a), dn = dot(ax, nPlane);
    if (Math.abs(dn) < 1 - 1e-6) return null;
    if (radius > geo.r + 1e-6 * Math.max(1, radius)) {
      const en = loop[k].e.name ?? loop[k].e.id;
      const rad = +geo.r.toFixed(6);
      refuseFillet(
        'RADIUS_EXCEEDS_FACE',
        `edge ${en}: a fillet of ${+radius.toFixed(6)} mm exceeds the ${rad} mm adjacent arc radius (max fillet radius <= ${rad} mm)`,
        makeDiagnostic('RADIUS_EXCEEDS_FACE', [en], `Use a fillet radius at most ${rad} mm.`, +radius.toFixed(6), rad, 'mm', undefined, { safeMax: rad, circleRadiusMM: rad }),
      );
    }
    if (Math.abs(geo.r - radius) > 1e-6 * Math.max(1, radius)) return null;
    const axisPt = add(geo.c, scale(ax, dot(sub(pPlane0, geo.c), nPlane) / dn));
    const center = sub(axisPt, scale(nPlane, radius));
    return { axisPt, axis: ax, center, r: geo.r, uvTop: invertOn(sTop.sheet, axisPt) };
  });
  const edgePaths = loop.map(l => chainPath([{ curve: l.e.curve, reversed: l.reversed }], false));
  // Precompute exact C2 osculating-circle end continuations per edge so tilted-wall stations extending slightly
  // past sLocal = 0 or eLen never cross a rim tangent kink on an adjacent edge (#5839, #6078).
  const edgeEndJets = edgePaths.map(ep => {
    const eLen = ep.length;
    const h = Math.min(1e-3, eLen * 0.01);
    const p0 = ep.at(0), p1 = ep.at(eLen);
    const k0 = h > 1e-9 ? reject3(scale(sub(ep.at(h).t, p0.t), 1 / h), p0.t) : ([0, 0, 0] as Point);
    const k1 = h > 1e-9 ? reject3(scale(sub(p1.t, ep.at(eLen - h).t), 1 / h), p1.t) : ([0, 0, 0] as Point);
    return { eLen, p0, p1, k0, k1 };
  });
  const evalOsculating = (p: { readonly X: Point; readonly t: Point }, kVec: Point, ds: number): { readonly X: Point; readonly t: Point } => {
    const kap = len(kVec);
    if (kap > 1e-9) {
      const eN = scale(kVec, 1 / kap);
      const th = kap * ds;
      const X = add(p.X, add(scale(p.t, Math.sin(th) / kap), scale(eN, (1 - Math.cos(th)) / kap)));
      const t = unit(add(scale(p.t, Math.cos(th)), scale(eN, Math.sin(th))));
      return { X, t };
    }
    return { X: add(p.X, scale(p.t, ds)), t: p.t };
  };
  const solveForSide = (k: number, s: number, seedA?: XY, seedB?: XY): Station | null => {
    const sEdgeStart = path.starts[k];
    const ep = edgePaths[k];
    const ej = edgeEndJets[k];
    const eLen = ej.eLen;
    // Evaluate X and tangent t strictly on edge k's own single-edge path (with C2 osculating continuation
    // when sLocal extends slightly past 0 or eLen) so boundary queries never experience a cross-seam tangent jump.
    let sLocal = closed ? (((s % L) + L) % L) - sEdgeStart : s - sEdgeStart;
    if (closed) {
      if (sLocal < -L * 0.5) sLocal += L;
      if (sLocal > L * 0.5) sLocal -= L;
    }
    const p = sLocal < 0
      ? evalOsculating(ej.p0, ej.k0, sLocal)
      : sLocal > eLen
        ? evalOsculating(ej.p1, ej.k1, sLocal - eLen)
        : ep.at(sLocal);
    const pole = eqCylPole[k];
    if (pole) {
      const rad = reject3(sub(p.X, pole.axisPt), pole.axis);
      const rl = len(rad);
      if (!(rl > 1e-9)) return null;
      const nA = scale(rad, 1 / rl);
      const pA = add(pole.center, scale(nA, pole.r));
      const uvA = invertOn(sides[k].sheet, pA, seedA);
      return { pA, pB: pole.axisPt, c: pole.center, uvA, uvB: pole.uvTop, nA, nB: nPlane, X: p.X, t: p.t };
    }
    const A = sides[k];
    return solveStation(A.sheet, -1, sTop.sheet, -1, radius, p.X, p.t, seedA ?? invertOn(A.sheet, p.X), seedB ?? invertOn(sTop.sheet, p.X), scaleMM);
  };
  const seamData: SeamBridge[] = [];
  const maxCreaseCos = Math.cos(((closed ? 10 : 15) * Math.PI) / 180);
  // Require at least one seam to exhibit a genuine sub-rim normal crease (> 0.05 deg) so
  // truly smooth multi-patch rims continue through the standard rolling-ball solver untouched.
  const minCreaseCos = Math.cos((0.05 * Math.PI) / 180);
  let hasSubRimCrease = false;

  // 3. Locate exact seam exit/entry stations (sL, sR) and build shared seam bridge sections.
  const seamCount = closed ? m : m - 1;
  // Fast pre-check: locate every shared seam edge once and verify at least one seam actually has a sub-rim
  // normal crease (> 0.05 deg) before running the expensive 60-step rolling-ball bisection across all seams (#6232).
  const seamEdges: Edge[] = [];
  for (let k = 0; k < seamCount; k++) {
    const A = sides[k], Anext = sides[(k + 1) % m];
    const seamEdge = body.edges.find(e => {
      const fids = (usesOf.get(e.id) ?? []).map(u => u.face.id);
      return fids.length === 2 && fids.includes(A.face.id) && fids.includes(Anext.face.id);
    });
    if (!seamEdge) return null;
    seamEdges.push(seamEdge);
  }
  if (!eqCylPole.some(Boolean)) {
    let anyCrease = false;
    for (let k = 0; k < seamCount && !anyCrease; k++) {
      const A = sides[k], Anext = sides[(k + 1) % m];
      const [et0, et1] = curveDomain(seamEdges[k].curve);
      for (const f of [0.01, 0.05, 0.2, 0.5, 0.8, 0.95, 0.99]) {
        const pt = evaluateCurve(seamEdges[k].curve, et0 + (et1 - et0) * f);
        const nL = normalOn(A.sheet, ...invertOn(A.sheet, pt));
        const nR = normalOn(Anext.sheet, ...invertOn(Anext.sheet, pt));
        if (dot(nL, nR) < minCreaseCos) { anyCrease = true; break; }
      }
    }
    if (!anyCrease) return null;
  }
  for (let k = 0; k < seamCount; k++) {
    const nextIdx = (k + 1) % m;
    const sStart = path.starts[k];
    const sEnd = k + 1 < m ? path.starts[k + 1] : L;
    const sNextEnd = k + 2 < m ? path.starts[k + 2] : k + 1 < m ? L : L + path.starts[1];
    const sMid = 0.5 * (sStart + sEnd);
    const sNextMid = 0.5 * (sEnd + sNextEnd);
    const spanPrev = sEnd - sStart;
    const spanNext = sNextEnd - sEnd;
    if (!(spanPrev > 1e-6 && spanNext > 1e-6)) return null;

    const A = sides[k];
    const Anext = sides[nextIdx];
    const seamEdge = seamEdges[k];

    const isG1Rim = dot(edgePaths[k].at(edgePaths[k].length).t, edgePaths[nextIdx].at(0).t) >= 1 - 1e-4;
    const nAEndL = normalOn(A.sheet, ...invertOn(A.sheet, edgePaths[k].at(edgePaths[k].length).X));
    const nAStartR = normalOn(Anext.sheet, ...invertOn(Anext.sheet, edgePaths[nextIdx].at(0).X));
    const allowPastEndL = isG1Rim && Math.abs(dot(nAEndL, nPlane)) > 1e-3;
    const allowPastEndR = isG1Rim && Math.abs(dot(nAStartR, nPlane)) > 1e-3;

    let sL: number, stL: Station;
    if (eqCylPole[k] || eqCylPole[nextIdx]) {
      sL = sEnd;
      const st = solveForSide(k, sEnd);
      if (!st) return null;
      stL = st;
    } else {
      const st0 = solveForSide(k, sMid);
      if (!st0 || !strictlyInside(A, st0.uvA) || !strictlyInside(sTop, st0.uvB)) return null;
      stL = st0;
      let lo = sMid;
      let hi = allowPastEndL ? sEnd + 0.45 * spanNext : sEnd;
      for (let i = 0; i < 60; i++) {
        const mid = 0.5 * (lo + hi);
        const st = solveForSide(k, mid, stL.uvA, stL.uvB);
        if (st && strictlyInside(A, st.uvA) && strictlyInside(sTop, st.uvB)) {
          lo = mid;
          stL = st;
        } else {
          hi = mid;
        }
      }
      sL = lo;
    }

    let sR: number, stR: Station;
    if (eqCylPole[k] || eqCylPole[nextIdx]) {
      sR = sEnd;
      const st = solveForSide(nextIdx, sEnd);
      if (!st) return null;
      stR = st;
    } else {
      const st0 = solveForSide(nextIdx, sNextMid);
      if (!st0 || !strictlyInside(Anext, st0.uvA) || !strictlyInside(sTop, st0.uvB)) return null;
      stR = st0;
      let lo = allowPastEndR ? sEnd - 0.45 * spanPrev : sEnd;
      let hi = sNextMid;
      for (let i = 0; i < 60; i++) {
        const mid = 0.5 * (lo + hi);
        const st = solveForSide(nextIdx, mid, stR.uvA, stR.uvB);
        if (st && strictlyInside(Anext, st.uvA) && strictlyInside(sTop, st.uvB)) {
          hi = mid;
          stR = st;
        } else {
          lo = mid;
        }
      }
      sR = hi;
    }

    // Only bridge genuine subtle creases (normals within 10 deg and narrow seam offset).
    const poleSeam = eqCylPole[k] ?? eqCylPole[nextIdx];
    const pAmid = scale(add(stL.pA, stR.pA), 0.5);
    const pAseam = closestPointOnCurve(seamEdge.curve, pAmid);
    const uvOnPrev = invertOn(A.sheet, pAseam);
    const uvOnNext = invertOn(Anext.sheet, pAseam);
    const nAL = normalOn(A.sheet, uvOnPrev[0], uvOnPrev[1]);
    const nAR = normalOn(Anext.sheet, uvOnNext[0], uvOnNext[1]);
    const seamDot = dot(nAL, nAR);
    if (!(seamDot >= maxCreaseCos)) return null;
    if (seamDot < minCreaseCos) hasSubRimCrease = true;
    const maxSeamOff = (closed ? 0.25 : 0.3) * radius;
    if (dist(stL.pA, stR.pA) > maxSeamOff || dist(stL.pB, stR.pB) > maxSeamOff) return null;

    const nAavg = unit(add(nAL, nAR));
    const pBmid = scale(add(stL.pB, stR.pB), 0.5);
    const pBpl = poleSeam ? poleSeam.axisPt : sub(pBmid, scale(nPlane, dot(sub(pBmid, pPlane0), nPlane)));
    const cMid = poleSeam ? poleSeam.center : scale(add(stL.c, stR.c), 0.5);
    const sBridge = 0.5 * (sL + sR);
    const stSeam: Station = {
      ...stL,
      pA: pAseam,
      pB: pBpl,
      c: cMid,
      nA: nAavg,
      nB: nPlane,
      X: path.at(((sBridge % L) + L) % L).X,
    };
    const poleGrowB = poleSeam ? unit(add(nPlane, scale(nAavg, 0.5))) : undefined;
    const sec = sectionOf(stSeam, -1, -1, radius, g, undefined, poleGrowB);
    if (!sec) return null;
    seamData.push({ sL, sR, stL, stR, pAseam, pBpl, c: cMid, nAavg, sec, uvOnPrev, uvOnNext });
  }
  if (!hasSubRimCrease && !eqCylPole.some(Boolean)) return null;

  // 3b. For open chains, march outer ends past any convex miter / end planes so the Boolean trims cleanly.
  let sStartOpen = 0;
  let sEndOpen = L;
  if (!closed) {
    const midPt = path.at(L * 0.5).X;
    for (const endIdx of [0, 1] as const) {
      const plane = openOptions.past[endIdx];
      if (!plane) continue;
      const edgeIdx = endIdx === 0 ? 0 : m - 1;
      const away = dot(plane.n, sub(midPt, plane.o)) < 0 ? plane.n : neg(plane.n);
      const endObj = { o: plane.o, n: away, surface: plane.surface };
      const stepH = Math.max(0.25 * radius, 0.1);
      const sgn = endIdx === 0 ? -1 : 1;
      const baseS = endIdx === 0 ? 0 : L;
      let prevSt = solveForSide(edgeIdx, baseS);
      if (!prevSt) return null;
      let cleared = false;
      for (let step = 1; step <= 64; step++) {
        const x = baseS + sgn * step * stepH;
        const st = solveForSide(edgeIdx, x, prevSt.uvA, prevSt.uvB);
        if (!st) return null;
        const sec = sectionOf(st, -1, -1, radius, g);
        if (!sec) return null;
        prevSt = st;
        if ([...sec.corners, sec.mid].every(p => pastSignedDistance(endObj, p) > 1e-9 * scaleMM)) {
          if (endIdx === 0) sStartOpen = x; else sEndOpen = x;
          cleared = true;
          break;
        }
      }
      if (!cleared) return null;
    }
  }

  // 4. Adaptively refine station counts per stretch until tight contact & section tolerances are met.
  const maxEdgeTol = loop.reduce((acc, item) => Math.max(acc, item.e.tolerance ?? 0), 0);
  const tolMM = 0.25 * 10 * linearToleranceMM(scaleMM);
  const secTolMM = Math.max(40 * tolMM, 10 * maxEdgeTol);
  const stretchCounts = Array<number>(m).fill(16);

  for (let tries = 0; tries < 8; tries++) {
    const totalStations = stretchCounts.reduce((acc, c) => acc + c, 0);
    if (totalStations > 4096) break;
    const sections: Section[] = [];
    const cuts: number[] = [];
    let failed = false;

    for (let k = 0; k < m; k++) {
      const n = stretchCounts[k];
      const prevSeam = closed ? seamData[(k + m - 1) % m] : (k > 0 ? seamData[k - 1] : null);
      const nextSeam = closed ? seamData[k] : (k < m - 1 ? seamData[k] : null);
      const side = sides[k];
      let a0 = prevSeam ? prevSeam.sR : sStartOpen;
      const a1 = nextSeam ? nextSeam.sL : sEndOpen;
      if (closed && a0 > a1) a0 -= L;
      if (!(a1 - a0 > 1e-6)) {
        failed = true;
        break;
      }

      cuts.push(sections.length / 2);
      let prev: Station;
      if (prevSeam) {
        sections.push(prevSeam.sec);
        prev = prevSeam.stR;
      } else {
        const st0 = solveForSide(k, a0);
        const sec0 = st0 ? sectionOf(st0, -1, -1, radius, g) : null;
        if (!st0 || !sec0) { failed = true; break; }
        sections.push(sec0);
        prev = st0;
      }

      const dUv0: readonly [number, number] = prevSeam ? [prevSeam.uvOnNext[0] - prevSeam.stR.uvA[0], prevSeam.uvOnNext[1] - prevSeam.stR.uvA[1]] : [0, 0];
      const dUv1: readonly [number, number] = nextSeam ? [nextSeam.uvOnPrev[0] - nextSeam.stL.uvA[0], nextSeam.uvOnPrev[1] - nextSeam.stL.uvA[1]] : [0, 0];
      const dPB0 = prevSeam ? sub(prevSeam.pBpl, prevSeam.stR.pB) : ([0, 0, 0] as Point);
      const dPB1 = nextSeam ? sub(nextSeam.pBpl, nextSeam.stL.pB) : ([0, 0, 0] as Point);
      const dC0 = prevSeam ? sub(prevSeam.c, prevSeam.stR.c) : ([0, 0, 0] as Point);
      const dC1 = nextSeam ? sub(nextSeam.c, nextSeam.stL.c) : ([0, 0, 0] as Point);
      const dN0 = prevSeam ? sub(prevSeam.nAavg, normalOn(side.sheet, prevSeam.stR.uvA[0], prevSeam.stR.uvA[1])) : ([0, 0, 0] as Point);
      const dN1 = nextSeam ? sub(nextSeam.nAavg, normalOn(side.sheet, nextSeam.stL.uvA[0], nextSeam.stL.uvA[1])) : ([0, 0, 0] as Point);

      const isPoleSide = !!eqCylPole[k];
      const prevIsPole = !!prevSeam && !!eqCylPole[(k + m - 1) % m];
      const nextIsPole = !!nextSeam && !!eqCylPole[(k + 1) % m];
      const lastOpen = !closed && k === m - 1;
      for (let j = 1; j < n + (lastOpen ? 1 : 0); j++) {
        const f = j / n;
        const s = a0 + (a1 - a0) * f;
        const st = solveForSide(k, s, prev.uvA, prev.uvB);
        const insideSpan = closed || (s >= 0 && s <= L);
        if (!st || (!isPoleSide && insideSpan && (!strictlyInside(side, st.uvA) || !strictlyInside(sTop, st.uvB)))) {
          failed = true;
          break;
        }
        prev = st;

        const w0 = isPoleSide || !prevSeam ? 0 : quinticFade(f, 0.5);
        const w1 = isPoleSide || !nextSeam ? 0 : quinticFade(1 - f, 0.5);
        let growB: Point | undefined;
        if (isPoleSide) {
          growB = unit(add(nPlane, scale(st.nA, 0.5)));
        } else if ((prevIsPole && w0 > 0) || (nextIsPole && w1 > 0)) {
          let gVec = nPlane;
          if (prevIsPole && prevSeam && w0 > 0) gVec = add(gVec, scale(prevSeam.nAavg, 0.5 * w0));
          if (nextIsPole && nextSeam && w1 > 0) gVec = add(gVec, scale(nextSeam.nAavg, 0.5 * w1));
          growB = unit(gVec);
        }
        let sec: Section | null;
        if (w0 > 0 || w1 > 0) {
          const uA = Math.min(side.sheet.u1, Math.max(side.sheet.u0, st.uvA[0] + w0 * dUv0[0] + w1 * dUv1[0]));
          const vA = Math.min(side.sheet.v1, Math.max(side.sheet.v0, st.uvA[1] + w0 * dUv0[1] + w1 * dUv1[1]));
          const pA = pointOn(side.sheet, uA, vA);
          const pB = add(st.pB, add(scale(dPB0, w0), scale(dPB1, w1)));
          const pBproj = sub(pB, scale(nPlane, dot(sub(pB, pPlane0), nPlane)));
          const cPt = add(st.c, add(scale(dC0, w0), scale(dC1, w1)));
          const nA = unit(add(normalOn(side.sheet, uA, vA), add(scale(dN0, w0), scale(dN1, w1))));
          sec = sectionOf({ ...st, pA, pB: pBproj, c: cPt, nA, nB: nPlane }, -1, -1, radius, g, undefined, growB);
        } else {
          sec = sectionOf(st, -1, -1, radius, g, undefined, growB);
        }
        if (!sec) {
          failed = true;
          break;
        }
        sections.push(sec);
      }
      if (failed) break;
    }
    if (failed) return null;

    const { brep, report, contactFaces, contactStations, patchDeviations } = loftTool(sections, id, cuts, closed, 48);
    const { contact, turn, patchContacts } = contactsOf(brep, id, sides, [sTop], []);
    if (contact <= tolMM && report.maxDeviationMM <= secTolMM) {
      return {
        brep,
        convex: true,
        contactFaces,
        sides: [...sides.map(sd => sd.face.name ?? sd.face.id), sTop.face.name ?? sTop.face.id],
        report: {
          edges: loop.map(l => l.e.name ?? l.e.id),
          stations: sections.length,
          patches: report.patches,
          contact,
          section: report.maxDeviationMM,
          ball: 0,
          normal: (turn * 180) / Math.PI,
        },
      };
    }

    const stretchWorst = new Array<number>(m).fill(0);
    for (let p = 0; p < contactStations.length; p++) {
      const halfIdx = contactStations[p] / 2;
      let sk = m - 1;
      for (let k = 0; k + 1 < cuts.length; k++) {
        if (halfIdx >= cuts[k] && halfIdx < cuts[k + 1]) { sk = k; break; }
      }
      const pw = Math.max((patchContacts[p] ?? 0) / tolMM, (patchDeviations[p] ?? 0) / secTolMM);
      if (pw > stretchWorst[sk]) stretchWorst[sk] = pw;
    }
    if (stretchWorst.some(w => w > 1)) {
      for (let k = 0; k < m; k++) {
        if (stretchWorst[k] > 1) {
          const factor = Math.max(1.25, 1.15 * stretchWorst[k] ** 0.25);
          stretchCounts[k] = Math.max(stretchCounts[k] + 2, 2 * Math.ceil((stretchCounts[k] * factor) / 2));
        }
      }
    } else {
      for (let k = 0; k < m; k++) stretchCounts[k] *= 2;
    }
  }

  return null;
}
