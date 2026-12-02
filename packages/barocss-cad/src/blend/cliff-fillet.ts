import type { Brep, BrepFace } from '../brep/brep-core.js';
import type { Geo } from './edge-finish-reach.js';
import { dot, len, sub, unit } from '../core/vec3.js';
import type { ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import type { Point } from '../types.js';

export type XY = [number, number];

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
  const tol = Math.max(1e-5, 1e-4 * scaleMM);
  const edgePts = edge.curve.controlPoints;
  const e0 = edgePts[0];
  const e1 = edgePts[edgePts.length - 1];
  const eDir = len(sub(e1, e0)) > 1e-9 ? unit(sub(e1, e0)) : ([1, 0, 0] as Point);

  const loopFace = new Map<string, string>();
  for (const lp of body.loops) loopFace.set(lp.id, lp.face);
  const facesByEdge = new Map<string, string[]>();
  for (const co of body.coedges) {
    const fid = loopFace.get(co.loop);
    if (!fid) continue;
    let list = facesByEdge.get(co.edge);
    if (!list) { list = []; facesByEdge.set(co.edge, list); }
    list.push(fid);
  }
  const verts = new Map<string, Point>();
  for (const v of body.vertices) verts.set(v.id, v.point);

  for (const other of body.edges) {
    if (other.id === edge.id) continue;
    const fs = facesByEdge.get(other.id);
    if (!fs || fs.length !== 2 || !fs.includes(narrowFace.id)) continue;
    const otherFid = fs[0] === narrowFace.id ? fs[1] : fs[0];
    const v0 = verts.get(other.vertices[0]);
    const v1 = verts.get(other.vertices[1]);
    if (!v0 || !v1) continue;
    const mid: Point = [(v0[0] + v1[0]) / 2, (v0[1] + v1[1]) / 2, (v0[2] + v1[2]) / 2];
    const d = sub(mid, e0);
    const alongPerp = dot(d, sNarrowW);
    if (Math.abs(alongPerp - wNarrow) > tol) continue;
    const oDir = len(sub(v1, v0)) > 1e-9 ? unit(sub(v1, v0)) : eDir;
    if (Math.abs(dot(oDir, eDir)) < 0.5) continue;
    const gBeyond = geom(otherFid);
    if (gBeyond.kind === 'plane') {
      return dot(gBeyond.n, sNarrowW) < -1e-6;
    }
  }
  return false;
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
  const candT = [pw + root, pw - root].filter(t => t > tol && t <= wWideLimit + tol);
  if (!candT.length) return null;
  // Choose smaller non-negative contact setback along wide face when both fall in bounds.
  const tWide = candT.sort((a, b) => a - b)[0];

  const centre = add2(origin2, add2(scale2(wideW, tWide), scale2(wideN, dn)));
  const contactWide = add2(origin2, scale2(wideW, tWide));
  const uC = unit2(sub2(contactWide, centre));
  const vC = unit2(sub2(pCliff, centre));
  const arcDir: 'ccw' | 'cw' = cross2(uC, vC) > 0 ? 'ccw' : 'cw';

  const a0 = Math.atan2(uC[1], uC[0]);
  const a1 = Math.atan2(vC[1], vC[0]);
  let sweep = arcDir === 'ccw' ? a1 - a0 : a0 - a1;
  while (sweep < 0) sweep += 2 * Math.PI;
  while (sweep > 2 * Math.PI) sweep -= 2 * Math.PI;
  if (!(sweep > 1e-6 && sweep < Math.PI)) return null;

  const aMid = arcDir === 'ccw' ? a0 + sweep / 2 : a0 - sweep / 2;
  const marker: XY = [centre[0] + radius * Math.cos(aMid), centre[1] + radius * Math.sin(aMid)];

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
