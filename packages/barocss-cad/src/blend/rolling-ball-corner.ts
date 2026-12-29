// Rolling-ball corner & cliff fillet solver (R10.3a, D92 / R10.4b, D96).
import { BrepError, type Brep, isLineCurve, brepInput, brepGeometry } from '../brep/brep-core.js';
import { throwIfCancelled } from '../core/cancel.js';
import { planar } from '../brep/brep-tessellate.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, clamp, div3 } from '../core/vec3.js';
import type { Curve, Point, Surface, XY } from '../types.js';
import {
  invertOn, normalOn, pointOn, sectionOf, shapeAt, sheetOf, solveStation,
  type Section, type Sheet, type Station,
} from './rolling-ball-sheet.js';
import { loftTool } from './rolling-ball-loft.js';
import {
  breakBeyond, breakOnEnd, chainPath, contactOk, contactsOf, curveDistance, curveTangent, extendedSurface, footOn, getFixedStations, insideFace, marchPast, pastAt, pastEnds, radiusOn, radiusProfile, ringTrace, sideOf, stationOn, strictlyInside,
  type Check, type Ext, type FilletReport, type FirstStation, type RingInput, type Side,
} from './rolling-ball-chain.js';
import {
  across, cornerStation, cornerTrace, edgeNormals, planeThrough, slerpUnit, smooth, solveCliff, solveCorner, spanAt, withinWedge,
  type Cliff, type CliffBall, type Span,
} from './rolling-ball-corner-math.js';
import { indexById } from '../core/kernel-ssot-utils.js';

import { makeDiagnostic } from '../core/barocss-error.js';

/**
 * The fillet tool of a closed loop whose ball rolls round edges at some of its corners (R10.3a, D92): the loop in spans
 * — along an edge (stations square to the chain, on the faces) and round a corner (stations at a fraction of the turn
 * from one face's normal to the next's, the ball on the shared face and the edge) — each span's ends where the balls
 * meet (a corner's first ball touches the face before at the edge: the span before ends at the station through its
 * centre). Then as the plain ring: refined until the lofted contacts lie within `tolMM` of their faces.
 */
export function cornerFillet(body: Brep, input: RingInput): { brep: Brep; report: FilletReport; contactFaces: string[]; sides: string[] } {
  const { r, id, scaleMM, tolMM } = input, secTolMM = input.sectionTolMM ?? 4 * tolMM, sigma = input.convex ? -1 : 1, name = input.names[0], n = input.loop.length;
  const unsupported = (why: string, atPoint?: Point) => new BrepError('GEOMETRY', `CAPABILITY: [VERTEX_BLEND_UNSUPPORTED] edge ${name}: ${why}`, undefined, undefined, {
    diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED',
    entityIds: [name],
    ...(atPoint ? { location: [+atPoint[0].toFixed(3), +atPoint[1].toFixed(3), +atPoint[2].toFixed(3)] as const } : {}),
    recoveryHint: 'Up to three rounded edges can meet at a corner. Leave one edge out and round it in a second fillet.',
  }), closed = input.closed !== false;
  if (!input.facesOf) brepInput('rolling ball: a chain with corners needs its edges\' faces');
  const As = input.sideA.map(f => sideOf(body, f, !closed, scaleMM)), Bs = input.sideB.map(f => sideOf(body, f, !closed, scaleMM));
  const alpha = Math.acos(clamp(dot(input.start.wA, input.start.wB), -1, 1));
  if (alpha > Math.PI - 1e-6) brepGeometry(`SELECTION: [TANGENT_FACES] edge ${name}: its faces meet tangentially; there is no corner to finish`);
  const shaped = input.shape && input.shape.kind !== 'circular' ? input.shape : null;
  const path = chainPath(input.loop, closed, input.endTangents), L = path.length;
  const prof = input.radii ? radiusProfile(path, closed, input.radii, scaleMM, name) : null;
  const rAt = (x: number) => prof ? radiusOn(prof, x) : r, back = rAt(0) / Math.tan(alpha / 2), rMin = prof ? prof.min : r, g = 0.5 * r, ext: Ext = [[], []], P = (x: number) => pastAt(path, closed, ext, x).X;
  const corners = [...(input.corners ?? [])].sort((a, b) => a.after - b.after);
  // Each corner: the faces, its first and last balls, and where the chain's stations reach them.
  const rolls = corners.map(k => {
    const list = k.side === 'A' ? Bs : As, si = list.findIndex(sd => sd.face.id === k.shared.id);
    if (si < 0) throw unsupported('the face it rolls on is not one of the fillet\'s');
    const S = list[si], before = sheetOf(k.before.surface as Surface, k.before.sense, k.before.analytic), next = sheetOf(k.next.surface as Surface, k.next.sense, k.next.analytic);
    if (!closed && k.after >= n - 1) throw unsupported('a corner past the chain\'s end');
    const sV = k.after + 1 < n ? path.starts[k.after + 1] : L, lo = path.starts[k.after], hi = k.after + 2 < n ? path.starts[k.after + 2] : k.after + 1 < n ? L : L + path.starts[1];
    const rk = rAt(sV);
    // (Seeded at the vertex: the foot about rk up the edge, the shared face's contact under the centre.)
    const V = path.at(sV).X, tV = footOn(k.edge, V), nV = normalOn(S.sheet, ...invertOn(S.sheet, V));
    const hh = 1e-6 * L, tBefore = spanAt(P, hh, sV, lo, sV).t, tAfter = spanAt(P, hh, sV, sV, hi).t;
    const turnDiff = sub(tBefore, tAfter), eV = unit(curveTangent(k.edge, tV));
    const mid: Point | undefined = len(turnDiff) > 1e-6 ? across(turnDiff, eV) : undefined;
    const at = (theta: number, prev?: { uvS: XY; t: number }) => {
      if (prev) return solveCorner(S.sheet, sigma, rk, k.edge, before, next, theta, prev.uvS, prev.t, scaleMM, mid);
      const e = unit(curveTangent(k.edge, tV)), fr = edgeNormals(before, next, V, [undefined, undefined]), m = slerpUnit(across(scale(fr.n1, sigma), e), across(scale(fr.n2, sigma), e), theta, mid ? across(mid, e) : undefined);
      const guess = add(V, addScaled(scale(m, rk), nV, sigma * rk));
      return solveCorner(S.sheet, sigma, rk, k.edge, before, next, theta, invertOn(S.sheet, subScaled(guess, nV, sigma * rk)), footOn(k.edge, guess, tV), scaleMM, mid);
    };
    // (The last ball stepped to from the first: Newton from across the turn need not find it.)
    const b0 = at(0);
    let b1 = b0;
    for (let j = 1; j <= 8 && b1; j++) b1 = at(j / 8, b1);
    if (!b0 || !b1) throw unsupported(`the ball does not roll round the edge at the corner near (${V.map(x => +x.toFixed(3)).join(', ')})`, V);
    // The span before ends where its station plane passes through b0's centre; the span after starts at b1's.
    const reachMM = back + 2 * g + 2 * rk;
    const f0 = dotSub(b0.c, V, tBefore), f1 = dotSub(b1.c, V, tAfter), eps = 1e-9 * scaleMM;
    const smoothSpine = dot(tBefore, tAfter) > 0.99;
    let s1: number, s2: number;
    if (f0 <= eps && f1 >= -eps) {
      s1 = f0 >= -eps ? sV : planeThrough(P, hh, b0.c, Math.max(lo, sV - reachMM), sV, lo, sV);
      s2 = f1 <= eps ? sV : planeThrough(P, hh, b1.c, sV, Math.min(hi, sV + reachMM), sV, hi);
    } else if (smoothSpine && f0 > eps && f1 > f0 + eps) {
      // Tilted corner edge leaning forward along a smooth rim: extrapolate smoothly along tBefore past sV for s1,
      // and project b1 along edge after sV for s2 so neither span straddles the spine tangent jump at sV.
      s1 = sV + f0;
      const hiLim = Math.min(hi, sV + reachMM);
      s2 = planeThrough(P, hh, b1.c, sV, hiLim, sV, hi);
    } else if (smoothSpine && f1 < -eps && f0 < f1 - eps) {
      // Tilted corner edge leaning backward along a smooth rim: project b0 on edge before sV for s1,
      // and extrapolate smoothly backward along tAfter before sV for s2.
      const loLim = Math.max(lo, sV - reachMM);
      s1 = planeThrough(P, hh, b0.c, loLim, sV, lo, sV);
      s2 = sV + f1;
    } else {
      throw unsupported(`the ball meets the edge past the corner near (${V.map(x => +x.toFixed(3)).join(', ')}); a setback there is not supported yet`, V);
    }
    const om = Math.acos(clamp(dotSub(b0.c, b0.foot, sub(b1.c, b1.foot)) / (rk * rk), -1, 1));
    // (The tool grows from the edge into the wedge between its faces, along their bisector — away from both, so none of
    // its faces lies along one; σ as for the ball: into the material behind a concave fillet's contact, out of it for a
    // convex one.)
    // (It turns as the ball does, from halfway between the bisector and the first face's inward normal to halfway towards
    // the second's: where the feet are one point — a plane square to the edge — the grown points still sweep an arc, so
    // the tool's wall there is a fan, not a line.)
    const fr = edgeNormals(before, next, b0.foot, [undefined, undefined]), sumN = add(fr.n1, fr.n2);
    const isAntipodal = len(sumN) <= 1e-6;
    const wedge = isAntipodal && mid ? scale(mid, -1) : scale(unit(sumN), -sigma);
    const sN1 = scale(fr.n1, -sigma), sN2 = scale(fr.n2, -sigma);
    const keepInWedge = (cand: Point, opp: Point): Point => {
      const floor = 0.25 * Math.max(dot(wedge, opp), 0);
      if (dot(cand, opp) >= floor) return cand;
      let lo = 0, hi = 1;
      for (let it = 0; it < 20; it++) {
        const midT = 0.5 * (lo + hi);
        const test = unit(addScaled(scale(wedge, 1 - midT), cand, midT));
        if (dot(test, opp) >= floor) lo = midT; else hi = midT;
      }
      return unit(addScaled(scale(wedge, 1 - lo), cand, lo));
    };
    // For a 180-deg tangent cusp, sweep strictly inside the symmetry plane (wedge, fanAxis) across [0.25, 0.85] rad
    // so the outer tool wall stays strictly in the cusp air gap with well-conditioned non-zero ∂O/∂u everywhere.
    const fanAxis = scale(nV, -sigma);
    let w0 = isAntipodal ? unit(addScaled(wedge, fanAxis, 0.25)) : keepInWedge(unit(addScaled(wedge, fr.n1, -sigma)), sN2);
    let w1 = isAntipodal ? unit(addScaled(wedge, fanAxis, 0.85)) : keepInWedge(unit(addScaled(wedge, fr.n2, -sigma)), sN1);
    // Keep the outer-wall fan advancing in the same sense as the rolling ball's contact along the shared face,
    // so concave-corner tool walls do not fold back onto themselves (self-intersecting outer wall, #4285).
    if (!isAntipodal && dotSub(w1, w0, sub(b1.pS, b0.pS)) < 0) [w0, w1] = [w1, w0];
    return { k, S, si, before, next, b0, b1, s1, s2, sV, lo, hi, w0, w1, rk, mid, length: Math.max(rk * om, 1e-3 * rk) };
  });
  // The spans in order. A loop: from the end of the last corner round, an edge span (wrapped below 0) and its corner, and
  // so on. An open chain: from its start, edge span, corner, …, edge span to its end (run past either end, R10.2b).
  const spans: Span[] = [], R = rolls.length;
  // (No corner — a ring or a chain the plain ring sent here for its cliffs, R10.4b: one edge span.)
  if (!R) spans.push({ kind: 'edge', x0: 0, x1: L, lo: -Infinity, hi: Infinity, rho: 0, length: L });
  for (let j = 0; R && j <= R; j++) {
    if (closed && j === R) break;
    const prev = j > 0 ? rolls[j - 1] : closed ? rolls[R - 1] : null, next = j < R ? rolls[j] : null;
    const x0 = prev ? (j === 0 ? prev.s2 - L : prev.s2) : 0, x1 = next ? next.s1 : L;
    if (!(x1 - x0 > 1e-6 * L)) throw unsupported('the corners at the ends of an edge leave none of it between them');
    const rawLo = prev ? (j === 0 ? prev.sV - L : prev.sV) : -Infinity;
    const rawHi = next ? next.sV : Infinity;
    spans.push({ kind: 'edge', x0, x1, lo: rawLo, hi: rawHi, rho: 0, length: x1 - x0 });
    if (next) spans.push({ kind: 'corner', k: j, rho: 0, length: next.length });
  }
  const leaves = (X: Point) => new BrepError('INPUT', `PARAMETER: [CONTACT_LEAVES_FACE] edge ${name}: a fillet of ${r} mm runs off its faces near (${X.map(q => +q.toFixed(3)).join(', ')}); rolling over the next face arrives with R10.4`, undefined, undefined, makeDiagnostic('CONTACT_LEAVES_FACE', [name], 'At this radius the round would roll onto the next face. Use a smaller radius, or round that edge first.', r, undefined, 'mm', [+X[0].toFixed(3), +X[1].toFixed(3), +X[2].toFixed(3)]));
  // Each edge span's own faces (only those of its edges: a station's plane can meet another face of the side in a ball as
  // well — a lug's far end face, parallel to the near one), and its stations' solve on them.
  const facesIn = (sp: Extract<Span, { kind: 'edge' }>) => {
    const own = new Set<string>();
    for (let c = 0; c < n; c++) {
      const c0 = path.starts[c], c1 = c + 1 < n ? path.starts[c + 1] : L, lo0 = closed ? [-L, 0, L] : [0];
      for (const shift of lo0) if (Math.min(c1 + shift, sp.x1) - Math.max(c0 + shift, sp.x0) > 1e-9 * L || (!closed && ((c === 0 && sp.x0 < 0) || (c === n - 1 && sp.x1 > L)))) for (const f of input.facesOf![c]) own.add(f);
    }
    for (const f of sp.extra ?? []) own.add(f.id);
    const ia = As.map((_, i) => i).filter(i => own.has(As[i].face.id)), ib = Bs.map((_, i) => i).filter(i => own.has(Bs[i].face.id));
    return { ia, ib, Asp: ia.map(i => As[i]), Bsp: ib.map(i => Bs[i]) };
  };
  const N0 = Math.max(64, 2 * Math.ceil((L + rolls.reduce((a, x) => a + x.length, 0)) / (rMin / 4) / 2)), h = L / N0, hd = 1e-6 * L;
  // (Within reach of an end run past, a contact may run off its face across that end — beyond it, it is not checked —
  // but not off across the face's side, D97.)
  const reach = back + 2 * g, endsPast = closed ? [] : pastEnds(input.past, path.at(L / 2).X, scaleMM), beside = (x: number): Check => closed || (x >= (input.past?.[0] ? reach : 0) && x <= L - (input.past?.[1] ? reach : 0)) || endsPast;
  const clippedEnds = closed ? [] : pastEnds((input.past ?? []).map((pl, k) => input.clipped?.[k] ? pl : null), path.at(L / 2).X, scaleMM);
  const trimmedEnds = closed ? [] : pastEnds((input.past ?? []).map((pl, k) => input.clipped?.[k] ? null : pl), path.at(L / 2).X, scaleMM);
  const solverOn = (sp: Extract<Span, { kind: 'edge' }>, seed: { pA: Point; pB: Point }) => {
    const { ia, ib, Asp, Bsp } = facesIn(sp);
    return { Asp, Bsp, ia, ib, solve: (x: number, prev: { st: Station; a: number; b: number } | undefined, check: Check) => {
      const { X, t } = spanAt(P, hd, x, sp.lo, sp.hi);
      const got = stationOn(Asp, Bsp, prev ? [Math.max(0, ia.indexOf(prev.a)), Math.max(0, ib.indexOf(prev.b))] : [0, 0], sigma, rAt(x), X, t, prev ? prev.st.pA : seed.pA, prev ? prev.st.pB : seed.pB, prev?.st.uvA, prev?.st.uvB, scaleMM, check);
      return got && { st: got.st, a: ia[got.a], b: ib[got.b] };
    } };
  };
  // The ball at a span's start: the last of the corner before it; at an open chain's start, from the faces' corner.
  const neighbour = (si: number, d: -1 | 1): Span | null => { const k = si + d; return k >= 0 && k < spans.length ? spans[k] : closed && spans.length > 1 ? spans[(k + spans.length) % spans.length] : null; };
  const seedOf = (si: number, x: number) => {
    const prev = neighbour(si, -1), X = path.at(clamp(x, 0, L)).X;
    if (prev?.kind === 'corner') { const roll = rolls[prev.k], st = cornerStation(roll.b1, roll.k.side, sigma, roll.rk, X, X); return { pA: st.pA, pB: st.pB }; }
    if (prev?.kind === 'cliff') { const st = cornerStation(prev.last, prev.c.side, sigma, rAt(prev.x1), X, X); return { pA: st.pA, pB: st.pB }; }
    return { pA: addScaled(X, input.start.wA, back), pB: addScaled(X, input.start.wB, back) };
  };
  // (Into the wedge at a cliff's foot: −σ along the bisector of its two faces' normals.)
  const cliffWedge = (c: Cliff, foot: Point) => { const fr = edgeNormals(c.F, c.F2, foot, [undefined, undefined]); return scale(unit(add(fr.n1, fr.n2)), -sigma); };
  // An open chain's ends run past (R10.2b): marched on along the faces' junction until the section clears the end.
  if (!closed) for (const [k, plane] of (input.past ?? []).entries()) if (plane) {
    const si = k ? spans.length - 1 : 0, sp = spans[si] as Extract<Span, { kind: 'edge' }>, x = k ? L : 0, { Asp, Bsp, solve } = solverOn(sp, seedOf(si, x));
    const endX = path.at(x).X;
    const got = solve(x, undefined, false) ?? solverOn(sp, { pA: endX, pB: endX }).solve(x, undefined, false);
    if (!got) throw leaves(endX);
    const first: FirstStation[] = [{ ...got, s: x }];
    const stop = marchPast(k as 0 | 1, plane, { path, ext, As: Asp, Bs: Bsp, first, solveAt: (y, prev, check) => solve(y, prev, check), sigma, r: rAt(k ? L : 0), g, h, N0, scaleMM, name, leaves: y => leaves(path.at(y < 0 ? 0 : L).X) });
    if (k) { sp.x1 = stop; sp.hi = Infinity; } else { sp.x0 = stop; sp.lo = -Infinity; }
    sp.length = sp.x1 - sp.x0;
  }
  // R10.4b (D96): cliffs. Each edge span walked: where a station no longer solves on its faces and the last contact on
  // one side lies at a sharp edge of its face, the ball rolls on along that edge, touching the other side's face, until
  // it can touch a face again — that face, or the one beyond the edge; the span is cut where it starts and ends
  // (bisection: where the face ball's contact reaches the edge; where the edge ball leaves the wedge outside it).
  const byId = indexById(body.faces), loopsById = indexById(body.loops), coById = indexById(body.coedges), edgesById = indexById(body.edges);
  const facesOfEdge = new Map<string, string[]>(); for (const c of body.coedges) facesOfEdge.set(c.edge, [...(facesOfEdge.get(c.edge) ?? []), loopsById.get(c.loop)!.face]);
  const own = new Set(input.loop.map(l => l.curve));
  const findCliff = (face: { st: Station; a: number; b: number }, X: Point, t: Point, rx: number): { c: Cliff; ball: CliffBall } | null => {
    // (The side whose contact runs off its face: the ball on the last faces, unchecked, here.)
    // (On the faces' surfaces carried on along their straight directions: past a face's end its own patch stops.)
    const ext = (sd: Side) => sheetOf(extendedSurface(sd.face.surface as Surface), sd.face.sense), eA = ext(As[face.a]), eB = ext(Bs[face.b]);
    const off = solveStation(eA, sigma, eB, sigma, rx, X, t, invertOn(eA, face.st.pA), invertOn(eB, face.st.pB), scaleMM);
    if (!off) return null;
    const outA = !insideFace(As[face.a], invertOn(As[face.a].sheet, off.pA)) || dist(pointOn(As[face.a].sheet, ...invertOn(As[face.a].sheet, off.pA)), off.pA) > 1e-6 * scaleMM;
    const outB = !insideFace(Bs[face.b], invertOn(Bs[face.b].sheet, off.pB)) || dist(pointOn(Bs[face.b].sheet, ...invertOn(Bs[face.b].sheet, off.pB)), off.pB) > 1e-6 * scaleMM;
    if (outA === outB) return null;
    for (const side of [outB ? 'B' : 'A'] as const) {
      const F = side === 'B' ? Bs[face.b] : As[face.a], S = side === 'B' ? As[face.a] : Bs[face.b], q = side === 'B' ? off.pB : off.pA, uvS = invertOn(S.sheet, side === 'B' ? off.pA : off.pB);
      // (The face's edge nearest where the contact runs off — not one of the chain's own edges.)
      let best: { e: Brep['edges'][number]; d: number } | null = null;
      for (const lid of F.face.loops) for (const cid of loopsById.get(lid)!.coedges) { const e = edgesById.get(coById.get(cid)!.edge)!; if (own.has(e.curve)) continue; const d = curveDistance(e.curve, q); if (!best || d < best.d) best = { e, d }; }
      if (!best || best.d > rx) continue;
      const otherId = (facesOfEdge.get(best.e.id) ?? []).find(f => f !== F.face.id), other = otherId ? byId.get(otherId) : undefined;
      if (!other) continue;
      const F2 = sheetOf(other.surface as Surface, other.sense, other.analytic), ball = solveCliff(S.sheet, sigma, rx, best.e.curve, X, t, uvS, footOn(best.e.curve, q), scaleMM);
      if (!ball) continue;
      const fr = edgeNormals(F.sheet, F2, ball.foot, [undefined, undefined]);
      if (dist(fr.n1, fr.n2) < 1e-6 || !withinWedge(ball.m, fr.n1, fr.n2, sigma)) continue;
      return { c: { side, S, edge: best.e.curve, F: F.sheet, F2, F2face: other }, ball };
    }
    return null;
  };
  const isStraightLoopCurve = (c: Curve): boolean => {
    if (isLineCurve(c)) return true;
    const [t0, t1] = curveDomain(c);
    const p0 = evaluateCurve(c, t0), p1 = evaluateCurve(c, t1);
    const d = sub(p1, p0), cLen = len(d);
    if (cLen <= 1e-12 * scaleMM) return false;
    const u = div3(d, cLen);
    for (const f of [0.25, 0.5, 0.75]) {
      const q = sub(evaluateCurve(c, t0 + f * (t1 - t0)), p0);
      if (dist(q, scale(u, dot(q, u))) > 1e-9 * Math.max(scaleMM, cLen)) return false;
    }
    return true;
  };
  const loopStraight = input.loop.map(l => isStraightLoopCurve(l.curve));
  const planeA = As.map(sd => sd.face.analytic?.kind === 'plane' || planar(sd.face.surface as Surface));
  const planeB = Bs.map(sd => sd.face.analytic?.kind === 'plane' || planar(sd.face.surface as Surface));
  const isStraightRange = (xA: number, xB: number, lo: number, hi: number): boolean => {
    if (!(xB - xA > 1e-9 * L)) return false;
    if (!closed && (xA < -1e-9 * L || xB > L + 1e-9 * L)) return false;
    const shifts = closed ? [-L, 0, L] : [0];
    for (let c = 0; c < n; c++) {
      const c0 = path.starts[c], c1 = c + 1 < n ? path.starts[c + 1] : L;
      for (const shift of shifts) {
        if (Math.min(c1 + shift, xB) - Math.max(c0 + shift, xA) > 1e-9 * L && !loopStraight[c]) return false;
      }
    }
    const tA = spanAt(P, hd, xA, lo, hi).t;
    const tM = spanAt(P, hd, 0.5 * (xA + xB), lo, hi).t;
    const tB = spanAt(P, hd, xB, lo, hi).t;
    return dot(tA, tM) > 1 - 1e-9 && dot(tA, tB) > 1 - 1e-9;
  };
  const cliffsIn = (sp: Extract<Span, { kind: 'edge' }>, si: number): Span[] => {
    const { ia, ib } = facesIn(sp);
    const spStraightPlanar = !prof && ia.every(i => planeA[i]) && ib.every(i => planeB[i]) && isStraightRange(sp.x0, sp.x1, sp.lo, sp.hi);
    const m = spStraightPlanar ? 16 : Math.max(16, 2 * Math.ceil(N0 * sp.length / (L + rolls.reduce((a, x) => a + x.length, 0)) / 2)), parts: Span[] = [];
    let solver = solverOn(sp, seedOf(si, sp.x0)), cur: Extract<Span, { kind: 'edge' }> = { ...sp };
    let face: { st: Station; a: number; b: number; x: number } | null = null, cl: { c: Cliff; first: CliffBall; last: CliffBall; x0: number; xLast: number } | null = null;
    for (let j = 0; j <= m; j++) {
      const x = sp.x0 + sp.length * j / m, { X, t } = spanAt(P, hd, x, sp.lo, sp.hi), rx = rAt(x);
      if (!cl) {
        const got = solver.solve(x, face ?? undefined, beside(x));
        if (got) { face = { ...got, x }; continue; }
        // (At the span's start already off its faces — a ring wholly on a cliff: from the ball on its faces unchecked.)
        if (!face && j === 0) {
          const seed = seedOf(si, x);
          for (const a of solver.ia) for (const b of solver.ib) {
            const eA = sheetOf(extendedSurface(As[a].face.surface as Surface), As[a].face.sense), eB = sheetOf(extendedSurface(Bs[b].face.surface as Surface), Bs[b].face.sense);
            const st = solveStation(eA, sigma, eB, sigma, rx, X, t, invertOn(eA, seed.pA), invertOn(eB, seed.pB), scaleMM), found0 = st && findCliff({ st, a, b }, X, t, rx);
            if (found0) { cl = { c: found0.c, first: found0.ball, last: found0.ball, x0: x, xLast: x }; break; }
          }
          if (cl) continue;
        }
        const fc = face as { st: Station; a: number; b: number; x: number } | null, found: { c: Cliff; ball: CliffBall } | null = fc ? findCliff(fc, X, t, rx) : null;
        if (!fc || !found) return [sp];
        face = fc;
        // (Where the face ball's contact reaches the edge: its last station strictly on the face, by bisection.)
        const F = found.c.side === 'B' ? Bs[face.b] : As[face.a];
        let lo = face.x, hi = x;
        for (let k = 0; k < 60; k++) {
          const mid = (lo + hi) / 2, at = spanAt(P, hd, mid, sp.lo, sp.hi), st = solveStation(As[face.a].sheet, sigma, Bs[face.b].sheet, sigma, rAt(mid), at.X, at.t, face.st.uvA, face.st.uvB, scaleMM);
          if (st && strictlyInside(F, found.c.side === 'B' ? st.uvB : st.uvA)) lo = mid; else hi = mid;
        }
        const at0 = spanAt(P, hd, hi, sp.lo, sp.hi), q0 = found.c.side === 'B' ? face.st.pB : face.st.pA, uv0 = found.c.side === 'B' ? face.st.uvA : face.st.uvB;
        const first = solveCliff(found.c.S.sheet, sigma, rAt(hi), found.c.edge, at0.X, at0.t, uv0, footOn(found.c.edge, q0), scaleMM) ?? found.ball;
        if (hi - cur.x0 > 1e-6 * L) { cur.x1 = hi; cur.length = hi - cur.x0; parts.push(cur); }
        cl = { c: found.c, first, last: found.ball, x0: hi, xLast: x };
        continue;
      }
      const b = solveCliff(cl.c.S.sheet, sigma, rx, cl.c.edge, X, t, cl.last.uvS, cl.last.t, scaleMM), fr = b && edgeNormals(cl.c.F, cl.c.F2, b.foot, [undefined, undefined]);
      if (b && fr && withinWedge(b.m, fr.n1, fr.n2, sigma) && insideFace(cl.c.S, b.uvS)) { cl.last = b; cl.xLast = x; continue; }
      // (Across a seam — the other contact onto the next face of its side, or the foot off the end of its edge onto the
      // edge going on from there (a rim's halves) with their faces: a new cliff span from where the old one stops holding,
      // by bisection.)
      const holds = (c: Cliff, bb: CliffBall | null) => { if (!bb) return false; const f2 = edgeNormals(c.F, c.F2, bb.foot, [undefined, undefined]); const [t0, t1] = curveDomain(c.edge), span = t1 - t0; return withinWedge(bb.m, f2.n1, f2.n2, sigma) && insideFace(c.S, bb.uvS) && bb.t > t0 + 1e-9 * span && bb.t < t1 - 1e-9 * span; };
      const now = cl;
      const nextCfg = (): { c: Cliff; ball: CliffBall } | null => {
        // (The edge itself — the other contact across a seam — or one going on from an end of it.)
        const list = now.c.side === 'B' ? As : Bs, [ta, tb] = curveDomain(now.c.edge), ends = [evaluateCurve(now.c.edge, ta), evaluateCurve(now.c.edge, tb)], pts = [b?.foot ?? now.last.foot];
        const endOf = (e: Brep['edges'][number]) => { const [u0, u1] = curveDomain(e.curve); return [evaluateCurve(e.curve, u0), evaluateCurve(e.curve, u1)]; };
        const edgesHere = body.edges.filter(e => !own.has(e.curve) && (e.curve === now.c.edge || endOf(e).some(q => ends.some(w => dist(q, w) < 1e-6 * scaleMM))));
        for (const e of edgesHere) {
          const fs = (facesOfEdge.get(e.id) ?? []).map(id => byId.get(id)!);
          if (fs.length !== 2) continue;
          // (Compared where the two edges meet — or, the same edge, at the foot.)
          const q = e.curve === now.c.edge ? pts[0] : endOf(e).find(w => ends.some(z => dist(w, z) < 1e-6 * scaleMM))!;
          for (const [f1, f2] of [[fs[0], fs[1]], [fs[1], fs[0]]]) {
            // (The face standing for the old F: the one whose normal there is the old F's.)
            const s1 = sheetOf(f1.surface as Surface, f1.sense, f1.analytic), s2 = sheetOf(f2.surface as Surface, f2.sense, f2.analytic);
            if (dist(normalOn(s1, ...invertOn(s1, q)), normalOn(now.c.F, ...invertOn(now.c.F, q))) > 1e-6) continue;
            for (const S of list) for (const dx of [0, 0.01 * sp.length / m]) {
              // (Just past where the edges meet too: there the foot sits at the end of both, and neither holds it inside.)
              const at = dx ? spanAt(P, hd, x + dx, sp.lo, sp.hi) : { X, t };
              const bb = solveCliff(S.sheet, sigma, rAt(x + dx), e.curve, at.X, at.t, invertOn(S.sheet, (b ?? now.last).pS), footOn(e.curve, (b ?? now.last).foot), scaleMM), c: Cliff = { side: now.c.side, S, edge: e.curve, F: s1, F2: s2, F2face: f2 };
              if (holds(c, bb)) return { c, ball: bb! };
            }
          }
        }
        return null;
      };
      const nx = nextCfg();
      if (nx) {
        let lo: number = cl.xLast, hi: number = x, keep: CliffBall = cl.last;
        for (let k = 0; k < 60; k++) {
          const mid = (lo + hi) / 2, at = spanAt(P, hd, mid, sp.lo, sp.hi), bm = solveCliff(cl.c.S.sheet, sigma, rAt(mid), cl.c.edge, at.X, at.t, keep.uvS, keep.t, scaleMM);
          if (holds(cl.c, bm)) { lo = mid; keep = bm!; } else hi = mid;
        }
        parts.push({ kind: 'cliff', x0: cl.x0, x1: lo, lo: sp.lo, hi: sp.hi, rho: 0, length: lo - cl.x0, c: cl.c, first: cl.first, last: keep });
        // (The new span starts with the old one's last ball — where the edges meet, it is on both — on the new faces' terms.)
        const first: CliffBall = { ...keep, uvS: invertOn(nx.c.S.sheet, keep.pS), t: footOn(nx.c.edge, keep.foot) };
        cl = { c: nx.c, first, last: nx.ball, x0: lo, xLast: x };
        continue;
      }
      // (Back onto a face: where the edge ball leaves the wedge, by bisection; on from there on the faces, the one beyond
      // the edge among them.)
      let lo = cl.xLast, hi = x, keep = cl.last;
      for (let k = 0; k < 60; k++) {
        const mid = (lo + hi) / 2, at = spanAt(P, hd, mid, sp.lo, sp.hi), bm = solveCliff(cl.c.S.sheet, sigma, rAt(mid), cl.c.edge, at.X, at.t, keep.uvS, keep.t, scaleMM), fm = bm && edgeNormals(cl.c.F, cl.c.F2, bm.foot, [undefined, undefined]);
        if (bm && fm && withinWedge(bm.m, fm.n1, fm.n2, sigma, 0)) { lo = mid; keep = bm; } else hi = mid;
      }
      parts.push({ kind: 'cliff', x0: cl.x0, x1: lo, lo: sp.lo, hi: sp.hi, rho: 0, length: lo - cl.x0, c: cl.c, first: cl.first, last: keep });
      const f2id = cl.c.F2face.id;
      if (!Bs.some(sd => sd.face.id === f2id) && !As.some(sd => sd.face.id === f2id)) (cl.c.side === 'B' ? Bs : As).push(sideOf(body, cl.c.F2face, !closed, scaleMM));
      cur = { kind: 'edge', x0: lo, x1: sp.x1, lo: sp.lo, hi: sp.hi, rho: 0, length: sp.x1 - lo, extra: [...(sp.extra ?? []), cl.c.F2face] };
      const st0 = cornerStation(keep, cl.c.side, sigma, rAt(lo), X, t);
      solver = solverOn(cur, { pA: st0.pA, pB: st0.pB }); cl = null;
      const got = solver.solve(x, undefined, beside(x));
      if (!got) throw leaves(X);
      face = { ...got, x };
    }
    const end = cl as { c: Cliff; first: CliffBall; last: CliffBall; x0: number; xLast: number } | null;
    if (end && closed && !R && end.x0 === sp.x0 && !parts.length) return [{ kind: 'cliff', x0: sp.x0, x1: sp.x1, lo: sp.lo, hi: sp.hi, rho: 0, length: sp.length, c: end.c, first: end.first, last: end.last }];
    if (end && closed && !R) { parts.push({ kind: 'cliff', x0: end.x0, x1: sp.x1, lo: sp.lo, hi: sp.hi, rho: 0, length: sp.x1 - end.x0, c: end.c, first: end.first, last: end.last }); return parts; }
    if (end) brepGeometry(`CAPABILITY: [CONTACT_LEAVES_FACE] edge ${name}: the fillet of ${r} mm rolls along a sharp edge to the end of its run there; that is not supported yet`, undefined, undefined, makeDiagnostic('CONTACT_LEAVES_FACE', [name], 'At this radius the round would roll onto the next face. Use a smaller radius, or round that edge first.', r, undefined, 'mm'));
    if (!parts.length) return [sp];
    parts.push(cur);
    return parts;
  };
  // (A ring with no corner starting where its ball is off its faces — on a cliff — starts instead at the first place it
  // touches them.)
  if (!R && closed) {
    const sp = spans[0] as Extract<Span, { kind: 'edge' }>, { solve } = solverOn(sp, seedOf(0, 0));
    if (!solve(0, undefined, true)) {
      let found = false;
      for (let j = 1; j < 64 && !found; j++) { const x = L * j / 64; if (solve(x, undefined, true)) { sp.x0 = x; sp.x1 = x + L; found = true; } }
      // (Nowhere on them — wholly on a cliff: from off the chain's vertices, where the edge it rolls on may be in pieces.)
      if (!found) { sp.x0 = L / 128; sp.x1 = sp.x0 + L; }
    }
  }
  for (let si = 0; si < spans.length; si++) {
    const sp = spans[si]; if (sp.kind !== 'edge') continue;
    const parts = cliffsIn(sp, si); if (parts.length > 1) { spans.splice(si, 1, ...parts); si += parts.length - 1; }
  }
  let rho = 0; for (const sp of spans) { sp.rho = rho; rho += sp.length; }
  const total = rho;
  // 1. Along each edge span: on which faces the contacts fall, breaks where they cross from one face to the next (as
  //    the plain ring; past an open chain's end, also where a contact leaves its face). Round each corner: the shared
  //    face's contact stays on that face.
  const breaks: { rho: number; a: number; b: number; span: number }[] = [], firsts: { rho: number; st: Station }[] = [];
  const state = (f: { st: Station; a: number; b: number }) => `${f.a},${f.b},${strictlyInside(As[f.a], f.st.uvA)},${strictlyInside(Bs[f.b], f.st.uvB)}`;
  const key = (f: { st: Station; a: number; b: number }, x: number) => (!closed && (x < 0 || x > L)) ? state(f) : `${f.a},${f.b}`;
  for (const [si, sp] of spans.entries()) {
    if (sp.kind === 'corner') {
      const roll = rolls[sp.k];
      let prev: { uvS: XY; t: number } = roll.b0;
      for (let j = 0; j <= 8; j++) {
        const b = solveCorner(roll.S.sheet, sigma, roll.rk, roll.k.edge, roll.before, roll.next, j / 8, prev.uvS, prev.t, scaleMM, roll.mid);
        if (!b || !insideFace(roll.S, b.uvS)) throw leaves(b?.pS ?? path.at(clamp(roll.sV, 0, L)).X);
        prev = b;
      }
      breaks.push({ rho: sp.rho, a: -1, b: -1, span: si });
      continue;
    }
    if (sp.kind === 'cliff') { breaks.push({ rho: sp.rho, a: -1, b: -1, span: si }); continue; }
    const { solve, ia, ib } = solverOn(sp, seedOf(si, sp.x0));
    const spStraightPlanar = !prof && ia.every(i => planeA[i]) && ib.every(i => planeB[i]) && isStraightRange(sp.x0, sp.x1, sp.lo, sp.hi);
    const m = spStraightPlanar ? 16 : Math.max(8, 2 * Math.ceil(N0 * sp.length / total / 2)), first: { st: Station; a: number; b: number; x: number }[] = [];
    for (let j = 0; j <= m; j++) {
      const x = sp.x0 + sp.length * j / m, got = solve(x, first.at(-1), beside(x));
      if (!got) throw leaves(P(x));
      first.push({ ...got, x }); firsts.push({ rho: sp.rho + (x - sp.x0), st: got.st });
    }
    breaks.push({ rho: sp.rho, a: first[0].a, b: first[0].b, span: si });
    const inner: { rho: number; a: number; b: number; span: number }[] = [];
    const pushInnerBreak = (rhoAt: number, pair: { a: number; b: number; st: Station }) => {
      if (!closed && trimmedEnds.length) {
        rhoAt = breakBeyond(trimmedEnds, rhoAt, h, u => { const { X, t } = spanAt(P, hd, u, sp.lo, sp.hi), rx = rAt(u), st = solveStation(As[pair.a].sheet, sigma, Bs[pair.b].sheet, sigma, rx, X, t, pair.st.uvA, pair.st.uvB, scaleMM); return st && sectionOf(st, sigma, sigma, rx, g); }, true);
        rhoAt = clamp(rhoAt, sp.x0, sp.x1);
        if (!(rhoAt < sp.x1 - 1e-6 * total)) return;
      }
      inner.push({ rho: sp.rho + (rhoAt - sp.x0), a: pair.a, b: pair.b, span: si });
    };
    for (let j = 0; j < m; j++) {
      const p = first[j], q = first[j + 1];
      if (key(p, p.x) === key(q, q.x)) continue;
      // (Past an end — either station beyond it — the state with where each contact lies (as R10.2b); else the faces.)
      const past = !closed && (p.x < 0 || p.x > L || q.x < 0 || q.x > L), sp0 = state(p);
      let lo = p.x, hi = q.x;
      for (let k = 0; k < 60; k++) {
        const mid = (lo + hi) / 2, { X, t } = spanAt(P, hd, mid, sp.lo, sp.hi), st = solveStation(As[p.a].sheet, sigma, Bs[p.b].sheet, sigma, rAt(mid), X, t, p.st.uvA, p.st.uvB, scaleMM);
        if (st && (past ? state({ st, a: p.a, b: p.b }) === sp0 : strictlyInside(As[p.a], st.uvA) && strictlyInside(Bs[p.b], st.uvB))) lo = mid; else hi = mid;
      }
      if (!closed) hi = breakOnEnd(clippedEnds, hi, p.x, q.x, x => { const { X, t } = spanAt(P, hd, x, sp.lo, sp.hi); return solveStation(As[p.a].sheet, sigma, Bs[p.b].sheet, sigma, rAt(x), X, t, p.st.uvA, p.st.uvB, scaleMM); }, scaleMM);
      pushInnerBreak(hi, q);
    }
    // (An open chain run past an end: where the path turns from the edge to the run — a jump in its curvature — a break
    // too, unless within two steps of another, D90. Keep any break for a trimmed end strictly beyond the cut plane, D102.)
    for (const [k, x] of [[0, 0], [1, L]] as const) if (!closed && input.past?.[k] && x > sp.x0 && x < sp.x1 && !inner.some(b => Math.abs(b.rho - (sp.rho + x - sp.x0)) < 2 * h)) {
      const f = first.reduce((best, c) => Math.abs(c.x - x) < Math.abs(best.x - x) ? c : best);
      pushInnerBreak(x, f);
    }
    if (prof) {
      const knots = closed ? prof.x.slice(1, -1).flatMap(k0 => [k0 - L, k0, k0 + L]) : prof.x.slice(1, -1);
      for (const x of knots) if (x > sp.x0 + 2 * h && x < sp.x1 - 2 * h && !inner.some(b => Math.abs(b.rho - (sp.rho + x - sp.x0)) < 2 * h)) {
        const f = first.reduce((best, c) => Math.abs(c.x - x) < Math.abs(best.x - x) ? c : best);
        pushInnerBreak(x, f);
      }
    }
    // When a tilted corner edge shifts s1/s2 past a spine vertex sV, split the span at sV only when
    // the spine tangent actually kinks or transitions between extrapolated tangent line and curve
    // (skip smooth G1 interior edge-split midpoints on the same face pair).
    const spineVerts = closed ? path.starts.flatMap(k0 => [k0 - L, k0, k0 + L]) : path.starts.slice(1);
    for (const x of spineVerts) {
      if (x > sp.x0 + 1e-5 * total && x < sp.x1 - 1e-5 * total && !inner.some(b => Math.abs(b.rho - (sp.rho + x - sp.x0)) < 1e-5 * total)) {
        const atExtrapBoundary = Math.abs(x - sp.lo) < 1e-6 * total || Math.abs(x - sp.hi) < 1e-6 * total;
        const tB = spanAt(P, hd, x, Math.min(sp.lo, x - 2 * hd), x).t;
        const tA = spanAt(P, hd, x, x, Math.max(sp.hi, x + 2 * hd)).t;
        if (atExtrapBoundary || dot(tB, tA) < 1 - 1e-6) {
          const f = first.reduce((best, c) => Math.abs(c.x - x) < Math.abs(best.x - x) ? c : best);
          pushInnerBreak(x, f);
        }
      }
    }
    inner.sort((a, b) => a.rho - b.rho);
    breaks.push(...inner);
  }
  // (Breaks at one place are one: the later's faces.)
  for (let k = breaks.length - 1; k > 0; k--) if (breaks[k].rho - breaks[k - 1].rho < 1e-6 * total && breaks[k].span === breaks[k - 1].span) { breaks[k - 1] = { ...breaks[k], rho: breaks[k - 1].rho }; breaks.splice(k, 1); }
  // 2. Stations evenly within each stretch between breaks, refined as the h⁴ rate predicts.
  //    Straight planar–planar constant-radius stretches have an exact cylindrical fillet cross-section
  //    at any station count, so keep them at 6 stations (1 lofted patch) and concentrate adaptive
  //    refinement on curved / corner / cliff stretches (#5152).
  const edgesRolled = [...rolls.map(x => x.k.edge), ...spans.flatMap(sp => sp.kind === 'cliff' ? [sp.c.edge] : [])];
  const fixedStations = getFixedStations();
  const straightStretch = breaks.map((br, k) => {
    if (prof || fixedStations) return false;
    const sp = spans[br.span];
    if (sp.kind !== 'edge' || br.a < 0 || br.b < 0 || !planeA[br.a] || !planeB[br.b]) return false;
    const a0 = br.rho, a1 = k + 1 < breaks.length ? breaks[k + 1].rho : total;
    return isStraightRange(sp.x0 + (a0 - sp.rho), sp.x0 + (a1 - sp.rho), sp.lo, sp.hi);
  });
  const hasStraightStretch = straightStretch.some(Boolean);
  let curvedTotal = 0;
  let curvedCount = 0;
  for (let k = 0; k < breaks.length; k++) {
    if (straightStretch[k]) continue;
    const a0 = breaks[k].rho, a1 = k + 1 < breaks.length ? breaks[k + 1].rho : total;
    curvedTotal += a1 - a0;
    curvedCount++;
  }
  const initialN = fixedStations
    ?? (hasStraightStretch
      ? (curvedCount > 0
        ? Math.max(curvedCount * 16, 2 * Math.ceil(curvedTotal / (rMin / 4) / 2))
        : breaks.length * 6)
      : N0);
  const stretchCounts = breaks.map((br, k) => {
    if (straightStretch[k]) return 6;
    const a0 = br.rho, a1 = k + 1 < breaks.length ? breaks[k + 1].rho : total;
    return hasStraightStretch
      ? Math.max(4, 2 * Math.round(initialN * (a1 - a0) / Math.max(curvedTotal, 1e-12) / 2))
      : Math.max(4, 2 * Math.round(initialN * (a1 - a0) / total / 2));
  });
  for (let tries = 0; ; tries++) {
    throwIfCancelled();
    const totalStations = stretchCounts.reduce((acc, c) => acc + c, 0);
    if (totalStations > 4096) brepGeometry(`CAPABILITY: [APPROX_TOLERANCE_NOT_MET] edge ${name}: the fillet's lofted contacts stay over ${+tolMM.toPrecision(6)} mm off their faces (or its sections over ${+secTolMM.toPrecision(6)} mm off the true ones) at 4096 stations`);
    const sols: Station[] = [], cuts: number[] = [], grows: [Point | undefined, Point | undefined][] = [], radiiOf: number[] = [], sheetsOf: [Sheet | null, Sheet | null][] = [];
    for (let k = 0; k < breaks.length; k++) {
      const br = breaks[k], a0 = br.rho, a1 = k + 1 < breaks.length ? breaks[k + 1].rho : total;
      const cnt = stretchCounts[k];
      const sp = spans[br.span], last = !closed && k === breaks.length - 1;
      cuts.push(sols.length / 2);
      if (sp.kind === 'corner') {
        const roll = rolls[sp.k];
        let prev: { uvS: XY; t: number } = roll.b0;
        for (let j = 0; j < cnt; j++) {
          if ((j & 7) === 0) throwIfCancelled();
          const b = solveCorner(roll.S.sheet, sigma, roll.rk, roll.k.edge, roll.before, roll.next, (a0 + (a1 - a0) * j / cnt - sp.rho) / sp.length, prev.uvS, prev.t, scaleMM, roll.mid);
          if (!b) throw unsupported('the ball does not roll round the edge all the way');
          sols.push(cornerStation(b, roll.k.side, sigma, roll.rk, b.foot, unit(curveTangent(roll.k.edge, b.t)))); prev = b;
          radiiOf.push(roll.rk);
          sheetsOf.push(roll.k.side === 'A' ? [null, roll.S.sheet] : [roll.S.sheet, null]);
          const w = slerpUnit(roll.w0, roll.w1, (a0 + (a1 - a0) * j / cnt - sp.rho) / sp.length);
          grows.push(roll.k.side === 'A' ? [w, undefined] : [undefined, w]);
        }
        continue;
      }
      if (sp.kind === 'cliff') {
        let prev: CliffBall = sp.first;
        for (let j = 0; j < cnt + (last ? 1 : 0); j++) {
          if ((j & 7) === 0) throwIfCancelled();
          const x = sp.x0 + (a0 + (a1 - a0) * j / cnt - sp.rho), { X, t } = spanAt(P, hd, x, sp.lo, sp.hi), rx = rAt(x);
          const b = j === 0 ? sp.first : solveCliff(sp.c.S.sheet, sigma, rx, sp.c.edge, X, t, prev.uvS, prev.t, scaleMM);
          if (!b) throw leaves(X);
          sols.push(cornerStation(b, sp.c.side, sigma, rx, X, t)); prev = b;
          radiiOf.push(rx);
          sheetsOf.push(sp.c.side === 'A' ? [null, sp.c.S.sheet] : [sp.c.S.sheet, null]);
          const w = cliffWedge(sp.c, b.foot);
          grows.push(sp.c.side === 'A' ? [w, undefined] : [undefined, w]);
        }
        continue;
      }
      // (Beside a corner or a cliff, within 2r of the span's end, the contact's growth turns smoothly into its wedge.)
      const target = (nb: Span | null, atStart: boolean): { side: 'A' | 'B'; w: Point } | null => nb?.kind === 'corner' ? { side: rolls[nb.k].k.side, w: atStart ? rolls[nb.k].w0 : rolls[nb.k].w1 } : nb?.kind === 'cliff' ? { side: nb.c.side, w: cliffWedge(nb.c, atStart ? nb.first.foot : nb.last.foot) } : null;
      const tIn = target(neighbour(br.span, -1), false), tOut = target(neighbour(br.span, 1), true), blend = Math.min(2 * r, sp.length / 3);
      const A = As[br.a], B = Bs[br.b];
      for (let j = 0; j < cnt + (last ? 1 : 0); j++) {
        if ((j & 7) === 0) throwIfCancelled();
        const x = sp.x0 + (a0 + (a1 - a0) * j / cnt - sp.rho), { X, t } = spanAt(P, hd, x, sp.lo, sp.hi), prev = sols.at(-1), rx = rAt(x);
        // (A stretch's first station seeded afresh on its faces from the last contact — or, the chain's first, from the
        // first pass's nearest.)
        const near = prev ?? firsts.reduce((best, c) => Math.abs(c.rho - a0) < Math.abs(best.rho - a0) ? c : best).st;
        const seedA = j ? invertOn(A.sheet, near.pA, near.uvA) : invertOn(A.sheet, near.pA), seedB = j ? invertOn(B.sheet, near.pB, near.uvB) : invertOn(B.sheet, near.pB);
        const st = solveStation(A.sheet, sigma, B.sheet, sigma, rx, X, t, seedA, seedB, scaleMM);
        if (!st || !contactOk(A, st.uvA, st.pA, beside(x)) || !contactOk(B, st.uvB, st.pB, beside(x))) throw leaves(X);
        sols.push(st);
        radiiOf.push(rx);
        sheetsOf.push([A.sheet, B.sheet]);
        const grow: [Point | undefined, Point | undefined] = [undefined, undefined];
        for (const [tg, d] of [[tIn, x - sp.x0], [tOut, sp.x1 - x]] as const) if (tg && d < blend) {
          const kk = tg.side === 'A' ? 0 : 1, own = scale(kk ? st.nB : st.nA, -sigma), w = smooth(1 - d / blend);
          grow[kk] = unit(addScaled(scale(grow[kk] ?? own, 1 - w), tg.w, w));
        }
        grows.push(grow);
      }
    }
    // (A contact at a corner's first or last foot, to rounding, is that foot: where the shared face is a plane square
    // to the edge the feet are one point — a horn torus's apex — which every face there must share exactly.)
    const feet = rolls.flatMap(x => [x.b0.foot, x.b1.foot]), snapTo = (q: Point) => feet.find(f => dist(f, q) <= 1e-9 * scaleMM) ?? q;
    for (let i = 0; i < sols.length; i++) { const st = sols[i]; sols[i] = { ...st, pA: snapTo(st.pA), pB: snapTo(st.pB) }; }
    const sections = sols.map((st, i) => sectionOf(st, sigma, sigma, radiiOf[i], g, grows[i][0], grows[i][1], shaped ? shapeAt(shaped, st, sheetsOf[i][0], sheetsOf[i][1], radiiOf[i]) : undefined));
    if (sections.some(x => !x)) brepGeometry(`SELECTION: [TANGENT_FACES] edge ${name}: the fillet's section degenerates (its faces nearly tangent)`);
    cornerTrace?.({ sols, cuts, spans, breaks });
    const { brep, report, contactFaces, contactStations, patchDeviations } = loftTool(sections as Section[], id, cuts, closed, breaks.length >= 16 ? 24 : undefined);
    const { contact, turn, patchContacts } = contactsOf(brep, id, As, Bs, edgesRolled);
    ringTrace?.({ stations: sols.length, patches: report.patches, contactMM: contact, sectionMM: report.maxDeviationMM });
    let ball = 0; sols.forEach((st, i) => { ball = Math.max(ball, Math.abs(dist(st.c, st.pA) - radiiOf[i]), Math.abs(dist(st.c, st.pB) - radiiOf[i])); });
    // (Done when the contacts lie within tolMM of their faces and the fillet within 4 tolMM of the true sections — on
    // planes the contacts are exact at any count, and the sections round a corner, R10.3a, then set it.)
    const worst = Math.max(contact / tolMM, report.maxDeviationMM / secTolMM);
    if (worst <= 1 || getFixedStations()) return { brep, contactFaces, sides: As.concat(Bs).map(sd => sd.face.name ?? sd.face.id), report: { edges: input.names, stations: sols.length, patches: report.patches, contact: contact, section: report.maxDeviationMM, ball: ball, normal: turn * 180 / Math.PI } };
    if (tries >= 8) {
      stretchCounts[0] = 8192;
      continue;
    }
    const stretchWorst = new Array<number>(breaks.length).fill(0);
    for (let p = 0; p < contactStations.length; p++) {
      const halfIdx = contactStations[p] / 2;
      let sk = breaks.length - 1;
      for (let k = 0; k + 1 < cuts.length; k++) {
        if (halfIdx >= cuts[k] && halfIdx < cuts[k + 1]) { sk = k; break; }
      }
      const pw = Math.max((patchContacts[p] ?? 0) / tolMM, (patchDeviations[p] ?? 0) / secTolMM);
      if (pw > stretchWorst[sk]) stretchWorst[sk] = pw;
    }
    if (stretchWorst.some(w => w > 1) && breaks.length >= 16) {
      for (let k = 0; k < breaks.length; k++) {
        if (stretchWorst[k] > 1) {
          const factor = Math.max(1.25, 1.15 * stretchWorst[k] ** 0.25);
          stretchCounts[k] = Math.max(stretchCounts[k] + 2, 2 * Math.ceil(stretchCounts[k] * factor / 2));
        }
      }
    } else {
      const factor = Math.max(tries ? 1.25 : 2, 1.15 * worst ** 0.25);
      for (let k = 0; k < breaks.length; k++) {
        if (!straightStretch[k]) stretchCounts[k] = Math.max(stretchCounts[k] + 2, 2 * Math.ceil(stretchCounts[k] * factor / 2));
      }
    }
  }
}
