import type { Brep, BrepFace } from '../brep/brep-core.js';
import type { Geo } from './edge-finish-reach.js';
import { cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { ProfileSegmentInput } from '../brep/profile-loop-core.js';
import type { Point, XY } from '../types.js';

export type { XY };

export interface DownstreamFaceInfo {
  readonly face: BrepFace;
  readonly normal: Point;
  readonly origin: Point;
  readonly concave: boolean;
  /** Unit in-plane direction pointing INTO the downstream face away from the far boundary edge. */
  readonly wDownstream: Point;
  /** Conservative reach of the downstream face along `wDownstream` away from the far edge. */
  readonly reachDownstream: number;
}

export interface CliffSideInfo {
  readonly face: BrepFace;
  readonly geometry: Geo;
  readonly w: Point;
  readonly n: Point;
}

export interface CliffSectionResult {
  readonly profile: ProfileSegmentInput[];
  readonly tags: string[];
  readonly marker: XY;
  readonly narrowIndex: 0 | 1;
  readonly wideIndex: 0 | 1;
  readonly wideContact: number;
  readonly growth: number;
}

const dot2 = (a: XY, b: XY): number => a[0] * b[0] + a[1] * b[1];
const sub2 = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];
const add2 = (a: XY, b: XY): XY => [a[0] + b[0], a[1] + b[1]];
const scale2 = (v: XY, k: number): XY => [v[0] * k, v[1] * k];
const cross2 = (a: XY, b: XY): number => a[0] * b[1] - a[1] * b[0];
const unit2 = (v: XY): XY => {
  const l = Math.hypot(v[0], v[1]);
  return [v[0] / l, v[1] / l];
};

function signedArea(pts: readonly XY[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

/**
 * Inspect the planar face across `narrowFace`'s far boundary edge (parallel to `edge` at distance `wNarrow`).
 * Returns downstream plane geometry, convexity/concavity of the far corner, and reach into the downstream face.
 */
export function findDownstreamPlanarFace(
  body: Brep,
  edge: Brep['edges'][number],
  narrowFace: BrepFace,
  sNarrowW: Point,
  wNarrow: number,
  geom: (fid: string) => Geo,
  scaleMM: number,
): DownstreamFaceInfo | null {
  if (!Number.isFinite(wNarrow) || !(wNarrow > 0)) return null;
  const tol = Math.max(1e-5, 1e-4 * scaleMM);
  const edgePts = edge.curve.controlPoints;
  const e0 = edgePts[0];
  const e1 = edgePts[edgePts.length - 1];
  const eDir = len(sub(e1, e0)) > 1e-9 ? unit(sub(e1, e0)) : ([1, 0, 0] as Point);

  const loopFace = new Map<string, string>();
  for (const lp of body.loops) loopFace.set(lp.id, lp.face);
  const coedgesByEdge = new Map<string, { faceId: string; sense: 'forward' | 'reversed' }[]>();
  for (const co of body.coedges) {
    const fid = loopFace.get(co.loop);
    if (!fid) continue;
    let list = coedgesByEdge.get(co.edge);
    if (!list) { list = []; coedgesByEdge.set(co.edge, list); }
    list.push({ faceId: fid, sense: co.sense });
  }
  const verts = new Map<string, Point>();
  for (const v of body.vertices) verts.set(v.id, v.point);
  const faceById = new Map<string, BrepFace>();
  for (const f of body.faces) faceById.set(f.id, f);

  for (const other of body.edges) {
    if (other.id === edge.id) continue;
    // Guard against curved boundary edges whose chord happens to align with the filleted straight edge (#3646).
    if (other.curve.degree !== 1 || other.curve.controlPoints.length !== 2) continue;
    const uses = coedgesByEdge.get(other.id);
    if (!uses || uses.length !== 2) continue;
    const idxNarrow = uses.findIndex(u => u.faceId === narrowFace.id);
    if (idxNarrow < 0) continue;
    const beyondUse = uses[1 - idxNarrow];
    const v0 = verts.get(other.vertices[0]);
    const v1 = verts.get(other.vertices[1]);
    if (!v0 || !v1) continue;
    const mid: Point = [(v0[0] + v1[0]) / 2, (v0[1] + v1[1]) / 2, (v0[2] + v1[2]) / 2];
    const d = sub(mid, e0);
    const alongPerp = dot(d, sNarrowW);
    if (Math.abs(alongPerp - wNarrow) > tol) continue;
    const oRaw = sub(v1, v0);
    const oLen = len(oRaw);
    if (!(oLen > 1e-9)) continue;
    const oDir = scale(oRaw, 1 / oLen);
    if (Math.abs(dot(oDir, eDir)) < 0.99) continue;
    const gBeyond = geom(beyondUse.faceId);
    if (gBeyond.kind !== 'plane') continue;
    const beyondFace = faceById.get(beyondUse.faceId);
    if (!beyondFace) continue;

    const tCo = beyondUse.sense === 'forward' ? oDir : scale(oDir, -1);
    const rawW = cross(gBeyond.n, tCo);
    if (!(len(rawW) > 1e-9)) continue;
    const wDownstream = unit(rawW);

    // Measure conservative reach of `beyondFace` along `wDownstream` away from `other`.
    let maxReach = 0;
    let minHoleReach = Infinity;
    const otherVerts = new Set(other.vertices);
    const loopById = new Map(body.loops.map(l => [l.id, l]));
    const coById = new Map(body.coedges.map(c => [c.id, c]));
    const edgeById = new Map(body.edges.map(x => [x.id, x]));
    for (const lid of beyondFace.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const co = coById.get(cid);
        if (!co) continue;
        const ed = edgeById.get(co.edge);
        if (!ed || ed.id === other.id) continue;
        for (const cp of ed.curve.controlPoints) {
          const proj = dot(sub(cp, mid), wDownstream);
          if (lp.kind === 'inner') {
            if (proj > tol && proj < minHoleReach) minHoleReach = proj;
          } else if (!otherVerts.has(ed.vertices[0]) || !otherVerts.has(ed.vertices[1])) {
            if (proj > maxReach) maxReach = proj;
          }
        }
      }
    }
    // Check opposing outer edges not sharing endpoints with `other` for exact minimum reach.
    let minOuterReach = Infinity;
    for (const lid of beyondFace.loops) {
      const lp = loopById.get(lid);
      if (!lp || lp.kind !== 'outer') continue;
      for (const cid of lp.coedges) {
        const co = coById.get(cid);
        if (!co) continue;
        const ed = edgeById.get(co.edge);
        if (!ed || ed.id === other.id) continue;
        if (ed.vertices.some(vid => otherVerts.has(vid))) continue;
        for (const cp of ed.curve.controlPoints) {
          const proj = dot(sub(cp, mid), wDownstream);
          if (proj > tol && proj < minOuterReach) minOuterReach = proj;
        }
      }
    }
    const reachDownstream = Math.min(
      Number.isFinite(minOuterReach) ? minOuterReach : (maxReach > tol ? maxReach : Infinity),
      minHoleReach,
    );
    return {
      face: beyondFace,
      normal: gBeyond.n,
      origin: gBeyond.o,
      concave: dot(gBeyond.n, sNarrowW) < -1e-6,
      wDownstream,
      reachDownstream,
    };
  }
  return null;
}

/**
 * Inspect whether an adjacent face across `narrowFace` at distance `wNarrow` from the filleted edge forms
 * a concave solid wall/ledge (true) or a convex free cliff edge (false).
 */
export function isCliffEndConcave(
  body: Brep,
  edge: Brep['edges'][number],
  narrowFace: BrepFace,
  sNarrowW: Point,
  wNarrow: number,
  geom: (fid: string) => Geo,
  scaleMM: number,
): boolean {
  return findDownstreamPlanarFace(body, edge, narrowFace, sNarrowW, wNarrow, geom, scaleMM)?.concave ?? false;
}

/**
 * Solve a 2D rolling-ball cliff fillet section where side `wideIndex` keeps tangency (G1) and side
 * `narrowIndex` terminates smoothly at its sharp opposite boundary edge (`P_cliff` at setback `wNarrow`),
 * keeping the far edge (`keepTopEdge`) intact or rolling smoothly over a narrow step (`rollOver`).
 */
export function solveCliffSection(
  origin2: XY,
  s0W: XY,
  s0N: XY,
  s1W: XY,
  s1N: XY,
  w0: number,
  w1: number,
  radius: number,
  convex: boolean,
  concaveAtCliff0: boolean,
  concaveAtCliff1: boolean,
  tol: number,
  allowSingleSideExceed: boolean,
): CliffSectionResult | null {
  if (!allowSingleSideExceed) return null;

  const alpha = Math.acos(Math.max(-1, Math.min(1, dot2(s0W, s1W))));
  const back = radius / Math.tan(alpha / 2);

  const over0 = back > w0 + tol;
  const over1 = back > w1 + tol;
  if (!over0 && !over1) return null;
  if (over0 && over1) return null;

  const narrowIndex: 0 | 1 = over0 ? 0 : 1;
  const wideIndex: 0 | 1 = narrowIndex === 0 ? 1 : 0;

  const wWideLimit = wideIndex === 0 ? w0 : w1;
  const wNarrow = narrowIndex === 0 ? w0 : w1;
  const concaveBeyondCliff = narrowIndex === 0 ? concaveAtCliff0 : concaveAtCliff1;

  const wideW = wideIndex === 0 ? s0W : s1W;
  const wideN = wideIndex === 0 ? s0N : s1N;
  const narrowW = narrowIndex === 0 ? s0W : s1W;
  const narrowN = narrowIndex === 0 ? s0N : s1N;

  // Express P_cliff relative to origin2 in basis (wideW, wideN):
  const pCliff = add2(origin2, scale2(narrowW, wNarrow));
  const relCliff = sub2(pCliff, origin2);
  const pw = dot2(relCliff, wideW);
  const pn = dot2(relCliff, wideN);
  const dn = convex ? -radius : radius;
  const dv = dn - pn;
  const disc = radius * radius - dv * dv;
  if (!(disc > tol * tol)) return null;

  const root = Math.sqrt(disc);
  // Evaluate quadratic contact roots `[pw + root, pw - root]` and select the geometrically valid branch
  // whose fillet arc bridges across `origin2` on the proper solid/air side (at acute corners `pw > root`,
  // `pw - root` places the rolling ball on the wrong side of `pCliff`, producing an inverted section, #3646).
  const sideSign = convex ? -1 : 1;
  const normalSign = convex ? 1 : -1;
  let chosen: {
    readonly tWide: number;
    readonly centre: XY;
    readonly contactWide: XY;
    readonly arcDir: 'ccw' | 'cw';
    readonly a1: number;
    readonly marker: XY;
  } | null = null;
  for (const cand of [pw + root, pw - root]) {
    if (!(cand > tol && cand <= wWideLimit + tol)) continue;
    const cCand = add2(origin2, add2(scale2(wideW, cand), scale2(wideN, dn)));
    const cwCand = add2(origin2, scale2(wideW, cand));
    const uCand = unit2(sub2(cwCand, cCand));
    const vCand = unit2(sub2(pCliff, cCand));
    // Valid branch must face `origin2` (`pw - cand < 0`, i.e., `cand > pw`) and exit `F_narrow` with
    // outward radial normal aligned with `narrowN` (convex) or inward against `narrowN` (concave).
    if (dot2(sub2(pCliff, cCand), wideW) >= -tol) continue;
    if (normalSign * dot2(vCand, narrowN) <= -tol) continue;
    const dirCand: 'ccw' | 'cw' = cross2(uCand, vCand) > 0 ? 'ccw' : 'cw';
    const a0Cand = Math.atan2(uCand[1], uCand[0]);
    const a1Cand = Math.atan2(vCand[1], vCand[0]);
    let sweepCand = dirCand === 'ccw' ? a1Cand - a0Cand : a0Cand - a1Cand;
    while (sweepCand < 0) sweepCand += 2 * Math.PI;
    while (sweepCand > 2 * Math.PI) sweepCand -= 2 * Math.PI;
    if (!(sweepCand > 1e-6 && sweepCand < Math.PI)) continue;
    const aMidCand = dirCand === 'ccw' ? a0Cand + sweepCand / 2 : a0Cand - sweepCand / 2;
    const mCand: XY = [cCand[0] + radius * Math.cos(aMidCand), cCand[1] + radius * Math.sin(aMidCand)];
    // Arc midpoint must lie strictly on the solid side (convex cut) or air side (concave fill) of both support faces.
    if (sideSign * dot2(sub2(mCand, origin2), wideN) <= tol) continue;
    if (sideSign * dot2(sub2(mCand, origin2), narrowN) <= tol) continue;
    chosen = { tWide: cand, centre: cCand, contactWide: cwCand, arcDir: dirCand, a1: a1Cand, marker: mCand };
    break;
  }
  if (!chosen) return null;

  const { tWide, centre, contactWide, arcDir, a1, marker } = chosen;

  const growth = Math.max(tol * 20, Math.min(radius * 0.2, wNarrow * 0.2, tWide * 0.2, 0.25));
  const dirWide = convex ? wideN : scale2(wideN, -1);
  const dirNarrow = convex ? narrowN : scale2(narrowN, -1);

  const rawPts: XY[] = [];
  let endCliffPoint: XY = pCliff;

  if (convex) {
    // Difference tool sits OUTSIDE body (between +wideN and +narrowN):
    // wideContact -> out along +wideN -> corner (+wideN, +narrowN) -> cliff back in.
    const corner = add2(origin2, add2(scale2(dirWide, growth), scale2(dirNarrow, growth)));
    const pWideOut = add2(contactWide, scale2(dirWide, growth));
    if (concaveBeyondCliff) {
      // Keep the far corner strictly in air above the concave beyond face (no cut below pCliff).
      const cliffOut = add2(pCliff, add2(scale2(dirNarrow, growth), scale2(dirWide, growth * 0.25)));
      rawPts.push(contactWide, pWideOut, corner, cliffOut, pCliff);
      endCliffPoint = pCliff;
    } else {
      // Convex cliff beyond: extend slightly past pCliff along arc tangent (into air outside F_narrow) so Boolean never pinches at vertex.
      const dTheta = Math.min(0.06, (growth * 0.5) / radius);
      const aExt = arcDir === 'ccw' ? a1 + dTheta : a1 - dTheta;
      const pArcExt: XY = [centre[0] + radius * Math.cos(aExt), centre[1] + radius * Math.sin(aExt)];
      const cliffOut = add2(pArcExt, scale2(dirNarrow, growth));
      rawPts.push(contactWide, pWideOut, corner, cliffOut, pArcExt);
      endCliffPoint = pArcExt;
    }
  } else {
    // Union tool sits INSIDE body near corner: terminate cleanly at pCliff on the cliff edge and step
    // diagonally inside the step body (`dirNarrow` & `-wideN`) so no face protrudes into air or coplanar.
    const corner = add2(origin2, add2(scale2(dirWide, growth), scale2(dirNarrow, growth)));
    const pWideIn = add2(contactWide, scale2(dirWide, growth));
    const pNarrowIn = add2(pCliff, add2(scale2(dirNarrow, growth), scale2(dirWide, growth * 0.25)));
    rawPts.push(contactWide, pWideIn, corner, pNarrowIn, pCliff);
    endCliffPoint = pCliff;
  }

  // Note segment 0..(rawPts.length-2) are lines ending at rawPts[rawPts.length - 1] (= endCliffPoint);
  // final segment is the arc from endCliffPoint back to contactWide!
  // Check CCW orientation of polygon before returning (reversed if CW).
  const polyApprox: XY[] = [...rawPts, marker];
  const ccw = signedArea(polyApprox) > 0;
  let profile: ProfileSegmentInput[];
  if (ccw) {
    profile = [
      ...rawPts.slice(0, -1).map(start => ({ kind: 'line' as const, start })),
      { kind: 'arc', start: endCliffPoint, center: centre, direction: arcDir === 'ccw' ? 'cw' : 'ccw' },
    ];
  } else {
    const revLines = [...rawPts].reverse();
    // Arc runs from contactWide -> endCliffPoint in arcDir, followed by revLines[1..]
    profile = [
      { kind: 'arc', start: contactWide, center: centre, direction: arcDir },
      ...revLines.slice(0, -1).map(start => ({ kind: 'line' as const, start })),
    ];
  }

  const tags = profile.map((seg, idx) => seg.kind === 'arc' ? 'f' : `t${idx}`);
  return {
    profile,
    tags,
    marker,
    narrowIndex,
    wideIndex,
    wideContact: tWide,
    growth,
  };
}

function buildLinearOverflowProfile(
  pts: readonly XY[],
  bevelSegmentIndex: number,
): { readonly profile: ProfileSegmentInput[]; readonly tags: string[] } {
  const n = pts.length;
  const ccw = signedArea(pts) > 0;
  if (ccw) {
    const profile: ProfileSegmentInput[] = pts.map(start => ({ kind: 'line' as const, start }));
    const tags = pts.map((_, i) => (i === bevelSegmentIndex ? 'f' : `t${i}`));
    return { profile, tags };
  }
  // Reversing a polygon reverses segment k (pts[k] -> pts[k+1]) to run from pts[k+1] -> pts[k].
  const revPts: XY[] = [];
  const revBevelIdx = n - 1 - ((bevelSegmentIndex + 1) % n);
  for (let i = n - 1; i >= 0; i--) revPts.push(pts[i]);
  // Check: in revPts, index j holds pts[n - 1 - j]; segment j runs pts[n-1-j] -> pts[n-2-j].
  // The reversed bevel segment runs from pts[(bevel+1)%n] to pts[bevel], so its start index in revPts is n - 1 - ((bevel+1)%n).
  const profile: ProfileSegmentInput[] = revPts.map(start => ({ kind: 'line' as const, start }));
  const tags = revPts.map((_, i) => (i === revBevelIdx ? 'f' : `t${i}`));
  return { profile, tags };
}

/**
 * Solve a 2D smooth face-consumption chamfer overflow section when one leg exceeds a narrow strip/ledge
 * (`d_narrow > w_narrow`) while the opposite side fits cleanly on the wide face.
 *
 * Handles:
 *  - Convex chamfer over convex far edge (prior bevel, thin plate, narrow ledge): consumes the narrow face
 *    and intersects the exact chamfer plane cleanly with the downstream face `F_next`.
 *  - Convex chamfer over concave far edge (stepped riser above a shelf): consumes the riser down to the shelf
 *    plane and extends the shelf cleanly inward to the chamfer intersection without cutting below the shelf.
 *  - Concave chamfer over convex far edge (inner corner below a narrow step): consumes the riser up to the
 *    extended step-top plane without protruding above it.
 */
export function solveChamferOverflowSection(
  origin2: XY,
  s0W: XY,
  s0N: XY,
  s1W: XY,
  s1N: XY,
  w0: number,
  w1: number,
  d0: number,
  d1: number,
  convex: boolean,
  down0: { readonly n: XY; readonly w: XY; readonly reach: number; readonly concave: boolean } | null,
  down1: { readonly n: XY; readonly w: XY; readonly reach: number; readonly concave: boolean } | null,
  tol: number,
): CliffSectionResult | null {
  const over0 = d0 > w0 + tol;
  const over1 = d1 > w1 + tol;
  if (!over0 && !over1) return null;
  if (over0 && over1) return null;

  const narrowIndex: 0 | 1 = over0 ? 0 : 1;
  const wideIndex: 0 | 1 = narrowIndex === 0 ? 1 : 0;
  const down = narrowIndex === 0 ? down0 : down1;
  if (!down) return null;

  const wWide = wideIndex === 0 ? w0 : w1;
  const wNarrow = narrowIndex === 0 ? w0 : w1;
  const dWide = wideIndex === 0 ? d0 : d1;
  const dNarrow = narrowIndex === 0 ? d0 : d1;
  if (!(dWide > tol && dWide < wWide - tol)) return null;

  const wideW = wideIndex === 0 ? s0W : s1W;
  const wideN = wideIndex === 0 ? s0N : s1N;
  const narrowW = narrowIndex === 0 ? s0W : s1W;
  const narrowN = narrowIndex === 0 ? s0N : s1N;

  const aWide = add2(origin2, scale2(wideW, dWide));
  const aNarrowVirt = add2(origin2, scale2(narrowW, dNarrow));
  const chVec = sub2(aNarrowVirt, aWide);
  if (!(Math.hypot(chVec[0], chVec[1]) > tol)) return null;
  const chDir = unit2(chVec);
  const pCliff = add2(origin2, scale2(narrowW, wNarrow));

  // Intersect exact chamfer line aWide + s * chDir with downstream plane dot(X - pCliff, down.n) = 0.
  const denom = dot2(chDir, down.n);
  if (Math.abs(denom) < 1e-6) return null;
  const sHit = dot2(sub2(pCliff, aWide), down.n) / denom;
  if (!(sHit > tol)) return null;
  const qHit = add2(aWide, scale2(chDir, sHit));

  const growth = Math.max(tol * 20, Math.min(Math.max(dWide, wNarrow) * 0.25, wNarrow * 0.4, dWide * 0.4, 0.5));
  const marker: XY = [0.5 * (aWide[0] + qHit[0]), 0.5 * (aWide[1] + qHit[1])];

  if (convex && !down.concave) {
    // Subcase 1: Convex chamfer over convex far edge (prior bevel, thin plate, narrow convex ledge).
    const tDown = dot2(sub2(qHit, pCliff), down.w);
    if (!(tDown > tol && tDown < down.reach - tol)) return null;
    // Chamfer line must exit into air across down.n at qHit and across wideN at aWide.
    const exitDown = dot2(chDir, down.n);
    const exitWide = dot2(scale2(chDir, -1), wideN);
    if (exitDown <= 1e-6 || exitWide <= 1e-6) return null;

    // Push outward parallel to F_wide and F_next so the quad strictly encloses both origin2 and pCliff
    // while protruding only ~growth outside the solid on every non-chamfer boundary.
    const pExtWide = add2(aWide, scale2(chDir, -growth));
    const pExtNext = add2(qHit, scale2(chDir, growth));
    const downOutNarrow = Math.max(0.1, dot2(scale2(down.w, -1), narrowN));
    const wideOutNarrow = Math.max(0.1, dot2(scale2(wideW, -1), narrowN));
    const extCliff = growth * (1 + Math.max(0, -dot2(chDir, narrowN) / downOutNarrow));
    const extOrig = growth * (1 + Math.max(0, -dot2(scale2(chDir, -1), narrowN) / wideOutNarrow));
    const pOutCliff = add2(pExtNext, scale2(down.w, -(tDown + extCliff)));
    const pOutOrig = add2(pExtWide, scale2(wideW, -(dWide + extOrig)));
    const pts: XY[] = [pExtWide, pExtNext, pOutCliff, pOutOrig];
    if (Math.abs(signedArea(pts)) <= tol * tol) return null;
    const { profile, tags } = buildLinearOverflowProfile(pts, 0);
    return { profile, tags, marker, narrowIndex, wideIndex, wideContact: dWide, growth };
  }

  if (convex && down.concave) {
    // Subcase 2: Convex chamfer over concave shelf (e.g. narrow step riser sitting on a wider base shelf).
    // Clip the cutting wedge cleanly at the shelf plane so the shelf extends seamlessly inward to qHit.
    const tBehind = dot2(sub2(qHit, pCliff), down.w);
    if (!(tBehind < -tol)) return null;
    // Ensure qHit stays strictly within the wide face span.
    const wideSpanAtHit = dot2(sub2(qHit, origin2), wideW);
    if (!(wideSpanAtHit > tol && wideSpanAtHit < wWide - tol)) return null;

    const pExtWide = add2(aWide, scale2(chDir, -growth));
    const pShelfOut = add2(pCliff, scale2(down.w, Math.min(growth, down.reach * 0.5)));
    const shelfHeight = Math.max(dot2(sub2(pExtWide, pCliff), down.n), wNarrow) + growth;
    const pAirCorner = add2(pShelfOut, scale2(down.n, shelfHeight));
    const pts: XY[] = [pExtWide, qHit, pShelfOut, pAirCorner];
    if (Math.abs(signedArea(pts)) <= tol * tol) return null;
    const { profile, tags } = buildLinearOverflowProfile(pts, 0);
    return { profile, tags, marker, narrowIndex, wideIndex, wideContact: dWide, growth };
  }

  if (!convex && !down.concave) {
    // Subcase 3: Concave chamfer over convex far edge (inner corner below a narrow step riser).
    // Fill cleanly up to the extended step-top plane (flush at qHit) without protruding above it.
    const tOut = dot2(sub2(qHit, pCliff), down.w);
    if (!(tOut < -tol)) return null;
    const inset = Math.min(growth, wNarrow * 0.35, dWide * 0.35, down.reach * 0.35);
    if (!(inset > tol)) return null;

    const pTopIn = add2(pCliff, scale2(down.w, inset));
    const pBaseIn = add2(origin2, add2(scale2(wideN, -inset), scale2(narrowN, -inset)));
    const pWideIn = add2(aWide, scale2(wideN, -inset));
    // Flush on wide face from aWide -> qHit (bevel), flush on step-top qHit -> pTopIn, buried inside body along pBaseIn -> pWideIn.
    const pts: XY[] = [aWide, qHit, pTopIn, pBaseIn, pWideIn];
    if (Math.abs(signedArea(pts)) <= tol * tol) return null;
    const { profile, tags } = buildLinearOverflowProfile(pts, 0);
    return { profile, tags, marker, narrowIndex, wideIndex, wideContact: dWide, growth };
  }

  return null;
}

/**
 * Solve a true G1-tangent smooth face-consumption fillet section when a rolling-ball fillet exceeds a narrow
 * oblique strip (e.g. a prior chamfer bevel) and rolls smoothly onto the non-parallel downstream face `F_next`,
 * consuming the narrow strip completely and yielding an exact analytic circular cylinder tangent to both `F_wide` and `F_next`.
 */
export function solveSmoothFilletOverflowSection(
  origin2: XY,
  s0W: XY,
  s0N: XY,
  s1W: XY,
  s1N: XY,
  w0: number,
  w1: number,
  radius: number,
  convex: boolean,
  down0: { readonly n: XY; readonly w: XY; readonly reach: number; readonly concave: boolean } | null,
  down1: { readonly n: XY; readonly w: XY; readonly reach: number; readonly concave: boolean } | null,
  tol: number,
): CliffSectionResult | null {
  if (!convex) return null;
  const alpha = Math.acos(Math.max(-1, Math.min(1, dot2(s0W, s1W))));
  const back = radius / Math.tan(alpha / 2);
  const over0 = back > w0 + tol;
  const over1 = back > w1 + tol;
  if (!over0 && !over1) return null;
  if (over0 && over1) return null;

  const narrowIndex: 0 | 1 = over0 ? 0 : 1;
  const wideIndex: 0 | 1 = narrowIndex === 0 ? 1 : 0;
  const down = narrowIndex === 0 ? down0 : down1;
  if (!down || down.concave) return null;

  const wWide = wideIndex === 0 ? w0 : w1;
  const wNarrow = narrowIndex === 0 ? w0 : w1;
  const wideW = wideIndex === 0 ? s0W : s1W;
  const wideN = wideIndex === 0 ? s0N : s1N;
  const narrowW = narrowIndex === 0 ? s0W : s1W;
  const narrowN = narrowIndex === 0 ? s0N : s1N;

  // F_wide and F_next must be non-parallel so a unique rolling-ball center tangent to both exists.
  const det = cross2(wideN, down.n);
  if (Math.abs(det) < 1e-4) return null;

  const pCliff = add2(origin2, scale2(narrowW, wNarrow));
  // Solve:
  //   dot(C, wideN) = dot(origin2, wideN) - radius
  //   dot(C, down.n) = dot(pCliff, down.n) - radius
  const rhs0 = dot2(origin2, wideN) - radius;
  const rhs1 = dot2(pCliff, down.n) - radius;
  const centre: XY = [
    (rhs0 * down.n[1] - wideN[1] * rhs1) / det,
    (wideN[0] * rhs1 - rhs0 * down.n[0]) / det,
  ];

  const tWidePt = add2(centre, scale2(wideN, radius));
  const tNextPt = add2(centre, scale2(down.n, radius));
  const tWide = dot2(sub2(tWidePt, origin2), wideW);
  const tNext = dot2(sub2(tNextPt, pCliff), down.w);
  if (!(tWide > tol && tWide < wWide - tol)) return null;
  if (!(tNext > tol && tNext < down.reach - tol)) return null;

  // Verify the entire narrow face strip (origin2 and pCliff) lies strictly outside the rolling ball (fully consumed).
  const dOrig = Math.hypot(origin2[0] - centre[0], origin2[1] - centre[1]);
  const dCliff = Math.hypot(pCliff[0] - centre[0], pCliff[1] - centre[1]);
  if (!(dOrig > radius + tol && dCliff > radius + tol)) return null;

  const uC = unit2(sub2(tWidePt, centre));
  const vC = unit2(sub2(tNextPt, centre));
  const arcDir: 'ccw' | 'cw' = cross2(uC, vC) > 0 ? 'ccw' : 'cw';
  const a0 = Math.atan2(uC[1], uC[0]);
  const a1 = Math.atan2(vC[1], vC[0]);
  let sweep = arcDir === 'ccw' ? a1 - a0 : a0 - a1;
  while (sweep < 0) sweep += 2 * Math.PI;
  while (sweep > 2 * Math.PI) sweep -= 2 * Math.PI;
  if (!(sweep > 1e-6 && sweep < Math.PI - 1e-4)) return null;

  const aMid = arcDir === 'ccw' ? a0 + sweep / 2 : a0 - sweep / 2;
  const marker: XY = [centre[0] + radius * Math.cos(aMid), centre[1] + radius * Math.sin(aMid)];

  // Ensure the arc's midpoint lies strictly on the solid side of F_wide, F_narrow, and F_next (convex cut, not reflex, #3646).
  if (
    !(dot2(sub2(marker, origin2), wideN) < -tol
      && dot2(sub2(marker, origin2), narrowN) < -tol
      && dot2(sub2(marker, pCliff), down.n) < -tol)
  ) {
    return null;
  }
  const growth = Math.max(tol * 20, Math.min(radius * 0.25, tWide * 0.35, tNext * 0.35, 0.5));
  // Extend slightly past both tangent contacts along their plane lines into air, and enclose the virtual corner.
  const vVirtX = (dot2(origin2, wideN) * down.n[1] - wideN[1] * dot2(pCliff, down.n)) / det;
  const vVirtY = (wideN[0] * dot2(pCliff, down.n) - dot2(origin2, wideN) * down.n[0]) / det;
  const vVirt: XY = [vVirtX, vVirtY];

  const pWideOut = add2(tWidePt, scale2(wideN, growth));
  const pNextOut = add2(tNextPt, scale2(down.n, growth));
  const pCorner = add2(vVirt, add2(scale2(wideN, growth), scale2(down.n, growth)));

  const rawPts: XY[] = [tWidePt, pWideOut, pCorner, pNextOut, tNextPt];
  const polyApprox: XY[] = [...rawPts, marker];
  const ccw = signedArea(polyApprox) > 0;
  let profile: ProfileSegmentInput[];
  if (ccw) {
    profile = [
      ...rawPts.slice(0, -1).map(start => ({ kind: 'line' as const, start })),
      { kind: 'arc', start: tNextPt, center: centre, direction: arcDir === 'ccw' ? 'cw' : 'ccw' },
    ];
  } else {
    const revLines = [...rawPts].reverse();
    profile = [
      { kind: 'arc', start: tWidePt, center: centre, direction: arcDir },
      ...revLines.slice(0, -1).map(start => ({ kind: 'line' as const, start })),
    ];
  }
  const tags = profile.map((seg, idx) => (seg.kind === 'arc' ? 'f' : `t${idx}`));
  return {
    profile,
    tags,
    marker,
    narrowIndex,
    wideIndex,
    wideContact: tWide,
    growth,
  };
}
