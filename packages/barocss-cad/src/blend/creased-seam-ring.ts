// Single-ring C2-blended rolling-ball fillet tool for closed convex multi-patch loops
// whose adjacent curved side patches are G1 at the shared planar rim edge but have a
// subtle convex crease below the rim (e.g., smooth loft from rounded rectangle to circle).
import { type Brep, type BrepFace } from '../brep/brep-core.js';
import { curveDomain, evaluateCurve, evaluateSurface } from '../core/math.js';
import { add, cross, dist, dot, len, neg, scale, sub, unit } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Point, Surface } from '../types.js';
import { chainPath, invertOn, loftTool, normalOn, sectionOf, solveStation, type FilletReport, type Section, type Station } from './rolling-ball.js';
import { contactsOf, sideOf, strictlyInside, type Side } from './rolling-ball-chain.js';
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
): CreasedSeamConvexRing | null {
  const m = loop.length;
  if (m < 3 || !Number.isFinite(radius) || !(radius > 0)) return null;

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

  // 2. Collect curved side faces and verify convexity + shared vertical seam edges.
  const sides: Side[] = [];
  for (let k = 0; k < m; k++) {
    const uses = usesOf.get(loop[k].e.id);
    if (!uses || uses.length !== 2) return null;
    const sideUse = uses.find(u => u.face.id !== sharedPlane!.id);
    const planeUse = uses.find(u => u.face.id === sharedPlane!.id);
    if (!sideUse || !planeUse || sideUse.geometry.kind === 'plane') return null;
    sides.push(sideOf(body, sideUse.face, false, scaleMM));
  }

  const sTop = sideOf(body, sharedPlane, false, scaleMM);
  const path = chainPath(loop.map(l => ({ curve: l.e.curve, reversed: l.reversed })), true);
  const L = path.length;
  if (!Number.isFinite(L) || !(L > 1e-6)) return null;

  // Verify convexity at the start of loop[0].
  const startPt = path.at(0);
  const uvTop0 = invertOn(sTop.sheet, startPt.X);
  const nPlane = normalOn(sTop.sheet, uvTop0[0], uvTop0[1]);
  const pPlane0 = evaluateSurface(sharedPlane.surface as Surface, uvTop0[0], uvTop0[1]);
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

  const g = 0.05 * radius;
  const seamData: SeamBridge[] = [];
  const maxCreaseCos = Math.cos((10 * Math.PI) / 180);
  // Require at least one seam to exhibit a genuine sub-rim normal crease (> 0.05 deg) so
  // truly smooth multi-patch rims continue through the standard rolling-ball solver untouched.
  const minCreaseCos = Math.cos((0.05 * Math.PI) / 180);
  let hasSubRimCrease = false;

  // 3. Locate exact seam exit/entry stations (sL, sR) and build shared seam bridge sections.
  for (let k = 0; k < m; k++) {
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
    const seamEdge = body.edges.find(e => {
      const fids = (usesOf.get(e.id) ?? []).map(u => u.face.id);
      return fids.length === 2 && fids.includes(A.face.id) && fids.includes(Anext.face.id);
    });
    if (!seamEdge) return null;

    const atL = path.at(sMid % L);
    let stL = solveStation(
      A.sheet, -1, sTop.sheet, -1, radius, atL.X, atL.t,
      invertOn(A.sheet, atL.X), invertOn(sTop.sheet, atL.X), scaleMM,
    );
    if (!stL || !strictlyInside(A, stL.uvA) || !strictlyInside(sTop, stL.uvB)) return null;
    let lo = sMid;
    let hi = sEnd + Math.min(0.45 * spanNext, 2 * radius);
    for (let i = 0; i < 60; i++) {
      const mid = 0.5 * (lo + hi);
      const p = path.at(((mid % L) + L) % L);
      const st = solveStation(A.sheet, -1, sTop.sheet, -1, radius, p.X, p.t, stL.uvA, stL.uvB, scaleMM);
      if (st && strictlyInside(A, st.uvA) && strictlyInside(sTop, st.uvB)) {
        lo = mid;
        stL = st;
      } else {
        hi = mid;
      }
    }
    const sL = lo;

    const atR = path.at(((sNextMid % L) + L) % L);
    let stR = solveStation(
      Anext.sheet, -1, sTop.sheet, -1, radius, atR.X, atR.t,
      invertOn(Anext.sheet, atR.X), invertOn(sTop.sheet, atR.X), scaleMM,
    );
    if (!stR || !strictlyInside(Anext, stR.uvA) || !strictlyInside(sTop, stR.uvB)) return null;
    lo = sEnd - Math.min(0.45 * spanPrev, 2 * radius);
    hi = sNextMid;
    for (let i = 0; i < 60; i++) {
      const mid = 0.5 * (lo + hi);
      const p = path.at(((mid % L) + L) % L);
      const st = solveStation(Anext.sheet, -1, sTop.sheet, -1, radius, p.X, p.t, stR.uvA, stR.uvB, scaleMM);
      if (st && strictlyInside(Anext, st.uvA) && strictlyInside(sTop, st.uvB)) {
        hi = mid;
        stR = st;
      } else {
        lo = mid;
      }
    }
    const sR = hi;

    // Only bridge genuine subtle creases (normals within 10 deg and narrow seam offset).
    const pAmid = scale(add(stL.pA, stR.pA), 0.5);
    const pAseam = closestPointOnCurve(seamEdge.curve, pAmid);
    const uvOnPrev = invertOn(A.sheet, pAseam);
    const uvOnNext = invertOn(Anext.sheet, pAseam);
    const nAL = normalOn(A.sheet, uvOnPrev[0], uvOnPrev[1]);
    const nAR = normalOn(Anext.sheet, uvOnNext[0], uvOnNext[1]);
    const seamDot = dot(nAL, nAR);
    if (!(seamDot >= maxCreaseCos)) return null;
    if (seamDot < minCreaseCos) hasSubRimCrease = true;
    if (dist(stL.pA, stR.pA) > 0.25 * radius || dist(stL.pB, stR.pB) > 0.25 * radius) return null;

    const nAavg = unit(add(nAL, nAR));
    const pBmid = scale(add(stL.pB, stR.pB), 0.5);
    const pBpl = sub(pBmid, scale(nPlane, dot(sub(pBmid, pPlane0), nPlane)));
    const cMid = scale(add(stL.c, stR.c), 0.5);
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
    const sec = sectionOf(stSeam, -1, -1, radius, g);
    if (!sec) return null;
    seamData.push({ sL, sR, stL, stR, pAseam, pBpl, c: cMid, nAavg, sec, uvOnPrev, uvOnNext });
  }
  if (!hasSubRimCrease) return null;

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
      const prevSeam = seamData[(k + m - 1) % m];
      const nextSeam = seamData[k];
      const side = sides[k];
      let a0 = prevSeam.sR;
      const a1 = nextSeam.sL;
      if (a0 > a1) a0 -= L;
      if (!(a1 - a0 > 1e-6)) {
        failed = true;
        break;
      }

      cuts.push(sections.length / 2);
      sections.push(prevSeam.sec);

      const dUv0: readonly [number, number] = [prevSeam.uvOnNext[0] - prevSeam.stR.uvA[0], prevSeam.uvOnNext[1] - prevSeam.stR.uvA[1]];
      const dUv1: readonly [number, number] = [nextSeam.uvOnPrev[0] - nextSeam.stL.uvA[0], nextSeam.uvOnPrev[1] - nextSeam.stL.uvA[1]];
      const dPB0 = sub(prevSeam.pBpl, prevSeam.stR.pB);
      const dPB1 = sub(nextSeam.pBpl, nextSeam.stL.pB);
      const dC0 = sub(prevSeam.c, prevSeam.stR.c);
      const dC1 = sub(nextSeam.c, nextSeam.stL.c);
      const dN0 = sub(prevSeam.nAavg, normalOn(side.sheet, prevSeam.stR.uvA[0], prevSeam.stR.uvA[1]));
      const dN1 = sub(nextSeam.nAavg, normalOn(side.sheet, nextSeam.stL.uvA[0], nextSeam.stL.uvA[1]));

      let prev = prevSeam.stR;
      for (let j = 1; j < n; j++) {
        const f = j / n;
        const s = a0 + (a1 - a0) * f;
        const p = path.at(((s % L) + L) % L);
        const st = solveStation(side.sheet, -1, sTop.sheet, -1, radius, p.X, p.t, prev.uvA, prev.uvB, scaleMM);
        if (!st || !strictlyInside(side, st.uvA) || !strictlyInside(sTop, st.uvB)) {
          failed = true;
          break;
        }
        prev = st;

        const w0 = quinticFade(f, 0.5);
        const w1 = quinticFade(1 - f, 0.5);
        let sec: Section | null;
        if (w0 > 0 || w1 > 0) {
          const uA = Math.min(side.sheet.u1, Math.max(side.sheet.u0, st.uvA[0] + w0 * dUv0[0] + w1 * dUv1[0]));
          const vA = Math.min(side.sheet.v1, Math.max(side.sheet.v0, st.uvA[1] + w0 * dUv0[1] + w1 * dUv1[1]));
          const pA = evaluateSurface(side.face.surface as Surface, uA, vA);
          const pB = add(st.pB, add(scale(dPB0, w0), scale(dPB1, w1)));
          const pBproj = sub(pB, scale(nPlane, dot(sub(pB, pPlane0), nPlane)));
          const cPt = add(st.c, add(scale(dC0, w0), scale(dC1, w1)));
          const nA = unit(add(normalOn(side.sheet, uA, vA), add(scale(dN0, w0), scale(dN1, w1))));
          sec = sectionOf({ ...st, pA, pB: pBproj, c: cPt, nA, nB: nPlane }, -1, -1, radius, g);
        } else {
          sec = sectionOf(st, -1, -1, radius, g);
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

    const { brep, report, contactFaces, contactStations, patchDeviations } = loftTool(sections, id, cuts, true, 48);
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
