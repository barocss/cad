// Rolling-ball ring fillet & curved-face chamfer solver (R10.2 / R10.5 / R10.5b).
import { BrepError, type Brep, brepInput, brepGeometry } from '../brep/brep-core.js';
import { throwIfCancelled } from '../core/cancel.js';
import { cross, dot, len, dist, addScaled, clamp, sub, unitCross } from '../core/vec3.js';
import type { Point, XY } from '../types.js';
import { QUARTER_CONTACT_TANGENT, quarterSweepContactAt, quarterSweepContactFit, quarterSweepRimPath } from './rolling-contact-fit.js';
import { finiteRuledContactChart, registerFiniteRuledRollingTool } from '../brep/finite-ruled-contact.js';
import {
  chamferSectionOf, invertOn, normalOn, sectionOf, shapeAt, solveChamferStation, solveStation, unfoldSectionApexes,
  type Section, type Sheet, type Station,
} from './rolling-ball-sheet.js';
import { loftTool } from './rolling-ball-loft.js';
import {
  breakBeyond, breakOnEnd, chainPath, computeStretchWorst, contactOk, contactsOf, getFixedStations, growSides, hermiteStation, marchPast, pastAt, pastEnds, radiusOn, radiusProfile, ringTrace, sideOf, stationOn, strictlyInside,
  type Check, type Ext, type Face, type FilletReport, type RingInput, type Side,
} from './rolling-ball-chain.js';
import { cornerFillet } from './rolling-ball-corner.js';

import { makeDiagnostic } from '../core/barocss-error.js';

export function fitRingFillet(body: Brep, input: RingInput): { brep: Brep; report: FilletReport; contactFaces: string[]; sides: string[] } {
  const chamfer = input.chamfer;
  const shaped = !chamfer && input.shape && input.shape.kind !== 'circular' ? input.shape : null;
  if (input.corners?.length) return cornerFillet(body, input);
  const { r, id, scaleMM, tolMM } = input, secTolMM = input.sectionTolMM ?? 4 * tolMM, closed = input.closed !== false, sigma = input.convex ? -1 : 1, name = input.names[0], kindLabel = chamfer ? 'chamfer' : 'fillet';
  const quarterContact = !chamfer && input.quarterSweepContact && closed && input.convex && !input.radii && !shaped
    ? input.quarterSweepContact : undefined;
  const solveSide = (face: Face): Side => {
    let side = sideOf(body, face, !closed, scaleMM);
    if (!chamfer && !closed && input.convex && input.loop.length === 1 && !input.radii && !shaped && !input.clipped?.some(Boolean)) {
      const chart = finiteRuledContactChart(body, face);
      const rim = chart?.rims.find(r => r.edge.curve === input.loop[0].curve
        && (input.sideA.includes(r.cap) || input.sideB.includes(r.cap)));
      if (chart && rim) side = { ...side, finiteContact: { chart, rim, used: false } };
    }
    if (!quarterContact || (face.id !== quarterContact.capId && !quarterContact.wallIds.includes(face.id))) return side;
    // The exact carrier normal avoids finite-difference noise in this certified station solve only.
    return { ...side, sheet: { ...side.sheet, normalAt: point => quarterSweepContactAt(quarterContact, face.id, point)?.normal } };
  };
  const As = input.sideA.map(solveSide), Bs = input.sideB.map(solveSide);
  const alpha = Math.acos(clamp(dot(input.start.wA, input.start.wB), -1, 1));
  if (alpha > Math.PI - 1e-6) brepGeometry(`SELECTION: [TANGENT_FACES] edge ${name}: its faces meet tangentially; there is no corner to finish`);
  const exactPath = quarterContact ? quarterSweepRimPath(quarterContact, input.loop) : undefined;
  if (quarterContact && !exactPath) brepGeometry(`CAPABILITY: edge ${name}: the complete quarter-Sweep contact path is not admitted`);
  const path = exactPath ?? chainPath(input.loop, closed, input.endTangents), L = path.length, prof = !chamfer && input.radii ? radiusProfile(path, closed, input.radii, scaleMM, name) : null;
  const chamferDistancesAt = (A: Sheet, B: Sheet, X: Point, seedA?: XY, seedB?: XY): [number, number] => {
    if (!chamfer || chamfer.angle === undefined) return [chamfer?.dA ?? r, chamfer?.dB ?? r];
    const nAX = normalOn(A, ...invertOn(A, X, seedA)), nBX = normalOn(B, ...invertOn(B, X, seedB));
    const localAlpha = Math.acos(clamp(-dot(nAX, nBX), -1, 1));
    const theta = chamfer.angle * Math.PI / 180;
    if (!(localAlpha + theta < Math.PI - 1e-6)) {
      brepInput(`PARAMETER: [CHAMFER_ANGLE_EXCEEDS_CORNER] edge ${name}: chamfer angle ${+chamfer.angle.toFixed(6)}° cannot meet the adjacent face across a ${+(localAlpha * 180 / Math.PI).toFixed(6)}° corner`,
        undefined,
        undefined,
        makeDiagnostic('CHAMFER_ANGLE_EXCEEDS_CORNER', [name], 'Use a smaller chamfer angle so the bevel intersects the second face.', chamfer.angle, +Math.max(0, 180 - localAlpha * 180 / Math.PI).toFixed(6), 'deg'),
      );
    }
    const primary = chamfer.firstIsA ? chamfer.dA : chamfer.dB;
    const secondary = primary * Math.sin(theta) / Math.sin(localAlpha + theta);
    return chamfer.firstIsA ? [primary, secondary] : [secondary, primary];
  };
  // (The radius at arc length x along the chain: the profile's, or the one radius.)
  const rAt = (x: number) => prof ? radiusOn(prof, x) : r;
  const [backA, backB] = chamfer ? chamferDistancesAt(As[0].sheet, Bs[0].sheet, path.at(0).X) : (() => { const b = rAt(0) / Math.tan(alpha / 2); return [b, b] as [number, number]; })();
  const back = Math.max(backA, backB), rMin = chamfer ? Math.min(backA, backB) : (prof ? prof.min : r);
  // Past an end the chain goes on along the faces' own junction (their extended surfaces), marched a step at a time:
  // a straight run would leave it where it bends (an ellipse's tip) and the tool would miss the corner there.
  const ext: Ext = [[], []], at = (x: number) => pastAt(path, closed, ext, x);
  const leaves = (x: number) => {
    const loc = at(x).X;
    return new BrepError('INPUT', `PARAMETER: [CONTACT_LEAVES_FACE] edge ${name}: a ${kindLabel} of ${r} mm runs off its faces near (${loc.map(q => +q.toFixed(3)).join(', ')}); rolling over the next face arrives with R10.4`, undefined, undefined, makeDiagnostic('CONTACT_LEAVES_FACE', [name], chamfer
        ? 'At this distance the bevel runs past the adjacent face. Use a smaller chamfer distance.'
        : 'At this radius the round would roll onto the next face. Use a smaller radius, or round that edge first.', r, undefined, 'mm', [+loc[0].toFixed(3), +loc[1].toFixed(3), +loc[2].toFixed(3)]));
  };
  // 1. Along the chain: on which faces the contacts fall, and where they cross from one face to the next — found by
  //    bisection to rounding, so the tool's patches break there with the contacts on the seam. An open chain run past
  //    an end goes on, a step at a time, until the section there lies beyond that end's plane (the body ends there; the
  //    Boolean trims the tool), refused where the ball no longer touches both faces first.
  const g = 0.5 * (chamfer ? Math.max(backA, backB) : r), rawN0 = Math.max(64, 2 * Math.ceil(L / (Math.max(rMin, 1e-3) / 4) / 2)), N0 = chamfer ? Math.min(256, rawN0) : (closed && rawN0 > 256 ? Math.min(Math.max(256, 8 * input.loop.length), rawN0) : rawN0), h = L / N0, first: { st: Station; a: number; b: number; s: number }[] = [];
  const solvePair = (A: Sheet, B: Sheet, x: number, X: Point, t: Point, seedA: XY, seedB: XY): Station | null => {
    if (!chamfer) return solveStation(A, sigma, B, sigma, rAt(x), X, t, seedA, seedB, scaleMM);
    const [dA, dB] = chamferDistancesAt(A, B, X, seedA, seedB);
    return solveChamferStation(A, B, dA, dB, X, t, seedA, seedB, scaleMM);
  };
  const makeSection = (st: Station, x: number, sA?: Sheet, sB?: Sheet): Section | null =>
    chamfer
      ? chamferSectionOf(st, sigma, sigma, g)
      : sectionOf(st, sigma, sigma, rAt(x), g, undefined, undefined, shaped && sA && sB ? shapeAt(shaped, st, sA, sB, rAt(x)) : undefined);
  const solveAt = (x: number, prev: { st: Station; a: number; b: number } | undefined, check: Check) => {
    const { X, t } = at(x);
    const gA = prev ? prev.st.pA : addScaled(X, input.start.wA, backA), gB = prev ? prev.st.pB : addScaled(X, input.start.wB, backB);
    return stationOn(As, Bs, prev ? [prev.a, prev.b] : [0, 0], sigma, rAt(x), X, t, gA, gB, prev?.st.uvA, prev?.st.uvB, scaleMM, check, chamfer ? (A, B, sA, sB) => solvePair(A, B, x, X, t, sA, sB) : undefined);
  };
  // (Within reach of an end run past, a contact may run off its face across that end — beyond it, it is not checked —
  // but not off across the face's side, D97.)
  // (The ends the tool is cut at by their plane: there a break where a contact crosses it is put in the plane, R10.B; where
  // the Boolean trims the run past, a tool vertex in the body's end face would be a touch at a point, D100.)
  const clippedEnds = closed ? [] : pastEnds((input.past ?? []).map((pl, k) => input.clipped?.[k] ? pl : null), path.at(L / 2).X, scaleMM);
  const trimmedEnds = closed ? [] : pastEnds((input.past ?? []).map((pl, k) => input.clipped?.[k] ? null : pl), path.at(L / 2).X, scaleMM);
  const reach = back + 2 * g, endsPast = closed ? [] : pastEnds(input.past, path.at(L / 2).X, scaleMM), beside = (x: number): Check => closed || (x >= (input.past?.[0] ? reach : 0) && x <= L - (input.past?.[1] ? reach : 0)) || endsPast;
  // Detect equatorial tangency-singularity endpoints on open chains (e.g. equal-radius intersecting cylinders /
  // Steinmetz Saddle where nA || nB at the equatorial vertex while the interior arc is sharp, #5302).
  const isTangentAt = (x: number): boolean => {
    const pt = path.at(x).X;
    let minSin = Infinity;
    for (const A of As) {
      const nA = normalOn(A.sheet, ...invertOn(A.sheet, pt));
      for (const B of Bs) {
        const nB = normalOn(B.sheet, ...invertOn(B.sheet, pt));
        const sinA = len(cross(nA, nB));
        if (sinA < minSin) minSin = sinA;
      }
    }
    return minSin < 1e-2;
  };
  const startTangentSingularity = !closed && !chamfer && isTangentAt(0);
  const endTangentSingularity = !closed && !chamfer && isTangentAt(L);
  let clippedStartSingularity = false;
  let clippedEndSingularity = false;

  if (startTangentSingularity || endTangentSingularity) {
    // March outward from a sharp interior station toward both ends, clipping cleanly just before
    // any tangential singularity vertex where constant/variable rolling-ball contacts cross the X-junction
    // or become too shallow (dihedral sin < 0.05) for a clean manifold end-cap (#5302).
    const isShallowSingularityStation = (st: Station, aIdx: number, bIdx: number, rx: number): boolean => {
      const nA = normalOn(As[aIdx].sheet, st.uvA[0], st.uvA[1]);
      const nB = normalOn(Bs[bIdx].sheet, st.uvB[0], st.uvB[1]);
      if (len(cross(nA, nB)) < 0.05) return true;
      const dA = dist(st.pA, st.X), dB = dist(st.pB, st.X);
      return Math.min(dA, dB) < Math.max(0.05 * rx, 0.02);
    };
    const solveSeedAt = (x: number) => {
      const { X, t } = at(x);
      const rx = rAt(x);
      for (let a = 0; a < As.length; a++) {
        const A = As[a];
        const uvA0 = invertOn(A.sheet, X);
        const nA = normalOn(A.sheet, uvA0[0], uvA0[1]);
        for (let b = 0; b < Bs.length; b++) {
          const B = Bs[b];
          const uvB0 = invertOn(B.sheet, X);
          const nB = normalOn(B.sheet, uvB0[0], uvB0[1]);
          const sinA = len(cross(nA, nB));
          if (sinA < 0.05) continue;
          const localAlpha = Math.acos(clamp(-dot(nA, nB), -1, 1));
          const localBack = rx / Math.max(1e-3, Math.tan(localAlpha / 2));
          const dirA0 = unitCross(nA, t);
          const dirB0 = unitCross(nB, t);
          for (const sa of [1, -1]) for (const sb of [1, -1]) {
            const gA = addScaled(X, dirA0, sa * localBack);
            const gB = addScaled(X, dirB0, sb * localBack);
            const st = solvePair(A.sheet, B.sheet, x, X, t, invertOn(A.sheet, gA, uvA0), invertOn(B.sheet, gB, uvB0));
            if (st && contactOk(A, st.uvA, st.pA, beside(x)) && contactOk(B, st.uvB, st.pB, beside(x))) {
              return { st, a, b };
            }
          }
        }
      }
      return null;
    };
    let jMid = clamp(Math.floor(N0 / 4), 1, N0 - 1);
    let midGot: { st: Station; a: number; b: number } | null = null;
    for (const candJ of [Math.floor(N0 / 4), Math.floor(N0 / 2) - 1, Math.floor((3 * N0) / 4), Math.floor(N0 / 2)]) {
      const clampedJ = clamp(candJ, 1, N0 - 1);
      const xCand = L * clampedJ / N0;
      midGot = solveSeedAt(xCand);
      for (let k = 0; !midGot && k < 3 && growSides(body, As, Bs, { a: 0, b: 0 }, !closed, scaleMM); k++) {
        midGot = solveSeedAt(xCand);
      }
      if (midGot) { jMid = clampedJ; break; }
    }
    const xMid = L * jMid / N0;
    if (!midGot) throw leaves(xMid);
    const marchSing = (step: 1 | -1, isSing: boolean, seed: { st: Station; a: number; b: number; s: number }) => {
      const out: { st: Station; a: number; b: number; s: number }[] = [];
      let prev = seed, clipped = false;
      for (let j = jMid + step; step > 0 ? j <= N0 : j >= 0; j += step) {
        const x = L * j / N0;
        let got = solveAt(x, prev, beside(x));
        for (let k = 0; !got && k < 3 && growSides(body, As, Bs, prev, !closed, scaleMM); k++) got = solveAt(x, prev, beside(x));
        if (!got) {
          if (isSing) { clipped = true; break; }
          throw leaves(x);
        }
        if (isSing && (isShallowSingularityStation(got.st, got.a, got.b, rAt(x)) || !makeSection(got.st, x, As[got.a].sheet, Bs[got.b].sheet))) {
          clipped = true;
          break;
        }
        prev = { ...got, s: x };
        out.push(prev);
      }
      return { out, clipped };
    };
    const midSeed = { ...midGot, s: xMid };
    const fwdRes = marchSing(1, endTangentSingularity, midSeed);
    const bwdRes = marchSing(-1, startTangentSingularity, midSeed);
    clippedEndSingularity = fwdRes.clipped;
    clippedStartSingularity = bwdRes.clipped;
    const fwd = [midSeed, ...fwdRes.out], bwd = bwdRes.out.reverse();
    // Step 1 station inward from any clipped singularity end so refined loft stations stay strictly inside both faces
    if (clippedStartSingularity && bwd.length > 1) bwd.shift();
    if (clippedEndSingularity && fwd.length > 2) fwd.pop();
    first.push(...bwd, ...fwd);
    if (first.length < 3) throw leaves(xMid);
  } else {
    for (let j = 0; j < (closed ? N0 : N0 + 1); j++) {
      const x = L * j / N0;
      let got = solveAt(x, first.at(-1), beside(x));
      // (Off its faces: where the last contact's face goes on smoothly across an edge — a round already made — the ball
      // rolls on over it, R10.4a, D95.)
      for (let k = 0; !got && k < 3 && growSides(body, As, Bs, first.at(-1) ?? { a: 0, b: 0 }, !closed, scaleMM); k++) got = solveAt(x, first.at(-1), beside(x));
      // (Still off them: perhaps at a sharp edge of a face, where the ball rolls on along that edge — the span machinery's,
      // R10.4b, D96.)
      if (!got && !chamfer && input.facesOf && !input.noCliffs) return cornerFillet(body, { ...input, corners: [], noCliffs: true });
      if (!got) throw leaves(x);
      first.push({ ...got, s: x });
    }
  }
  let s0 = first[0].s, s1 = closed ? L : first.at(-1)!.s;
  if (!closed) for (const [k, plane] of (input.past ?? []).entries()) if (plane) {
    if (k === 0 && clippedStartSingularity) continue;
    if (k === 1 && clippedEndSingularity) continue;
    const x = marchPast(k as 0 | 1, plane, { path, ext, As, Bs, first, solveAt, sigma, r: rAt(k ? L : 0), g, h, N0, scaleMM, name, leaves, sectionOfSt: st => makeSection(st, k ? L : 0) });
    if (k) s1 = x; else s0 = x;
  }
  const span = s1 - s0, M0 = first.length, N1 = closed ? N0 : M0 - 1;
  // (Also, on an open chain run past an end, where a contact leaves its face: there it crosses the face's own edge.)
  const state = (f: { st: Station; a: number; b: number }) => `${f.a},${f.b},${strictlyInside(As[f.a], f.st.uvA)},${strictlyInside(Bs[f.b], f.st.uvB)}`;
  const breaks: { s: number; a: number; b: number }[] = [];
  for (let j = 0; j < N1; j++) {
    if ((j & 7) === 0) throwIfCancelled();
    const p0 = first[j], q = first[(j + 1) % M0];
    if (closed ? p0.a === q.a && p0.b === q.b : state(p0) === state(q)) continue;
    const endS = closed && j + 1 === M0 ? L : q.s;
    let cur = p0;
    for (let subStep = 0; subStep < 8; subStep++) {
      const key = state(cur);
      if (closed ? cur.a === q.a && cur.b === q.b : key === state(q)) break;
      let lo = cur.s, hi = endS;
      const interiorSeam = (startTangentSingularity || endTangentSingularity || (cur.s >= 0 && endS <= L)) && (cur.a !== q.a || cur.b !== q.b);
      for (let k = 0; k < 60; k++) {
        const m = (lo + hi) / 2, { X, t } = at(m), st = solvePair(As[cur.a].sheet, Bs[cur.b].sheet, m, X, t, cur.st.uvA, cur.st.uvB);
        if (st && (closed || interiorSeam ? strictlyInside(As[cur.a], st.uvA) && strictlyInside(Bs[cur.b], st.uvB) : state({ st, a: cur.a, b: cur.b }) === key)) lo = m; else hi = m;
      }
      // (Where a contact leaves its face across an end run past — the face's edge in that end's plane — the break is put
      // in the plane itself: found on the face's sampled outline it lay up to 1e-5 off, and the plane that clips the tool
      // there then passed a hair beside the tool's vertex, cutting a corner of 1e-4 off a patch, R10.B, D99.)
      const curSnap = cur;
      if (!closed) hi = breakOnEnd(clippedEnds, hi, curSnap.s, q.s, x => solvePair(As[curSnap.a].sheet, Bs[curSnap.b].sheet, x, at(x).X, at(x).t, curSnap.st.uvA, curSnap.st.uvB), scaleMM);
      // (Near an end the Boolean trims, the break's section is moved on until it lies wholly beyond that end's plane: where
      // the chain meets the end face nearly square, a section across it lies a hair beside the face, and the cut leaves a
      // lens of the patch beyond — a two-vertex face, D102.)
      if (!closed && trimmedEnds.length) hi = breakBeyond(trimmedEnds, hi, h, x => { const st = solvePair(As[q.a].sheet, Bs[q.b].sheet, x, at(x).X, at(x).t, q.st.uvA, q.st.uvB); return st && makeSection(st, x); });
      // Multi-seam step (e.g. cylinder seam + SubD G1 cap seam closer than coarse step h):
      // probe immediately past `hi` to detect any intermediate face-pair stretch before `q`.
      if (subStep < 7 && endS - hi > 1e-6 * L) {
        const probeS = Math.min(endS, hi + Math.max(1e-7 * L, (endS - hi) * 1e-3));
        let next = solveAt(probeS, cur, beside(probeS));
        for (let gk = 0; !next && gk < 3 && growSides(body, As, Bs, cur, !closed, scaleMM); gk++) {
          next = solveAt(probeS, cur, beside(probeS));
        }
        if (next && (next.a !== cur.a || next.b !== cur.b) && (next.a !== q.a || next.b !== q.b)) {
          breaks.push({ s: hi, a: next.a, b: next.b });
          cur = { ...next, s: probeS };
          continue;
        }
      }
      breaks.push({ s: hi, a: q.a, b: q.b });
      break;
    }
  }
  // (An open chain's first stretch starts at its start, on the first station's faces; where it runs past an end, the
  // path turns from the edge to a straight run there — a jump in its curvature: a break too.)
  if (!closed) {
    // (Not within two steps of another break: a stretch that short would be a sliver patch; the jump then sits in a
    // patch, where refinement takes it.)
    for (const [x, on] of [[0, input.past?.[0]], [L, input.past?.[1]]] as const) if (on && !breaks.some(b => Math.abs(b.s - x) < 2 * h)) {
      const f = first.reduce((best, c) => Math.abs(c.s - x) < Math.abs(best.s - x) ? c : best);
      // (Moved on past a trimmed end's plane as the breaks above are, where its section lies a hair beside it, D102.)
      const at1 = trimmedEnds.length ? breakBeyond(trimmedEnds, x, h, y => { const st = solvePair(As[f.a].sheet, Bs[f.b].sheet, y, at(y).X, at(y).t, f.st.uvA, f.st.uvB); return st && makeSection(st, y); }) : x;
      if (at1 > s0 + 2 * h && at1 < s1 - 2 * h && !breaks.some(b => Math.abs(b.s - at1) < 2 * h)) breaks.push({ s: at1, a: f.a, b: f.b });
    }
    breaks.sort((p, q) => p.s - q.s);
    breaks.unshift({ s: s0, a: first[0].a, b: first[0].b });
  }
  // (A variable radius: a break at each of its inner points too — there its cubic's second derivative jumps: inside a
  // patch the loft's error would fall more slowly there, D100. Not within two steps of another break, as above.)
  if (prof) {
    const knots = closed ? prof.x.slice(1, -1).map(x => ((x % L) + L) % L) : prof.x.slice(1, -1);
    for (const x of knots) if (x > s0 + 2 * h && x < s1 - 2 * h && !breaks.some(b => Math.abs(b.s - x) < 2 * h)) {
      const f = first.reduce((best, c) => Math.abs(c.s - x) < Math.abs(best.s - x) ? c : best);
      breaks.push({ s: x, a: f.a, b: f.b });
    }
    breaks.sort((p, q) => p.s - q.s);
  }
  // Multi-edge spine curvature jumps (e.g. a quarter-circle arc meeting a straight edge on a variable-radius
  // fillet or tapered rounded-rect loft where the slanted wall seam shifts the face-pair break off the rim
  // junction, #4344, #6231): place a patch break at each interior spine junction so the cubic loft never
  // spans a C¹ curvature discontinuity (like straight↔arc) that cannot be absorbed by Hermite reparameterization.
  if (path.starts.length > 1 && breaks.length > 0) {
    const stops = (closed ? path.starts : path.starts.slice(1)).map(x => closed ? ((x % L) + L) % L : x);
    const minGap = prof ? 2 * h : Math.min(2 * h, Math.max(1e-4 * L, 0.02 * rMin));
    const stretchNeedsSplit = (x: number, kIdx: number): boolean => {
      if (prof) return true;
      const a0 = breaks[kIdx].s, a1 = kIdx + 1 < breaks.length ? breaks[kIdx + 1].s : closed ? breaks[0].s + L : s1;
      const dS = a1 - a0, e0 = at(a0), e1 = at(a1), ch = sub(e1.X, e0.X), chL = len(ch);
      // If Hermite reparameterization already smoothly spans this stretch (e.g. closed spline loft #6221/#6232),
      // keep the single stretch so we don't needlessly multiply patch count.
      const canHermite = !chamfer && !quarterContact && (closed || (a0 >= 0 && a1 <= L)) && dS > 1e-6 * L && chL > 0.5 * dS
        && dot(e0.t, e1.t) > 0.25 && dot(e0.t, ch) > 0.5 * chL && dot(e1.t, ch) > 0.5 * chL
        && [0.25, 0.5, 0.75].every(f => dist(hermiteStation(e0, e1, f, dS).X, at(a0 + f * dS).X) <= 0.25 * rMin);
      if (canHermite) return false;
      const eps = Math.min(1e-3 * Math.max(1, rMin), 0.1 * h);
      if (!(eps > 1e-9)) return false;
      if (!closed && (x - 2 * eps < s0 || x + 2 * eps > s1)) return false;
      const tL = at(x - eps).t, tL2 = at(x - 2 * eps).t;
      const tR = at(x + eps).t, tR2 = at(x + 2 * eps).t;
      if (dot(tL, tR) < 1 - 1e-4) return true;
      const dkx = (tR2[0] - tR[0] - (tL[0] - tL2[0])) / eps;
      const dky = (tR2[1] - tR[1] - (tL[1] - tL2[1])) / eps;
      const dkz = (tR2[2] - tR[2] - (tL[2] - tL2[2])) / eps;
      return Math.hypot(dkx, dky, dkz) * rMin > 0.05;
    };
    const added: { s: number; a: number; b: number }[] = [];
    for (const x of stops) {
      if (!closed && !(x > s0 + minGap && x < s1 - minGap)) continue;
      const nearExisting = (b: { s: number }) => {
        const d = Math.abs(b.s - x);
        return d < minGap || (closed && L - d < minGap);
      };
      if (breaks.some(nearExisting) || added.some(nearExisting)) continue;
      // Find the exact face-pair owner from the stretch containing x (handling closed wraparound).
      let ownerIdx = -1;
      for (let bi = 0; bi < breaks.length; bi++) if (breaks[bi].s <= x && (ownerIdx < 0 || breaks[bi].s > breaks[ownerIdx].s)) ownerIdx = bi;
      if (ownerIdx < 0) for (let bi = 0; bi < breaks.length; bi++) if (ownerIdx < 0 || breaks[bi].s > breaks[ownerIdx].s) ownerIdx = bi;
      if (!stretchNeedsSplit(x, ownerIdx)) continue;
      added.push({ s: x, a: breaks[ownerIdx].a, b: breaks[ownerIdx].b });
    }
    if (added.length) {
      breaks.push(...added);
      breaks.sort((p, q) => p.s - q.s);
    }
  }
  if (!breaks.length) breaks.push({ s: 0, a: first[0].a, b: first[0].b });
  // (Breaks at one place — both contacts leaving their faces where a chain ends square — are one: the later's faces.)
  for (let k = breaks.length - 1; k > 0; k--) if (breaks[k].s - breaks[k - 1].s < 1e-6 * L) { breaks[k - 1] = { ...breaks[k], s: breaks[k - 1].s }; breaks.splice(k, 1); }
  // A terminal or sub-tolerance near-terminal break starts no stretch: the preceding stretch still includes s1.
  // Do not loft repeated or sub-nanometer endpoint sections into a degenerate zero-length patch.
  if (!closed) while (breaks.length > 1 && s1 - breaks.at(-1)!.s < 1e-6 * L) breaks.pop();
  const crossedSupport = breaks.some(({ a, b }) => a >= input.sideA.length || b >= input.sideB.length);
  // 2. Stations evenly within each stretch between breaks (an even count; an open chain ends with one more at its end),
  //    each solved on its stretch's faces; refined globally while within 2048 stations (exact legacy parity) and
  //    per-stretch beyond that so curved corner stretches concentrate stations instead of wasting the 4096-station
  //    budget on already-exact straight planar runs (#4317).
  const stretchFrac = breaks.map((_, k) => {
    const a0 = breaks[k].s, a1 = k + 1 < breaks.length ? breaks[k + 1].s : closed ? breaks[0].s + L : s1;
    return (a1 - a0) / span;
  });
  // For large closed rings (rawN0 > 256), start Phase 2 from a compact per-break station count (>= 128 so O(h^4)
  // extrapolation is already asymptotic) instead of blindly starting at 500+ stations (#6012).
  let N = getFixedStations() ?? (closed && rawN0 > 256 ? Math.min(N0, Math.max(128, 16 * breaks.length)) : N0);
  let usedPerStretch = false;
  const stretchCounts = stretchFrac.map(f => Math.max(4, 2 * Math.round(N * f / 2)));
  for (let tries = 0; ; tries++) {
    throwIfCancelled();
    const totalStations = stretchCounts.reduce((acc, c) => acc + c, 0);
    if (totalStations > 4096) brepGeometry(`CAPABILITY: [APPROX_TOLERANCE_NOT_MET] edge ${name}: the ${kindLabel}'s lofted contacts stay over ${+tolMM.toPrecision(6)} mm off their faces (or its sections over ${+secTolMM.toPrecision(6)} mm off the true ones) at 4096 stations`);
    const sols: Station[] = [], cuts: number[] = [], radiusOf: number[] = [], sOf: number[] = [], sheetsOf: [Sheet, Sheet][] = [], ownersOf: [string, string][] = [];
    for (let k = 0; k < breaks.length; k++) {
      const a0 = breaks[k].s, a1 = k + 1 < breaks.length ? breaks[k + 1].s : closed ? breaks[0].s + L : s1, n = stretchCounts[k];
      const A = As[breaks[k].a], B = Bs[breaks[k].b], last = !closed && k === breaks.length - 1;
      cuts.push(sols.length / 2);
      const dS = a1 - a0, e0 = at(a0), e1 = at(a1), ch = sub(e1.X, e0.X), chL = len(ch);
      const hasSpineStart = !chamfer && !prof && !quarterContact && (closed || (a0 >= 0 && a1 <= L)) && path.starts.some(st => {
        const w = closed ? ((st - a0) % L + L) % L : st - a0;
        return w > 1e-6 * L && w < dS - 1e-6 * L;
      });
      const useHermite = hasSpineStart && dS > 1e-6 * L && chL > 0.5 * dS && dot(e0.t, e1.t) > 0.25 && dot(e0.t, ch) > 0.5 * chL && dot(e1.t, ch) > 0.5 * chL
        && [0.25, 0.5, 0.75].every(f => dist(hermiteStation(e0, e1, f, dS).X, at(a0 + f * dS).X) <= 0.25 * rMin);
      for (let j = 0; j < n + (last ? 1 : 0); j++) {
        if ((j & 7) === 0) throwIfCancelled();
        const x = a0 + dS * j / n, { X, t } = useHermite && j > 0 && j < n ? hermiteStation(e0, e1, j / n, dS) : at(x), prev = sols.at(-1);
        // (Seeded by the last station in the stretch; its first by the previous contact, inverted afresh on this face —
        // the last one's (u, v) belong to the face across the seam.)
        const near = prev ?? first.reduce((best, c) => Math.abs(c.s - x) < Math.abs(best.s - x) ? c : best).st, seedA = j ? invertOn(A.sheet, near.pA, near.uvA) : invertOn(A.sheet, near.pA), seedB = j ? invertOn(B.sheet, near.pB, near.uvB) : invertOn(B.sheet, near.pB);
        const st = solvePair(A.sheet, B.sheet, x, X, t, seedA, seedB);
        if (!st || !contactOk(A, st.uvA, st.pA, beside(x)) || !contactOk(B, st.uvB, st.pB, beside(x))) {
          throw leaves(x);
        }
        sols.push(st); radiusOf.push(rAt(x)); sOf.push(x); sheetsOf.push([A.sheet, B.sheet]); ownersOf.push([A.face.id, B.face.id]);
      }
    }
    const rawSections = sols.map((st, j) => makeSection(st, sOf[j], sheetsOf[j][0], sheetsOf[j][1]));
    if (rawSections.some(x => !x)) {
      brepGeometry(`SELECTION: [TANGENT_FACES] edge ${name}: the ${kindLabel}'s section degenerates (its faces nearly tangent)`);
    }
    const sections = chamfer ? (rawSections as Section[]) : unfoldSectionApexes(rawSections as Section[], sols, g, closed);
    const { brep, report, contactFaces, contactStations, patchDeviations } = loftTool(sections, id, cuts, closed);
    const patchSupportFaces = crossedSupport ? contactStations.map(index => ownersOf[index]) : undefined;
    const patchSheets = contactStations.map(index => sheetsOf[index]);
    const { contact, turn, patchContacts } = contactsOf(brep, id, As, Bs, [], patchSheets);
    const fit = quarterContact ? quarterSweepContactFit(brep, id, quarterContact, contactStations.map(index => ownersOf[index])) : undefined;
    if (quarterContact && !fit) brepGeometry(`CAPABILITY: edge ${name}: the quarter-Sweep contact fit is not admitted`);
    ringTrace?.({ stations: sols.length, patches: report.patches, contactMM: contact, sectionMM: report.maxDeviationMM, contactTangent: fit?.tangent });
    let ball = 0;
    if (chamfer) {
      sols.forEach((st, j) => {
        const [dA, dB] = chamferDistancesAt(sheetsOf[j][0], sheetsOf[j][1], st.X, st.uvA, st.uvB);
        ball = Math.max(ball, Math.abs(dist(st.pA, st.X) - dA), Math.abs(dist(st.pB, st.X) - dB));
      });
    } else {
      sols.forEach((st, j) => { ball = Math.max(ball, Math.abs(dist(st.c, st.pA) - radiusOf[j]), Math.abs(dist(st.c, st.pB) - radiusOf[j])); });
    }
    // (Done when the contacts lie within tolMM of their faces and the fillet within 4 tolMM of the true sections — on
    // planes the contacts are exact at any count, and the sections round a corner, R10.3a, then set it.)
    const worst = Math.max(contact / tolMM, report.maxDeviationMM / secTolMM);
    const candidate = { brep, contactFaces, sides: [...As, ...Bs].map(sd => sd.face.name ?? sd.face.id), report: { ...(patchSupportFaces && { patchSupportFaces }), edges: input.names, stations: sols.length, patches: report.patches, contact: contact, section: report.maxDeviationMM, ball: ball, normal: turn * 180 / Math.PI } };
    const finish = () => {
      const contacts = [...As, ...Bs].flatMap(side => side.finiteContact?.used ? [side.finiteContact] : []);
      registerFiniteRuledRollingTool(brep, body, contacts);
      return candidate;
    };
    if (getFixedStations()) return finish();
    if (worst <= 1) {
      if (!fit || (fit.contact <= tolMM && fit.tangent <= QUARTER_CONTACT_TANGENT)) return finish();
    }
    if (tries >= (usedPerStretch ? 9 : 6)) {
      stretchCounts[0] = 8192;
      continue;
    }
    const fitNeedsGlobal = !!fit && (fit.contact > tolMM || fit.tangent > QUARTER_CONTACT_TANGENT);
    const positionalRate = Math.max(worst, fit ? fit.contact / tolMM : 0) ** 0.25;
    const tangentRate = fit ? (fit.tangent / QUARTER_CONTACT_TANGENT) ** (1 / 3) : 0;
    const nextN = 2 * Math.ceil(N * Math.max(tries ? 1.25 : 2, 1.15 * positionalRate, 1.15 * tangentRate) / 2);
    const globalNext = stretchFrac.map(f => Math.max(4, 2 * Math.round(nextN * f / 2)));
    const globalTotal = globalNext.reduce((acc, c) => acc + c, 0);
    const globalCap = breaks.length >= 6 ? 512 : 2048;
    if (fitNeedsGlobal || (!usedPerStretch && globalTotal <= globalCap)) {
      N = nextN;
      for (let k = 0; k < breaks.length; k++) stretchCounts[k] = Math.max(stretchCounts[k], globalNext[k]);
      continue;
    }
    const stretchWorst = computeStretchWorst(breaks.length, cuts, contactStations, patchContacts, patchDeviations, tolMM, secTolMM);
    const anyStretchFails = stretchWorst.some(w => w > 1);
    if (!anyStretchFails) {
      N = nextN;
      for (let k = 0; k < breaks.length; k++) stretchCounts[k] = Math.max(stretchCounts[k], globalNext[k]);
      continue;
    }
    usedPerStretch = true;
    for (let k = 0; k < breaks.length; k++) {
      if (stretchWorst[k] > 1) {
        const rate = stretchWorst[k] ** 0.25;
        stretchCounts[k] = 2 * Math.ceil(stretchCounts[k] * Math.max(tries ? 1.25 : 2, 1.15 * rate) / 2);
      }
    }
  }
}
